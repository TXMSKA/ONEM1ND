import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { adaptCanvasLayout, createCanvasCard, createCanvasGroup, parseCanvasRef, patchCanvasCard, patchCanvasGroup, readCanvas, removeCanvasRecord, validateCanvasBundle } from '../engine/service/canvas.mjs';
import { patchLayout } from '../engine/service/units.mjs';
import { createStore, readBytes, recoverTransactions, revisionOf } from '../engine/service/store.mjs';
import { listStaged, openSync } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function setup(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, principal: { audience: 'desktop' } };
  await mkdir(path.join(fixture.paths.mind, 'user/state'), { recursive: true });
  for (const [name, role] of [['one', 'executor'], ['overseer', 'overseer']]) await writeFile(path.join(fixture.paths.mind, `user/state/${name}.md`), `unit: ${name}\nunit-id: root:${name}\nrole: ${role}\nstate: out\nmachine: DESKTOP\n\n`);
  return { fixture, context };
}
const note = (context, extra = {}) => createCanvasCard(context, { kind: 'note', title: 'Shipping', text: 'Check the total.', ...extra });
const layoutRevision = async context => revisionOf(await readBytes(context.store, path.join(context.paths.mind, 'user/gui/layout.json')));

test('notes and empty frames persist across a service-store restart without creating chats or Void documents', async t => {
  const { fixture, context } = await setup(t);
  const card = await note(context, { position: { x: 12, y: -20 }, expectedLayoutRevision: null });
  const group = await createCanvasGroup(context, { title: 'Team', members: [], position: { x: 50, y: 80 }, expectedLayoutRevision: await layoutRevision(context) });
  const store = createStore({ root: fixture.root, mindPath: context.paths.mind, localDirectory: context.paths.localDirectory, confineRoot: fixture.root, now: context.now });
  store.aclRunner = fixture.store.aclRunner;
  const after = await readCanvas({ ...context, store });
  assert.equal(after.cards[0].id, card.id);
  assert.equal(after.groups[0].id, group.id);
  assert.deepEqual(after.groups[0].frame, { x: 50, y: 80, width: 244, height: 160 });
  for (const relative of ['user/gui/groups', 'user/relay/chats', 'docs/flows']) await assert.rejects(readFile(path.join(context.paths.mind, relative)), { code: 'ENOENT' });
});

test('old layout adaptation preserves every existing node and cluster and typed position patches do not rearrange them', async t => {
  const { context } = await setup(t);
  const old = { format: 'hivem1nd-layout-v1', nodes: { 'root:one': { x: 100, y: 70 } }, groups: { 'project:shop': { x: 4, y: 9, collapsed: true } } };
  await mkdir(path.join(context.paths.mind, 'user/gui'), { recursive: true });
  await writeFile(path.join(context.paths.mind, 'user/gui/layout.json'), JSON.stringify(old));
  const card = await note(context);
  await patchLayout(context, { cards: { [card.ref]: { x: -50, y: 40 } }, expectedRevision: await layoutRevision(context) });
  const saved = JSON.parse(await readFile(path.join(context.paths.mind, 'user/gui/layout.json')));
  assert.deepEqual(saved.nodes, old.nodes); assert.deepEqual(saved.groups, old.groups);
  assert.deepEqual(adaptCanvasLayout(old), { ...old, cards: {}, frames: {} });
  const before = await layoutRevision(context);
  for (const cards of [{ 'note:../../bad': { x: 0, y: 0 } }, { [`board:${card.id}`]: { x: 0, y: 0 } }, { [card.ref]: { x: Infinity, y: 0 } }]) await assert.rejects(patchLayout(context, { cards, expectedRevision: before }), { status: 422 });
  assert.equal(await layoutRevision(context), before);
});

test('mixed frame movement commits one delta for all members and keeps repository-cluster membership untouched', async t => {
  const { context } = await setup(t);
  const card = await note(context, { position: { x: 10, y: 20 }, expectedLayoutRevision: null });
  await patchLayout(context, { nodes: { 'root:one': { x: 100, y: 200 } }, expectedRevision: await layoutRevision(context) });
  const group = await createCanvasGroup(context, { title: 'Team', members: ['agent:root:one', card.ref] });
  const before = await layoutRevision(context);
  await patchCanvasGroup(context, group.id, { move: { x: 15, y: -5 }, expectedRevision: group.revision, expectedLayoutRevision: before });
  const saved = JSON.parse(await readFile(path.join(context.paths.mind, 'user/gui/layout.json')));
  assert.deepEqual(saved.nodes['root:one'], { x: 115, y: 195 });
  assert.deepEqual(saved.cards[card.ref], { x: 25, y: 15 });
  assert.deepEqual((await readCanvas(context)).groups[0].members, ['agent:root:one', card.ref]);
  assert.match(await readFile(path.join(context.paths.mind, 'user/state/one.md'), 'utf8'), /unit-id: root:one/);
  await assert.rejects(readFile(path.join(context.paths.mind, `user/gui/groups/${group.id}.json`)), { code: 'ENOENT' });
});

test('a frame move interrupted between records recovers all positions and stages the complete journal exactly once', async t => {
  const { context } = await setup(t);
  const card = await note(context, { position: { x: 10, y: 20 }, expectedLayoutRevision: null });
  const group = await createCanvasGroup(context, { title: 'Team', members: [card.ref, 'agent:root:one'] });
  const before = await layoutRevision(context);
  context.store.fault = { afterRenames: 1 };
  await assert.rejects(patchCanvasGroup(context, group.id, { move: { x: 40, y: 50 }, expectedRevision: group.revision, expectedLayoutRevision: before }), { code: 'injected_crash' });
  await recoverTransactions(context.store);
  const saved = JSON.parse(await readFile(path.join(context.paths.mind, 'user/gui/layout.json')));
  assert.deepEqual(saved.cards[card.ref], { x: 50, y: 70 });
  assert.deepEqual(saved.nodes['root:one'], { x: 40, y: 50 });
  const sync = openSync({ store: context.store, paths: context.paths, now: context.now });
  const staged = await listStaged(sync);
  const moved = staged.filter(change => change.baseHash === before);
  assert.equal(moved.length, 1);
  assert.equal(staged.filter(change => change.transactionId === moved[0].transactionId).length, 2);
  await recoverTransactions(context.store);
  assert.equal((await listStaged(sync)).length, staged.length);
});

test('stale note and frame revisions reject the whole mutation without losing text or coordinates', async t => {
  const { context } = await setup(t);
  const card = await note(context, { position: { x: 1, y: 2 }, expectedLayoutRevision: null });
  const updated = await patchCanvasCard(context, card.id, { text: 'Current text.', expectedRevision: card.revision });
  await assert.rejects(patchCanvasCard(context, card.id, { text: 'Stale text.', expectedRevision: card.revision }), { code: 'revision_conflict' });
  const group = await createCanvasGroup(context, { title: 'Team', members: [card.ref] });
  await assert.rejects(patchCanvasGroup(context, group.id, { move: { x: 1, y: 2 }, expectedRevision: group.revision, expectedLayoutRevision: null }), { code: 'revision_conflict' });
  assert.equal((await readCanvas(context)).cards[0].text, updated.text);
  assert.equal((await readCanvas(context)).groups[0].revision, group.revision);
});

test('malformed, dangling, duplicate, Overseer and wrong-kind references never create a group', async t => {
  const { context } = await setup(t);
  const card = await note(context);
  for (const members of [['root:one'], ['agent:root:missing'], ['agent:root:overseer'], ['agent:root:master'], [card.ref, card.ref], [`board:${card.id}`], [`note:${randomUUID()}`], ['note:../private'], null]) {
    await assert.rejects(createCanvasGroup(context, { title: 'Invalid', members }), { status: 422 });
  }
  assert.deepEqual((await readCanvas(context)).groups, []);
  assert.throws(() => parseCanvasRef('agent:root:one:extra'), { status: 422 });
});

test('card resources resolve canonical repositories and registered boards and reject private paths or duplicate presence', async t => {
  const { context } = await setup(t);
  const resourceId = randomUUID();
  context.projects = [{ name: 'shop', localPath: context.paths.localDirectory }];
  await mkdir(path.join(context.paths.mind, 'user/gui'), { recursive: true });
  await writeFile(path.join(context.paths.mind, 'user/gui/resources.json'), JSON.stringify({ format: 'hivem1nd-resources-v1', resources: [{ id: resourceId, kind: 'blueprint', project: 'shop', path: 'docs/flows/one.json' }] }));
  for (const input of [{ kind: 'repository', resourceId: 'shop' }, { kind: 'board', resourceId }]) {
    await createCanvasCard(context, input);
    await assert.rejects(createCanvasCard(context, input), { code: 'invalid_canvas' });
  }
  for (const input of [{ kind: 'repository', resourceId: 'C:/private' }, { kind: 'board', resourceId: randomUUID() }, { kind: 'note', title: 'Note', text: 'Plain', localPath: 'private' }]) await assert.rejects(createCanvasCard(context, input), { status: 422 });
  assert.equal((await readCanvas(context)).cards.length, 2);
});

test('note bounds and desktop authority apply to domain writes and private readers receive no canvas text', async t => {
  const { context } = await setup(t);
  for (const text of ['<script>unsafe</script>', '\u0000']) await assert.rejects(note(context, { text }), { code: 'invalid_canvas' });
  await assert.rejects(note(context, { text: 'x'.repeat(64001) }), { code: 'canvas_limit' });
  await note(context);
  for (const audience of ['agent', 'phone']) {
    const scoped = { ...context, principal: { audience } };
    await assert.rejects(note(scoped), { code: 'forbidden' });
    assert.deepEqual(await readCanvas(scoped), { cards: [], groups: [] });
  }
});

test('removing a card atomically prunes its frame memberships and layout but keeps the resource tombstone', async t => {
  const { context } = await setup(t);
  const card = await note(context, { position: { x: 1, y: 2 }, expectedLayoutRevision: null });
  const group = await createCanvasGroup(context, { title: 'Team', members: [card.ref] });
  const removed = await removeCanvasRecord(context, 'cards', card.id, { expectedRevision: card.revision, expectedLayoutRevision: await layoutRevision(context) });
  assert.equal(removed.deleted, true);
  const canvas = await readCanvas(context);
  assert.deepEqual(canvas.cards, []); assert.deepEqual(canvas.groups[0].members, []);
  assert.deepEqual(JSON.parse(await readFile(path.join(context.paths.mind, 'user/gui/layout.json'))).cards, {});
  await removeCanvasRecord(context, 'groups', group.id, { expectedRevision: canvas.groups[0].revision, expectedLayoutRevision: await layoutRevision(context) });
  assert.deepEqual((await readCanvas(context)).groups, []);
});

test('inbound validation rejects foreign writers, private fields, malformed records and incomplete deletion bundles', async t => {
  const { context } = await setup(t);
  const card = await note(context);
  await createCanvasGroup(context, { title: 'Team', members: [card.ref] });
  const target = { kind: 'mind', path: `user/gui/canvas/cards/${card.id}.json` };
  const record = JSON.parse(await readFile(path.join(context.paths.mind, target.path)));
  await assert.rejects(validateCanvasBundle(context, [{ target, bytes: Buffer.from(JSON.stringify(record)) }], 'FOREIGN'), { code: 'invalid_record_owner' });
  for (const value of [{ ...record, secret: 'fixture' }, { ...record, deleted: true }, { ...record, kind: 'board', resourceId: randomUUID() }, { ...record, text: 'x'.repeat(64001) }]) await assert.rejects(validateCanvasBundle(context, [{ target, bytes: Buffer.from(JSON.stringify(value)) }], context.paths.machine), { status: 422 });
});

async function seedNotes(context, count, textLength) {
  const directory = path.join(context.paths.mind, 'user/gui/canvas/cards');
  await mkdir(directory, { recursive: true });
  let total = 0;
  for (let index = 0; index < count; index++) {
    const id = randomUUID(), at = '2026-01-01T00:00:00.000Z';
    const raw = JSON.stringify({ format: 'onem1nd-canvas-card-v1', id, kind: 'note', title: `Seed ${index}`, text: 'x'.repeat(textLength), createdAt: at, updatedAt: at, deleted: false, machine: 'DESKTOP' });
    total += Buffer.byteLength(raw);
    await writeFile(path.join(directory, `${id}.json`), raw);
  }
  return total;
}

test('D1-2 a note holds at most 8000 characters and the refusal is a 413 canvas_limit', async t => {
  const { context } = await setup(t);
  const kept = await note(context, { text: 'y'.repeat(8000) });
  await assert.rejects(note(context, { text: 'y'.repeat(8001) }), { status: 413, code: 'canvas_limit' });
  await assert.rejects(patchCanvasCard(context, kept.id, { text: 'y'.repeat(8001), expectedRevision: kept.revision }), { status: 413, code: 'canvas_limit' });
  assert.equal((await readCanvas(context)).cards.length, 1);
});

test('D1-2 a canvas holds at most 2000 notes', async t => {
  const { context } = await setup(t);
  await seedNotes(context, 2000, 1);
  await assert.rejects(note(context), { status: 413, code: 'canvas_limit' });
});

test('D1-2 a canvas holds at most 2000 repository and board cards', async t => {
  const { context } = await setup(t);
  const directory = path.join(context.paths.mind, 'user/gui/canvas/cards'), resources = [];
  await mkdir(directory, { recursive: true }); await mkdir(path.join(context.paths.mind, 'user/gui'), { recursive: true });
  for (let index = 0; index < 2000; index++) {
    const id = randomUUID(), resourceId = randomUUID(), at = '2026-01-01T00:00:00.000Z';
    resources.push({ id: resourceId, kind: 'blueprint', project: 'shop', path: `docs/flows/${index}.json` });
    await writeFile(path.join(directory, `${id}.json`), JSON.stringify({ format: 'onem1nd-canvas-card-v1', id, kind: 'board', resourceId, createdAt: at, updatedAt: at, deleted: false, machine: 'DESKTOP' }));
  }
  await writeFile(path.join(context.paths.mind, 'user/gui/resources.json'), JSON.stringify({ format: 'hivem1nd-resources-v1', resources: [...resources, { id: randomUUID(), kind: 'blueprint', project: 'shop', path: 'docs/flows/extra.json' }] }));
  const extra = JSON.parse(await readFile(path.join(context.paths.mind, 'user/gui/resources.json'))).resources.at(-1);
  await assert.rejects(createCanvasCard(context, { kind: 'board', resourceId: extra.id }), { status: 413, code: 'canvas_limit' });
});

test('D1-2 a creation or an edit that would take the stored canvas past 8 MB is refused', async t => {
  const { context } = await setup(t);
  const seeded = await seedNotes(context, 968, 8000), room = 7995000 - seeded - 400;
  await seedNotes(context, 1, room);
  const small = await note(context, { text: 'small' });
  await assert.rejects(note(context, { text: 'z'.repeat(8000) }), { status: 413, code: 'canvas_limit' });
  await assert.rejects(patchCanvasCard(context, small.id, { text: 'z'.repeat(8000), expectedRevision: small.revision }), { status: 413, code: 'canvas_limit' });
  assert.equal((await readCanvas(context)).cards.find(card => card.id === small.id).text, 'small');
});

test('D1-3 a repository card for a project with no local path here is refused with project_not_local', async t => {
  const { context } = await setup(t);
  context.projects = [{ name: 'shop' }];
  await assert.rejects(createCanvasCard(context, { kind: 'repository', resourceId: 'shop' }), { status: 422, code: 'project_not_local' });
  assert.deepEqual((await readCanvas(context)).cards, []);
});

test('D1-3 the projection drops only a card whose project has no local path here, never its group or the other members', async t => {
  const { context } = await setup(t);
  const { readProjection } = await import('../engine/service/projection.mjs');
  const memo = await note(context);
  const at = '2026-01-01T00:00:00.000Z', ghost = randomUUID(), groupId = randomUUID();
  const cards = path.join(context.paths.mind, 'user/gui/canvas/cards'), groups = path.join(context.paths.mind, 'user/gui/canvas/groups');
  await mkdir(cards, { recursive: true }); await mkdir(groups, { recursive: true });
  await writeFile(path.join(cards, `${ghost}.json`), JSON.stringify({ format: 'onem1nd-canvas-card-v1', id: ghost, kind: 'repository', resourceId: 'ghost', createdAt: at, updatedAt: at, deleted: false, machine: 'DESKTOP' }));
  await writeFile(path.join(groups, `${groupId}.json`), JSON.stringify({ format: 'onem1nd-canvas-group-v1', id: groupId, title: 'Mixed', members: [`repository:${ghost}`, memo.ref, 'agent:root:one'], createdAt: at, updatedAt: at, deleted: false, machine: 'DESKTOP' }));
  context.projects = [{ name: 'ghost' }];
  const view = await readProjection(context);
  assert.deepEqual(view.canvas.cards.map(card => card.id), [memo.id]);
  assert.equal(view.canvas.groups.length, 1);
  assert.deepEqual(view.canvas.groups[0].members, [memo.ref, 'agent:root:one']);
});

test('D1-1 a layout or canvas write ignores a card whose target is gone and the view omits it', async t => {
  const { context } = await setup(t);
  const { readProjection } = await import('../engine/service/projection.mjs');
  const at = '2026-01-01T00:00:00.000Z', stale = randomUUID();
  const cards = path.join(context.paths.mind, 'user/gui/canvas/cards');
  await mkdir(cards, { recursive: true });
  await writeFile(path.join(cards, `${stale}.json`), JSON.stringify({ format: 'onem1nd-canvas-card-v1', id: stale, kind: 'board', resourceId: randomUUID(), createdAt: at, updatedAt: at, deleted: false, machine: 'DESKTOP' }));
  await mkdir(path.join(context.paths.mind, 'user/gui'), { recursive: true });
  await writeFile(path.join(context.paths.mind, 'user/gui/layout.json'), JSON.stringify({ format: 'hivem1nd-layout-v1', nodes: {}, groups: {}, cards: { [`board:${stale}`]: { x: 1, y: 2 } }, frames: {} }));
  await patchLayout(context, { nodes: { 'root:one': { x: 3, y: 4 } }, expectedRevision: await layoutRevision(context) });
  const memo = await note(context, { position: { x: 5, y: 6 }, expectedLayoutRevision: await layoutRevision(context) });
  const group = await createCanvasGroup(context, { title: 'Team', members: [memo.ref, 'agent:root:one'] });
  assert.equal(group.members.length, 2);
  assert.equal((await readProjection(context)).canvas.cards.some(card => card.id === stale), false);
});
