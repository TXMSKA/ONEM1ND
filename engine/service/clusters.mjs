import { durableFileFailure, listDurableDirectory } from '../relan/durable-files.mjs';
import { randomUUID } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { CoreError, canonicalJson, isUuid, replaceHeader, uuidV8, validateMachineName, validateName } from './identity.mjs';
import { assertNoLinks } from './paths.mjs';
import { checkRevision, commitChange, prepareChangeUndo, readBytes, recoverTransactions, revisionOf, withLocalChanges } from './store.mjs';
import { editChatMetadata, groupChatBytes, projectChatBytes } from './chats.mjs';
import { projectGroup, groupTitle, groupMembers } from './groups.mjs';
import { readCollection, readProjection, readSessions } from './projection.mjs';
import { readUnitStates, stateHeader, stateUnitId } from './state.mjs';
import { parseRoutes } from '../relay/store.mjs';
import { directoryIdentity, pathKey, readRepositoryIdentity } from './cluster-git.mjs';
import { clusterMembers } from './cluster-policy.mjs';

function fail(status, code, message) { throw new CoreError(status, code, message); }
function bytes(value) { return Buffer.from(`${canonicalJson(value)}\n`); }
function absolute(context, relative) { return path.join(context.paths.mind, ...relative.split('/')); }
export function clusterEntry(context, relative, beforeBytes, afterBytes, extra = {}) {
  return { resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(beforeBytes), beforeBytes, afterBytes, ...extra };
}
export function clusterEvents(cluster) {
  return [{ name: 'cluster.changed', chatId: cluster.chatId, data: { cluster } }, { name: 'group.changed', chatId: cluster.chatId, data: { group: cluster } },
    { name: 'view.changed', data: { revision: cluster.revision, collections: ['clusters', 'groups', 'chats', 'units'] } }];
}
export function clusterOwner(context, machine, { write = false } = {}) {
  validateMachineName(machine);
  if (machine !== context.paths.machine || (context.settingsOwner ?? context).active === false) fail(409, 'machine_unavailable', 'The selected cluster owner is unavailable.');
  if (write && context.principal?.audience !== 'desktop') fail(403, 'forbidden', 'Only the desktop may change clusters.');
}
// The one rule for a workspace assignment: the assigned cluster is a cluster the agent belongs to. An assignment naming a cluster the
// agent has left is stale, and a stale one counts as no assignment. Memberships in further clusters, linked ones included, are allowed.
export function workspaceAssignment(assigned, memberships) {
  if (!assigned) return 'none';
  return memberships.some(cluster => !cluster.deleted && cluster.id === assigned) ? 'complete' : 'stale';
}
function withoutHeader(source, name) {
  const text = source.toString('utf8'), end = text.search(/\r?\n\r?\n/), head = end < 0 ? text : text.slice(0, end), rest = end < 0 ? '' : text.slice(end);
  return Buffer.from(head.split(/\r?\n/).filter(line => !line.startsWith(`${name}:`)).join(head.includes('\r\n') ? '\r\n' : '\n') + rest);
}
// Leaving a cluster clears the choice of it in the state of each agent of this machine, in the same transaction as the membership.
async function prepareAssignmentClears(context, clusterId, clustersAfter) {
  const entries = [];
  for (const state of await readUnitStates(context)) {
    if (stateHeader(state.bytes, 'cluster-id') !== clusterId || stateHeader(state.bytes, 'machine') !== context.paths.machine) continue;
    if (workspaceAssignment(clusterId, clustersAfter.filter(cluster => cluster.members.includes(state.id))) !== 'stale') continue;
    entries.push(clusterEntry(context, state.relative, state.bytes, withoutHeader(state.bytes, 'cluster-id')));
  }
  return entries;
}
export function validateClusterLink(link) {
  if (!link || typeof link !== 'object' || Array.isArray(link)) fail(422, 'invalid_link', 'A cluster link is required.');
  const field = link.kind === 'repository' ? 'projectId' : link.kind === 'folder' ? 'folderId' : null;
  if (!['repository', 'folder', 'none'].includes(link.kind) || Object.keys(link).sort().join(',') !== (field ? [field, 'kind'].sort().join(',') : 'kind')) fail(422, 'invalid_link', 'The cluster link is not valid.');
  if (field === 'projectId') validateName(link.projectId, { label: 'project' });
  if (field === 'folderId' && !isUuid(link.folderId)) fail(422, 'invalid_link', 'A folder link needs a canonical identity.');
  return link;
}
export async function rawClusters(context) {
  const root = absolute(context, 'user/gui/groups');
  await assertNoLinks(root, { root: context.paths.mind });
  const names = await listDurableDirectory(root);
  const records = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || !isUuid(name.slice(0, -5))) continue;
    const relative = `user/gui/groups/${name}`, source = await readBytes(context.store, absolute(context, relative));
    if (source) records.push({ relative, bytes: source, record: JSON.parse(source), cluster: projectGroup(source, name.slice(0, -5)) });
  }
  return records;
}
export async function readClusterMappings(context) {
  const file = path.join(context.paths.localDirectory, 'cluster-links.json');
  await assertNoLinks(file, { root: context.paths.localDirectory });
  const source = await readBytes(context.store, file);
  const record = source ? JSON.parse(source) : { format: 'hivem1nd-cluster-links-v1', machine: context.paths.machine, links: {} }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  if (record.format !== 'hivem1nd-cluster-links-v1' || record.machine !== context.paths.machine || !record.links || typeof record.links !== 'object') fail(409, 'cluster_changed', 'The owner-local cluster mappings changed.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  return { file, bytes: source, record };
}
export function mappingKey(link) { return `${link.kind}:${link.projectId ?? link.folderId}`; }
export async function resolveClusterLink(context, link, machine) {
  clusterOwner(context, machine);
  validateClusterLink(link);
  if (link.kind === 'none') return null;
  const mapping = (await readClusterMappings(context)).record.links[mappingKey(link)];
  if (!mapping?.localPath || mapping.machine !== machine) fail(409, 'cluster_changed', 'The linked directory is not available on this owner.');
  await assertNoLinks(mapping.localPath);
  if (!path.isAbsolute(mapping.localPath) || !(await lstat(mapping.localPath).catch(() => null))?.isDirectory()
    || pathKey(await realpath(mapping.localPath)) !== pathKey(mapping.localPath)
    || canonicalJson(await directoryIdentity(mapping.localPath)) !== canonicalJson(mapping.identity)) fail(409, 'cluster_changed', 'The linked directory changed.');
  return mapping;
}
export async function listClusters(context, query = {}) {
  if (query.machine !== undefined) validateMachineName(query.machine);
  const { machine, ...filters } = query;
  return readCollection(context, 'groups', filters);
}
export async function readCluster(context, id, { machine } = {}) {
  clusterOwner(context, machine);
  const current = (await rawClusters(context)).find(item => item.cluster.id === id && !item.cluster.deleted);
  if (!current) fail(404, 'cluster_not_found', 'The cluster does not exist.');
  if (context.principal?.audience === 'agent' && !current.cluster.members.includes(context.principal.unitId)) fail(403, 'forbidden', 'The agent is not a cluster member.');
  return current.cluster;
}
function assertTree(records) {
  const active = new Map(records.filter(record => !record.deleted).map(record => [record.id, record]));
  for (const record of active.values()) {
    const seen = new Set([record.id]); let parent = record.parentId;
    while (parent) {
      if (seen.has(parent)) fail(409, 'cluster_cycle', 'The cluster parent chain would loop.');
      seen.add(parent);
      if (!active.has(parent)) fail(409, 'cluster_changed', 'The parent cluster is unavailable.');
      parent = active.get(parent).parentId;
    }
  }
}
async function checkedLink(context, link, machine, exclude = null) {
  validateClusterLink(link);
  if (link.kind === 'none') return;
  const mapping = await resolveClusterLink(context, link, machine);
  const links = (await readClusterMappings(context)).record.links;
  if ((await rawClusters(context)).some(item => !item.cluster.deleted && item.cluster.id !== exclude && (canonicalJson(item.cluster.link) === canonicalJson(link)
    || mapping.repositoryId && links[mappingKey(item.cluster.link)]?.repositoryId === mapping.repositoryId))) fail(409, 'cluster_changed', 'The link already belongs to a cluster.');
}
function recordFor(context, { id = randomUUID(), title, members = [], parentId = null, link = { kind: 'none' }, deleted = false }) {
  return { format: 'hivem1nd-cluster-v1', id, title, members, parentId, link, chatId: id, deleted, createdAt: new Date(context.now()).toISOString() }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
}
function newRecords(context, record) {
  const chat = groupChatBytes(context, record);
  const source = bytes({ ...record, chatRevision: revisionOf(chat) });
  return { cluster: projectGroup(source, record.id), entries: [clusterEntry(context, `user/gui/groups/${record.id}.json`, null, source),
    clusterEntry(context, `user/relay/chats/${record.id}/chat.md`, null, chat)] };
}
async function linkedProjectEntries(context, link) {
  if (link.kind !== 'repository') return [];
  const mapping = (await readClusterMappings(context)).record.links[mappingKey(link)];
  const { listedProjectEntries } = await import('./settings.mjs');
  return listedProjectEntries(context, [{ name: link.projectId, localPath: mapping?.localPath ?? null }]);
}
export async function createCluster(context, input) {
  clusterOwner(context, input?.machine, { write: true });
  if (input.confirmed !== true) fail(422, 'confirmation_required', 'Creating a cluster requires confirmation.');
  return withLocalChanges(context.store, async () => {
    const title = groupTitle(input.title), members = await groupMembers(context, input.members ?? [], true);
    const link = input.link, parentId = input.parentId;
    if (parentId !== null && !isUuid(parentId)) fail(422, 'invalid_parent', 'A cluster parent must be a UUID or null.');
    await checkedLink(context, link, input.machine);
    const record = recordFor(context, { title, members, parentId, link });
    assertTree([...(await rawClusters(context)).map(item => item.cluster), record]);
    const prepared = newRecords(context, record), id = randomUUID();
    const undo = await prepareChangeUndo(context, { id, permission: 'chat.manage', resourceIds: [record.id], entries: prepared.entries,
      events: [{ name: 'view.changed', data: { revision: null, collections: ['clusters', 'groups', 'chats'] } }] });
    // Undo takes the cluster back and leaves the project listed.
    const listing = await linkedProjectEntries(context, link);
    await commitChange(context, { id, entries: [...prepared.entries, ...listing, undo.entry], events: [...clusterEvents(prepared.cluster),
      { name: 'chat.changed', chatId: record.id, data: { chat: projectChatBytes(prepared.entries[1].afterBytes, record.id) } }],
      response: { status: 201, body: { ...prepared.cluster, changeId: id, undoUntil: undo.undoUntil } } });
    const { refreshClusterProjects } = await import('./settings.mjs');
    await refreshClusterProjects(context);
    return { ...prepared.cluster, changeId: id, undoUntil: undo.undoUntil };
  });
}
// A group made inside the service for the Overseer's team (6-09a): the same record and chat as POST /clusters with no link, made
// without the desktop's confirmation because the agents it holds were made in the same call. Made twice with one id, it is the same room.
export async function createRoomRecord(context, { id, title, members, leaderId = null }) {
  return withLocalChanges(context.store, async () => {
    const held = await groupMembers(context, members, true);
    if (leaderId !== null && !held.includes(leaderId)) fail(422, 'invalid_leader', 'The lead must be a member of the group.');
    const found = (await rawClusters(context)).find(item => item.cluster.id === id);
    if (found) return found.cluster;
    const record = { ...recordFor(context, { id, title: groupTitle(title), members: held, parentId: null, link: { kind: 'none' } }), ...(leaderId ? { leaderId } : {}) };
    const prepared = newRecords(context, record);
    await commitChange(context, { id: randomUUID(), entries: prepared.entries, events: [...clusterEvents(prepared.cluster),
      { name: 'chat.changed', chatId: record.id, data: { chat: projectChatBytes(prepared.entries[1].afterBytes, record.id) } }],
      response: { status: 201, body: prepared.cluster } });
    const { refreshClusterProjects } = await import('./settings.mjs');
    await refreshClusterProjects(context);
    return prepared.cluster;
  });
}
export async function patchCluster(context, id, input) {
  clusterOwner(context, input?.machine, { write: true });
  if (!['title', 'members', 'parentId', 'link', 'leaderId'].some(key => Object.hasOwn(input, key))) fail(422, 'invalid_body', 'A cluster patch needs a change.');
  return withLocalChanges(context.store, async () => {
    const current = (await rawClusters(context)).find(item => item.cluster.id === id && !item.cluster.deleted);
    if (!current) fail(404, 'cluster_not_found', 'The cluster does not exist.');
    checkRevision(current.bytes, input.expectedRevision);
    const record = { ...current.record, format: 'hivem1nd-cluster-v1', parentId: current.cluster.parentId, link: current.cluster.link }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    if (Object.hasOwn(input, 'title')) record.title = groupTitle(input.title);
    if (Object.hasOwn(input, 'members')) record.members = await groupMembers(context, input.members, true);
    // The lead of a group (7-3d): one of its members, or null for the derived lead. A member taken out takes the lead with it.
    if (Object.hasOwn(input, 'leaderId')) {
      if (input.leaderId !== null && (typeof input.leaderId !== 'string' || !record.members.includes(input.leaderId))) fail(422, 'invalid_leader', 'The lead must be a member of the group.');
      if (input.leaderId === null) delete record.leaderId; else record.leaderId = input.leaderId;
    } else if (record.leaderId && !record.members.includes(record.leaderId)) delete record.leaderId;
    // A group that a member taken out leaves with fewer than two agents has ended as a room (P18d): its record says so while it holds fewer than two, which tells it
    // from a group of one made on its own.
    if (Object.hasOwn(input, 'members')) {
      if (record.members.length < 2 && current.cluster.members.length >= 2 && record.link?.kind === 'none') record.endedRoom = true;
      else if (record.members.length >= 2) delete record.endedRoom;
    }
    if (Object.hasOwn(input, 'parentId')) {
      if (input.parentId !== null && !isUuid(input.parentId)) fail(422, 'invalid_parent', 'A cluster parent must be a UUID or null.');
      record.parentId = input.parentId;
    }
    if (Object.hasOwn(input, 'link')) { await checkedLink(context, input.link, input.machine, id); record.link = input.link; }
    assertTree((await rawClusters(context)).map(item => item.cluster.id === id ? record : item.cluster));
    const relative = `user/relay/chats/${id}/chat.md`, beforeChat = await readBytes(context.store, absolute(context, relative));
    if (!beforeChat || revisionOf(beforeChat) !== current.record.chatRevision) fail(409, 'chat_changed', 'The linked chat changed.');
    const afterChat = editChatMetadata(beforeChat, { title: record.title, members: ['root:master', ...record.members].sort() });
    const after = bytes({ ...record, chatRevision: revisionOf(afterChat) }), cluster = projectGroup(after, id);
    const clears = await prepareAssignmentClears(context, id, (await rawClusters(context)).map(item => item.cluster.id === id ? cluster : item.cluster));
    const listing = Object.hasOwn(input, 'link') ? await linkedProjectEntries(context, input.link) : [];
    await commitChange(context, { id: randomUUID(), entries: [clusterEntry(context, current.relative, current.bytes, after), clusterEntry(context, relative, beforeChat, afterChat), ...clears, ...listing],
      events: [...clusterEvents(cluster), { name: 'chat.changed', chatId: id, data: { chat: projectChatBytes(afterChat, id) } }], response: { status: 200, body: cluster } });
    const { refreshClusterProjects } = await import('./settings.mjs');
    await refreshClusterProjects(context);
    return cluster;
  });
}
export async function prepareClusterRemoval(context, id, expectedRevision) {
  const records = await rawClusters(context), current = records.find(item => item.cluster.id === id && !item.cluster.deleted);
  if (!current) fail(404, 'cluster_not_found', 'The cluster does not exist.');
  checkRevision(current.bytes, expectedRevision);
  if (records.some(item => !item.cluster.deleted && item.cluster.parentId === id)) fail(409, 'cluster_has_children', 'Move the surviving child clusters before removal.');
  if ((await readSessions(context)).some(session => current.cluster.members.includes(session.unitId) && session.state !== 'stopped')) fail(409, 'stop_unavailable', 'Stop the owned sessions before removing this cluster.');
  const relative = `user/relay/chats/${id}/chat.md`, beforeChat = await readBytes(context.store, absolute(context, relative));
  if (!beforeChat || revisionOf(beforeChat) !== current.record.chatRevision) fail(409, 'chat_changed', 'The linked chat changed.');
  const afterChat = editChatMetadata(beforeChat, { listed: false, archived: true });
  const after = bytes({ ...current.record, deleted: true, chatRevision: revisionOf(afterChat) });
  const clears = await prepareAssignmentClears(context, id, records.map(item => item.cluster.id === id ? { ...item.cluster, deleted: true } : item.cluster).filter(cluster => !cluster.deleted));
  return { entries: [clusterEntry(context, current.relative, current.bytes, after), clusterEntry(context, relative, beforeChat, afterChat), ...clears],
    events: [...clusterEvents(projectGroup(after, id)), { name: 'chat.changed', chatId: id, data: { chat: projectChatBytes(afterChat, id) } }],
    undoEvents: [...clusterEvents(current.cluster), { name: 'chat.changed', chatId: id, data: { chat: projectChatBytes(beforeChat, id) } }] };
}
// What the restore of an archived project needs and its own record does not hold: the units assigned to it on this machine. It is a
// file of its own (the one `DELETE /groups/:id` writes, groups.mjs), so the Undo of the removal, which restores the project's files
// only, stays valid. `POST /groups/:id/restore` reads it and gives each of those units its workspace back.
const ARCHIVE_NOTE = id => `user/gui/group-archive/${id}.json`;
async function assignedUnits(context, id) {
  return (await readUnitStates(context)).filter(state => stateHeader(state.bytes, 'cluster-id') === id && stateHeader(state.bytes, 'machine') === context.paths.machine).map(state => state.id);
}
async function keepArchiveNote(context, id, assigned) {
  const recordPath = absolute(context, ARCHIVE_NOTE(id)), before = await readBytes(context.store, recordPath);
  const afterBytes = bytes({ format: 'onem1nd-group-archive-v1', groupId: id, at: new Date(context.now()).toISOString(), assigned });
  await commitChange({ ...context, receipt: null }, { id: randomUUID(), entries: [{ resource: ARCHIVE_NOTE(id), recordPath, beforeRevision: revisionOf(before), afterBytes }], events: [], response: { status: 200, body: {} } });
}
// What the restore of a room needs and the room's own record does not hold: the units assigned to it, whose workspace the removal
// clears. It is a private file of this machine, written in the same transaction as the removal and left out of its Undo.
export const archiveNotePath = (context, id) => path.join(context.store.localDirectory, 'group-archive', `${id}.json`);
async function archiveNoteEntry(context, id) {
  const assigned = (await readUnitStates(context)).filter((state) => stateHeader(state.bytes, 'cluster-id') === id && stateHeader(state.bytes, 'machine') === context.paths.machine).map((state) => state.id);
  const recordPath = archiveNotePath(context, id), before = await readBytes(context.store, recordPath);
  return { resource: `group-archive:${id}`, recordPath, beforeRevision: revisionOf(before), private: true,
    afterBytes: bytes({ format: 'onem1nd-group-archive-v1', groupId: id, at: new Date(context.now()).toISOString(), assigned }) };
}
export async function removeCluster(context, id, input, { groupAlias = false } = {}) {
  clusterOwner(context, input?.machine, { write: true });
  if (input.confirmed !== true) fail(422, 'confirmation_required', 'Removing a cluster requires confirmation.');
  // The assigned units are read before the removal clears their workspace. A room removed through /groups keeps its own note (groups.mjs).
  const assigned = groupAlias || !isUuid(id) ? [] : await assignedUnits(context, id);
  const removed = await withLocalChanges(context.store, async () => {
    const prepared = await prepareClusterRemoval(context, id, input.expectedRevision), changeId = randomUUID();
    const undo = await prepareChangeUndo(context, { id: changeId, permission: 'chat.manage', resourceIds: [id], entries: prepared.entries, events: prepared.undoEvents });
    const result = { clusterId: id, ...(groupAlias ? { groupId: id } : {}), changeId, undoUntil: undo.undoUntil };
    await commitChange(context, { id: changeId, entries: [...prepared.entries, await archiveNoteEntry(context, id), undo.entry], events: prepared.events, response: { status: 200, body: result } });
    const { refreshClusterProjects } = await import('./settings.mjs');
    await refreshClusterProjects(context);
    return result;
  });
  if (!groupAlias) await withLocalChanges(context.store, () => keepArchiveNote(context, id, assigned)).catch(error => { if (durableFileFailure(error)) throw error; });
  return removed;
}
export async function clusterChoices(context, unitId) {
  const state = (await readUnitStates(context)).find(item => item.id === unitId);
  if (!state || unitId === 'root:master' || stateHeader(state.bytes, 'removed') === 'true') return { clusterId: null, choices: [], ambiguous: false };
  const choices = (await rawClusters(context)).filter(item => !item.cluster.deleted && item.cluster.members.includes(unitId)).map(item => item.cluster.id).sort();
  // A header naming a cluster the agent is not in reads as absent.
  const named = stateHeader(state.bytes, 'cluster-id'), assigned = choices.includes(named) ? named : null;
  return { clusterId: assigned ?? (choices.length === 1 ? choices[0] : null), choices, ambiguous: choices.length > 1 && assigned === null };
}

export async function prepareWorkspaceMembership(context, unitId, clusterId) {
  const entries = [], events = [];
  for (const current of await rawClusters(context)) {
    if (current.cluster.deleted || current.cluster.id !== clusterId && current.cluster.link.kind === 'none') continue;
    const members = current.cluster.members.filter(id => id !== unitId);
    if (current.cluster.id === clusterId) members.push(unitId);
    members.sort();
    if (canonicalJson(members) === canonicalJson(current.cluster.members)) continue;
    if (members.length > 255) fail(422, 'invalid_members', 'A cluster can include at most 255 agents.');
    const relative = `user/relay/chats/${current.cluster.id}/chat.md`, beforeChat = await readBytes(context.store, absolute(context, relative));
    if (!beforeChat || revisionOf(beforeChat) !== current.record.chatRevision) fail(409, 'chat_changed', 'The linked chat changed.');
    const afterChat = editChatMetadata(beforeChat, { members: ['root:master', ...members].sort() });
    const after = bytes({ ...current.record, members, chatRevision: revisionOf(afterChat) });
    entries.push(clusterEntry(context, current.relative, current.bytes, after), clusterEntry(context, relative, beforeChat, afterChat));
    events.push(...clusterEvents(projectGroup(after, current.cluster.id)),
      { name: 'chat.changed', chatId: current.cluster.id, data: { chat: projectChatBytes(afterChat, current.cluster.id) } });
  }
  return { entries, events };
}

// Shared identities are journaled with their chats; absolute directories exist only in this owner's ledger.
const IDENTITY_READS = 6;

export async function prepareRepositoryClusters(context, projects, { remove = false, cache = null } = {}) {
  const records = await rawClusters(context), mapping = await readClusterMappings(context), entries = [], events = [], undoEvents = [], clusters = [];
  const links = structuredClone(mapping.record.links), known = new Map(records.map(item => [item.cluster.id, item]));
  // Reading a repository asks Git four times, and a first start does it for every project in turn (7.6 s for 26). The reads
  // only look, so they run a few at a time, and each one's failure is raised where the loop below reaches that project.
  const identities = new Map();
  const unread = projects.filter(project => project.eligible !== false && project.localPath && !(project.identity?.id && project.identity.path));
  for (let at = 0; at < unread.length; at += IDENTITY_READS) {
    await Promise.all(unread.slice(at, at + IDENTITY_READS).map(async project => {
      try {
        await assertNoLinks(project.localPath, cache ? { cache } : {});
        identities.set(project, { identity: await readRepositoryIdentity(project.localPath, { ...(context.settingsOwner ?? context), ...(cache ? { cache } : {}) }).catch(error => {
          if (error.code === 'git_unavailable') return null; throw error;
        }) });
      } catch (error) { identities.set(project, { error }); }
    }));
  }
  for (const project of projects) {
    const projectPath = project.eligible === false ? null : project.localPath;
    let identity = null;
    if (projectPath) {
      await assertNoLinks(projectPath, cache ? { cache } : {});
      const read = identities.get(project);
      if (read?.error) throw read.error;
      identity = project.identity?.id && project.identity.path ? project.identity : read ? read.identity : null;
    }
    let current = records.find(item => item.cluster.link.kind === 'repository' && item.cluster.link.projectId === project.name);
    if (!current && identity) current = records.find(item => links[mappingKey(item.cluster.link)]?.repositoryId === identity.id);
    if (remove) {
      if (current && !current.cluster.deleted) {
        if (project.additionId || project.id) {
          const view = await readProjection(context), members = new Set(clusterMembers(records.map(item => item.cluster), [current.cluster.id], view.units));
          if (view.sessions.some(session => members.has(session.unitId) && session.state !== 'stopped')) fail(409, 'stop_unavailable', 'Stop the owned sessions before removing this link.');
          const after = bytes({ ...current.record, link: { kind: 'none' } });
          entries.push(clusterEntry(context, current.relative, current.bytes, after));
          const detached = projectGroup(after, current.cluster.id);
          events.push(...clusterEvents(detached)); undoEvents.push(...clusterEvents(current.cluster)); clusters.push(detached);
          delete links[mappingKey(current.cluster.link)];
        } else {
          const prepared = await prepareClusterRemoval(context, current.cluster.id, current.cluster.revision);
          entries.push(...prepared.entries); events.push(...prepared.events); undoEvents.push(...prepared.undoEvents);
        }
      }
      continue;
    }
    const localPath = projectPath ? await realpath(projectPath).catch(error => { if (['ENOENT', 'EACCES', 'EPERM'].includes(error.code)) return null; throw error; }) : null;
    const folderPath = localPath && !project.additionId ? path.dirname(identity?.path ?? localPath) : null;
    const parent = records.find(item => item.cluster.id === current?.cluster.parentId && item.cluster.link.kind === 'folder');
    const folderId = folderPath ? parent?.cluster.link.folderId ?? uuidV8(['cluster-folder', pathKey(folderPath)]) : null;
    const folderClusterId = folderId ? parent?.cluster.id ?? uuidV8(['folder-cluster', folderId]) : null;
    if (folderId) {
      links[`folder:${folderId}`] = { kind: 'folder', folderId, machine: context.paths.machine, localPath: folderPath, identity: await directoryIdentity(folderPath) };
      if (!known.has(folderClusterId)) {
        const prepared = newRecords(context, recordFor(context, { id: folderClusterId, title: path.basename(folderPath), link: { kind: 'folder', folderId } }));
        known.set(folderClusterId, { cluster: prepared.cluster }); entries.push(...prepared.entries); events.push(...clusterEvents(prepared.cluster));
      }
    }
    const projectId = current?.cluster.link.projectId ?? project.name;
    links[`repository:${projectId}`] = { kind: 'repository', projectId, machine: context.paths.machine, localPath,
      identity: localPath ? await directoryIdentity(localPath) : null,
      repositoryId: identity?.id ?? null, worktrees: identity?.worktrees ?? [], additionId: project.additionId ?? project.id ?? null };
    if (!current) {
      const id = identity ? uuidV8(['repository-cluster', identity.id]) : uuidV8(['accepted-project-cluster', project.name]);
      if (known.has(id)) { clusters.push(known.get(id).cluster); continue; }
      const members = (await readUnitStates(context)).filter(state => state.id.startsWith(`project:${project.name}:`) && stateHeader(state.bytes, 'removed') !== 'true').map(state => state.id).sort();
      const prepared = newRecords(context, recordFor(context, { id, title: project.title ?? project.name, members, parentId: folderClusterId, link: { kind: 'repository', projectId } }));
      known.set(id, { cluster: prepared.cluster }); entries.push(...prepared.entries); events.push(...clusterEvents(prepared.cluster)); clusters.push(prepared.cluster);
    } else clusters.push(current.cluster);
  }
  const afterMapping = bytes({ ...mapping.record, links });
  if (!mapping.bytes?.equals(afterMapping)) entries.push({ resource: 'cluster-mappings', recordPath: mapping.file, beforeRevision: revisionOf(mapping.bytes), beforeBytes: mapping.bytes, afterBytes: afterMapping, private: true });
  return { entries, events, undoEvents, clusters };
}

export async function migrateClusters(context) {
  return withLocalChanges(context.store, async () => {
    await recoverTransactions(context.store);
    const manifestPath = path.join(context.paths.localDirectory, 'cluster-migration.json');
    const previous = await readBytes(context.store, manifestPath);
    if (previous) {
      const record = JSON.parse(previous);
      if (record.format !== 'hivem1nd-cluster-migration-v1' || record.machine !== context.paths.machine || record.phase !== 'complete') fail(409, 'cluster_changed', 'The cluster migration needs journal recovery.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      if (!isUuid(record.transactionId)) fail(409, 'cluster_changed', 'The cluster migration has no verified journal.');
      const journalBytes = await readBytes(context.store, path.join(context.paths.localDirectory, 'transactions', `${record.transactionId}.json`));
      const journal = journalBytes ? JSON.parse(journalBytes) : null;
      if (journal?.id !== record.transactionId || journal.phase !== 'committed') fail(409, 'cluster_changed', 'The cluster migration journal is incomplete.');
      return record;
    }
    const records = await rawClusters(context), entries = [], upgrades = new Map();
    for (const item of records) {
      if (item.record.format !== 'hivem1nd-group-v1') continue; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      const after = bytes({ ...item.record, format: 'hivem1nd-cluster-v1', parentId: null, link: { kind: 'none' } }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      entries.push(clusterEntry(context, item.relative, item.bytes, after));
      upgrades.set(path.resolve(absolute(context, item.relative)), { before: item.cluster.revision, after: revisionOf(after) });
    }
    const routesBytes = await readBytes(context.store, absolute(context, 'user/routes.md'));
    const routes = parseRoutes(routesBytes?.toString('utf8') ?? '');
    const projects = new Map((context.projects ?? []).map(project => [project.name, project]));
    for (const project of routes.projects) if (!projects.has(project.name)) projects.set(project.name, { name: project.name, localPath: null });
    const prepared = await prepareRepositoryClusters(context, [...projects.values()]);
    entries.push(...prepared.entries);
    const all = [...records.map(item => item.cluster), ...prepared.clusters];
    for (const state of await readUnitStates(context)) {
      if (state.id === 'root:master' || stateHeader(state.bytes, 'removed') === 'true' || stateHeader(state.bytes, 'cluster-id')) continue;
      const choices = [...new Set(all.filter(cluster => !cluster.deleted && cluster.members.includes(state.id)).map(cluster => cluster.id))];
      if (choices.length !== 1) continue;
      const after = replaceHeader(state.bytes, 'cluster-id', choices[0]);
      entries.push(clusterEntry(context, state.relative, state.bytes, after));
      upgrades.set(path.resolve(state.absolute), { before: revisionOf(state.bytes), after: revisionOf(after) });
    }
    // Rebind only guards that still match the migration's before bytes; retain every old Undo snapshot.
    const directory = path.join(context.paths.localDirectory, 'change-undo');
    for (const name of await listDurableDirectory(directory)) {
      if (!isUuid(name.slice(0, -5)) || !name.endsWith('.json')) continue;
      const file = path.join(directory, name), source = await readBytes(context.store, file), undo = JSON.parse(source);
      let changed = false;
      for (const entry of undo.entries ?? []) {
        const upgrade = upgrades.get(path.resolve(entry.recordPath));
        if (upgrade && entry.afterRevision === upgrade.before) { entry.afterRevision = upgrade.after; changed = true; }
      }
      if (changed) entries.push({ resource: `cluster-migration-undo:${name}`, recordPath: file, beforeRevision: revisionOf(source), beforeBytes: source, afterBytes: bytes(undo), private: true });
    }
    const transactionId = randomUUID();
    const manifest = { format: 'hivem1nd-cluster-migration-v1', machine: context.paths.machine, transactionId, phase: 'complete', groupIds: records.map(item => item.cluster.id), at: new Date(context.now()).toISOString() }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    entries.push({ resource: 'cluster-migration', recordPath: manifestPath, beforeRevision: null, afterBytes: bytes(manifest), private: true });
    await commitChange({ ...context, receipt: null }, { id: transactionId, additionAcceptance: true, entries,
      events: [...prepared.events, { name: 'view.changed', data: { revision: null, collections: ['clusters', 'groups', 'units', 'chats'] } }], response: { status: 200, body: manifest } });
    return manifest;
  });
}

export async function validateClusterBundle(context, incoming) {
  const changes = incoming.filter(item => item.target?.kind === 'mind' && /^user\/gui\/groups\/[a-f0-9-]{36}\.json$/.test(item.target.path));
  if (!changes.length) return;
  const records = new Map((await rawClusters(context)).map(item => [item.cluster.id, item.cluster]));
  for (const item of changes) {
    const id = path.posix.basename(item.target.path, '.json');
    if (item.deleted) records.delete(id);
    else records.set(id, projectGroup(item.bytes, id));
  }
  assertTree([...records.values()]);
}

export async function validateWorkspaceBundle(context, incoming, machine = null) {
  const relevant = incoming.filter(item => item.target?.kind === 'mind' && (/^user\/(?:state|(?:projects|envs)\/[^/]+\/state)\/[^/]+\.md$/.test(item.target.path)
    || /^user\/gui\/groups\/[a-f0-9-]{36}\.json$/.test(item.target.path)));
  if (!relevant.length) return;
  const states = new Map((await readUnitStates(context)).map(state => [state.id, state]));
  const currentClusters = await rawClusters(context);
  const clusters = new Map(currentClusters.map(item => [item.cluster.id, item.cluster]));
  const changed = new Set();
  for (const item of relevant) {
    if (item.target.path.startsWith('user/gui/groups/')) {
      const id = path.posix.basename(item.target.path, '.json');
      if (item.deleted) clusters.delete(id);
      else clusters.set(id, projectGroup(item.bytes, id));
      continue;
    }
    if (item.deleted || !item.bytes) continue;
    const id = stateUnitId(item.bytes, item.target.path), before = states.get(id);
    if (before && (stateHeader(before.bytes, 'cluster-id') !== stateHeader(item.bytes, 'cluster-id')
      || stateHeader(before.bytes, 'workspace-revision') !== stateHeader(item.bytes, 'workspace-revision'))) {
      if (machine !== null && (stateHeader(before.bytes, 'machine') !== machine || stateHeader(item.bytes, 'machine') !== machine)) fail(422, 'invalid_record_owner', 'Only the owning machine may reassign a workspace.');
      changed.add(id);
    }
    states.set(id, { id, bytes: item.bytes });
  }
  // A member a packet adds must be an agent this mind knows, as groupMembers requires of a local edit (groups.mjs).
  for (const item of relevant.filter(item => item.target.path.startsWith('user/gui/groups/') && !item.deleted)) {
    const after = projectGroup(item.bytes, path.posix.basename(item.target.path, '.json'));
    const before = currentClusters.find(record => record.cluster.id === after.id)?.cluster;
    for (const member of after.members.filter(member => !before?.members.includes(member))) {
      const state = states.get(member);
      if (member === 'root:master' || !state || stateHeader(state.bytes, 'removed') === 'true' || stateHeader(state.bytes, 'role') === 'master') fail(422, 'invalid_members', 'Group members must be distinct existing non-master units.');
    }
  }
  for (const state of states.values()) {
    if (!changed.has(state.id) && !stateHeader(state.bytes, 'workspace-revision') || stateHeader(state.bytes, 'removed') === 'true') continue;
    const memberships = [...clusters.values()].filter(cluster => !cluster.deleted && cluster.members.includes(state.id));
    // A new assignment must be complete; one the owner left behind by removing the agent from its cluster is stale and counts as none.
    if (changed.has(state.id) && workspaceAssignment(stateHeader(state.bytes, 'cluster-id'), memberships) === 'stale') fail(422, 'invalid_workspace', 'A workspace assignment requires its complete membership bundle.');
    for (const item of relevant.filter(item => item.target.path.startsWith('user/gui/groups/') && !item.deleted)) {
      const after = projectGroup(item.bytes, path.posix.basename(item.target.path, '.json'));
      const before = currentClusters.find(record => record.cluster.id === after.id)?.cluster;
      if (Boolean(before?.members.includes(state.id)) === after.members.includes(state.id)) continue;
      const relative = `user/relay/chats/${after.id}/chat.md`;
      const chat = incoming.findLast(entry => entry.target?.kind === 'mind' && entry.target.path === relative);
      if (!chat?.bytes || chat.deleted || revisionOf(chat.bytes) !== JSON.parse(item.bytes).chatRevision) fail(422, 'invalid_workspace', 'Workspace memberships and their chats must change together.');
    }
  }
}
