import { readDurableFileSync } from '../relan/durable-files.mjs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { CoreError, isUuid } from './identity.mjs';
import { DESKTOP } from './security.mjs';

export const EVENT_NAMES = [
  'app.bridge',
  'plan.changed', 'run.changed', 'run.log', 'run.alert', 'run.closed', 'session.work', 'check.changed',
  'stream.ready', 'stream.reset', 'service.changed', 'unit.changed', 'view.changed',
  'session.changed', 'session.request.changed', 'session.context', 'chat.changed', 'cluster.changed', 'group.changed', 'message.created', 'message.read',
  'notification.changed', 'approval.requested', 'approval.answered', 'approval.grant.changed', 'widget.access.changed', 'ask.changed', 'ask.recorded', 'room.changed',
  'task.changed', 'layout.changed', 'settings.changed', 'home.changed', 'blueprint.changed',
  'void.changed', 'editor.attachments.changed', 'comment.changed', 'void.proposal.changed',
  'editor.asset.created', 'viewer.changed', 'editor.activity', 'watch.changed', 'sync.changed',
  'sync.conflict', 'issue.changed', 'library.changed', 'editor.removed', 'editor.history.changed',
];

const SOURCE_KINDS = new Set(['gui', 'phone', 'cli', 'mcp', 'hook', 'sync', 'service']);
const GLOBAL_EVENTS = new Set(['service.changed', 'settings.changed', 'sync.changed', 'sync.conflict', 'stream.reset', 'stream.ready']);
const EDITOR_EVENTS = new Set(['blueprint.changed', 'void.changed', 'editor.attachments.changed', 'comment.changed', 'void.proposal.changed', 'editor.asset.created', 'editor.activity', 'editor.history.changed']);
const VIEWER_EVENTS = new Set(['viewer.changed', 'watch.changed']);
const SECRET_KEYS = new Set(['endpoint', 'token', 'key', 'code', 'nativeSessionId', 'authorization', 'secret', 'pipe']);
const RETAIN_MS = 600000;
const RETAIN_COUNT = 1000;

export function revisionRelation(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length === 0 || right.length === 0) return 'different';
  return left === right ? 'equal' : 'different';
}

export function createEventBus({ now = () => Date.now(), machine = 'DESKTOP', startupId = randomUUID(), mind = null } = {}) {
  let sequence = 0;
  const ring = [];
  const operations = new Set();
  const subscribers = new Set();
  const revoked = new Set();

  function captureCursor() {
    return `${startupId}:${sequence}`;
  }

  function emit(event) {
    if (!event || !EVENT_NAMES.includes(event.name)) throw new CoreError(422, 'invalid_body', 'The event name is not part of the contract.');
    const ephemeral = event.name === 'app.bridge';
    const marker = !ephemeral && event.operationId ? `${event.operationId}\n${event.name}` : null;
    if (marker) {
      if (operations.has(marker)) return { emitted: false, duplicate: true, id: null };
      operations.add(marker);
    }
    const resourceId = event.resourceId ?? event.data?.resourceId ?? null;
    const revision = event.revision ?? event.data?.revision ?? null;
    if (event.name !== 'editor.history.changed' && resourceId && revision && revisionRelation(latestRevision(event.name, resourceId), revision) === 'equal') {
      return { emitted: false, duplicate: true, id: null };
    }
    if (!ephemeral) sequence += 1;
    const record = {
      id: `${startupId}:${sequence}`,
      name: event.name,
      at: new Date(now()).toISOString(),
      atMs: now(),
      machine,
      source: structuredClone(event.source ?? sourceFor(event, machine)),
      data: structuredClone(event.data ?? {}),
      resourceId,
      unitId: event.unitId ?? event.data?.unitId ?? event.data?.unit?.id ?? null,
      chatId: event.chatId ?? event.data?.chatId ?? event.data?.chat?.id ?? null,
      viewerId: event.viewerId ?? event.data?.viewerId ?? null,
      revision,
      operationId: event.operationId ?? null,
    };
    if (!ephemeral) {
      ring.push(record);
      prune();
    }
    for (const subscriber of subscribers) deliver(subscriber, record);
    return { emitted: true, duplicate: false, id: record.id };
  }

  function subscribe(principal, filters = {}, listener = undefined) {
    if (!principal?.stableId) throw new CoreError(401, 'invalid_session', 'The event stream needs a principal.');
    if (revoked.has(principal.stableId)) throw new CoreError(401, 'invalid_session', 'The credential is revoked.');
    const subscriber = { principal, filters, listener: listener ?? (() => {}), closed: false, buffer: [], retain: listener === undefined };
    subscribers.add(subscriber);
    return subscriber;
  }

  function replay(subscriber, cursor) {
    prune();
    if (subscriber.closed || revoked.has(subscriber.principal.stableId)) {
      throw new CoreError(401, 'invalid_session', 'The credential is revoked.');
    }
    const parsed = parseCursor(cursor);
    const frames = [];
    const push = (name, data, id = captureCursor()) => {
      const frame = {
        id,
        name,
        data: present(subscriber.principal, {
          id,
          name,
          at: new Date(now()).toISOString(),
          machine,
          source: { kind: 'service', id: machine, unitId: null },
          data,
          resourceId: null,
          unitId: null,
          chatId: null,
          viewerId: subscriber.principal.viewerId ?? null,
          revision: null,
        }),
      };
      frames.push(frame);
      subscriber.listener(frame);
    };
    if (!parsed || parsed.startupId !== startupId || parsed.sequence > sequence || gap(parsed.sequence)) {
      const reason = parsed && parsed.startupId !== startupId ? 'service_restarted' : 'cursor_expired';
      push('stream.reset', { reason, cursor: captureCursor() });
      push('stream.ready', { cursor: captureCursor(), readAt: new Date(now()).toISOString(), capabilities: issuedCapabilities(subscriber.principal) });
      return { reset: true, events: [], ready: true, frames };
    }
    const events = ring.filter((record) => sequenceOf(record.id) > parsed.sequence && allowed(subscriber, record));
    for (const record of events) {
      const frame = { id: record.id, name: record.name, data: present(subscriber.principal, record) };
      frames.push(frame);
      subscriber.listener(frame);
    }
    push('stream.ready', { cursor: captureCursor(), readAt: new Date(now()).toISOString(), capabilities: issuedCapabilities(subscriber.principal) });
    return { reset: false, events, ready: true, frames };
  }

  function release(subscriber) {
    if (!subscriber) return;
    subscriber.closed = true;
    subscribers.delete(subscriber);
  }

  function closePrincipal(stableId) {
    revoked.add(stableId);
    for (const subscriber of [...subscribers]) {
      if (subscriber.principal.stableId !== stableId) continue;
      subscriber.closed = true;
      subscribers.delete(subscriber);
      subscriber.listener({ name: 'closed', data: null });
    }
  }

  function prune() {
    const cutoff = now() - RETAIN_MS;
    while (ring.length > RETAIN_COUNT || (ring.length > 0 && ring[0].atMs <= cutoff)) ring.shift();
  }

  function gap(cursorSequence) {
    if (ring.length === 0) return cursorSequence < sequence;
    const oldest = sequenceOf(ring[0].id);
    return cursorSequence < oldest - 1;
  }

  function latestRevision(name, resourceId) {
    for (let index = ring.length - 1; index >= 0; index -= 1) {
      if (ring[index].name === name && ring[index].resourceId === resourceId) return ring[index].revision;
    }
    return null;
  }

  function deliver(subscriber, record) {
    if (!allowed(subscriber, record)) return;
    const frame = { id: record.id, name: record.name, data: present(subscriber.principal, record) };
    if (subscriber.retain) {
      if (subscriber.buffer.length >= 64) {
        subscriber.closed = true;
        subscribers.delete(subscriber);
        return;
      }
      subscriber.buffer.push(frame);
    }
    subscriber.listener(frame);
  }

  function allowed(subscriber, record) {
    if (subscriber.closed) return false;
    if (!visible(subscriber.principal, record, mind)) return false;
    if (VIEWER_EVENTS.has(record.name)) return Boolean(subscriber.principal.viewerId) && subscriber.principal.viewerId === record.viewerId;
    if (!matches(subscriber.filters ?? {}, record)) return false;
    return true;
  }

  function listening(audience) {
    // Only a viewer's stream counts; the service's own listeners share the desktop audience.
    for (const subscriber of subscribers) if (!subscriber.closed && subscriber.principal.audience === audience && subscriber.principal.viewerId) return true;
    return false;
  }

  return { captureCursor, emit, subscribe, replay, release, closePrincipal, listening, startupId };
}

export function matches(filters, record) {
  if (GLOBAL_EVENTS.has(record.name)) return true;
  if (filters.unitId && record.unitId && filters.unitId !== record.unitId) return false;
  if (filters.chatId && record.chatId && filters.chatId !== record.chatId) return false;
  if (filters.resourceId && record.resourceId && filters.resourceId !== record.resourceId) return false;
  return true;
}

function present(principal, record) {
  const data = structuredClone(record.data);
  return {
    contract: 'hivem1nd-events-v3', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    id: record.id ?? null,
    cursor: record.id ?? null,
    at: record.at,
    machine: record.machine,
    source: structuredClone(record.source),
    data: principal.audience === 'phone' ? stripSecrets(data) : data,
  };
}

function visible(principal, record, mind) {
  if (record.name === 'app.bridge') return principal.audience === 'desktop';
  if (principal.audience !== 'agent') return true;
  if (record.name === 'settings.changed' || record.name === 'sync.changed' || record.name === 'sync.conflict' || record.name === 'service.changed') return false;
  if (record.name === 'library.changed' || record.name === 'editor.removed') return false;
  if (EDITOR_EVENTS.has(record.name)) return liveAttached(mind, record.resourceId).includes(principal.unitId);
  if (record.name.startsWith('session') || record.name.startsWith('approval')) return record.unitId === principal.unitId;
  if (record.chatId) return liveChatMember(mind, record.chatId, principal.unitId);
  if (record.unitId) return record.unitId === principal.unitId;
  return false;
}

function liveChatMember(root, chatId, unitId) {
  if (!root || !isUuid(chatId) || typeof unitId !== 'string') return false;
  const text = readText(path.join(root, 'user', 'relay', 'chats', chatId, 'chat.md'));
  const line = text.split(/\r?\n/).find((item) => item.startsWith('members: '));
  if (!line) return false;
  try {
    const members = JSON.parse(line.slice('members: '.length));
    return Array.isArray(members) && members.includes(unitId);
  } catch {
    return false;
  }
}

function readText(file) {
  return readDurableFileSync(file)?.toString('utf8') ?? '';
}

function liveAttached(root, resourceId) {
  if (!root || !isUuid(resourceId)) return [];
  const sidecar = readJsonFile(path.join(root, 'user', 'relay', 'editors', `${resourceId}.json`));
  if (Array.isArray(sidecar?.attached)) return sidecar.attached;
  const catalog = readJsonFile(path.join(root, 'user', 'gui', 'resources.json'));
  const entry = (catalog?.resources ?? []).find((item) => item.id === resourceId);
  return Array.isArray(entry?.attached) ? entry.attached : [];
}

function readJsonFile(file) {
  const bytes = readDurableFileSync(file);
  try {
    return JSON.parse(bytes);
  } catch {
    return null;
  }
}

function issuedCapabilities(principal) {
  return Array.isArray(principal.capabilities) ? principal.capabilities : capabilitiesFor(principal);
}

function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!value || typeof value !== 'object') return value;
  const next = {};
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.has(key)) continue;
    next[key] = stripSecrets(item);
  }
  return next;
}

function capabilitiesFor(principal) {
  if (principal.audience === 'phone') return ['read', 'chat.post', 'master.read', 'approval.answer', 'task.accept', 'task.send-back', 'session.stop', 'session.start'];
  if (principal.audience === 'agent') return [];
  return [...DESKTOP];
}

export function publishDomainEvents(context, events) {
  for (const event of events) {
    const unitId = event.unitId ?? event.data?.unitId ?? event.data?.unit?.id ?? context.principal?.unitId ?? null;
    const stamped = { ...event, unitId, source: actingSource(event, context, unitId) };
    context.store.events.push(stamped);
    if (!context.bus) continue;
    context.bus.emit(stamped);
  }
}

function actingSource(event, context, unitId) {
  const given = event.source;
  const machine = context.paths?.machine ?? 'service';
  if (given && SOURCE_KINDS.has(given.kind)) {
    return { kind: given.kind, id: given.id ?? machine, unitId: given.unitId ?? unitId };
  }
  return { kind: kindForAudience(context.principal?.audience), id: machine, unitId };
}

function kindForAudience(audience) {
  if (audience === 'desktop') return 'gui';
  if (audience === 'phone') return 'phone';
  if (audience === 'agent') return 'mcp';
  if (audience === 'cli') return 'cli';
  if (audience === 'hook') return 'hook';
  return 'service';
}

function sourceFor(event, machine) {
  const unitId = event.unitId ?? event.data?.unitId ?? event.data?.unit?.id ?? null;
  const given = event.source;
  if (given && SOURCE_KINDS.has(given.kind)) {
    return { kind: given.kind, id: given.id ?? machine, unitId: given.unitId ?? unitId };
  }
  return { kind: 'service', id: machine, unitId };
}

function parseCursor(cursor) {
  if (typeof cursor !== 'string') return null;
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\d+)$/i.exec(cursor);
  if (!match) return null;
  return { startupId: match[1], sequence: Number(match[2]) };
}

function sequenceOf(id) {
  return Number(id.slice(id.lastIndexOf(':') + 1));
}
