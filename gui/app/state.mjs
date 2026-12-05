import { request } from "./api.mjs";

const CURSOR = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([0-9]+)$/;

export function createStore() {
  return {
    indexes: { units: new Map(), groups: new Map(), canvasCards: new Map(), canvasGroups: new Map(), canvasConnections: new Map(), chats: new Map(), tasks: new Map(), editors: new Map(), plans: new Map(), runs: new Map() },
    sessionViews: new Map(),
    selected: { unitId: null, groupId: null, chatId: null, taskId: null, resourceId: null },
    viewport: { x: 0, y: 0, scale: 1 },
    drafts: new Map(),
    additions: { model: null, report: null },
    conflicts: new Map(),
    pages: new Map(),
    pending: new Map(),
    open: { editors: new Map(), comments: new Set(), attachments: new Set() },
    buffer: [],
    ticket: 0,
    cursor: null,
    snapshotCursor: null,
    liveCursor: null,
    capabilities: [],
    view: null,
    readAt: null,
    layout: null,
    settings: null,
    viewer: null,
    mode: "snapshot",
    snapshotReady: false,
    paused: false,
    signedOut: null,
    failure: null,
  };
}

export function isAfterCursor(eventId, cursor) {
  const left = CURSOR.exec(String(eventId ?? ""));
  const right = CURSOR.exec(String(cursor ?? ""));
  if (!left || !right || left[1] !== right[1]) return false;
  return Number(left[2]) > Number(right[2]);
}

export function setDraft(store, resourceId, draft) {
  if (draft == null) store.drafts.delete(resourceId);
  else store.drafts.set(resourceId, draft);
}

export function invalidateCollection(store, name) {
  store.pages.delete(name);
}

export function startCollection(store, name) {
  const previous = store.pages.get(name);
  const generation = (previous?.generation ?? 0) + 1;
  store.pages.set(name, {
    generation,
    items: [],
    total: null,
    issues: [],
    nextCursor: null,
    status: "loading",
    query: previous?.query ?? "",
  });
  return generation;
}

export function writeCollection(store, name, generation, patch) {
  const current = store.pages.get(name);
  if (!current || current.generation !== generation) return false;
  Object.assign(current, patch, { generation });
  return true;
}

export async function loadSnapshot(store, api) {
  const ticket = ++store.ticket;
  store.pending.set("view", ticket);
  let response;
  try {
    response = await request(api, "GET", "/view");
  } catch (error) {
    if (error?.status === 413 && error.code === "view_too_large") {
      store.mode = "paged";
      store.view = null;
      // Paged, there is no snapshot cursor: events count from the live stream's cursor, or from the first one consumed.
      store.snapshotCursor = store.liveCursor ?? null;
      store.cursor = store.liveCursor ?? null;
      store.snapshotReady = true;
      store.buffer.length = 0;
      store.pending.delete("view");
      return { paged: true };
    }
    throw error;
  }
  if (store.pending.get("view") !== ticket) return { stale: true };
  store.pending.clear();
  store.mode = "snapshot";
  commit(store, "view", response.data, response.meta);
  store.snapshotCursor = response.meta.eventCursor;
  store.cursor = response.meta.eventCursor;
  store.snapshotReady = true;
  if (store.paused) return { paged: false, cursor: store.snapshotCursor };
  store.paused = false;
  await drainBuffer(store, api);
  return { paged: false, cursor: store.snapshotCursor };
}

export async function loadResource(store, api, path, key) {
  const ticket = ++store.ticket;
  store.pending.set(key, ticket);
  const response = await request(api, "GET", path);
  if (store.pending.get(key) !== ticket) return { stale: true };
  store.pending.delete(key);
  commit(store, key, response.data, response.meta);
  return { stale: false, data: response.data };
}

export async function applyEvent(store, api, event) {
  if (!event || event.error) {
    if (event?.error) store.failure = event.error;
    return { ignored: true };
  }
  if (event.name === "stream.ready") {
    store.liveCursor = event.envelope.data?.cursor ?? store.liveCursor;
    store.capabilities = event.envelope.data?.capabilities ?? store.capabilities;
    return { ready: true };
  }
  if (event.name === "stream.reset") return applyReset(store, api);
  // While a batch of deletions runs, what it announces is read once when it ends; messages still arrive as they come.
  if (store.deferViewRefresh && !['message.created', 'message.read', 'unit.unread', 'approval.requested', 'approval.answered'].includes(event.name)) return { deferred: true };
  const data = event.envelope?.data ?? {};
  if (event.name === 'additions.changed') {
    store.additions.report = null;
    await refreshView(store, api);
    return { applied: true };
  }
  if (event.name === 'unit.unread' && data.unitId && Number.isSafeInteger(data.count) && data.count >= 0) {
    const unit = store.indexes.units.get(data.unitId); if (unit) unit.unread = data.count;
    return { applied: true };
  }
  if (['plan.changed', 'run.changed', 'run.log', 'message.read', 'message.created', 'check.changed'].includes(event.name)) {
    if (data.runId) for (const view of store.sessionViews.values()) {
      if (view.session.runId === data.runId) view.workStale = true;
    }
    await refreshView(store, api);
    return { applied: true };
  }
  if (['session.work', 'session.context'].includes(event.name)) {
    const view = store.sessionViews.get(data.sessionId);
    if (view) view[event.name === 'session.work' ? 'workStale' : 'contextStale'] = true;
    return { applied: true };
  }
  if (event.name === 'cluster.changed') {
    const clusters = [];
    let cursor = null;
    do {
      const response = await request(api, 'GET', '/clusters', { query: { limit: 200, ...(cursor ? { cursor } : {}) } });
      clusters.push(...response.data.items); cursor = response.data.nextCursor;
    } while (cursor);
    store.indexes.groups = new Map(clusters.map(cluster => [cluster.id, cluster]));
    return { applied: true };
  }
  const resource = resourceOf(event);
  if (!resource) return { ignored: true };
  const current = currentRevision(store, resource);
  // A unit's revision follows its state file; its session state (live) changes without it, as when a session stops (B21c).
  if (current && resource.revision && current === resource.revision && !resource.liveChanged?.(store)) return { duplicate: true };
  if (resource.conflict && store.drafts.has(resource.resourceId)) {
    store.conflicts.set(resource.resourceId, { revision: resource.revision });
  }
  if (current && resource.revision && current !== resource.revision) {
    return loadResource(store, api, resource.path, resource.key);
  }
  if (resource.invalidate) {
    for (const name of resource.invalidate) invalidateCollection(store, name);
  }
  // Paged, the whole view is never asked for again: the invalidated collections reload instead.
  if (resource.key === "view" && store.mode === "paged") {
    if (resource.invalidate?.includes('canvas')) await loadResource(store, api, '/canvas', 'canvas');
    return { applied: true };
  }
  if (resource.apply) resource.apply(store);
  else if (resource.path) return loadResource(store, api, resource.path, resource.key);
  return { applied: true };
}

export async function acceptStreamEvent(store, api, event) {
  if (!event || event.error) {
    if (event?.error) store.failure = event.error;
    return null;
  }
  if (!store.snapshotReady || store.paused) {
    if (alreadyBuffered(store, event)) return { dropped: true };
    store.buffer.push(event);
    return { buffered: true };
  }
  if (staleReplay(store, event)) return { dropped: true };
  const result = await applyEvent(store, api, event) ?? {};
  result.consume = () => noteConsumed(store, event);
  return result;
}

export async function applyReset(store, api) {
  store.paused = true;
  for (const view of store.sessionViews.values()) { view.workStale = true; view.contextStale = Boolean(view.context); }
  store.pages.clear();
  store.pending.clear();
  store.cursor = null;
  try {
    const snapshot = await loadSnapshot(store, api);
    if (store.mode === "paged") {
      store.failure = null;
      store.paused = false;
      await drainBuffer(store, api);
      return snapshot;
    }
    await Promise.all(openPaths(store).map((path) => request(api, "GET", path).then((response) => {
      if (path === "/settings") store.settings = response.data;
      if (path === "/viewer") store.viewer = response.data;
      if (path.includes("/comments") || path.includes("/attachments") || path.includes("/boards/") || path.includes("/texts/")) {
        const editor = response.data?.id ? response.data : null;
        if (editor) commit(store, `editor:${editor.id}`, editor);
      }
    })));
    store.failure = null;
    store.paused = false;
    await drainBuffer(store, api);
    return snapshot;
  } catch (error) {
    store.failure = error;
    throw error;
  }
}

function openPaths(store) {
  const paths = ["/settings"];
  if (store.capabilities?.includes("viewer.write")) paths.push("/viewer");
  for (const [id, kind] of store.open.editors) {
    paths.push(kind === "void" ? `/void/texts/${encodeURIComponent(id)}` : `/blueprint/boards/${encodeURIComponent(id)}`);
  }
  for (const id of store.open.comments) paths.push(`/editors/${encodeURIComponent(id)}/comments`);
  for (const id of store.open.attachments) paths.push(`/editors/${encodeURIComponent(id)}/attachments`);
  return paths;
}

// A view too large for one answer leaves the store paged; its open collections reload on their own events instead.
async function refreshView(store, api) {
  // A batch of deletions reads the view once when it ends, not after each change it announces.
  if (store.mode === "paged" || store.deferViewRefresh) return;
  try {
    const response = await request(api, "GET", "/view");
    commit(store, "view", response.data, response.meta);
  } catch (error) {
    if (error?.status !== 413 || error.code !== "view_too_large") throw error;
    store.mode = "paged";
    store.view = null;
  }
}

async function drainBuffer(store, api) {
  const events = store.buffer.splice(0);
  const watermark = store.snapshotCursor;
  for (const event of events) {
    if (!event || event.name === "stream.reset") continue;
    if (watermark != null && event.name !== "stream.ready" && !isAfterCursor(event.id, watermark)) continue;
    await applyEvent(store, api, event);
    noteConsumed(store, event);
  }
}

function alreadyBuffered(store, event) {
  if (event.id == null) return false;
  return store.buffer.some((item) => item?.id === event.id && item?.name === event.name);
}

function connectionControl(event) {
  return event?.name === "stream.ready" || event?.name === "stream.reset";
}

function staleReplay(store, event) {
  // Reset and ready share the snapshot cursor, so the mutation cursor must not discard them.
  if (connectionControl(event) || store.cursor == null) return false;
  // An event of a service that started again carries a new service id; its numbers start over and are all new.
  const service = CURSOR.exec(String(event.id ?? ""))?.[1];
  if (service && service !== CURSOR.exec(String(store.cursor))?.[1]) return false;
  return !isAfterCursor(event.id, store.cursor);
}

function noteConsumed(store, event) {
  if (!store.snapshotReady || store.paused || !event?.id) return;
  const next = CURSOR.exec(String(event.id));
  if (!next) return;
  const current = CURSOR.exec(String(store.cursor ?? ""));
  if (!current || current[1] !== next[1] || Number(next[2]) > Number(current[2])) store.cursor = String(event.id);
}

function indexCanvas(store, data) {
  for (const card of data?.cards ?? []) {
    const prior = store.indexes.canvasCards.get(card.id);
    if (prior && prior.revision !== card.revision && store.drafts.has(card.ref)) store.conflicts.set(card.ref, { revision: card.revision });
  }
  for (const card of store.indexes.canvasCards.values()) {
    if (!(data?.cards ?? []).some(next => next.id === card.id) && store.drafts.has(card.ref)) store.conflicts.set(card.ref, { revision: null, deleted: true });
  }
  store.indexes.canvasCards = new Map((data?.cards ?? []).map(card => [card.id, card]));
  store.indexes.canvasGroups = new Map((data?.groups ?? []).map(group => [group.id, group]));
  store.indexes.canvasConnections = new Map((data?.connections ?? []).map(connection => [connection.id, connection]));
}

function indexView(store, data) {
  indexCanvas(store, data?.canvas);
  store.indexes.units.clear();
  store.indexes.chats.clear();
  store.indexes.tasks.clear();
  store.indexes.groups.clear();
  store.indexes.plans.clear(); store.indexes.runs.clear();
  for (const plan of data?.plans ?? []) store.indexes.plans.set(plan.id, plan);
  for (const run of data?.runs ?? []) store.indexes.runs.set(run.id, run);
  for (const group of data?.clusters ?? data?.groups ?? []) store.indexes.groups.set(group.id, group);
  for (const unit of data?.units ?? []) store.indexes.units.set(unit.id, unit);
  for (const chat of data?.chats ?? []) store.indexes.chats.set(chat.id, chat);
  for (const task of data?.tasks ?? []) store.indexes.tasks.set(task.id, task);
}

function commit(store, key, data, meta) {
  if (key === 'canvas') {
    indexCanvas(store, data);
    if (store.view) store.view.canvas = data;
    return;
  }
  if (key === "view") {
    store.view = data;
    store.readAt = meta.readAt;
    indexView(store, data);
    return;
  }
  if (key === "layout") {
    store.layout = data;
    return;
  }
  if (key.startsWith("unit:") && data?.id) store.indexes.units.set(data.id, data);
  if (key.startsWith("chat:") && data?.id) store.indexes.chats.set(data.id, data);
  if (key.startsWith("task:") && data?.id) store.indexes.tasks.set(data.id, data);
  if (key.startsWith("editor:") && data?.id) {
    store.indexes.editors.set(data.id, data);
    if (store.drafts.has(data.id)) store.conflicts.set(data.id, { revision: data.revision ?? null });
  }
}

function currentRevision(store, resource) {
  if (resource.key === "layout") return store.layout?.revision ?? null;
  if (resource.key.startsWith("unit:")) return store.indexes.units.get(resource.id)?.revision ?? null;
  if (resource.key.startsWith("chat:")) return store.indexes.chats.get(resource.id)?.revision ?? null;
  if (resource.key.startsWith("task:")) return store.indexes.tasks.get(resource.id)?.revision ?? null;
  if (resource.key.startsWith("editor:")) return store.indexes.editors.get(resource.id)?.revision ?? null;
  if (resource.key === "settings") return store.settings?.revision ?? null;
  return null;
}

function resourceOf(event) {
  const data = event.envelope?.data ?? {};
  if (event.name === "group.changed" && data.group?.id) {
    return { key: `group:${data.group.id}`, revision: data.group.revision, apply: (store) => {
      store.indexes.groups.set(data.group.id, data.group);
      if (data.group.deleted && store.selected.groupId === data.group.id) {
        store.selected.groupId = null;
        store.selected.chatId = null;
      }
    } };
  }
  if (event.name === "unit.changed" && data.unit?.id) {
    return { key: `unit:${data.unit.id}`, id: data.unit.id, revision: data.unit.revision ?? null, path: `/units/${encodeURIComponent(data.unit.id)}`, apply: (store) => store.indexes.units.set(data.unit.id, data.unit),
      liveChanged: (store) => data.unit.live !== undefined && JSON.stringify(store.indexes.units.get(data.unit.id)?.live ?? null) !== JSON.stringify(data.unit.live) };
  }
  if (event.name === "chat.changed" && data.chat?.id) {
    return { key: `chat:${data.chat.id}`, id: data.chat.id, revision: data.chat.revision ?? null, path: `/chats/${encodeURIComponent(data.chat.id)}`, apply: (store) => store.indexes.chats.set(data.chat.id, data.chat) };
  }
  if (event.name === "task.changed" && data.task?.id) {
    return { key: `task:${data.task.id}`, id: data.task.id, revision: data.task.revision ?? null, path: `/tasks/${encodeURIComponent(data.task.id)}`, apply: (store) => store.indexes.tasks.set(data.task.id, data.task) };
  }
  if (event.name === "layout.changed") {
    return { key: "layout", revision: data.revision ?? null, path: "/layout", apply: (store) => { store.layout = data; } };
  }
  if (event.name === "settings.changed") {
    return { key: "settings", revision: data.revision ?? null, path: "/settings", apply: (store) => { store.settings = data; } };
  }
  if (event.name === "view.changed") {
    return { key: "view", revision: data.revision ?? null, path: "/view", invalidate: data.collections ?? [] };
  }
  if ((event.name === "blueprint.changed" || event.name === "void.changed") && data.resourceId) {
    const path = event.name === "void.changed" ? `/void/texts/${encodeURIComponent(data.resourceId)}` : `/blueprint/boards/${encodeURIComponent(data.resourceId)}`;
    return { key: `editor:${data.resourceId}`, id: data.resourceId, resourceId: data.resourceId, revision: data.revision ?? null, path, conflict: true };
  }
  return null;
}
