import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  edgeEndpoints,
  fitBounds,
  groupOriginsFor,
  hitNode,
  initialPositions,
  marqueeIds,
  placeUnits,
  toScreen,
  toWorld,
} from "../gui/app/map-geometry.mjs";
import {
  cancelGesture,
  centerUnit,
  createMap,
  hitPersonalGroup,
  personalZones,
  keyDown,
  pointerDown,
  pointerMove,
  pointerUp,
  fitMap,
  graphBounds,
  renderMap,
  requestConnect,
  resetZoom,
  applyCanvasEvent,
  wheelZoom,
} from "../gui/app/map.mjs";
import { clusterCamera } from '../gui/app/cluster-geometry.mjs';
import { buildHierarchy, flattenVisibleHierarchy, unitRoleName } from '../gui/app/hierarchy.mjs';
import { createApi } from '../gui/app/api.mjs';
import { applyEvent, createStore, loadResource, loadSnapshot, setDraft } from '../gui/app/state.mjs';

test('canvas invalidation preserves note drafts, marks remote conflicts and separates visual frames from chat groups', async () => {
  const card = { id: 'one', ref: 'note:one', text: 'First', revision: 'first' };
  let canvas = { cards: [card], groups: [{ id: 'frame', members: [card.ref] }] };
  const calls = [];
  const api = createApi({ location: { origin: 'http://127.0.0.1', hash: '' }, fetch: async url => {
    calls.push(new URL(url).pathname);
    return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data: new URL(url).pathname.endsWith('/canvas') ? canvas : { canvas, groups: [{ id: 'chat-group' }] }, meta: { requestId: 'fixture', readAt: '2026-10-10T12:00:00.000Z', eventCursor: 'fixture:1', sync: 'local' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  api.token = 'fixture';
  const store = createStore();
  await loadSnapshot(store, api);
  assert.equal(store.indexes.canvasGroups.has('frame'), true);
  assert.equal(store.indexes.groups.has('frame'), false);
  assert.equal(store.indexes.groups.has('chat-group'), true);
  setDraft(store, card.ref, 'Local note draft');
  canvas = { ...canvas, cards: [{ ...card, text: 'Remote', revision: 'second' }] };
  await applyEvent(store, api, { name: 'view.changed', envelope: { data: { collections: ['canvas'] } } });
  assert.equal(store.drafts.get(card.ref), 'Local note draft');
  assert.equal(store.conflicts.get(card.ref).revision, 'second');
  store.mode = 'paged';
  canvas = { cards: [], groups: [] };
  await applyEvent(store, api, { name: 'view.changed', envelope: { data: { collections: ['canvas'] } } });
  assert.equal(calls.at(-1), '/api/v1/canvas');
  assert.deepEqual(store.conflicts.get(card.ref), { revision: null, deleted: true });
  assert.equal(store.drafts.get(card.ref), 'Local note draft');
  await loadResource(store, api, '/canvas', 'canvas');
  assert.equal(store.indexes.canvasCards.size, 0);
});

test('canonical unread counts stay on the same aliased agent in Hierarchy and Map without selection acknowledgments', () => {
  const agent = { ...unit('root:worker', 'worker', 'executor', 'root'), alias: 'Cart', unread: 2 };
  const clusters = [{ id: 'shop', title: 'Shop', members: [agent.id], link: { kind: 'none' } }];
  const rows = flattenVisibleHierarchy(buildHierarchy([agent], [], clusters), { shown: new Map(), collapsed: new Set() });
  assert.equal(rows.find(row => row.id === agent.id).unit.unread, 2);
  const map = createMap({ units: [agent], groups: clusters }), host = createHost();
  renderMap(host.ownerDocument, host, map);
  const node = host.querySelector("[data-unit-id='root:worker']");
  assert.equal(node.children.find(child => child.className === 'map-unread').textContent, '2');
  map.focusId = agent.id; keyDown(map, { key: 'Enter', preventDefault() {} });
  assert.equal(agent.unread, 2);
  agent.unread = 1; renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelector("[data-unit-id='root:worker']").children.find(child => child.className === 'map-unread').textContent, '1');
});

test("saved coordinates stay put and missing units fall into repeatable rings", () => {
  const units = [
    unit("root:master", "master", "master", "root"),
    unit("root:overseer", "overseer", "overseer", "root"),
    unit("root:adjutant", "adjutant", "adjutant", "root"),
    unit("root:executive", "executive", "executive", "root"),
    unit("root:genesis", "genesis", "genesis", "root"),
    unit("root:overseer-old", "overseer-old", "overseer", "root"),
    unit("env:web:overlord-web", "overlord-web", "overlord", "environment", "web"),
    unit("project:shop:executor-shop", "executor-shop", "executor", "project", "shop", "env:web:overlord-web"),
    unit("project:shop:missing", "missing", "executor", "project", "shop", "env:web:overlord-web"),
    unit("project:shop:loose", "loose", "executor", "project", "shop"),
  ];
  const saved = {
    nodes: {
      "root:master": { x: 380, y: 56 },
      "env:web:overlord-web": { x: 500, y: 80 },
      "project:shop:executor-shop": { x: 84, y: 246 },
    },
    groups: { "project:shop": { x: 214, y: 664, collapsed: false } },
  };
  const first = placeUnits(units, saved);
  const second = placeUnits(units, saved);
  assert.deepEqual(first, second);
  assert.deepEqual(first.positions["root:master"], { x: 380, y: 56 });
  assert.deepEqual(first.positions["project:shop:executor-shop"], { x: 84, y: 246 });
  assert.deepEqual(first.positions["root:overseer"], { x: 380, y: 409 });
  assert.deepEqual(first.positions["root:adjutant"], { x: 240, y: 160 });
  assert.equal(first.positions["root:overseer-old"], undefined);
  assert.deepEqual(first.origins["project:shop"], { x: 214, y: 664 });
  assert.deepEqual(first.positions["env:web:overlord-web"], { x: 500, y: 80 });
  assert.deepEqual(first.origins["lead:env:web:overlord-web"], { x: 500, y: 80 });
  assert.equal(first.positions["project:shop:missing"].y, 80 - 96);
  assert.equal(first.positions["project:shop:loose"].x <= 100000, true);
  const far = initialPositions(
    [unit("project:far:only", "only", "executor", "project", "far")],
    { nodes: {} },
    { "project:far": { x: 999999, y: -999999 } },
  );
  assert.deepEqual(far["project:far:only"], { x: 100000, y: -100000 });
  const origins = groupOriginsFor([
    unit("project:a:one", "one", "executor", "project", "a"),
    unit("project:b:two", "two", "executor", "project", "b"),
    unit("project:c:three", "three", "executor", "project", "c"),
    unit("project:d:four", "four", "executor", "project", "d"),
  ], { nodes: {}, groups: {} });
  assert.deepEqual(origins["project:a"], { x: 220, y: 360 });
  assert.deepEqual(origins["project:d"], { x: 220, y: 720 });
});

test("a persisted project origin and an unsaved lead group stay apart", () => {
  const units = [
    unit("env:web:overlord-web", "overlord-web", "overlord", "environment", "web"),
    unit("project:shop:partial", "partial", "executor", "project", "shop"),
  ];
  const saved = { nodes: {}, groups: { "project:shop": { x: 220, y: 360 } } };
  const placed = placeUnits(units, saved);
  assert.deepEqual(placed.origins["project:shop"], { x: 220, y: 360 });
  assert.equal(placed.origins["lead:env:web:overlord-web"].x === 220 && placed.origins["lead:env:web:overlord-web"].y === 360, false);
  const lead = placed.positions["env:web:overlord-web"];
  const partial = placed.positions["project:shop:partial"];
  assert.equal(Math.hypot(lead.x - partial.x, lead.y - partial.y) >= 56, true);
  const kept = placeUnits(units, { nodes: { "project:shop:partial": { x: 10, y: 12 } }, groups: saved.groups });
  assert.deepEqual(kept.positions["project:shop:partial"], { x: 10, y: 12 });
  assert.deepEqual(kept.positions["env:web:overlord-web"], lead);
});

test("hit testing uses paint order, marquees include centers, and edges stop at the radius", () => {
  const nodes = [
    { id: "a", x: 0, y: 0, radius: 10 },
    { id: "b", x: 0, y: 0, radius: 10 },
  ];
  assert.equal(hitNode({ x: 0, y: 0 }, nodes, 1).id, "b");
  assert.equal(hitNode({ x: 30, y: 0 }, nodes, 1), null);
  const placed = [
    { id: "one", x: 5, y: 5 },
    { id: "two", x: 6, y: 6 },
    { id: "three", x: 7, y: 7 },
    { id: "out", x: 20, y: 20 },
  ];
  assert.deepEqual(marqueeIds({ x: 10, y: 10 }, { x: 0, y: 0 }, placed), ["one", "two", "three"]);
  assert.deepEqual(edgeEndpoints({ x: 0, y: 0, radius: 10 }, { x: 100, y: 0, radius: 10 }), {
    x1: 10, y1: 0, x2: 90, y2: 0,
  });
  const rect = { left: 0, top: 0, width: 800, height: 600 };
  const view = { x: 20, y: 30, zoom: 2 };
  assert.deepEqual(toWorld({ x: 120, y: 230 }, rect, view), { x: 50, y: 100 });
  assert.deepEqual(toScreen({ x: 50, y: 100 }, rect, view), { x: 120, y: 230 });
  assert.deepEqual(toWorld({ x: 120, y: 230 }, rect, view), toWorld({ x: 120, y: 230 }, rect, { ...view, devicePixelRatio: 2 }));
  const fitted = fitBounds([{ x: 0, y: 0 }, { x: 100, y: 50 }], { width: 400, height: 300 });
  assert.equal(fitted.zoom <= 2.5 && fitted.zoom >= 0.25, true);
});

test("map gestures move a group once, cancel, marquee, zoom, and ignore the API", () => {
  const map = createMap({
    api: { request() { throw new Error("The map must not persist yet."); } },
    units: [
      unit("a", "a", "executor", "project", "shop"),
      unit("b", "b", "executor", "project", "shop"),
      unit("c", "c", "executor", "project", "shop"),
      unit("d", "d", "executor", "project", "other"),
    ],
    saved: { nodes: { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, c: { x: 20, y: 0 }, d: { x: 400, y: 400 } }, groups: {} },
  });
  map.view = { x: 0, y: 0, zoom: 1 };
  map.selection = new Set(["a", "b"]);
  const rect = { left: 0, top: 0, width: 800, height: 600 };
  pointerDown(map, point(0, 0, { unitId: "a", rect }));
  pointerMove(map, point(3, 0, { rect }));
  assert.deepEqual(map.positions.a, { x: 0, y: 0 });
  pointerMove(map, point(30, 0, { rect }));
  pointerMove(map, point(40, 0, { rect }));
  assert.deepEqual(map.positions.a, { x: 40, y: 0 });
  assert.deepEqual(map.positions.b, { x: 50, y: 0 });
  assert.deepEqual(map.positions.c, { x: 20, y: 0 });
  cancelGesture(map);
  assert.deepEqual(map.positions.a, { x: 0, y: 0 });
  assert.deepEqual(map.positions.b, { x: 10, y: 0 });

  pointerDown(map, point(80, 80, { rect, shiftKey: true }));
  pointerMove(map, point(40, 40, { rect }));
  pointerUp(map, point(-10, -10, { rect }));
  assert.deepEqual([...map.selection], ["a", "b", "c"]);

  map.view.zoom = 2;
  map.selection = new Set(["d"]);
  pointerDown(map, point(400, 400, { unitId: "d", rect }));
  pointerMove(map, point(420, 400, { rect }));
  pointerUp(map, point(420, 400, { rect }));
  assert.deepEqual(map.positions.d, { x: 410, y: 400 });

  const before = { ...map.view };
  const world = toWorld({ x: 100, y: 80 }, rect, map.view);
  wheelZoom(map, { clientX: 100, clientY: 80, deltaY: -1, preventDefault() {} }, rect);
  assert.deepEqual(toWorld({ x: 100, y: 80 }, rect, map.view), world);
  assert.notEqual(map.view.zoom, before.zoom);
  assert.equal(map.view.zoom <= 2.5, true);

  map.focusId = "a";
  keyDown(map, { key: "ArrowRight" });
  assert.equal(map.positions.a.x, 10);
  keyDown(map, { key: "ArrowRight", shiftKey: true });
  assert.equal(map.positions.a.x, 11);
  keyDown(map, { key: "Enter" });
  assert.equal(map.inspectorId, "a");
  requestConnect(map);
  assert.equal(map.pendingConnect.source, "a");
  assert.equal(map.api.request, map.api.request);
});

test("keyboard movement is saved and panning changes only the viewport", async () => {
  const calls = [];
  const map = createMap({
    units: [unit("a", "a", "executor", "project", "shop")],
    saved: { layout: { nodes: { a: { x: 0, y: 0 } }, groups: {} }, revision: "a".repeat(64) },
  });
  map.persist = true;
  map.transport = async (operation) => {
    calls.push(operation);
    return { data: { layout: { nodes: operation.body.nodes, groups: {} }, revision: "b".repeat(64) } };
  };
  const host = createHost();
  renderMap(host.ownerDocument, host, map);
  assert.equal(map.focusId, null);
  const node = host.querySelector("[data-unit-id='a']");
  host.listeners.get("focusin")[0]({ target: node });
  assert.equal(map.focusId, "a");
  const selected = [];
  map.onSelect = (id) => selected.push(id);
  keyDown(map, { key: "Enter", preventDefault() {} });
  assert.deepEqual(selected, ["a"]);
  assert.equal(map.inspectorId, "a");
  await keyDown(map, { key: "ArrowRight", preventDefault() {} });
  assert.deepEqual(map.positions.a, { x: 10, y: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "PATCH");
  assert.equal(calls[0].path, "/layout");
  assert.deepEqual(calls[0].body.nodes.a, { x: 10, y: 0 });
  assert.equal(calls[0].body.expectedRevision, "a".repeat(64));

  const rect = { left: 0, top: 0, width: 800, height: 600 };
  map.view = { x: 40, y: 40, zoom: 1 };
  pointerDown(map, { ...point(10, 10, { rect }), altKey: true });
  pointerMove(map, point(40, 25, { rect }));
  pointerUp(map, point(40, 25, { rect }));
  assert.deepEqual(map.view, { x: 70, y: 55, zoom: 1 });
  assert.deepEqual(map.positions.a, { x: 10, y: 0 });
  assert.equal(calls.length, 1);

  map.view = { x: 0, y: 0, zoom: 1 };
  assert.equal(host.querySelector("[data-action='pan']"), null, "dragging the empty space pans, so there is no pan button");
  pointerDown(map, point(200, 200, { rect }));
  pointerMove(map, point(230, 210, { rect }));
  cancelGesture(map);
  assert.deepEqual(map.view, { x: 0, y: 0, zoom: 1 });
  pointerDown(map, point(200, 200, { rect }));
  pointerMove(map, point(230, 210, { rect }));
  pointerUp(map, point(230, 210, { rect }));
  assert.deepEqual(map.view, { x: 30, y: 10, zoom: 1 });
  assert.deepEqual(map.positions.a, { x: 10, y: 0 });
  assert.equal(calls.length, 1);
});

test("Tab leaves a Connect handle forward and Enter or Space on it opens the connection dialog", () => {
  const map = createMap({
    units: [unit("a", "a", "executor", "project", "shop"), unit("b", "b", "executor", "project", "shop")],
    saved: { nodes: { a: { x: 0, y: 0 }, b: { x: 80, y: 0 } }, groups: {} },
  });
  const host = createHost();
  const document = host.ownerDocument;
  host.constructor.prototype.focus = function focus() { document.activeElement = this; };
  renderMap(document, host, map, { connect: "Connect" });
  const handleOf = (id) => host.querySelectorAll("[data-handle='connect']").find((item) => item.getAttribute("data-unit-id") === id);
  const keydown = (key, target) => host.listeners.get("keydown")[0]({ key, target, preventDefault() {} });
  handleOf("a").focus();
  host.listeners.get("focusin")[0]({ target: handleOf("a") });
  keydown("Tab", handleOf("a"));
  assert.equal(document.activeElement.getAttribute("data-handle"), "connect");
  assert.equal(document.activeElement.getAttribute("data-unit-id"), "a");
  keydown("x", handleOf("a"));
  assert.equal(document.activeElement, handleOf("a"));

  const connects = [];
  const selected = [];
  const announced = [];
  map.onGroupConnect = (pending) => connects.push(pending);
  map.onSelect = (id) => selected.push(id);
  map.onSelection = (ids) => announced.push(ids);
  host.listeners.get("focusin")[0]({ target: handleOf("b") });
  keydown("Enter", handleOf("b"));
  assert.deepEqual(connects, [{ source: "b", targets: [] }]);
  assert.deepEqual([...map.selection], ["b"]);
  assert.deepEqual(announced.at(-1), ["b"], "the shell hears the selection, so the inspector shows the agent being connected");
  keydown(" ", handleOf("a"));
  assert.deepEqual(connects.at(-1), { source: "a", targets: [] });
  assert.deepEqual(selected, []);
});

test("collapsed scope groups hide their members and rendered nodes keep paint order", () => {
  const map = createMap({
    units: [
      unit("b-node", "b", "executor", "project", "shop"),
      unit("a-node", "a", "executor", "project", "shop"),
      unit("lead", "lead", "overlord", "environment", "web"),
      unit("child", "child", "executor", "project", "shop", "lead"),
    ],
    saved: {
      nodes: {
        "a-node": { x: 1, y: 1 },
        "b-node": { x: 2, y: 2 },
        lead: { x: 50, y: 50 },
        child: { x: 80, y: 50 },
      },
      groups: { "project:shop": { x: 0, y: 0, collapsed: true } },
    },
  });
  const host = createHost();
  const order = renderMap(host.ownerDocument, host, map);
  assert.deepEqual(order, ["child", "lead"]);
  assert.equal(host.querySelector("[data-unit-id='a-node']"), null);
  assert.equal(host.querySelector("[data-edge='lead:child']") != null, true);
  map.selection = new Set(["lead", "child"]);
  renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelector("[data-action='connect']").textContent, "Connect");
  const leadHandle = host.querySelectorAll("[data-handle='connect']").find((item) => item.getAttribute("data-unit-id") === "lead");
  assert.equal(leadHandle.getAttribute("aria-label"), "Connect Lead");
  const leadNode = host.querySelectorAll("[data-unit-id='lead']").find((item) => item.getAttribute("data-role"));
  assert.equal(leadNode.querySelector("[data-handle='connect']"), null);
  const centered = centerUnit(map, "lead", { width: 200, height: 100, left: 0, top: 0 });
  assert.equal(centered, true);
  assert.equal(map.centered, "lead");
  assert.deepEqual([...map.selection], ["lead"]);
});

test("map circles keep role, status, and the name below the icon", async () => {
  const overseer = unit("overseer", "overseer", "overseer", "root");
  overseer.status = "idle";
  const lead = unit("lead", "web", "overlord", "environment", "web");
  lead.status = "waiting";
  const child = unit("child", "shop", "executor", "project", "shop", "lead");
  child.status = "working";
  const master = unit("master", "master", "master", "root");
  const map = createMap({
    units: [overseer, lead, child, master],
    saved: {
      nodes: {
        overseer: { x: 10, y: 10 },
        lead: { x: 40, y: 40 },
        child: { x: 80, y: 40 },
        master: { x: 10, y: 80 },
      },
      groups: {},
    },
  });
  const labels = { connect: "Conectar", statusIdle: "Inactivo", statusWaiting: "En espera", statusWorking: "Trabajando", statusUnknown: "Desconocido" };
  const host = createHost();
  renderMap(host.ownerDocument, host, map, labels);
  const boss = host.querySelector("[data-unit-id='overseer']");
  assert.equal(boss.getAttribute("data-role"), "overseer");
  assert.equal(boss.getAttribute("data-ring"), "overseer");
  assert.equal(boss.className.includes("is-overseer"), true);
  assert.equal(boss.querySelector("[data-role-icon='crown']") != null, true);
  assert.equal(boss.querySelector("[data-status='idle']").getAttribute("aria-label"), "Inactivo");
  assert.equal(boss.querySelector("[data-map-label='Overseer']").textContent, "Overseer");
  const web = host.querySelector("[data-unit-id='lead']");
  assert.equal(web.getAttribute("data-role"), "overlord");
  assert.equal(web.getAttribute("data-ring"), "lead");
  assert.equal(web.className.includes("is-lead"), true);
  assert.equal(web.querySelector("[data-role-icon='hierarchy']") != null, true);
  assert.equal(host.querySelector("[data-unit-id='child']").querySelector("[data-status='working']").getAttribute("aria-label"), "Trabajando");
  assert.equal(host.querySelector("[data-unit-id='master']"), null);

  map.selection = new Set(["lead"]);
  renderMap(host.ownerDocument, host, map, labels);
  assert.equal(host.querySelector("[data-unit-id='lead']").getAttribute("data-selected"), "true");
  assert.equal(host.querySelector("[data-unit-id='lead']").className.includes("is-selected"), true);
  assert.deepEqual(["zoom-in", "zoom-out", "fit-map", "zoom-reset", "map-help"].map((action) => host.querySelector(`[data-action='${action}']`) != null), [true, true, true, true, true]);
  const overseerHandle = host.querySelectorAll("[data-handle='connect']").find((item) => item.getAttribute("data-unit-id") === "overseer");
  assert.equal(overseerHandle.getAttribute("aria-label"), "Conectar Overseer");
  assert.equal(boss.querySelector("[data-handle='connect']"), null);
  const css = await readFile("gui/app/styles.css", "utf8");
  assert.match(css, /\.map-handle\s*\{[^}]*width:\s*44px/);
  assert.match(css, /\.map-handle\s*\{[^}]*height:\s*44px/);
  const highStart = css.indexOf('\n[data-look="high-contrast"] {');
  const modern = css.slice(0, highStart);
  const contrast = css.slice(highStart, css.indexOf('[data-look="nebula"] {'));
  assert.match(modern, /--radius-circle:\s*50%/);
  assert.match(contrast, /--radius-circle:\s*50%/);
  assert.match(css, /\.map-node\s*\{[^}]*border-radius:\s*var\(--radius-circle\)/);
});

test('saved cluster frames remain fixed while agents move and circles take priority', () => {
  const units = [unit('a', 'executor-a', 'executor', 'root'), { ...unit('b', 'executor-b', 'executor', 'root'), alias: 'Blog' }];
  const groups = [{ id: 'large', title: 'Large', members: ['a', 'b'], link: { kind: 'none' } }, { id: 'small', title: 'Small', parentId: 'large', members: ['a'], link: { kind: 'none' } }];
  const map = createMap({ units, groups, saved: { nodes: { a: { x: 100, y: 100 }, b: { x: 250, y: 300 } }, groups: { 'cluster:large': { x: 0, y: 0, width: 400, height: 400 }, 'cluster:small': { x: 20, y: 20, width: 180, height: 70 } } } });
  const host = createHost(); renderMap(host.ownerDocument, host, map);
  assert.equal(hitPersonalGroup(map, { x: 60, y: 60 }).id, 'small');
  const picked = []; map.onPersonalGroup = id => picked.push(id); map.onSelect = id => picked.push(id);
  const rect = { left: 0, top: 0, width: 760, height: 700 };
  pointerDown(map, point(100, 100, { rect, unitId: 'a' })); pointerUp(map, point(100, 100, { rect, unitId: 'a' }));
  assert.equal(picked.at(-1), 'a');
  pointerDown(map, point(60, 60, { rect })); pointerUp(map, point(60, 60, { rect }));
  assert.equal(picked.at(-1), 'small'); assert.equal(map.selection.size, 0);
  const before = personalZones(map); map.positions.a = { x: 700, y: 900 };
  assert.deepEqual(personalZones(map), before);
  assert.deepEqual(units.map(item => item.leadId), [null, null]);
  renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelector("[data-unit-id='b']").getAttribute('aria-label'), 'Blog (Executor b)');
});

function unit(id, name, role, kind, scopeName = null, leadId = null) {
  return {
    id,
    unit: name,
    role,
    scope: kind === "root" ? { kind, name: null } : { kind, name: scopeName },
    leadId,
  };
}

test('a connection dropped on empty space asks for a new report, a tap asks for a lead at the handle, and the empty Map has its own menu', () => {
  const units = [unit('overseer', 'overseer', 'overseer', 'root'), unit('worker', 'worker', 'executor', 'root')];
  const map = createMap({ units, saved: { nodes: { overseer: { x: 100, y: 100 }, worker: { x: 400, y: 100 } }, groups: {} } });
  const host = createHost(); renderMap(host.ownerDocument, host, map);
  const rect = { left: 0, top: 0, width: 760, height: 700 };
  const drops = [], connects = [], asks = [], menus = [];
  map.onConnectDrop = drop => drops.push(drop); map.onConnect = pending => connects.push(pending);
  map.onGroupConnect = (pending, at) => asks.push({ pending, at }); map.onContextMenu = target => menus.push(target);
  map.onSelection = () => {};
  const from = toScreen(map.positions.overseer, rect, map.view), to = toScreen(map.positions.worker, rect, map.view);
  pointerDown(map, point(from.x, from.y, { rect, unitId: 'overseer', handle: 'connect' }));
  pointerMove(map, point(from.x + 40, from.y + 260, { rect }));
  pointerUp(map, point(from.x + 40, from.y + 260, { rect }));
  assert.equal(drops.length, 1); assert.equal(drops[0].source, 'overseer'); assert.equal(connects.length, 0);
  pointerDown(map, point(from.x, from.y, { rect, unitId: 'overseer', handle: 'connect' }));
  pointerMove(map, point(to.x, to.y, { rect }));
  pointerUp(map, point(to.x, to.y, { rect }));
  assert.equal(drops.length, 1); assert.deepEqual(connects.map(item => item.target), ['worker']);
  pointerDown(map, point(from.x, from.y, { rect, unitId: 'overseer', handle: 'connect' }));
  pointerUp(map, point(from.x, from.y, { rect, unitId: 'overseer', handle: 'connect' }));
  assert.deepEqual(asks.at(-1).at, { x: from.x, y: from.y });
  let prevented = false;
  for (const listener of host.listeners.get('contextmenu')) listener({ clientX: 600, clientY: 600, target: { closest: () => null, getAttribute: () => null }, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(menus.at(-1).kind, 'map'); assert.equal(menus.at(-1).x, 600);
});

function point(x, y, extra) {
  return {
    clientX: x,
    clientY: y,
    pointerId: 1,
    shiftKey: extra.shiftKey === true,
    rect: extra.rect,
    target: extra.unitId ? { dataset: { unitId: extra.unitId, handle: extra.handle ?? "" }, getAttribute: (name) => name === "data-unit-id" ? extra.unitId : extra.handle ?? null } : { getAttribute: () => null },
    currentTarget: { setPointerCapture() {} },
    preventDefault() {},
  };
}

function createHost() {
  function Node(document, tag) {
    this.ownerDocument = document;
    this.tagName = tag;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.style = {};
    this.className = "";
    this.textContent = "";
    this.listeners = new Map();
  }
  Node.prototype.setAttribute = function setAttribute(name, value) { this.attributes.set(name, String(value)); };
  Node.prototype.getAttribute = function getAttribute(name) { return this.attributes.get(name) ?? null; };
  Node.prototype.addEventListener = function addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  };
  Node.prototype.append = function append(...nodes) { this.children.push(...nodes); };
  Node.prototype.replaceChildren = function replaceChildren(...nodes) { this.children = [...nodes]; };
  Node.prototype.querySelector = function querySelector(selector) { return query(this, selector)[0] ?? null; };
  Node.prototype.querySelectorAll = function querySelectorAll(selector) { return query(this, selector); };
  const document = {};
  document.createElement = (tag) => new Node(document, tag);
  document.createElementNS = (_ns, tag) => new Node(document, tag);
  const host = new Node(document, "div");
  host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 760, height: 700 });
  return host;
}

function query(node, selector) {
  const found = [];
  const attribute = selector.startsWith("[") ? selector.slice(1, -1).split("=") : null;
  const walk = (current) => {
    if (attribute) {
      const [name, raw] = attribute;
      const expected = raw?.replace(/['"]/g, "");
      const value = current.getAttribute?.(name);
      if (raw === undefined ? value != null : value === expected) found.push(current);
    }
    for (const child of current.children ?? []) walk(child);
  };
  walk(node);
  return found;
}

test("the Map draws each new role with its own mark, names a role the icon cannot tell in the tooltip and keeps an unknown role plain", () => {
  const roles = { a: "ux-designer", b: "ui-designer", c: "writer", d: "game-designer", e: "security-consultant", f: "qa", g: "code-reviewer", h: "product-manager",
    i: "custom", j: "constructor", k: "invented", l: "executor" };
  const marks = { a: "blueprint", b: "focus", c: "document", d: "move", e: "alert", f: "check", g: "graph", h: "map", i: "settings", j: "executor", k: "executor", l: "executor" };
  const units = Object.entries(roles).map(([id, role]) => ({ ...unit(id, `agent-${id}`, role, "root"), roleName: role === "custom" ? "Release captain" : null }));
  const saved = { nodes: Object.fromEntries(units.map((item, index) => [item.id, { x: 40 + index * 60, y: 40 }])), groups: {} };
  const map = createMap({ units, saved });
  const host = createHost();
  renderMap(host.ownerDocument, host, map, { roleName: (node) => unitRoleName(node, "en") });
  for (const [id, mark] of Object.entries(marks)) {
    const node = host.querySelector(`[data-unit-id='${id}']`);
    assert.equal(node.querySelector(`[data-role-icon='${mark}']`) != null, true, `${id} draws ${mark}`);
    assert.equal(node.getAttribute("data-role"), roles[id]);
  }
  const title = (id) => host.querySelector(`[data-unit-id='${id}']`).getAttribute("title");
  assert.equal(title("a"), "UX designer");
  assert.equal(title("f"), "QA");
  assert.equal(title("i"), "Release captain");
  for (const id of ["j", "k", "l"]) assert.equal(title(id), null, id);
  assert.equal(host.querySelector("[data-unit-id='j']").style.width, "42px");
  renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelector("[data-unit-id='i']").getAttribute("title"), null);
});

const fitted = () => createMap({ units: [unit("a", "a", "executor", "project", "shop"), unit("b", "b", "executor", "project", "shop")], saved: { nodes: { a: { x: 100, y: 100 }, b: { x: 700, y: 420 } }, groups: {} } });

test("Fit centres the graph in the stage it is given, on both axes", () => {
  const map = fitted();
  for (const rect of [{ left: 0, top: 0, width: 900, height: 600 }, { left: 0, top: 0, width: 400, height: 900 }, { left: 0, top: 0, width: 1500, height: 500 }]) {
    const view = fitMap(map, rect);
    const boxes = graphBounds(map);
    const left = Math.min(...boxes.map((b) => b.x)) * view.zoom + view.x, right = Math.max(...boxes.map((b) => b.x + b.width)) * view.zoom + view.x;
    const top = Math.min(...boxes.map((b) => b.y)) * view.zoom + view.y, bottom = Math.max(...boxes.map((b) => b.y + b.height)) * view.zoom + view.y;
    assert.ok(Math.abs(left - (rect.width - right)) <= 1, `centred across ${rect.width}`);
    assert.ok(Math.abs(top - (rect.height - bottom)) <= 1, `centred down ${rect.height}`);
  }
});

test("the Fit button reads the size of the stage when it is clicked, not the size it had when the Map was drawn", () => {
  const map = fitted(), host = createHost();
  renderMap(host.ownerDocument, host, map);
  host.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1300, height: 820 });
  host.querySelector("[data-action='fit-map']").listeners.get("click")[0]();
  assert.deepEqual(map.view, clusterCamera(graphBounds(map), { width: 1300, height: 820 }, 48, 1.15));
});

test("the Map follows its stage while it shows the fitted view, and stops once the person pans, zooms or drags", () => {
  const map = fitted(), host = createHost(), rect = { left: 0, top: 0, width: 760, height: 700 };
  renderMap(host.ownerDocument, host, map);
  const click = (action) => host.querySelector(`[data-action='${action}']`).listeners.get("click")[0]();
  const refit = () => { click("fit-map"); assert.equal(map.autoFit, true, "Fit is the fitted view"); };
  refit();
  wheelZoom(map, { clientX: 100, clientY: 80, deltaY: -1, preventDefault() {} }, rect);
  assert.equal(map.autoFit, false, "the wheel");
  refit(); click("zoom-in");
  assert.equal(map.autoFit, false, "the zoom button");
  refit(); resetZoom(map, { clientX: 100, clientY: 80 }, rect);
  assert.equal(map.autoFit, false, "back to 100%");
  refit(); pointerDown(map, point(5, 5, { rect })); pointerUp(map, point(5, 5, { rect }));
  assert.equal(map.autoFit, true, "a click on the empty space does not move the view");
  pointerDown(map, point(5, 5, { rect })); pointerMove(map, point(60, 40, { rect })); pointerUp(map, point(60, 40, { rect }));
  assert.equal(map.autoFit, false, "a pan");
  refit(); pointerDown(map, point(5, 5, { rect, unitId: "a" })); pointerMove(map, point(60, 40, { rect })); pointerUp(map, point(60, 40, { rect }));
  assert.equal(map.autoFit, false, "a unit dragged");
  refit(); centerUnit(map, "a", rect);
  assert.equal(map.autoFit, false, "a unit brought to the centre");
});

test("the hint is behind a ? button in the zoom bar: not at the top, shown by the button, hidden by Escape and by a click outside", () => {
  const map = fitted(), host = createHost(), document = host.ownerDocument, listening = new Map();
  document.addEventListener = (type, listener) => listening.set(type, listener);
  document.removeEventListener = (type) => listening.delete(type);
  renderMap(document, host, map, { drag: "Drag the empty space", help: "Map controls" });
  const note = () => host.querySelector("[data-map-help='true']"), button = host.querySelector("[data-action='map-help']");
  assert.deepEqual(host.children.at(-1).children.map((child) => child.className), [], "the top row holds no hint");
  assert.equal(button.getAttribute("aria-label"), "Map controls");
  assert.equal(button.textContent, "?");
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(note().textContent, "Drag the empty space");
  assert.equal(note().hidden, true);
  button.listeners.get("click")[0]();
  assert.equal(note().hidden, false);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  keyDown(map, { key: "Escape" });
  assert.equal(note().hidden, true);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(listening.size, 0, "nothing keeps listening once it is closed");
  // The note stays closed when the Map is drawn again, and open when it was open.
  button.listeners.get("click")[0]();
  renderMap(document, host, map, { drag: "Drag the empty space", help: "Map controls" });
  assert.equal(note().hidden, false);
  // A click inside the note or on its button is not outside; one anywhere else closes it, and so does Escape wherever the focus is.
  listening.get("pointerdown")({ target: { closest: () => ({}) } });
  assert.equal(note().hidden, false);
  listening.get("pointerdown")({ target: { closest: () => null } });
  assert.equal(note().hidden, true);
  map.helpButton.listeners.get("click")[0]();
  listening.get("keydown")({ key: "x" });
  assert.equal(note().hidden, false);
  listening.get("keydown")({ key: "Escape" });
  assert.equal(note().hidden, true);
  assert.equal(listening.size, 0);
  const zoom = host.children.find((child) => child.className === "map-zoom");
  assert.deepEqual(zoom.children.map((child) => child.getAttribute("data-action")), ["zoom-in", "zoom-out", "fit-map", "zoom-reset", "map-help"]);
});

test("Escape closes the help and spends the key, unless a panel above the help is open, which takes it first", () => {
  const map = fitted(), host = createHost(), document = host.ownerDocument, listening = new Map();
  document.addEventListener = (type, listener) => listening.set(type, listener);
  document.removeEventListener = (type) => listening.delete(type);
  renderMap(document, host, map, { drag: "Drag the empty space", help: "Map controls" });
  const note = () => host.querySelector("[data-map-help='true']"), spent = [];
  const escape = () => ({ key: "Escape", preventDefault() { spent.push(true); } });
  map.helpButton.listeners.get("click")[0]();
  map.layerAbove = () => true;
  listening.get("keydown")(escape());
  keyDown(map, escape());
  assert.equal(note().hidden, false, "a panel above the help is closed first");
  assert.equal(spent.length, 0);
  map.layerAbove = () => false;
  listening.get("keydown")(escape());
  assert.equal(note().hidden, true);
  assert.equal(spent.length, 1, "the key is spent, so nothing under the help closes with it");
  map.helpButton.listeners.get("click")[0]();
  keyDown(map, escape());
  assert.equal(note().hidden, true);
  assert.equal(spent.length, 2);
});

test("the Map has no Services pills", () => {
  const map = fitted(), host = createHost();
  map.onServices = () => {};
  renderMap(host.ownerDocument, host, map, { services: "Services", incubator: "Incubator", genesis: "Genesis" });
  const names = [];
  const walk = (node) => { names.push(node.className, node.getAttribute?.("data-action")); node.children?.forEach(walk); };
  walk(host);
  assert.equal(names.some((name) => /map-service|map-genesis/.test(name ?? "")), false);
});

function canvasFixture() {
  const units = [unit('root:overseer', 'overseer', 'overseer', 'root'),
    { ...unit('root:lead', 'lead', 'overlord', 'root'), context: 'Planning the cart work', status: 'working', runsIn: { client: 'codex', account: 'team', model: 'local-test-model' } },
    { ...unit('root:worker', 'worker', 'executor', 'root'), status: 'waiting', unread: 2 }];
  return { units, groups: [{ id: 'shop-project', title: 'Shop', members: ['root:lead', 'root:worker'], link: { kind: 'none' } }], waiting: [{ id: 'approval', state: 'pending', kind: 'approval', approvalId: 'permission', unitId: 'root:worker' }],
    layoutRevision: 'canvas-r1', layout: { nodes: { 'root:lead': { x: 28, y: 150 }, 'root:worker': { x: 330, y: 64 } }, cards: {
      'repository:repo': { x: 612, y: 196 }, 'board:board': { x: 560, y: 400 }, 'note:note': { x: 36, y: 300 },
    }, frames: { empty: { x: 800, y: 400 } } },
    canvas: { cards: [{ id: 'repo', kind: 'repository', title: 'shop', resourceId: 'shop' },
      { id: 'board', kind: 'board', title: 'Cart flow', resourceId: 'cart' }, { id: 'note', kind: 'note', title: 'Shipping', text: '<b>Plain text only</b>' }],
    groups: [{ id: 'mixed', title: 'Shop team', members: ['agent:root:lead', 'repository:repo', 'note:note'] }, { id: 'empty', title: 'Next', members: [] }],
    connections: [{ id: 'lead-worker', from: 'agent:root:lead', to: 'agent:root:worker', kind: 'lead', derived: true },
      { id: 'workspace', from: 'agent:root:worker', to: 'repository:repo', kind: 'works-in', derived: true }] } };
}

test('the free canvas draws the projects and their agents, real runtime and activity, pending and unread separately, and no Overseer', () => {
  const snapshot = canvasFixture(), original = structuredClone(snapshot), map = createMap({ snapshot }), host = createHost();
  const opened = []; map.onSelect = id => opened.push(id);
  renderMap(host.ownerDocument, host, map);
  assert.equal(host.getAttribute('data-canvas'), 'free');
  assert.equal(host.querySelectorAll('[data-kind="agent"]').length, 2);
  for (const ref of ['agent:root:lead', 'agent:root:worker']) assert.ok(host.querySelector(`[data-card-ref="${ref}"]`));
  // The Map shows projects, their agents and notes: no repository or board card, and no frame of the canvas.
  assert.equal(host.querySelector('[data-card-ref="note:note"]').children[0].textContent, '<b>Plain text only</b>');
  for (const ref of ['repository:repo', 'board:board']) assert.equal(host.querySelector(`[data-card-ref="${ref}"]`), null, ref);
  assert.equal(host.querySelectorAll('[data-canvas-group]').length, 0);
  assert.equal(host.querySelectorAll('[data-project-frame]').length, 1);
  assert.equal(host.querySelector('[data-project-title="shop-project"]').children[0].textContent, 'Shop');
  assert.equal(host.querySelector('[data-unit-id="root:overseer"]'), null);
  const lead = host.querySelector('[data-card-ref="agent:root:lead"]');
  assert.equal(lead.style.width, '196px'); assert.equal(lead.style.height, '88px');
  assert.equal(lead.querySelector('[title="Planning the cart work"]').textContent, 'Planning the cart work');
  assert.equal(lead.children[1].children[1].textContent, 'OpenAI', 'the line under the name is the provider');
  assert.equal(lead.children[1].children[1].getAttribute('title'), 'Overlord, OpenAI, team, local-test-model');
  const worker = host.querySelector('[data-card-ref="agent:root:worker"]');
  assert.equal(worker.querySelector('[data-badge="pending"]').textContent, '1');
  // B21b: the card's badge counts asks; unread messages are no longer a badge of their own.
  assert.equal(worker.querySelector('[data-badge="unread"]'), null);
  assert.equal(worker.querySelector('[title="Waiting for permission"]').textContent, 'Waiting for permission');
  assert.equal(worker.querySelectorAll('[data-side="R"]').length, 1);
  worker.listeners.get('click')[0]({}); assert.deepEqual(opened, ['root:worker']);
  assert.deepEqual(snapshot, original);
});

test('live delivery pulses follow rerouted endpoints and reduced motion renders a static service-driven state', () => {
  const snapshot = canvasFixture(), map = createMap({ snapshot }), host = createHost();
  let now = 0;
  host.ownerDocument.defaultView = { performance: { now: () => now }, matchMedia: () => ({ matches: true }) };
  renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelectorAll('[data-message-id]').length, 0);
  const sent = { name: 'message.created', envelope: { data: { message: { id: 'actual-send', fromId: 'root:lead', recipientIds: ['root:worker'] } } } };
  assert.equal(applyCanvasEvent(map, sent), true);
  const pulse = host.querySelector('[data-message-id="actual-send"]');
  assert.equal(pulse.getAttribute('data-motion'), 'static');
  const before = [pulse.getAttribute('cx'), pulse.getAttribute('cy')];
  map.positions['root:worker'] = { x: 500, y: 40 };
  now = 100; renderMap(host.ownerDocument, host, map);
  assert.notDeepEqual([host.querySelector('[data-message-id="actual-send"]').getAttribute('cx'), host.querySelector('[data-message-id="actual-send"]').getAttribute('cy')], before);
  assert.equal(applyCanvasEvent(map, sent), false);
  assert.equal(host.querySelectorAll('[data-message-id="actual-send"]').length, 1);
  now = 900; renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelectorAll('[data-message-id]').length, 0);
});

test('the free canvas consumes the B01 store indexes and bilingual copy without changing resource or cluster records', () => {
  const snapshot = canvasFixture(), store = createStore();
  store.view = { ...snapshot, settings: { language: 'es' } };
  for (const item of snapshot.units) store.indexes.units.set(item.id, item);
  for (const item of snapshot.canvas.cards) store.indexes.canvasCards.set(item.id, item);
  for (const item of snapshot.canvas.groups) store.indexes.canvasGroups.set(item.id, item);
  for (const item of snapshot.canvas.connections) store.indexes.canvasConnections.set(item.id, item);
  store.indexes.groups.set('repository-cluster', { id: 'repository-cluster', title: 'Shop', members: ['root:lead', 'root:worker'] });
  const map = createMap({ store }), host = createHost();
  renderMap(host.ownerDocument, host, map);
  assert.ok(host.querySelector('[title="Esperando permiso"]'));
  assert.equal(map.canvasModel.frames.length, 0, 'no frame of the canvas is drawn');
  assert.equal(map.canvasModel.projects.length, 1);
  assert.equal(store.indexes.groups.size, 1);
  store.indexes.units.get('root:worker').unread = 0;
  store.view.waiting = [];
  store.indexes.canvasCards.delete('note');
  renderMap(host.ownerDocument, host, map);
  assert.equal(host.querySelector('[data-card-ref="note:note"]'), null);
  assert.equal(host.querySelectorAll('[data-badge]').length, 0);
  store.layout = { revision: 'canvas-r2', layout: { ...snapshot.layout, nodes: { ...snapshot.layout.nodes, 'root:worker': { x: -500, y: 0 } } } };
  renderMap(host.ownerDocument, host, map);
  assert.deepEqual(map.positions['root:worker'], { x: -500, y: 0 });
});

test('free canvas far/near hysteresis keeps names at a fixed size and transforms actual hit boxes', () => {
  const map = createMap({ snapshot: canvasFixture() }), host = createHost();
  for (const [zoom, detail] of [[1, 'near'], [0.7, 'near'], [0.699, 'far'], [0.75, 'far'], [0.78, 'far'], [0.781, 'near']]) {
    map.view.zoom = zoom;
    renderMap(host.ownerDocument, host, map);
    assert.equal(map.canvasFar.goal ? 'far' : 'near', detail);
    const node = host.querySelector('[data-card-ref="agent:root:lead"]');
    assert.equal(node.getAttribute('data-far'), String(detail === 'far'));
    if (detail === 'far') {
      assert.equal(Number.parseFloat(node.style.width), 64);
      assert.equal(node.children.find(child => child.getAttribute('class') === 'canvas-far-label').textContent, 'Lead');
    }
    const lead = map.canvasModel.byRef.get('agent:root:lead');
    const center = { x: lead.box.x + lead.box.w / 2, y: lead.box.y + lead.box.h / 2 };
    assert.equal(hitNode(center, [{ ...lead, id: 'lead' }], zoom).id, 'lead');
  }
});

// ---- B10: the pure rules of the canvas gestures, and how the card layout is saved.
import { CANVAS_ZOOM, boxesTouch, canvasFitView, canvasZoomAt, clampCanvasCoordinate, hitRing, ringPoints } from '../gui/app/map-geometry.mjs';
import { buildCanvasModel, canvasBoxes, canvasConnectionKind, selectedAgentIds, selectedMemberRefs } from '../gui/app/canvas-model.mjs';
import { flushLayout, queueLayoutPatch } from '../gui/app/map.mjs';

test('Fit shows every box with a margin, never closer than 115% and never farther than 40%, and centres them', () => {
  const rect = { width: 1024, height: 768 };
  const view = canvasFitView([{ x: 100, y: 50, w: 400, h: 200 }, { x: 700, y: 400, w: 200, h: 100 }], rect);
  assert.equal(view.zoom, 1.15, 'a small scene is not blown up past 115%');
  assert.equal(Math.round((100 + 800 / 2) * view.zoom + view.x), 512, 'centred on the stage horizontally');
  assert.equal(Math.round((50 + 450 / 2) * view.zoom + view.y), 384, 'centred vertically');
  const wide = canvasFitView([{ x: 0, y: 0, w: 1900, h: 300 }], rect);
  assert.equal(wide.zoom, (1024 - 96) / 1900);
  assert.ok(wide.zoom > CANVAS_ZOOM.min);
  assert.equal(canvasFitView([{ x: 0, y: 0, w: 4000, h: 300 }], rect).zoom, CANVAS_ZOOM.min, 'a scene wider than 40% can show is framed at 40%, not smaller');
  assert.equal(canvasFitView([{ x: 0, y: 0, w: 90000, h: 90000 }], rect).zoom, CANVAS_ZOOM.min);
  assert.deepEqual(canvasFitView([], rect), { x: 0, y: 0, zoom: 1 });
  const loose = canvasFitView([{ x: 0, y: 0, w: 2000, h: 1000 }], { width: 1024, height: 768 }, { margin: 96 });
  assert.equal(loose.zoom, (1024 - 192) / 2000);
});

test('zoom about a point keeps the world under it still and stays between 40% and 200%', () => {
  const rect = { left: 16, top: 16, width: 900, height: 600 }, view = { x: 30, y: -40, zoom: 1.25 }, client = { x: 400, y: 300 };
  const world = toWorld(client, rect, view);
  for (const zoom of [0.4, 0.77, 1.9, 2]) {
    const next = canvasZoomAt(view, rect, client, zoom), again = toWorld(client, rect, next);
    assert.ok(Math.abs(again.x - world.x) < 1e-9 && Math.abs(again.y - world.y) < 1e-9, `${zoom}`);
    assert.equal(next.zoom, zoom);
  }
  assert.equal(canvasZoomAt(view, rect, client, 9).zoom, 2);
  assert.equal(canvasZoomAt(view, rect, client, 0.01).zoom, 0.4);
  assert.equal(clampCanvasCoordinate(250000), 100000);
  assert.equal(clampCanvasCoordinate(-250000), -100000);
  assert.equal(clampCanvasCoordinate(12.5), 12.5);
});

test('a ring is found within eleven screen pixels of the middle of a side, at any zoom, and boxes touch only when they overlap', () => {
  const box = { x: 100, y: 100, w: 196, h: 88 };
  assert.deepEqual(ringPoints(box), { R: { x: 296, y: 144 }, L: { x: 100, y: 144 }, T: { x: 198, y: 100 }, B: { x: 198, y: 188 } });
  assert.equal(hitRing({ x: 300, y: 146 }, box, 1), 'R');
  assert.equal(hitRing({ x: 198, y: 96 }, box, 1), 'T');
  assert.equal(hitRing({ x: 310, y: 144 }, box, 1), null);
  assert.equal(hitRing({ x: 310, y: 144 }, box, 2), null, 'doubling the zoom halves the world distance covered, not the screen slop');
  assert.equal(hitRing({ x: 301, y: 144 }, box, 2), 'R');
  assert.equal(hitRing({ x: 300, y: 144 }, box, 0.5), 'R', 'zoomed out, the same screen slop reaches farther in the world');
  assert.equal(boxesTouch(box, { x: 290, y: 150, w: 50, h: 50 }), true);
  assert.equal(boxesTouch(box, { x: 296, y: 100, w: 50, h: 50 }), false, 'edges that only meet do not touch');
});

test('a connection is typed before any write: handoff, work in a repository, context from a board or a note, and the rest refused', () => {
  const model = buildCanvasModel(canvasFixture());
  const kind = (from, to) => canvasConnectionKind(model, from, to);
  assert.deepEqual([kind('agent:root:worker', 'agent:root:lead').ok, kind('agent:root:worker', 'agent:root:lead').kind], [true, 'handoff']);
  assert.equal(kind('agent:root:lead', 'agent:root:worker').ok, true, 'a handoff is not the lead it sits beside');
  assert.equal(kind('agent:root:lead', 'note:note').kind, 'context');
  const turned = kind('note:note', 'agent:root:worker');
  assert.deepEqual([turned.ok, turned.from, turned.to, turned.kind], [true, 'agent:root:worker', 'note:note', 'context']);
  // A repository and a board are not on the Map, so there is nothing to connect an agent to besides another agent or a note.
  for (const other of ['repository:repo', 'board:board']) assert.deepEqual(kind('agent:root:lead', other), { ok: false, reason: 'missing' }, other);
  for (const [from, to, reason] of [['agent:root:lead', 'agent:root:lead', 'same'], ['repository:repo', 'note:note', 'missing'], ['note:note', 'board:board', 'missing'],
    ['board:board', 'repository:repo', 'missing'], ['agent:root:lead', 'agent:root:ghost', 'missing'], ['agent:root:lead', 'note:missing', 'missing']]) assert.deepEqual(kind(from, to), { ok: false, reason }, `${from} to ${to}`);
  const taken = buildCanvasModel({ ...canvasFixture(), canvas: { ...canvasFixture().canvas, connections: [...canvasFixture().canvas.connections, { id: 'h', from: 'agent:root:lead', to: 'agent:root:worker', kind: 'handoff' }] } });
  assert.deepEqual(canvasConnectionKind(taken, 'agent:root:lead', 'agent:root:worker'), { ok: false, reason: 'exists' });
  assert.equal(canvasConnectionKind(taken, 'agent:root:worker', 'agent:root:lead').ok, true, 'the other direction is another handoff');
});

test('Fit, Message and Group read the cards that are drawn: boxes with frames, distinct agents, and members in model order', () => {
  const model = buildCanvasModel(canvasFixture());
  assert.equal(canvasBoxes(model).length, model.cards.length + model.projects.length + model.frames.length);
  assert.deepEqual(selectedAgentIds(model, ['root:worker', 'agent:root:lead', 'root:worker', 'note:note', 'repository:repo']).sort(), ['root:lead', 'root:worker']);
  assert.deepEqual(selectedMemberRefs(model, new Set(['note:note', 'root:worker', 'root:lead'])), ['agent:root:lead', 'agent:root:worker', 'note:note']);
  assert.deepEqual(selectedMemberRefs(model, new Set(['root:ghost'])), []);
});

test('moved agents and moved cards are saved together, each under its own key, with the revision the canvas holds', async () => {
  const calls = [], map = createMap({ snapshot: canvasFixture() });
  map.persist = true;
  map.transport = async operation => { calls.push(operation); return { data: { layout: { nodes: operation.body.nodes ?? {}, cards: operation.body.cards ?? {}, groups: {} }, revision: 'canvas-r2' } }; };
  queueLayoutPatch(map, 'root:worker', { x: 340, y: 70 });
  queueLayoutPatch(map, 'note:note', { x: 60, y: 320 });
  queueLayoutPatch(map, 'repository:repo', { x: 640, y: 210 });
  await flushLayout(map);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, { expectedRevision: 'canvas-r1', nodes: { 'root:worker': { x: 340, y: 70 } }, cards: { 'note:note': { x: 60, y: 320 }, 'repository:repo': { x: 640, y: 210 } } });
  assert.equal(map.authoritative.revision, 'canvas-r2');
  assert.deepEqual(map.positions['note:note'], { x: 60, y: 320 });
  assert.deepEqual(map.saved.cards['note:note'], { x: 60, y: 320 });
  assert.equal(map.pending.size, 0);
});

test('a card save that was refused for an old revision is read again and sent once more against the new one', async () => {
  const calls = [], map = createMap({ snapshot: canvasFixture() });
  map.persist = true;
  map.transport = async operation => {
    calls.push(operation);
    if (operation.method === 'GET') return { data: { layout: { nodes: {}, cards: { 'note:note': { x: 36, y: 300 } }, groups: {} }, revision: 'canvas-r5' } };
    if (operation.body.expectedRevision === 'canvas-r1') throw Object.assign(new Error('The record changed.'), { code: 'revision_conflict' });
    return { data: { layout: { nodes: {}, cards: operation.body.cards, groups: {} }, revision: 'canvas-r6' } };
  };
  queueLayoutPatch(map, 'note:note', { x: 80, y: 340 });
  await flushLayout(map);
  assert.deepEqual(calls.map(call => [call.method, call.body?.expectedRevision]), [['PATCH', 'canvas-r1'], ['GET', undefined], ['PATCH', 'canvas-r5']]);
  assert.deepEqual(calls[2].body.cards, { 'note:note': { x: 80, y: 340 } });
  assert.equal(map.layoutConflict, null);
  assert.equal(map.authoritative.revision, 'canvas-r6');
});

test('the zoom buttons and the wheel never leave 40% to 200% on the free canvas, while the old Map keeps its own range', () => {
  const map = createMap({ snapshot: canvasFixture() }), rect = { left: 0, top: 0, width: 760, height: 700 };
  for (let step = 0; step < 60; step += 1) wheelZoom(map, { clientX: 380, clientY: 350, deltaY: -1, preventDefault() {} }, rect);
  assert.equal(map.view.zoom, 2);
  for (let step = 0; step < 120; step += 1) wheelZoom(map, { clientX: 380, clientY: 350, deltaY: 1, preventDefault() {} }, rect);
  assert.equal(map.view.zoom, 0.4);
  const old = createMap({ units: [unit('a', 'a', 'executor', 'project', 'shop')], saved: { nodes: { a: { x: 0, y: 0 } }, groups: {} } });
  for (let step = 0; step < 60; step += 1) wheelZoom(old, { clientX: 380, clientY: 350, deltaY: -1, preventDefault() {} }, rect);
  assert.equal(old.view.zoom, 2.5);
});

test('Fit on the free canvas frames the cards and frames drawn, with a margin, in the stage it is given', () => {
  const map = createMap({ snapshot: canvasFixture() }), host = createHost();
  renderMap(host.ownerDocument, host, map);
  const view = fitMap(map, { left: 0, top: 0, width: 1024, height: 768 });
  const all = canvasBoxes(map.canvasModel), x1 = Math.min(...all.map(item => item.x)), x2 = Math.max(...all.map(item => item.x + item.w));
  const y1 = Math.min(...all.map(item => item.y)), y2 = Math.max(...all.map(item => item.y + item.h));
  assert.ok(view.zoom > 0.6 && view.zoom <= 1.15, `Fit chose ${Math.round(view.zoom * 100)}%`);
  assert.ok(x1 * view.zoom + view.x >= 47.5 && y1 * view.zoom + view.y >= 47.5 && x2 * view.zoom + view.x <= 976.5 && y2 * view.zoom + view.y <= 720.5);
  assert.ok(Math.abs((x1 + x2) / 2 * view.zoom + view.x - 512) < 0.5 && Math.abs((y1 + y2) / 2 * view.zoom + view.y - 384) < 0.5);
  assert.equal(map.autoFit, true);
});

test('Fit gives the same view whatever view it starts from, so the width of far names never shrinks it', () => {
  const map = createMap({ snapshot: canvasFixture() }), host = createHost(), rect = { left: 0, top: 0, width: 420, height: 700 };
  renderMap(host.ownerDocument, host, map);
  const first = { ...fitMap(map, rect) };
  for (const start of [{ x: 0, y: 0, zoom: 0.4 }, { x: 90, y: -30, zoom: 1.7 }, { x: 0, y: 0, zoom: 0.24 }]) {
    map.view = { ...start };
    renderMap(host.ownerDocument, host, map);
    assert.deepEqual(fitMap(map, rect), first, `from ${JSON.stringify(start)}`);
  }
  assert.ok(first.zoom >= CANVAS_ZOOM.min, 'never below the smallest zoom');
});
