import { readFile } from 'node:fs/promises';
import { lstatDurableFile } from '../relan/durable-files.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CLUSTER_ROLES, CoreError, canonicalJson, hashBytes, isUuid, parseUnitId, replaceHeader, unitStatePath, uuidV8, validateCustomRole, validateName, validateRole, canonicalScope } from './identity.mjs';
import { answersFor, readProjection, viewBatch } from './projection.mjs';
import { readUnitState as readState, readUnitStates } from './state.mjs';
import { checkRevision, commitChange, commitTransaction, prepareChangeUndo, readBytes, revisionOf, withLocalChanges, withLocks, withReceipt } from './store.mjs';
import { prepareUnitMembershipRemoval, prepareUnitMembershipRestore, projectGroup } from './groups.mjs';
import { editChatMetadata, projectChatBytes } from './chats.mjs';
import { sessionsForStop, stopSession } from './adapters.mjs';
import { noteSync, openSync, stageTransaction } from '../sync/store.mjs';
import { clusterChoices, clusterEntry, clusterEvents, prepareWorkspaceMembership, rawClusters, readCluster, resolveClusterLink } from './clusters.mjs';
import { readRepositoryIdentity } from './cluster-git.mjs';
import { launchBoundary, validateRunsIn } from './runs-in.mjs';
import { validInstructions } from './sessions.mjs';
import { lookKnown } from './looks.mjs';
import { connectedClients, prepareDefaultRunsIn } from './settings.mjs';
import { adaptCanvasLayout, prepareUnitCanvasRemoval, readCanvasRecords, validateCanvasBundle } from './canvas.mjs';

export async function createUnit(context, input, options = {}) {
  const run = () => options.receipt ? withReceipt(context.store, options.receipt, async (receipt) => {
    const prepared = await prepareUnitCreation(context, input);
    return finish(context, prepared, { ...prepared.transaction, receipt });
  }) : createPrepared(context, input);
  return input.role === 'overseer' ? withLocks(context.store, ['overseer:create'], run) : run();
}

async function createPrepared(context, input) {
  const prepared = await prepareUnitCreation(context, input);
  return finish(context, prepared, prepared.transaction);
}

export async function connectLead(context, unitId, input, { canvas = false } = {}) {
  if (input?.confirmed !== true) throw new CoreError(422, 'invalid_body', 'Connecting a lead needs confirmation.');
  const parsed = parseUnitId(unitId);
  if (parsed.id === 'root:master' || parsed.role === 'master') {
    throw new CoreError(422, 'invalid_lead', 'Master cannot have a lead.');
  }
  const current = await readState(context, parsed);
  if (!current || header(current.bytes, 'removed') === 'true') throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
  if (header(current.bytes, 'role') === 'master' || parsed.unit === 'master') {
    throw new CoreError(422, 'invalid_lead', 'Master cannot have a lead.');
  }
  const leadId = input.leadId ?? null;
  if (leadId !== null) {
    const lead = parseUnitId(leadId);
    const leadState = await readState(context, lead);
    if (!leadState || header(leadState.bytes, 'removed') === 'true') throw new CoreError(422, 'invalid_lead', 'The lead does not exist.');
    assertNoCycle(parsed.id, lead.id, await leadMap(context));
  }
  let next = setHeader(current.bytes, 'lead-id', leadId);
  if (leadId) {
    const lead = parseUnitId(leadId);
    next = setHeader(next, 'lead', lead.unit);
  } else next = setHeader(next, 'lead', null);
  const events = [
    { name: 'unit.changed', data: { unit: { id: parsed.id, leadId } } },
    { name: 'view.changed', data: { revision: hashBytes(next), collections: ['units', 'leads', 'squads', 'canvas'] } },
  ];
  const response = { unitId: parsed.id, leadId, revision: hashBytes(next) };
  const transaction = transactionOf(context, [{ resource: current.relative, recordPath: current.absolute,
    beforeRevision: input.expectedRevision, afterBytes: next }], events);
  if (canvas) {
    await commitChange(context, { ...transaction, events: events.filter(event => event.name === 'view.changed'), response: { status: 200, body: response } });
    return response;
  }
  return finish(context, {
    events,
    stage: [{ target: { kind: 'mind', path: current.relative }, bytes: next }],
  }, transaction);
}

export async function setUnitAlias(context, unitId, input) {
  const parsed = parseUnitId(unitId);
  const current = await readState(context, parsed);
  if (!current || header(current.bytes, 'removed') === 'true') throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
  if (!Object.hasOwn(input ?? {}, 'alias')) throw new CoreError(422, 'invalid_body', 'An alias value is required.');
  const alias = input.alias === null ? '' : input.alias;
  if (typeof alias !== 'string' || alias.length > 128 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(alias)) {
    throw new CoreError(422, 'invalid_alias', 'The alias must be a single line of at most 128 characters.');
  }
  const next = replaceHeader(current.bytes, 'alias', alias.trim());
  const events = [
    { name: 'unit.changed', data: { unit: { id: parsed.id } } },
    { name: 'view.changed', data: { revision: hashBytes(next), collections: ['units', 'leads', 'squads'] } },
  ];
  return finish(context, {
    events,
    stage: [{ target: { kind: 'mind', path: current.relative }, bytes: next }],
  }, transactionOf(context, [{ resource: current.relative, recordPath: current.absolute,
    beforeRevision: input.expectedRevision, afterBytes: next }], events));
}

export async function removeUnit(context, unitId, input) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('unit.create')) {
    throw new CoreError(403, 'forbidden', 'Only the desktop can remove a unit.');
  }
  if (input?.confirmed !== true) throw new CoreError(422, 'confirmation_required', 'Removing a unit requires confirmation.');
  const parsed = parseUnitId(unitId);
  if (parsed.id === 'root:master') throw new CoreError(422, 'invalid_unit', 'Master cannot be removed.');
  return withLocks(context.store, [`launch:${parsed.id}`], () => withLocalChanges(context.store, async () => {
    const current = await readState(context, parsed);
    if (!current) throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
    if (header(current.bytes, 'role') === 'master') throw new CoreError(422, 'invalid_unit', 'Master cannot be removed.');
    const key = uuidV8(['unit-removal', parsed.id, context.receipt?.principalHash ?? null, context.receipt?.key ?? input.expectedRevision]);
    const journalPath = path.join(context.store.localDirectory, 'unit-removals', `${key}.json`);
    let journalBytes = await readBytes(context.store, journalPath);
    let journal = journalBytes ? JSON.parse(journalBytes) : null;
    if (journal?.phase === 'committed' && header(current.bytes, 'removed') === 'true') return journal.response;
    if (header(current.bytes, 'removed') === 'true') throw new CoreError(404, 'unit_not_found', 'The unit is archived.');
    checkRevision(current.bytes, input.expectedRevision);
    // Before the sessions stop only the leads and the sessions are needed; the whole view is read once, after them.
    if ([...(await leadMap(context)).values()].some((unit) => unit.leadId === parsed.id)) throw new CoreError(409, 'unit_has_reports', 'Connect the surviving reports to another lead first.');
    const sessions = await sessionsForStop(context, parsed.id);
    const running = sessions.filter((session) => session.unitId === parsed.id && session.state !== 'stopped');
    let membership = await prepareUnitMembershipRemoval(context, parsed.id);
    const newJournal = !journal || journal.phase === 'committed';
    if (newJournal) {
      journal = { format: 'hivem1nd-unit-removal-v1', id: randomUUID(), unitId: parsed.id, expectedRevision: input.expectedRevision, // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
        phase: 'prepared', stoppedSessionIds: [], stoppingSessionId: null };
    }
    const journalEntry = (value) => ({ resource: `unit-removal:${key}`, recordPath: journalPath,
      beforeRevision: revisionOf(journalBytes), afterBytes: Buffer.from(`${canonicalJson(value)}\n`), private: true });
    const saveJournal = async (value) => {
      const entry = journalEntry(value);
      await commitTransaction(context.store, { id: randomUUID(), entries: [entry], events: [] });
      journalBytes = entry.afterBytes;
      journal = value;
    };
    if (newJournal) await saveJournal(journal);
    if (journal.phase === 'stopping' && !sessions.some(item => item.id === journal.stoppingSessionId
      && item.state === 'stopped' && item.endReason === 'native-acknowledged')) {
      throw new CoreError(409, 'stop_unavailable', 'The interrupted stop has no verified acknowledgment.');
    }
    for (const session of running) {
      if (journal.stoppedSessionIds.includes(session.id)) continue;
      await saveJournal({ ...journal, phase: 'stopping', stoppingSessionId: session.id });
      try {
        await stopSession(context, session.id, { confirmed: true, onAcknowledged: () => {
          const value = { ...journal, phase: 'prepared', stoppingSessionId: null, stoppedSessionIds: [...journal.stoppedSessionIds, session.id] };
          const entry = journalEntry(value);
          journal = value;
          journalBytes = entry.afterBytes;
          return [entry];
        } });
      } catch (error) {
        if (['remote_session', 'stop_unavailable', 'client_unavailable'].includes(error.code)) throw new CoreError(409, 'stop_unavailable', 'The running session could not be stopped safely.');
        throw error;
      }
      if (context.removalFault === 'after-stop') throw new CoreError(500, 'injected_crash', 'Injected crash after acknowledged stop.');
    }
    checkRevision((await readState(context, parsed))?.bytes, input.expectedRevision);
    const view = await readProjection(context);
    if (view.units.some((unit) => unit.leadId === parsed.id)) throw new CoreError(409, 'unit_has_reports', 'Connect the surviving reports to another lead first.');
    membership = await prepareUnitMembershipRemoval(context, parsed.id);
    const unit = view.units.find((unit) => unit.id === parsed.id);
    const canvas = await prepareUnitCanvasRemoval(context, parsed.id);
    // What the archive took besides the unit, kept in the unit's own state so R8 can put it back: the rooms it was in and its canvas
    // groups and connections.
    const taken = (collection) => canvas.map((item) => new RegExp(`^user/gui/canvas/${collection}/([0-9a-f-]{36})\\.json$`).exec(item.resource)?.[1]).filter(Boolean);
    const note = canonicalJson({ rooms: membership.groupIds, canvasGroups: taken('groups'), connections: taken('connections') });
    const next = replaceHeader(replaceHeader(current.bytes, 'removed', 'true'), 'archived-from', note);
    const entries = [{ resource: current.relative, recordPath: current.absolute, beforeRevision: input.expectedRevision, beforeBytes: current.bytes, afterBytes: next }, ...membership.entries, ...canvas];
    const archivedUnit = { ...unit, removed: true, revision: revisionOf(next), sessionIds: [] };
    const events = [{ name: 'unit.changed', data: { unit: archivedUnit } }, ...membership.events];
    const undoEvents = [{ name: 'unit.changed', data: { unit: { ...unit, sessionIds: [] } } }, ...membership.undoEvents];
    for (const chat of view.allChats.filter((chat) => chat.kind === 'direct' && !chat.archived && chat.members.includes(parsed.id))) {
      const relative = `user/relay/chats/${chat.id}/chat.md`;
      const beforeBytes = await readBytes(context.store, absolute(context, relative));
      const afterBytes = editChatMetadata(beforeBytes, { listed: false, archived: true });
      entries.push({ resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(beforeBytes), beforeBytes, afterBytes });
      events.push({ name: 'chat.changed', chatId: chat.id, data: { chat: projectChatBytes(afterBytes, chat.id, chat) } });
      undoEvents.push({ name: 'chat.changed', chatId: chat.id, data: { chat } });
    }
    const changed = { name: 'view.changed', data: { revision: revisionOf(next), collections: ['units', 'mailboxes', 'chats', 'groups', 'leads', 'squads', 'canvas'] } };
    events.push(changed);
    undoEvents.push({ ...changed, data: { ...changed.data, revision: unit.revision } });
    const undo = await prepareChangeUndo(context, { id: journal.id, permission: 'unit.create', resourceIds: [parsed.id], entries, events: undoEvents });
    const response = { unitId: parsed.id, changeId: journal.id, undoUntil: undo.undoUntil };
    await commitChange(context, { id: journal.id, entries: [...entries, undo.entry, journalEntry({ ...journal, phase: 'committed', response })],
      events, response: { status: 200, body: response } });
    return response;
  }));
}

export async function patchLayout(context, input) {
  return withLocalChanges(context.store, () => patchLayoutLocked(context, input));
}

async function patchLayoutLocked(context, input) {
  const nodes = input?.nodes ?? null;
  const groups = input?.groups ?? null;
  const cards = input?.cards ?? null;
  const frames = input?.frames ?? null;
  if (!nodes && !groups && !cards && !frames) throw new CoreError(422, 'invalid_body', 'A layout patch needs a node, card, group or frame.');
  for (const values of [nodes, groups, cards, frames]) if (values !== null && (typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length > 1024)) throw new CoreError(422, 'invalid_body', 'A layout patch must contain bounded position maps.');
  const current = await readJson(context, 'user/gui/layout.json');
  const layout = adaptCanvasLayout(current.value);
  const nextNodes = { ...(layout.nodes ?? {}) };
  const nextGroups = { ...(layout.groups ?? {}) };
  for (const [id, position] of Object.entries(nodes ?? {})) {
    parseUnitId(id);
    if (!(await readState(context, parseUnitId(id)))) throw new CoreError(422, 'unknown_unit', 'The layout names a unit that does not exist.');
    nextNodes[id] = { x: coordinate(position?.x), y: coordinate(position?.y) };
  }
  for (const [id, group] of Object.entries(groups ?? {})) {
    // A scope group, or the frame of a cluster: the place a person dragged it to and whether it is collapsed.
    if (!/^(project|env):[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) && !/^cluster:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new CoreError(422, 'invalid_body', 'The group id is not canonical.');
    const prior = nextGroups[id] ?? {};
    const collapsed = Object.prototype.hasOwnProperty.call(group, 'collapsed') ? group.collapsed === true : prior.collapsed === true;
    // A cluster frame may be collapsed without being moved, so its patch can leave the place out.
    if (id.startsWith('cluster:') && group?.x === undefined && group?.y === undefined && Object.prototype.hasOwnProperty.call(group, 'collapsed')) nextGroups[id] = { ...prior, collapsed };
    else nextGroups[id] = { ...prior, x: coordinate(group?.x), y: coordinate(group?.y), collapsed };
  }
  const nextCards = { ...layout.cards }, nextFrames = { ...layout.frames };
  for (const [id, at] of Object.entries(cards ?? {})) nextCards[id] = { x: coordinate(at?.x), y: coordinate(at?.y) };
  for (const [id, at] of Object.entries(frames ?? {})) nextFrames[id] = { x: coordinate(at?.x), y: coordinate(at?.y) };
  const next = { ...layout, nodes: nextNodes, groups: nextGroups, cards: nextCards, frames: nextFrames };
  const bytes = Buffer.from(`${canonicalJson(next)}\n`);
  // A stale writer learns of the newer layout before its targets are checked, so it reconciles instead of failing on a card that is gone since.
  if ((input.expectedRevision ?? null) !== current.revision) throw new CoreError(409, 'revision_conflict', 'The record changed since it was read.', { currentRevision: current.revision });
  await validateCanvasBundle(context, [{ target: { kind: 'mind', path: 'user/gui/layout.json' }, bytes }]);
  const events = [
    { name: 'layout.changed', data: { layout: next, revision: hashBytes(bytes) } },
    { name: 'view.changed', data: { revision: hashBytes(bytes), collections: ['units', 'canvas'] } },
  ];
  const result = await commitChange(context, { id: randomUUID(), entries: [{
    resource: 'user/gui/layout.json',
    recordPath: absolute(context, 'user/gui/layout.json'),
    beforeRevision: input.expectedRevision ?? null,
    afterBytes: bytes,
  }], events, response: { status: 200, body: { layout: next, revision: hashBytes(bytes) } } });
  return { ...result, replayed: false };
}

export async function patchSettings(context, input) {
  const hasLook = Object.prototype.hasOwnProperty.call(input ?? {}, 'look');
  const hasLanguage = Object.prototype.hasOwnProperty.call(input ?? {}, 'language');
  const hasSendToAgent = Object.hasOwn(input ?? {}, 'sendToAgent');
  if (!hasLook && !hasLanguage && !hasSendToAgent) throw new CoreError(422, 'invalid_body', 'Settings need a look or a language.');
  if (hasLook && !(await lookKnown(context, input.look))) throw new CoreError(422, 'invalid_body', 'The look is not supported.');
  if (hasLanguage && input.language !== 'en' && input.language !== 'es') throw new CoreError(422, 'invalid_body', 'The language is not supported.');
  if (hasSendToAgent && typeof input.sendToAgent !== 'boolean') throw new CoreError(422, 'invalid_body', 'Send to agent must be a boolean.');
  const current = await readJson(context, 'user/gui/settings.json');
  const settings = {
    ...(current.value ?? { format: 'hivem1nd-settings-v1', look: 'modern', language: 'en' }), // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    format: 'hivem1nd-settings-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  };
  if (hasLook) settings.look = input.look;
  if (hasLanguage) settings.language = input.language;
  settings.sendToAgent = hasSendToAgent ? input.sendToAgent : settings.sendToAgent ?? true;
  const bytes = Buffer.from(`${canonicalJson(settings)}\n`);
  const events = [{ name: 'settings.changed', data: { settings, revision: hashBytes(bytes) } }];
  return finish(context, {
    events,
    stage: [{ target: { kind: 'mind', path: 'user/gui/settings.json' }, bytes }],
  }, transactionOf(context, [{
    resource: 'user/gui/settings.json',
    recordPath: absolute(context, 'user/gui/settings.json'),
    beforeRevision: input.expectedRevision ?? null,
    afterBytes: bytes,
  }], events));
}

export async function prepareUnitCreation(context, input, { unitName = null, leadId: selectedLead } = {}) {
  if (input?.runsIn) {
    if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop may choose an agent runtime.');
    if (input.machine !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Create the agent on its selected owner.');
    if (input.fresh !== undefined && typeof input.fresh !== 'boolean') throw new CoreError(422, 'invalid_body', 'Fresh must be a boolean.');
  }
  if (input?.clusterId) input = await deriveClusterUnit(context, input);
  if (unitName !== null) input = { ...input, unit: unitName };
  if (selectedLead !== undefined) input = { ...input, leadId: selectedLead };
  const capabilities = input.runsIn ? await connectedClients(context) : [];
  const runsIn = input.runsIn ? validateRunsIn(input.runsIn, capabilities) : null;
  if (runsIn && !launchBoundary(capabilities.find(client => client.id === runsIn.client))) throw new CoreError(409, 'scope_unavailable', 'The selected runtime has no verified native boundary.');
  const unit = validateName(input?.unit, { label: 'unit', max: 80 });
  const role = validateRole(input?.role);
  const custom = validateCustomRole(role, input?.roleName, input?.roleDescription);
  const scope = canonicalScope(input?.scope);
  const machine = validateName(input?.machine, { label: 'machine', max: 48 });
  const id = parseUnitId(unitIdFor(unit, scope));
  if (role === 'master' || id.id === 'root:master') throw new CoreError(422, 'invalid_role', 'Master already exists.');
  const beat = await readBeat(context, machine);
  if (!answersFor(beat, context.now())) {
    throw new CoreError(409, 'machine_unavailable', 'The selected machine is not answering.', { machine, heartbeatAt: beat?.heartbeatAt ?? null });
  }
  const existing = await leadMap(context);
  if (existing.has(id.id)) {
    throw new CoreError(409, 'unit_exists', 'The unit already exists.');
  }
  if (role === 'overseer' && [...existing.values()].some((item) => item.role === 'overseer')) {
    throw new CoreError(409, 'overseer_exists', 'An Overseer already exists.');
  }
  const leadId = input.leadId ?? null;
  if (leadId !== null) {
    const lead = parseUnitId(leadId);
    if (!existing.has(lead.id)) {
      throw new CoreError(422, 'invalid_lead', 'The lead does not exist.');
    }
  }
  const position = input.position ? { x: coordinate(input.position.x), y: coordinate(input.position.y) } : { x: 0, y: 0 };
  const state = Buffer.from(renderState({ unit, id: id.id, role, custom, scope, machine, leadId, job: input.job ?? null, model: input.model ?? null, clusterId: input.clusterId ?? null, runsIn, fresh: role === 'overseer' ? input.fresh ?? true : null }));
  const layoutFile = await readJson(context, 'user/gui/layout.json');
  const layout = layoutFile.value ?? { format: 'hivem1nd-layout-v1', nodes: {}, groups: {} }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  layout.nodes = { ...(layout.nodes ?? {}), [id.id]: position };
  const layoutBytes = Buffer.from(`${canonicalJson({ ...layout, format: 'hivem1nd-layout-v1' })}\n`); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  const events = [
    { name: 'unit.changed', data: { unit: { id: id.id, unit, role, roleName: custom?.name ?? null, machine, leadId } } },
    { name: 'layout.changed', data: { layout: JSON.parse(layoutBytes.toString('utf8')), revision: hashBytes(layoutBytes) } },
    { name: 'view.changed', data: { revision: hashBytes(state), collections: ['units', 'leads', 'squads'] } },
  ];
  const relative = unitStatePath(id);
  const membership = input.clusterId ? await prepareClusterMembership(context, input.clusterId, id.id, input.expectedRevision) : [];
  const defaults = input.useAsDefault === true && runsIn ? [await prepareDefaultRunsIn(context, runsIn)] : [];
  if (membership.length) events.push(...clusterEvents(projectGroup(membership[0].afterBytes, input.clusterId)),
    { name: 'chat.changed', chatId: input.clusterId, data: { chat: projectChatBytes(membership[1].afterBytes, input.clusterId) } });
  return {
    id: id.id,
    events,
    stage: [
      { target: { kind: 'mind', path: relative }, bytes: state },
      { target: { kind: 'mind', path: 'user/gui/layout.json' }, bytes: layoutBytes },
      ...membership.map(entry => ({ target: { kind: 'mind', path: entry.resource }, bytes: entry.afterBytes })),
    ],
    transaction: transactionOf(context, [
      { resource: relative, recordPath: absolute(context, relative), beforeRevision: null, afterBytes: state },
      { resource: 'user/gui/layout.json', recordPath: absolute(context, 'user/gui/layout.json'), beforeRevision: layoutFile.revision, afterBytes: layoutBytes },
      ...membership,
      ...defaults,
    ], events),
  };
}

async function finish(context, prepared, transaction) {
  return withLocalChanges(context.store, () => finishLocked(context, prepared, transaction));
}

async function finishLocked(context, prepared, transaction) {
  const leadId = prepared.events.find((event) => event.name === 'unit.changed')?.data?.unit?.leadId;
  if (leadId) {
    const lead = await readState(context, parseUnitId(leadId));
    if (!lead || header(lead.bytes, 'removed') === 'true') throw new CoreError(422, 'invalid_lead', 'The lead does not exist.');
  }
  const result = await commitTransaction(context.store, transaction);
  const sync = context.sync ?? openSync({ store: context.store, paths: context.paths, now: () => context.now() });
  const changes = await stageTransaction(sync, prepared.stage.map((entry) => ({
    ...entry,
    id: uuidV8(['unit-change', transaction.id, entry.target.kind, entry.target.path, hashBytes(entry.bytes)]),
  })), { transactionId: transaction.id });
  noteSync(context, changes.length ? 'pending' : 'local');
  if (context.pulse) {
    const published = await context.pulse.changed(changes.map((item) => item.id));
    if (published?.published === true) noteSync(context, 'published');
  }
  const projected = new Map();
  const batch = viewBatch(context);
  for (const event of prepared.events) {
    const id = event.name === 'unit.changed' ? event.data?.unit?.id : null;
    if (!id || projected.has(id)) continue;
    projected.set(id, await batch.detail('units', id));
  }
  for (const event of prepared.events) {
    const id = event.name === 'unit.changed' ? event.data?.unit?.id : null;
    if (id && projected.has(id)) event.data = { unit: projected.get(id) };
    context.store.events.push(event);
    context.bus?.emit(event);
  }
  return { ...result, replayed: false, unit: [...projected.values()].at(-1) ?? null };
}

function transactionOf(context, entries, events) {
  return {
    id: randomUUID(),
    entries: entries.map((entry) => ({ ...entry, afterBytes: entry.afterBytes })),
    events: [],
    response: { status: 200, body: null },
  };
}

function renderState(fields) {
  const lines = [
    `unit: ${fields.unit}`,
    `unit-id: ${fields.id}`,
    `role: ${fields.role}`,
    ...(fields.custom ? [`role-name: ${fields.custom.name}`, `role-description: ${JSON.stringify(fields.custom.description)}`] : []),
    `state: in`,
    `machine: ${fields.machine}`,
  ];
  if (fields.leadId) lines.push(`lead-id: ${fields.leadId}`);
  if (fields.job) lines.push(`job: ${fields.job}`);
  if (fields.model) lines.push(`model: ${fields.model}`);
  if (fields.clusterId) lines.push(`cluster-id: ${fields.clusterId}`);
  if (fields.runsIn) lines.push(`runs-in: ${canonicalJson(fields.runsIn)}`);
  if (fields.fresh !== null) lines.push(`fresh: ${fields.fresh}`);
  return `${lines.join('\n')}\n\nReady.\n`;
}

// The unit name of a custom role comes from its name: plain letters and digits joined by hyphens.
function roleSlug(name) {
  const slug = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return slug || 'agent';
}

function unitIdFor(unit, scope) {
  if (scope.kind === 'root') return `root:${unit}`;
  if (scope.kind === 'environment') return `env:${scope.name}:${unit}`;
  return `project:${scope.name}:${unit}`;
}

export async function resolveUnitCluster(context, unitId) {
  const choice = await clusterChoices(context, unitId);
  if (choice.ambiguous) throw new CoreError(409, 'scope_unresolved', 'Choose a cluster explicitly before a write-capable launch.');
  return choice.clusterId;
}

export async function assignUnitRepository(context, unitId, projectId, input, { status = 200 } = {}) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('unit.connect')) throw new CoreError(403, 'forbidden', 'Only the desktop may assign a repository.');
  if (input.confirmed !== true) throw new CoreError(422, 'confirmation_required', 'Changing the work repository requires confirmation.');
  const parsed = parseUnitId(unitId);
  return withLocks(context.store, [`launch:${parsed.id}`], () => withLocalChanges(context.store, async () => {
    const current = await readState(context, parsed);
    if (!current || header(current.bytes, 'removed') === 'true') throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
    if (['master', 'overseer'].includes(header(current.bytes, 'role'))) throw new CoreError(422, 'invalid_unit', 'This agent cannot be assigned on the canvas.');
    if (header(current.bytes, 'machine') !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Change the repository on the owning machine.');
    checkRevision(current.bytes, input.expectedRevision);
    const choice = await clusterChoices(context, unitId), clusters = await rawClusters(context);
    const target = projectId === null ? null : clusters.find(item => !item.cluster.deleted && item.cluster.link.kind === 'repository' && item.cluster.link.projectId === projectId);
    if (projectId !== null && !target) throw new CoreError(409, 'scope_unavailable', 'The repository has no assigned cluster.');
    const guarded = target ?? clusters.find(item => item.cluster.id === choice.clusterId);
    if (guarded) checkRevision(guarded.bytes, input.expectedClusterRevision);
    const verifyRepository = async () => {
      if (!target) return;
      const mapping = await resolveClusterLink(context, target.cluster.link, context.paths.machine);
      const repository = await readRepositoryIdentity(mapping.localPath, context.settingsOwner ?? context);
      if (!mapping.repositoryId || repository.id !== mapping.repositoryId) throw new CoreError(409, 'scope_unavailable', 'The repository identity is unavailable.');
    };
    await verifyRepository();
    await prepareWorkspaceMembership(context, unitId, target?.cluster.id ?? null);
    for (const session of (await sessionsForStop(context, unitId)).filter(session => session.unitId === unitId && session.state !== 'stopped')) {
      const stopped = await stopSession(context, session.id, { confirmed: true });
      if (stopped.acknowledged !== true) throw new CoreError(409, 'stop_unavailable', 'The running session did not acknowledge the stop.');
    }
    checkRevision((await readState(context, parsed))?.bytes, input.expectedRevision);
    if (guarded) checkRevision((await rawClusters(context)).find(item => item.cluster.id === guarded.cluster.id)?.bytes, input.expectedClusterRevision);
    await verifyRepository();
    const membership = await prepareWorkspaceMembership(context, unitId, target?.cluster.id ?? null);
    const next = replaceHeader(setHeader(current.bytes, 'cluster-id', target?.cluster.id ?? null), 'workspace-revision', randomUUID());
    const entries = [{ resource: current.relative, recordPath: current.absolute, beforeRevision: revisionOf(current.bytes), afterBytes: next }, ...membership.entries];
    const result = { unitId, clusterId: target?.cluster.id ?? null, repositoryId: projectId, revision: revisionOf(next) };
    await commitChange(context, { id: randomUUID(), entries, events: [...membership.events,
      { name: 'view.changed', data: { revision: result.revision, collections: ['units', 'clusters', 'groups', 'chats', 'canvas'] } }], response: { status, body: result } });
    return result;
  }));
}

async function deriveClusterUnit(context, input) {
  const cluster = await readCluster(context, input.clusterId, { machine: input.machine ?? context.paths.machine });
  if (input.expectedRevision !== undefined && input.expectedRevision !== cluster.revision) throw new CoreError(409, 'cluster_changed', 'The selected cluster changed before agent creation.');
  if (!CLUSTER_ROLES.includes(input.role)) throw new CoreError(422, 'invalid_role', 'A cluster agent has a preset role or a custom one.');
  const custom = validateCustomRole(input.role, input.roleName, input.roleDescription);
  if (cluster.link.kind !== 'none') await resolveClusterLink(context, cluster.link, context.paths.machine);
  const scope = cluster.link.kind === 'repository' ? { kind: 'project', name: cluster.link.projectId } : { kind: 'root' };
  const records = (await readUnitStates(context)).sort((left, right) => left.id.localeCompare(right.id)), clusters = await rawClusters(context);
  const base = `${custom ? roleSlug(custom.name) : input.role}-${scope.name ?? cluster.id.slice(0, 8)}`.slice(0, 70);
  let unit = base, index = 2;
  while (records.some(record => record.id === unitIdFor(unit, scope))) unit = `${base}-${index++}`;
  // A lead chosen on the Map, by dropping a connection, wins over the one the cluster implies.
  let current = input.leadId ? null : cluster, leadId = input.leadId ?? null;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    leadId = records.find(record => current.members.includes(record.id) && header(record.bytes, 'role') === 'overlord' && header(record.bytes, 'removed') !== 'true')?.id ?? null;
    if (leadId) break;
    current = clusters.find(record => record.cluster.id === current.parentId)?.cluster;
  }
  leadId ??= records.find(record => header(record.bytes, 'role') === 'overseer' && header(record.bytes, 'removed') !== 'true')?.id ?? null;
  return { ...input, unit, scope, machine: context.paths.machine, leadId };
}

export async function setUnitRunsIn(context, unitId, input) {
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop may change Runs in.');
  const parsed = parseUnitId(unitId), current = await readState(context, parsed);
  if (!current || header(current.bytes, 'removed') === 'true') throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
  if (input.machine !== context.paths.machine || header(current.bytes, 'machine') !== input.machine) throw new CoreError(409, 'machine_unavailable', 'Change Runs in on its owning machine.');
  const capabilities = await connectedClients(context), choice = validateRunsIn(input.runsIn, capabilities);
  if (!launchBoundary(capabilities.find(client => client.id === choice.client))) throw new CoreError(409, 'scope_unavailable', 'The selected runtime has no verified native boundary.');
  // The next session's instructions travel with who answers (B21b); the Overseer's stay fixed.
  if (input.instructions !== undefined && (!validInstructions(input.instructions) || header(current.bytes, 'role') === 'overseer')) throw new CoreError(422, 'invalid_body', 'These instructions cannot be set.');
  let next = replaceHeader(current.bytes, 'runs-in', canonicalJson(choice));
  if (typeof input.instructions === 'string' && input.instructions.trim()) next = replaceHeader(next, 'instructions', canonicalJson(input.instructions.trim()));
  else if ((input.instructions === null || input.instructions === '') && header(next, 'instructions')) next = replaceHeader(next, 'instructions', '""');
  const entries = [{ resource: current.relative, recordPath: current.absolute, beforeRevision: input.expectedRevision, afterBytes: next }];
  if (input.useAsDefault === true) entries.push(await prepareDefaultRunsIn(context, choice));
  const events = [{ name: 'unit.changed', data: { unit: { id: parsed.id } } }];
  return finish(context, { events, stage: [{ target: { kind: 'mind', path: current.relative }, bytes: next }] }, transactionOf(context, entries, events));
}

const FOLDERS_MAX = 64;

// The folders of a conversation (4-02): absolute paths, the first is the working folder. Every one has to exist on this machine.
export async function validateFolders(value) {
  const invalid = (message) => new CoreError(422, 'invalid_body', message);
  if (!Array.isArray(value) || value.length < 1 || value.length > FOLDERS_MAX) throw invalid('The folders are a list of from 1 to 64 absolute paths.');
  const folders = [], seen = new Set();
  for (const folder of value) {
    if (typeof folder !== 'string' || !folder || folder.length > 1024 || /[\u0000-\u001f\u007f]/.test(folder) || !path.isAbsolute(folder)) throw invalid('A folder is an absolute path.');
    const resolved = path.resolve(folder), key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) throw invalid('A folder is named twice.');
    seen.add(key);
    // A folder is a real directory: a link is not one (the launch refuses links too).
    const state = await lstatDurableFile(resolved).catch(() => null);
    if (!state?.isDirectory() || state.isSymbolicLink()) throw invalid('A folder does not exist on this machine.');
    folders.push(resolved);
  }
  return folders;
}

// R7: change the folders of a conversation. Like Runs in, the change is stored at once and a session takes it at its next start.
export async function setUnitFolders(context, unitId, input) {
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop may change the folders.');
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['folders', 'machine', 'expectedRevision'].includes(key))
    || typeof input.machine !== 'string' || typeof input.expectedRevision !== 'string') throw new CoreError(422, 'invalid_body', 'The folders, the machine and the revision are required.');
  const parsed = parseUnitId(unitId), current = await readState(context, parsed);
  if (!current || header(current.bytes, 'removed') === 'true') throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
  if (input.machine !== context.paths.machine || header(current.bytes, 'machine') !== input.machine) throw new CoreError(409, 'machine_unavailable', 'Change the folders on the owning machine.');
  checkRevision(current.bytes, input.expectedRevision);
  const folders = await validateFolders(input.folders);
  const next = replaceHeader(current.bytes, 'folders', canonicalJson(folders));
  const events = [{ name: 'unit.changed', data: { unit: { id: parsed.id } } }];
  return finish(context, { events, stage: [{ target: { kind: 'mind', path: current.relative }, bytes: next }] },
    transactionOf(context, [{ resource: current.relative, recordPath: current.absolute, beforeRevision: input.expectedRevision, afterBytes: next }], events));
}

// R8: bring an archived conversation back to the chat list, with its chat and the parts of it as they were, the rooms it was in and
// its canvas groups and connections, as far as they still make sense. What was skipped is named in the answer. The record of Undo
// lasts ten seconds; this does not expire.
export async function restoreUnit(context, unitId, input) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('unit.create')) {
    throw new CoreError(403, 'forbidden', 'Only the desktop can restore a unit.');
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['machine', 'expectedRevision'].includes(key))
    || typeof input.machine !== 'string' || typeof input.expectedRevision !== 'string') throw new CoreError(422, 'invalid_body', 'The machine and the revision are required.');
  const parsed = parseUnitId(unitId);
  return withLocks(context.store, [`launch:${parsed.id}`], () => withLocalChanges(context.store, async () => {
    const current = await readState(context, parsed);
    if (!current) throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
    if (header(current.bytes, 'removed') !== 'true') throw new CoreError(422, 'invalid_body', 'The conversation is not archived.');
    if (input.machine !== context.paths.machine || header(current.bytes, 'machine') !== input.machine) throw new CoreError(409, 'machine_unavailable', 'Restore the conversation on its owning machine.');
    checkRevision(current.bytes, input.expectedRevision);
    const view = await readProjection(context);
    const unit = view.allUnits.find((item) => item.id === parsed.id);
    let archived = {};
    try { archived = JSON.parse(header(current.bytes, 'archived-from') ?? '{}') ?? {}; } catch { archived = {}; }
    const ids = (value) => (Array.isArray(value) ? value : []).filter((id) => isUuid(id));
    const rooms = await prepareUnitMembershipRestore(context, parsed.id, ids(archived.rooms));
    const next = setHeader(replaceHeader(current.bytes, 'removed', 'false'), 'archived-from', null);
    // The canvas checks its ends against the units, so the unit as it will be is part of what it checks.
    const canvas = await prepareCanvasRestore(context, parsed.id, { canvasGroups: ids(archived.canvasGroups), connections: ids(archived.connections) },
      [{ target: { kind: 'mind', path: current.relative }, bytes: next }]);
    const entries = [{ resource: current.relative, recordPath: current.absolute, beforeRevision: input.expectedRevision, beforeBytes: current.bytes, afterBytes: next }, ...rooms.entries, ...canvas.entries];
    const events = [{ name: 'unit.changed', data: { unit: { ...unit, removed: false, revision: revisionOf(next), sessionIds: [] } } }, ...rooms.events];
    for (const chat of view.allChats.filter((chat) => chat.kind === 'direct' && chat.archived && chat.members.includes(parsed.id))) {
      const relative = `user/relay/chats/${chat.id}/chat.md`;
      const beforeBytes = await readBytes(context.store, absolute(context, relative));
      const afterBytes = editChatMetadata(beforeBytes, { listed: true, archived: false });
      entries.push({ resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(beforeBytes), beforeBytes, afterBytes });
      events.push({ name: 'chat.changed', chatId: chat.id, data: { chat: projectChatBytes(afterBytes, chat.id, chat) } });
    }
    const collections = ['chats', ...(rooms.restored.length ? ['groups', 'clusters'] : []), ...(canvas.restored.length ? ['canvas'] : [])];
    events.push({ name: 'view.changed', data: { revision: revisionOf(next), collections } });
    await commitChange(context, { id: randomUUID(), entries, events, response: { status: 200, body: { unitId: parsed.id } } });
    return { unit: await viewBatch(context).detail('units', parsed.id),
      restored: { rooms: rooms.restored.map((item) => item.id), connections: canvas.restored.filter((item) => item.kind === 'connection').map((item) => item.id),
        canvasGroups: canvas.restored.filter((item) => item.kind === 'canvasGroup').map((item) => item.id), skipped: [...rooms.skipped, ...canvas.skipped] } };
  }));
}

// The canvas records the archive took (a connection is a tombstone, a group lost the unit as a member), put back where the other end
// still exists.
async function prepareCanvasRestore(context, unitId, note, alongside = []) {
  const ref = `agent:${unitId}`, entries = [], restored = [], skipped = [], at = new Date(context.now()).toISOString();
  if (!note.canvasGroups.length && !note.connections.length) return { entries, restored, skipped };
  const live = new Set();
  for (const state of await readUnitStates(context)) if (header(state.bytes, 'removed') !== 'true' && state.id !== unitId) live.add(`agent:${state.id}`);
  for (const card of await readCanvasRecords(context, 'cards')) if (!card.deleted) live.add(card.ref);
  const load = async (collection, id) => {
    const relative = `user/gui/canvas/${collection}/${id}.json`, raw = await readBytes(context.store, absolute(context, relative));
    return raw ? { relative, raw, value: JSON.parse(raw.toString('utf8')) } : null;
  };
  const put = (found, value) => entries.push({ resource: found.relative, recordPath: absolute(context, found.relative), beforeRevision: revisionOf(found.raw), beforeBytes: found.raw,
    afterBytes: Buffer.from(`${canonicalJson({ ...value, updatedAt: at, machine: context.paths.machine })}\n`) });
  for (const id of note.connections) {
    const found = await load('connections', id);
    if (!found) { skipped.push({ kind: 'connection', id, reason: 'gone' }); continue; }
    if (!found.value.deleted) continue;
    const other = found.value.from === ref ? found.value.to : found.value.from;
    if (!live.has(other)) { skipped.push({ kind: 'connection', id, reason: 'endpoint_gone' }); continue; }
    put(found, { ...found.value, deleted: false });
    restored.push({ kind: 'connection', id });
  }
  for (const id of note.canvasGroups) {
    const found = await load('groups', id);
    if (!found || found.value.deleted) { skipped.push({ kind: 'canvasGroup', id, reason: found ? 'removed' : 'gone' }); continue; }
    if (found.value.members.includes(ref)) continue;
    put(found, { ...found.value, members: [...found.value.members, ref] });
    restored.push({ kind: 'canvasGroup', id });
  }
  if (!entries.length) return { entries, restored, skipped };
  try {
    await validateCanvasBundle(context, [...alongside, ...entries.map((entry) => ({ target: { kind: 'mind', path: entry.resource }, bytes: entry.afterBytes }))], context.paths.machine);
  } catch (error) {
    // A bundle the canvas would not accept (a connection that exists again since) is left as it is, and said.
    if (!(error instanceof CoreError)) throw error;
    return { entries: [], restored: [], skipped: [...skipped, ...restored.map((item) => ({ kind: item.kind, id: item.id, reason: 'invalid' }))] };
  }
  return { entries, restored, skipped };
}

async function prepareClusterMembership(context, clusterId, unitId, expectedRevision) {
  const current = (await rawClusters(context)).find(item => item.cluster.id === clusterId && !item.cluster.deleted);
  if (!current) throw new CoreError(409, 'cluster_changed', 'The cluster changed before creation.');
  if (expectedRevision !== undefined && current.cluster.revision !== expectedRevision) throw new CoreError(409, 'cluster_changed', 'The cluster changed before creation.');
  if (current.cluster.members.length >= 255) throw new CoreError(422, 'invalid_members', 'A cluster can include at most 255 agents.');
  const relative = `user/relay/chats/${clusterId}/chat.md`, beforeChat = await readBytes(context.store, absolute(context, relative));
  if (revisionOf(beforeChat) !== current.record.chatRevision) throw new CoreError(409, 'chat_changed', 'The linked chat changed.');
  const members = [...current.cluster.members, unitId].sort(), afterChat = editChatMetadata(beforeChat, { members: ['root:master', ...members].sort() });
  const after = Buffer.from(`${canonicalJson({ ...current.record, members, chatRevision: revisionOf(afterChat) })}\n`);
  return [clusterEntry(context, current.relative, current.bytes, after), clusterEntry(context, relative, beforeChat, afterChat)];
}

async function readBeat(context, machine) {
  if (!context.paths?.origin) return null;
  try {
    return JSON.parse(await readFile(path.join(context.paths.origin, 'machines', machine, 'service.json'), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function leadMap(context) {
  const map = new Map();
  for (const { bytes, id } of await readUnitStates(context)) {
    map.set(id, { id, role: header(bytes, 'role'), leadId: header(bytes, 'lead-id') });
  }
  return map;
}

function assertNoCycle(unitId, leadId, map) {
  const seen = new Set([unitId]);
  let current = leadId;
  while (current) {
    if (seen.has(current)) throw new CoreError(409, 'lead_cycle', 'The lead chain would loop.');
    seen.add(current);
    current = map.get(current)?.leadId ?? null;
  }
}

async function readJson(context, relative) {
  const bytes = await readBytes(context.store, absolute(context, relative));
  if (!bytes) return { value: null, revision: null };
  return { value: JSON.parse(bytes.toString('utf8')), revision: revisionOf(bytes) };
}

function absolute(context, relative) {
  return path.join(context.paths.mind, ...relative.split('/'));
}

function coordinate(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -100000 || value > 100000) {
    throw new CoreError(422, 'invalid_body', 'A layout coordinate must be a finite number from -100000 to 100000.');
  }
  return value;
}

function header(bytes, name) {
  const text = bytes.toString('utf8');
  const end = text.search(/\r?\n\r?\n/);
  const block = end >= 0 ? text.slice(0, end) : text;
  for (const line of block.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    if (line.slice(0, colon).trim() === name) return line.slice(colon + 1).trim();
  }
  return null;
}

function setHeader(bytes, name, value) {
  if (value === null) {
    const text = bytes.toString('utf8');
    const kept = text.split(/\r?\n/).filter((line) => !line.startsWith(`${name}:`));
    return Buffer.from(kept.join('\n'));
  }
  return replaceHeader(bytes, name, value);
}
