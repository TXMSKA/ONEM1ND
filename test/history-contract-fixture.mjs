// A stand-in for the routes of the history contract, until the service has them (package P3 builds against this file; P4 builds the routes).
//   R1 PATCH /units/:unitId/runs-in             R5 POST  /chats/:chatId/parts/:partId/restore
//   R2 GET   /chats/:chatId/parts               R6 POST  /changes/:changeId/undo
//   R3 GET   /chats/:chatId/messages?part=      R7 PATCH /units/:unitId/folders
//   R4 POST  /chats/:chatId/parts (Start over)
// It answers as the table does: the common refusals (400 idempotency_required, 400 unknown_field, 409 revision_conflict with
// details.currentRevision, 409 machine_unavailable) and the ones of each route. `fetch(url, init)` serves the app's api object;
// `handle(method, pathname, { query, headers, body })` serves a page through a route interceptor. Every request is kept in `calls`.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BODY_KEYS = {
  'PATCH /units/:unitId/runs-in': ['machine', 'runsIn', 'useAsDefault', 'expectedRevision', 'instructions'],
  'PATCH /units/:unitId/folders': ['machine', 'folders', 'expectedRevision'],
  'POST /chats/:chatId/parts': ['machine', 'expectedRevision'],
  'POST /chats/:chatId/parts/:partId/restore': ['machine', 'expectedRevision'],
  'POST /changes/:changeId/undo': [],
};

import { createDom, Element } from './canvas-dom-fixture.mjs';

// A document for the hooks: the canvas fixture's elements with what the hooks use besides (a body, insertBefore, parentNode, prepend).
export function createPage({ language = 'en' } = {}) {
  const { document } = createDom({ language });
  const proto = Element.prototype;
  if (!Object.getOwnPropertyDescriptor(proto, 'parentNode')) Object.defineProperty(proto, 'parentNode', { get() { return this.parent; } });
  if (!proto.insertBefore) {
    proto.insertBefore = function insertBefore(node, reference) {
      node.remove?.(); node.parent = this;
      const at = reference ? this.children.indexOf(reference) : -1;
      if (at < 0) this.children.push(node); else this.children.splice(at, 0, node);
      return node;
    };
  }
  document.body = document.createElement('body'); document.body.isConnected = true;
  document.querySelectorAll = selector => document.body.querySelectorAll(selector);
  document.querySelector = selector => document.body.querySelector(selector);
  const header = Object.assign(document.createElement('div'), { className: 'page' });
  document.body.append(header);
  return { document, body: document.body };
}

const iso = (base, minutes) => new Date(Date.parse(base) + minutes * 60000).toISOString();

export const CLAUDE = { id: 'claude', title: 'Claude', connected: true, models: [
  { id: 'opus-5-5', title: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], modes: [] }, { id: 'sonnet-5-5', title: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'max'], modes: [] }] };
export const CODEX = { id: 'codex', title: 'OpenAI', connected: true, models: [
  { id: 'gpt-5', title: 'GPT-5', efforts: ['low', 'medium', 'high', 'max'], modes: [] }, { id: 'gpt-5-mini', title: 'GPT-5 mini', efforts: ['low', 'medium', 'high', 'max'], modes: [] }] };

export function createHistoryFixture({ chatId = 'chat-builder', unitId = 'project:plants:builder', machine = 'DESKTOP', base = '2026-12-02T09:00:00.000Z', started = true } = {}) {
  let counter = 0;
  const next = prefix => `${prefix}-${++counter}`;
  const state = {
    machine, running: false, calls: [], changes: new Map(),
    unit: { id: unitId, unit: 'builder', role: 'executor', machine, revision: 'u1', status: 'idle', runsIn: { client: 'codex', model: 'gpt-5', effort: 'high', mode: null }, folders: ['C:\\plants'], clusterId: 'cluster-plants' },
    chat: { id: chatId, kind: 'direct', members: ['root:master', unitId], started, partId: 'p4', partCount: 4, revision: 'c1', listed: true, pinned: false, archived: false },
    // current first is the order R2 answers in; here the parts are kept oldest first.
    parts: [{ id: 'p1', startedAt: '2026-11-05T09:00:00.000Z', endedAt: '2026-11-12T09:00:00.000Z' }, { id: 'p2', startedAt: '2026-11-12T09:00:00.000Z', endedAt: '2026-11-28T09:00:00.000Z' },
      { id: 'p3', startedAt: '2026-11-28T09:00:00.000Z', endedAt: '2026-12-02T08:00:00.000Z' }, { id: 'p4', startedAt: '2026-12-02T08:00:00.000Z', endedAt: null }],
    messages: {}, sessions: [],
  };
  const stamp = index => iso(base, index);
  const messagesOf = (part, count, label) => Array.from({ length: count }, (_, index) => ({ id: `${part}-m${index + 1}`, chatId, fromId: index % 2 ? unitId : 'root:master',
    body: index % 2 ? `Answer ${index / 2 + 0.5} of ${label}.` : `Request ${index / 2 + 1} of ${label}.`, timestamp: `${state.parts.find(item => item.id === part).startedAt.slice(0, 11)}${String(9 + Math.floor(index / 6)).padStart(2, '0')}:${String((index % 6) * 10).padStart(2, '0')}:00.000Z`, channel: 'message' }));
  state.messages = { p1: messagesOf('p1', 6, 'the first part'), p2: messagesOf('p2', 6, 'the second part'), p3: messagesOf('p3', 4, 'the third part'), p4: messagesOf('p4', 2, 'this part') };
  state.agents = { items: [{ id: 'claude', found: true }, { id: 'codex', found: true }], connectedClients: [CLAUDE, CODEX], defaultRunsIn: { client: 'claude', model: 'opus-5-5', effort: 'high', mode: null } };

  const count = id => state.messages[id].length;
  const projection = part => ({ id: part.id, current: part.id === state.chat.partId, startedAt: part.startedAt, endedAt: part.endedAt, messageCount: count(part.id) });
  const ordered = () => [...state.parts].sort((left, right) => (left.id === state.chat.partId ? -1 : right.id === state.chat.partId ? 1 : right.startedAt.localeCompare(left.startedAt)));
  const touchChat = () => { state.chat = { ...state.chat, revision: next('c'), partCount: state.parts.length }; };
  const refuse = (status, code, details = {}) => ({ status, error: { code, message: code, details } });

  // The next person message opens a session with the setup R1 left; `openedBy` is that message.
  state.openSession = ({ openedBy, id = next('s'), startedAt = stamp(30) } = {}) => {
    const from = state.lastChangedFrom ?? null;
    const runsIn = state.unit.runsIn;
    const session = { id, unitId, ordinal: state.sessions.length + 1, state: 'registered', startedAt, client: runsIn.client, openedBy,
      setup: { provider: runsIn.client, model: runsIn.model, effort: runsIn.effort, effortMode: runsIn.effort === 'auto' ? 'auto' : 'manual' }, ...(from ? { changedFrom: from } : {}) };
    state.lastChangedFrom = null; state.sessions.push(session);
    return session;
  };

  function common(method, route, headers, body, { chat = false, unit = false } = {}) {
    const key = `${method} ${route}`;
    if (!UUID.test(String(headers['idempotency-key'] ?? ''))) return refuse(400, 'idempotency_required');
    const allowed = BODY_KEYS[key] ?? [];
    for (const name of Object.keys(body ?? {})) if (!allowed.includes(name)) return refuse(400, 'unknown_field', { field: name });
    if (body?.machine !== undefined && state.machine !== null && body.machine !== state.machine) return refuse(409, 'machine_unavailable');
    if (chat && body?.expectedRevision !== state.chat.revision) return refuse(409, 'revision_conflict', { currentRevision: state.chat.revision });
    if (unit && body?.expectedRevision !== state.unit.revision) return refuse(409, 'revision_conflict', { currentRevision: state.unit.revision });
    return null;
  }

  const routes = [
    ['GET', '/chats/:chatId', ({ params }) => params.chatId === chatId ? { status: 200, data: state.chat } : refuse(404, 'chat_not_found')],
    ['GET', '/chats/:chatId/parts', ({ params }) => params.chatId === chatId ? { status: 200, data: { items: ordered().map(projection) } } : refuse(404, 'chat_not_found')],
    ['GET', '/chats/:chatId/messages', ({ params, query }) => {
      if (params.chatId !== chatId) return refuse(404, 'chat_not_found');
      const id = query.part ?? state.chat.partId;
      if (!state.messages[id]) return refuse(404, 'part_not_found');
      // The newest page first, as today; the cursor reaches the older ones.
      const all = state.messages[id], limit = Number(query.limit ?? 50), end = query.cursor ? Number(query.cursor) : all.length, begin = Math.max(0, end - limit);
      return { status: 200, data: { items: all.slice(begin, end), nextCursor: begin > 0 ? String(begin) : null, total: all.length } };
    }],
    ['POST', '/chats/:chatId/parts', ({ params, headers, body }) => {
      if (params.chatId !== chatId) return refuse(404, 'chat_not_found');
      const bad = common('POST', '/chats/:chatId/parts', headers, body, { chat: true }); if (bad) return bad;
      if (state.running) return refuse(409, 'session_running');
      const closed = state.parts.find(item => item.id === state.chat.partId), fresh = { id: next('p'), startedAt: stamp(45), endedAt: null };
      closed.endedAt = fresh.startedAt; state.parts.push(fresh); state.messages[fresh.id] = [];
      const before = state.chat.partId; state.chat = { ...state.chat, partId: fresh.id }; touchChat();
      const changeId = next('change'); state.changes.set(changeId, { kind: 'start-over', before, after: fresh.id, done: false });
      return { status: 201, data: { chat: state.chat, part: projection(closed), changeId } };
    }],
    ['POST', '/chats/:chatId/parts/:partId/restore', ({ params, headers, body }) => {
      if (params.chatId !== chatId) return refuse(404, 'chat_not_found');
      const bad = common('POST', '/chats/:chatId/parts/:partId/restore', headers, body, { chat: true }); if (bad) return bad;
      const part = state.parts.find(item => item.id === params.partId);
      if (!part) return refuse(404, 'part_not_found');
      if (part.id === state.chat.partId) return refuse(422, 'invalid_body', { field: 'partId' });
      if (state.running) return refuse(409, 'session_running');
      const was = state.parts.find(item => item.id === state.chat.partId);
      was.endedAt = stamp(50); part.endedAt = null;
      const before = state.chat.partId; state.chat = { ...state.chat, partId: part.id }; touchChat();
      const changeId = next('change'); state.changes.set(changeId, { kind: 'restore', before, after: part.id, done: false });
      return { status: 200, data: { chat: state.chat, part: projection(was), changeId } };
    }],
    ['POST', '/changes/:changeId/undo', ({ params, headers, body }) => {
      const bad = common('POST', '/changes/:changeId/undo', headers, body ?? {}); if (bad) return bad;
      const change = state.changes.get(params.changeId);
      if (!change) return refuse(404, 'change_not_found');
      // A change cannot be undone once the part it made current has new messages, or once it was undone.
      if (change.done || state.chat.partId !== change.after || state.conflictOnUndo || change.kind === 'start-over' && state.messages[change.after].length > 0) return refuse(409, 'undo_conflict');
      change.done = true; state.chat = { ...state.chat, partId: change.before }; touchChat();
      return { status: 200, data: { chat: state.chat } };
    }],
    ['PATCH', '/units/:unitId/runs-in', ({ params, headers, body }) => {
      if (params.unitId !== unitId) return refuse(404, 'unit_not_found');
      const bad = common('PATCH', '/units/:unitId/runs-in', headers, body, { unit: true }); if (bad) return bad;
      if (!body.runsIn?.client || !body.runsIn?.model || body.useAsDefault !== false) return refuse(422, 'invalid_body');
      // Never refused for a running session: the turn ends on the old setup and the next message opens the new one.
      const from = state.unit.runsIn;
      state.lastChangedFrom = { client: state.lastChangedFrom?.client ?? from.client, model: state.lastChangedFrom?.model ?? from.model, effort: state.lastChangedFrom?.effort ?? from.effort };
      state.unit = { ...state.unit, runsIn: body.runsIn, revision: next('u') };
      return { status: 200, data: state.unit };
    }],
    ['PATCH', '/units/:unitId/folders', ({ params, headers, body }) => {
      if (params.unitId !== unitId) return refuse(404, 'unit_not_found');
      const bad = common('PATCH', '/units/:unitId/folders', headers, body, { unit: true }); if (bad) return bad;
      if (!Array.isArray(body.folders) || !body.folders.length || body.folders.some(path => !/^([A-Za-z]:\\|\/)/.test(String(path)))) return refuse(422, 'invalid_body');
      state.unit = { ...state.unit, folders: body.folders, revision: next('u') };
      return { status: 200, data: state.unit };
    }],
    ['GET', '/view', () => ({ status: 200, data: { mind: { machine: state.machine ?? 'DESKTOP' } } })],
    ['GET', '/units/:unitId', ({ params }) => params.unitId === unitId ? { status: 200, data: state.unit } : refuse(404, 'unit_not_found')],
    ['GET', '/sessions', ({ query }) => ({ status: 200, data: { items: state.sessions.filter(item => !query.unitId || item.unitId === query.unitId), nextCursor: null } })],
    ['GET', '/settings/agents', () => ({ status: 200, data: state.agents })],
  ];
  const compiled = routes.map(([method, pattern, run]) => ({ method, pattern, run, names: [...pattern.matchAll(/:(\w+)/g)].map(item => item[1]), regex: new RegExp(`^${pattern.replace(/:\w+/g, '([^/]+)')}$`) }));

  function handle(method, pathname, { query = {}, headers = {}, body = undefined } = {}) {
    const lower = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    for (const route of compiled) {
      if (route.method !== method) continue;
      const found = route.regex.exec(pathname);
      if (!found) continue;
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(found[index + 1])]));
      state.calls.push({ method, path: route.pattern, pathname, params, query, body, key: lower['idempotency-key'] ?? null });
      return route.run({ params, query, headers: lower, body });
    }
    return null;
  }

  const envelope = data => ({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: next('request'), readAt: new Date().toISOString(), eventCursor: 'fixture:1', sync: 'local' } });
  const reply = answer => new Response(JSON.stringify('error' in answer ? { contract: 'hivem1nd-gui-v3', error: answer.error } : envelope(answer.data)), { status: answer.status, headers: { 'content-type': 'application/json' } });
  async function fetchRoute(input, init = {}) {
    const url = new URL(input);
    const headers = init.headers ?? {};
    const answer = handle(init.method ?? 'GET', url.pathname.replace(/^\/api\/v1/, ''), { query: Object.fromEntries(url.searchParams), headers, body: init.body ? JSON.parse(init.body) : undefined });
    return answer ? reply(answer) : reply(refuse(404, 'not_found'));
  }

  // The app's api object for a test that draws without a page.
  const api = () => ({ location: { origin: 'http://127.0.0.1:9' }, token: 'token', blobs: new Set(), controllers: new Set(), uncertain: new Map(), now: () => Date.parse(base), fetch: fetchRoute });
  return { state, handle, fetch: fetchRoute, api, reply, refuse, ids: () => state.calls.map(call => `${call.method} ${call.path}`) };
}
