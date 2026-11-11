import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createCanvasCard, createCanvasGroup, readCanvas, removeCanvasRecord, validateCanvasBundle } from '../engine/service/canvas.mjs';
import { canvasContext, createCanvasConnection, derivedCanvasConnections, readCanvasNote, removeCanvasConnection } from '../engine/service/canvas-connections.mjs';
import { assignUnitRepository, connectLead, removeUnit } from '../engine/service/units.mjs';
import { createCluster, readCluster } from '../engine/service/clusters.mjs';
import { directoryIdentity, readRepositoryIdentity } from '../engine/service/cluster-git.mjs';
import { bindLaunchScope, prepareLaunchScope, verifiedSessionScope, writeScopedFile } from '../engine/service/file-access.mjs';
import { contextBootstrap, createChat } from '../engine/service/chats.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { listStaged, openSync } from '../engine/sync/store.mjs';
import { readBytes, recoverTransactions, revisionOf, undoChange, withReceipt } from '../engine/service/store.mjs';
import { readProjection } from '../engine/service/projection.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function world(t) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [], ownedPids: new Set([4242]),
    principal: { audience: 'desktop', unitId: 'root:master' }, adapters: { codex: { confirm: async () => true } } };
  await mkdir(path.join(context.paths.mind, 'user/state'), { recursive: true });
  for (const [name, role] of [['one', 'executor'], ['two', 'executor'], ['overseer', 'overseer']]) {
    await writeFile(path.join(context.paths.mind, `user/state/${name}.md`), `unit: ${name}\nunit-id: root:${name}\nrole: ${role}\nstate: out\nmachine: DESKTOP\n\nOriginal context.\n`);
  }
  return { fixture, context };
}
const stateBytes = context => readFile(path.join(context.paths.mind, 'user/state/one.md'));
const connect = (context, to, kind = 'context', extra = {}) => createCanvasConnection(context, { from: 'agent:root:one', to, kind, ...extra });
async function actor(context, unitId = 'root:one') {
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId });
  const sessionId = randomUUID();
  await bindLaunchScope(context, prepared.scope, { sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  return { ...context, principal: { audience: 'agent', unitId, sessionId } };
}
async function repositories(fixture, context) {
  context.gitRunner = async (_command, args, settings) => {
    const stdout = args.includes('--show-toplevel') ? settings.cwd : args.includes('--git-common-dir') ? '.git'
      : args.includes('worktree') ? `worktree ${settings.cwd}\0HEAD ${'a'.repeat(40)}\0branch refs/heads/main\0\0` : '';
    return { stdout, code: 0 };
  };
  const links = {}, clusters = [];
  for (const name of ['first', 'second']) {
    const localPath = path.join(fixture.root, name);
    await mkdir(path.join(localPath, '.git'), { recursive: true });
    const repository = await readRepositoryIdentity(localPath, context);
    context.projects.push({ name, localPath });
    links[`repository:${name}`] = { machine: 'DESKTOP', localPath, identity: await directoryIdentity(localPath), repositoryId: repository.id };
  }
  await writeFile(path.join(context.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links }));
  for (const project of context.projects) clusters.push(await createCluster(context, { title: project.name, members: project.name === 'first' ? ['root:one', 'root:two'] : [],
    parentId: null, link: { kind: 'repository', projectId: project.name }, machine: 'DESKTOP', confirmed: true }));
  return clusters;
}

test('explicit handoffs persist many-to-many without changing lead authority, dispatching work or creating sessions', async t => {
  const { context } = await world(t), before = await stateBytes(context);
  const first = await connect(context, 'agent:root:two', 'handoff');
  await createCanvasConnection(context, { from: 'agent:root:two', to: 'agent:root:one', kind: 'handoff' });
  assert.deepEqual(await stateBytes(context), before);
  assert.equal((await canvasContext(context, 'root:one')).handoffs[0].toId, 'root:two');
  assert.equal((await readProjection(context)).sessions.length, 0);
  assert.equal((await readCanvas(context)).connections.length, 2);
  await assert.rejects(connect(context, 'agent:root:two', 'handoff'), { code: 'connection_exists' });
  await assert.rejects(removeCanvasConnection(context, first.id, { expectedRevision: '0'.repeat(64) }), { code: 'revision_conflict' });
  await removeCanvasConnection(context, first.id, { expectedRevision: first.revision });
  assert.deepEqual((await canvasContext(context, 'root:one')).handoffs, []);
  assert.equal((await readCanvas(context)).connections.length, 1);
  assert.equal(JSON.parse(await readFile(path.join(context.paths.mind, `user/gui/canvas/connections/${first.id}.json`))).deleted, true);
});

test('board context projection accepts legacy bindings with no kind and readers with no service store', async t => {
  const { context } = await world(t), resourceId = randomUUID(), cardId = randomUUID();
  const relative = `user/relay/editors/${resourceId}.json`;
  await mkdir(path.dirname(path.join(context.paths.mind, relative)), { recursive: true });
  const raw = Buffer.from(JSON.stringify({ format: 'hivem1nd-editor-binding-v1', resourceId, attached: ['root:one'] }));
  await writeFile(path.join(context.paths.mind, relative), raw);
  const source = { units: [{ id: 'root:one', role: 'executor' }], clusters: [], catalog: [{ id: resourceId, kind: 'blueprint' }],
    cards: [{ id: cardId, kind: 'board', resourceId, ref: `board:${cardId}` }] };
  for (const store of [context.store, null]) {
    const edges = await derivedCanvasConnections({ ...context, store }, source);
    assert.equal(edges.length, 1); assert.equal(edges[0].to, `board:${cardId}`); assert.equal(edges[0].revision, hashBytes(raw));
  }
});

test('derived lead edges remain separate and a lead cycle is rejected', async t => {
  const { context } = await world(t);
  await connectLead(context, 'root:two', { leadId: 'root:one', confirmed: true, expectedRevision: hashBytes(await readFile(path.join(context.paths.mind, 'user/state/two.md'))) });
  const edge = (await readCanvas(context)).connections[0];
  assert.equal(edge.kind, 'lead'); assert.equal(edge.derived, true); assert.equal(edge.from, 'agent:root:one');
  await assert.rejects(connectLead(context, 'root:one', { leadId: 'root:two', confirmed: true, expectedRevision: hashBytes(await stateBytes(context)) }), { code: 'lead_cycle' });
  await removeCanvasConnection(context, edge.id, { expectedRevision: edge.revision, confirmed: true });
  assert.equal((await readCanvas(context)).connections.length, 0);
  assert.doesNotMatch((await readFile(path.join(context.paths.mind, 'user/state/two.md'))).toString().split(/\r?\n\r?\n/)[0], /^lead(?:-id)?:/m);
});

test('typed connection validation rejects self, missing, private, wrong-kind and Overseer endpoints and non-desktop mutations', async t => {
  const { context } = await world(t);
  const note = await createCanvasCard(context, { kind: 'note', title: 'Context', text: 'Private note.' });
  for (const [to, kind] of [['agent:root:one', 'handoff'], ['agent:root:missing', 'handoff'], ['agent:root:overseer', 'handoff'], [note.ref, 'handoff'], ['note:../private', 'context'], [note.ref, 'works-in']]) await assert.rejects(connect(context, to, kind), { status: 422 });
  for (const audience of ['agent', 'phone']) await assert.rejects(connect({ ...context, principal: { audience } }, note.ref), { code: 'forbidden' });
  assert.equal((await readCanvas(context)).connections.length, 0);
});

test('only attached owned agents can read notes, disconnect revokes the read, and bootstrap carries references without note text', async t => {
  const { context } = await world(t);
  const note = await createCanvasCard(context, { kind: 'note', title: 'Attached', text: 'Scoped private context.' });
  const unrelated = await createCanvasCard(context, { kind: 'note', title: 'Other', text: 'Unrelated private context.' });
  const edge = await connect(context, note.ref), agent = await actor(context);
  assert.equal((await readCanvasNote(agent, note.id)).text, note.text);
  await assert.rejects(readCanvasNote(agent, unrelated.id), { code: 'forbidden' });
  await assert.rejects(readCanvasNote(await actor(context, 'root:two'), note.id), { code: 'forbidden' });
  const bootstrap = await contextBootstrap(context, 'root:one');
  assert.equal(JSON.parse(bootstrap).canvas.notes[0].id, note.id);
  assert.equal(bootstrap.includes(note.text), false); assert.equal(bootstrap.includes(unrelated.title), false);
  await removeCanvasConnection(context, edge.id, { expectedRevision: edge.revision });
  await assert.rejects(readCanvasNote(agent, note.id), { code: 'forbidden' });
});

test('deleting an attached note journals its connections and frames together and recovers after interruption', async t => {
  const { context } = await world(t);
  const note = await createCanvasCard(context, { kind: 'note', title: 'Attached', text: 'Context.' });
  const edge = await connect(context, note.ref);
  await createCanvasGroup(context, { title: 'Frame', members: [note.ref] });
  context.store.fault = { afterRenames: 1 };
  await assert.rejects(removeCanvasRecord(context, 'cards', note.id, { expectedRevision: note.revision, expectedLayoutRevision: null }), { code: 'injected_crash' });
  await recoverTransactions(context.store);
  const canvas = await readCanvas(context);
  assert.equal(canvas.cards.length, 0); assert.equal(canvas.connections.length, 0); assert.deepEqual(canvas.groups[0].members, []);
  const changes = await listStaged(openSync(context)), removed = changes.find(change => change.target.path.endsWith(`/connections/${edge.id}.json`) && change.baseHash === edge.revision);
  assert.equal(changes.filter(change => change.transactionId === removed.transactionId).length, 4);
});

test('repository assignment preserves unit and direct chat identity, updates memberships, revokes old native scope and uses the new launch workspace', async t => {
  const { fixture, context } = await world(t), clusters = await repositories(fixture, context);
  const old = await actor(context), chat = (await createChat(context, { members: ['root:one'] })).chat;
  const directBefore = await readFile(path.join(context.paths.mind, `user/relay/chats/${chat.id}/chat.md`));
  const card = await createCanvasCard(context, { kind: 'repository', resourceId: 'second' });
  await connect(context, card.ref, 'works-in', { expectedRevision: hashBytes(await stateBytes(context)), expectedClusterRevision: clusters[1].revision, confirmed: true });
  await assert.rejects(verifiedSessionScope(old), { code: 'scope_unavailable' });
  assert.deepEqual((await readCluster(context, clusters[0].id, { machine: 'DESKTOP' })).members, ['root:two']);
  assert.deepEqual((await readCluster(context, clusters[1].id, { machine: 'DESKTOP' })).members, ['root:one']);
  assert.match((await stateBytes(context)).toString(), /unit-id: root:one/);
  assert.deepEqual(await readFile(path.join(context.paths.mind, `user/relay/chats/${chat.id}/chat.md`)), directBefore);
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId: 'root:one' });
  assert.equal(prepared.cwd, context.projects[1].localPath);
  assert.equal(JSON.parse(await contextBootstrap(context, 'root:one')).workspace.repositoryId, 'second');
  const assigned = await actor(context);
  await writeScopedFile(assigned, { path: path.join(prepared.cwd, 'allowed.txt'), text: 'Allowed', expectedRevision: null });
  await assert.rejects(writeScopedFile(assigned, { path: path.join(context.projects[0].localPath, 'refused.txt'), text: 'Refused', expectedRevision: null }), { code: 'outside_scope' });
  const edge = (await readCanvas(context)).connections.find(connection => connection.kind === 'works-in');
  await removeCanvasConnection(context, edge.id, { expectedRevision: edge.revision,
    expectedClusterRevision: (await readCluster(context, clusters[1].id, { machine: 'DESKTOP' })).revision, confirmed: true });
  assert.deepEqual((await prepareLaunchScope(context, { id: randomUUID(), unitId: 'root:one' })).scope.writeRoots, []);
  await assert.rejects(verifiedSessionScope(assigned), { code: 'scope_unavailable' });
});

test('missing local mappings, stale revisions, remote ownership and active unowned runs leave repository assignments untouched', async t => {
  const { fixture, context } = await world(t), clusters = await repositories(fixture, context), before = await stateBytes(context);
  const input = { expectedRevision: hashBytes(before), expectedClusterRevision: clusters[1].revision, confirmed: true };
  await assert.rejects(assignUnitRepository(context, 'root:one', 'second', { ...input, expectedRevision: null }), { code: 'revision_conflict' });
  await assert.rejects(assignUnitRepository({ ...context, paths: { ...context.paths, machine: 'OTHER' } }, 'root:one', 'second', input), { code: 'machine_unavailable' });
  const mappings = path.join(context.paths.localDirectory, 'cluster-links.json'), saved = await readFile(mappings);
  await writeFile(mappings, JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links: {} }));
  await assert.rejects(assignUnitRepository(context, 'root:one', 'second', input), { code: 'cluster_changed' });
  await writeFile(mappings, saved);
  const sessionId = randomUUID(); await mkdir(path.join(context.paths.mind, 'user/relay/sessions'), { recursive: true });
  await writeFile(path.join(context.paths.mind, `user/relay/sessions/${sessionId}.json`), JSON.stringify({ kind: 'registration', sessionId, unitId: 'root:one', unit: 'one', machine: 'DESKTOP', client: 'codex', nativeSessionId: 'unowned', registeredAt: new Date(context.now()).toISOString() }));
  await assert.rejects(assignUnitRepository(context, 'root:one', 'second', input), { code: 'stop_unavailable' });
  assert.deepEqual(await stateBytes(context), before);
});

test('incoming connections reject foreign writers, rewritten identities, dangling refs, private fields and partial note deletion', async t => {
  const { context } = await world(t), note = await createCanvasCard(context, { kind: 'note', title: 'Note', text: 'Context.' });
  const edge = await connect(context, note.ref), target = { kind: 'mind', path: `user/gui/canvas/connections/${edge.id}.json` };
  const { revision, ...value } = edge;
  await assert.rejects(validateCanvasBundle(context, [{ target, bytes: Buffer.from(JSON.stringify(value)) }], 'OTHER'), { code: 'invalid_record_owner' });
  for (const record of [{ ...value, to: 'agent:root:two', kind: 'handoff' }, { ...value, from: 'agent:root:missing' }, { ...value, secret: 'private' }]) await assert.rejects(validateCanvasBundle(context, [{ target, bytes: Buffer.from(JSON.stringify(record)) }], 'DESKTOP'), { code: 'invalid_canvas' });
  const noteTarget = { kind: 'mind', path: `user/gui/canvas/cards/${note.id}.json` }, raw = await readBytes(context.store, path.join(context.paths.mind, noteTarget.path));
  await assert.rejects(validateCanvasBundle(context, [{ target: noteTarget, bytes: Buffer.from(JSON.stringify({ ...JSON.parse(raw), deleted: true })) }], 'DESKTOP'), { code: 'invalid_canvas' });
  assert.equal(revisionOf(raw), note.revision);
});

test('removing an agent prunes its canvas relationships and Undo restores them without blocking later edits', async t => {
  const { context } = await world(t);
  const edge = await connect(context, 'agent:root:two', 'handoff');
  const group = await createCanvasGroup(context, { title: 'Team', members: ['agent:root:one', 'agent:root:two'] });
  const removed = await removeUnit(context, 'root:one', { confirmed: true, expectedRevision: hashBytes(await stateBytes(context)) });
  assert.deepEqual((await readCanvas(context)).connections, []);
  assert.deepEqual((await readCanvas(context)).groups.find(frame => frame.id === group.id).members, ['agent:root:two']);
  await createCanvasCard(context, { kind: 'note', title: 'After removal', text: 'Still writable.' });
  await undoChange(context, removed.changeId);
  assert.equal((await readCanvas(context)).connections[0].id, edge.id);
  assert.equal((await readCanvas(context)).groups[0].members.length, 2);
});

test('interrupted derived connections recover their complete response status and sync transaction', async t => {
  for (const kind of ['works-in', 'board', 'lead']) await t.test(kind, async sub => {
    const { fixture, context } = await world(sub);
    let input, removeId;
    if (kind === 'works-in') {
      const clusters = await repositories(fixture, context);
      const card = await createCanvasCard(context, { kind: 'repository', resourceId: 'second' });
      input = { from: 'agent:root:one', to: card.ref, kind: 'works-in', confirmed: true,
        expectedRevision: hashBytes(await stateBytes(context)), expectedClusterRevision: clusters[1].revision };
    } else if (kind === 'board') {
      const { createBoard } = await import('../engine/service/editors.mjs');
      const { addScreen, newSketch } = await import('../features/blueprint/review/sketch-format.mjs');
      const localPath = path.join(fixture.root, 'boards'); await mkdir(localPath);
      context.projects = [{ name: 'boards', localPath }];
      const document = newSketch('receipt', 'Receipt'); addScreen(document, { title: 'Context', x: 0, y: 0 });
      const board = await createBoard(context, { project: 'boards', document });
      const card = await createCanvasCard(context, { kind: 'board', resourceId: board.id });
      input = { from: 'agent:root:one', to: card.ref, kind: 'context', expectedRevision: null };
    } else {
      await connectLead(context, 'root:two', { leadId: 'root:one', confirmed: true,
        expectedRevision: hashBytes(await readFile(path.join(context.paths.mind, 'user/state/two.md'))) });
      const edge = (await readCanvas(context)).connections.find(edge => edge.kind === 'lead');
      removeId = edge.id; input = { confirmed: true, expectedRevision: edge.revision };
    }
    const request = { principal: 'canvas-recovery', key: randomUUID(), requestId: randomUUID(),
      method: removeId ? 'DELETE' : 'POST', path: `/canvas/connections${removeId ? `/${removeId}` : ''}`, body: input };
    context.store.fault = { afterRenames: 1 };
    await assert.rejects(withReceipt(context.store, request, receipt => removeId
      ? removeCanvasConnection({ ...context, receipt }, removeId, input) : createCanvasConnection({ ...context, receipt }, input)), { code: 'injected_crash' });
    await recoverTransactions(context.store);
    const replay = await withReceipt(context.store, request, () => assert.fail('The connection executed twice.'));
    assert.equal(replay.replayed, true); assert.equal(replay.status, removeId ? 200 : 201);
    assert.ok(replay.body.revision); assert.equal(replay.body.unitId ?? replay.body.attached[0], kind === 'lead' ? 'root:two' : 'root:one');
    const staged = await listStaged(openSync(context));
    assert.ok(staged.some(change => change.hash === replay.body.revision));
  });
});
