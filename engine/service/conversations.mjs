import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { CLUSTER_ROLES, CoreError, canonicalJson, isUuid, parseTaskId, parseUnitId, replaceHeader, uuidV8, validateName } from './identity.mjs';
import { prepareUnitCreation, validateFolders } from './units.mjs';
import { prepareDirectChat } from './chats.mjs';
import { prepareWorkspaceMembership, rawClusters, resolveClusterLink } from './clusters.mjs';
import { readRepositoryIdentity } from './cluster-git.mjs';
import { resolveRoleTemplate } from './role-templates.mjs';
import { readUnitStates, stateHeader, stateRunsIn } from './state.mjs';
import { checkRevision, commitChange, readBytes, revisionOf, withLocalChanges, withLocks, withReceipt } from './store.mjs';
import { connectedClients } from './settings.mjs';
import { launchBoundary, validateRunsIn } from './runs-in.mjs';
import { validInstructions } from './sessions.mjs';
import { verifiedSessionScope } from './file-access.mjs';
import { readSessions } from './projection.mjs';
import { loadTask } from './tasks.mjs';
import { adaptCanvasLayout, canvasFrame, parseCanvasRef, projectCanvasRecord, readCanvasRecords, validateCanvasBundle } from './canvas.mjs';
import { locateEditor } from './editors.mjs';

const FIELDS = ['templateId', 'templateRevision', 'repositoryId', 'agentChoice', 'leadId', 'position', 'requestId', 'expectedLayoutRevision', 'expectedRepositoryRevision', 'instructions', 'folders', 'alias'];

export async function createConversation(context, input) {
  const actor = await creationActor(context);
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !FIELDS.includes(key))) {
    throw new CoreError(422, 'invalid_body', 'The conversation body is not valid.');
  }
  if (input.requestId !== undefined && !isUuid(input.requestId)) throw new CoreError(422, 'invalid_body', 'The request id must be a UUID.');
  if (Object.hasOwn(input, 'position')) validatePosition(input.position);
  if (!validInstructions(input.instructions)) throw new CoreError(422, 'invalid_body', 'The instructions must be plain text of at most 4000 characters.');
  if (input.alias !== undefined && (typeof input.alias !== 'string' || input.alias.length > 128 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(input.alias))) throw new CoreError(422, 'invalid_alias', 'The name must be a single line of at most 128 characters.');
  // The folders the session works in (4-02): the first is the working folder.
  const folders = Object.hasOwn(input, 'folders') ? await validateFolders(input.folders) : null;
  if (input.templateId === 'overseer' && input.instructions != null) throw new CoreError(422, 'invalid_body', 'The Overseer keeps its fixed instructions.');
  if (actor) {
    if (input.templateId === 'overseer') throw new CoreError(403, 'forbidden', 'An agent cannot create another Overseer.');
    assertRepositoryScope(actor, input.repositoryId ?? null);
  }
  const requestId = context.receipt?.key ?? input.requestId;
  if (!isUuid(requestId)) throw new CoreError(422, 'invalid_body', 'Conversation creation needs a stable request id.');
  const run = receipt => withLocks(context.store, ['overseer:create'], () => withLocalChanges(context.store,
    () => createLocked({ ...context, receipt }, input, requestId, actor, folders)));
  if (context.receipt) return run(context.receipt);
  const result = await withReceipt(context.store, { principal: context.principal.unitId ?? 'root:master', key: requestId,
    requestId, method: 'POST', path: '/conversations', body: input }, run);
  return result.replayed ? result.body : result;
}

async function createLocked(context, input, requestId, actor, folders = null) {
  if (actor) { actor = await creationActor(context); assertRepositoryScope(actor, input.repositoryId ?? null); }
  const template = await resolveRoleTemplate(context, input.templateId, input.templateRevision);
  const states = (await readUnitStates(context)).filter(record => stateHeader(record.bytes, 'removed') !== 'true');
  const overseers = states.filter(record => stateHeader(record.bytes, 'role') === 'overseer');
  if (overseers.length > 1 || template.role === 'overseer' && overseers.length) throw new CoreError(409, 'overseer_exists', 'An Overseer already exists.');
  const overseer = overseers[0] ?? null;
  let runsIn = input.agentChoice;
  if (runsIn === undefined || runsIn === 'same-as-overseer') {
    if (!overseer) throw new CoreError(409, 'agent_choice_required', 'An agent must be selected before creating this conversation.');
    if (stateHeader(overseer.bytes, 'machine') !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'The Overseer agent belongs to another machine. Select an available local agent explicitly.');
    runsIn = stateRunsIn(overseer.bytes);
    if (!runsIn) throw new CoreError(409, 'agent_choice_required', 'The Overseer has no selected agent.');
  }
  if (!runsIn || typeof runsIn !== 'object' || Array.isArray(runsIn)) throw new CoreError(422, 'unsupported_launch_choice', 'The agent choice is not valid.');
  const repositoryId = input.repositoryId ?? null;
  let cluster = null;
  if (repositoryId !== null) {
    validateName(repositoryId, { label: 'repository', max: 80 });
    if (template.role === 'overseer') throw new CoreError(422, 'invalid_scope', 'The Overseer belongs to the root of the mind.');
    const choices = (await rawClusters(context)).filter(item => !item.cluster.deleted && item.cluster.link.kind === 'repository' && item.cluster.link.projectId === repositoryId);
    if (choices.length !== 1) throw new CoreError(409, 'scope_unavailable', 'The repository needs one available repository cluster.');
    cluster = choices[0];
    if (!CLUSTER_ROLES.includes(template.role)) throw new CoreError(422, 'invalid_role', 'The role cannot belong to a repository cluster.');
    if (input.expectedRepositoryRevision !== undefined) checkRevision(cluster.bytes, input.expectedRepositoryRevision);
    const mapping = await resolveClusterLink(context, cluster.cluster.link, context.paths.machine);
    const repository = await readRepositoryIdentity(mapping.localPath, context.settingsOwner ?? context);
    if (!mapping.repositoryId || repository.id !== mapping.repositoryId) throw new CoreError(409, 'scope_unavailable', 'The repository identity is unavailable.');
  } else if (input.expectedRepositoryRevision !== undefined) throw new CoreError(422, 'invalid_body', 'A repository revision needs a repository.');
  const leadId = template.role === 'overseer' ? null : Object.hasOwn(input, 'leadId') ? input.leadId : overseer?.id ?? null;
  if (template.role === 'overseer' && input.leadId != null) throw new CoreError(422, 'invalid_lead', 'The Overseer cannot have a lead.');
  if (leadId !== null && !states.some(record => record.id === parseUnitId(leadId).id)) throw new CoreError(422, 'invalid_lead', 'The lead does not exist.');
  if (actor && leadId && leadId !== actor.unitId) {
    const lead = states.find(record => record.id === parseUnitId(leadId).id);
    if (stateHeader(lead.bytes, 'machine') !== context.paths.machine || parseUnitId(leadId).scope.id !== (repositoryId ? `project:${repositoryId}` : 'root')) {
      throw new CoreError(403, 'outside_scope', 'The lead must belong to this repository on this device.');
    }
  }
  const suffix = uuidV8(['conversation', context.principal.unitId ?? 'root:master', requestId]).replaceAll('-', '');
  const unitName = template.role === 'overseer' ? 'overseer' : `${template.role === 'custom' ? 'agent' : template.role}-${suffix}`;
  const clients = await connectedClients(context);
  runsIn = validateRunsIn(runsIn, clients);
  if (!launchBoundary(clients.find(client => client.id === runsIn.client))) throw new CoreError(409, 'scope_unavailable', 'The selected runtime has no verified native boundary.');
  const position = input.position ?? (actor ? await freePosition(context) : undefined);
  const prepared = await prepareUnitCreation(context, { unit: unitName, role: template.role, scope: cluster ? { kind: 'project', name: repositoryId } : 'root', machine: context.paths.machine,
    leadId, ...(template.role === 'custom' ? { roleName: template.roleName, roleDescription: template.roleDescription } : {}),
    ...(position ? { position } : {}) }, { unitName, leadId });
  const entries = prepared.transaction.entries, layout = entries.find(entry => entry.resource === 'user/gui/layout.json');
  if (input.expectedLayoutRevision !== undefined && input.expectedLayoutRevision !== layout.beforeRevision) {
    throw new CoreError(409, 'revision_conflict', 'The canvas layout changed since it was read.', { currentRevision: layout.beforeRevision });
  }
  const direct = await prepareDirectChat(context, prepared.id, template.title);
  const state = entries.find(entry => entry.resource.endsWith(`/state/${unitName}.md`));
  state.afterBytes = replaceHeader(state.afterBytes, 'runs-in', canonicalJson(runsIn));
  // The instructions the person wrote in the session setup; without them the preset's own text applies.
  if (typeof input.instructions === 'string' && input.instructions.trim()) state.afterBytes = replaceHeader(state.afterBytes, 'instructions', canonicalJson(input.instructions.trim()));
  if (folders) state.afterBytes = replaceHeader(state.afterBytes, 'folders', canonicalJson(folders));
  if (typeof input.alias === 'string' && input.alias.trim()) state.afterBytes = replaceHeader(state.afterBytes, 'alias', input.alias.trim());
  if (cluster) {
    state.afterBytes = replaceHeader(state.afterBytes, 'cluster-id', cluster.cluster.id);
    const membership = await prepareWorkspaceMembership(context, prepared.id, cluster.cluster.id);
    entries.push(...membership.entries); prepared.events.push(...membership.events);
  }
  const result = { unitId: prepared.id, chatId: direct.chat.id, unitRevision: revisionOf(state.afterBytes), chatRevision: direct.chat.revision,
    layoutRevision: revisionOf(layout.afterBytes), templateId: template.id, templateRevision: template.revision, repositoryId,
    machine: context.paths.machine, runsIn: stateRunsIn(state.afterBytes), ...(folders ? { folders } : {}), position: JSON.parse(layout.afterBytes).nodes[prepared.id], requestId, status: 'ready' };
  return commitChange(context, { id: randomUUID(), entries: [...entries, ...direct.entries], events: [...prepared.events.filter(event => event.name !== 'unit.changed'),
    { name: 'chat.changed', chatId: direct.chat.id, data: { chat: direct.chat } },
    { name: 'view.changed', data: { revision: result.unitRevision, collections: ['units', 'chats', 'canvas'] } }],
    response: { status: 201, body: result } });
}

async function creationActor(context) {
  const principal = context.principal;
  if (principal?.audience === 'desktop' && (!principal.capabilities || principal.capabilities.includes('unit.create'))) return null;
  const credential = context.credential;
  if (principal?.audience !== 'agent' || credential?.audience !== 'agent' || principal.unitId !== credential.unitId
    || principal.sessionId !== credential.sessionId || context.localPlanBinding) {
    throw new CoreError(403, 'forbidden', 'Creation needs the owned Overseer session.');
  }
  const scope = await verifiedSessionScope(context);
  const states = (await readUnitStates(context)).filter(record => stateHeader(record.bytes, 'removed') !== 'true');
  const overseers = states.filter(record => stateHeader(record.bytes, 'role') === 'overseer');
  if (overseers.length !== 1 || overseers[0].id !== principal.unitId || parseUnitId(principal.unitId).scope.kind !== 'root'
    || stateHeader(overseers[0].bytes, 'machine') !== context.paths.machine) {
    throw new CoreError(403, 'forbidden', 'Only the root Overseer on its owner may create team metadata.');
  }
  const session = (await readSessions(context)).find(item => item.id === principal.sessionId);
  if (!session || session.state === 'stopped' || session.unitId !== principal.unitId || session.machine !== context.paths.machine
    || session.client !== scope.client || session.nativeSessionId !== scope.nativeSessionId || session.launchKind === 'plan') {
    throw new CoreError(403, 'forbidden', 'Creation needs a current registered Overseer session.');
  }
  let repositoryId = undefined;
  if (session.taskId) {
    const task = await loadTask(context, session.taskId), taskScope = parseTaskId(task.id).scope;
    if (task.toId !== principal.unitId || task.status !== 'open' || taskScope.kind === 'environment') throw new CoreError(403, 'outside_scope', 'The originating task does not authorize creation here.');
    repositoryId = taskScope.kind === 'project' ? taskScope.name : null;
  }
  if (scope.clusterId) {
    const cluster = (await rawClusters(context)).find(item => item.cluster.id === scope.clusterId)?.cluster;
    const assigned = cluster?.link.kind === 'repository' ? cluster.link.projectId : null;
    if (repositoryId !== undefined && repositoryId !== assigned) throw new CoreError(403, 'outside_scope', 'The request and assigned workspace differ.');
    repositoryId = assigned;
  }
  return { unitId: principal.unitId, repositoryId };
}

// True only for an agent whose creation call creationActor would accept: the root Overseer on its owner machine.
export async function mayCreateTeam(context) {
  try { return Boolean(await creationActor(context)); } catch { return false; }
}

export async function assertOverseerCreation(context, input = null) {
  const actor = await creationActor(context);
  if (!actor) throw new CoreError(403, 'forbidden', 'This tool needs an Overseer agent.');
  if (input?.templateId === 'overseer') throw new CoreError(403, 'forbidden', 'An agent cannot create another Overseer.');
  if (input && Object.hasOwn(input, 'templateId')) assertRepositoryScope(actor, input.repositoryId ?? null);
  if (Array.isArray(input?.members)) await assertGroupScope(context, actor, input.members);
  return actor;
}

function assertRepositoryScope(actor, repositoryId) {
  if (actor.repositoryId !== undefined && actor.repositoryId !== repositoryId) throw new CoreError(403, 'outside_scope', 'Creation cannot widen the originating request scope.');
}

function validatePosition(position) {
  if (!position || typeof position !== 'object' || Array.isArray(position) || Object.keys(position).sort().join(',') !== 'x,y'
    || ['x', 'y'].some(key => typeof position[key] !== 'number' || !Number.isFinite(position[key]) || Math.abs(position[key]) > 100000)) {
    throw new CoreError(422, 'invalid_body', 'The position needs bounded finite x and y coordinates.');
  }
}

async function freePosition(context, width = 196, height = 88) {
  const raw = await readBytes(context.store, path.join(context.paths.mind, 'user/gui/layout.json'));
  const layout = adaptCanvasLayout(raw ? JSON.parse(raw) : null);
  const boxes = [...Object.values(layout.nodes).map(at => ({ ...at, width: 196, height: 88 })),
    ...Object.entries(layout.cards).map(([ref, at]) => ({ ...at, width: ref.startsWith('note:') ? 176 : 196, height: ref.startsWith('note:') ? 56 : 36 })),
    ...(await readCanvasRecords(context, 'groups')).filter(group => !group.deleted).map(group => canvasFrame(group, layout))];
  for (let y = 0; y <= 99000; y += 160) for (let x = 0; x <= 99000; x += 280) {
    if (boxes.every(box => x + width + 48 <= box.x || x >= box.x + box.width + 48 || y + height + 48 <= box.y || y >= box.y + box.height + 48)) return { x, y };
  }
  throw new CoreError(409, 'canvas_full', 'No free canvas position is available.');
}

export async function createConversationGroup(context, input) {
  let actor = await assertOverseerCreation(context);
  const allowed = ['title', 'members', 'position', 'expectedLayoutRevision', 'requestId'];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key)) || !isUuid(input.requestId)) throw new CoreError(422, 'invalid_body', 'Group creation needs a stable request and canonical members.');
  if (Object.hasOwn(input, 'position')) validatePosition(input.position);
  const id = uuidV8(['canvas-group', actor.unitId, input.requestId]), at = new Date(context.now()).toISOString();
  const value = { format: 'onem1nd-canvas-group-v1', id, title: input.title, members: input.members, createdAt: at, updatedAt: at, deleted: false, machine: context.paths.machine };
  const bytes = Buffer.from(`${canonicalJson(value)}\n`), group = projectCanvasRecord(bytes, 'groups', id);
  await assertGroupScope(context, actor, group.members);
  const result = await withReceipt(context.store, { principal: actor.unitId, key: input.requestId, requestId: input.requestId,
    method: 'POST', path: '/mcp/canvas_group_create', body: input }, receipt => withLocalChanges(context.store, async () => {
    actor = await assertOverseerCreation(context);
    await assertGroupScope(context, actor, group.members);
    const relative = `user/gui/canvas/groups/${id}.json`, layoutPath = 'user/gui/layout.json';
    const raw = await readBytes(context.store, path.join(context.paths.mind, layoutPath));
    if (input.expectedLayoutRevision !== undefined) checkRevision(raw, input.expectedLayoutRevision);
    const layout = adaptCanvasLayout(raw ? JSON.parse(raw) : null);
    const position = input.position ?? (group.members.length ? null : await freePosition(context, 244, 160));
    if (position) layout.frames[id] = position;
    const layoutBytes = Buffer.from(`${canonicalJson(layout)}\n`);
    const entries = [{ resource: relative, recordPath: path.join(context.paths.mind, relative), beforeRevision: null, afterBytes: bytes },
      { resource: layoutPath, recordPath: path.join(context.paths.mind, layoutPath), beforeRevision: revisionOf(raw), afterBytes: layoutBytes }];
    await validateCanvasBundle(context, entries.map(entry => ({ target: { kind: 'mind', path: entry.resource }, bytes: entry.afterBytes })), context.paths.machine);
    return commitChange({ ...context, receipt }, { id: randomUUID(), entries, events: [
      { name: 'layout.changed', data: { layout, revision: revisionOf(layoutBytes) } },
      { name: 'view.changed', data: { revision: group.revision, collections: ['canvas'] } },
    ], response: { status: 201, body: { groupId: id, group, layoutRevision: revisionOf(layoutBytes), frame: canvasFrame(group, layout), status: 'ready' } } });
  }));
  return result.replayed ? result.body : result;
}

async function assertGroupScope(context, actor, members) {
  const states = await readUnitStates(context), cards = await readCanvasRecords(context, 'cards');
  for (const ref of members) {
    const member = parseCanvasRef(ref);
    if (member.kind === 'agent') {
      const state = states.find(record => record.id === member.id);
      if (!state || stateHeader(state.bytes, 'machine') !== context.paths.machine) throw new CoreError(403, 'outside_scope', 'Group agents must belong to this device.');
      const scope = parseUnitId(member.id).scope;
      assertRepositoryScope(actor, scope.kind === 'project' ? scope.name : null);
    } else if (actor.repositoryId !== undefined) {
      const card = cards.find(card => card.ref === ref && !card.deleted);
      const repositoryId = card?.kind === 'repository' ? card.resourceId : card?.kind === 'board' ? (await locateEditor(context, card.resourceId)).project : undefined;
      if (repositoryId === undefined) throw new CoreError(403, 'outside_scope', 'The card is outside the originating request scope.');
      assertRepositoryScope(actor, repositoryId);
    }
  }
}
