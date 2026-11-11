import { unitDisplayName } from './hierarchy.mjs';
import { canvasCardBox, canvasFrameBounds, initialCanvasPositions, straightCanvasRoute } from './map-geometry.mjs';
import { routeAll } from './router.mjs';

const active = item => !item.deleted && !item.removed;
const agentRef = id => id?.startsWith('agent:') ? id : `agent:${id}`;

export function canvasSnapshot(store) {
  const view = store.view ?? {};
  return { ...view, units: [...store.indexes.units.values()],
    waiting: view.waiting ?? store.pages.get('waiting')?.items ?? [],
    sessions: view.sessions ?? store.pages.get('sessions')?.items ?? [],
    editors: view.editors ?? [...store.indexes.editors.values()],
    canvas: { cards: [...store.indexes.canvasCards.values()], groups: [...store.indexes.canvasGroups.values()],
      connections: [...store.indexes.canvasConnections.values()] },
    layout: store.layout?.layout ?? view.layout ?? {}, layoutRevision: store.layout?.revision ?? view.layoutRevision ?? null };
}

export function buildCanvasModel(snapshot = {}, { positions = {}, layout = snapshot.layout ?? {}, far = 0 } = {}) {
  const waiting = new Map();
  for (const item of snapshot.waiting ?? []) {
    if (!item.unitId || item.state !== 'pending') continue;
    if (!waiting.has(item.unitId)) waiting.set(item.unitId, new Map());
    waiting.get(item.unitId).set(item.id, item);
  }
  const cards = (snapshot.units ?? []).filter(unit => active(unit) && unit.id && !unit.malformed && !['master', 'overseer'].includes(unit.role)).map(unit => {
    const pending = [...(waiting.get(unit.id)?.values() ?? [])];
    const permission = pending.some(item => item.kind === 'approval' || item.approvalId);
    const session = (snapshot.sessions ?? []).find(session => session.unitId === unit.id && !['stopped', 'closed'].includes(session.state));
    const runtime = session?.runsIn ?? unit.runsIn;
    return { id: unit.id, ref: agentRef(unit.id), kind: 'agent', width: 196, height: 88, title: unitDisplayName(unit),
      role: unit.role, roleName: unit.roleName, status: unit.status ?? 'unknown', runtime,
      client: runtime?.client ?? session?.client ?? null, account: runtime?.account ?? null, model: runtime?.model ?? unit.model ?? null,
      activity: unit.context?.trim() ?? '', pending: pending.length, permission, unread: Math.max(0, Number(unit.unread) || 0), unit };
  });
  for (const record of snapshot.canvas?.cards ?? []) {
    if (!active(record) || !['repository', 'board', 'note'].includes(record.kind)) continue;
    const ref = `${record.kind}:${record.id}`;
    if (record.ref && record.ref !== ref || cards.some(card => card.ref === ref)) continue;
    const resource = record.kind === 'repository' ? snapshot.projects?.find(project => project.id === record.resourceId)
      : snapshot.editors?.find(resource => resource.id === record.resourceId);
    const text = record.text ?? '';
    const lines = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 21)), 0);
    const title = record.title || resource?.title || record.resourceId || '';
    cards.push({ ...record, id: ref, recordId: record.id, ref, title,
      text, width: record.kind === 'note' ? 176 : Math.max(92, Math.min(240, Math.ceil(title.length * 7 + 55))),
      height: record.kind === 'note' ? Math.max(56, Math.min(16, lines) * 18 + 20) : 36 });
  }
  const placed = initialCanvasPositions(cards, layout, positions);
  for (const card of cards) {
    Object.assign(card, placed[card.id]);
    card.box = canvasCardBox(card, far);
  }
  const byRef = new Map(cards.map(card => [card.ref, card]));
  const seen = new Set();
  const connections = (snapshot.canvas?.connections ?? []).filter(connection => {
    const key = `${connection.kind}\0${connection.from}\0${connection.to}`;
    if (!active(connection) || !byRef.has(connection.from) || !byRef.has(connection.to) || connection.from === connection.to || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const list = connections.map(edge => ({ a: byRef.get(edge.from).box, b: byRef.get(edge.to).box, ka: edge.from, kb: edge.to }));
  const routes = far > 0.5 ? list.map(wire => straightCanvasRoute(wire.a, wire.b))
    : routeAll(list, cards.map(card => ({ key: card.ref, box: card.box })));
  const frames = (snapshot.canvas?.groups ?? []).filter(active).map(group => ({ ...group,
    bounds: canvasFrameBounds((group.members ?? []).map(ref => byRef.get(ref)).filter(Boolean), layout.frames?.[group.id] ?? group.frame) }));
  return { cards, byRef, positions: placed, frames, connections: connections.map((edge, index) => ({ ...edge, route: routes[index] })) };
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
