import './relay-local-state.mjs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEventBus } from '../engine/service/events.mjs';
import { startService, stopService } from '../engine/service/service.mjs';
import { createChat } from '../engine/service/chats.mjs';
import { createCanvasCard, createCanvasGroup, patchCanvasCard, patchCanvasGroup, readCanvas, removeCanvasRecord } from '../engine/service/canvas.mjs';
import { createCanvasConnection } from '../engine/service/canvas-connections.mjs';
import { importedSidecarEvents } from '../engine/service/import-events.mjs';
import { commitChange, readBytes, revisionOf } from '../engine/service/store.mjs';
import { createComment, createText, replyComment, writeAttachments } from '../engine/service/editors.mjs';
import { createApi } from '../gui/app/api.mjs';
import { applyEvent, createStore, loadSnapshot, setDraft } from '../gui/app/state.mjs';
import { applyPack } from '../engine/sync/apply.mjs';
import { readHead, readOriginPack } from '../engine/sync/origin.mjs';
import { stageTransaction } from '../engine/sync/store.mjs';
import { makeCoreFixture, dispose } from './core-fixture.mjs';

// A loaded suite still has to deliver the import; stop only once that is true, or after this ceiling.
async function waitFor(read, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await read();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('The imported event did not arrive.');
}

test('imported canvas records invalidate the canvas without reading or publishing note content', async () => {
  const id = randomUUID();
  for (const collection of ['cards', 'groups', 'connections']) {
    for (const operation of ['write', 'delete']) {
      assert.deepEqual(await importedSidecarEvents({}, { operation, target: { kind: 'mind', path: `user/gui/canvas/${collection}/${id}.json` } }), { events: [], collections: ['canvas'] });
    }
  }
  assert.deepEqual(await importedSidecarEvents({}, { target: { kind: 'mind', path: `user\\gui\\canvas\\cards\\${id}.json` } }), { events: [], collections: ['canvas'] });
  for (const file of [`user/gui/canvas/cards/${id}.conflict-ALPHA.json`, 'user/gui/canvas/cards/other.json', `user/gui/canvas/other/${id}.json`]) {
    assert.equal(await importedSidecarEvents({}, { target: { kind: 'mind', path: file } }), null);
  }
});

test('imported layout changes refresh canvas frame geometry as well as existing unit positions', async () => {
  const layout = { layout: { nodes: {}, groups: {}, cards: {}, frames: {} }, revision: 'layout-revision' };
  const context = { batch: { detail: async name => { assert.equal(name, 'layout'); return layout; } } };
  assert.deepEqual(await importedSidecarEvents(context, { target: { kind: 'mind', path: 'user/gui/layout.json' } }), {
    events: [{ name: 'layout.changed', data: layout }], collections: ['units', 'canvas'],
  });
});

test('two cores project imported tasks, encoded notices and editor sidecars once, then restart quietly', async t => {
  const left = await makeCoreFixture({ machine: 'ALPHA' });
  const right = await makeCoreFixture({ machine: 'BRAVO' });
  const origin = path.join(left.root, 'origin');
  await mkdir(origin);
  let a, b;
  t.after(async () => { await stopService(a); await stopService(b); await dispose(right); await dispose(left); });
  for (const fixture of [left, right]) {
    fixture.store.confineRoot = os.tmpdir();
    await mkdir(path.join(fixture.paths.mind, 'user/state'), { recursive: true });
    await writeFile(path.join(fixture.paths.mind, 'user/state/master.md'), 'unit: master\nrole: master\nstate: in\n\nReady.\n');
    fixture.project = path.join(fixture.root, 'shop');
    await mkdir(fixture.project);
  }
  const options = fixture => ({ store: fixture.store, paths: { ...fixture.paths, origin }, projects: [{ name: 'shop', localPath: fixture.project }], now: Date.now, clients: [] });
  async function start(fixture, bus = createEventBus({ machine: fixture.machine, mind: fixture.paths.mind })) {
    const service = await startService({ ...options(fixture), bus, env: fixture.env, guardPort: 0, userKey: fixture.machine });
    // Every publication in this scenario has an explicit flush; do not let an
    // automatic flush capture an earlier batch while the next mutation is staged.
    await service.runtime.pulse.close().done;
    await service.runtime.reconciling;
    return { ...service, bus };
  }
  a = await start(left);
  b = await start(right);
  const frames = [];
  const principal = { stableId: randomUUID(), audience: 'desktop', unitId: 'root:master' };
  const subscriber = b.bus.subscribe(principal, {}, frame => frames.push(frame));
  const context = { ...options(left), paths: a.runtime.paths, sync: a.runtime.sync, pulse: a.runtime.pulse, ledger: a.runtime.ledger, bus: a.bus, principal };
  const created = await createChat(context, { members: ['root:master'], title: 'Imported notices' });
  await a.runtime.pulse.flush();
  await waitFor(() => frames.some(frame => frame.name === 'chat.changed'));
  const noticeId = randomUUID();
  const changes = await stageTransaction(a.runtime.sync, [
    { target: { kind: 'mind', path: 'user/projects/shop/tasks/001-release.md' }, bytes: Buffer.from('id: 001\nstatus: review\nfrom: master\nto: master\n\n## Request\nCheck the release.\n\n## Report\nReady.\n') },
    { target: { kind: 'mind', path: `user/relay/chats/${created.chat.id}/encoded-task-notice.md` }, bytes: Buffer.from(`id: ${noticeId}\nfrom: master\nto: ${created.chat.id}\nmachine: ALPHA\nsubject: Review task\nkind: task\n\nReady for review.\n`) },
  ]);
  await a.runtime.pulse.changed(changes.map(change => change.id));
  await a.runtime.pulse.flush();
  await waitFor(() => frames.some(frame => frame.name === 'task.changed') && frames.some(frame => frame.name === 'message.created' && frame.data.data.message.id === noticeId));
  const task = frames.find(frame => frame.name === 'task.changed');
  assert.equal(task.data.data.task.id, 'project:shop:001');
  assert.equal(task.data.data.task.status, 'review');
  assert.equal(task.data.source.kind, 'sync');
  assert.equal(frames.filter(frame => frame.name === 'message.created' && frame.data.data.message.id === noticeId).length, 1);
  assert.ok(frames.some(frame => frame.name === 'view.changed' && frame.data.data.collections.includes('waiting') && frame.data.data.collections.includes('tasks')));
  const text = await createText(context, { project: 'shop', path: 'docs/release.json', document: { v: 1, rev: 1, title: 'Release', langs: ['en'], pages: [{ k: 'Intro', en: 'Welcome' }] } });
  const attachment = await writeAttachments(context, text.id, { attached: ['root:master'], expectedRevision: null });
  const comment = await createComment(context, text.id, { text: 'Review this', expectedRevision: text.revision, expectedCommentsRevision: text.commentsRevision, anchor: { k: 'Intro', lang: 'en', start: 0, end: 7, quote: 'Welcome' } });
  await replyComment(context, text.id, comment.thread.id, { text: 'Checked', expectedCommentsRevision: comment.commentsRevision });
  await a.runtime.pulse.flush();
  await waitFor(() => frames.some(frame => frame.name === 'comment.changed' && frame.data.data.thread.messages.length === 2));
  await b.runtime.reconciling;
  assert.ok(frames.some(frame => frame.name === 'editor.attachments.changed' && frame.data.data.revision === attachment.revision));
  assert.equal(b.runtime.lastError, null);
  const importedCount = () => frames.filter(frame => frame.data.source.kind === 'sync').length;
  const count = importedCount();
  const head = await readHead(a.runtime.origin, 'ALPHA');
  const pack = await readOriginPack(a.runtime.origin, 'ALPHA', head.sequence);
  const replay = await applyPack(b.runtime.sync, pack, { projects: b.runtime.sync.projects });
  assert.equal(replay.replayed, true);
  await b.runtime.reconciling;
  assert.equal(importedCount(), count);
  b.bus.release(subscriber);
  await stopService(b);
  const restartedEvents = [];
  const bus = createEventBus({ machine: 'BRAVO', mind: right.paths.mind });
  bus.subscribe({ ...principal, stableId: randomUUID() }, {}, frame => restartedEvents.push(frame));
  b = await start(right, bus);
  await b.runtime.reconciling;
  assert.equal(restartedEvents.filter(frame => frame.data.source.kind === 'sync').length, 0);
  assert.equal(b.runtime.lastError, null);
  assert.match(await readFile(path.join(right.paths.mind, 'user/projects/shop/tasks/001-release.md'), 'utf8'), /status: review/);
  await stopService(a);
  a = await start(left);
  assert.equal(a.runtime.lastError, null);
});

test('remote canvas changes refresh snapshot and paged clients, preserve drafts and replay quietly', async t => {
  const left = await makeCoreFixture({ machine: 'ALPHA' });
  const right = await makeCoreFixture({ machine: 'BRAVO' });
  const origin = path.join(left.root, 'origin');
  await mkdir(origin);
  let a, b;
  t.after(async () => { await stopService(a); await stopService(b); await dispose(right); await dispose(left); });
  for (const fixture of [left, right]) {
    fixture.store.confineRoot = os.tmpdir();
    await mkdir(path.join(fixture.paths.mind, 'user/state'), { recursive: true });
    await writeFile(path.join(fixture.paths.mind, 'user/state/master.md'), 'unit: master\nrole: master\nstate: in\n\nReady.\n');
    await writeFile(path.join(fixture.paths.mind, 'user/state/one.md'), 'unit: one\nunit-id: root:one\nrole: executor\nstate: out\nmachine: ALPHA\n\n');
  }
  const options = fixture => ({ store: fixture.store, paths: { ...fixture.paths, origin }, now: Date.now, clients: [], projects: [] });
  async function start(fixture) {
    const bus = createEventBus({ machine: fixture.machine, mind: fixture.paths.mind });
    const service = await startService({ ...options(fixture), bus, env: fixture.env, guardPort: 0, userKey: fixture.machine });
    await service.runtime.pulse.close().done;
    await service.runtime.reconciling;
    return { ...service, bus };
  }
  a = await start(left);
  b = await start(right);
  const principal = { stableId: randomUUID(), audience: 'desktop', unitId: 'root:master' };
  const contextOf = (fixture, service) => ({ ...options(fixture), paths: service.runtime.paths, sync: service.runtime.sync,
    pulse: service.runtime.pulse, ledger: service.runtime.ledger, bus: service.bus, principal });
  const writer = contextOf(left, a), reader = contextOf(right, b);
  const frames = [];
  const subscription = b.bus.subscribe(principal, {}, frame => frames.push(frame));
  t.after(() => b.bus.release(subscription));
  const requests = [];
  const api = createApi({ location: { origin: 'http://127.0.0.1', hash: '' }, fetch: async url => {
    const target = new URL(url).pathname;
    assert.ok(['/api/v1/view', '/api/v1/canvas'].includes(target));
    requests.push(target);
    const canvas = await readCanvas(reader);
    return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data: target.endsWith('/canvas') ? canvas : { canvas },
      meta: { requestId: 'fixture', readAt: new Date().toISOString(), eventCursor: b.bus.captureCursor(), sync: 'local' } }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  api.token = 'fixture';
  const snapshot = createStore(), paged = createStore();
  await loadSnapshot(snapshot, api);
  paged.mode = 'paged';
  const clients = [snapshot, paged];
  const canvasFrames = () => frames.filter(frame => frame.name === 'view.changed' && frame.data.source.kind === 'sync' && frame.data.data.collections.includes('canvas'));
  const layoutRevision = async () => revisionOf(await readBytes(writer.store, path.join(writer.paths.mind, 'user/gui/layout.json')));
  async function replicate(mutate, timeoutMs = 30000) {
    const before = canvasFrames().length;
    const result = await mutate();
    await a.runtime.pulse.flush();
    await waitFor(() => {
      if (b.runtime.lastError) throw b.runtime.lastError;
      return canvasFrames().length > before;
    }, timeoutMs);
    await b.runtime.reconciling;
    const received = canvasFrames().slice(before);
    assert.equal(received.length, 1);
    for (const frame of received) for (const client of clients) await applyEvent(client, api, { name: frame.name, envelope: frame.data });
    assert.equal(b.runtime.lastError, null);
    assert.equal(requests.at(-1), '/api/v1/canvas');
    return result;
  }
  const card = await replicate(() => createCanvasCard(writer, { kind: 'note', title: 'Shipping', text: 'Private canvas context.' }));
  const edge = await replicate(() => createCanvasConnection(writer, { kind: 'context', from: 'agent:root:one', to: card.ref }));
  for (const client of clients) {
    assert.equal(client.indexes.canvasCards.get(card.id).text, card.text);
    assert.equal(client.indexes.canvasConnections.get(edge.id).to, card.ref);
    setDraft(client, card.ref, 'Local draft.');
  }
  const group = await replicate(() => createCanvasGroup(writer, { title: 'Release', members: [card.ref] }));
  for (const client of clients) {
    assert.deepEqual(client.indexes.canvasGroups.get(group.id).members, [card.ref]);
    assert.equal(client.indexes.groups.has(group.id), false);
  }
  const edited = await replicate(() => patchCanvasCard(writer, card.id, { text: 'Updated context.', expectedRevision: card.revision }));
  for (const client of clients) {
    assert.equal(client.indexes.canvasCards.get(card.id).text, edited.text);
    assert.equal(client.drafts.get(card.ref), 'Local draft.');
    assert.equal(client.conflicts.get(card.ref).revision, edited.revision);
  }
  const moved = await replicate(async () => patchCanvasGroup(writer, group.id, { move: { x: 40, y: -10 }, expectedRevision: group.revision,
    expectedLayoutRevision: await layoutRevision() }));
  for (const client of clients) assert.deepEqual(client.indexes.canvasGroups.get(group.id).frame, { x: 16, y: -58, width: 224, height: 128 });
  await replicate(async () => removeCanvasRecord(writer, 'groups', group.id, { expectedRevision: moved.revision, expectedLayoutRevision: await layoutRevision() }));
  await replicate(async () => removeCanvasRecord(writer, 'cards', card.id, { expectedRevision: edited.revision, expectedLayoutRevision: await layoutRevision() }));
  for (const client of clients) {
    assert.equal(client.indexes.canvasCards.size, 0);
    assert.equal(client.indexes.canvasGroups.size, 0);
    assert.equal(client.indexes.canvasConnections.size, 0);
    assert.equal(client.drafts.get(card.ref), 'Local draft.');
    assert.deepEqual(client.conflicts.get(card.ref), { revision: null, deleted: true });
  }
  assert.equal(JSON.stringify(canvasFrames()).includes('Private canvas context.'), false);
  assert.equal(JSON.stringify(canvasFrames()).includes('Updated context.'), false);
  await replicate(async () => {
    const at = new Date(writer.now()).toISOString();
    const entries = Array.from({ length: 201 }, (_, index) => {
      const id = randomUUID(), resource = `user/gui/canvas/cards/${id}.json`;
      return { resource, recordPath: path.join(writer.paths.mind, resource), beforeRevision: null,
        afterBytes: Buffer.from(JSON.stringify({ format: 'onem1nd-canvas-card-v1', id, kind: 'note', title: `Bulk ${index}`, text: 'Bulk context.', createdAt: at, updatedAt: at, deleted: false, machine: 'ALPHA' })) };
    });
    await commitChange(writer, { id: randomUUID(), entries, events: [] });
  }, 120000);
  for (const client of clients) assert.equal(client.indexes.canvasCards.size, 201);
  const beforeReplay = canvasFrames().length;
  const head = await readHead(a.runtime.origin, 'ALPHA');
  const pack = await readOriginPack(a.runtime.origin, 'ALPHA', head.sequence);
  assert.equal((await applyPack(b.runtime.sync, pack, { projects: b.runtime.sync.projects })).replayed, true);
  await b.runtime.reconciling;
  assert.equal(canvasFrames().length, beforeReplay);
});
