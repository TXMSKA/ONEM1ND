import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createConversation } from '../engine/service/conversations.mjs';
import { contextBootstrap, createChat, patchChat } from '../engine/service/chats.mjs';
import { createUnit } from '../engine/service/units.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { directoryIdentity, readRepositoryIdentity } from '../engine/service/cluster-git.mjs';
import { readProjection } from '../engine/service/projection.mjs';
import { createStore, readBytes, recoverTransactions, revisionOf } from '../engine/service/store.mjs';
import { listStaged, openSync } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const CHOICE = { client: 'codex', model: 'fixture-model', effort: 'high', mode: null };
async function world(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const paths = { ...fixture.paths, origin: path.join(fixture.root, 'origin') };
  await mkdir(path.join(paths.origin, 'machines', fixture.machine), { recursive: true });
  await writeFile(path.join(paths.origin, 'machines', fixture.machine, 'service.json'), JSON.stringify({ state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() }));
  let launches = 0;
  const context = { store: fixture.store, paths, now: () => fixture.clock.now, projects: [],
    principal: { audience: 'desktop', unitId: 'root:master', capabilities: ['read', 'unit.create', 'chat.manage'] },
    adapters: { codex: { describe: async () => ({ id: 'codex', title: 'Fixture runtime', connected: true, scopeEnforced: true,
      models: [{ id: CHOICE.model, title: 'Fixture model', efforts: ['high', 'low'], modes: [] }] }),
      start: async () => { launches++; throw new Error('Metadata creation must not launch.'); } } } };
  return { fixture, context, launches: () => launches };
}
const request = (extra = {}) => ({ templateId: 'helper', agentChoice: CHOICE, requestId: randomUUID(), ...extra });
const stateFile = (context, id) => path.join(context.paths.mind, 'user', ...(id.startsWith('project:') ? ['projects', id.split(':')[1]] : []), 'state', `${id.split(':').at(-1)}.md`);

async function repository(fixture, context) {
  const localPath = path.join(fixture.root, 'shop');
  await mkdir(path.join(localPath, '.git'), { recursive: true });
  context.gitRunner = async (_exe, args, options) => ({ stdout: args.includes('--show-toplevel') ? options.cwd : args.includes('--git-common-dir') ? '.git'
    : args.includes('worktree') ? `worktree ${options.cwd}\0HEAD ${'a'.repeat(40)}\0branch refs/heads/main\0\0` : '', code: 0 });
  const identity = await readRepositoryIdentity(localPath, context);
  context.projects.push({ name: 'shop', localPath });
  await writeFile(path.join(context.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: fixture.machine,
    links: { 'repository:shop': { machine: fixture.machine, localPath, identity: await directoryIdentity(localPath), repositoryId: identity.id } } }));
  return createCluster(context, { title: 'Shop', members: [], parentId: null, link: { kind: 'repository', projectId: 'shop' }, machine: fixture.machine, confirmed: true });
}

test('creation atomically persists the real unit, reusable direct chat and exact placement without a launch', async t => {
  const { context, launches } = await world(t);
  const result = await createConversation(context, request({ position: { x: 123.5, y: -44 } }));
  const view = await readProjection(context);
  assert.equal(view.units.length, 1);
  assert.equal(view.chats.length, 1);
  assert.equal(view.sessions.length, 0);
  assert.equal(result.status, 'ready');
  assert.equal(launches(), 0);
  assert.equal(result.unitRevision, view.units[0].revision);
  assert.equal(result.chatRevision, view.chats[0].revision);
  assert.deepEqual(view.layout.nodes[result.unitId], { x: 123.5, y: -44 });
  assert.equal((await createChat(context, { members: [result.unitId] })).chat.id, result.chatId);
  assert.equal(JSON.parse(await contextBootstrap(context, result.unitId)).records[1].revision, result.templateRevision);
});

test('simultaneous retries return identical resources, changed requests conflict and separate requests stay distinct', async t => {
  const { context } = await world(t), input = request();
  const results = await Promise.all(Array.from({ length: 5 }, () => createConversation(context, input)));
  for (const result of results) assert.deepEqual(result, results[0]);
  await assert.rejects(createConversation(context, { ...input, templateId: 'qa' }), { code: 'idempotency_conflict' });
  const another = await createConversation(context, request());
  assert.notEqual(another.unitId, results[0].unitId);
  assert.equal((await readProjection(context)).chats.length, 2);
});

test('Blank persists supported custom role instructions and kit roles use their actual files', async t => {
  const { context } = await world(t);
  const result = await createConversation(context, request({ templateId: 'blank' }));
  const unit = (await readProjection(context)).units[0];
  assert.equal(unit.role, 'custom');
  assert.equal(unit.roleName, 'Blank');
  const bootstrap = JSON.parse(await contextBootstrap(context, result.unitId));
  assert.match(bootstrap.records[1].text, /No preset behavior/);
  assert.equal(bootstrap.records[1].resource, 'role');
});

test('same-as-Overseer defaults follow the current root unit and never the machine-local default', async t => {
  const { context } = await world(t);
  const overseer = await createConversation(context, request({ templateId: 'overseer' }));
  await writeFile(path.join(context.paths.localDirectory, 'default-runs-in.json'), JSON.stringify({ runsIn: { ...CHOICE, effort: 'low' } }));
  const result = await createConversation(context, request({ agentChoice: 'same-as-overseer' }));
  assert.deepEqual(result.runsIn, CHOICE);
  assert.equal((await readProjection(context)).units.find(unit => unit.id === result.unitId).leadId, overseer.unitId);
  const file = stateFile(context, overseer.unitId), before = await readFile(file, 'utf8');
  await writeFile(file, before.replace('"effort":"high"', '"effort":"low"'));
  const next = await createConversation(context, { templateId: 'helper', requestId: randomUUID() });
  assert.equal(next.runsIn.effort, 'low');
});

test('unavailable named accounts are rejected explicitly and when inherited from the Overseer', async t => {
  const { context } = await world(t);
  const account = { ...CHOICE, account: 'missing' };
  await assert.rejects(createConversation(context, request({ agentChoice: account })), { code: 'unsupported_launch_choice' });
  const overseer = await createConversation(context, request({ templateId: 'overseer' }));
  const file = stateFile(context, overseer.unitId), source = await readFile(file, 'utf8');
  await writeFile(file, source.replace(/^runs-in:.*$/m, `runs-in: ${JSON.stringify(account)}`));
  await assert.rejects(createConversation(context, { templateId: 'helper', requestId: randomUUID() }), { code: 'unsupported_launch_choice' });
  assert.equal((await readProjection(context)).units.length, 1);
});

test('same-as-Overseer retains a validated named account and its model and effort', async t => {
  const { fixture, context } = await world(t);
  const home = path.join(fixture.home, '.codex-team');
  await mkdir(home);
  await writeFile(path.join(context.paths.localDirectory, 'accounts.json'), JSON.stringify({ format: 'onem1nd-accounts-v1', confirmed: true,
    accounts: { codex: [{ id: 'team', label: 'Team', home }], claude: [] }, skipped: [] }));
  const choice = { ...CHOICE, effort: 'low', account: 'team' };
  await createConversation(context, request({ templateId: 'overseer', agentChoice: choice }));
  const result = await createConversation(context, { templateId: 'helper', requestId: randomUUID() });
  assert.deepEqual(result.runsIn, choice);
});

test('a foreign-owner Overseer cannot supply a local default or be duplicated', async t => {
  const { context } = await world(t);
  const overseer = await createConversation(context, request({ templateId: 'overseer' }));
  const file = stateFile(context, overseer.unitId);
  await writeFile(file, (await readFile(file, 'utf8')).replace('machine: DESKTOP', 'machine: REMOTE'));
  await assert.rejects(createConversation(context, { templateId: 'helper', requestId: randomUUID() }), { code: 'machine_unavailable' });
  await assert.rejects(createConversation(context, request({ templateId: 'overseer' })), { code: 'overseer_exists' });
  const local = await createConversation(context, request());
  assert.equal(local.machine, 'DESKTOP');
});

test('the singleton lock is shared with legacy unit creation and metadata reuses the Overseer chat', async t => {
  const { context } = await world(t);
  const attempts = await Promise.allSettled([
    createConversation(context, request({ templateId: 'overseer' })),
    createUnit(context, { unit: 'other-overseer', role: 'overseer', machine: context.paths.machine, scope: 'root', runsIn: CHOICE }),
  ]);
  assert.equal(attempts.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(attempts.find(result => result.status === 'rejected').reason.code, 'overseer_exists');
  const unit = (await readProjection(context)).units.find(unit => unit.role === 'overseer');
  const first = await createChat(context, { members: [unit.id] });
  await patchChat(context, first.chat.id, { listed: false, expectedRevision: first.chat.revision });
  assert.equal((await createChat(context, { members: [unit.id] })).chat.id, first.chat.id);
});

test('missing templates, stale revisions, invalid fields and unavailable runtimes write no metadata', async t => {
  const { context } = await world(t);
  for (const [extra, code] of [
    [{ templateId: 'executive' }, 'template_not_found'], [{ templateRevision: '0'.repeat(64) }, 'template_changed'],
    [{ agentChoice: { ...CHOICE, model: 'absent' } }, 'unsupported_launch_choice'], [{ agentChoice: null }, 'unsupported_launch_choice'],
    [{ expectedLayoutRevision: '0'.repeat(64) }, 'revision_conflict'], [{ arbitrary: true }, 'invalid_body'],
    [{ position: null }, 'invalid_body'], [{ position: { x: 0, y: Infinity } }, 'invalid_body'],
    [{ position: { x: 0, y: 0, z: 1 } }, 'invalid_body'], [{ repositoryId: 'missing' }, 'scope_unavailable'],
    [{ leadId: 'root:missing' }, 'invalid_lead'],
  ]) await assert.rejects(createConversation(context, request(extra)), { code });
  const describe = context.adapters.codex.describe;
  context.adapters.codex.describe = async () => ({ ...await describe(), scopeEnforced: false });
  await assert.rejects(createConversation(context, request()), { code: 'scope_unavailable' });
  context.adapters.codex.describe = async () => ({ connected: false });
  await assert.rejects(createConversation(context, request()), { code: 'unsupported_launch_choice' });
  assert.equal((await readProjection(context)).units.length, 0);
  assert.equal((await readProjection(context)).chats.length, 0);
});

test('first-open requires an explicit available agent and phone or agent callers cannot create metadata', async t => {
  const { context } = await world(t);
  await assert.rejects(createConversation(context, { templateId: 'overseer', requestId: randomUUID() }), { code: 'agent_choice_required' });
  for (const audience of ['agent', 'phone']) await assert.rejects(createConversation({ ...context, principal: { audience, unitId: 'root:overseer' } }, request()), { code: 'forbidden' });
  await assert.rejects(createConversation({ ...context, principal: { audience: 'desktop', capabilities: ['read'] } }, request()), { code: 'forbidden' });
  assert.equal((await readProjection(context)).units.length, 0);
});

test('repository membership and its linked chat commit with the unit while stale or missing local links write nothing', async t => {
  const { fixture, context } = await world(t), cluster = await repository(fixture, context);
  await assert.rejects(createConversation(context, request({ repositoryId: 'shop', expectedRepositoryRevision: '0'.repeat(64) })), { code: 'revision_conflict' });
  const result = await createConversation(context, request({ repositoryId: 'shop', expectedRepositoryRevision: cluster.revision }));
  assert.match(result.unitId, /^project:shop:/);
  const view = await readProjection(context);
  assert.ok(view.clusters.find(item => item.id === cluster.id).members.includes(result.unitId));
  assert.ok(view.chats.find(item => item.id === cluster.chatId).members.includes(result.unitId));
  assert.equal(view.units.find(item => item.id === result.unitId).clusterId, cluster.id);
  await writeFile(path.join(context.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links: {} }));
  await assert.rejects(createConversation(context, request({ repositoryId: 'shop' })), { code: 'cluster_changed' });
  assert.equal((await readProjection(context)).units.length, 1);
});

test('an interrupted repository conversation recovers membership and both chats as one sync transaction', async t => {
  const { fixture, context } = await world(t), cluster = await repository(fixture, context);
  const input = request({ repositoryId: 'shop', leadId: null });
  fixture.store.fault = { afterRenames: 4 };
  await assert.rejects(createConversation(context, input), { code: 'injected_crash' });
  await recoverTransactions(context.store);
  const result = await createConversation(context, input), view = await readProjection(context);
  assert.equal(view.units.length, 1);
  assert.equal(view.chats.length, 2);
  assert.deepEqual(view.clusters.find(item => item.id === cluster.id).members, [result.unitId]);
  assert.ok(view.chats.find(item => item.id === cluster.chatId).members.includes(result.unitId));
  assert.equal(view.chats.find(item => item.id === result.chatId).kind, 'direct');
  assert.equal(view.units[0].leadId, null);
  const staged = await listStaged(openSync({ store: context.store, paths: context.paths, now: context.now }));
  const bundles = Map.groupBy(staged, item => item.transactionId);
  assert.ok([...bundles.values()].some(entries => entries.length === 5));
});

test('interrupted writes recover every resource, receipt and sync transaction exactly once after restart', async t => {
  for (const fault of [{ afterPrepared: true }, { afterRenames: 1 }, { afterRenames: 2 }, { afterRenames: 3 }, { afterStage: true }, { afterReceipt: true }]) {
    await t.test(JSON.stringify(fault), async t => {
      const { fixture, context } = await world(t), input = request();
      fixture.store.fault = fault;
      await assert.rejects(createConversation(context, input), { code: 'injected_crash' });
      const fresh = createStore({ root: fixture.root, confineRoot: fixture.root, mindPath: fixture.paths.mind, localDirectory: fixture.paths.localDirectory, now: context.now });
      fresh.aclRunner = fixture.store.aclRunner;
      const restarted = { ...context, store: fresh, sync: openSync({ store: fresh, paths: context.paths, now: context.now }) };
      await recoverTransactions(fresh);
      const result = await createConversation(restarted, input), view = await readProjection(restarted);
      assert.equal(view.units.length, 1);
      assert.equal(view.chats.length, 1);
      assert.equal(result.unitRevision, view.units[0].revision);
      assert.equal(result.chatRevision, view.chats[0].revision);
      assert.deepEqual(await createConversation(restarted, input), result);
      const staged = await listStaged(restarted.sync);
      assert.equal(staged.length, 3);
      assert.equal(new Set(staged.map(item => item.transactionId)).size, 1);
      assert.equal((await readdir(path.join(context.paths.mind, 'user/state'))).length, 1);
      assert.ok(await readBytes(fresh, stateFile(restarted, result.unitId)));
      assert.equal(revisionOf(await readFile(stateFile(restarted, result.unitId))), result.unitRevision);
    });
  }
});

test('the Overseer started from the first-open choice opens its one direct conversation, never launches and is never created twice', async t => {
  const { context, launches, fixture } = await world(t);
  const input = { unit: 'overseer', role: 'overseer', scope: { kind: 'root' }, machine: fixture.machine, runsIn: CHOICE, fresh: true, expectedRevision: null };
  const created = (await createUnit(context, input)).unit;
  assert.equal(created.id, 'root:overseer'); assert.deepEqual(created.runsIn, CHOICE);
  const chat = (await createChat(context, { members: [created.id] })).chat;
  assert.equal((await createChat(context, { members: [created.id] })).chat.id, chat.id, 'The conversation of the Overseer is made once and reused.');
  await assert.rejects(createUnit(context, input));
  await assert.rejects(createUnit(context, { ...input, runsIn: { ...CHOICE, model: 'not-a-model' } }));
  const view = await readProjection(context);
  assert.equal(view.units.filter(unit => unit.role === 'overseer').length, 1);
  assert.equal(view.chats.filter(item => item.members.includes('root:overseer')).length, 1);
  assert.equal(launches(), 0);
});
