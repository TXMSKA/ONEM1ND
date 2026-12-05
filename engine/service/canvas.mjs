import { listDurableDirectory, readDurableFile } from '../relan/durable-files.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CoreError, canonicalJson, isUuid, parseUnitId, validateName } from './identity.mjs';
import { readUnitStates, stateHeader, stateUnitId } from './state.mjs';
import { checkRevision, commitChange, readBytes, revisionOf, withLocalChanges } from './store.mjs';
import { assertNoLinks } from './paths.mjs';

const ROOT = 'user/gui/canvas';
const LAYOUT = 'user/gui/layout.json';
const MAX_MEMBERS = 255;
const LIMITS = { noteCharacters: 8000, cards: 2000, notes: 2000, storedBytes: 8 * 1000 * 1000 };

function invalid(message = 'The canvas record is not valid.') { throw new CoreError(422, 'invalid_canvas', message); }
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function fields(value, keys) { if (!object(value) || Object.keys(value).some(key => !keys.includes(key))) invalid(); }
function bytes(value) { return Buffer.from(`${canonicalJson(value)}\n`); }
function absolute(context, relative) { return path.join(context.paths.mind, ...relative.split('/')); }
async function readCanvasBytes(context, relative) {
  const file = absolute(context, relative);
  await assertNoLinks(file, { root: context.paths.mind });
  if (context.store) return readBytes(context.store, file);
  return readDurableFile(file);
}
function limitReached(message) { return new CoreError(413, 'canvas_limit', message); }
function title(value) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 240 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) invalid('A title must be one nonblank line of at most 240 characters.');
  return value;
}
function noteText(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 64000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value) || /<\/?[A-Za-z][^>]*>/u.test(value)) invalid('A note must contain at most 64000 bytes of plain text.');
  return value;
}
export function canvasCoordinate(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 100000) invalid('A coordinate must be finite and between -100000 and 100000.');
  return value;
}
function position(value) {
  fields(value, ['x', 'y']);
  return { x: canvasCoordinate(value.x), y: canvasCoordinate(value.y) };
}
export function parseCanvasRef(value) {
  if (typeof value !== 'string') invalid('A canvas reference must be canonical.');
  const colon = value.indexOf(':'), kind = value.slice(0, colon), id = value.slice(colon + 1);
  if (kind === 'agent') {
    try { if (parseUnitId(id).id !== id || id === 'root:master') invalid(); } catch { invalid('A canvas agent reference must be canonical.'); }
  } else if (!['repository', 'board', 'note'].includes(kind) || !isUuid(id)) invalid('A canvas reference must be typed and canonical.');
  return { kind, id };
}

export function projectCanvasRecord(raw, collection, id) {
  let record;
  try { record = JSON.parse(raw); } catch { invalid(); }
  if (!['cards', 'groups', 'connections'].includes(collection)) invalid();
  const group = collection === 'groups';
  const connection = collection === 'connections';
  fields(record, connection ? ['format', 'id', 'from', 'to', 'kind', 'createdAt', 'updatedAt', 'deleted', 'machine']
    : group ? ['format', 'id', 'title', 'members', 'createdAt', 'updatedAt', 'deleted', 'machine']
    : ['format', 'id', 'kind', 'resourceId', 'title', 'text', 'createdAt', 'updatedAt', 'deleted', 'machine']);
  if (!isUuid(id) || record.id !== id || record.format !== `onem1nd-canvas-${connection ? 'connection' : group ? 'group' : 'card'}-v1`
    || typeof record.deleted !== 'boolean') invalid();
  validateName(record.machine, { label: 'machine', max: 48 });
  for (const at of [record.createdAt, record.updatedAt]) {
    if (typeof at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(at) || !Number.isFinite(Date.parse(at))) invalid();
  }
  if (record.updatedAt < record.createdAt) invalid();
  if (connection) {
    const from = parseCanvasRef(record.from), to = parseCanvasRef(record.to);
    if (from.kind !== 'agent' || record.from === record.to
      || !(record.kind === 'handoff' && to.kind === 'agent' || record.kind === 'context' && to.kind === 'note')) invalid('The connection has incompatible endpoints.');
  } else if (group) {
    title(record.title);
    if (!Array.isArray(record.members) || record.members.length > MAX_MEMBERS || new Set(record.members).size !== record.members.length) invalid();
    record.members.forEach(parseCanvasRef);
  } else if (record.kind === 'note') {
    title(record.title); noteText(record.text);
    if (Object.hasOwn(record, 'resourceId')) invalid();
  } else {
    if (!['repository', 'board'].includes(record.kind) || Object.hasOwn(record, 'text') || Object.hasOwn(record, 'title')) invalid();
    if (record.kind === 'board' ? !isUuid(record.resourceId) : validateName(record.resourceId, { label: 'repository', max: 80 }) !== record.resourceId) invalid();
  }
  return { ...record, revision: revisionOf(raw), ...(group || connection ? {} : { ref: `${record.kind}:${record.id}` }) };
}

export function adaptCanvasLayout(value = null) {
  return { ...(value ?? {}), format: 'hivem1nd-layout-v1', nodes: { ...(value?.nodes ?? {}) }, groups: { ...(value?.groups ?? {}) },
    cards: { ...(value?.cards ?? {}) }, frames: { ...(value?.frames ?? {}) } };
}

async function inventory(context, entries = []) {
  const overrides = new Map(entries.filter(entry => entry.target?.kind === 'mind').map(entry => [entry.target.path, entry.bytes]));
  const states = new Map((await readUnitStates(context)).map(state => [state.relative, state]));
  for (const entry of entries.filter(entry => entry.target?.kind === 'mind' && /^user\/(?:state|(?:projects|envs)\/[^/]+\/state)\/[^/]+\.md$/.test(entry.target.path))) {
    if (entry.deleted) states.delete(entry.target.path);
    else states.set(entry.target.path, { id: stateUnitId(entry.bytes, entry.target.path), bytes: entry.bytes });
  }
  const units = [...states.values()].map(state => ({ id: state.id, role: stateHeader(state.bytes, 'role'), removed: stateHeader(state.bytes, 'removed') === 'true',
    leadId: stateHeader(state.bytes, 'lead-id'), clusterId: stateHeader(state.bytes, 'cluster-id'), revision: revisionOf(state.bytes) }));
  const names = await listDurableDirectory(absolute(context, 'user/projects'), { withFileTypes: true });
  const projects = new Set((context.projects ?? []).map(project => project.name));
  for (const unit of units) if (unit.id.startsWith('project:')) projects.add(unit.id.split(':')[1]);
  for (const name of names.filter(name => name.isDirectory())) {
    const relative = `user/projects/${name.name}/product.json`;
    const raw = overrides.has(relative) ? overrides.get(relative) : await readBytes(context.store, absolute(context, relative));
    if (raw) { const record = JSON.parse(raw); if (record.format === 'hivem1nd-product-v1' && !record.removed) projects.add(name.name); }
  }
  const catalogPath = 'user/gui/resources.json';
  const raw = overrides.has(catalogPath) ? overrides.get(catalogPath) : await readBytes(context.store, absolute(context, catalogPath));
  const catalog = raw ? JSON.parse(raw).resources ?? [] : [];
  const { rawClusters } = await import('./clusters.mjs');
  const { projectGroup } = await import('./groups.mjs');
  const clusters = new Map((await rawClusters(context)).map(item => [item.cluster.id, item.cluster]));
  for (const entry of entries.filter(entry => entry.target?.kind === 'mind' && /^user\/gui\/groups\/[a-f0-9-]{36}\.json$/.test(entry.target.path))) {
    const id = path.posix.basename(entry.target.path, '.json');
    if (entry.deleted) clusters.delete(id);
    else clusters.set(id, projectGroup(entry.bytes, id));
  }
  return { units, projects: [...projects].map(id => ({ id })), catalog, clusters: [...clusters.values()] };
}

export async function readCanvasRecords(context, collection, entries = [], issues = null) {
  if (!['cards', 'groups', 'connections'].includes(collection)) invalid();
  const directory = `${ROOT}/${collection}`;
  await assertNoLinks(absolute(context, directory), { root: context.paths.mind });
  const names = await listDurableDirectory(absolute(context, directory));
  const paths = new Set(names.filter(name => /^[a-f0-9-]{36}\.json$/.test(name)).map(name => `${directory}/${name}`));
  const overrides = new Map(entries.filter(entry => entry.target?.kind === 'mind' && entry.target.path.startsWith(`${directory}/`)).map(entry => [entry.target.path, entry]));
  for (const relative of overrides.keys()) paths.add(relative);
  const out = [];
  for (const relative of [...paths].sort()) {
    try {
      const changed = overrides.get(relative);
      if (changed?.deleted) invalid('Canvas resources require a tombstone.');
      const raw = changed ? changed.bytes : await readCanvasBytes(context, relative);
      if (raw) out.push(projectCanvasRecord(raw, collection, path.posix.basename(relative, '.json')));
    } catch (error) {
      if (!issues) throw error;
      issues.push({ path: relative, code: 'corrupt_resource', message: 'The canvas record could not be projected.' });
    }
  }
  return out;
}

function resolveRef(ref, cards, source) {
  const { kind, id } = parseCanvasRef(ref);
  if (kind === 'agent') {
    const unit = source.units.find(unit => unit.id === id && !unit.removed);
    if (!unit || ['master', 'overseer'].includes(unit.role)) invalid('The canvas reference names an unavailable agent.');
    return unit;
  }
  const card = cards.find(card => card.id === id && card.kind === kind && !card.deleted);
  if (!card) invalid('The canvas reference names an unavailable card.');
  return card;
}
function resolveCard(card, source) {
  if (card.deleted || card.kind === 'note') return;
  const matches = card.kind === 'repository' ? [...new Set([...source.projects.map(project => project.id), ...(source.clusters ?? []).filter(cluster => !cluster.deleted && cluster.link.kind === 'repository').map(cluster => cluster.link.projectId)])].filter(id => id === card.resourceId)
    : source.catalog.filter(resource => resource.id === card.resourceId && resource.kind === 'blueprint' && !resource.deleted && !resource.removed);
  if (matches.length !== 1) invalid('The card resource does not exist or has the wrong kind.');
}

export async function readCanvas(context, source = null, issues = []) {
  if (context.principal?.audience && context.principal.audience !== 'desktop') return { cards: [], groups: [] };
  return context.store ? withLocalChanges(context.store, () => readCanvasLocked(context, source, issues)) : readCanvasLocked(context, source, issues);
}

async function readCanvasLocked(context, source, issues) {
  source ??= await inventory(context);
  const cards = [], dropped = new Set();
  for (const card of await readCanvasRecords(context, 'cards', [], issues)) {
    if (card.deleted) continue;
    try {
      resolveCard(card, source);
      if (card.kind !== 'note' && cards.some(other => other.kind === card.kind && other.resourceId === card.resourceId)) invalid();
      cards.push(card);
    } catch { dropped.add(card.ref); issues.push({ path: `${ROOT}/cards/${card.id}.json`, code: 'corrupt_resource', message: 'The canvas card resource is unavailable.' }); }
  }
  const layoutBytes = Object.hasOwn(source, 'layout') ? null : await readCanvasBytes(context, LAYOUT);
  const layout = adaptCanvasLayout(Object.hasOwn(source, 'layout') ? source.layout : layoutBytes ? JSON.parse(layoutBytes) : null);
  const groups = [];
  for (const group of await readCanvasRecords(context, 'groups', [], issues)) {
    if (group.deleted) continue;
    try {
      // A card that is unavailable here leaves the frame; the frame and its other members stay.
      const members = group.members.filter(ref => !dropped.has(ref));
      members.forEach(ref => resolveRef(ref, cards, source));
      groups.push({ ...group, members, frame: canvasFrame({ ...group, members }, layout) });
    } catch { issues.push({ path: `${ROOT}/groups/${group.id}.json`, code: 'corrupt_resource', message: 'The canvas group has an unavailable member.' }); }
  }
  const connections = [];
  for (const connection of await readCanvasRecords(context, 'connections', [], issues)) {
    if (connection.deleted) continue;
    try {
      resolveRef(connection.from, cards, source); resolveRef(connection.to, cards, source);
      if (connections.some(other => other.kind === connection.kind && other.from === connection.from && other.to === connection.to)) invalid();
      connections.push({ ...connection, derived: false });
    } catch { issues.push({ path: `${ROOT}/connections/${connection.id}.json`, code: 'corrupt_resource', message: 'The canvas connection has unavailable endpoints.' }); }
  }
  const { derivedCanvasConnections } = await import('./canvas-connections.mjs');
  connections.push(...await derivedCanvasConnections(context, { ...source, cards }, issues));
  const canvas = { cards, groups, connections };
  if (Buffer.byteLength(JSON.stringify(canvas)) > 16000000) throw new CoreError(413, 'canvas_too_large', 'The canvas exceeds 16 MB.');
  return canvas;
}

export function canvasFrame(group, layout) {
  const boxes = group.members.map(ref => {
    const { kind, id } = parseCanvasRef(ref), at = (kind === 'agent' ? layout.nodes[id] : layout.cards[ref]) ?? { x: 0, y: 0 };
    return { ...at, width: kind === 'note' ? 176 : 196, height: kind === 'agent' ? 88 : kind === 'note' ? 56 : 36 };
  });
  if (!boxes.length) return { ...(layout.frames[group.id] ?? { x: 0, y: 0 }), width: 244, height: 160 };
  const x = Math.min(...boxes.map(box => box.x)) - 24, y = Math.min(...boxes.map(box => box.y)) - 48;
  return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) + 24 - x, height: Math.max(...boxes.map(box => box.y + box.height)) + 24 - y };
}

export async function validateCanvasBundle(context, entries, machine = null) {
  const changed = entries.filter(entry => entry.target?.kind === 'mind' && (entry.target.path.startsWith(`${ROOT}/`) || entry.target.path === LAYOUT));
  if (!changed.length) return;
  for (const entry of changed.filter(entry => entry.target.path.startsWith(`${ROOT}/`))) {
    const match = /^user\/gui\/canvas\/(cards|groups|connections)\/([a-f0-9-]{36})\.json$/.exec(entry.target.path);
    if (!match || entry.deleted || !entry.bytes) invalid();
    const record = projectCanvasRecord(entry.bytes, match[1], match[2]);
    if (machine !== null && record.machine !== machine) throw new CoreError(422, 'invalid_record_owner', 'The canvas writer does not match the packet owner.');
    const current = await readBytes(context.store, absolute(context, entry.target.path));
    if (current) {
      const before = projectCanvasRecord(current, match[1], match[2]);
      if (before.createdAt !== record.createdAt || match[1] !== 'groups' && (before.kind !== record.kind || before.resourceId !== record.resourceId)
        || match[1] === 'connections' && (before.from !== record.from || before.to !== record.to)) invalid('A canvas identity cannot change.');
    }
  }
  const source = await inventory(context, entries), cards = await readCanvasRecords(context, 'cards', entries), groups = await readCanvasRecords(context, 'groups', entries);
  const resources = new Set(), stale = new Set(), written = new Set(changed.map(entry => entry.target.path));
  for (const card of cards.filter(card => !card.deleted)) {
    // A card this write does not carry, whose board or project is gone, is ignored rather than blocking every write.
    try { resolveCard(card, source); } catch (error) {
      if (written.has(`${ROOT}/cards/${card.id}.json`)) throw error;
      stale.add(card.ref); continue;
    }
    if (card.kind !== 'note') {
      const key = `${card.kind}:${card.resourceId}`;
      if (resources.has(key)) invalid('A resource can appear only once on the canvas.');
      resources.add(key);
    }
  }
  // The limits hold for every write that reaches the canvas, a peer's packet and a new connection included, so no
  // writer can take the stored canvas past what the view reads (projection.mjs, 16 MB). A canvas already past a limit
  // still accepts writes that do not grow it.
  await assertBundleRoom(context, changed, cards);
  const live = cards.filter(card => !stale.has(card.ref));
  for (const group of groups.filter(group => !group.deleted)) (written.has(`${ROOT}/groups/${group.id}.json`) ? group.members : group.members.filter(ref => !stale.has(ref))).forEach(ref => resolveRef(ref, live, source));
  const connections = new Set();
  for (const connection of (await readCanvasRecords(context, 'connections', entries)).filter(record => !record.deleted)) {
    if (!written.has(`${ROOT}/connections/${connection.id}.json`) && (stale.has(connection.from) || stale.has(connection.to))) continue;
    resolveRef(connection.from, live, source); resolveRef(connection.to, live, source);
    const key = `${connection.kind}:${connection.from}:${connection.to}`;
    if (connections.has(key)) invalid('A connection can appear only once on the canvas.');
    connections.add(key);
  }
  const layoutEntry = changed.findLast(entry => entry.target.path === LAYOUT);
  if (layoutEntry) {
    if (layoutEntry.deleted || !layoutEntry.bytes) invalid();
    const layout = JSON.parse(layoutEntry.bytes);
    if (layout.format !== 'hivem1nd-layout-v1') invalid();
    for (const key of ['nodes', 'groups', 'cards', 'frames']) if (layout[key] !== undefined && !object(layout[key])) invalid();
    for (const [ref, at] of Object.entries(layout.cards ?? {})) {
      if (parseCanvasRef(ref).kind === 'agent') invalid();
      if (stale.has(ref)) continue;
      resolveRef(ref, live, source); position(at);
    }
    for (const [id, at] of Object.entries(layout.frames ?? {})) {
      if (!isUuid(id) || !groups.some(group => group.id === id && !group.deleted)) invalid();
      position(at);
    }
    for (const at of Object.values(layout.nodes ?? {})) position(at);
  }
}

async function canvasUsage(context) {
  const usage = { cards: 0, notes: 0, bytes: 0, sizes: new Map() };
  for (const collection of ['cards', 'groups', 'connections']) {
    const directory = `${ROOT}/${collection}`;
    await assertNoLinks(absolute(context, directory), { root: context.paths.mind });
    const names = await listDurableDirectory(absolute(context, directory));
    for (const name of names.filter(name => /^[a-f0-9-]{36}\.json$/.test(name))) {
      const raw = await readCanvasBytes(context, `${directory}/${name}`);
      if (!raw) continue;
      usage.bytes += raw.length; usage.sizes.set(name.slice(0, -5), raw.length);
      if (collection !== 'cards') continue;
      try { const record = JSON.parse(raw); if (!record.deleted) usage[record.kind === 'note' ? 'notes' : 'cards']++; } catch { /* a corrupt record still takes its bytes */ }
    }
  }
  return usage;
}
async function assertCanvasRoom(context, entry, { id, kind = null } = {}) {
  const usage = await canvasUsage(context), added = Buffer.byteLength(entry.afterBytes), counted = kind === 'note' ? 'notes' : 'cards';
  if (kind !== null && usage[counted] >= LIMITS[counted]) {
    throw limitReached(kind === 'note' ? `A canvas holds at most ${LIMITS.notes} notes.` : `A canvas holds at most ${LIMITS.cards} repository and board cards.`);
  }
  if (usage.bytes - (usage.sizes.get(id) ?? 0) + added > LIMITS.storedBytes) throw limitReached('The stored canvas cannot grow past 8 MB.');
}
async function assertBundleRoom(context, changed, cards) {
  const records = changed.filter(entry => entry.target.path.startsWith(`${ROOT}/`));
  if (!records.length) return;
  const usage = await canvasUsage(context);
  let bytes = usage.bytes;
  for (const entry of records) {
    const id = path.posix.basename(entry.target.path, '.json');
    bytes += Buffer.byteLength(entry.bytes) - (usage.sizes.get(id) ?? 0);
    usage.sizes.set(id, Buffer.byteLength(entry.bytes));
  }
  for (const entry of records.filter(entry => entry.target.path.startsWith(`${ROOT}/cards/`))) {
    const card = cards.find(record => record.id === path.posix.basename(entry.target.path, '.json'));
    if (card?.kind === 'note' && !card.deleted) noteLength(card.text);
  }
  const live = cards.filter(card => !card.deleted), notes = live.filter(card => card.kind === 'note').length;
  if (notes > LIMITS.notes && notes > usage.notes) throw limitReached(`A canvas holds at most ${LIMITS.notes} notes.`);
  if (live.length - notes > LIMITS.cards && live.length - notes > usage.cards) throw limitReached(`A canvas holds at most ${LIMITS.cards} repository and board cards.`);
  if (bytes > LIMITS.storedBytes && bytes > usage.bytes) throw limitReached('The stored canvas cannot grow past 8 MB.');
}
function noteLength(value) {
  if (typeof value === 'string' && [...value].length > LIMITS.noteCharacters) throw limitReached(`A note holds at most ${LIMITS.noteCharacters} characters.`);
}

function desktop(context) {
  if (context.principal?.audience !== 'desktop' || context.principal.capabilities && !context.principal.capabilities.includes('layout.write')) throw new CoreError(403, 'forbidden', 'Only the desktop can manage the canvas.');
}
function recordEntry(context, relative, before, value) {
  return { resource: relative, recordPath: absolute(context, relative), beforeRevision: revisionOf(before), beforeBytes: before, afterBytes: bytes(value) };
}

export async function prepareUnitCanvasRemoval(context, unitId) {
  const ref = `agent:${unitId}`, entries = [], at = new Date(context.now()).toISOString();
  for (const collection of ['groups', 'connections']) for (const record of await readCanvasRecords(context, collection)) {
    if (record.deleted || (collection === 'groups' ? !record.members.includes(ref) : record.from !== ref && record.to !== ref)) continue;
    const current = await load(context, collection, record.id);
    const value = { ...current.value, ...(collection === 'groups' ? { members: record.members.filter(member => member !== ref) } : { deleted: true }), updatedAt: at, machine: context.paths.machine };
    entries.push({ ...recordEntry(context, current.relative, current.raw, value), beforeBytes: bytes({ ...current.value, updatedAt: at, machine: context.paths.machine }) });
  }
  return entries;
}
// Deleting a board also deletes its card, every connection and frame membership that names it, and its place on the canvas.
export async function prepareBoardCanvasRemoval(context, resourceIds) {
  const ids = new Set(resourceIds), at = new Date(context.now()).toISOString(), entries = [], issues = [];
  const cards = (await readCanvasRecords(context, 'cards', [], issues)).filter(card => !card.deleted && card.kind === 'board' && ids.has(card.resourceId));
  if (!cards.length) return entries;
  const refs = new Set(cards.map(card => card.ref));
  const tombstone = async (collection, id, change) => {
    const loaded = await load(context, collection, id);
    entries.push(recordEntry(context, loaded.relative, loaded.raw, { ...loaded.value, ...change, updatedAt: at, machine: context.paths.machine }));
  };
  for (const card of cards) await tombstone('cards', card.id, { deleted: true });
  for (const group of await readCanvasRecords(context, 'groups', [], issues)) {
    if (!group.deleted && group.members.some(member => refs.has(member))) await tombstone('groups', group.id, { members: group.members.filter(member => !refs.has(member)) });
  }
  for (const connection of await readCanvasRecords(context, 'connections', [], issues)) {
    if (!connection.deleted && (refs.has(connection.from) || refs.has(connection.to))) await tombstone('connections', connection.id, { deleted: true });
  }
  const raw = await readBytes(context.store, absolute(context, LAYOUT));
  if (raw) {
    const layout = adaptCanvasLayout(JSON.parse(raw));
    if ([...refs].some(ref => Object.hasOwn(layout.cards, ref))) {
      for (const ref of refs) delete layout.cards[ref];
      entries.push(recordEntry(context, LAYOUT, raw, layout));
    }
  }
  return entries;
}
async function save(context, entries, result, status = 200) {
  await validateCanvasBundle(context, entries.map(entry => ({ target: { kind: 'mind', path: entry.resource }, bytes: entry.afterBytes })), context.paths.machine);
  const layout = entries.find(entry => entry.resource === LAYOUT);
  const events = [{ name: 'view.changed', data: { revision: revisionOf(entries[0].afterBytes), collections: ['canvas'] } }];
  if (layout) events.unshift({ name: 'layout.changed', data: { layout: JSON.parse(layout.afterBytes), revision: revisionOf(layout.afterBytes) } });
  await commitChange(context, { id: randomUUID(), entries, events, response: { status, body: result } });
  return result;
}
async function load(context, collection, id) {
  if (!isUuid(id)) throw new CoreError(404, 'canvas_not_found', 'The canvas record does not exist.');
  const relative = `${ROOT}/${collection}/${id}.json`, raw = await readBytes(context.store, absolute(context, relative));
  const record = raw ? projectCanvasRecord(raw, collection, id) : null;
  if (!record || record.deleted) throw new CoreError(404, 'canvas_not_found', 'The canvas record does not exist.');
  const { revision, ref, ...value } = record;
  return { relative, raw, value };
}
async function layoutChange(context, input, change) {
  const raw = await readBytes(context.store, absolute(context, LAYOUT));
  checkRevision(raw, input.expectedLayoutRevision);
  const layout = adaptCanvasLayout(raw ? JSON.parse(raw) : null);
  await change(layout);
  return recordEntry(context, LAYOUT, raw, layout);
}

export async function createCanvasCard(context, input) {
  desktop(context);
  fields(input, ['kind', 'resourceId', 'title', 'text', 'position', 'expectedLayoutRevision']);
  if (input.kind === 'note') noteLength(input.text);
  if (input.kind === 'repository' && !(context.projects ?? []).some(project => project?.name === input.resourceId && project.localPath)) {
    throw new CoreError(422, 'project_not_local', 'The project has no local path on this device.');
  }
  return withLocalChanges(context.store, async () => {
    const id = randomUUID(), at = new Date(context.now()).toISOString();
    const value = { format: 'onem1nd-canvas-card-v1', id, kind: input.kind, createdAt: at, updatedAt: at, deleted: false, machine: context.paths.machine,
      ...(input.kind === 'note' ? { title: input.title, text: input.text } : { resourceId: input.resourceId }) };
    if (input.kind === 'note' ? Object.hasOwn(input, 'resourceId') : Object.hasOwn(input, 'title') || Object.hasOwn(input, 'text')) invalid();
    const entry = recordEntry(context, `${ROOT}/cards/${id}.json`, null, value), entries = [entry];
    if (['note', 'repository', 'board'].includes(input.kind)) await assertCanvasRoom(context, entry, { id, kind: input.kind });
    if (input.position) entries.push(await layoutChange(context, input, layout => { layout.cards[`${input.kind}:${id}`] = position(input.position); }));
    return save(context, entries, projectCanvasRecord(entry.afterBytes, 'cards', id), 201);
  });
}

export async function patchCanvasCard(context, id, input) {
  desktop(context); fields(input, ['title', 'text', 'expectedRevision']);
  noteLength(input.text);
  return withLocalChanges(context.store, async () => {
    const current = await load(context, 'cards', id); checkRevision(current.raw, input.expectedRevision);
    if (current.value.kind !== 'note' || !Object.hasOwn(input, 'title') && !Object.hasOwn(input, 'text')) invalid('Only note content can be edited.');
    const value = { ...current.value, ...(Object.hasOwn(input, 'title') ? { title: input.title } : {}), ...(Object.hasOwn(input, 'text') ? { text: input.text } : {}), updatedAt: new Date(context.now()).toISOString(), machine: context.paths.machine };
    const entry = recordEntry(context, current.relative, current.raw, value);
    await assertCanvasRoom(context, entry, { id });
    return save(context, [entry], projectCanvasRecord(entry.afterBytes, 'cards', id));
  });
}

export async function createCanvasGroup(context, input) {
  desktop(context); fields(input, ['title', 'members', 'position', 'expectedLayoutRevision']);
  return withLocalChanges(context.store, async () => {
    const id = randomUUID(), at = new Date(context.now()).toISOString();
    const entry = recordEntry(context, `${ROOT}/groups/${id}.json`, null, { format: 'onem1nd-canvas-group-v1', id, title: input.title, members: input.members,
      createdAt: at, updatedAt: at, deleted: false, machine: context.paths.machine });
    const entries = [entry];
    await assertCanvasRoom(context, entry, { id });
    if (input.position) entries.push(await layoutChange(context, input, layout => { layout.frames[id] = position(input.position); }));
    return save(context, entries, projectCanvasRecord(entry.afterBytes, 'groups', id), 201);
  });
}

export async function patchCanvasGroup(context, id, input) {
  desktop(context); fields(input, ['title', 'members', 'move', 'expectedRevision', 'expectedLayoutRevision']);
  return withLocalChanges(context.store, async () => {
    const current = await load(context, 'groups', id); checkRevision(current.raw, input.expectedRevision);
    if (!['title', 'members', 'move'].some(key => Object.hasOwn(input, key))) invalid();
    const value = { ...current.value, ...(Object.hasOwn(input, 'title') ? { title: input.title } : {}), ...(Object.hasOwn(input, 'members') ? { members: input.members } : {}),
      updatedAt: new Date(context.now()).toISOString(), machine: context.paths.machine };
    const entry = recordEntry(context, current.relative, current.raw, value), entries = [entry];
    projectCanvasRecord(entry.afterBytes, 'groups', id);
    await assertCanvasRoom(context, entry, { id });
    if (input.move) entries.push(await layoutChange(context, input, layout => {
      const delta = position(input.move);
      for (const ref of value.members) {
        const parsed = parseCanvasRef(ref), collection = parsed.kind === 'agent' ? layout.nodes : layout.cards, key = parsed.kind === 'agent' ? parsed.id : ref;
        const before = collection[key] ?? { x: 0, y: 0 };
        collection[key] = position({ x: before.x + delta.x, y: before.y + delta.y });
      }
      const anchor = layout.frames[id] ?? { x: 0, y: 0 };
      layout.frames[id] = position({ x: anchor.x + delta.x, y: anchor.y + delta.y });
    }));
    return save(context, entries, projectCanvasRecord(entry.afterBytes, 'groups', id));
  });
}

export async function removeCanvasRecord(context, collection, id, input) {
  if (!['cards', 'groups'].includes(collection)) invalid();
  desktop(context); fields(input, ['expectedRevision', 'expectedLayoutRevision']);
  return withLocalChanges(context.store, async () => {
    const current = await load(context, collection, id); checkRevision(current.raw, input.expectedRevision);
    const at = new Date(context.now()).toISOString();
    const tombstone = recordEntry(context, current.relative, current.raw, { ...current.value, deleted: true, updatedAt: at, machine: context.paths.machine });
    const entries = [tombstone];
    if (collection === 'cards') {
      const ref = `${current.value.kind}:${id}`;
      for (const group of await readCanvasRecords(context, 'groups')) {
        if (group.deleted || !group.members.includes(ref)) continue;
        const loaded = await load(context, 'groups', group.id);
        entries.push(recordEntry(context, loaded.relative, loaded.raw, { ...loaded.value, members: group.members.filter(member => member !== ref), updatedAt: at, machine: context.paths.machine }));
      }
      for (const connection of await readCanvasRecords(context, 'connections')) {
        if (connection.deleted || connection.from !== ref && connection.to !== ref) continue;
        const loaded = await load(context, 'connections', connection.id);
        entries.push(recordEntry(context, loaded.relative, loaded.raw, { ...loaded.value, deleted: true, updatedAt: at, machine: context.paths.machine }));
      }
    }
    entries.push(await layoutChange(context, input, layout => {
      if (collection === 'cards') delete layout.cards[`${current.value.kind}:${id}`];
      else delete layout.frames[id];
    }));
    return save(context, entries, projectCanvasRecord(tombstone.afterBytes, collection, id));
  });
}
