// The parts of a conversation (4-15a..e). A conversation is one chat; Start over closes the part the chat is in and opens an empty
// one, Restore makes an earlier part the one the chat is in. Nothing is deleted: a message stays in the part it was written in.
//
// The record is one header of the chat's own file, `parts:`, a single line of JSON:
//   { current: <part id>, list: [{ id, startedAt, endedAt }], log: [{ at, id }] }
// `list` is the parts in the order they were opened; `log` says at what time each part became the current one. A chat that
// never had a Start over has no `parts:` header and one implicit part, whose id comes from the chat id, so every older chat reads
// as before.
//
// A message belongs to the part named by its own `part-id:` header, which this service writes once the chat has a `parts:`
// header. A message written by another writer (an agent's send_message) has none; it belongs to the part the log says was current
// at its timestamp. The two are resolved in one place, `assignPart`.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CoreError, canonicalJson, isUuid, parseUnitId, uuidV8 } from './identity.mjs';
import { checkRevision, commitChange, prepareChangeUndo, readBytes, revisionOf, withLocalChanges } from './store.mjs';

const LIST_MAX = 1000;
// What a start carries of the part's transcript: the same bound a start's own prompt has.
const TRANSCRIPT_MAX = 100000;

export const firstPartId = (chatId) => uuidV8(['chat-part', chatId, 'first']);

// One header of a chat file, as the chat module reads its own.
export function headerValue(bytes, name) {
  const text = bytes.toString('utf8');
  const end = text.search(/\r?\n\r?\n/);
  for (const line of (end < 0 ? text : text.slice(0, end)).split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0 && line.slice(0, colon).trim() === name) return line.slice(colon + 1).trim();
  }
  return null;
}

// The parts a chat has. A record that is absent or does not read as one is the implicit single part: a damaged header must
// never take a conversation out of the list.
export function parsePartsHeader(raw, chatId, createdAt = null) {
  const first = firstPartId(chatId);
  const implicit = { stored: false, current: first, list: [{ id: first, startedAt: createdAt ?? null, endedAt: null }], log: [] };
  if (!raw) return implicit;
  try {
    const value = JSON.parse(raw);
    const list = value?.list;
    if (!Array.isArray(list) || !list.length || list.length > LIST_MAX
      || !list.every((part) => isUuid(part?.id) && (part.startedAt == null || typeof part.startedAt === 'string') && (part.endedAt == null || typeof part.endedAt === 'string'))
      || new Set(list.map((part) => part.id)).size !== list.length || !list.some((part) => part.id === value.current)) return implicit;
    const log = (Array.isArray(value.log) ? value.log : []).filter((entry) => typeof entry?.at === 'string' && isUuid(entry?.id));
    return { stored: true, current: value.current, list: list.map((part) => ({ id: part.id, startedAt: part.startedAt ?? null, endedAt: part.endedAt ?? null })), log: log.slice(-LIST_MAX) };
  } catch { return implicit; }
}

export function partsOfBytes(bytes, chatId) {
  return parsePartsHeader(headerValue(bytes, 'parts'), chatId, headerValue(bytes, 'created') ?? headerValue(bytes, 'created-at'));
}

// The part a message belongs to: its own header when the chat knows that part, else where the log puts its timestamp.
export function assignPart(parts, message) {
  const known = (id) => parts.list.some((part) => part.id === id);
  if (!parts.stored) return parts.current;
  if (message.partId && known(message.partId)) return message.partId;
  const at = Date.parse(message.timestamp ?? message.date ?? '');
  if (!Number.isFinite(at)) return parts.current;
  let id = parts.list[0].id;
  for (const entry of parts.log) {
    const when = Date.parse(entry.at);
    // A message written in the very millisecond of a switch belongs to the part that was left.
    if (when >= at) break;
    if (known(entry.id)) id = entry.id;
  }
  return id;
}

const stampOf = (context) => new Date(context.now()).toISOString();

function desktop(context) {
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop can change the parts of a conversation.');
}

function setHeader(bytes, name, value) {
  const text = bytes.toString('utf8');
  const pattern = new RegExp(`^${name}:.*$`, 'm');
  return Buffer.from(pattern.test(text) ? text.replace(pattern, () => `${name}: ${value}`) : `${name}: ${value}\n${text}`);
}

const absolute = (context, relative) => path.join(context.paths.mind, ...relative.split('/'));

async function readPartsChat(context, chatId) {
  if (!isUuid(chatId)) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  const relative = `user/relay/chats/${chatId}/chat.md`;
  const bytes = await readBytes(context.store, absolute(context, relative));
  if (!bytes) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  const groupRelative = `user/gui/groups/${chatId}.json`;
  const groupBytes = await readBytes(context.store, absolute(context, groupRelative));
  return { relative, bytes, groupRelative, groupBytes, parts: partsOfBytes(bytes, chatId) };
}

const view = (part, current) => ({ id: part.id, current: part.id === current, startedAt: part.startedAt, endedAt: part.endedAt, messageCount: part.messageCount ?? 0 });

// R2: the parts of one chat, the current one first, then the newest.
export async function listParts(context, chatId) {
  const { readChatMessages } = await import('./projection.mjs');
  const { parts, messages } = await readChatMessages(context, chatId);
  const counts = new Map();
  for (const message of messages) counts.set(message.partId, (counts.get(message.partId) ?? 0) + 1);
  const items = parts.list.map((part, index) => ({ index, ...view({ ...part, messageCount: counts.get(part.id) ?? 0 }, parts.current) }));
  items.sort((left, right) => Number(right.current) - Number(left.current) || right.index - left.index);
  return { items: items.map(({ index, ...item }) => item) };
}

// The sessions of the members that are inside a turn now.
async function assertIdle(context, members) {
  const { readSessions } = await import('./projection.mjs');
  const ids = new Set(members.filter((id) => id !== 'root:master'));
  const running = (await readSessions(context)).filter((session) => ids.has(session.unitId) && session.state !== 'stopped' && session.activity === 'busy');
  if (running.length) throw new CoreError(409, 'session_running', 'An agent of this conversation is working. Wait for it to finish or stop it.', { sessionIds: running.map((session) => session.id) });
}

// Sessions that are idle end with the part they were in; the next start is in the part the chat is in then. A session this machine
// does not own (another machine's, or one an earlier service started) cannot be ended from here and is left as it is.
async function endIdleSessions(context, members) {
  const { readSessions } = await import('./projection.mjs');
  const { stopSession } = await import('./adapters.mjs');
  const ids = new Set(members.filter((id) => id !== 'root:master'));
  const open = (await readSessions(context)).filter((session) => ids.has(session.unitId) && session.state !== 'stopped'
    && !(session.launchKind === 'cli' && Date.parse(session.registeredAt ?? '') < performance.timeOrigin));
  for (const session of open) {
    // The end of a turn writes the conversation the program keeps; a stop that meets that write once tries again.
    for (let attempt = 0; ; attempt += 1) {
      try { await stopSession({ ...context, receipt: null }, session.id, { confirmed: true }); break; }
      catch (error) {
        if (error?.code === 'revision_conflict' && attempt < 4) { await new Promise((resolve) => setTimeout(resolve, 200)); continue; }
        if (!['remote_session', 'stop_unavailable'].includes(error?.code)) throw error;
        break;
      }
    }
  }
}

function body(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !allowed.includes(key))) throw new CoreError(422, 'invalid_body', 'The body is not valid.');
  if (typeof input.machine !== 'string' || !input.machine) throw new CoreError(422, 'invalid_body', 'The machine is required.');
  if (typeof input.expectedRevision !== 'string' || !input.expectedRevision) throw new CoreError(422, 'invalid_body', 'The expected revision is required.');
}

// R4 and R5. `target` is the part to restore, or null to start over.
async function switchPart(context, chatId, input, target) {
  desktop(context);
  body(input, ['machine', 'expectedRevision']);
  return withLocalChanges(context.store, async () => {
    const found = await readPartsChat(context, chatId);
    const { readChatMessages, projectChatWith } = await import('./projection.mjs');
    const { parts, messages, chat } = await readChatMessages(context, chatId);
    if (target !== null) {
      if (!isUuid(target) || !parts.list.some((part) => part.id === target)) throw new CoreError(404, 'part_not_found', 'The part does not exist.');
    }
    if (input.machine !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Change the parts on the machine that owns this chat.');
    checkRevision(found.bytes, input.expectedRevision);
    if (target !== null && target === parts.current) throw new CoreError(422, 'invalid_body', 'That part is the current one.');
    await assertIdle(context, chat.members);
    await endIdleSessions(context, chat.members);
    const now = stampOf(context);
    const used = new Set(messages.map((message) => message.partId));
    // The part the chat leaves is closed; one with nothing in it is dropped instead of being kept as an empty entry.
    const left = parts.list.filter((part) => part.id !== parts.current || used.has(part.id))
      .map((part) => part.id === parts.current ? { ...part, endedAt: now } : part);
    const id = target ?? randomUUID();
    const list = target === null ? [...left, { id, startedAt: now, endedAt: null }] : left.map((part) => part.id === id ? { ...part, endedAt: null } : part);
    const next = { current: id, list, log: [...parts.log.filter((entry) => list.some((part) => part.id === entry.id)), { at: now, id }].slice(-LIST_MAX) };
    const chatBytes = setHeader(found.bytes, 'parts', canonicalJson(next));
    const entries = [{ resource: found.relative, recordPath: absolute(context, found.relative), beforeRevision: revisionOf(found.bytes), beforeBytes: found.bytes, afterBytes: chatBytes }];
    // A group keeps the revision of its chat in its own record, so the two change together.
    if (found.groupBytes) {
      const record = JSON.parse(found.groupBytes);
      entries.push({ resource: found.groupRelative, recordPath: absolute(context, found.groupRelative), beforeRevision: revisionOf(found.groupBytes), beforeBytes: found.groupBytes,
        afterBytes: Buffer.from(`${canonicalJson({ ...record, chatRevision: revisionOf(chatBytes) })}\n`) });
    }
    const after = await projectChatWith(context, chatId, chatBytes);
    const events = (value, bytes) => [
      { name: 'chat.changed', chatId, data: { chat: value } },
      { name: 'view.changed', data: { revision: revisionOf(bytes), collections: found.groupBytes ? ['chats', 'groups', 'clusters'] : ['chats'] } },
    ];
    const changeId = randomUUID();
    const undo = await prepareChangeUndo(context, { id: changeId, permission: 'chat.manage', resourceIds: [chatId], entries, events: events(chat, found.bytes) });
    const part = { ...next.list.find((item) => item.id === id), messageCount: messages.filter((message) => message.partId === id).length };
    const result = { chat: after, part: view(part, id), changeId };
    await commitChange(context, { id: changeId, entries: [...entries, undo.entry], events: events(after, chatBytes), response: { status: target === null ? 201 : 200, body: result } });
    return result;
  });
}

export function startOver(context, chatId, input) { return switchPart(context, chatId, input, null); }

export function restorePart(context, chatId, partId, input) { return switchPart(context, chatId, input, partId); }

// What a start reads of a chat's part: the transcript, newest messages kept when it does not fit.
// `before` is the message that opens the start: it and what came after are left out, since the agent is handed them as messages.
export async function partTranscript(context, chatId, partId = null, { before = null } = {}) {
  const { readChatMessages } = await import('./projection.mjs');
  const { parts, messages, chat } = await readChatMessages(context, chatId);
  const id = partId ?? parts.current;
  const cut = before ? messages.findIndex((message) => message.id === before) : -1;
  const mine = (cut < 0 ? messages : messages.slice(0, cut)).filter((message) => message.partId === id && (message.body || message.subject));
  const items = mine.map((message) => {
    const person = message.fromId === 'root:master' || message.fromId == null;
    const name = person ? null : parseUnitId(message.fromId).unit;
    const text = [message.subject, message.body].filter(Boolean).join('\n\n');
    return { role: person ? 'user' : 'assistant', content: name && chat.kind === 'group' ? `${name}: ${text}` : text, at: message.timestamp ?? null, messageId: message.id };
  });
  let size = 0, from = items.length;
  while (from > 0 && size + items[from - 1].content.length <= TRANSCRIPT_MAX) { from -= 1; size += items[from].content.length; }
  return { partId: id, messages: items.slice(from), truncated: from > 0, stored: parts.stored };
}
