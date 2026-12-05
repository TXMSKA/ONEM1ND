import { durableFileFailure, readDurableFile } from '../relan/durable-files.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CoreError, canonicalJson, parseUnitId, uuidV8 } from './identity.mjs';
import { parseCanvasRef, projectCanvasRecord, readCanvas, readCanvasRecords, validateCanvasBundle } from './canvas.mjs';
import { rawClusters, clusterChoices } from './clusters.mjs';
import { readAttachments, writeAttachments } from './editors.mjs';
import { assignUnitRepository, connectLead } from './units.mjs';
import { readUnitState, stateHeader } from './state.mjs';
import { assertNoLinks } from './paths.mjs';
import { checkRevision, commitChange, readBytes, revisionOf, withLocalChanges } from './store.mjs';
import { verifiedSessionScope } from './file-access.mjs';

function fail(status, code, message) { throw new CoreError(status, code, message); }
function desktop(context) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('unit.connect')) fail(403, 'forbidden', 'Only the desktop may manage canvas connections.');
}
function fields(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) fail(422, 'invalid_canvas', 'The connection request is not valid.');
}
function absolute(context, relative) { return path.join(context.paths.mind, ...relative.split('/')); }
function entry(context, id, before, value) {
  const relative = `user/gui/canvas/connections/${id}.json`;
  return { resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(before), afterBytes: Buffer.from(`${canonicalJson(value)}\n`) };
}
async function save(context, changed) {
  await validateCanvasBundle(context, [{ target: { kind: 'mind', path: changed.resource }, bytes: changed.afterBytes }], context.paths.machine);
  const connection = projectCanvasRecord(changed.afterBytes, 'connections', path.basename(changed.resource, '.json'));
  await commitChange(context, { id: randomUUID(), entries: [changed],
    events: [{ name: 'view.changed', data: { revision: connection.revision, collections: ['canvas'] } }], response: { status: connection.deleted ? 200 : 201, body: connection } });
  return connection;
}

export async function derivedCanvasConnections(context, source, issues = []) {
  const clusters = source.clusters ?? (await rawClusters(context)).map(item => item.cluster);
  const agents = source.units.filter(unit => !unit.removed && unit.id !== 'root:master' && !['master', 'overseer'].includes(unit.role));
  const connections = [];
  const add = (kind, unit, ref, revision) => connections.push({ id: uuidV8(['canvas-derived', kind, `agent:${unit.id}`, ref]),
    kind, from: `agent:${unit.id}`, to: ref, derived: true, revision });
  for (const unit of agents) {
    if (agents.some(lead => lead.id === unit.leadId)) {
      const lead = agents.find(lead => lead.id === unit.leadId);
      add('lead', lead, `agent:${unit.id}`, unit.revision);
    }
    const choices = clusters.filter(cluster => !cluster.deleted && cluster.members.includes(unit.id));
    const assigned = choices.find(cluster => cluster.id === unit.clusterId) ?? (!unit.clusterId && choices.length === 1 ? choices[0] : null);
    const card = assigned?.link.kind === 'repository' && source.cards.find(card => card.kind === 'repository' && card.resourceId === assigned.link.projectId);
    if (card) add('works-in', unit, card.ref, unit.revision);
  }
  for (const card of source.cards.filter(card => card.kind === 'board')) {
    const relative = `user/relay/editors/${card.resourceId}.json`;
    try {
      await assertNoLinks(absolute(context, relative), { root: context.paths.mind });
      const raw = context.store ? await readBytes(context.store, absolute(context, relative))
        : await readDurableFile(absolute(context, relative));
      const binding = raw ? JSON.parse(raw) : null;
      if (binding && (binding.format !== 'hivem1nd-editor-binding-v1' || binding.resourceId !== card.resourceId || binding.kind !== undefined && binding.kind !== 'blueprint'
        || !Array.isArray(binding.attached) || binding.attached.length > 256)) fail(422, 'invalid_canvas', 'The board binding is not valid.');
      const attached = binding?.attached ?? source.catalog.find(resource => resource.id === card.resourceId)?.attached ?? [];
      for (const unit of agents.filter(unit => attached.includes(unit.id))) add('context', unit, card.ref, revisionOf(raw));
    } catch (error) { if (durableFileFailure(error)) throw error; issues.push({ path: relative, code: 'corrupt_resource', message: 'The board context connections could not be projected.' }); }
  }
  return connections;
}

export async function createCanvasConnection(context, input) {
  desktop(context);
  fields(input, ['from', 'to', 'kind', 'expectedRevision', 'expectedClusterRevision', 'confirmed']);
  const from = parseCanvasRef(input.from), to = parseCanvasRef(input.to);
  if (from.kind !== 'agent' || input.from === input.to || !(input.kind === 'handoff' && to.kind === 'agent'
    || input.kind === 'works-in' && to.kind === 'repository' || input.kind === 'context' && ['board', 'note'].includes(to.kind))) fail(422, 'invalid_canvas', 'The connection has incompatible endpoints.');
  const canvas = await readCanvas(context);
  const state = await readUnitState(context, parseUnitId(from.id));
  if (!state || stateHeader(state.bytes, 'removed') === 'true' || ['master', 'overseer'].includes(stateHeader(state.bytes, 'role'))) fail(422, 'invalid_canvas', 'The source agent is unavailable.');
  if (canvas.connections.some(connection => connection.kind === input.kind && connection.from === input.from && connection.to === input.to)) fail(409, 'connection_exists', 'The connection already exists.');
  const card = to.kind === 'agent' ? null : canvas.cards.find(card => card.ref === input.to);
  if (to.kind !== 'agent' && !card) fail(422, 'invalid_canvas', 'The target card is unavailable.');
  if (input.kind === 'works-in') return assignUnitRepository(context, from.id, card.resourceId, input, { status: 201 });
  return withLocalChanges(context.store, async () => {
    if (to.kind === 'board') {
      if (!(await readCanvas(context)).cards.some(current => current.ref === card.ref)) fail(409, 'revision_conflict', 'The target card changed.');
      const current = await readUnitState(context, parseUnitId(from.id));
      if (!current || stateHeader(current.bytes, 'removed') === 'true') fail(409, 'revision_conflict', 'The source agent changed.');
      const binding = await readAttachments(context, card.resourceId);
      return writeAttachments(context, card.resourceId, { attached: [...binding.attached.filter(id => id !== from.id), from.id], expectedRevision: input.expectedRevision }, { status: 201 });
    }
    const id = randomUUID(), at = new Date(context.now()).toISOString();
    return save(context, entry(context, id, null, { format: 'onem1nd-canvas-connection-v1', id, from: input.from, to: input.to, kind: input.kind,
      createdAt: at, updatedAt: at, deleted: false, machine: context.paths.machine }));
  });
}

export async function removeCanvasConnection(context, id, input) {
  desktop(context); fields(input, ['expectedRevision', 'expectedClusterRevision', 'confirmed']);
  const connection = (await readCanvas(context)).connections.find(connection => connection.id === id);
  if (!connection) fail(404, 'canvas_not_found', 'The connection does not exist.');
  const from = parseCanvasRef(connection.from), to = parseCanvasRef(connection.to);
  if (connection.kind === 'works-in') return assignUnitRepository(context, from.id, null, input);
  if (connection.kind === 'lead') return connectLead(context, to.id, { leadId: null, expectedRevision: input.expectedRevision, confirmed: input.confirmed }, { canvas: true });
  return withLocalChanges(context.store, async () => {
    if (to.kind === 'board') {
      const card = (await readCanvas(context)).cards.find(card => card.ref === connection.to);
      if (!card) fail(409, 'revision_conflict', 'The target card changed.');
      const binding = await readAttachments(context, card.resourceId);
      return writeAttachments(context, card.resourceId, { attached: binding.attached.filter(id => id !== from.id), expectedRevision: input.expectedRevision });
    }
    const relative = `user/gui/canvas/connections/${id}.json`, raw = await readBytes(context.store, absolute(context, relative));
    checkRevision(raw, input.expectedRevision);
    const { revision, ...record } = projectCanvasRecord(raw, 'connections', id);
    return save(context, entry(context, id, raw, { ...record, deleted: true, updatedAt: new Date(context.now()).toISOString(), machine: context.paths.machine }));
  });
}

export async function canvasContext(context, unitId) {
  const state = await readUnitState(context, parseUnitId(unitId));
  if (!state || stateHeader(state.bytes, 'removed') === 'true') fail(404, 'unit_not_found', 'The unit does not exist.');
  const connections = (await readCanvasRecords(context, 'connections')).filter(connection => !connection.deleted && connection.from === `agent:${unitId}`);
  const cards = await readCanvasRecords(context, 'cards');
  const notes = connections.filter(connection => connection.kind === 'context').map(connection => cards.find(card => !card.deleted && card.kind === 'note' && card.ref === connection.to)).filter(Boolean)
    .map(card => ({ id: card.id, title: card.title, revision: card.revision, resourceId: `note:${card.id}` }));
  const handoffs = [];
  for (const connection of connections.filter(connection => connection.kind === 'handoff')) {
    const toId = parseCanvasRef(connection.to).id, recipient = await readUnitState(context, parseUnitId(toId));
    if (recipient && stateHeader(recipient.bytes, 'removed') !== 'true' && !['master', 'overseer'].includes(stateHeader(recipient.bytes, 'role'))) handoffs.push({ id: connection.id, toId, revision: connection.revision });
  }
  return { handoffs, notes };
}

export async function readCanvasContext(context) {
  return withLocalChanges(context.store, async () => {
    const scope = await verifiedSessionScope(context);
    return canvasContext(context, scope.unitId);
  });
}

export async function readCanvasNote(context, id) {
  return withLocalChanges(context.store, async () => {
    const scope = await verifiedSessionScope(context);
    if (!(await canvasContext(context, scope.unitId)).notes.some(note => note.id === id)) fail(403, 'forbidden', 'The note is outside this agent context.');
    const card = (await readCanvasRecords(context, 'cards')).find(card => card.id === id && card.kind === 'note' && !card.deleted);
    if (!card) fail(404, 'canvas_not_found', 'The note does not exist.');
    await verifiedSessionScope(context);
    return { id: card.id, title: card.title, text: card.text, revision: card.revision };
  });
}

export async function workContext(context, unitId) {
  const choice = await clusterChoices(context, unitId);
  if (choice.ambiguous) fail(409, 'scope_unresolved', 'The assigned workspace is unresolved.');
  const cluster = (await rawClusters(context)).find(item => !item.cluster.deleted && item.cluster.id === choice.clusterId)?.cluster;
  return { clusterId: cluster?.id ?? null, repositoryId: cluster?.link.kind === 'repository' ? cluster.link.projectId : null,
    instruction: 'The assigned workspace determines the launch directory and file scope. The unit identity and record scope remain unchanged. Context and handoff links grant no execution or file authority.' };
}
