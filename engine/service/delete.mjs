// Delete for good (4-11a): a conversation, or a room, leaves this M1ND. Archive keeps everything and can be undone; this removes the
// unit's records, the chats with their messages, parts and receipts, and what only they point to, and it has no Undo.
//
// The files go in groups of at most CHUNK, the bulk of them (messages, receipts, notices, the agent's inbox) first, and the records
// that name the conversation last, in one transaction: the state of the unit and the chat file stay until the end, so a call that
// stopped halfway can be made again and finishes. The last transaction carries the receipt of the call.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { durableFileFailure, listDurableDirectory, removeDurableDirectory, removeDurableFile } from '../relan/durable-files.mjs';
import { CoreError, canonicalJson, canonicalTaskId, inboxDirectory, parseTaskId, parseUnitId, taskDirectory } from './identity.mjs';
import { readUnitState, readUnitStates, stateHeader } from './state.mjs';
import { checkRevision, commitChange, readBytes, revisionOf, withLocalChanges, withLocks } from './store.mjs';
import { adaptCanvasLayout, readCanvasRecords } from './canvas.mjs';
import { MESSAGE_ASSETS } from './message-parts.mjs';
import { loadGroup, prepareUnitMembershipRemoval } from './groups.mjs';
import { archiveNotePath } from './clusters.mjs';
import { readProjection, readSessions } from './projection.mjs';

const CHUNK = 200;
const absolute = (context, relative) => path.join(context.paths.mind, ...relative.split('/'));

// The files under a folder of the M1ND; the folders met (and the folder itself) go in `folders`, to be removed once they are empty.
async function files(context, relative, found = [], folders = null) {
  for (const entry of await listDurableDirectory(absolute(context, relative), { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`;
    if (entry.isDirectory()) await files(context, child, found, folders);
    else found.push(child);
  }
  folders?.push(absolute(context, relative));
  return found;
}

// The same for a folder anywhere (the local folders of this computer).
async function filesAt(directory, found = [], folders = null) {
  for (const entry of await listDurableDirectory(directory, { withFileTypes: true })) {
    const child = path.join(directory, entry.name);
    if (entry.isDirectory()) await filesAt(child, found, folders);
    else found.push(child);
  }
  folders?.push(directory);
  return found;
}

// The folders the delete emptied go, deepest first. One that still holds something (a message that arrived meanwhile) stays.
async function removeFolders(context, folders) {
  for (const folder of [...new Set(folders)].sort((left, right) => right.length - left.length)) {
    await removeDurableDirectory(folder, { store: context.store }).catch((error) => { if (!error?.code) throw error; });
  }
}

async function removal(context, relative) {
  const recordPath = absolute(context, relative), before = await readBytes(context.store, recordPath);
  return before ? { resource: relative, recordPath, beforeRevision: revisionOf(before), afterBytes: null, operation: 'delete' } : null;
}

async function put(context, relative, before, value) {
  return { resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(before), beforeBytes: before, afterBytes: Buffer.from(`${canonicalJson(value)}\n`) };
}

function checked(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !['confirmed', 'expectedRevision', 'machine'].includes(key))) {
    throw new CoreError(422, 'invalid_body', 'The body is not valid.');
  }
  if (input.confirmed !== true) throw new CoreError(422, 'confirmation_required', 'Deleting for good requires confirmation.');
  if (typeof input.expectedRevision !== 'string' || !input.expectedRevision) throw new CoreError(422, 'invalid_body', 'The expected revision is required.');
  if (Object.hasOwn(input, 'machine') && typeof input.machine !== 'string') throw new CoreError(422, 'invalid_body', 'The machine is not valid.');
}

// What the messages of some chats left beside them: the delivery records, the notices, and the pictures and widgets only they show.
async function messageTrail(context, view, chatIds) {
  const chats = new Set(chatIds), found = [], messages = view.messages.filter((message) => chats.has(chatOf(message.path)));
  const keep = new Set(view.messages.filter((message) => !chats.has(chatOf(message.path))).flatMap(assetsOf));
  const names = new Set();
  for (const message of messages) {
    const fanout = `user/relay/fanout/${message.id}.json`, bytes = await readBytes(context.store, absolute(context, fanout));
    if (!bytes) continue;
    found.push(fanout);
    try { for (const notice of JSON.parse(bytes.toString('utf8')).notices ?? []) names.add(`user/relay/notices/${Buffer.from(String(notice.key)).toString('base64url')}.json`); } catch { /* A damaged record has no notices to follow. */ }
  }
  found.push(...names);
  for (const message of messages) for (const asset of assetsOf(message)) if (!keep.has(asset)) found.push(asset);
  return [...new Set(found)];
}

// The copies of a chat's messages in the inboxes of its members name the chat in a header; they go with it.
async function inboxCopies(context, members, chatId) {
  const found = [];
  for (const member of members) {
    let parsed; try { parsed = parseUnitId(member); } catch { continue; }
    if (parsed.id === 'root:master') continue;
    for (const directory of new Set([inboxDirectory(parsed), `user/inbox/${parsed.unit}`])) {
      for (const file of await files(context, directory)) {
        const bytes = await readBytes(context.store, absolute(context, file));
        if (bytes?.toString('utf8').split(/\r?\n\r?\n/, 1)[0].includes(`chat-id: ${chatId}`)) found.push(file);
      }
    }
  }
  return found;
}

const chatOf = (relative) => /^user\/relay\/chats\/([^/]+)\//.exec(String(relative ?? '').replaceAll('\\', '/'))?.[1] ?? null;
const assetsOf = (message) => (message.attachments ?? []).filter((part) => ['image', 'widget', 'widget-file'].includes(part?.kind) && typeof part.path === 'string').map((part) => `${MESSAGE_ASSETS}/${part.path}`);

// The plans of the conversation: the ones whose every assignment is this unit go with it, with their runs; a plan that anyone else (another
// unit, or a client program) also takes part in stays as it is, and so do its tasks.
async function planTrail(context, unitId, folders) {
  const solo = new Set(), shared = new Set(), files_ = [], runIds = new Set(), open = [];
  for (const entry of await listDurableDirectory(absolute(context, 'user/gui/plans'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let plan = null;
    try { plan = JSON.parse((await readBytes(context.store, absolute(context, `user/gui/plans/${entry.name}/plan.json`))).toString('utf8')); } catch { continue; }
    const assignments = [...(plan.tasks ?? []).map((task) => task.assignment), ...Object.values(plan.roles ?? {})];
    if (assignments.length && assignments.every((item) => item?.kind === 'unit' && item.unitId === unitId)) {
      solo.add(entry.name);
      files_.push(...await files(context, `user/gui/plans/${entry.name}`, undefined, folders));
    } else for (const task of plan.tasks ?? []) shared.add(task.id);
  }
  for (const entry of await listDurableDirectory(absolute(context, 'user/gui/runs'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    let run = null;
    try { run = JSON.parse((await readBytes(context.store, absolute(context, `user/gui/runs/${entry.name}/run.json`))).toString('utf8')); } catch { continue; }
    if (!solo.has(run.planId)) continue;
    runIds.add(entry.name);
    if (['open', 'stopping'].includes(run.state)) open.push(entry.name);
    files_.push(...await files(context, `user/gui/runs/${entry.name}`, undefined, folders));
  }
  return { planIds: solo, shared, files: files_, runIds, open };
}

// The tasks addressed to this unit alone. A task of a plan that stays stays too.
async function ownTasks(context, view, unitId, shared) {
  const mine = new Set(view.tasks.filter((task) => task.toId === unitId).map((task) => task.id));
  if (!mine.size) return [];
  const found = [], seen = new Set();
  for (const task of view.tasks.filter((item) => mine.has(item.id) && !shared.has(item.id))) {
    for (const directory of new Set([taskDirectory(task.scope), 'user/tasks'])) {
      if (seen.has(directory)) continue;
      seen.add(directory);
      for (const name of (await listDurableDirectory(absolute(context, directory))).filter((item) => item.endsWith('.md') && !item.includes('.conflict-'))) {
        const relative = `${directory}/${name}`, bytes = await readBytes(context.store, absolute(context, relative));
        const header = new Map((bytes?.toString('utf8').split(/\r?\n\r?\n/, 1)[0] ?? '').split(/\r?\n/).map((line) => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]));
        let id = null;
        try { id = parseTaskId(canonicalTaskId(header.get('id') || header.get('task-id') || '', relative)).id; } catch { continue; }
        if (mine.has(id) && !shared.has(id)) found.push(relative);
      }
    }
  }
  return found;
}

// What this computer kept of the conversation outside the M1ND, and only that: a record belongs to it when its own name or its owner
// field is the unit, one of its chats, sessions, start requests, plans or runs, or when it is a finished transaction that wrote one of
// the files deleted (the delete's own included). A record of another unit, or a receipt of another chat, that merely mentions the id
// stays. The sync queue (staging) is left: the deletions in it still have to travel.
async function sweepLocal(context, { ids, sessionIds, requestIds, runIds, ownPaths, ownFolders, ownCommits }) {
  const local = context.store.localDirectory, folders = [];
  const read = async (file) => { const bytes = await readBytes(context.store, file); return bytes && bytes.length <= 4_000_000 ? bytes.toString('utf8') : null; };
  const jsonOf = (text) => { try { return JSON.parse(text); } catch { return null; } };
  const owned = new Set([...ids, ...sessionIds, ...requestIds, ...runIds]);
  const isOwned = (value) => typeof value === 'string' && owned.has(value);
  // A file is the conversation's own when it was deleted for it, lies in a folder emptied for it, or lies in this computer's folder of one of
  // its sessions, runs or starts (the id is the name).
  const ownsPath = (file) => {
    const resolved = path.resolve(file), inside = path.relative(local, resolved).split(path.sep);
    if (ownPaths.has(resolved) || ownFolders.some((folder) => resolved.startsWith(folder + path.sep))) return true;
    if (inside[0] === '..') return false;
    return ['contexts', 'session-work', 'sessions', 'runs'].includes(inside[0]) && isOwned(inside[1])
      || inside[0] === 'session-starts' && isOwned(String(inside[1]).replace(/.json$/, ''));
  };
  // The sessions and starts of the unit that only this computer knows of.
  for (const name of await listDurableDirectory(path.join(local, 'session-starts'))) {
    const journal = jsonOf(await read(path.join(local, 'session-starts', name)) ?? '');
    if (journal && isOwned(journal.unitId)) { if (journal.sessionId) { sessionIds.add(journal.sessionId); owned.add(journal.sessionId); } if (journal.requestId) { requestIds.add(journal.requestId); owned.add(journal.requestId); } }
  }
  for (const entry of await listDurableDirectory(path.join(local, 'sessions'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const scope = jsonOf(await read(path.join(local, 'sessions', entry.name, 'scope.json')) ?? '');
    if (scope && isOwned(scope.unitId)) { sessionIds.add(entry.name); owned.add(entry.name); }
  }
  const doomed = [];
  for (const [name, list] of [['contexts', sessionIds], ['session-work', sessionIds], ['sessions', sessionIds], ['runs', runIds]]) {
    for (const id of list) doomed.push(...await filesAt(path.join(local, name, id), [], folders));
  }
  const flat = async (name, belongs) => {
    for (const entry of await listDurableDirectory(path.join(local, name), { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const file = path.join(local, name, entry.name), text = await read(file), record = text === null ? null : jsonOf(text);
      if (record && (isOwned(entry.name.replace(/\.json$/, '')) || belongs(record, entry.name))) doomed.push(file);
    }
  };
  // A transaction that is not finished is still the way back from a crash.
  await flat('transactions', (journal, name) => journal.phase === 'committed' && journal.emitted
    && (ownCommits.has(name.replace(/\.json$/, '')) || (journal.entries ?? []).some((entry) => typeof entry.recordPath === 'string' && ownsPath(entry.recordPath))));
  await flat('session-starts', (journal) => isOwned(journal.unitId) || isOwned(journal.requestId) || isOwned(journal.sessionId));
  await flat('unit-removals', (journal) => isOwned(journal.unitId));
  await flat('change-undo', (record) => (record.resourceIds ?? []).some(isOwned));
  for (const entry of await listDurableDirectory(path.join(local, 'receipts'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    folders.push(path.join(local, 'receipts', entry.name));
    // A receipt names what its call was about in its route, or in the id of its answer.
    await flat(path.join('receipts', entry.name), (receipt) => decodeURIComponent(String(receipt.path ?? '')).split('/').some(isOwned)
      || [receipt.response?.id, receipt.response?.unitId, receipt.response?.chatId, receipt.response?.chat?.id, receipt.response?.groupId].some(isOwned));
  }
  for (const file of new Set(doomed)) await removeDurableFile(file, { store: context.store });
  await removeFolders(context, folders);
}

async function commitInChunks(context, bulk, last, events, response) {
  const entries = (await Promise.all([...new Set(bulk)].map((relative) => removal(context, relative)))).filter(Boolean), ids = new Set();
  for (let at = 0; at < entries.length; at += CHUNK) {
    const id = randomUUID();
    ids.add(id);
    await commitChange({ ...context, receipt: null }, { id, entries: entries.slice(at, at + CHUNK), events: [], response: { status: 200, body: {} } });
  }
  const id = randomUUID();
  ids.add(id);
  await commitChange(context, { id, entries: last.filter(Boolean), events, response: { status: 200, body: response } });
  return { count: entries.length, ids };
}

// A conversation: the unit, its direct chats with every message, part and receipt, its inbox, its sessions' records, its place on the
// canvas and in the rooms.
export async function deleteUnit(context, unitId, input) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('unit.create')) {
    throw new CoreError(403, 'forbidden', 'Only the desktop can delete a unit.');
  }
  checked(input);
  const parsed = parseUnitId(unitId);
  if (parsed.id === 'root:master') throw new CoreError(422, 'invalid_unit', 'Master cannot be deleted.');
  return withLocks(context.store, [`launch:${parsed.id}`], () => withLocalChanges(context.store, async () => {
    const current = await readUnitState(context, parsed);
    if (!current) throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
    if (stateHeader(current.bytes, 'machine') !== context.paths.machine || input.machine !== undefined && input.machine !== context.paths.machine) {
      throw new CoreError(409, 'machine_unavailable', 'Delete the conversation on its owning machine.');
    }
    checkRevision(current.bytes, input.expectedRevision);
    if ((await readUnitStates(context)).some((state) => stateHeader(state.bytes, 'lead-id') === parsed.id && stateHeader(state.bytes, 'removed') !== 'true')) {
      throw new CoreError(409, 'unit_has_reports', 'Connect the surviving reports to another lead first.');
    }
    const sessions = (await readSessions(context)).filter((session) => session.unitId === parsed.id);
    if (sessions.some((session) => session.state !== 'stopped' && !(session.launchKind === 'cli' && Date.parse(session.registeredAt ?? '') < performance.timeOrigin))) {
      throw new CoreError(409, 'session_running', 'Stop the sessions of this conversation first.', { sessionIds: sessions.filter((session) => session.state !== 'stopped').map((session) => session.id) });
    }
    const view = await readProjection(context);
    const chats = view.allChats.filter((chat) => chat.kind === 'direct' && chat.members.includes(parsed.id));
    const folders = [], chatFiles = [];
    const trail = await planTrail(context, parsed.id, folders);
    if (trail.open.length) throw new CoreError(409, 'session_running', 'A run of this conversation is open. Stop it first.', { runIds: trail.open });
    for (const chat of chats) chatFiles.push(...await files(context, `user/relay/chats/${chat.id}`, undefined, folders));
    const encoded = Buffer.from(parsed.id).toString('base64url');
    const bulk = [...chatFiles.filter((file) => !file.endsWith('/chat.md')), ...await messageTrail(context, view, chats.map((chat) => chat.id)),
      ...await files(context, inboxDirectory(parsed), undefined, folders), ...await files(context, `user/inbox/${parsed.unit}`, undefined, folders), ...await files(context, `user/relay/archive/by-unit/${encoded}`, undefined, folders),
      ...await ownTasks(context, view, parsed.id, trail.shared), ...trail.files];
    // Read receipts the unit left in other chats.
    for (const name of await listDurableDirectory(absolute(context, 'user/relay/chats'))) {
      bulk.push(...await files(context, `user/relay/chats/${name}/read/${encoded}`, undefined, folders));
      folders.push(absolute(context, `user/relay/chats/${name}/read`));
    }
    // Its sessions and starts: the registrations, their status, the requests and what answered them.
    const sessionIds = new Set();
    for (const name of (await listDurableDirectory(absolute(context, 'user/relay/sessions'))).filter((item) => item.endsWith('.json'))) {
      const file = `user/relay/sessions/${name}`, bytes = await readBytes(context.store, absolute(context, file));
      let record = null; try { record = JSON.parse(bytes.toString('utf8')); } catch { record = null; }
      if (record?.unitId !== parsed.id) continue;
      bulk.push(file); if (record.sessionId) sessionIds.add(record.sessionId);
    }
    const requestIds = new Set();
    for (const id of sessionIds) bulk.push(...await files(context, `user/relay/session-status/${id}`, undefined, folders));
    for (const machine of await listDurableDirectory(absolute(context, 'user/relay/requests'))) {
      for (const name of (await listDurableDirectory(absolute(context, `user/relay/requests/${machine}`))).filter((item) => item.endsWith('.json'))) {
        const file = `user/relay/requests/${machine}/${name}`, bytes = await readBytes(context.store, absolute(context, file));
        let request = null; try { request = JSON.parse(bytes.toString('utf8')); } catch { request = null; }
        if (request?.unitId !== parsed.id) continue;
        const id = name.slice(0, -5);
        requestIds.add(id);
        bulk.push(file, `user/relay/preloads/${id}.json`, `user/relay/request-cancellations/${id}.json`, ...await files(context, `user/relay/request-results/${id}`, undefined, folders));
      }
    }
    // The records that name the conversation, in one transaction: the rooms it was in, its canvas wires and frames, its place, the
    // chat files and the state last.
    const membership = await prepareUnitMembershipRemoval(context, parsed.id);
    // The rooms keep no trace of the unit: the list of former members goes too.
    const last = membership.entries.map((entry) => {
      if (!entry.resource.startsWith('user/gui/groups/')) return entry;
      const record = JSON.parse(entry.afterBytes.toString('utf8'));
      return { ...entry, afterBytes: Buffer.from(`${canonicalJson({ ...record, formerMembers: (record.formerMembers ?? []).filter((member) => member !== parsed.id) })}\n`) };
    });
    const ref = `agent:${parsed.id}`;
    for (const connection of await readCanvasRecords(context, 'connections')) {
      if (connection.from === ref || connection.to === ref) last.push(await removal(context, `user/gui/canvas/connections/${connection.id}.json`));
    }
    for (const group of await readCanvasRecords(context, 'groups')) {
      if (!group.members.includes(ref)) continue;
      const relative = `user/gui/canvas/groups/${group.id}.json`, raw = await readBytes(context.store, absolute(context, relative));
      last.push(await put(context, relative, raw, { ...JSON.parse(raw.toString('utf8')), members: group.members.filter((member) => member !== ref), updatedAt: new Date(context.now()).toISOString(), machine: context.paths.machine }));
    }
    const layoutRaw = await readBytes(context.store, absolute(context, 'user/gui/layout.json'));
    if (layoutRaw) {
      const layout = adaptCanvasLayout(JSON.parse(layoutRaw.toString('utf8')));
      if (Object.hasOwn(layout.nodes ?? {}, parsed.id)) { delete layout.nodes[parsed.id]; last.push(await put(context, 'user/gui/layout.json', layoutRaw, layout)); }
    }
    for (const chat of chats) last.push(await removal(context, `user/relay/chats/${chat.id}/chat.md`));
    last.push(await removal(context, current.relative));
    const events = [{ name: 'unit.changed', data: { unit: { id: parsed.id, removed: true, deleted: true } } }, ...membership.events,
      ...chats.map((chat) => ({ name: 'chat.changed', chatId: chat.id, data: { chat: { ...chat, archived: true, listed: false, deleted: true } } })),
      { name: 'view.changed', data: { revision: revisionOf(current.bytes), collections: ['units', 'mailboxes', 'chats', 'groups', 'clusters', 'leads', 'squads', 'canvas'] } }];
    const removed = await commitInChunks(context, bulk, last, events, { unitId: parsed.id, deleted: true, undoable: false });
    await removeFolders(context, folders);
    // What is the conversation's own: the files deleted for it (not the shared ones the delete only edited) and the folders it emptied.
    // Its wires are its own as well (a frame or a room it was in is shared: only edited).
    const wires = last.filter((entry) => entry?.operation === 'delete' && entry.resource.startsWith('user/gui/canvas/connections/')).map((entry) => entry.resource);
    const ownPaths = new Set([...bulk, ...wires, ...chats.map((chat) => `user/relay/chats/${chat.id}/chat.md`), current.relative].map((relative) => path.resolve(absolute(context, relative))));
    await sweepLocal(context, { ids: [parsed.id, ...chats.map((chat) => chat.id), ...trail.planIds, ...wires.map((wire) => path.basename(wire, '.json'))], sessionIds, requestIds, runIds: trail.runIds, ownPaths, ownFolders: folders.map((folder) => path.resolve(folder)), ownCommits: removed.ids });
    return { unitId: parsed.id, deleted: true, undoable: false, removed: { chats: chats.map((chat) => chat.id), plans: [...trail.planIds], files: removed.count + last.filter(Boolean).length } };
  }));
}

// A room: the room, its chat with every message, part and receipt, and the workspace of the units that were assigned to it.
export async function deleteGroup(context, groupId, input) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('chat.manage')) {
    throw new CoreError(403, 'forbidden', 'Only the desktop can delete a room.');
  }
  checked(input);
  if (input.machine !== undefined && input.machine !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Delete the room on its owning machine.');
  return withLocalChanges(context.store, async () => {
    const current = await loadGroup(context, groupId, true);
    // The revision a client holds of a room, archived or not, is the one of its chat (the lists show the chat).
    checkRevision(current.chatBytes, input.expectedRevision);
    if (current.record.link && current.record.link.kind !== 'none') throw new CoreError(422, 'invalid_body', 'A project is removed from Settings.');
    if ((await readProjection(context)).clusters.some((cluster) => cluster.parentId === groupId)) throw new CoreError(409, 'cluster_has_children', 'Move the surviving child clusters before removal.');
    const busy = (await readSessions(context)).filter((session) => current.record.members.includes(session.unitId) && session.state !== 'stopped' && session.activity === 'busy');
    if (busy.length) throw new CoreError(409, 'session_running', 'An agent of this room is working. Wait for it to finish or stop it.', { sessionIds: busy.map((session) => session.id) });
    const view = await readProjection(context);
    const folders = [], chatFiles = await files(context, `user/relay/chats/${groupId}`, undefined, folders);
    const bulk = [...chatFiles.filter((file) => !file.endsWith('/chat.md')), ...await messageTrail(context, view, [groupId]), ...await inboxCopies(context, current.record.members, groupId)];
    const last = [await removal(context, current.relative), await removal(context, current.chatRelative)];
    const note = archiveNotePath(context, groupId), noteBytes = await readBytes(context.store, note);
    if (noteBytes) last.push({ resource: `group-archive:${groupId}`, recordPath: note, beforeRevision: revisionOf(noteBytes), afterBytes: null, operation: 'delete', private: true });
    // A unit that works in this room loses the workspace it had through it.
    for (const state of await readUnitStates(context)) {
      if (stateHeader(state.bytes, 'cluster-id') !== groupId) continue;
      last.push({ resource: state.relative, recordPath: state.absolute, beforeRevision: revisionOf(state.bytes), beforeBytes: state.bytes,
        afterBytes: Buffer.from(state.bytes.toString('utf8').split(/\r?\n/).filter((line) => !/^cluster-id:/.test(line)).join('\n')) });
    }
    const events = [{ name: 'group.changed', chatId: groupId, data: { group: { ...current.record, id: groupId, deleted: true } } },
      { name: 'chat.changed', chatId: groupId, data: { chat: { id: groupId, archived: true, listed: false, deleted: true } } },
      { name: 'view.changed', data: { revision: revisionOf(current.bytes), collections: ['clusters', 'groups', 'chats', 'units'] } }];
    const removed = await commitInChunks(context, bulk, last, events, { groupId, deleted: true, undoable: false });
    await removeFolders(context, folders);
    const ownPaths = new Set([...bulk, `user/relay/chats/${groupId}/chat.md`, current.relative].map((relative) => path.resolve(absolute(context, relative))));
    await sweepLocal(context, { ids: [groupId], sessionIds: new Set(), requestIds: new Set(), runIds: new Set(), ownPaths, ownFolders: folders.map((folder) => path.resolve(folder)), ownCommits: removed.ids });
    return { groupId, deleted: true, undoable: false, removed: { chats: [groupId], files: removed.count + last.length } };
  });
}
