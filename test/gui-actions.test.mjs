import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createGuiFixture } from "./gui-fixture.mjs";
import { createApi, createOperation, request } from "../gui/app/api.mjs";
import {
  acknowledgeVisible,
  applyMessageRead,
  createThread,
  incomingMessage,
  loadMessages,
  messageWindow,
  updateNearBottom,
  manageChat,
  openDirectChat,
  openGroupChat,
  openMailbox,
  postMessage,
  retryMessage,
} from "../gui/app/chats.mjs";
import {
  answerApproval,
  canAccept,
  changeTaskStatus,
  connectUnits,
  createUnit,
  revokeGrant,
  startSession,
  stopSession,
  trackAnswer,
  trackSessionRequest,
  undoTask,
} from "../gui/app/actions.mjs";
import { retryOperation } from "../gui/app/api.mjs";
import { runAction } from "../gui/app/components.mjs";
import { createPagedList, reloadList } from "../gui/app/lists.mjs";
import { createStore } from "../gui/app/state.mjs";
import { renderSession } from "../gui/app/inspector.mjs";
import {
  applyRemoteLayout,
  createMap,
  flushLayout,
  keepLocalPosition,
  queueLayoutPatch,
  refreshCurrentLayout,
  retrySavedLayout,
  useIncomingPosition,
} from "../gui/app/map.mjs";

const SERVICE = "11111111-1111-4111-8111-111111111111";

function layout(nodes, revision = "a".repeat(64)) {
  return { layout: { nodes, groups: {} }, revision };
}

function envelope(nodes, revision, id) {
  return { id, envelope: { data: layout(nodes, revision) } };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function untilCalled(calls, count) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (calls.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error("The layout request was not sent.");
}

test("two rapid drags persist the latest coordinate and a remote move survives", async () => {
  const calls = [];
  const map = createMap({
    units: [{ id: "a" }, { id: "b" }],
    saved: layout({ a: { x: 1, y: 1 }, b: { x: 2, y: 2 } }),
  });
  map.persist = true;
  const gate = deferred();
  map.transport = async (operation) => {
    calls.push(operation);
    await gate.promise;
    return { data: layout({ a: operation.body.nodes.a, b: { x: 9, y: 9 } }, "b".repeat(64)) };
  };
  queueLayoutPatch(map, "a", { x: 5, y: 5 });
  queueLayoutPatch(map, "a", { x: 8, y: 8 });
  const saving = flushLayout(map);
  gate.resolve();
  await saving;
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body.nodes.a, { x: 8, y: 8 });
  assert.equal(calls[0].body.nodes.b, undefined);
  assert.deepEqual(map.positions.b, { x: 9, y: 9 });
  assert.deepEqual(map.positions.a, { x: 8, y: 8 });
});

test("an unchanged-base conflict retries once with the latest revision and a new operation", async () => {
  const calls = [];
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  const generation = () => map.pending.get("a")?.generation;
  map.transport = async (operation) => {
    calls.push(operation);
    if (operation.method === "GET") return { data: layout({ a: { x: 1, y: 1 } }, "b".repeat(64)) };
    const patches = calls.filter((item) => item.method === "PATCH").length;
    if (patches === 1) {
      const error = new Error("conflict");
      error.code = "revision_conflict";
      throw error;
    }
    if (patches > 2) throw new Error("retried more than once");
    return { data: layout({ a: operation.body.nodes.a }, "c".repeat(64)) };
  };
  queueLayoutPatch(map, "a", { x: 4, y: 4 });
  const pendingGeneration = generation();
  await flushLayout(map);
  const patches = calls.filter((item) => item.method === "PATCH");
  assert.equal(patches.length, 2);
  assert.equal(patches[0].body.expectedRevision, "a".repeat(64));
  assert.equal(patches[1].body.expectedRevision, "b".repeat(64));
  assert.notEqual(patches[0].id, patches[1].id);
  assert.deepEqual(patches[1].body.nodes.a, { x: 4, y: 4 });
  assert.equal(map.pending.has("a"), false);
  assert.equal(pendingGeneration, 1);
  assert.deepEqual(map.positions.a, { x: 4, y: 4 });
});

test("a newer drag during an in-flight save keeps its generation and is persisted", async () => {
  const calls = [];
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  const gate = deferred();
  map.transport = async (operation) => {
    calls.push(operation);
    if (calls.length === 1) await gate.promise;
    return { data: layout({ a: operation.body.nodes.a }, calls.length === 1 ? "b".repeat(64) : "c".repeat(64)) };
  };
  queueLayoutPatch(map, "a", { x: 5, y: 5 });
  const firstGeneration = map.pending.get("a").generation;
  const saving = flushLayout(map);
  queueLayoutPatch(map, "a", { x: 8, y: 8 });
  const latestGeneration = map.pending.get("a").generation;
  assert.equal(latestGeneration > firstGeneration, true);
  gate.resolve();
  await saving;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].body.nodes.a, { x: 5, y: 5 });
  assert.deepEqual(calls[1].body.nodes.a, { x: 8, y: 8 });
  assert.notEqual(calls[0].id, calls[1].id);
  assert.equal(calls[1].body.expectedRevision, "b".repeat(64));
  assert.equal(map.pending.has("a"), false);
  assert.deepEqual(map.positions.a, { x: 8, y: 8 });
});

test("a newer drag during an unchanged-base conflict is saved with the latest revision", async () => {
  const calls = [];
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  const gate = deferred();
  map.transport = async (operation) => {
    calls.push(operation);
    if (operation.method === "GET") return { data: layout({ a: { x: 1, y: 1 } }, "b".repeat(64)) };
    const patches = calls.filter((item) => item.method === "PATCH");
    if (patches.length === 1) {
      await gate.promise;
      const error = new Error("conflict");
      error.code = "revision_conflict";
      throw error;
    }
    return { data: layout({ a: operation.body.nodes.a }, "c".repeat(64)) };
  };
  queueLayoutPatch(map, "a", { x: 4, y: 4 });
  const saving = flushLayout(map);
  await untilCalled(calls, 1);
  const during = map.pending.get("a").generation;
  queueLayoutPatch(map, "a", { x: 8, y: 8 });
  assert.equal(map.pending.get("a").generation > during, true);
  gate.resolve();
  await saving;
  const patches = calls.filter((item) => item.method === "PATCH");
  assert.equal(patches.length, 2);
  assert.equal(patches[1].body.expectedRevision, "b".repeat(64));
  assert.notEqual(patches[0].id, patches[1].id);
  assert.deepEqual(patches[1].body.nodes.a, { x: 8, y: 8 });
  assert.equal(map.pending.has("a"), false);
  assert.deepEqual(map.positions.a, { x: 8, y: 8 });
});

test("a remote layout event after commit does not restore the older response", async () => {
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  const gate = deferred();
  map.transport = () => gate.promise.then(() => ({ data: layout({ a: { x: 4, y: 4 } }, "b".repeat(64)) }));
  queueLayoutPatch(map, "a", { x: 4, y: 4 });
  const saving = flushLayout(map);
  applyRemoteLayout(map, envelope({ a: { x: 7, y: 7 } }, "d".repeat(64), `${SERVICE}:3`));
  map.transport = async () => ({ data: layout({ a: { x: 7, y: 7 } }, "d".repeat(64)) });
  gate.resolve();
  await saving;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(map.authoritative.layout.nodes.a, { x: 7, y: 7 });
});

test("an event during the reconciliation GET invalidates that response", async () => {
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  const gate = deferred();
  let reads = 0;
  map.transport = (operation) => {
    if (operation.method === "GET") {
      reads += 1;
      return gate.promise.then(() => ({ data: layout({ a: { x: 1, y: 1 } }, "e".repeat(64)) }));
    }
    const error = new Error("conflict");
    error.code = "revision_conflict";
    throw error;
  };
  map.positions.a = { x: 3, y: 3 };
  queueLayoutPatch(map, "a", map.positions.a);
  const saving = flushLayout(map);
  await new Promise((resolve) => setTimeout(resolve, 0));
  applyRemoteLayout(map, envelope({ a: { x: 6, y: 6 } }, "f".repeat(64), `${SERVICE}:4`));
  gate.resolve();
  await saving;
  await refreshCurrentLayout(map);
  assert.equal(reads >= 1, true);
  assert.equal(map.positions.a.x, 3);
});

test("a same-id conflict keeps the local draft or takes the incoming point", async () => {
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  map.transport = (operation) => {
    if (operation.method === "PATCH") {
      const error = new Error("conflict");
      error.code = "revision_conflict";
      throw error;
    }
    return { data: layout({ a: { x: 5, y: 5 } }, "f".repeat(64)) };
  };
  queueLayoutPatch(map, "a", { x: 3, y: 3 });
  await flushLayout(map);
  assert.deepEqual(map.layoutConflict.ids, ["a"]);
  map.transport = async (operation) => ({ data: layout({ a: operation.body.nodes.a }, "f".repeat(64)) });
  await keepLocalPosition(map, "a");
  assert.equal(map.layoutConflict, null);
  assert.deepEqual(map.positions.a, { x: 3, y: 3 });
  queueLayoutPatch(map, "a", { x: 4, y: 4 });
  map.transport = (operation) => {
    if (operation.method === "PATCH") {
      const error = new Error("conflict");
      error.code = "revision_conflict";
      throw error;
    }
    return { data: layout({ a: { x: 9, y: 9 } }, "1".repeat(64)) };
  };
  await flushLayout(map);
  useIncomingPosition(map, "a");
  assert.deepEqual(map.positions.a, { x: 9, y: 9 });
  assert.equal(map.pending.has("a"), false);
});

test("a lost layout response retries the same operation", async () => {
  const map = createMap({ units: [{ id: "a" }], saved: layout({ a: { x: 1, y: 1 } }) });
  const seen = [];
  map.transport = async (operation) => {
    seen.push(operation.id);
    if (seen.length === 1) throw new Error("socket dropped");
    return { data: layout({ a: operation.body.nodes.a }, "b".repeat(64)) };
  };
  queueLayoutPatch(map, "a", { x: 2, y: 2 });
  await flushLayout(map);
  assert.equal(map.retryOperation.method, "PATCH");
  await retrySavedLayout(map);
  assert.equal(seen[0], seen[1]);
  assert.deepEqual(map.authoritative.layout.nodes.a, { x: 2, y: 2 });
});

function apiWith(handler) {
  const location = { origin: "http://127.0.0.1:9", pathname: "/", search: "", hash: "#session=desktop-token" };
  return createApi({
    location,
    history: { replaceState() {} },
    fetch: async (url, options) => {
      const body = options.body ? JSON.parse(options.body) : null;
      const outcome = await handler({ method: options.method, path: decodeURIComponent(new URL(url).pathname), body, headers: options.headers });
      const status = outcome.status ?? 200;
      const payload = status >= 400
        ? { contract: "hivem1nd-gui-v3", error: outcome.error } // Compatibility: stored schemas and wire contracts retain their existing identifiers.
        : {
          contract: "hivem1nd-gui-v3", // Compatibility: stored schemas and wire contracts retain their existing identifiers.
          data: outcome.data ?? null,
          meta: { requestId: "req", readAt: "2026-10-10T12:00:00.000Z", eventCursor: "0", sync: "local" },
        };
      return new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
    },
  });
}

test("a connection makes the target report to the source and keeps each result", async () => {
  const calls = [];
  const api = apiWith(async (call) => {
    calls.push(call);
    if (call.path.endsWith("/root:master/lead")) return { status: 422, data: null };
    if (call.path.endsWith("/project:shop:executor-shop/lead")) {
      return { data: { id: "project:shop:executor-shop", leadId: "env:web:overlord-web" } };
    }
    return { data: { id: "root:adjutant", leadId: "root:overseer" } };
  });
  const source = { id: "root:overseer", unit: "overseer", revision: "a".repeat(64) };
  const results = await connectUnits(api, source, [
    { id: "root:adjutant", unit: "adjutant", revision: "b".repeat(64) },
    { id: "root:master", unit: "master", role: "master", revision: "c".repeat(64) },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.leadId, "root:overseer");
  assert.equal(calls[0].body.confirmed, true);
  assert.equal(results[0].data.leadId, "root:overseer");
  assert.equal(results[1].error.code, "invalid_lead");
});

test("creating a unit names an unavailable machine before any success", async () => {
  const api = apiWith(async () => ({
    status: 409,
    error: { code: "machine_unavailable", message: "The machine is unavailable.", details: { machine: "OFFLINE" } },
  }));
  await assert.rejects(createUnit(api, {
    unit: "executor-shop", role: "executor", scope: { kind: "project", name: "shop" }, machine: "OFFLINE",
  }), (error) => error.code === "machine_unavailable" && error.details.machine === "OFFLINE");
});

test("a session stays queued until the request says otherwise and stop stays stopping", async () => {
  const api = apiWith(async (call) => {
    if (call.path.endsWith("/session")) return { status: 202, data: { requestId: "req-1", state: "queued" } };
    if (call.path.includes("/session-requests/")) return { data: { requestId: "req-1", state: "failed", error: { code: "launch_ambiguous" } } };
    return { status: 202, data: { sessionId: "ses-1", state: "stopping" } };
  });
  const started = await startSession(api, { id: "root:overseer", revision: "a".repeat(64) }, "cursor", "Look at the map");
  assert.equal(started.data.state, "queued");
  const tracked = await trackSessionRequest(api, "req-1");
  assert.equal(tracked.data.state, "failed");
  const stopped = await stopSession(api, "ses-1");
  assert.equal(stopped.data.state, "stopping");
});

test('retained task mode and identity survive an unconfirmed start without a different launch payload', async () => {
  const bodies = [];
  const api = apiWith(async (call) => { bodies.push(call.body); return { status: 202, data: { requestId: 'same-start', state: 'queued' } }; });
  const unit = { id: 'project:shop:executor-shop', revision: 'a'.repeat(64) };
  const operation = createOperation({ method: 'POST', path: '/units/:unitId/session', params: { unitId: unit.id }, body: { client: 'codex', model: 'caller-model', effort: 'low', runsIn: { client: 'codex' }, prompt: 'Deliver task 029', runMode: 'task', taskId: 'project:shop:029', expectedRevision: unit.revision } });
  const started = await startSession(api, unit, 'codex', 'Deliver task 029', operation, { runMode: 'task', taskId: 'project:shop:029' });
  await startSession(api, unit, 'cursor', 'Different text', started.operation, { runMode: 'chat' });
  assert.deepEqual(bodies[0], { prompt: 'Deliver task 029', runMode: 'task', taskId: 'project:shop:029', expectedRevision: unit.revision });
  assert.equal(started.operation.id, operation.id);
  assert.deepEqual(bodies[1], bodies[0]);
  for (const field of ['client', 'model', 'effort', 'runsIn']) assert.equal(Object.hasOwn(bodies[0], field), false);
  await startSession(api, unit, 'cursor', 'Use the saved runtime', null, { runMode: 'chat' });
  assert.deepEqual(bodies[2], { prompt: 'Use the saved runtime', runMode: 'chat', taskId: null, expectedRevision: unit.revision });
  for (const field of ['client', 'model', 'effort', 'runsIn']) assert.equal(Object.hasOwn(bodies[2], field), false);
});

test("the fixture keeps connection direction, refuses an unavailable machine, and queues a stop", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const before = await call(fixture, "GET", "/api/v1/units?limit=200");
  const unavailable = await call(fixture, "POST", "/api/v1/units", {
    unit: "executor-offline", role: "executor", scope: { kind: "project", name: "shop" }, machine: "OFFLINE", leadId: null, job: null, model: null,
  });
  assert.equal(unavailable.status, 409);
  assert.equal(unavailable.body.error.code, "machine_unavailable");
  assert.equal(unavailable.body.error.details.machine, "OFFLINE");
  const after = await call(fixture, "GET", "/api/v1/units?limit=200");
  assert.equal(after.body.data.items.length, before.body.data.items.length);
  const created = await call(fixture, "POST", "/api/v1/units", {
    unit: "executor-new", role: "executor", scope: { kind: "project", name: "shop" }, machine: "DESKTOP", leadId: null, job: null, model: null,
  });
  assert.equal(created.status, 201);
  const overseer = before.body.data.items.find((unit) => unit.id === "root:overseer");
  const adjutant = before.body.data.items.find((unit) => unit.id === "root:adjutant");
  const connected = await call(fixture, "PUT", "/api/v1/units/root%3Aadjutant/lead", {
    leadId: "root:overseer", confirmed: true, expectedRevision: adjutant.revision,
  });
  assert.equal(connected.status, 200);
  assert.equal(connected.body.data.leadId, "root:overseer");
  assert.notEqual(connected.body.data.id, overseer.id);
  const started = await call(fixture, "POST", "/api/v1/units/root%3Aoverseer/session", {
    prompt: null, expectedRevision: overseer.revision,
  });
  assert.equal(started.status, 202);
  assert.equal(started.body.data.state, "queued");
  const tracked = await call(fixture, "GET", `/api/v1/session-requests/${started.body.data.requestId}`);
  assert.equal(tracked.body.data.state, "queued");
  await fixture.control.setSession(started.body.data.requestId, "failed", "launch_ambiguous");
  const failed = await call(fixture, "GET", `/api/v1/session-requests/${started.body.data.requestId}`);
  assert.equal(failed.body.data.state, "failed");
  assert.equal(failed.body.data.error.code, "launch_ambiguous");
  const stopping = await call(fixture, "POST", "/api/v1/sessions/20c58b80-4d93-88cd-83b3-39d78f1d9d5d/stop", { confirmed: true });
  assert.equal(stopping.status, 202);
  assert.equal(stopping.body.data.state, "stopping");
  const remote = await call(fixture, "POST", "/api/v1/sessions/30c58b80-4d93-48cd-83b3-39d78f1d9d5d/stop", { confirmed: true });
  assert.equal(remote.status, 409);
  assert.equal(remote.body.error.code, "remote_session");
});

test("direct chats are reused, groups stay distinct, and unlisting keeps history", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const first = await openDirectChat(api, ["project:shop:executor-shop"]);
  const second = await openDirectChat(api, ["project:shop:executor-shop"]);
  assert.equal(first.data.id, second.data.id);
  assert.equal(second.status, 200);
  const left = await openGroupChat(api, ["project:shop:executor-shop", "env:web:overlord-web"]);
  const right = await openGroupChat(api, ["project:shop:executor-shop", "env:web:overlord-web"]);
  assert.equal(left.data.kind, "group");
  assert.equal(left.data.members.includes("root:master"), true);
  assert.notEqual(left.data.id, right.data.id);
  const hidden = await manageChat(api, left.data, { listed: false });
  assert.equal(hidden.data.listed, false);
  const thread = createThread(hidden.data);
  await loadMessages(api, thread);
  const before = thread.messages.map((message) => message.id);
  const listed = await request(api, "GET", "/chats");
  assert.equal(listed.data.items.some((chat) => chat.id === left.data.id), false);
  const retained = await request(api, "GET", "/chats", { query: { listed: "false" } });
  assert.equal(retained.data.items.some((chat) => chat.id === left.data.id), true);
  const reopened = await manageChat(api, hidden.data, { listed: true });
  const again = createThread(reopened.data);
  await loadMessages(api, again);
  assert.deepEqual(again.messages.map((message) => message.id), before);
});

test("a group post reaches every other member and a failed notice stays visible", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const opened = await openGroupChat(api, ["project:shop:executor-shop", "root:adjutant"]);
  fixture.control.setNoticeFailure("root:adjutant");
  const thread = createThread(opened.data);
  const posted = await postMessage(api, thread, { body: "All members can read this.", subject: "Release", priority: "normal" });
  assert.equal(posted.data.notifications.length, opened.data.members.length - 1);
  assert.equal(posted.data.notifications.find((item) => item.unitId === "root:adjutant").state, "failed");
  assert.equal(posted.data.notifications.find((item) => item.unitId === "project:shop:executor-shop").state, "pending");
  assert.equal(thread.composer, "");
  await loadMessages(api, thread);
  assert.equal(thread.messages.some((message) => message.body === "All members can read this."), true);
});

test("older pages prepend once and a late message stays unread until it is visible", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const opened = await openGroupChat(api, ["root:executive"]);
  await fixture.control.seedMessages(opened.data.id, 400);
  const thread = createThread(opened.data);
  await loadMessages(api, thread);
  assert.equal(thread.messages.length, 50);
  const anchor = thread.messages[0].id;
  await loadMessages(api, thread, true);
  assert.equal(thread.anchorId, anchor);
  assert.equal(thread.messages[50].id, anchor);
  assert.equal(new Set(thread.messages.map((message) => message.id)).size, thread.messages.length);
  const late = { id: "late-message", timestamp: "2026-10-10T11:00:00.000Z", body: "older", read: false };
  incomingMessage(thread, late);
  thread.visibleIds = new Set([thread.messages.at(-1).id]);
  assert.equal(acknowledgeVisible(thread).includes(late.id), false);
  thread.visibleIds.add(late.id);
  assert.equal(acknowledgeVisible(thread).includes(late.id), true);
  const host = { scrollHeight: 1000, scrollTop: 1000 - 640 - 24, clientHeight: 640 };
  assert.equal(updateNearBottom(thread, host), true);
  host.scrollTop -= 1;
  assert.equal(updateNearBottom(thread, host), false);
  const many = Array.from({ length: 1200 }, (_, index) => ({ id: `m${index}`, body: "x" }));
  const windowed = messageWindow(many, { nearBottom: true });
  assert.equal(windowed.items.length, 40);
  assert.equal(windowed.items[0].id, "m1160");
  const anchored = messageWindow(many, { nearBottom: false, anchorId: "m10" });
  assert.equal(anchored.items[0].id, "m10");
  assert.equal(anchored.items.length, 40);
  assert.equal(applyMessageRead(thread, { chatId: thread.chat.id, readerId: "project:shop:executor-shop", messageIds: [late.id] }), false);
  assert.equal(late.read, false);
  assert.equal(applyMessageRead(thread, { chatId: thread.chat.id, readerId: "root:master", messageIds: [late.id], unread: 0 }), true);
  assert.equal(late.read, true);
});

test("a lost chat post retries the retained message and a rate limit leaves the next draft independent", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const opened = await openDirectChat(api, ["root:adjutant"]);
  const thread = createThread(opened.data);
  fixture.control.setFault({ method: "POST", path: `/api/v1/chats/${opened.data.id}/messages`, dropAfterCommit: true });
  await assert.rejects(postMessage(api, thread, { body: "Keep this draft" }));
  assert.equal(thread.composer, "");
  const operation = [...thread.pendingSends.values()][0].operation;
  thread.composer = "A new draft";
  await retryMessage(api, thread);
  assert.equal(thread.composer, "A new draft");
  assert.equal(thread.messages[0].body, "Keep this draft");
  assert.equal(operation.id, thread.messages[0] && operation.id);
  const limited = createThread(opened.data);
  const slowing = apiWith(async () => ({ status: 429, error: { code: "rate_limited", message: "Slow down." } }));
  await assert.rejects(postMessage(slowing, limited, { body: "Still typing" }));
  assert.equal(limited.composer, "");
  assert.equal([...limited.pendingSends.values()][0].operation.body.body, "Still typing");
  const mailbox = await openMailbox(api, "project:blog:executor-shop", "all");
  assert.equal(mailbox.status, 200);
});

test("a chat send keeps an optimistic row until the same operation settles", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const api = apiWith(async () => {
    await gate;
    return { data: { message: { id: "m1", body: "hello", timestamp: "2026-10-10T12:00:00.000Z" }, notifications: [] } };
  });
  const thread = createThread({ id: "chat-1" });
  const pending = postMessage(api, thread, { body: "hello" });
  const entry = [...thread.pendingSends.values()][0];
  assert.equal(entry.promise, pending);
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.messages[0].pending, true);
  assert.equal(thread.messages[0].body, "hello");
  assert.equal(thread.messages[0].operationId, entry.operation.id);
  const again = retryMessage(api, thread, entry.operation.id);
  assert.equal(again, pending);
  assert.equal(thread.messages.length, 1);
  release();
  await pending;
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.messages[0].id, "m1");
  assert.equal(thread.pendingSends.size, 0);
});

test("a busy session and a tracked action show progress before settlement", async () => {
  const document = miniDocument();
  const block = renderSession(document, { id: "session-1", state: "running", activity: "busy" }, (key) => key);
  const marks = walk(block).filter((node) => node.attrs?.["aria-busy"] === "true");
  assert.equal(marks.length, 1);
  assert.equal(marks[0].attrs["data-session-activity"], "busy");

  const bucket = new Map();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const seen = [];
  const task = runAction(bucket, "settings", {
    label: "Saving the setting.",
    render(record) { seen.push(record.phase); },
    work: () => gate,
  });
  assert.deepEqual(seen, ["pending"]);
  assert.equal(runAction(bucket, "settings", { label: "Saving the setting.", work: () => "other" }), task);
  assert.equal(seen.length, 1);
  release("saved");
  assert.equal(await task, "saved");
  assert.equal(bucket.get("settings").phase, "success");

  const failing = new Map();
  await assert.rejects(runAction(failing, "send", {
    label: "Sending.",
    work: () => { throw Object.assign(new Error("offline"), { code: "offline" }); },
  }), (error) => error.code === "offline");
  assert.equal(failing.get("send").phase, "error");
  assert.equal(failing.get("send").operation, null);
});

function miniDocument() {
  function make(tag) {
    return {
      tag,
      children: [],
      attrs: {},
      className: "",
      textContent: "",
      setAttribute(key, value) { this.attrs[key] = String(value); },
      getAttribute(key) { return this.attrs[key] ?? null; },
      append(...items) {
        for (const item of items) if (item != null && item !== false) this.children.push(item);
      },
      addEventListener() {},
      removeAttribute(key) { delete this.attrs[key]; },
    };
  }
  return { createElement: make, createElementNS: make, createTextNode(text) { return { text }; } };
}

function walk(node, found = []) {
  found.push(node);
  for (const child of node.children ?? []) walk(child, found);
  return found;
}

test("a second submit has its own key and settles without clearing the next draft", async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const calls = [];
  const api = apiWith(async (call) => {
    calls.push(call);
    await gate;
    return { data: { message: { id: call.body.body, body: call.body.body, timestamp: "2026-10-10T12:00:00.000Z" }, notifications: [] } };
  });
  const thread = createThread({ id: "chat-1" });
  const first = postMessage(api, thread, { body: "one" });
  const second = postMessage(api, thread, { body: "two" });
  assert.notEqual(first, second);
  assert.equal(thread.pendingSends.size, 2);
  assert.notEqual(calls[0].headers["Idempotency-Key"], calls[1].headers["Idempotency-Key"]);
  thread.composer = "Still typing";
  release();
  await Promise.all([first, second]);
  assert.equal(thread.messages.length, 2);
  assert.deepEqual(new Set(thread.messages.map((message) => message.body)), new Set(["one", "two"]));
  assert.equal(thread.composer, "Still typing");
  assert.equal(thread.pendingSends.size, 0);
});

test("consecutive Retry joins the failed operation and a late receipt merges one row without clearing a newer draft", async () => {
  const calls = [];
  const gate = deferred();
  const api = apiWith(async (call) => {
    calls.push(call);
    if (calls.length === 1) throw new Error("Response lost");
    await gate.promise;
    return { data: { message: { id: "committed", body: call.body.body, delivery: { state: "stored", deliveredAt: null, readAt: null } }, notifications: [] } };
  });
  const thread = createThread({ id: "chat-1", members: ["root:master", "root:adjutant"] });
  await assert.rejects(postMessage(api, thread, { body: "Original text", subject: "Original subject" }));
  const operationId = thread.messages[0].operationId;
  thread.composer = "Keep typing";
  const first = retryMessage(api, thread, operationId);
  const second = retryMessage(api, thread, operationId);
  assert.equal(first, second);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, calls[0].body);
  assert.equal(calls[1].headers["Idempotency-Key"], calls[0].headers["Idempotency-Key"]);
  const deliveredAt = "2026-10-13T12:00:00.000Z";
  incomingMessage(thread, { id: "committed", operationId, fromId: "root:master", body: "Original text", delivery: { state: "read", deliveredAt, readAt: deliveredAt } });
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.pendingSends.size, 0);
  gate.resolve();
  await first;
  assert.equal(thread.messages.length, 1);
  assert.equal(thread.messages[0].delivery.state, "read");
  assert.equal(thread.composer, "Keep typing");
  assert.equal(thread.error, null);
});

test("the author's viewport read and an incoming reply never fabricate recipient Read", () => {
  const thread = createThread({ id: "chat-1", members: ["root:master", "root:adjutant"] });
  const own = { id: "own", fromId: "root:master", delivery: { state: "delivered", deliveredAt: "2026-10-13T12:00:00.000Z", readAt: null } };
  incomingMessage(thread, own);
  applyMessageRead(thread, { chatId: "chat-1", readerId: "root:master", messageIds: ["own"], unread: 0 });
  incomingMessage(thread, { id: "reply", fromId: "root:adjutant", replyTo: "own", body: "Reply" });
  assert.equal(own.read, true);
  assert.equal(own.delivery.state, "delivered");
  applyMessageRead(thread, { chatId: "chat-1", readerId: "root:adjutant", messageIds: ["own"], unread: 9, deliveries: [{ messageId: "own", delivery: { ...own.delivery, state: "read", readAt: "2026-10-13T12:01:00.000Z" } }] });
  assert.equal(own.delivery.state, "read");
  assert.equal(thread.unread, 0);
});

test("accept omits a null note and send back keeps its note", async (context) => {
  const calls = [];
  const mock = apiWith(async (call) => {
    calls.push(call.body);
    return { data: { task: { id: "task-1", status: call.body.status, revision: "b".repeat(64) }, changeId: "change-1" } };
  });
  await changeTaskStatus(mock, { id: "task-1", revision: "a".repeat(64) }, "done", null);
  await changeTaskStatus(mock, { id: "task-1", revision: "a".repeat(64) }, "done", undefined);
  await changeTaskStatus(mock, { id: "task-1", revision: "a".repeat(64) }, "open", "Needs another pass");
  assert.equal(Object.hasOwn(calls[0], "note"), false);
  assert.equal(Object.hasOwn(calls[1], "note"), false);
  assert.equal(calls[2].note, "Needs another pass");

  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const tasks = await request(api, "GET", "/tasks", { query: { status: "open,review,done,closed", limit: "50" } });
  const ready = tasks.data.items.find((task) => task.id === "project:shop:029");
  const gated = tasks.data.items.find((task) => task.id === "project:shop:030");
  const rejected = await call(fixture, "POST", "/api/v1/tasks/project%3Ashop%3A029/status", {
    status: "done", note: null, expectedRevision: ready.revision,
  });
  assert.equal(rejected.status, 422);
  const rejectedNumber = await call(fixture, "POST", "/api/v1/tasks/project%3Ashop%3A029/status", {
    status: "done", note: 1, expectedRevision: ready.revision,
  });
  assert.equal(rejectedNumber.status, 422);
  const accepted = await changeTaskStatus(api, ready, "done");
  const undone = await undoTask(api, accepted.data.task);
  const returned = await changeTaskStatus(api, undone.data.task, "open", "Needs another pass");
  assert.equal(returned.data.task.status, "open");
  const noted = await request(api, "GET", "/tasks/project%3Ashop%3A029");
  assert.equal(noted.data.report.includes("Needs another pass"), true);
  assert.equal(gated.status, "review");
});

test("review, undo, and queued approval outcomes stay distinct", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const tasks = await request(api, "GET", "/tasks", { query: { status: "open,review,done,closed", limit: "50" } });
  const ready = tasks.data.items.find((task) => task.id === "project:shop:029");
  const gated = tasks.data.items.find((task) => task.id === "project:shop:030");
  assert.equal(canAccept(gated), false);
  assert.equal(canAccept(ready), true);
  await assert.rejects(changeTaskStatus(api, gated, "done"), (error) => error.code === "review_not_ready");
  await assert.rejects(changeTaskStatus(api, ready, "open", " "), (error) => error.code === "note_required");
  const accepted = await changeTaskStatus(api, ready, "done");
  assert.equal(accepted.data.task.status, "done");
  const undone = await undoTask(api, accepted.data.task);
  assert.equal(undone.data.task.status, "review");
  await fixture.control.editTask("project:shop:029", "External edit");
  const current = await request(api, "GET", "/tasks/project%3Ashop%3A029");
  await assert.rejects(undoTask(api, undone.data.task), (error) => error.code === "undo_conflict");
  assert.equal(current.data.status, "review");
  const pending = await request(api, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ecf");
  const queued = await answerApproval(api, pending.data, "approve");
  assert.equal(queued.status, 202);
  assert.equal((await trackAnswer(api, pending.data.id, queued.data.answerId)).data.state, "queued");
  await fixture.control.settleAnswer(queued.data.answerId, "rejected");
  assert.equal((await trackAnswer(api, pending.data.id, queued.data.answerId)).data.state, "rejected");
  const denied = await request(api, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ec3");
  await assert.rejects(answerApproval(api, denied.data, "approve-always"), (error) => error.code === "always_unavailable");
  const unit = await request(api, "GET", "/units/project%3Ashop%3Aexecutor-shop");
  const grantId = unit.data.approvalGrants[0].id;
  const revocation = await revokeGrant(api, unit.data, grantId);
  assert.equal(revocation.data.state, "pending");
  const again = await retryOperation(api, revocation.operation);
  assert.equal(again.data.requestId, revocation.data.requestId);
  const expiredApi = fixtureApi(fixture);
  const expired = await request(expiredApi, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ec4");
  await assert.rejects(answerApproval(expiredApi, expired.data, "deny"), (error) => error.code === "approval_expired");
  assert.equal(expiredApi.token !== null, true);
  const desktopReturn = await changeTaskStatus(api, gated, "open", "Desktop send back");
  assert.equal(desktopReturn.data.task.status, "open");
});

test("a reload keeps the previous rows and a failed action keeps its operation", async () => {
  const store = createStore();
  const list = createPagedList({ api: {}, store, name: "units", route: "/units" });
  list.items = [{ id: "kept", unit: "kept" }];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  list.request = () => gate.then(() => ({ data: { items: [{ id: "next", unit: "next" }], total: 1 } }));
  const pending = reloadList(list);
  assert.equal(list.status, "loading");
  assert.equal(list.items[0].id, "kept");
  release();
  await pending;
  assert.equal(list.items[0].id, "next");
  assert.equal(list.status, "ready");

  const bucket = new Map();
  const operation = { id: "op-1", method: "POST", path: "/units", body: { unit: "a" } };
  const ids = [];
  const run = () => runAction(bucket, "create", {
    label: "Working.",
    render() {},
    work: async (record) => {
      const current = record.operation ?? operation;
      ids.push(current.id);
      const error = new Error("down");
      error.operation = current;
      throw error;
    },
  });
  await assert.rejects(run(), (error) => error.message === "down");
  assert.equal(bucket.get("create").operation.id, "op-1");
  await assert.rejects(run(), (error) => error.message === "down");
  assert.deepEqual(ids, ["op-1", "op-1"]);
});

function fixtureApi(fixture) {
  const desktop = new URL(fixture.desktopUrl);
  return createApi({
    location: { origin: desktop.origin, pathname: desktop.pathname, search: desktop.search, hash: desktop.hash },
    history: { replaceState() {} },
    fetch: globalThis.fetch.bind(globalThis),
  });
}

async function call(fixture, method, route, body) {
  const response = await fetch(`${fixture.origin}${route}`, {
    method,
    headers: {
      ...fixture.headers,
      ...(body === undefined ? {} : { "Content-Type": "application/json", "Idempotency-Key": randomUUID() }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

// ---- B08: a permission request is a card in the conversation.

const permissionNodes = card => { const found = []; const walk = node => { found.push(node); for (const child of node.children ?? []) if (child?.nodeType) walk(child); }; walk(card); return found; };
const permissionBy = (card, name, value) => permissionNodes(card).filter(node => (name === "class" ? node.className : node.attributes?.[name]) === value);
const permissionAsk = extra => ({ id: "ask", state: "pending", action: "process.run", display: "npm run build", alwaysAllowed: true, revision: "r", ...extra });

test("B08 a permission request is a card: what is asked, Deny and Approve, and the Always box only when the grant is allowed", async () => {
  const { document } = await import("./add-dom-fixture.mjs");
  const { renderApproval } = await import("../gui/app/inspector.mjs");
  const { text } = await import("../gui/app/i18n.mjs");
  const { sessionText } = await import("../gui/app/session-copy.mjs");
  for (const language of ["en", "es"]) {
    const t = (key) => text(language, key), decisions = [];
    const card = renderApproval(document, permissionAsk(), t, (item, decision) => decisions.push([item.id, decision]), false, true, null, { language });
    assert.equal(permissionBy(card, "class", "o-perm-t")[0].textContent, t("permissionRunCommand"));
    assert.equal(permissionBy(card, "class", "o-code")[0].textContent, "npm run build");
    assert.equal(card.attributes["data-approval"], "ask"); assert.equal(card.attributes["data-approval-state"], "pending");
    assert.deepEqual(permissionNodes(card).filter((node) => node.tagName === "BUTTON").map((node) => node.attributes["data-action"]), ["deny", "approve-always", "approve"]);
    // Board 5-1a: Always is a button between Deny and Approve; the checkbox is gone.
    const always = permissionBy(card, "data-action", "approve-always")[0];
    assert.equal(always.attributes.role, undefined); assert.equal(always.attributes["aria-checked"], undefined); assert.equal(always.textContent, sessionText(language, "always"));
    permissionBy(card, "data-action", "approve")[0].listeners.click();
    permissionBy(card, "data-action", "deny")[0].listeners.click();
    always.listeners.click();
    assert.deepEqual(decisions, [["ask", "approve"], ["ask", "deny"], ["ask", "approve-always"]]);
    const single = renderApproval(document, permissionAsk({ alwaysAllowed: false }), t, () => {});
    assert.deepEqual(permissionNodes(single).filter((node) => node.tagName === "BUTTON").map((node) => node.attributes["data-action"]), ["deny", "approve"]);
    const phone = renderApproval(document, permissionAsk(), t, () => {}, false, false);
    assert.deepEqual(permissionNodes(phone).filter((node) => node.tagName === "BUTTON").map((node) => node.attributes["data-action"]), ["deny", "approve"]);
    assert.equal(permissionBy(phone, "data-computer-required", "true")[0].textContent, t("phoneComputerRequired"));
  }
});

test("B08 a permission card names each kind of ask, and an expired, answered or queued one says so and offers no button", async () => {
  const { document } = await import("./add-dom-fixture.mjs");
  const { renderApproval } = await import("../gui/app/inspector.mjs");
  const { text } = await import("../gui/app/i18n.mjs");
  for (const language of ["en", "es"]) {
    const t = (key) => text(language, key);
    const titles = Object.entries({ "process.run": "permissionRunCommand", "file.write": "permissionWrite", "network.request": "permissionNetwork", "git.commit": "permissionCommit", "git.push": "permissionPush", "plan.message.extend": "permissionExtend", unknown: "permissionAsk" });
    for (const [action, key] of titles) assert.equal(permissionBy(renderApproval(document, permissionAsk({ action }), t, () => {}), "class", "o-perm-t")[0].textContent, t(key), action);
    const session = renderApproval(document, permissionAsk({ action: "session.open", pattern: { client: "codex", machine: "DESKTOP" }, display: undefined, alwaysAllowed: false }), t, () => {});
    assert.equal(permissionBy(session, "class", "o-perm-t")[0].textContent, t("permissionSession")); assert.equal(permissionBy(session, "class", "o-code")[0].textContent, "codex CLI · DESKTOP");
    for (const [state, key] of [["expired", "approvalExpired"], ["approved", "approved"], ["denied", "denied"], ["answering", "answerQueued"]]) {
      const card = renderApproval(document, permissionAsk({ state }), t, () => assert.fail("An answered request offers no action."));
      assert.equal(card.attributes["data-approval-state"], state);
      assert.equal(permissionBy(card, "data-approval-status", state)[0].textContent, t(key));
      assert.equal(permissionNodes(card).filter((node) => node.tagName === "BUTTON").length, 0, state);
    }
    const busy = renderApproval(document, permissionAsk(), t, () => {}, true);
    assert.equal(permissionBy(busy, "data-approval-progress", "ask").length, 1);
  }
});

test("B08 Deny, Approve and Approve always are the three answers of the existing route; Always is refused when the request does not allow it", async (context) => {
  const fixture = await createGuiFixture();
  context.after(() => fixture.close());
  const api = fixtureApi(fixture);
  const pending = (await request(api, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ecf")).data;
  assert.equal(pending.alwaysAllowed, true);
  const denied = await answerApproval(api, pending, "deny");
  assert.equal(denied.status, 202); assert.equal(denied.operation.body.decision, "deny"); assert.equal(denied.operation.body.expectedRevision, pending.revision);
  await fixture.control.settleAnswer(denied.data.answerId, "applied");
  assert.equal((await request(api, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ecf")).data.state, "denied");
  const again = await createGuiFixture();
  context.after(() => again.close());
  const second = fixtureApi(again), fresh = (await request(second, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ecf")).data;
  const always = await answerApproval(second, fresh, "approve-always");
  assert.equal(always.status, 202); assert.equal(always.operation.body.decision, "approve-always");
  await assert.rejects(answerApproval(second, { ...fresh, alwaysAllowed: false }, "approve-always"), (error) => error.code === "always_unavailable");
  const expired = (await request(second, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ec4")).data;
  assert.equal(expired.state, "expired");
  await assert.rejects(answerApproval(second, expired, "approve"), (error) => error.code === "approval_expired");
});

// ---- B10: the canvas operations. Each one is a single request built from the revisions the canvas holds, and a retry is the same request.
import * as canvasActions from "../gui/app/actions.mjs";

function recordingApi(handler = () => ({ id: "made" })) {
  const calls = [];
  const api = createApi({ location: { origin: "http://127.0.0.1", hash: "" }, fetch: async (url, init = {}) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    const call = { method: init.method ?? "GET", path, body: init.body ? JSON.parse(init.body) : undefined, key: init.headers?.["Idempotency-Key"] ?? null };
    calls.push(call);
    const outcome = await handler(call, calls.length);
    if (outcome instanceof Response) return outcome;
    return new Response(JSON.stringify({ contract: "hivem1nd-gui-v3", data: outcome, meta: { requestId: "fixture", readAt: "2026-11-11T10:00:00.000Z", eventCursor: "fixture:1", sync: "local" } }),
      { status: call.method === "POST" ? 201 : 200, headers: { "content-type": "application/json" } });
  } });
  api.token = "fixture";
  return { api, calls };
}

test("canvas card, group and connection operations name their route, their body and the revision they were read at", async () => {
  const { api, calls } = recordingApi();
  const note = { id: "note:n1", recordId: "n1", revision: "note-r3" }, group = { id: "g1", revision: "group-r2" };
  await canvasActions.createCanvasCard(api, { kind: "note", title: "Note", text: "Hello", position: { x: 1, y: 2 }, expectedLayoutRevision: "layout-r1", ignored: "never sent" });
  await canvasActions.createCanvasCard(api, { kind: "repository", resourceId: "shop" });
  await canvasActions.patchCanvasNote(api, note, { text: "Changed", ignored: true });
  await canvasActions.removeCanvasCard(api, note, "layout-r2");
  await canvasActions.createCanvasGroup(api, { title: "Team", members: ["agent:root:a", "note:n1"], position: { x: 5, y: 6 }, expectedLayoutRevision: "layout-r3" });
  await canvasActions.moveCanvasGroup(api, group, { x: 12.5, y: -4 }, "layout-r4");
  await canvasActions.renameCanvasGroup(api, group, "Renamed");
  await canvasActions.removeCanvasGroup(api, group, null);
  await canvasActions.createCanvasConnection(api, { from: "agent:root:a", to: "repository:r1", kind: "works-in", expectedRevision: "unit-r1", expectedClusterRevision: "cluster-r1", confirmed: true, extra: 1 });
  await canvasActions.removeCanvasConnection(api, { id: "w1", revision: "wire-r1" });
  await canvasActions.removeCanvasConnection(api, { id: "w2", revision: "wire-r2" }, { expectedRevision: "attachments-r9", confirmed: true });
  assert.deepEqual(calls.map(call => [call.method, call.path, call.body]), [
    ["POST", "/canvas/cards", { kind: "note", title: "Note", text: "Hello", position: { x: 1, y: 2 }, expectedLayoutRevision: "layout-r1" }],
    ["POST", "/canvas/cards", { kind: "repository", resourceId: "shop" }],
    ["PATCH", "/canvas/cards/n1", { expectedRevision: "note-r3", text: "Changed" }],
    ["DELETE", "/canvas/cards/n1", { expectedRevision: "note-r3", expectedLayoutRevision: "layout-r2" }],
    ["POST", "/canvas/groups", { title: "Team", members: ["agent:root:a", "note:n1"], position: { x: 5, y: 6 }, expectedLayoutRevision: "layout-r3" }],
    ["PATCH", "/canvas/groups/g1", { move: { x: 12.5, y: -4 }, expectedRevision: "group-r2", expectedLayoutRevision: "layout-r4" }],
    ["PATCH", "/canvas/groups/g1", { title: "Renamed", expectedRevision: "group-r2" }],
    ["DELETE", "/canvas/groups/g1", { expectedRevision: "group-r2", expectedLayoutRevision: null }],
    ["POST", "/canvas/connections", { from: "agent:root:a", to: "repository:r1", kind: "works-in", expectedRevision: "unit-r1", expectedClusterRevision: "cluster-r1", confirmed: true }],
    ["DELETE", "/canvas/connections/w1", { expectedRevision: "wire-r1" }],
    ["DELETE", "/canvas/connections/w2", { expectedRevision: "attachments-r9", confirmed: true }],
  ]);
  assert.equal(new Set(calls.map(call => call.key)).size, calls.length, "every operation has a key of its own");
});

test("a board is deleted with the revisions of its document, comments, attachments and library, and a board context reads its attachments first", async () => {
  const { api, calls } = recordingApi(call => call.method === "GET" ? { attached: [], revision: "attachments-r4" } : { changeId: "undo-1" });
  assert.equal(await canvasActions.boardAttachmentsRevision(api, "board-1"), "attachments-r4");
  const result = await canvasActions.deleteBoard(api, "board-1", { revision: "doc-r1", commentsRevision: "comments-r2", attachmentRevision: "attachments-r4", libraryRevision: "library-r5" });
  assert.deepEqual(result.data, { changeId: "undo-1" });
  assert.deepEqual(calls.map(call => [call.method, call.path]), [["GET", "/editors/board-1/attachments"], ["DELETE", "/editors/board-1"]]);
  assert.deepEqual(calls[1].body, { confirmed: true, expectedRevision: "doc-r1", expectedCommentsRevision: "comments-r2", expectedAttachmentRevision: "attachments-r4", expectedLibraryRevision: "library-r5" });
});

test("a canvas write whose answer was lost is sent again as the same operation, and a refusal names the operation that failed", async () => {
  let attempt = 0;
  const { api, calls } = recordingApi(() => { attempt += 1; if (attempt === 1) throw new TypeError("network down"); return { id: "made" }; });
  let lost = null;
  try { await canvasActions.createCanvasGroup(api, { title: "Team", members: [] }); } catch (error) { lost = error; }
  assert.ok(lost?.operation, "the failure carries its operation");
  const again = await canvasActions.createCanvasGroup(api, { title: "Team", members: [] }, lost.operation);
  assert.deepEqual(again.data, { id: "made" });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].key, calls[0].key);
  assert.deepEqual(calls[1].body, calls[0].body);
  const refused = recordingApi(() => new Response(JSON.stringify({ contract: "hivem1nd-gui-v3", error: { code: "revision_conflict", message: "The record changed since it was read." } }), { status: 409, headers: { "content-type": "application/json" } }));
  await assert.rejects(canvasActions.removeCanvasCard(refused.api, { id: "note:n1", recordId: "n1", revision: "old" }, "layout-r1"), error => error.code === "revision_conflict" && error.operation.method === "DELETE");
});
