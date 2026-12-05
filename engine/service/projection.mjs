import { acceptedPolicy } from '../relay/record-auth.mjs';
import { listDurableDirectory, durableFileFailure, readDurableFile } from '../relan/durable-files.mjs';
import { PRODUCT_VERSION } from '../version.mjs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { CLIENTS, CoreError, ROLES, canonicalJson, canonicalTaskId, hashBytes, hashText, isUuid, parseTaskId, parseUnitId, resolvePerson, resolveUnit, uuidV8, validateRole } from './identity.mjs';
import { leadApproved } from './tasks.mjs';
import { isMachineCopy, machineNames, stateCustomRole, stateRunsIn, stateUnitId } from './state.mjs';
import { projectGroup } from './groups.mjs';
import { holdsLocalChanges, readBytes, withLocalChanges } from './store.mjs';
import { MESSAGE_BYTES_MAX, MESSAGE_MAX, MESSAGE_WINDOW_MS, SYNC_BYTES_MAX, SYNC_WINDOW_MS } from '../sync/limits.mjs';
import { classifyApprovalAction } from './adapters.mjs';
import { authoredMessages, unreadByAgent } from './conversation-data.mjs';
import { adaptCanvasLayout, readCanvas } from './canvas.mjs';
import { latestLaunches, liveState } from './sessions.mjs';
import { writerWaits } from './write-queue.mjs';
import { turnNowOf } from './turn-now.mjs';
import { assignPart, headerValue, parsePartsHeader, partsOfBytes } from './parts.mjs';

const VIEW_LIMIT = 16000000;
const OBSERVATION_MS = 15 * 60 * 1000;
const BEAT_MS = 180000;
const FUTURE_MS = 30000;
const READ_AHEAD = 32;
const STATUS_ORDER = ['unknown', 'out', 'quota', 'waiting', 'working', 'idle'];
const TASK_ORDER = ['review', 'open', 'done', 'closed'];

export function statusFor({ malformed = false, state = 'in', quota = null, waiting = false, activity = null } = {}) {
  if (malformed || !STATUS_ORDER.includes(state) && state !== 'in' && state !== 'out') return 'unknown';
  if (malformed) return 'unknown';
  if (state === 'out') return 'out';
  if (quota && (quota.exhausted === true || (typeof quota.remaining === 'number' && quota.remaining <= 0))) return 'quota';
  if (waiting) return 'waiting';
  if (activity === 'busy' || activity === 'active') return 'working';
  return 'idle';
}

export function answersFor(beat, now) {
  if (!beat || beat.state !== 'running') return false;
  const at = Date.parse(beat.heartbeatAt ?? '');
  if (!Number.isFinite(at)) return false;
  if (at > now + FUTURE_MS) return false;
  if (now - at > BEAT_MS) return false;
  return true;
}

export function observationFresh(at, now) {
  const parsed = Date.parse(at ?? '');
  return Number.isFinite(parsed) && parsed <= now + FUTURE_MS && now - parsed <= OBSERVATION_MS;
}

export function waitingFor(items) {
  const seen = new Set();
  const unique = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    unique.push(item);
  }
  unique.sort((left, right) => Number(right.blocking) - Number(left.blocking) || String(right.since).localeCompare(String(left.since)) || left.id.localeCompare(right.id));
  return unique;
}

export function paginate(items, { limit = 50, cursor = null, filters = {}, snapshot = '' } = {}) {
  const bounded = boundLimit(limit);
  const filterHash = hashText(canonicalJson(filters));
  const snapshotHash = typeof snapshot === 'string' ? snapshot : hashText(canonicalJson(snapshot));
  let position = 0;
  if (cursor != null) {
    const decoded = decodeCursor(cursor);
    if (decoded.filters !== filterHash) throw new CoreError(400, 'invalid_cursor', 'The page cursor does not match these filters.');
    if (decoded.snapshot !== snapshotHash) throw new CoreError(409, 'cursor_expired', 'The page cursor expired.');
    if (!Number.isSafeInteger(decoded.position) || decoded.position < 0 || decoded.position > items.length) {
      throw new CoreError(400, 'invalid_cursor', 'The page cursor position is not valid.');
    }
    position = decoded.position;
  }
  const slice = items.slice(position, position + bounded);
  const next = position + bounded < items.length ? encodeCursor({ contract: 'hivem1nd-gui-v3', filters: filterHash, snapshot: snapshotHash, position: position + bounded }) : null; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  return { items: slice, total: items.length, nextCursor: next, issues: [] };
}

export function paginateMessages(messages, { limit = 50, cursor = null, before = null, filters = {}, snapshot = '' } = {}) {
  if (cursor != null && before != null) throw new CoreError(400, 'invalid_cursor', 'A message page cannot use before and a cursor together.');
  if (before === '') throw new CoreError(400, 'invalid_query', 'The before boundary must be a message ID.');
  const ordered = [...messages].sort(messageOrder);
  // The cursor position carries the boundary. Keep the hash used by unbounded pages.
  const filterHash = hashText(canonicalJson({ ...filters, before: null }));
  const snapshotHash = typeof snapshot === 'string' ? snapshot : hashText(canonicalJson(snapshot));
  let end = ordered.length;
  if (before) {
    const index = ordered.findIndex((message) => message.id === before);
    if (index < 0) throw new CoreError(404, 'message_not_found', 'The message is not in this chat.');
    end = index;
  }
  if (cursor != null) {
    const decoded = decodeCursor(cursor);
    if (decoded.filters !== filterHash) throw new CoreError(400, 'invalid_cursor', 'The page cursor does not match these filters.');
    if (decoded.snapshot !== snapshotHash) throw new CoreError(409, 'cursor_expired', 'The page cursor expired.');
    if (!Number.isSafeInteger(decoded.position) || decoded.position < 0 || decoded.position > ordered.length) {
      throw new CoreError(400, 'invalid_cursor', 'The page cursor position is not valid.');
    }
    end = decoded.position;
  }
  const bounded = boundLimit(limit);
  const start = Math.max(0, end - bounded);
  const next = start > 0 ? encodeCursor({ contract: 'hivem1nd-gui-v3', filters: filterHash, snapshot: snapshotHash, position: start }) : null; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  return { items: ordered.slice(start, end), total: ordered.length, nextCursor: next, issues: [] };
}

export async function readProjection(context, query = {}) {
  const view = await projectRecords(context, { ...query, archived: queryFlag(query.archived), listed: queryFlag(query.listed) });
  const envelope = {
    contract: 'hivem1nd-gui-v3', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    data: view,
    meta: { requestId: null, readAt: null, eventCursor: null, sync: 'local', replayed: false },
  };
  if (Buffer.byteLength(JSON.stringify(envelope)) > VIEW_LIMIT) {
    throw new CoreError(413, 'view_too_large', 'The view exceeds 16 MB. Request the individual lists.');
  }
  return view;
}

export async function readCollection(context, name, query = {}) {
  const search = String(query.q ?? '');
  if (Array.from(search).length > 200) throw new CoreError(422, 'invalid_query', 'The search is longer than 200 characters.');
  const status = query.status ? String(query.status).split(',').map((part) => part.trim()).filter(Boolean) : query.status;
  const allowedStatuses = name === 'tasks' ? TASK_ORDER : STATUS_ORDER;
  if (status && status.some((part) => !allowedStatuses.includes(part))) {
    throw new CoreError(422, 'invalid_query', 'The status filter is not valid.');
  }
  const chat = name === 'chats';
  const filters = {
    ...query,
    q: query.q ? search.toLowerCase() : '',
    status,
    archived: queryFlag(query.archived, !chat && name !== 'units' && name !== 'mailboxes'),
    listed: queryFlag(query.listed, !chat),
    pinned: queryFlag(query.pinned, !chat),
  };
  // A chat's messages are those of one of its parts: the one asked for, else the one the chat is in (R3).
  if (name === 'messages' && query.chatId) filters.partFilter = await partFilterOf(context, query.chatId, query.part);
  const view = await projectRecords(context, filters);
  const items = visibleToPrincipal(collectionItems(view, name, filters), name, view, context.principal);
  const filtered = items.filter((item) => matchesQuery(item, name, filters));
  const snapshot = hashText(canonicalJson(filtered));
  if (name === 'messages') {
    return {
      ...paginateMessages(filtered, { ...query, snapshot, filters: normalizeFilters(query) }),
      issues: view.issues,
    };
  }
  return { ...paginate(filtered, { ...query, snapshot, filters: normalizeFilters(query) }), issues: view.issues };
}

async function projectRecords(context, query) {
  const { loaded, aliases, editors } = await builtProjection(context);
  return assemble(loaded, query, aliases, context.paths?.machine ?? null, editors);
}

// The parts of a chat and the one a messages query reads. `part` is a part id; a part the chat does not have is not found.
async function partFilterOf(context, chatId, part) {
  const bytes = isUuid(chatId) ? await readSafe(context.paths.mind, `user/relay/chats/${chatId}/chat.md`) : null;
  if (!bytes) {
    if (part !== undefined) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
    return null;
  }
  const parts = partsOfBytes(bytes, chatId);
  const wanted = part === undefined ? parts.current : part;
  if (!parts.list.some((item) => item.id === wanted)) throw new CoreError(404, 'part_not_found', 'The part does not exist.');
  return { parts, wanted };
}

export async function projectChat(context, id) {
  const { loaded } = await builtProjection(context);
  const chat = loaded.chats.find((item) => item.id === id);
  if (!chat) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  return chat;
}

// A service reuses its last build of the M1ND until something it was built from changes (see createProjectionCache).
// Each reader gets its own copy, so a caller that changes what it was given cannot change what the next one reads.
// A build that is only old, with nothing known to have changed, is answered at once while a new one is built behind it:
// the beats and observations in it expire with the clock, but not in the second a reader waits.
const PROJECTION_CLOCK_SKEW_MS = 5000;
const PROJECTION_ENTRIES = 4;

async function builtProjection(context) {
  const cache = context.store?.projectionCache;
  if (!cache) return projectionRead(context, () => buildProjection(context));
  const key = projectionKey(context);
  const now = context.now();
  const slot = cache.entries.get(key) ?? { ready: null, pending: null };
  const near = (at) => Math.abs(now - at) <= PROJECTION_CLOCK_SKEW_MS;
  const ready = slot.ready;
  const age = ready && Date.now() - ready.builtAt;
  if (ready && ready.generation === cache.generation && near(ready.now) && age <= cache.maxAgeMs) {
    if (age >= cache.refreshAfterMs && !slot.pending) startProjectionBuild(cache, key, context, now).promise.catch(() => {});
    return structuredClone(ready.value);
  }
  // Work that holds the local changes lock builds its own view: a shared build started by another reader waits for that
  // same lock, so waiting on it would never end.
  if (holdsLocalChanges(context.store)) {
    const generation = cache.generation, value = await projectionRead(context, () => buildProjection(context));
    // Kept for the readers after it when nothing changed while it was built.
    if (cache.generation === generation) {
      const kept = cache.entries.get(key) ?? { ready: null, pending: null };
      kept.ready = { generation, now, builtAt: Date.now(), value };
      cache.entries.set(key, kept);
    }
    return structuredClone(value);
  }
  // Readers share a build that started after the last change; one that started before it may predate what they just wrote.
  let pending = slot.pending;
  if (!pending || pending.generation !== cache.generation || !near(pending.now)) pending = startProjectionBuild(cache, key, context, now);
  const built = await pending.promise;
  return structuredClone(built.value);
}

function startProjectionBuild(cache, key, context, now) {
  const pending = { generation: cache.generation, now, promise: null };
  cache.builds += 1;
  pending.promise = projectionRead(context, () => buildProjection(context)).then((value) => {
    const built = { generation: pending.generation, now, builtAt: Date.now(), value };
    const slot = cache.entries.get(key);
    if (slot && (!slot.ready || slot.ready.builtAt <= built.builtAt)) slot.ready = built;
    return built;
  }).finally(() => {
    const slot = cache.entries.get(key);
    if (slot?.pending === pending) slot.pending = null;
  });
  const slot = cache.entries.get(key) ?? { ready: null, pending: null };
  slot.pending = pending;
  cache.entries.delete(key);
  cache.entries.set(key, slot);
  while (cache.entries.size > PROJECTION_ENTRIES) cache.entries.delete(cache.entries.keys().next().value);
  return pending;
}

function projectionKey(context) {
  const principal = context.principal;
  const projects = (context.projects ?? []).filter((item) => item?.localPath).map((item) => `${item.name}=${item.localPath}`).join('|');
  return JSON.stringify([context.paths?.mind, context.paths?.machine, context.paths?.origin ?? null, context.paths?.localDirectory ?? null,
    principal?.audience ?? null, principal?.unitId ?? null, Array.isArray(context.aliases) ? context.aliases : null, projects]);
}

async function buildProjection(context) {
  const aliases = await resolveAliases(context);
  const scoped = { ...context, aliases };
  const loaded = await loadMind(scoped);
  const editors = await completeEditorSummaries(scoped, loaded.catalog);
  return { loaded, aliases, editors };
}

async function projectionRead(context, operation) {
  if (!context.store) return operation();
  return withLocalChanges(context.store, async () => {
    await readBytes(context.store, path.join(context.paths.mind, 'user', 'gui', 'layout.json'));
    return operation();
  });
}

export async function loadPersonAliases(mind) {
  if (!mind) return [];
  const directory = path.join(mind, 'user', 'machines');
  const names = await listDurableDirectory(directory);
  const aliases = [];
  for (const name of names) {
    if (!name.endsWith('.md') || name.endsWith('.report.md') || name.startsWith('.')) continue;
    const bytes = await readDurableFile(path.join(directory, name));
    if (bytes === null) continue;
    const text = bytes.toString('utf8');
    const header = text.split(/\r?\n\r?\n/, 1)[0];
    for (const line of header.split(/\r?\n/)) {
      const match = /^person:\s*(.*)$/.exec(line);
      if (!match) continue;
      for (const alias of match[1].split(',').map((item) => item.trim()).filter(Boolean)) aliases.push(alias);
    }
  }
  return [...new Set(aliases)];
}

async function resolveAliases(context) {
  if (Array.isArray(context?.aliases)) return context.aliases;
  return loadPersonAliases(context?.paths?.mind);
}

async function completeEditorSummaries(context, catalog) {
  const resources = catalog?.value?.resources;
  if (!Array.isArray(resources) || resources.length === 0) return [];
  const { summarizeCatalog } = await import('./editors.mjs');
  const editors = await summarizeCatalog(context, resources);
  return editors.sort((left, right) => String(left.project ?? '').localeCompare(String(right.project ?? '')) || String(left.title).localeCompare(String(right.title)) || String(left.id).localeCompare(String(right.id)));
}

export async function readDetail(context, name, id, scope = {}) {
  if (name === 'chats') {
    const chat = await projectChat(context, id);
    if (context.principal?.audience === 'agent' && !chatMember(chat, context.principal.unitId)) throw new CoreError(404, 'chat_not_found', 'The record does not exist.');
    return chat;
  }
  return detailReader(context, await readProjection(context))(name, id, scope);
}

// Reads records out of one view already built, with the visibility, scope and errors of readDetail. Chats are not read here:
// readDetail takes them from projectChat. A caller with several ids builds the view once and looks each id up in it.
export function detailReader(context, view) {
  const visible = new Map();
  const visibleItems = (name, items) => {
    if (!visible.has(name)) visible.set(name, visibleToPrincipal(items, name, view, context.principal));
    return visible.get(name);
  };
  return (name, id, scope = {}) => {
    if (name === 'layout') return { layout: view.layout, revision: view.layoutRevision };
    if (name === 'settings') return { settings: view.settings, revision: view.settingsRevision };
    if (name === 'messages') {
      const foundMessage = visibleItems(name, view.messages).find((item) => item.id === id && messageInScope(item, scope));
      if (!foundMessage) throw new CoreError(404, 'message_not_found', 'The record does not exist.');
      return foundMessage;
    }
    const found = visibleItems(name, name === 'units' ? view.allUnits : collectionItems(view, name, {})).find((item) => item.id === id);
    if (!found) throw new CoreError(404, `${name.replace(/s$/, '')}_not_found`, 'The record does not exist.');
    return found;
  };
}

// One view for reads made at the same moment, such as the events of one imported pack: it is built on the first read
// and every later read looks its record up in it. Chats come from the same load projectChat uses.
export function viewBatch(context) {
  let pending = null;
  let reader = null;
  const view = () => (pending ??= readProjection(context).then((built) => {
    reader = detailReader(context, built);
    return built;
  }));
  return {
    async detail(name, id, scope = {}) {
      if (name === 'chats') return readDetail(context, name, id, scope);
      await view();
      return reader(name, id, scope);
    },
    async chat(id) {
      let built;
      try {
        built = await view();
      } catch (error) {
        // projectChat has no size limit, so a view too large to send still yields its chats.
        if (error?.code === 'view_too_large') return projectChat(context, id);
        throw error;
      }
      const chat = built.allChats.find((item) => item.id === id);
      if (!chat) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
      return chat;
    },
  };
}

function visibleToPrincipal(items, name, view, principal) {
  if (principal?.audience !== 'agent') return items;
  const unitId = principal.unitId;
  if (name === 'chats') return items.filter((chat) => chatMember(chat, unitId));
  if (name === 'groups') return items.filter((group) => group.members.includes(unitId));
  if (name === 'messages') {
    const allowed = new Set((view.allChats ?? view.chats).filter((chat) => chatMember(chat, unitId)).map((chat) => chat.id));
    return items.filter((message) => {
      const chatId = chatIdFromPath(message.path);
      return chatId ? allowed.has(chatId) : true;
    });
  }
  return items;
}

function chatMember(chat, unitId) {
  return typeof unitId === 'string' && Array.isArray(chat?.members) && chat.members.includes(unitId);
}

function chatIdFromPath(messagePath) {
  const match = String(messagePath ?? '').match(/\/chats\/([^/]+)\//);
  return match ? match[1] : null;
}

export function collectIssues(issues) {
  const seen = new Set();
  const unique = [];
  for (const item of issues ?? []) {
    const key = `${item.path ?? ''}\0${item.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ path: item.path ?? null, code: item.code, message: item.message });
  }
  return unique;
}

// One build of the M1ND lists the files under user/ once and every section takes its own files from that listing. The sections
// used to walk their folders one after another, and the receipts walked all of user/ again.
const build = new AsyncLocalStorage();

// Only the sessions, derived as the full view derives them, for a write that needs to know whether one still runs. It
// reads the session records alone instead of the whole M1ND, which took seconds on a large M1ND while every other change
// waited for the lock.
export async function readSessions(context, { requireComplete = false } = {}) {
  const mind = context.paths?.mind;
  if (!mind) throw new CoreError(503, 'mind_unavailable', 'The M1ND is not available.');
  const now = context.now(), issues = [], observed = [];
  const sessionFiles = (await filesUnder(mind, 'user/relay/sessions')).filter((relative) => relative.endsWith('.json') && !relative.includes('.conflict-'));
  await eachFile(mind, sessionFiles, (bytes, relative) => observed.push(...readSession(bytes, relative, now, issues)));
  const statuses = await readStatuses(mind, issues);
  if (requireComplete && (issues.length || observed.some(session => !session.unitId || !session.machine))) {
    throw new CoreError(409, 'stop_unavailable', 'The session registrations and statuses could not be verified.');
  }
  return mergeSessions(observed, statuses, await readWake(context.paths, issues));
}

function loadMind(context) {
  return build.run({ root: context.paths?.mind, listing: null }, () => loadMindFiles(context));
}

async function loadMindFiles(context) {
  const mind = context.paths?.mind;
  if (!mind) throw new CoreError(503, 'mind_unavailable', 'The M1ND is not available.');
  try {
    const stats = await lstat(mind);
    if (!stats.isDirectory()) throw new CoreError(503, 'mind_unavailable', 'The M1ND is not available.');
  } catch (error) {
    if (error instanceof CoreError) throw error;
    throw new CoreError(503, 'mind_unavailable', 'The M1ND is not available.');
  }
  const now = context.now();
  const issues = [];
  const scopes = await scopeRoots(mind);
  const units = [];
  const machineSuffixes = await machineNames(mind);
  const stateFiles = [];
  for (const scope of scopes) {
    const files = await filesUnder(mind, scope.state);
    const siblings = new Map();
    for (const relative of files) {
      const directory = path.dirname(relative);
      if (!siblings.has(directory)) siblings.set(directory, new Set());
      siblings.get(directory).add(path.basename(relative));
    }
    for (const relative of files) {
      if (!relative.endsWith('.md') || relative.includes('.conflict-')) continue;
      if (isMachineCopy(path.basename(relative), siblings.get(path.dirname(relative)), machineSuffixes)) continue;
      stateFiles.push(relative);
    }
  }
  await eachFile(mind, stateFiles, (bytes, relative) => units.push(readUnit(bytes, relative, issues)));
  const observed = [];
  const sessionFiles = (await filesUnder(mind, 'user/relay/sessions')).filter((relative) => relative.endsWith('.json') && !relative.includes('.conflict-'));
  await eachFile(mind, sessionFiles, (bytes, relative) => observed.push(...readSession(bytes, relative, now, issues)));
  const sessions = mergeSessions(observed, await readStatuses(mind, issues), await readWake(context.paths, issues));
  for (const unit of units) {
    unit.sessionIds = sessions.filter((session) => session.unitId === unit.id && session.state !== 'stopped').map((session) => session.id);
  }
  const allReceipts = await readReceipts(mind, issues);
  const receipts = allReceipts.get(context.principal?.unitId || 'root:master') ?? new Map();
  const messageFiles = [];
  for (const scope of scopes) {
    for (const bucket of [scope.inbox, scope.archive]) {
      for (const relative of await filesUnder(mind, bucket)) {
        if (!relative.endsWith('.md') || relative.includes('/read/') || relative.includes('.conflict-')) continue;
        messageFiles.push(relative);
      }
    }
  }
  for (const relative of await filesUnder(mind, 'user/relay/chats')) {
    if (!relative.endsWith('.md') || relative.endsWith('/chat.md') || relative.includes('/read/') || relative.includes('.conflict-')) continue;
    messageFiles.push(relative);
  }
  const messages = [];
  await eachFile(mind, messageFiles, (bytes, relative) => {
    const message = readMessageFile(bytes, relative, issues, receipts, units, context.aliases ?? []);
    if (message) messages.push(message);
  });
  const taskFiles = [];
  for (const scope of scopes) {
    for (const relative of await filesUnder(mind, scope.tasks)) {
      // A task is a file directly in tasks/; a folder beside it holds that task's briefs and evidence.
      if (!relative.endsWith('.md') || relative.includes('.conflict-') || relative.slice(scope.tasks.length + 1).includes('/')) continue;
      taskFiles.push(relative);
    }
  }
  const tasks = [];
  await eachFile(mind, taskFiles, (bytes, relative) => {
    const task = readTask(bytes, relative, units, issues, context.aliases ?? []);
    if (task) tasks.push(task);
  });
  const undone = await readUndo(mind, issues);
  const actor = context.principal?.unitId ?? null;
  for (const task of tasks) {
    task.undoAvailable = taskUndoAvailable(task, undone.get(task.id), actor);
  }
  await readApprovals(mind, issues);
  const approvals = await readPendingApprovals(mind, issues, now);
  const catalog = await readJsonRecord(mind, 'user/gui/resources.json', 'hivem1nd-resources-v1', issues); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const chats = await readChats(mind, messages, issues, context.principal?.unitId || 'root:master', sessions);
  let requestListing = null;
  const collect = (map, key, item) => map.has(key) ? map.get(key).push(item) : map.set(key, [item]);
  const messagesById = new Map();
  for (const message of messages) collect(messagesById, message.id, message);
  for (const relative of await filesUnder(mind, 'user/relay/preloads')) {
    if (!relative.endsWith('.json')) continue;
    const bytes = await readSafe(mind, relative);
    let marker; try { marker = JSON.parse(bytes); } catch { continue; }
    if (!isUuid(marker.requestId) || marker.messageId !== marker.requestId || relative !== `user/relay/preloads/${marker.requestId}.json`) continue;
    requestListing ??= await filesUnder(mind, 'user/relay/requests');
    const requestFiles = requestListing.filter(file => file.endsWith(`/${marker.requestId}.json`));
    const requestBytes = requestFiles.length === 1 ? await readSafe(mind, requestFiles[0]) : null;
    let request; try { request = JSON.parse(requestBytes); } catch { continue; }
    if (request.format !== 'hivem1nd-session-request-v1' || request.id !== marker.requestId) continue; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    for (const preload of (messagesById.get(marker.messageId) ?? []).filter(message => message.toId === request.unitId && message.requestId === request.id)) {
      preload.channel = 'bootstrap'; preload.body = ''; preload.subject = '';
    }
    const resultFiles = await filesUnder(mind, `user/relay/request-results/${request.id}`);
    const resultIds = new Set([marker.sessionId]);
    for (const file of resultFiles.filter(file => file.endsWith('.json'))) {
      try { const result = JSON.parse(await readSafe(mind, file)); if (result.requestId === request.id) resultIds.add(result.sessionId); } catch { /* Invalid results cannot bind bootstrap. */ }
    }
    for (const session of sessions.filter(session => resultIds.has(session.id) && session.unitId === request.unitId)) {
      const unit = units.find(unit => unit.id === request.unitId);
      session.startedWith = { role: unit?.role ?? null, unitId: request.unitId, taskId: request.taskId ?? null,
        references: ['rules.md', ...(unit?.role && unit.role !== 'custom' ? [`roles/${unit.role}.md`] : []), ...(unit?.path ? [unit.path] : [])] };
    }
  }
  const chatsById = new Map(), chatOrder = new Map(), directByMember = new Map();
  chats.forEach((chat, index) => {
    collect(chatsById, chat.id, chat);
    chatOrder.set(chat, index);
    if (chat.kind !== 'direct') return;
    for (const member of new Set(chat.members)) if (typeof member === 'string') collect(directByMember, member, chat);
  });
  // Most messages have no delivery receipt, so the folder is listed once and only the receipts that exist are read.
  let fanoutNames = null;
  if (messages.length > 0) {
    fanoutNames = new Set((await listDurableDirectory(path.join(mind, 'user', 'relay', 'fanout'))).map((name) => name.toLowerCase()));
  }
  const readFanout = async (message) => {
    const relative = `user/relay/fanout/${message.id}.json`;
    if (fanoutNames && !fanoutNames.has(`${message.id}.json`.toLowerCase()) && !/[\\/]/.test(message.id)) return { notices: [] };
    try {
      const bytes = await readSafe(mind, relative);
      return { notices: bytes ? JSON.parse(bytes.toString('utf8')).notices ?? [] : [] };
    } catch (error) {
      if (durableFileFailure(error)) throw error;
      return { notices: [], issue: { path: relative, code: 'corrupt_resource', message: 'The delivery receipt could not be projected.' } };
    }
  };
  await eachRead(messages, readFanout, ({ notices, issue }, message) => {
    const chatId = chatIdFromPath(message.path);
    const sameId = chatsById.get(chatId) ?? [];
    const pairs = message.fromId !== message.toId && !message.toId?.startsWith('chat:')
      ? (directByMember.get(message.fromId) ?? []).filter(chat => chat.members.includes(message.toId)) : [];
    message.chatIds = (sameId.length && pairs.length ? [...new Set([...sameId, ...pairs])].sort((left, right) => chatOrder.get(left) - chatOrder.get(right)) : sameId.length ? sameId : pairs).map(chat => chat.id);
    const members = chatId ? sameId[0]?.members ?? [] : [message.toId];
    if (issue) issues.push(issue);
    const recipients = message.recipientIds ?? (notices.length ? notices.map(notice => notice.unitId) : members.filter(id => id && id !== message.fromId));
    message.recipientIds = [...new Set(recipients)];
    message.authorId = message.fromId;
    const submitted = recipients.map((id) => notices.find((notice) => notice.unitId === id && notice.state === 'submitted')?.submittedAt);
    const read = recipients.map((id) => allReceipts.get(`${chatId ?? 'mailbox'}:${id}`)?.get(message.id)
      ?? message.chatIds.map(chatId => allReceipts.get(`${chatId}:${id}`)?.get(message.id)).find(validReceiptTime));
    const deliveredAt = recipients.length && submitted.every(validReceiptTime) ? submitted.sort().at(-1) : null;
    const readAt = recipients.length && read.every(validReceiptTime) ? read.sort().at(-1) : null;
    message.delivery = { state: readAt ? 'read' : deliveredAt ? 'delivered' : 'stored', deliveredAt, readAt };
  });
  const groups = [];
  const groupFiles = (await filesUnder(mind, 'user/gui/groups')).filter((relative) => relative.endsWith('.json') && !relative.includes('.conflict-'));
  await eachFile(mind, groupFiles, (bytes, relative) => {
    try { groups.push(projectGroup(bytes, path.posix.basename(relative, '.json'))); }
    catch { issues.push({ path: relative, code: 'corrupt_resource', message: 'The group could not be projected.' }); }
  });
  groups.sort((left, right) => left.title.localeCompare(right.title) || left.id.localeCompare(right.id));
  const recipientReceipts = [];
  for (const unit of units) for (const [key, ids] of allReceipts) if (key.endsWith(`:${unit.id}`)) {
    for (const [messageId, at] of ids) if (validReceiptTime(at)) recipientReceipts.push({ readerId: unit.id, messageId });
  }
  const archivedChats = new Set(chats.filter(chat => chat.archived).map(chat => chat.id));
  const unread = unreadByAgent(messages.filter(message => !archivedChats.has(chatIdFromPath(message.path))), recipientReceipts);
  for (const unit of units) {
    const choices = groups.filter(group => !group.deleted && group.members.includes(unit.id)).map(group => group.id).sort();
    unit.clusterChoices = choices;
    if (!choices.includes(unit.clusterId)) unit.clusterId = choices.length === 1 ? choices[0] : null;
    unit.clusterAmbiguous = choices.length > 1 && unit.clusterId === null;
  }
  const machines = await readMachines(context, now, issues);
  const layout = await readJsonRecord(mind, 'user/gui/layout.json', 'hivem1nd-layout-v1', issues); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const settings = await readJsonRecord(mind, 'user/gui/settings.json', 'hivem1nd-settings-v1', issues); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const registered = new Set((context.projects ?? []).filter((item) => item?.localPath).map((item) => item.name));
  const projects = [];
  for (const name of [...new Set([...await childNames(mind, 'user/projects'), ...registered])]) {
    const product = await readJsonRecord(mind, `user/projects/${name}/product.json`, 'hivem1nd-product-v1', issues); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    if (!product?.value && !registered.has(name) && !units.some(unit => unit.scope?.kind === 'project' && unit.scope.name === name)) continue;
    if (!product?.value?.removed) projects.push(projectRecord(name, product?.value ?? null, units, registered.has(name)));
  }
  projects.sort((left, right) => left.id.localeCompare(right.id));
  const { planIds, readPlanRecord, publicPlan } = await import('./plans.mjs');
  const { runIds, readRunRecord, publicRun } = await import('./runs.mjs');
  const plans = [], runs = [];
  if (context.store && context.principal?.audience !== 'agent') {
    for (const id of await planIds(context)) plans.push(publicPlan((await readPlanRecord(context, id)).record));
    for (const id of await runIds(context)) runs.push(publicRun((await readRunRecord(context, id)).record));
  }
  for (const chat of chats) { chat.plans = context.principal?.audience === 'phone' ? [] : plans.filter(plan => plan.chatId === chat.id); chat.runs = runs.filter(run => chat.plans.some(plan => plan.id === run.planId) && ['open', 'stopping'].includes(run.state)); }
  for (const run of runs) {
    const plan = plans.find(plan => plan.id === run.planId);
    if (!plan) continue;
    for (const attempt of run.attempts.filter(attempt => attempt.sessionId)) {
      const assignment = attempt.taskId ? plan.tasks.find(task => task.id === attempt.taskId)?.assignment : plan.roles[attempt.role];
      if (!assignment) continue;
      const evidenceBytes = run.machine === context.paths.machine && context.principal?.audience !== 'phone' ? await readBytes(context.store, path.join(context.paths.localDirectory, 'runs', run.id, 'evidence', `${attempt.id}.json`)) : null;
      const evidence = evidenceBytes ? JSON.parse(evidenceBytes) : null;
      const stopped = !['open', 'stopping'].includes(run.state) || attempt.resolved || evidence?.processExited && evidence.cleanupVerified;
      sessions.push({ id: attempt.sessionId, unitId: assignment.kind === 'unit' ? assignment.unitId : null, client: assignment.runsIn.client, machine: run.machine,
        runMode: attempt.role === 'coordinator' ? 'chat' : 'task', taskId: attempt.taskId, launchKind: 'plan', runsIn: assignment.runsIn,
        state: stopped ? 'stopped' : 'running', activity: !stopped && attempt.role !== 'coordinator' ? 'busy' : 'idle', registeredAt: attempt.sentAt,
        activityObservedAt: attempt.confirmedAt, quota: null, quotaObservedAt: null, role: attempt.role, clusterId: run.clusterId, runId: run.id,
        startedWith: { role: units.find(unit => unit.id === assignment.unitId)?.role ?? attempt.role, unitId: assignment.unitId ?? null,
          taskId: attempt.taskId, references: ['rules.md', `plan:${plan.id}`, ...(attempt.taskId ? [`task:${attempt.taskId}`] : [])] } });
    }
  }
  for (const unit of units) {
    const live = sessions.filter(session => session.unitId === unit.id && session.state !== 'stopped' && session.launchKind === 'plan');
    if (live.length) { unit.state = 'in'; unit.sessionIds = [...new Set([...unit.sessionIds, ...live.map(session => session.id)])]; }
    unit.unread = unread[unit.id] ?? 0;
  }
  const extensions = new Map();
  if (context.principal?.audience === 'desktop') for (const run of runs.filter(run => run.machine === context.paths.machine)) {
    for (const alert of run.alerts.filter(alert => !alert.resolved && alert.kind === 'extension')) {
      const bytes = await readBytes(context.store, path.join(context.paths.localDirectory, 'runs', run.id, 'extensions', `${alert.extensionId}.json`));
      if (bytes) { const record = JSON.parse(bytes); extensions.set(alert.extensionId, { count: record.count, reason: record.reason,
        taskId: plans.find(plan => plan.id === run.planId)?.tasks[run.taskIndex]?.id ?? null }); }
    }
  }
  const canvas = await readCanvas(context, { units, projects, clusters: groups, catalog: catalog?.value?.resources ?? [], layout: layout?.value ?? null }, issues);
  // The asks the service keeps itself (choose, type, read) wait on the person like every other ask (task 070, B21a).
  const asks = context.paths?.localDirectory && context.store ? await (await import('./asks.mjs')).loadAskItems(context).catch(error => { if (durableFileFailure(error)) throw error; return []; }) : [];
  // The waits for a usage limit to reset that the service keeps (B21c): the state line says the session waits until then.
  const limitWaits = new Map(context.paths?.localDirectory && context.store ? (await (await import('./limit-waits.mjs')).listLimitWaits(context).catch(error => { if (durableFileFailure(error)) throw error; return []; })).map(item => [item.unitId, item]) : []);
  // The latest start request of each unit and its outcome, for the state a conversation shows (B21b): failed, signed out.
  const launchRequests = [], launchResults = [];
  await eachFile(mind, (requestListing ?? await filesUnder(mind, 'user/relay/requests')).filter(file => file.endsWith('.json')), bytes => {
    try { const value = JSON.parse(bytes); if (value?.format === 'hivem1nd-session-request-v1') launchRequests.push(value); } catch { /* An unreadable request has no state to show. */ } // Compatibility: persisted format identifier.
  });
  await eachFile(mind, (await filesUnder(mind, 'user/relay/request-results')).filter(file => file.endsWith('.json')), bytes => {
    try { const value = JSON.parse(bytes); if (value?.requestId) launchResults.push(value); } catch { /* An unreadable result has no state to show. */ }
  });
  const launches = latestLaunches(launchRequests, launchResults);
  // What a restart cut, for the line of each conversation it stopped (board 11-4): the record the recovery pass wrote, until it is resumed.
  const cuts = new Map();
  if (context.paths?.localDirectory && context.store) {
    const record = await (await import('./stop-all.mjs')).readStopAll(context).catch(() => null);
    if (record?.stoppedAt && !record.resumedAt) for (const item of record.sessions ?? []) if (item.by === 'restart' && item.state === 'stopped' && item.cut && item.cut.kind !== 'safe') cuts.set(item.unitId, { ...item.cut, sessionId: item.sessionId });
  }
  // Where each open turn stands (plain data: the loaded records are cloned into the projection cache, which a function would break).
  const turns = Object.fromEntries(sessions.filter(session => session.state !== 'stopped').map(session => [session.id, turnNowOf(context, session.id)]).filter(([, now]) => now));
  // The newest check of each conversation: the row and the card say "Analysing" while it runs and how many findings it kept (boards 9-1b, 9-2b).
  const checks = context.paths?.localDirectory && context.store ? await (await import('./checks.mjs')).checksForView(context).catch(error => { if (durableFileFailure(error)) throw error; return []; }) : [];
  return { units, cuts, checks, turns, at: context.now?.() ?? Date.now(), sessions, messages, tasks, chats, groups, canvas, machines, layout, settings, projects, catalog, approvals, plans, runs, extensions, asks, launches, limitWaits, writerWaits: writerWaits(context), audience: context.principal?.audience, issues: collectIssues(issues) };
}

function assemble(loaded, query, aliases = [], machine = null, editors = []) {
  const removed = new Set(loaded.units.filter((unit) => unit.removed).map((unit) => unit.id));
  const waiting = waitingFor([
    ...loaded.tasks.filter((task) => task.reviewable).map((task) => ({
      id: `review:${task.id}`, kind: 'review', state: 'pending', unitId: task.toId, title: task.title, since: task.date ?? '', chatId: null, approvalId: null, taskId: task.id, messageId: null, blocking: true,
    })),
    ...loaded.messages.filter((message) => message.replyRequested && isMaster(message.toId)).map((message) => ({
      id: `message:${message.id}`, kind: 'message', state: 'pending', unitId: message.toId, title: message.subject || message.body, since: message.timestamp ?? message.date ?? '', chatId: null, approvalId: null, taskId: null, messageId: message.id, blocking: false,
    })),
    ...personQuestions(loaded.units.filter((unit) => !unit.removed), aliases),
    ...(loaded.asks ?? []).filter((ask) => ask.state === 'pending' && !removed.has(ask.unitId)),
    // Findings a protocol check kept wait on the person until they open them (board 9-2b: the row and the card say how many, with the badge).
    ...(loaded.checks ?? []).filter(check => check.findings > 0 && !check.seen && ['done', 'stopped'].includes(check.state) && !removed.has(check.unitId)).map(check => ({
      id: `findings:${check.id}`, kind: 'findings', state: 'pending', unitId: check.unitId, count: check.findings, title: String(check.findings), since: check.updatedAt ?? '', chatId: null, approvalId: null, taskId: check.taskId ?? null, messageId: null, blocking: false })),
    // A plan draft waits on the person until it runs (B21b, left from B21a): it counts in the bar like every other ask.
    ...(loaded.plans ?? []).filter(plan => plan.approved === false && plan.deleted !== true && !loaded.runs.some(run => run.planId === plan.id)).map(plan => ({
      id: `plan-draft:${plan.id}`, kind: 'plan-draft', state: 'pending', planId: plan.id, unitId: plan.roles?.coordinator?.unitId ?? null, title: plan.title ?? '',
      since: plan.updatedAt ?? plan.createdAt ?? '', chatId: plan.chatId ?? null, approvalId: null, taskId: null, messageId: null, blocking: false })),
    ...(loaded.approvals ?? []).filter((approval) => !removed.has(approval.unitId) && !loaded.runs.some(run => ['open', 'stopping'].includes(run.state) && run.alerts.some(a => !a.resolved && a.approvalId === approval.approvalId))),
    ...loaded.runs.filter(run => ['open', 'stopping'].includes(run.state) && run.alerts.some(a => !a.resolved)).map(run => {
      const plan = loaded.plans.find(p => p.id === run.planId), alert = run.alerts.find(a => !a.resolved && a.kind === 'extension') ?? run.alerts.find(a => !a.resolved);
      return { id: `run:${run.id}`, kind: 'plan', state: 'pending', runId: run.id, planId: run.planId, unitId: plan?.roles.coordinator.unitId ?? null,
        title: plan?.title ?? '', since: alert.at, chatId: plan?.chatId ?? null, approvalId: alert.approvalId ?? null,
        taskId: null, messageId: alert.messageId, blocking: true, actions: [alert.kind === 'stalled' ? 'stop_step' : 'stop_run', alert.kind === 'no_start' ? 'retry_start' : alert.kind === 'unread' ? 'resend' : 'retry_task'],
        alertId: alert.id, attemptId: alert.attemptId, recipientId: alert.recipientId, expectedRevision: run.revision,
        cause: alert.kind, extension: loaded.extensions.get(alert.extensionId) ?? null };
    }),
  ]);
  const waitingUnits = new Set(waiting.filter((item) => item.state !== 'expired').map((item) => item.unitId).filter(Boolean));
  const allUnits = loaded.units.map((unit) => {
    const published = {
      ...unit,
      status: statusFor({
        malformed: unit.malformed,
        state: unit.state,
        quota: quotaFor(loaded.sessions, unit.id),
        waiting: waitingUnits.has(unit.id),
        activity: activityFor(loaded.sessions, unit.id),
      }),
      // The one state its conversation shows, with its action and the mark on its row and card (B21b).
      live: liveState({ unit, sessions: loaded.sessions, waiting, launch: loaded.launches?.get(unit.id) ?? null, limitWait: loaded.limitWaits?.get(unit.id) ?? null, writerWait: loaded.writerWaits?.get(unit.id) ?? null,
        cut: loaded.cuts?.get(unit.id) ?? null, check: (loaded.checks ?? []).find(item => item.unitId === unit.id) ?? null, now: loaded.at ?? null, turnOf: id => loaded.turns?.[id] ?? null }),
      sessionCount: loaded.sessions.filter(session => session.unitId === unit.id).length,
    };
    delete published.path;
    return published;
  });
  const units = allUnits.filter((unit) => !unit.removed);
  const overseers = units.filter((unit) => unit.role === 'overseer' && !unit.malformed);
  const canonical = overseers.find((unit) => unit.id === 'root:overseer') ?? overseers[0] ?? null;
  const issues = [...loaded.issues];
  for (const extra of overseers) {
    if (canonical && extra.id !== canonical.id) issues.push({ path: extra.path, code: 'duplicate_overseer', message: 'Only one Overseer is canonical.' });
  }
  const leads = [...new Set([canonical?.id, ...units.map((unit) => unit.leadId)].filter(Boolean))];
  const squads = buildSquads(units);
  const listedChats = loaded.chats.filter((chat) => chatListed(chat, query));
  const project = query.project ?? null;
  const visibleUnits = project ? units.filter((unit) => inProjectChain(unit, project, units)) : units;
  visibleUnits.sort(unitOrder);
  const view = {
    mind: { version: PRODUCT_VERSION, machine, project },
    units: visibleUnits,
    leads,
    squads,
    projects: loaded.projects,
    machines: loaded.machines,
    sessions: [...loaded.sessions].sort((left, right) => String(right.registeredAt ?? '').localeCompare(String(left.registeredAt ?? '')) || String(left.id).localeCompare(String(right.id))),
    chats: listedChats,
    groups: loaded.groups.filter((group) => !group.deleted),
    clusters: loaded.groups.filter((group) => !group.deleted),
    canvas: loaded.canvas,
    plans: loaded.audience === 'phone' ? [] : loaded.plans,
    runs: loaded.audience === 'phone' ? [] : loaded.runs.filter(run => ['open', 'stopping'].includes(run.state)),
    tasks: loaded.tasks,
    waiting,
    counts: countsOf(visibleUnits, leads, squads, loaded, listedChats, waiting, issues),
    issues: collectIssues(issues),
    layout: adaptCanvasLayout(loaded.layout?.value),
    layoutRevision: loaded.layout?.revision ?? null,
    settings: loaded.settings?.value ?? { format: 'hivem1nd-settings-v1', look: 'modern', language: 'en' }, // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    settingsRevision: loaded.settings?.revision ?? null,
    messages: loaded.messages,
    editors,
  };
  Object.defineProperty(view, 'allChats', { value: loaded.chats });
  Object.defineProperty(view, 'allUnits', { value: allUnits });
  return view;
}

function countsOf(units, leads, squads, loaded, chats, waiting, issues) {
  const tasks = loaded.tasks;
  return {
    units: units.length,
    leads: leads.length,
    squads: squads.length,
    projects: loaded.projects.length,
    machines: loaded.machines.length,
    sessions: loaded.sessions.length,
    chats: chats.length,
    groups: loaded.groups.filter((group) => !group.deleted).length,
    clusters: loaded.groups.filter((group) => !group.deleted).length,
    waiting: waiting.filter((item) => item.state !== 'expired').length,
    open: tasks.filter((task) => task.status === 'open').length,
    review: tasks.filter((task) => task.status === 'review').length,
    done: tasks.filter((task) => task.status === 'done').length,
    closed: tasks.filter((task) => task.status === 'closed').length,
    unread: authoredMessages(loaded.messages).filter((message) => message.read === false && !loaded.units.some((unit) => unit.removed && unit.id === message.toId) && !loaded.chats.some((chat) => chat.archived && chatIdFromPath(message.path) === chat.id)).length,
    issues: issues.length,
  };
}

function projectRecord(name, product, units, available) {
  const stage = ['alpha', 'beta', 'release'].includes(product?.stage) ? product.stage : null;
  const requirements = product?.requirements;
  const shaped = requirements && ['alpha', 'beta', 'release'].every((key) => Number.isInteger(requirements[key]?.total) && Number.isInteger(requirements[key]?.met));
  return {
    id: name,
    environment: typeof product?.environment === 'string' ? product.environment : null,
    title: typeof product?.title === 'string' ? product.title : name,
    unitIds: units.filter((unit) => unit.scope?.kind === 'project' && unit.scope?.name === name && unit.id).map((unit) => unit.id).sort(),
    available,
    additionId: product?.additionId ?? null,
    origin: product?.origin ?? null,
    pin: product?.pin ?? null,
    product: shaped || stage || typeof product?.updated === 'string'
      ? {
          stage,
          updated: typeof product?.updated === 'string' ? product.updated : null,
          requirements: {
            alpha: counts(requirements?.alpha),
            beta: counts(requirements?.beta),
            release: counts(requirements?.release),
          },
        }
      : null,
  };
}

function counts(value) {
  return {
    total: Number.isInteger(value?.total) && value.total >= 0 ? value.total : 0,
    met: Number.isInteger(value?.met) && value.met >= 0 ? value.met : 0,
  };
}

export async function serviceRecord(context) {
  const sync = await readSync(context);
  return {
    machine: context?.paths?.machine ?? null,
    version: PRODUCT_VERSION,
    originKind: context?.paths?.origin ? 'folder' : null,
    syncState: sync.state,
  };
}

export async function readSync(context) {
  const sync = context.sync ?? null;
  let pendingChanges = 0;
  if (sync) {
    const { listStaged } = await import('../sync/store.mjs');
    pendingChanges = (await listStaged(sync)).length;
  }
  let limits = idleLimits();
  if (context.ledger) {
    const { limitsFor } = await import('../sync/limits.mjs');
    limits = await limitsFor(context.ledger);
  }
  const incoming = await incomingStatus(context, sync);
  const storeApi = sync ? await import('../sync/store.mjs') : null;
  const publication = storeApi ? await storeApi.readSyncFailure(sync) : null;
  const inbound = storeApi ? await storeApi.readInboundFailure(sync) : null;
  const prepared = sync ? await publicationPrepared(sync) : false;
  const queued = sync ? await pendingPacks(sync) : 0;
  let state = 'idle';
  if (inbound) state = 'error';
  else if (limits.state === 'paused') state = 'paused';
  else if (prepared) state = 'publishing';
  else if (publication) state = 'error';
  else if (pendingChanges > 0 || queued > 0) state = 'pending';
  const failure = state === 'error' ? (inbound ?? publication) : null;
  return {
    state,
    pendingChanges,
    limits,
    incoming,
    retryAt: failure ? (failure.retryAt ?? limits.retryAt ?? null) : (limits.retryAt ?? null),
    error: failure ? { code: failure.code, message: failure.message } : null,
  };
}

async function incomingStatus(context, sync) {
  const names = new Set();
  if (context.ledger?.file && context.ledger.store) {
    const { readBytes } = await import('./store.mjs');
    const raw = await readBytes(context.ledger.store, context.ledger.file);
    if (raw) {
      try {
        const data = JSON.parse(raw.toString('utf8'));
        for (const machine of Object.keys(data.incoming ?? {})) names.add(machine);
      } catch {
        names.clear();
      }
    }
  }
  if (sync?.paths?.localDirectory) {
    const root = path.join(sync.paths.localDirectory, 'received', 'pending');
    const machines = await listDurableDirectory(root);
    for (const machine of machines) {
      const files = await listDurableDirectory(path.join(root, machine));
      if (files.some((name) => name.endsWith('.json'))) names.add(machine);
    }
  }
  const limitsFor = context.ledger ? (await import('../sync/limits.mjs')).limitsFor : null;
  const incoming = [];
  for (const machine of [...names].filter((name) => typeof name === 'string' && name.length > 0).sort()) {
    incoming.push({ machine, limits: limitsFor ? await limitsFor(context.ledger, 'receipt', machine) : idleLimits() });
  }
  return incoming;
}

async function pendingPacks(sync) {
  const root = path.join(sync.paths.localDirectory, 'received', 'pending');
  const machines = await listDurableDirectory(root);
  let count = 0;
  for (const machine of machines) {
    const files = await listDurableDirectory(path.join(root, machine));
    count += files.filter((name) => name.endsWith('.json')).length;
  }
  return count;
}

async function publicationPrepared(sync) {
  const file = path.join(sync.paths.localDirectory, 'outgoing', 'publication.json');
  const text = await readDurableFile(file);
  try {
    return JSON.parse(text)?.phase === 'prepared';
  } catch {
    return false;
  }
}

function idleLimits() {
  return {
    messages: { used: 0, max: MESSAGE_MAX, windowSeconds: MESSAGE_WINDOW_MS / 1000 },
    messageBytes: { max: MESSAGE_BYTES_MAX },
    syncBytes: { used: 0, max: SYNC_BYTES_MAX, windowSeconds: SYNC_WINDOW_MS / 1000 },
    state: 'normal',
    retryAt: null,
  };
}

// A 2.x state file names no role; its unit name starts with it, as executor-shop or overseer.
function legacyRole(unit) {
  const name = String(unit ?? '');
  return ROLES.find(role => role !== 'master' && role !== 'custom' && (name === role || name.startsWith(`${role}-`))) ?? null;
}

function readUnit(bytes, relative, issues) {
  const blank = {
    id: null, unit: path.basename(relative, '.md'), alias: null, removed: false, role: null, roleName: null, roleDescription: null, scope: null, leadId: null, job: null, model: null, clusterId: null,
    machine: null, runsIn: null, fresh: null, state: 'in', status: 'unknown', context: '', date: null, branch: null, revision: null,
    sessionIds: [], approvalGrants: [], position: null, malformed: true, path: relative, folders: [],
  };
  if (!bytes) {
    issues.push({ path: relative, code: 'corrupt_resource', message: 'The state could not be read.' });
    return blank;
  }
  try {
    const headers = headerMap(bytes);
    const id = parseUnitId(stateUnitId(bytes, relative));
    // A 2.x seat whose name carries no 3.0 role, such as a builder or a test seat, is shown as an agent.
    const written = headers.get('role');
    const role = written ? validateRole(written) : legacyRole(headers.get('unit') || id.unit) ?? 'agent';
    const custom = role === 'custom' ? stateCustomRole(bytes) : null;
    if (role === 'custom' && !custom) throw new CoreError(422, 'corrupt_resource', 'The custom role has no name or description.');
    const state = headers.get('state');
    if (state !== 'in' && state !== 'out') throw new CoreError(422, 'corrupt_resource', 'The state is not valid.');
    return {
      ...blank,
      id: id.id,
      unit: headers.get('unit') || id.unit,
      alias: headers.get('alias')?.trim() || null,
      removed: headers.get('removed') === 'true',
      role,
      roleName: custom?.name ?? null,
      roleDescription: custom?.description ?? null,
      scope: id.scope,
      leadId: headers.get('lead-id') || null,
      job: headers.get('job') || null,
      model: headers.get('model') || null,
      runsIn: stateRunsIn(bytes),
      fresh: role === 'overseer' ? headers.get('fresh') !== 'false' : null,
      clusterId: isUuid(headers.get('cluster-id')) ? headers.get('cluster-id') : null,
      machine: headers.get('machine') || null,
      state,
      context: bodyText(bytes),
      date: headers.get('date') || null,
      branch: headers.get('branch') || null,
      revision: hashBytes(bytes),
      approvalGrants: parseGrants(headers.get('approvals')),
      // The folders the session works in (4-02): the first is the working folder, the others it may read and write.
      folders: parseFolders(headers.get('folders')),
      malformed: false,
      // The instructions the person wrote in the session setup (B21b); absent when the preset's own text applies.
      ...(() => { try { const value = JSON.parse(headers.get('instructions') ?? 'null'); return typeof value === 'string' && value ? { instructions: value } : {}; } catch { return {}; } })(),
    };
  } catch {
    issues.push({ path: relative, code: 'corrupt_resource', message: 'The state could not be projected.' });
    return blank;
  }
}

// A folder list is a JSON array of absolute paths; anything else reads as none.
function parseFolders(raw) {
  try {
    const value = JSON.parse(raw ?? '[]');
    return Array.isArray(value) && value.every((folder) => typeof folder === 'string' && folder) ? value : [];
  } catch { return []; }
}

function readSession(bytes, relative, now, issues) {
  if (!bytes) return [];
  try {
    const record = JSON.parse(bytes.toString('utf8'));
    const activity = observationFresh(record.activityObservedAt, now) ? record.activity ?? null : null;
    const quota = observationFresh(record.quotaObservedAt, now) ? record.quota ?? null : null;
    const id = record.sessionId || derivedSessionId(record);
    if (!id) {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The session could not be projected.' });
      return [];
    }
    return [{
      id,
      unitId: record.unitId ?? null,
      client: record.client ?? null,
      machine: record.machine ?? null,
      nativeSessionId: record.nativeSessionId ?? null,
      runMode: record.runMode ?? 'chat',
      taskId: record.taskId ?? null,
      launchKind: record.launchKind ?? 'manual-app',
      account: typeof record.account === 'string' ? record.account : null,
      registeredAt: record.registeredAt ?? null,
      // The setup the session started with (B21b); older records have none and show what the unit names.
      setup: record.setup && typeof record.setup === 'object' && !Array.isArray(record.setup) ? record.setup : null,
      // A session opened by a message after the person changed provider, model or effort says what it replaced and which message opened it.
      ...(record.changedFrom && typeof record.changedFrom === 'object' && !Array.isArray(record.changedFrom)
        ? { changedFrom: { client: record.changedFrom.client ?? null, model: record.changedFrom.model ?? null, effort: record.changedFrom.effort ?? null } } : {}),
      ...(typeof record.openedBy === 'string' && record.openedBy ? { openedBy: record.openedBy } : {}),
      activity,
      activityAt: activity ? record.activityObservedAt ?? null : null,
      // Since when the open turn has said nothing (N8).
      quietSince: typeof record.quietSince === 'string' ? record.quietSince : null,
      quota,
      // Why the last turn failed, until the next one starts (D22).
      failure: record.failure && typeof record.failure === 'object' && typeof record.failure.code === 'string'
        ? { code: record.failure.code, at: record.failure.at ?? null, text: record.failure.text ?? null, version: record.failure.version ?? null } : null,
      wake: { enabled: false, deadlineAt: null, pausedReason: null },
      state: 'registered',
    }];
  } catch {
    issues.push({ path: relative, code: 'corrupt_resource', message: 'The session could not be projected.' });
    return [];
  }
}

export function projectMessageBytes(bytes, relative, { units = [], aliases = [], receipts = new Set() } = {}) {
  return readMessageFile(bytes, relative, [], receipts, units, aliases);
}

function readMessageFile(bytes, relative, issues, receipts = new Set(), units = [], aliases = []) {
  if (!bytes) return null;
  try {
    const headers = headerMap(bytes);
    const fileId = path.basename(relative, '.md');
    const id = headers.get('id') || fileId;
    if (!id) throw new Error('missing id');
    // A pointer or an agent's inbox copy of a chat message is not a message of its own: the chat shows the original once.
    if (headers.get('kind') === 'run-pointer' || headers.get('kind') === 'chat-copy') return null;
    const planMessage = isUuid(headers.get('plan-id'));
    return {
      id,
      fromId: planMessage ? headers.get('from-id') : personId(headers.get('from-id') || headers.get('from'), units, aliases),
      channel: 'message',
      authorId: personId(headers.get('from-id') || headers.get('from'), units, aliases),
      ...(headers.has('recipient-ids') ? { recipientIds: JSON.parse(headers.get('recipient-ids')) } : {}),
      requestId: headers.get('request-id') || null,
      ...(planMessage ? { planId: headers.get('plan-id') } : {}),
      ...(headers.get('part-id') ? { partId: headers.get('part-id') } : {}),
      toId: messageToId(headers, relative, units, aliases),
      machine: headers.get('machine') || null,
      timestamp: headers.get('timestamp') || null,
      date: headers.get('date') || null,
      priority: headers.get('priority') === 'urgent' ? 'urgent' : 'normal',
      subject: headers.get('subject') || '',
      body: bodyText(bytes),
      threadId: headers.get('thread-id') || headers.get('thread') || id,
      replyTo: headers.get('reply-to') || null,
      replyRequested: headers.get('reply-requested') === 'true',
      attachments: parseList(headers.get('attachments'), relative, issues),
      kind: headers.get('kind') || 'message',
      operationId: headers.get('operation-id') || null,
      delivery: { state: 'stored', deliveredAt: null, readAt: null },
      read: headers.get('read') === 'true' || receipts.has(id),
      notice: headers.get('notice-key') ? { key: headers.get('notice-key'), resourceId: headers.get('resource-id') || null } : null,
      path: relative,
      archived: relative.includes('/archive/'),
      revision: hashBytes(bytes),
    };
  } catch {
    issues.push({ path: relative, code: 'corrupt_resource', message: 'The message could not be projected.' });
    return null;
  }
}

// A task written without a title line reads as its file name: "027-media-to-disk-and-webp.md" is "Media to disk and webp".
function titleFromFileName(relative) {
  const words = path.basename(String(relative ?? ''), '.md').replace(/^\d+(?:-|$)/, '').replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

function readTask(bytes, relative, units, issues, aliases = []) {
  if (!bytes) return null;
  try {
    const headers = headerMap(bytes);
    // A file in tasks/ without an id header is a brief or a report kept beside a task, not a task.
    if (!headers.get('id') && !headers.get('task-id')) return null;
    const id = parseTaskId(canonicalTaskId(headers.get('id') || headers.get('task-id') || '', relative));
    // A 2.x task may carry a status in its own words (working, pending, a sentence); it is still unfinished work.
    const written = headers.get('status');
    const status = ['open', 'review', 'done', 'closed'].includes(written) ? written : 'open';
    const body = bodyText(bytes);
    const sections = taskSections(body);
    const toId = personId(headers.get('to-id') || headers.get('to'), units, aliases, id.scope);
    const fromId = personId(headers.get('from-id') || headers.get('from'), units, aliases, id.scope);
    const assignee = units.find((unit) => unit.id === toId);
    const lead = units.find((unit) => unit.id === assignee?.leadId);
    const leadLabel = lead?.unit ?? null;
    const dated = headers.get('date') || '';
    const approved = Boolean(assignee?.leadId) && leadApproved(body, leadLabel, dated);
    const reviewable = status === 'review' && isMaster(fromId) && (!assignee?.leadId || approved);
    return {
      id: id.id,
      number: id.number,
      scope: id.scope,
      title: headers.get('title') || titleFromFileName(relative),
      status,
      fromId,
      toId,
      date: headers.get('date') || null,
      requirements: String(headers.get('requirements') || '').split(',').map((item) => item.trim()).filter(Boolean),
      approvedBy: approved ? assignee.leadId : null,
      reviewable,
      revision: hashBytes(bytes),
      request: sections.request,
      report: sections.report,
    };
  } catch {
    issues.push({ path: relative, code: 'corrupt_resource', message: 'The task could not be projected.' });
    return null;
  }
}

async function readChats(mind, messages, issues, reader, sessions = []) {
  const chats = [];
  const entries = await listDurableDirectory(path.join(mind, 'user', 'relay', 'chats'), { withFileTypes: true });
  const byDirectory = messagesByChatDirectory(messages);
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const relative = `user/relay/chats/${entry.name}/chat.md`;
    const bytes = await readSafe(mind, relative);
    if (!bytes) continue;
    try { chats.push(chatRecord(entry.name, bytes, byDirectory.get(entry.name) ?? [], sessions, reader, issues, relative)); }
    catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The chat could not be projected.' });
    }
  }
  return chats;
}

// One chat as the projection shows it. A chat with parts (Start over) shows the last message and the unread count of the part it
// is in; each of its own messages is given the part it belongs to. A chat without parts reads exactly as before.
function chatRecord(name, bytes, own, sessions, reader, issues, relative) {
  const headers = headerMap(bytes);
  const id = headers.get('id') || name;
  const members = parseList(headers.get('members'), relative, issues);
  const createdAt = headers.get('created') || headers.get('created-at') || null;
  const parts = parsePartsHeader(headers.get('parts'), id, createdAt);
  own.sort(messageOrder);
  for (const message of own) {
    if (parts.stored) message.partId = assignPart(parts, message);
    else delete message.partId;
  }
  const inPart = parts.stored ? own.filter((message) => message.partId === parts.current) : own;
  return {
    id,
    title: headers.get('title') || '',
    kind: headers.get('kind') === 'group' ? 'group' : 'direct',
    members,
    pinned: headers.get('pinned') === 'true',
    listed: headers.get('listed') !== 'false',
    archived: headers.get('archived') === 'true',
    ...(headers.get('refusal') ? { refusal: headers.get('refusal') } : {}), // the client the Overseer could not use, until the person writes again (6-09b)
    createdAt,
    revision: hashBytes(bytes),
    lastMessage: inPart[inPart.length - 1] ?? null,
    // The reader's own posts are never unread for the reader.
    unread: inPart.filter((message) => !message.read && message.fromId !== reader).length,
    partId: parts.current,
    partCount: parts.list.length,
    // A conversation is started once any of its parts has a message or a session.
    started: own.length > 0 || sessions.some((session) => members.includes(session.unitId)),
  };
}

// Every message of one chat with the part it belongs to, and the parts the chat has (R2, and what a start reads).
export async function readChatMessages(context, chatId) {
  const { loaded } = await builtProjection(context);
  const chat = loaded.chats.find((item) => item.id === chatId);
  if (!chat) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  const bytes = await readSafe(context.paths.mind, `user/relay/chats/${chatId}/chat.md`);
  const parts = partsOfBytes(bytes, chatId);
  const own = authoredMessages(loaded.messages.filter((message) => (message.chatIds?.includes(chatId) || message.path?.includes(`/chats/${chatId}/`)) && !message.path?.endsWith('/chat.md')))
    .sort(messageOrder).map((message) => ({ ...message, partId: assignPart(parts, message) }));
  return { chat, parts, messages: own };
}

// The chat as it will read once its file holds `bytes`: for the answer and the event of a change made before it is committed.
export async function projectChatWith(context, chatId, bytes) {
  const { loaded } = await builtProjection(context);
  const chat = loaded.chats.find((item) => item.id === chatId);
  if (!chat) throw new CoreError(404, 'chat_not_found', 'The chat does not exist.');
  const own = loaded.messages.filter((message) => message.path?.includes(`/chats/${chatId}/`) && !message.path.endsWith('/chat.md')).map((message) => ({ ...message }));
  // What the later stages of the projection add (its plans and runs) stays as the chat has it now.
  return { ...chat, ...chatRecord(chatId, bytes, own, loaded.sessions ?? [], context.principal?.unitId || 'root:master', [], `user/relay/chats/${chatId}/chat.md`) };
}

// The messages whose path holds `/chats/<name>/`, by name and in message order, without a scan of all of them for each chat.
function messagesByChatDirectory(messages) {
  const byName = new Map();
  for (const message of messages) {
    const file = message.path;
    if (!file || file.endsWith('/chat.md')) continue;
    const seen = new Set();
    for (let at = file.indexOf('/chats/'); at >= 0; at = file.indexOf('/chats/', at + 1)) {
      const end = file.indexOf('/', at + '/chats/'.length);
      if (end < 0) break;
      const name = file.slice(at + '/chats/'.length, end);
      if (seen.has(name)) continue;
      seen.add(name);
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(message);
    }
  }
  return byName;
}

async function readMachines(context, now, issues) {
  const machines = [];
  const origin = context.paths?.origin;
  let entries = [];
  try {
    if (origin) entries = await readdir(path.join(origin, 'machines'), { withFileTypes: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const relative = path.join(origin, 'machines', entry.name, 'service.json');
    try {
      const beat = JSON.parse(await readFile(relative, 'utf8'));
      machines.push({
        id: beat.machine ?? entry.name,
        state: beat.state === 'running' || beat.state === 'stopped' ? beat.state : 'unknown',
        version: beat.version ?? null,
        heartbeatAt: beat.heartbeatAt ?? null,
        answers: answersFor(beat, now),
        clients: sanitizeClients(beat.clients),
        issues: [],
      });
    } catch {
      issues.push({ path: `machines/${entry.name}/service.json`, code: 'corrupt_resource', message: 'The service beat could not be projected.' });
    }
  }
  const { readPublishedSettings } = await import('./settings.mjs');
  for (const machine of await childNames(context.paths.mind, 'user/machines')) {
    try {
      const report = await readPublishedSettings(context, machine);
      const existing = machines.find(item => item.id === machine);
      if (existing) { existing.connectedClients = report?.connectedClients ?? []; continue; }
      if (report) machines.push({ id: machine, state: report.service.state, version: report.service.version, heartbeatAt: null, answers: false,
        clients: report.agents.items.map(item => ({ id: item.id, enabled: item.cli.state === 'connected', installed: item.found })), connectedClients: report.connectedClients ?? [], issues: [] });
    } catch { issues.push({ path: `user/machines/${machine}/settings.json`, code: 'corrupt_resource', message: 'The machine Settings report could not be projected.' }); }
  }
  machines.sort((left, right) => left.id.localeCompare(right.id));
  return machines;
}

function sanitizeClients(value) {
  if (!Array.isArray(value)) return [];
  const records = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || !CLIENTS.includes(item.id)) continue;
    if (typeof item.installed !== 'boolean') continue;
    const installed = item.installed === true;
    records.push({ id: item.id, enabled: installed && item.enabled === true, installed });
  }
  return records;
}

async function readJsonRecord(mind, relative, format, issues) {
  const bytes = await readSafe(mind, relative);
  if (!bytes) return null;
  try {
    const value = JSON.parse(bytes.toString('utf8'));
    if (value.format !== format) throw new Error('format');
    return { value, revision: hashBytes(bytes) };
  } catch {
    issues.push({ path: relative, code: 'corrupt_resource', message: 'The record could not be projected.' });
    return { value: null, revision: null };
  }
}

function buildSquads(units) {
  const groups = new Map();
  for (const unit of units) {
    if (!unit.id || unit.malformed) continue;
    const key = unit.leadId ? `lead:${unit.leadId}` : `loose:${unit.scope?.kind ?? 'root'}:${unit.scope?.name ?? 'root'}`;
    const group = groups.get(key) ?? { id: key, leadId: unit.leadId ?? null, scope: unit.scope, members: [], rollup: { working: 0, idle: 0, waiting: 0, out: 0, attention: 0 } };
    group.members.push(unit.id);
    if (unit.status === 'quota' || unit.status === 'unknown') group.rollup.attention += 1;
    else if (group.rollup[unit.status] !== undefined) group.rollup[unit.status] += 1;
    groups.set(key, group);
  }
  return [...groups.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function collectionItems(view, name, query = {}) {
  if (name === 'plans') return view.plans;
  if (name === 'runs') return view.runs;
  if (name === 'units') return query.archived != null ? view.allUnits.filter((unit) => unit.removed === query.archived) : view.units;
  if (name === 'leads') return view.units.filter((unit) => view.leads.includes(unit.id));
  if (name === 'squads') return view.squads;
  if (name === 'machines') return view.machines;
  if (name === 'projects') return view.projects;
  if (name === 'sessions') return view.sessions;
  if (name === 'chats') return view.chats;
  if (name === 'groups' || name === 'clusters') return view.clusters;
  if (name === 'tasks') return view.tasks;
  if (name === 'waiting') return view.waiting;
  if (name === 'mailboxes') return mailboxSummaries(view.messages).map((box) => ({ ...box, archived: view.allUnits.some((unit) => unit.id === box.unitId && unit.removed) }))
    .filter((box) => box.archived === (query.archived ?? false));
  if (name === 'messages') return selectMessages(view.messages, query);
  return [];
}

function matchesQuery(item, name, query) {
  if (query.q && !searchText(item, name).toLowerCase().includes(query.q)) return false;
  if (name === 'tasks' && (query.status == null || query.status === '')) {
    if (item.status === 'closed') return false;
  } else if (query.status && !query.status.includes(item.status)) return false;
  if (query.unitId && item.unitId !== query.unitId && item.id !== query.unitId && item.toId !== query.unitId && !(Array.isArray(item.members) && item.members.includes(query.unitId))) return false;
  if (query.machine && item.machine !== query.machine) return false;
  if (query.leadId && item.leadId !== query.leadId) return false;
  if (query.state && name !== 'messages' && item.state !== query.state) return false;
  if (query.kind && item.kind !== query.kind) return false;
  if (query.pinned != null && item.pinned !== query.pinned) return false;
  return true;
}

function queryFlag(value, allowEmpty = true) {
  if (value == null || (allowEmpty && value === '')) return null;
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  throw new CoreError(422, 'invalid_query', 'The boolean filter is not valid.');
}

function chatListed(chat, query) {
  if (query.archived != null) {
    if (chat.archived !== query.archived) return false;
    if (query.archived) return query.listed == null || chat.listed === query.listed;
  } else if (chat.archived) return false;
  if (query.listed == null) return chat.listed !== false;
  return chat.listed === query.listed;
}

function searchText(item, name) {
  if (name === 'units' || name === 'leads') {
    return [item.unit, item.alias, item.job, item.context].filter((value) => typeof value === 'string').join(' ');
  }
  if (name === 'messages') return `${item.subject ?? ''} ${item.body ?? ''}`;
  if (name === 'tasks') return `${item.number ?? ''} ${item.title ?? ''} ${item.report ?? ''}`;
  return `${item.title ?? ''} ${item.id ?? ''} ${item.unit ?? ''}`;
}

function normalizeFilters(query) {
  const filters = {};
  for (const key of ['q', 'project', 'machine', 'leadId', 'status', 'unitId', 'listed', 'pinned', 'archived', 'state', 'kind', 'chatId', 'mailboxId', 'before', 'part']) {
    if (query[key] !== undefined) filters[key] = query[key];
  }
  return filters;
}

function messageToId(headers, relative, units, aliases) {
  const explicit = String(headers.get('to-id') ?? '').trim();
  const legacy = String(headers.get('to') ?? '').trim();
  const pathChat = chatMessageId(relative);
  const named = [chatDestination(explicit), chatDestination(legacy)].filter(Boolean);
  if (named.length > 0) return pathChat && named.every((id) => id === pathChat) ? `chat:${pathChat}` : null;
  if (pathChat && (explicit === 'chat' || legacy === 'chat')) return `chat:${pathChat}`;
  return personId(explicit || legacy, units, aliases);
}

function chatDestination(value) {
  const match = /^chat:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(String(value ?? '').trim());
  return match ? match[1].toLowerCase() : null;
}

function chatMessageId(relative) {
  const match = /^user\/relay\/chats\/([^/]+)\/([^/]+)\.md$/.exec(String(relative ?? '').replaceAll('\\', '/'));
  if (!match || match[2] === 'chat' || !isUuid(match[1])) return null;
  return match[1];
}

function personId(value, units = [], aliases = [], scope = null) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (!text) return null;
  if (resolvePerson(text, { aliases }) || text === 'root:master') return 'root:master';
  if (scope) {
    try { return resolveUnit(text, { units: units.filter((unit) => !unit.malformed).map((unit) => ({ ...unit, unitId: unit.id })), scope, aliases }).unitId; }
    catch { return null; }
  }
  // Most senders are written as a unit name, which is not a unit id: parseUnitId throws for it, and building that error for
  // every message of a large M1ND cost more than the rest of the projection. Only text shaped like an id is parsed.
  let parsed = null;
  if (/^(?:root|env|project):/.test(text)) {
    try { parsed = parseUnitId(text); } catch { parsed = null; }
  }
  if (parsed) {
    if (parsed.id === 'root:master') return 'root:master';
    return units.some((unit) => unit.id === parsed.id) ? parsed.id : null;
  }
  const matches = unitsNamed(units).get(text.toLowerCase());
  return matches?.length === 1 ? matches[0].id : null;
}

// The units by lower-case name, kept for the array they were read from so a message does not scan and lower-case every unit.
const namedUnits = new WeakMap();
function unitsNamed(units) {
  const known = namedUnits.get(units);
  if (known && known.size === units.length) return known.index;
  const index = new Map();
  for (const unit of units) {
    if (unit.malformed || typeof unit.unit !== 'string') continue;
    const name = unit.unit.toLowerCase();
    if (index.has(name)) index.get(name).push(unit);
    else index.set(name, [unit]);
  }
  namedUnits.set(units, { size: units.length, index });
  return index;
}

function personQuestions(units, aliases = []) {
  const labels = new Set(['user', 'master', ...aliases.map((alias) => String(alias).trim().toLowerCase()).filter(Boolean)]);
  const items = [];
  for (const unit of units) {
    if (unit.malformed || unit.scope?.kind === 'project') continue;
    for (const line of String(unit.context ?? '').split(/\r?\n/)) {
      const match = line.match(/^Waiting on (?:the )?([^:]+): (.+)$/i);
      if (!match || !labels.has(match[1].trim().toLowerCase().replace(/^person:/, ''))) continue;
      for (const title of match[2].split(';').map((part) => part.trim()).filter(Boolean)) {
        items.push({
          id: `question:${unit.id}:${hashText(title)}`,
          kind: 'question',
          state: 'pending',
          unitId: unit.id,
          title,
          since: unit.date ?? '',
          chatId: null,
          approvalId: null,
          taskId: null,
          messageId: null,
          blocking: true,
        });
      }
    }
  }
  return items;
}

function messageInScope(message, scope) {
  if (scope.chatId && !message.chatIds?.includes(scope.chatId) && !message.path?.includes(`/chats/${scope.chatId}/`)) return false;
  if (scope.mailboxId) {
    const encoded = Buffer.from(String(scope.mailboxId)).toString('base64url');
    if (message.toId !== scope.mailboxId && !message.path?.includes(`/archive/by-unit/${encoded}/`)) return false;
  }
  return true;
}

function selectMessages(messages, query) {
  let items = messages.filter((message) => !message.path?.endsWith('/chat.md'));
  if (query.chatId) items = items.filter((message) => message.chatIds?.includes(query.chatId) || message.path?.includes(`/chats/${query.chatId}/`));
  // Only a chat with parts has more than one; the messages of the others are all of its one part.
  if (query.chatId && query.partFilter?.parts.stored) {
    const { parts, wanted } = query.partFilter;
    items = items.map((message) => ({ ...message, partId: assignPart(parts, message) })).filter((message) => message.partId === wanted);
  }
  if (query.mailboxId) {
    const encoded = Buffer.from(String(query.mailboxId)).toString('base64url');
    items = items.filter((message) => message.toId === query.mailboxId || message.path?.includes(`/archive/by-unit/${encoded}/`));
    const state = query.state ?? 'unread';
    if (state === 'unread') items = items.filter((message) => !message.read && !message.archived);
    else if (state === 'read') items = items.filter((message) => message.read || message.archived);
    else if (state !== 'all') throw new CoreError(422, 'invalid_query', 'The message state is not valid.');
  }
  return authoredMessages(items);
}

function mailboxSummaries(messages) {
  const groups = new Map();
  for (const message of authoredMessages(messages)) {
    if (!message.toId || message.path?.includes('/chats/')) continue;
    const group = groups.get(message.toId) ?? { id: message.toId, unitId: message.toId, unread: 0, total: 0 };
    group.total += 1;
    if (!message.read && !message.archived) group.unread += 1;
    groups.set(message.toId, group);
  }
  return [...groups.values()].sort((left, right) => left.unitId.localeCompare(right.unitId));
}

function inProjectChain(unit, project, units) {
  if (unit.scope?.id === `project:${project}`) return true;
  if (unit.scope?.kind === 'root' || unit.role === 'overseer' || unit.role === 'master') return true;
  if (unit.scope?.kind === 'environment') return units.some((item) => item.scope?.id === `project:${project}` && item.leadId === unit.id);
  return false;
}

function unitOrder(left, right) {
  const rank = (unit) => (unit.status === 'idle' || unit.status === 'out' ? 1 : 0);
  return rank(left) - rank(right) || String(left.unit).localeCompare(String(right.unit)) || String(left.id).localeCompare(String(right.id));
}

function messageOrder(left, right) {
  const a = left.timestamp || left.date || '';
  const b = right.timestamp || right.date || '';
  return a.localeCompare(b) || String(left.id).localeCompare(String(right.id));
}

function activityFor(sessions, unitId) {
  const session = sessions.find((item) => item.unitId === unitId);
  if (!session) return null;
  return session.activity ?? null;
}

function quotaFor(sessions, unitId) {
  return sessions.find((item) => item.unitId === unitId)?.quota ?? null;
}

function isMaster(id) {
  return id === 'root:master' || id === 'user' || id === 'master';
}

function parseGrants(value) {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(({ id, action, pattern, grantedAt, grantedBy }) => {
      const fields = { 'process.run': ['command', 'cwd'], 'file.write': ['resource', 'path'], 'network.request': ['method', 'origin', 'path'] }[action];
      if (!fields || !pattern || typeof pattern !== 'object' || fields.some(key => typeof pattern[key] !== 'string')) return null;
      return { id, action, pattern: Object.fromEntries(fields.map(key => [key, pattern[key]])), grantedAt, grantedBy };
    }).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function headerMap(bytes) {
  const text = bytes.toString('utf8');
  const end = text.indexOf('\n\n') >= 0 ? text.indexOf('\n\n') : text.length;
  const headers = new Map();
  for (const line of text.slice(0, end).split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }
  return headers;
}

function bodyText(bytes) {
  const text = bytes.toString('utf8');
  const split = text.split(/\r?\n\r?\n/);
  return split.length > 1 ? split.slice(1).join('\n\n') : '';
}

async function scopeRoots(mind) {
  const roots = [{ state: 'user/state', tasks: 'user/tasks', inbox: 'user/inbox', archive: 'user/relay/archive' }];
  for (const name of await childNames(mind, 'user/envs')) {
    roots.push({
      state: `user/envs/${name}/state`,
      tasks: `user/envs/${name}/tasks`,
      inbox: `user/envs/${name}/inbox`,
      archive: `user/envs/${name}/archive`,
    });
  }
  for (const name of await childNames(mind, 'user/projects')) {
    roots.push({
      state: `user/projects/${name}/state`,
      tasks: `user/projects/${name}/tasks`,
      inbox: `user/projects/${name}/inbox`,
      archive: `user/projects/${name}/archive`,
    });
  }
  return roots;
}

async function childNames(root, relative) {
  const directory = path.join(root, ...relative.split('/'));
  const entries = await listDurableDirectory(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).map((entry) => entry.name).sort();
}

function derivedSessionId(record) {
  if (!record?.machine || !record.client || !record.nativeSessionId || !record.unitId) return '';
  return uuidV8(['session', record.machine, record.client, record.nativeSessionId, record.unitId]);
}

function mergeSessions(observed, statuses, wakes) {
  const byId = new Map();
  for (const session of observed) {
    if (!session?.id) continue;
    const previous = byId.get(session.id);
    if (!previous || String(session.registeredAt ?? '') >= String(previous.registeredAt ?? '')) byId.set(session.id, { ...session });
  }
  for (const status of statuses) {
    const session = byId.get(status.sessionId);
    if (!session) continue;
    if (!session.statusAt || String(status.at ?? '') >= String(session.statusAt)) {
      const same = session.statusAt === status.at && session.state === status.state;
      session.state = status.state;
      session.statusAt = status.at;
      // When and why a session ended, for the line that closes it in its conversation. Two records of the same moment keep the reason one gives.
      session.endedAt = ['stopped', 'failed'].includes(status.state) ? status.at ?? null : null;
      session.endReason = ['stopped', 'failed'].includes(status.state) ? status.reason ?? (same ? session.endReason ?? null : null) : null;
      if (status.servedPorts) session.servedPorts = status.servedPorts;
    }
  }
  for (const session of observed.filter((session) => session.launchKind === 'cli')) {
    const current = byId.get(session.id);
    if (current && current.unitId === session.unitId && current.nativeSessionId === session.nativeSessionId) {
      Object.assign(current, { launchKind: 'cli', runMode: session.runMode, taskId: session.taskId });
    }
  }
  for (const session of byId.values()) {
    const matches = wakes.filter((item) => item.unitId === session.unitId
      && item.nativeSessionId === session.nativeSessionId && item.client === session.client && item.machine === session.machine);
    if (matches.length) {
      const deadlineAt = matches.map((item) => item.deadlineAt).filter((value) => Number.isFinite(Date.parse(value)))
        .sort((left, right) => Date.parse(left) - Date.parse(right))[0] ?? null;
      session.wake = {
        enabled: matches.every((item) => item.enabled === true && !item.pausedReason && Number.isFinite(Date.parse(item.deadlineAt))),
        deadlineAt,
        pausedReason: matches.find((item) => item.pausedReason)?.pausedReason ?? null,
      };
    }
    delete session.statusAt;
  }
  return [...byId.values()];
}

async function readStatuses(mind, issues) {
  const statuses = [];
  const files = (await filesUnder(mind, 'user/relay/session-status')).filter((relative) => relative.endsWith('.json'));
  await eachFile(mind, files, (bytes, relative) => {
    if (!bytes) return;
    try {
      const record = JSON.parse(bytes.toString('utf8'));
      if (!record.sessionId || !record.state) throw new Error('status');
      // The ports a stopped session's own processes were serving (board 10-2, E:12.1), as the stop found them.
      const served = Array.isArray(record.servedPorts) ? record.servedPorts.filter((port) => Number.isInteger(port) && port > 0 && port < 65536).slice(0, 16) : [];
      statuses.push({ sessionId: record.sessionId, state: record.state, at: record.at ?? '', ...(typeof record.reason === 'string' ? { reason: record.reason } : {}), ...(served.length ? { servedPorts: served } : {}) });
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The session status could not be projected.' });
    }
  });
  return statuses;
}

async function readWake(paths, issues) {
  const mind = paths.mind;
  const policies = [];
  const files = (await filesUnder(mind, 'user/relay/wake/policies')).filter((relative) => relative.endsWith('.json'));
  await eachFile(mind, files, (bytes, relative) => {
    if (!bytes) return;
    try {
      const record = acceptedPolicy(paths, path.basename(relative, '.json'), JSON.parse(bytes.toString('utf8')));
      if (!record) return;
      const binding = record.binding ?? {};
      policies.push({
        unitId: binding.unitId ?? null,
        nativeSessionId: binding.nativeSessionId ?? null,
        client: binding.client ?? null,
        machine: binding.machine ?? null,
        enabled: record.enabled === true,
        deadlineAt: record.deadlineAt ?? null,
        pausedReason: record.pausedReason ?? null,
      });
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The wake policy could not be projected.' });
    }
  });
  return policies;
}

async function readReceipts(mind, issues) {
  const byReader = new Map();
  const files = (await filesUnder(mind, 'user')).filter((relative) => relative.includes('/read/') && relative.endsWith('.json'));
  await eachFile(mind, files, (bytes, relative) => {
    if (!bytes) return;
    try {
      const record = JSON.parse(bytes.toString('utf8'));
      const reader = typeof record.unitId === 'string' ? record.unitId : 'root:master';
      const ids = byReader.get(reader) ?? new Map();
      if (typeof record.messageId === 'string') ids.set(record.messageId, record.at ?? null);
      if (Array.isArray(record.messageIds)) {
        for (const id of record.messageIds) {
          if (typeof id === 'string') ids.set(id, record.at ?? null);
        }
      }
      byReader.set(reader, ids);
      const scope = record.format === 'hivem1nd-chat-read-v1' && record.chatId && relative.startsWith(`user/relay/chats/${record.chatId}/read/${Buffer.from(reader).toString('base64url')}/`) // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
        ? record.chatId : record.format === 'hivem1nd-mailbox-receipt-v1' && record.mailboxId === reader ? 'mailbox' : null; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      if (scope && validReceiptTime(record.at)) {
        const times = byReader.get(`${scope}:${reader}`) ?? new Map();
        for (const id of record.messageIds ?? []) {
          if (typeof id === 'string' && (!times.has(id) || record.at < times.get(id))) times.set(id, record.at);
        }
        byReader.set(`${scope}:${reader}`, times);
      }
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The read receipt could not be projected.' });
    }
  });
  return byReader;
}

function validReceiptTime(at) {
  return typeof at === 'string' && Number.isFinite(Date.parse(at));
}

async function readPendingApprovals(mind, issues, now) {
  const items = [];
  for (const relative of await filesUnder(mind, 'user/relay/approvals')) {
    if (!relative.endsWith('/request.json')) continue;
    const bytes = await readSafe(mind, relative);
    if (!bytes) continue;
    try {
      const request = JSON.parse(bytes.toString('utf8'));
      const resultBytes = await readSafe(mind, relative.replace(/request\.json$/, 'result.json'));
      const result = resultBytes ? JSON.parse(resultBytes.toString('utf8')) : null;
      if (['approved', 'denied', 'cancelled'].includes(result?.state)) continue;
      const expired = result?.state === 'expired' || Date.parse(request.expiresAt) <= now;
      const answers = await filesUnder(mind, relative.replace(/request\.json$/, 'answers'));
      const state = expired ? 'expired' : answers.some((file) => file.endsWith('.json')) ? 'answering' : 'pending';
      items.push({ id: 'approval:' + request.id, kind: 'approval', state,
        desktopOnly: request.action === 'plan.message.extend' || classifyApprovalAction(request.action, request.pattern).desktopOnly,
        unitId: request.unitId ?? null, title: request.display ?? request.action ?? '',
        since: request.requestedAt ?? '', chatId: request.chatId ?? null, approvalId: request.id ?? null,
        taskId: null, messageId: null, blocking: !expired });
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The approval could not be projected.' });
    }
  }
  return items;
}

async function readUndo(mind, issues) {
  const grouped = new Map();
  const files = (await filesUnder(mind, 'user/relay/task-undo')).filter((relative) => relative.endsWith('.json'));
  await eachFile(mind, files, (bytes, relative) => {
    if (!bytes) return;
    try {
      const record = JSON.parse(bytes.toString('utf8'));
      if (!record?.taskId) return;
      const list = grouped.get(record.taskId) ?? [];
      list.push(record);
      grouped.set(record.taskId, list);
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The undo record could not be projected.' });
    }
  });
  const latest = new Map();
  for (const [taskId, records] of grouped) {
    const reversed = new Set(records.filter((record) => record.kind === 'undo' && record.undoOf).map((record) => record.undoOf));
    const chosen = records
      .filter((record) => record.kind === 'status' && record.afterRevision && !reversed.has(record.id))
      .sort((left, right) => {
        const delta = Date.parse(left.at ?? '') - Date.parse(right.at ?? '');
        if (Number.isFinite(delta) && delta !== 0) return delta;
        return String(left.id).localeCompare(String(right.id));
      })
      .at(-1);
    if (chosen) latest.set(taskId, chosen);
  }
  return latest;
}

function taskUndoAvailable(task, record, actor) {
  if (!task || !record || !actor) return false;
  if (record.afterRevision !== task.revision) return false;
  return actor === record.actor || actor === task.fromId;
}

async function readApprovals(mind, issues) {
  const files = (await filesUnder(mind, 'user/relay/approvals')).filter((relative) => relative.endsWith('.json'));
  await eachFile(mind, files, (bytes, relative) => {
    if (!bytes) return;
    try {
      JSON.parse(bytes.toString('utf8'));
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The approval could not be projected.' });
    }
  });
}

function taskSections(body) {
  const request = sectionText(body, 'Request');
  const report = sectionText(body, 'Report');
  if (request == null && report == null) return { request: body, report: body };
  return { request: request ?? '', report: report ?? '' };
}

const SECTION_PATTERNS = new Map(['Request', 'Report'].map((name) => [name, new RegExp(`(?:^|\\n)## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`)]));

function sectionText(body, name) {
  const match = body.match(SECTION_PATTERNS.get(name));
  return match ? match[1].trim() : null;
}

function parseList(value, relative, issues) {
  if (!value) return [];
  const trimmed = value.trim();
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (!Array.isArray(parsed)) throw new Error('list');
      return parsed.map((item) => (typeof item === 'string' || (item && typeof item === 'object') ? item : canonicalJson(item)));
    } catch {
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The list could not be projected.' });
      return [];
    }
  }
  return trimmed.split(',').map((item) => item.trim()).filter(Boolean);
}

async function filesUnder(root, relative) {
  const current = build.getStore();
  if (current && current.root === root && (relative === 'user' || relative.startsWith('user/'))) {
    current.listing ??= (async () => {
      const everything = [];
      await walk(path.join(root, 'user'), 'user', everything);
      return everything;
    })();
    const all = await current.listing;
    if (relative === 'user') return [...all];
    const prefix = `${relative}/`;
    return all.filter((file) => file.startsWith(prefix));
  }
  const found = [];
  await walk(path.join(root, ...relative.split('/')), relative, found);
  return found;
}

async function walk(directory, relative, found) {
  const entries = await listDurableDirectory(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const next = `${relative}/${entry.name}`;
    if (entry.isDirectory()) await walk(path.join(directory, entry.name), next, found);
    else if (entry.isFile()) found.push(next);
  }
}

async function readSafe(root, relative) {
  return readDurableFile(path.join(root, ...relative.split('/')));
}

// Starts up to READ_AHEAD reads at once and hands the results to `visit` in the order of `items`, so what is built from them does
// not depend on which read finished first. A read that fails is raised when its turn comes.
async function eachRead(items, read, visit) {
  const reads = [];
  let started = 0;
  for (let index = 0; index < items.length; index++) {
    for (; started < items.length && started < index + READ_AHEAD; started++) {
      reads[started] = read(items[started]);
      reads[started].catch(() => {});
    }
    const result = await reads[index];
    reads[index] = null;
    visit(result, items[index]);
  }
}

function eachFile(root, relatives, visit) {
  return eachRead(relatives, (relative) => readSafe(root, relative), visit);
}

function boundLimit(limit) {
  const value = limit === undefined ? 50 : Number(limit);
  if (!Number.isSafeInteger(value) || value < 1 || value > 200) throw new CoreError(422, 'invalid_query', 'The page limit must be from 1 to 200.');
  return value;
}

function encodeCursor(payload) {
  const encoded = Buffer.from(canonicalJson(payload)).toString('base64url');
  if (encoded.length > 1024) throw new CoreError(400, 'invalid_cursor', 'The page cursor is too large.');
  return encoded;
}

function decodeCursor(cursor) {
  if (typeof cursor !== 'string' || cursor.length === 0 || cursor.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(cursor)) {
    throw new CoreError(400, 'invalid_cursor', 'The page cursor is not valid.');
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (parsed.contract !== 'hivem1nd-gui-v3' || typeof parsed.filters !== 'string' || typeof parsed.snapshot !== 'string') { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      throw new Error('shape');
    }
    return parsed;
  } catch (error) {
    if (error instanceof CoreError) throw error;
    throw new CoreError(400, 'invalid_cursor', 'The page cursor is not valid.');
  }
}
