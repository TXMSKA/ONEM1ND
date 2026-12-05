import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { durableFileFailure } from '../relan/durable-files.mjs';
import { CoreError, canonicalJson, isUuid, parseUnitId, replaceHeader } from './identity.mjs';
import { stateHeader, readUnitState, readUnitStates } from './state.mjs';
import { checkRevision, commitChange, readBytes, revisionOf, withLocalChanges } from './store.mjs';
import { randomUUID as newId } from 'node:crypto';
import { chatTitle, editChatMetadata, projectChatBytes } from './chats.mjs';
import { projectChat, readCollection } from './projection.mjs';
import { archiveNotePath, createCluster, patchCluster, removeCluster, validateClusterLink } from './clusters.mjs';
import { roomLeader } from './rooms.mjs';

export function projectGroup(bytes, id) {
  try {
    const record = JSON.parse(bytes);
    if (!['hivem1nd-group-v1', 'hivem1nd-cluster-v1'].includes(record.format) || !isUuid(id) || record.id !== id || record.chatId !== id // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      || typeof record.deleted !== 'boolean' || groupTitle(record.title) !== record.title
      || !Array.isArray(record.members) || record.members.length > 255
      || new Set(record.members).size !== record.members.length
      || record.members.some((member) => member === 'root:master' || parseUnitId(member).id !== member)
      || !Number.isFinite(Date.parse(record.createdAt))) throw new Error('format');
    const parentId = record.parentId ?? null, link = record.link ?? { kind: 'none' };
    if (record.format === 'hivem1nd-cluster-v1' && (!Object.hasOwn(record, 'parentId') || !Object.hasOwn(record, 'link'))) throw new Error('cluster'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    if (['localPath', 'commonDir', 'writeRoots', 'nativeSessionId', 'credential', 'token'].some(key => Object.hasOwn(record, key))) throw new Error('private');
    if (parentId !== null && !isUuid(parentId)) throw new Error('parent');
    validateClusterLink(link);
    // The lead the person chose (7-3d): kept only while it is a member, otherwise the group has the derived lead of rooms.mjs.
    const leaderId = typeof record.leaderId === 'string' && record.members.includes(record.leaderId) ? record.leaderId : null;
    return { parentId, link, id, title: record.title, members: record.members, chatId: id, createdAt: record.createdAt, revision: revisionOf(bytes), deleted: record.deleted, ...(leaderId ? { leaderId } : {}), ...(record.endedRoom === true ? { endedRoom: true } : {}) };
  } catch { throw new CoreError(422, 'corrupt_resource', 'The group record is not valid.'); }
}

// The lead a group of these agents has when nobody named one: the one Overlord whose own lead is outside the group, else null.
export async function derivedLead(context, ids) {
  const members = [];
  for (const id of ids) {
    let parsed;
    try { parsed = parseUnitId(id); } catch { continue; }
    const state = await readUnitState(context, parsed);
    if (state && stateHeader(state.bytes, 'removed') !== 'true') members.push({ id: parsed.id, role: stateHeader(state.bytes, 'role'), leadId: stateHeader(state.bytes, 'lead-id') || null });
  }
  return roomLeader(members);
}

// A chat of two agents or more that has no group record gets one (D9: a group is one entity, its chat, its zone, its folder). It holds the chat's
// members and name; the lead is the one given, else the derived one of rooms.mjs. A chat that is archived, of one agent or of members that are
// gone gets none (null). Done twice it is done once.
export async function adoptChatAsGroup(context, chatId, { leaderId = null } = {}) {
  if (!isUuid(chatId)) return null;
  const relative = `user/gui/groups/${chatId}.json`, chatRelative = `user/relay/chats/${chatId}/chat.md`;
  return withLocalChanges(context.store, async () => {
    if (await readBytes(context.store, absolute(context, relative))) return null;
    const chatBytes = await readBytes(context.store, absolute(context, chatRelative));
    if (!chatBytes) return null;
    const chat = projectChatBytes(chatBytes, chatId);
    if (chat.kind !== 'group' || chat.archived) return null;
    let members;
    try { members = await groupMembers(context, chat.members.filter((id) => id !== 'root:master'), true); } catch { return null; }
    if (members.length < 2) return null;
    let title;
    try { title = groupTitle(chat.title); } catch { title = members.join(', ').slice(0, 240); }
    const createdAt = Number.isFinite(Date.parse(chat.createdAt)) ? chat.createdAt : new Date(context.now()).toISOString();
    const lead = leaderId && members.includes(leaderId) ? leaderId : null;
    const bytes = groupBytes({ format: 'hivem1nd-cluster-v1', id: chatId, title, members, parentId: null, link: { kind: 'none' }, chatId, deleted: false, createdAt,
      chatRevision: revisionOf(chatBytes), ...(lead ? { leaderId: lead } : {}) }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const group = projectGroup(bytes, chatId);
    await commitChange(context, { id: randomUUID(), entries: [entry(context, relative, null, bytes)], events: changed(group, projectChatBytes(chatBytes, chatId)), response: { status: 200, body: group } });
    return group;
  });
}

export async function listGroups(context, query = {}) {
  return readCollection(context, 'groups', query);
}

export async function prepareUnitMembershipRemoval(context, unitId) {
  const entries = [], events = [], undoEvents = [], groupIds = [];
  const groups = [];
  let cursor = null;
  do {
    const page = await listGroups(context, { limit: 200, cursor });
    groups.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  for (const group of groups) {
    if (!group.members.includes(unitId)) continue;
    const current = await loadGroup(context, group.id);
    const members = current.record.members.filter((id) => id !== unitId);
    if (!members.length && current.record.format !== 'hivem1nd-cluster-v1') throw new CoreError(422, 'invalid_members', 'Remove the one-member group before removing its last unit.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const chatBytes = editChatMetadata(current.chatBytes, { members: ['root:master', ...members].sort() });
    const bytes = groupBytes({ ...current.record, members,
      formerMembers: [...new Set([...(current.record.formerMembers ?? []), unitId])], chatRevision: revisionOf(chatBytes) });
    entries.push(entry(context, current.relative, current.bytes, bytes), entry(context, current.chatRelative, current.chatBytes, chatBytes));
    events.push(...changed(projectGroup(bytes, group.id), projectChatBytes(chatBytes, group.id, current.chat)));
    undoEvents.push(...changed(group, current.chat));
    groupIds.push(group.id);
  }
  return { entries, events, undoEvents, groupIds };
}

// An archived unit comes back into the rooms it was in (R8). A room that was removed since, or that is full, is skipped and named.
export async function prepareUnitMembershipRestore(context, unitId, groupIds = []) {
  const entries = [], events = [], restored = [], skipped = [];
  for (const id of groupIds) {
    let current;
    try { current = await loadGroup(context, id, true); }
    catch (error) {
      if (!['group_not_found', 'chat_changed'].includes(error.code)) throw error;
      skipped.push({ kind: 'room', id, reason: 'gone' });
      continue;
    }
    if (current.record.deleted) { skipped.push({ kind: 'room', id, reason: 'removed' }); continue; }
    if (current.record.members.includes(unitId)) continue;
    if (current.record.members.length >= 255) { skipped.push({ kind: 'room', id, reason: 'full' }); continue; }
    const members = [...current.record.members, unitId].sort();
    const chatBytes = editChatMetadata(current.chatBytes, { members: ['root:master', ...members].sort() });
    const bytes = groupBytes({ ...current.record, members, formerMembers: (current.record.formerMembers ?? []).filter((member) => member !== unitId), chatRevision: revisionOf(chatBytes) });
    entries.push(entry(context, current.relative, current.bytes, bytes), entry(context, current.chatRelative, current.chatBytes, chatBytes));
    events.push(...changed(projectGroup(bytes, id), projectChatBytes(chatBytes, id, current.chat)));
    restored.push({ kind: 'room', id });
  }
  return { entries, events, restored, skipped };
}

export async function createGroup(context, input) {
  desktop(context);
  await groupMembers(context, input?.members, true);
  return createCluster(context, { ...input, parentId: null, link: { kind: 'none' }, machine: context.paths.machine, confirmed: true });
}

export async function patchGroup(context, groupId, input) {
  try {
    const patched = await patchCluster(context, groupId, { ...input, machine: context.paths.machine });
    // A lead or members changed: the copy conflicts still waiting ask the lead there is now (work-copies.mjs).
    if (['leaderId', 'members'].some(key => Object.hasOwn(input ?? {}, key))) await import('./work-copies.mjs').then(module => module.refreshConflictLeads(context)).catch(() => {});
    return patched;
  }
  catch (error) { if (error.code === 'cluster_not_found') throw new CoreError(404, 'group_not_found', 'The group does not exist.'); throw error; }
}

export async function removeGroup(context, groupId, input) {
  try {
    return await removeCluster(context, groupId, { ...input, machine: context.paths.machine }, { groupAlias: true });
  } catch (error) { if (error.code === 'cluster_not_found') throw new CoreError(404, 'group_not_found', 'The group does not exist.'); throw error; }
}

// A room that was archived comes back (the twin of R8 for rooms): the room, its chat with its parts, the members that still exist, and
// the workspace of the units that were assigned to it. Undo lasts ten seconds; this does not expire.
export async function restoreGroup(context, groupId, input) {
  desktop(context);
  if (context.principal.capabilities && !context.principal.capabilities.includes('chat.manage')) throw new CoreError(403, 'forbidden', 'Only the desktop can restore a room.');
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !['machine', 'expectedRevision'].includes(key))
    || typeof input.machine !== 'string' || typeof input.expectedRevision !== 'string') throw new CoreError(422, 'invalid_body', 'The machine and the revision are required.');
  return withLocalChanges(context.store, async () => {
    const current = await loadGroup(context, groupId, true);
    if (!current.record.deleted) throw new CoreError(422, 'invalid_body', 'The room is not archived.');
    if (input.machine !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Restore the room on its owning machine.');
    // The revision a client holds of an archived room is the one of its chat (the Archived list shows the chat).
    checkRevision(current.chatBytes, input.expectedRevision);
    const skipped = [], members = [];
    for (const member of current.record.members) {
      const state = await readUnitState(context, parseUnitId(member));
      if (!state) skipped.push({ kind: 'member', id: member, reason: 'gone' });
      else if (stateHeader(state.bytes, 'removed') === 'true') skipped.push({ kind: 'member', id: member, reason: 'archived' });
      else members.push(member);
    }
    if (!members.length && current.record.format !== 'hivem1nd-cluster-v1') throw new CoreError(409, 'invalid_members', 'Every member of this room is archived.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    let parentId = current.record.parentId ?? null;
    if (parentId) { try { if ((await loadGroup(context, parentId, true)).record.deleted) parentId = null; } catch { parentId = null; } }
    const chatBytes = editChatMetadata(current.chatBytes, { listed: true, archived: false, members: ['root:master', ...members].sort() });
    const record = { ...current.record, deleted: false, members, ...(Object.hasOwn(current.record, 'parentId') ? { parentId } : {}), chatRevision: revisionOf(chatBytes) };
    const bytes = groupBytes(record);
    const entries = [entry(context, current.relative, current.bytes, bytes), entry(context, current.chatRelative, current.chatBytes, chatBytes)];
    const group = projectGroup(bytes, groupId), chat = projectChatBytes(chatBytes, groupId, current.chat);
    // The units that were assigned to the room get it back, when they have no workspace since.
    const note = await readBytes(context.store, archiveNotePath(context, groupId));
    const assigned = [];
    for (const id of note ? (JSON.parse(note).assigned ?? []) : []) {
      if (!members.includes(id)) continue;
      const state = await readUnitState(context, parseUnitId(id));
      if (!state || stateHeader(state.bytes, 'machine') !== context.paths.machine || stateHeader(state.bytes, 'cluster-id')) continue;
      entries.push(entry(context, state.relative, state.bytes, replaceHeader(replaceHeader(state.bytes, 'cluster-id', groupId), 'workspace-revision', newId())));
      assigned.push(id);
    }
    const events = changed(group, chat);
    if (assigned.length) events.push(...assigned.map((id) => ({ name: 'unit.changed', data: { unit: { id } } })));
    events[events.findIndex((event) => event.name === 'view.changed')].data.collections.push(...(assigned.length ? ['units'] : []));
    const result = { ...group, restored: { members, assigned, skipped } };
    await commitChange(context, { id: newId(), entries, events, response: { status: 200, body: result } });
    const { refreshClusterProjects } = await import('./settings.mjs');
    await refreshClusterProjects(context);
    return result;
  });
}

export async function patchGroupChat(context, groupId, input) {
  desktop(context);
  const changes = {};
  const title = Object.hasOwn(input ?? {}, 'title') ? chatTitle(input.title) : null;
  for (const key of ['pinned', 'listed']) {
    if (!Object.hasOwn(input ?? {}, key)) continue;
    if (typeof input[key] !== 'boolean') throw new CoreError(422, 'invalid_body', 'Chat metadata must be boolean.');
    changes[key] = input[key];
  }
  if (!Object.keys(changes).length && title === null) throw new CoreError(422, 'invalid_body', 'A chat patch needs pinned, listed or title.');
  return withLocalChanges(context.store, async () => {
    const current = await loadGroup(context, groupId, true);
    checkRevision(current.chatBytes, input.expectedRevision);
    if (current.record.deleted && changes.listed === true) throw new CoreError(409, 'chat_changed', 'An archived group must be restored with Undo.');
    const chatBytes = editChatMetadata(current.chatBytes, title === null ? changes : { ...changes, title });
    return { chat: await saveGroup(context, current, title === null ? current.record : { ...current.record, title }, chatBytes, true) };
  });
}

async function saveGroup(context, current, record, chatBytes, returnChat = false) {
  const bytes = groupBytes({ ...record, chatRevision: revisionOf(chatBytes) });
  const group = projectGroup(bytes, record.id);
  const chat = projectChatBytes(chatBytes, record.id, current.chat);
  await commitChange(context, { id: randomUUID(), entries: [entry(context, current.relative, current.bytes, bytes), entry(context, current.chatRelative, current.chatBytes, chatBytes)],
    events: changed(group, chat), response: { status: 200, body: returnChat ? chat : group } });
  return returnChat ? chat : group;
}

export async function loadGroup(context, id, includeDeleted = false) {
  if (!isUuid(id)) throw new CoreError(404, 'group_not_found', 'The group does not exist.');
  const relative = `user/gui/groups/${id}.json`;
  const bytes = await readBytes(context.store, absolute(context, relative));
  if (!bytes) throw new CoreError(404, 'group_not_found', 'The group does not exist.');
  const group = projectGroup(bytes, id);
  if (group.deleted && !includeDeleted) throw new CoreError(404, 'group_not_found', 'The group does not exist.');
  const record = JSON.parse(bytes);
  const chatRelative = `user/relay/chats/${id}/chat.md`;
  const chatBytes = await readBytes(context.store, absolute(context, chatRelative));
  if (!chatBytes || revisionOf(chatBytes) !== record.chatRevision) throw new CoreError(409, 'chat_changed', 'The linked chat changed since the group was saved.');
  return { relative, bytes, record, chatRelative, chatBytes, chat: await projectChat(context, id) };
}

export function groupTitle(value) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value) || !value.trim() || value.trim().length > 240) throw new CoreError(422, 'invalid_title', 'A group title must be one nonblank line of at most 240 characters.');
  return value.trim();
}

export async function groupMembers(context, values, allowEmpty = false) {
  if (!Array.isArray(values) || values.length < (allowEmpty ? 0 : 1) || values.length > 255) throw new CoreError(422, 'invalid_members', 'A group needs from 1 to 255 distinct non-master units.');
  const members = [];
  for (const value of values) {
    let id;
    try { id = parseUnitId(value).id; } catch { throw new CoreError(422, 'invalid_members', 'A group member is not a canonical unit.'); }
    const state = id === 'root:master' ? null : await readUnitState(context, parseUnitId(id));
    if (!state || stateHeader(state.bytes, 'removed') === 'true' || stateHeader(state.bytes, 'role') === 'master' || members.includes(id)) throw new CoreError(422, 'invalid_members', 'Group members must be distinct existing non-master units.');
    members.push(id);
  }
  return members.sort();
}

function desktop(context) {
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop can manage personal groups.');
}

function changed(group, chat) {
  return [{ name: 'cluster.changed', chatId: group.chatId, data: { cluster: group } }, { name: 'group.changed', chatId: group.chatId, data: { group } }, { name: 'chat.changed', chatId: chat.id, data: { chat } },
    { name: 'view.changed', data: { revision: group.revision, collections: ['clusters', 'groups', 'chats'] } }];
}

function entry(context, relative, beforeBytes, afterBytes) {
  return { resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(beforeBytes), beforeBytes, afterBytes };
}

function groupBytes(record) { return Buffer.from(`${canonicalJson(record)}\n`); }
function absolute(context, relative) { return path.join(context.paths.mind, ...relative.split('/')); }
