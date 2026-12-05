import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { pick, routeAll } from '../gui/app/router.mjs';
import { buildCanvasModel, createCanvasActivity, liveCanvasActivity, recordCanvasActivity } from '../gui/app/canvas-model.mjs';
import { canvasRoutePoint } from '../gui/app/map-geometry.mjs';

test('the router is the lab router plus the one B10 fix for an obstructed corridor, byte for byte', async () => {
  const bytes = await readFile(new URL('../gui/app/router.mjs', import.meta.url));
  assert.equal(createHash('sha256').update(bytes).digest('hex'), 'e5f29fd0c0b04439ebca4fc80eeb6e21f1b21d97bee218c69e39932b1c6cef4d');
});

const inside = (point, box) => point[0] > box.x && point[0] < box.x + box.w && point[1] > box.y && point[1] < box.y + box.h;

test('the approved dense scene routes around every unrelated card and keeps directed arrows', () => {
  const boxes = [
    { key: 'lead', box: { x: 28, y: 150, w: 196, h: 88 } },
    { key: 'one', box: { x: 330, y: 64, w: 196, h: 88 } },
    { key: 'two', box: { x: 372, y: 256, w: 196, h: 88 } },
    { key: 'repo', box: { x: 612, y: 196, w: 92, h: 36 } },
    { key: 'board', box: { x: 560, y: 400, w: 118, h: 36 } },
    { key: 'note', box: { x: 36, y: 300, w: 176, h: 56 } },
  ];
  const pairs = [['lead', 'one'], ['lead', 'two'], ['one', 'repo'], ['two', 'repo'], ['two', 'board'], ['one', 'two']];
  const list = pairs.map(([ka, kb]) => ({ ka, kb, a: boxes.find(box => box.key === ka).box, b: boxes.find(box => box.key === kb).box }));
  const routes = routeAll(list, boxes);
  for (const [index, route] of routes.entries()) {
    const wire = list[index];
    assert.match(route.d, /^M[-\d.]+ [-\d.]+C/);
    assert.match(route.arrow, /^M.+L.+L.+Z$/);
    for (const obstacle of boxes.filter(box => box.key !== wire.ka && box.key !== wire.kb))
      for (let step = 1; step < 100; step += 1) assert.equal(inside(canvasRoutePoint(route, step / 100), obstacle.box), false, `${wire.ka} to ${wire.kb} crosses ${obstacle.key}`);
  }
});

test('all obstacle boxes reach the router, side anchors spread and moved endpoints reroute without displacement', () => {
  const a = { x: 0, y: 0, w: 196, h: 88 }, b = { x: 400, y: 0, w: 196, h: 88 };
  assert.deepEqual(pick(a, b), ['R', 'L']);
  const diagonal = { ...b, y: 60 };
  assert.notDeepEqual(pick(a, diagonal, [{ x: 200, y: 20, w: 50, h: 40 }]), pick(a, diagonal));
  const list = [-1, 0, 1].map((row, index) => ({ a, b: { ...b, y: row * 24 }, ka: 'a', kb: `b${index}` }));
  const routes = routeAll(list);
  assert.equal(new Set(routes.map(route => route.start[1])).size, 3);
  const saved = structuredClone(list);
  const moved = routeAll([{ ...list[0], a: { ...a, x: -80, y: 180 } }, ...list.slice(1)]);
  assert.notEqual(moved[0].d, routes[0].d);
  assert.equal(moved[0].arrow, routes[0].arrow, 'the arrow remains attached to the stationary target');
  const movedTarget = routeAll([{ ...list[0], b: { ...b, x: 600, y: 150 } }]);
  assert.notEqual(movedTarget[0].arrow, routes[0].arrow);
  assert.deepEqual(list, saved);
});

const crossings = (route, obstacles) => obstacles.flatMap(obstacle => Array.from({ length: 99 }, (_, step) => step + 1)
  .filter(step => inside(canvasRoutePoint(route, step / 100), obstacle.box)).map(() => obstacle.key));

test('a connection between two horizontally aligned cards goes around the card between them', () => {
  const a = { x: 0, y: 0, w: 196, h: 88 }, b = { x: 400, y: 0, w: 196, h: 88 }, obstacle = { x: 260, y: 16, w: 70, h: 56 };
  const boxes = [{ key: 'a', box: a }, { key: 'b', box: b }, { key: 'obstacle', box: obstacle }];
  const before = structuredClone(boxes);
  const [route] = routeAll([{ a, b, ka: 'a', kb: 'b' }], boxes);
  assert.deepEqual(crossings(route, boxes.slice(2)), [], 'the route enters the card between the two');
  assert.match(route.arrow, /^M.+L.+L.+Z$/);
  assert.deepEqual(boxes, before, 'the cards are never moved to hide the corridor');
});

test('a card as wide as the gap between two aligned cards, and a column of them, are still avoided', () => {
  const a = { x: 0, y: 0, w: 196, h: 88 }, b = { x: 600, y: 0, w: 196, h: 88 };
  for (const obstacle of [{ x: 300, y: 0, w: 196, h: 88 }, { x: 300, y: -60, w: 196, h: 208 }]) {
    const boxes = [{ key: 'a', box: a }, { key: 'b', box: b }, { key: 'wide', box: obstacle }];
    const [route] = routeAll([{ a, b, ka: 'a', kb: 'b' }], boxes);
    assert.deepEqual(crossings(route, boxes.slice(2)), [], JSON.stringify(obstacle));
  }
  const top = { x: 0, y: 0, w: 196, h: 88 }, bottom = { x: 0, y: 400, w: 196, h: 88 }, middle = { x: 0, y: 200, w: 196, h: 88 };
  const boxes = [{ key: 'top', box: top }, { key: 'bottom', box: bottom }, { key: 'middle', box: middle }];
  const [vertical] = routeAll([{ a: top, b: bottom, ka: 'top', kb: 'bottom' }], boxes);
  assert.deepEqual(crossings(vertical, boxes.slice(2)), []);
});

test('with no card in the way the aligned route stays the straight one, and every obstacle box is considered', () => {
  const a = { x: 0, y: 0, w: 196, h: 88 }, b = { x: 400, y: 0, w: 196, h: 88 };
  assert.deepEqual(pick(a, b, []), ['R', 'L']);
  const [clear] = routeAll([{ a, b, ka: 'a', kb: 'b' }], [{ key: 'a', box: a }, { key: 'b', box: b }]);
  assert.deepEqual([clear.s1, clear.s2], ['R', 'L']);
  const two = [{ key: 'one', box: { x: 230, y: 10, w: 60, h: 60 } }, { key: 'two', box: { x: 310, y: 10, w: 60, h: 60 } }];
  const boxes = [{ key: 'a', box: a }, { key: 'b', box: b }, ...two];
  const [route] = routeAll([{ a, b, ka: 'a', kb: 'b' }], boxes);
  assert.deepEqual(crossings(route, two), []);
});

function connected() {
  return { units: [{ id: 'root:a', unit: 'a', role: 'executor' }, { id: 'root:b', unit: 'b', role: 'executor' }],
    groups: [{ id: 'team', title: 'Team', members: ['root:a', 'root:b'], link: { kind: 'none' } }],
    layout: { nodes: { 'root:a': { x: 0, y: 0 }, 'root:b': { x: 400, y: 0 } } },
    canvas: { connections: [{ id: 'edge', kind: 'handoff', from: 'agent:root:a', to: 'agent:root:b' }] } };
}

test('far links are straight and meet transformed circle boundaries while notes remain obstacles', () => {
  const snapshot = connected();
  snapshot.canvas.cards = [{ id: 'memo', kind: 'note', title: 'Memo', text: 'Keep the scope.' }];
  snapshot.layout.cards = { 'note:memo': { x: 220, y: 300 } };
  const near = buildCanvasModel(snapshot), far = buildCanvasModel(snapshot, { far: 1 });
  assert.match(near.connections[0].route.d, /C/);
  assert.match(far.connections[0].route.d, /L/);
  assert.doesNotMatch(far.connections[0].route.d, /C/);
  assert.deepEqual(far.connections[0].route.start, [130, 44]);
  assert.deepEqual(far.byRef.get('note:memo').box, { x: 295, y: 315, w: 26, h: 26, round: false });
  const moved = buildCanvasModel(snapshot, { far: 1, positions: { 'root:b': { x: 600, y: 100 } } });
  assert.notEqual(moved.connections[0].route.d, far.connections[0].route.d);
});

test('only live service sends start activity, delivery updates never replay it and reverse sends travel back', () => {
  const model = buildCanvasModel(connected()), activity = createCanvasActivity();
  assert.deepEqual(liveCanvasActivity(activity, 0), []);
  const event = { name: 'message.created', envelope: { data: { message: { id: 'message', fromId: 'root:a', recipientIds: ['root:b'] } } } };
  assert.equal(recordCanvasActivity(activity, { name: 'session.changed' }, model, 0), false);
  assert.equal(recordCanvasActivity(activity, event, model, 0), true);
  assert.equal(recordCanvasActivity(activity, event, model, 100), false);
  assert.equal(recordCanvasActivity(activity, { name: 'notification.changed', envelope: { data: { noticeKey: 'message:root:b', unitId: 'root:b', state: 'submitted' } } }, model, 200), false);
  assert.equal(activity.notices.get('message\0edge'), 'submitted');
  assert.equal(liveCanvasActivity(activity, 899).length, 1);
  assert.equal(liveCanvasActivity(activity, 900).length, 0);
  assert.equal(activity.seen.size + activity.notices.size + activity.messages.size, 0);
  const reverse = { name: 'message.created', envelope: { data: { message: { id: 'reply', fromId: 'root:b', toId: 'root:a' } } } };
  assert.equal(recordCanvasActivity(activity, reverse, model, 1000), true);
  assert.equal(liveCanvasActivity(activity, 1000)[0].reverse, true);
  assert.equal(recordCanvasActivity(activity, { name: 'message.created', envelope: { data: { message: { id: 'outside', fromId: 'root:master', recipientIds: ['root:a'] } } } }, model, 1000), false);
});

test('a send to several recipients starts each connected route once and ignores unrelated relationships', () => {
  const snapshot = connected();
  snapshot.units.push({ id: 'root:c', unit: 'c', role: 'executor' });
  snapshot.groups[0].members.push('root:c');
  snapshot.canvas.connections.push({ id: 'lead', kind: 'lead', from: 'agent:root:a', to: 'agent:root:c', derived: true });
  const model = buildCanvasModel(snapshot), activity = createCanvasActivity();
  const event = { name: 'notification.changed', envelope: { data: { state: 'updated', message: {
    id: 'fanout', fromId: 'root:a', toId: 'chat:group', recipientIds: ['root:b', 'root:c'], delivery: { state: 'delivered' },
  } } } };
  assert.equal(recordCanvasActivity(activity, event, model, 100), true);
  assert.equal(liveCanvasActivity(activity, 100).length, 2);
  assert.equal(activity.notices.get('fanout\0edge'), 'delivered');
  assert.equal(recordCanvasActivity(activity, event, model, 200), false);
});

test('a message uses one route when an explicit handoff and a derived lead share its endpoints', () => {
  const snapshot = connected();
  snapshot.canvas.connections.unshift({ id: 'authority', kind: 'lead', from: 'agent:root:a', to: 'agent:root:b', derived: true });
  const model = buildCanvasModel(snapshot), activity = createCanvasActivity();
  recordCanvasActivity(activity, { name: 'message.created', envelope: { data: { message: { id: 'one-send', fromId: 'root:a', recipientIds: ['root:b'] } } } }, model, 0);
  assert.equal(liveCanvasActivity(activity, 0).length, 1);
  assert.equal(liveCanvasActivity(activity, 0)[0].edgeId, 'edge');
});

test('D1-8 the activity model stays bounded by the live pulses and keeps no message body', () => {
  const model = buildCanvasModel(connected()), activity = createCanvasActivity();
  for (let index = 0; index < 10000; index++) {
    const now = index * 1000;
    const message = { id: `message-${index}`, fromId: 'root:a', recipientIds: ['root:b'], body: 'secret body '.repeat(50), delivery: { state: 'stored' } };
    recordCanvasActivity(activity, { name: 'message.created', envelope: { data: { message } } }, model, now);
    recordCanvasActivity(activity, { name: 'notification.changed', envelope: { data: { message, state: 'delivered' } } }, model, now + 10);
    liveCanvasActivity(activity, now);
  }
  const live = liveCanvasActivity(activity, 9999000).length;
  assert.equal(live, 1);
  for (const key of ['messages', 'seen', 'pulses', 'notices']) assert.ok(activity[key].size <= live, `${key} holds ${activity[key].size}`);
  assert.equal(JSON.stringify([...activity.messages.values()]).includes('secret body'), false);
  assert.equal(liveCanvasActivity(activity, 9999000 + 900).length, 0);
  for (const key of ['messages', 'seen', 'pulses', 'notices']) assert.equal(activity[key].size, 0, key);
});
