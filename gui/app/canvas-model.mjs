import { unitDisplayName } from './hierarchy.mjs';
import { canvasCardBox, straightCanvasRoute } from './map-geometry.mjs';
import { routeAll } from './router.mjs';

const active = item => !item.deleted && !item.removed;
const agentRef = id => id?.startsWith('agent:') ? id : `agent:${id}`;

export function canvasSnapshot(store) {
  const view = store.view ?? {};
  return { ...view, units: [...store.indexes.units.values()],
    waiting: view.waiting ?? store.pages.get('waiting')?.items ?? [],
    sessions: view.sessions ?? store.pages.get('sessions')?.items ?? [],
    editors: view.editors ?? [...store.indexes.editors.values()],
    groups: [...(store.indexes.groups?.values?.() ?? [])],
    canvas: { cards: [...store.indexes.canvasCards.values()], groups: [...store.indexes.canvasGroups.values()],
      connections: [...store.indexes.canvasConnections.values()] },
    layout: store.layout?.layout ?? view.layout ?? {}, layoutRevision: store.layout?.revision ?? view.layoutRevision ?? null };
}

// The mark of a card follows the state its conversation shows (B21b); a unit with no live state keeps its status.
const LIVE_STATUS = Object.freeze({ working: 'working', waiting: 'waiting', stopped: 'stopped', failed: 'failed', signedout: 'signedout', limit: 'limit', ready: 'idle', new: 'idle', 'waiting-on': 'idle' });

// The Map shows projects and notes (board 6-01, 6-10, M8.8): each project is a frame with its folder and the agents that belong to it; a note stands
// beside them. An agent in no project, a repository, a board and a canvas group are not drawn; they stay in the chat list and in the project's Resources.
// Near geometry of a project (the board's numbers): cards 196 x 88, two to a row, the head above them.
// An environment (board 3-2f): a folder that holds repositories. Its frame is 690 wide, its tiles 152 x 56, four to a row; a folded one and a lone repository are chips 360 x 44.
export const ENVIRONMENT_BOX = Object.freeze({ width: 690, head: 48, side: 16, tile: { w: 152, h: 56 }, gap: 12, columns: 4, bottom: 4, chip: { w: 360, h: 44 }, openFrom: 10 });
export const PROJECT_BOX = Object.freeze({ width: 540, head: 52, side: 20, bottom: 16, bottomRows: 26, columnPitch: 304, widePitch: 244, rowPitch: 150, empty: 156, chip: { w: 300, h: 44 }, gap: 20, noteGap: 40 });

// Where the i-th of n agents of a project stands, from the project's top left corner.
export function projectSlot(index, count) {
  const wide = count > 3, columns = wide ? Math.min(4, Math.ceil(count / 2)) : 2, pitch = wide ? PROJECT_BOX.widePitch : PROJECT_BOX.columnPitch;
  const row = Math.floor(index / columns), column = index % columns;
  // Three agents: the third stands alone and centred under the two.
  const alone = count === 3 && index === 2;
  return { x: PROJECT_BOX.side + (alone ? pitch / 2 : column * pitch), y: PROJECT_BOX.head + row * PROJECT_BOX.rowPitch, columns };
}

const projectKey = id => `cluster:${id}`;

export function buildCanvasModel(snapshot = {}, { positions = {}, layout = snapshot.layout ?? {}, far = 0 } = {}) {
  const waiting = new Map();
  for (const item of snapshot.waiting ?? []) {
    if (!item.unitId || item.state !== 'pending') continue;
    if (!waiting.has(item.unitId)) waiting.set(item.unitId, new Map());
    waiting.get(item.unitId).set(item.id, item);
  }
  const records = (snapshot.groups ?? []).filter(active);
  const units = new Map((snapshot.units ?? []).filter(unit => active(unit) && unit.id && !unit.malformed && !['master', 'overseer'].includes(unit.role)).map(unit => [unit.id, unit]));
  // An agent is drawn in the first project that holds it.
  const home = new Map();
  for (const record of records) for (const id of record.members ?? []) if (units.has(id) && !home.has(id)) home.set(id, record.id);
  const cards = [...units.values()].filter(unit => home.has(unit.id)).map(unit => {
    const pending = [...(waiting.get(unit.id)?.values() ?? [])];
    const permission = pending.some(item => item.kind === 'approval' || item.approvalId);
    const session = (snapshot.sessions ?? []).find(session => session.unitId === unit.id && !['stopped', 'closed'].includes(session.state));
    const runtime = session?.runsIn ?? unit.runsIn;
    return { id: unit.id, ref: agentRef(unit.id), kind: 'agent', width: 196, height: 88, title: unitDisplayName(unit), projectId: home.get(unit.id),
      role: unit.role, roleName: unit.roleName, status: LIVE_STATUS[unit.live?.kind] ?? unit.status ?? 'unknown', live: unit.live ?? null, runtime,
      client: runtime?.client ?? session?.client ?? null, account: runtime?.account ?? null, model: runtime?.model ?? unit.model ?? null,
      activity: unit.context?.trim() ?? '', pending: pending.length, permission, unread: Math.max(0, Number(unit.unread) || 0), unit };
  });
  // Positions: a place the person gave (a drag, then the saved layout) first; otherwise the project's own grid, projects stacked from the top.
  const placed = {};
  const given = card => { const point = positions[card.id] ?? layout.nodes?.[card.id]; return Number.isFinite(point?.x) && Number.isFinite(point?.y) ? { x: point.x, y: point.y } : null; };
  const byProject = new Map(records.map(record => [record.id, cards.filter(card => card.projectId === record.id)]));
  // What each record is on the Map. A folder that holds repositories and no agent of its own is an environment: its repositories that have no agent are tiles in it;
  // a repository that has an agent is a project frame. A folder with a single repository, and that one with no agent, is the repository as a chip; a folder none of whose
  // repositories is bare draws nothing of its own.
  const childrenOf = new Map();
  for (const record of records) if (record.parentId) childrenOf.set(record.parentId, [...(childrenOf.get(record.parentId) ?? []), record]);
  const hasAgents = record => (record.members ?? []).some(id => home.get(id) === record.id);
  const plan = new Map();
  for (const record of records) {
    const kids = childrenOf.get(record.id) ?? [];
    if (record.link?.kind !== 'folder' || !kids.length || hasAgents(record)) continue;
    const bare = kids.filter(kid => !hasAgents(kid) && !(childrenOf.get(kid.id) ?? []).length);
    if (!bare.length) { plan.set(record.id, { kind: 'hidden' }); continue; }
    if (kids.length === 1) { plan.set(record.id, { kind: 'hidden' }); plan.set(bare[0].id, { kind: 'lone', folder: record }); continue; }
    plan.set(record.id, { kind: 'environment', tiles: bare, total: kids.length });
    for (const kid of bare) plan.set(kid.id, { kind: 'tile' });
  }
  // Up to four projects stand in one column; more of them in two, so that all of them can be seen at once (board 6-01c). Environments and chips do not count.
  const columns = records.filter(record => !plan.has(record.id)).length > 4 ? 2 : 1;
  let cursor = 0, rowTop = 0, rowEnd = 0, column = 0;
  // An environment, a folded one, or a lone repository: entries at the left edge, below what stands above them (board 3-2f).
  const environmentEntries = (record, what, saved = layout) => {
    const key = projectKey(record.id), place = saved.groups?.[key], box = ENVIRONMENT_BOX;
    const lone = what.kind === 'lone', total = what.total ?? 1;
    const folded = lone || (place?.collapsed === undefined ? total < box.openFrom : place.collapsed === true);
    const corner = Number.isFinite(place?.x) && Number.isFinite(place?.y) ? { x: place.x, y: place.y } : { x: 0, y: Math.max(cursor, rowEnd) };
    const rows = Math.ceil((what.tiles?.length ?? 0) / box.columns);
    const bounds = folded ? { x: corner.x, y: corner.y, w: box.chip.w, h: box.chip.h }
      : { x: corner.x, y: corner.y, w: box.width, h: box.head + rows * (box.tile.h + box.gap) + box.bottom };
    cursor = rowEnd = Math.max(cursor, rowEnd, bounds.y + bounds.h + PROJECT_BOX.gap);
    if (columns > 1) { column = 0; rowTop = rowEnd; }
    const head = { id: record.id, key, title: record.title ?? '', link: (lone ? what.folder?.link : null) ?? record.link ?? { kind: 'none' }, record, members: [], count: 0, folded, bounds, kind: lone ? 'lone' : 'environment', repos: lone ? null : total };
    if (folded) return [head];
    return [head, ...what.tiles.map((kid, index) => ({ id: kid.id, key: projectKey(kid.id), title: kid.title ?? '', link: kid.link ?? { kind: 'none' }, record: kid, members: [], count: 0, folded: false, kind: 'tile',
      bounds: { x: bounds.x + box.side + (index % box.columns) * (box.tile.w + box.gap), y: bounds.y + box.head + Math.floor(index / box.columns) * (box.tile.h + box.gap), w: box.tile.w, h: box.tile.h } }))];
  };
  const projects = records.flatMap(record => {
    const kind = plan.get(record.id)?.kind;
    if (kind === 'hidden') return [];
    if (kind === 'tile') return [];
    if (kind === 'environment' || kind === 'lone') return environmentEntries(record, plan.get(record.id), layout);
    const members = byProject.get(record.id) ?? [];
    const fixed = members.filter(card => given(card));
    const saved = layout.groups?.[projectKey(record.id)];
    const folded = saved?.collapsed === true;
    // The corner of the project: where its own cards already stand, else where it was saved, else under the projects before it.
    const corner = fixed.length ? { x: Math.min(...fixed.map(card => given(card).x)) - PROJECT_BOX.side, y: Math.min(...fixed.map(card => given(card).y)) - PROJECT_BOX.head }
      : Number.isFinite(saved?.x) && Number.isFinite(saved?.y) ? { x: saved.x, y: saved.y } : { x: column * (PROJECT_BOX.width + PROJECT_BOX.gap), y: columns > 1 ? rowTop : cursor };
    members.forEach((card, index) => {
      const point = given(card) ?? (() => { const slot = projectSlot(index, members.length); return { x: corner.x + slot.x, y: corner.y + slot.y }; })();
      placed[card.id] = point;
      Object.assign(card, point);
    });
    const rows = members.length ? Math.ceil(members.length / projectSlot(0, members.length).columns) : 0;
    let bounds;
    if (folded) bounds = { x: corner.x, y: corner.y, w: PROJECT_BOX.chip.w, h: PROJECT_BOX.chip.h };
    else if (!members.length) bounds = { x: corner.x, y: corner.y, w: PROJECT_BOX.width, h: PROJECT_BOX.empty };
    else {
      const x1 = Math.min(...members.map(card => card.x)) - PROJECT_BOX.side, y1 = Math.min(...members.map(card => card.y)) - PROJECT_BOX.head;
      const x2 = Math.max(...members.map(card => card.x + card.width)) + PROJECT_BOX.side, y2 = Math.max(...members.map(card => card.y + card.height)) + (rows > 1 ? PROJECT_BOX.bottomRows : PROJECT_BOX.bottom);
      bounds = { x: x1, y: y1, w: Math.max(PROJECT_BOX.width, x2 - x1), h: Math.max(PROJECT_BOX.empty, y2 - y1) };
    }
    cursor = Math.max(cursor, bounds.y + bounds.h + PROJECT_BOX.gap);
    rowEnd = Math.max(rowEnd, bounds.y + bounds.h + PROJECT_BOX.gap);
    if (columns > 1 && (column += 1) >= columns) { column = 0; rowTop = rowEnd; }
    return [{ id: record.id, key: projectKey(record.id), title: record.title ?? '', link: record.link ?? { kind: 'none' }, record, members: members.map(card => card.id), count: members.length, folded, bounds }];
  });
  // Notes stand to the right of the projects, one under the other, until the person places them.
  const notes = [];
  for (const record of snapshot.canvas?.cards ?? []) {
    if (!active(record) || record.kind !== 'note') continue;
    const ref = `note:${record.id}`;
    if (record.ref && record.ref !== ref) continue;
    const text = record.text ?? '';
    const lines = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 21)), 0);
    notes.push({ ...record, id: ref, recordId: record.id, ref, title: record.title || '', text, width: 176, height: Math.max(56, Math.min(16, lines) * 18 + 20) });
  }
  const right = projects.length ? Math.max(...projects.map(project => project.bounds.x + project.bounds.w)) + PROJECT_BOX.noteGap : 0;
  let below = projects.length ? Math.min(...projects.map(project => project.bounds.y)) : 0;
  for (const note of notes) {
    const point = positions[note.id] ?? layout.cards?.[note.ref];
    const at = Number.isFinite(point?.x) && Number.isFinite(point?.y) ? { x: point.x, y: point.y } : { x: right, y: below };
    if (!(Number.isFinite(point?.x) && Number.isFinite(point?.y))) below += note.height + PROJECT_BOX.gap;
    placed[note.id] = at;
    Object.assign(note, at);
  }
  // A folded project draws no cards; they keep their places for when it opens.
  const folds = new Set(projects.filter(project => project.folded).map(project => project.id));
  const shown = [...cards.filter(card => !folds.has(card.projectId)), ...notes];
  for (const card of shown) card.box = canvasCardBox(card, far);
  const byRef = new Map(shown.map(card => [card.ref, card]));
  const seen = new Set();
  const connections = (snapshot.canvas?.connections ?? []).filter(connection => {
    const key = `${connection.kind}\0${connection.from}\0${connection.to}`;
    if (!active(connection) || !byRef.has(connection.from) || !byRef.has(connection.to) || connection.from === connection.to || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const list = connections.map(edge => ({ a: byRef.get(edge.from).box, b: byRef.get(edge.to).box, ka: edge.from, kb: edge.to }));
  const routes = far > 0.5 ? list.map(wire => straightCanvasRoute(wire.a, wire.b))
    : routeAll(list, shown.map(card => ({ key: card.ref, box: card.box })));
  return { cards: shown, byRef, positions: placed, projects, frames: [], connections: connections.map((edge, index) => ({ ...edge, route: routes[index] })) };
}

export function createCanvasActivity() {
  return { messages: new Map(), seen: new Set(), pulses: new Map(), notices: new Map() };
}

const PULSE_MS = 900;

// A delivery key and a notice live exactly as long as their pulse, and a message only as long as one of its pulses or a short grace.
function pruneCanvasActivity(activity, now) {
  const live = new Set();
  for (const [key, pulse] of activity.pulses) {
    if (now - pulse.startedAt >= PULSE_MS) {
      activity.pulses.delete(key); activity.seen.delete(pulse.delivery); activity.notices.delete(key);
    } else live.add(pulse.messageId);
  }
  for (const [id, message] of activity.messages) if (!live.has(id) && now - message.at >= PULSE_MS) activity.messages.delete(id);
}

// Only events supplied by the live stream enter this ledger; snapshot history never starts an animation.
export function recordCanvasActivity(activity, event, model, now) {
  if (!['message.created', 'notification.changed'].includes(event.name)) return false;
  pruneCanvasActivity(activity, now);
  const data = event.envelope?.data ?? {};
  const message = data.message;
  // The map keeps no message body: only what a pulse needs.
  if (message?.id) activity.messages.set(message.id, { id: message.id, fromId: message.fromId, toId: message.toId, recipientIds: message.recipientIds, delivery: message.delivery?.state ? { state: message.delivery.state } : undefined, at: activity.messages.get(message.id)?.at ?? now });
  const messageId = message?.id ?? data.messageId ?? data.resourceId
    ?? (data.noticeKey?.includes(':') ? data.noticeKey.slice(0, data.noticeKey.indexOf(':')) : null);
  const stored = activity.messages.get(messageId);
  if (!messageId || !stored) return false;
  const recipients = new Set(stored.recipientIds ?? (stored.toId && !stored.toId.startsWith('chat:') ? [stored.toId] : []));
  if (data.unitId) recipients.add(data.unitId);
  let changed = false;
  for (const edge of [...model.connections].sort((a, b) => Number(b.kind === 'handoff') - Number(a.kind === 'handoff'))) {
    if (!['lead', 'handoff'].includes(edge.kind)) continue;
    const from = agentRef(stored.fromId), to = [...recipients].map(agentRef);
    const forward = edge.from === from && to.includes(edge.to), reverse = edge.to === from && to.includes(edge.from);
    if (!forward && !reverse) continue;
    const key = `${messageId}\0${edge.id}`;
    if (event.name === 'notification.changed') activity.notices.set(key, data.state && data.state !== 'updated' ? data.state : stored.delivery?.state ?? 'stored');
    const delivery = `${messageId}\0${from}\0${forward ? edge.to : edge.from}`;
    if (activity.seen.has(delivery)) continue;
    activity.seen.add(delivery);
    activity.pulses.set(key, { messageId, edgeId: edge.id, startedAt: now, reverse, delivery });
    changed = true;
  }
  return changed;
}

export function liveCanvasActivity(activity, now) {
  pruneCanvasActivity(activity, now);
  return [...activity.pulses.values()];
}

// ---- Gestures on the model (B10). Every check here runs before a connection is written.
export const CONNECTION_KIND = Object.freeze({ agent: 'handoff', repository: 'works-in', board: 'context', note: 'context' });

// What dragging a wire from one card to another means: a handoff between agents, work in a repository, context from a board or a
// note. The agent is always the source, so a wire that starts on a resource and ends on an agent is the same wire turned round.
export function canvasConnectionKind(model, fromRef, toRef) {
  let from = model.byRef.get(fromRef), to = model.byRef.get(toRef);
  if (!from || !to) return { ok: false, reason: 'missing' };
  if (from.ref === to.ref) return { ok: false, reason: 'same' };
  if (from.kind !== 'agent' && to.kind === 'agent') [from, to] = [to, from];
  if (from.kind !== 'agent') return { ok: false, reason: 'incompatible' };
  const kind = CONNECTION_KIND[to.kind];
  if (model.connections.some(edge => edge.kind === kind && edge.from === from.ref && edge.to === to.ref)) return { ok: false, reason: 'exists' };
  return { ok: true, kind, from: from.ref, to: to.ref, source: from, target: to };
}

// The boxes Fit frames: every card as drawn and every frame.
export function canvasBoxes(model) {
  return [...model.cards.map(card => card.box), ...(model.projects ?? []).map(project => project.bounds), ...model.frames.map(frame => frame.bounds)];
}

// The agents a Message to a selection reaches: the distinct conversations among the selected cards.
export function selectedAgentIds(model, selection) {
  return [...new Set([...selection].map(id => model.byRef.get(agentRef(id)) ?? model.byRef.get(id)).filter(card => card?.kind === 'agent').map(card => card.id))];
}

// The group a selection forms: canonical members, agents first in the order of the model.
export function selectedMemberRefs(model, selection) {
  const wanted = new Set([...selection]);
  return model.cards.filter(card => wanted.has(card.id) || wanted.has(card.ref)).map(card => card.ref);
}
