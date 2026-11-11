import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createConversation } from '../engine/service/conversations.mjs';
import { dispatch } from '../engine/service/mcp.mjs';
import { readProjection } from '../engine/service/projection.mjs';
import { bindLaunchScope, prepareLaunchScope } from '../engine/service/file-access.mjs';
import { bindLocalTools } from '../engine/service/bridge.mjs';
import { answerApproval, readApproval } from '../engine/service/approvals.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { createCanvasCard } from '../engine/service/canvas.mjs';
import { directoryIdentity, readRepositoryIdentity } from '../engine/service/cluster-git.mjs';
import { uuidV8 } from '../engine/service/identity.mjs';
import { recoverTransactions } from '../engine/service/store.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const CHOICE = { client: 'codex', model: 'fixture-model', effort: 'high', mode: null };
async function world(t, { local = false } = {}) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const paths = { ...fixture.paths, origin: path.join(fixture.root, 'origin') };
  await mkdir(path.join(paths.origin, 'machines', fixture.machine), { recursive: true });
  await writeFile(path.join(paths.origin, 'machines', fixture.machine, 'service.json'), JSON.stringify({ state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() }));
  let launches = 0, live = true;
  const adapter = { confirm: async () => live, describe: async () => ({ id: 'codex', connected: true, scopeEnforced: true,
    models: [{ id: CHOICE.model, title: 'Fixture model', efforts: ['high'], modes: [] }] }), create: async () => { launches++; throw new Error('No launch is authorized.'); } };
  const desktop = { store: fixture.store, paths, now: () => fixture.clock.now, projects: [], principal: { audience: 'desktop', unitId: 'root:master' },
    adapters: { codex: adapter, ...(local ? { lyra: { confirm: async () => live } } : {}) }, ownedPids: new Set([4242]), ownedExecutions: new Set() };
  desktop.ledger = openLedger({ store: fixture.store, paths, now: desktop.now, machine: fixture.machine });
  const overseer = await createConversation(desktop, { templateId: 'overseer', agentChoice: CHOICE, requestId: randomUUID() });
  const client = local ? 'lyra' : 'codex', nativeSessionId = 'fixture-overseer';
  const sessionId = uuidV8(['session', fixture.machine, client, nativeSessionId, overseer.unitId]), executionId = randomUUID();
  const registration = { kind: 'registration', registrationId: randomUUID(), instanceId: 'fixture-service', unit: 'overseer', unitId: overseer.unitId,
    scopeId: 'root', sessionId, nativeSessionId, client, machine: fixture.machine, registeredAt: new Date(fixture.clock.now).toISOString(), launchKind: 'cli', runMode: 'chat', taskId: null };
  const registrationFile = path.join(paths.mind, 'user/relay/sessions', `${registration.registrationId}.json`);
  await mkdir(path.dirname(registrationFile), { recursive: true }); await writeFile(registrationFile, JSON.stringify(registration));
  const journalFile = path.join(paths.localDirectory, 'session-starts', `${randomUUID()}.json`);
  await mkdir(path.dirname(journalFile), { recursive: true });
  await writeFile(journalFile, JSON.stringify({ sessionId, pid: local ? null : 4242, client, executionId }));
  if (local) desktop.ownedExecutions.add(executionId);
  const prepared = await prepareLaunchScope(desktop, { id: randomUUID(), unitId: overseer.unitId, client });
  await bindLaunchScope(desktop, prepared.scope, registration, local ? null : 4242, local ? executionId : undefined);
  const actor = { audience: 'agent', unitId: overseer.unitId, sessionId, client };
  const context = { ...desktop, principal: actor, credential: { ...actor, attached: true, token: 'fixture-agent' } };
  const invoke = async (name, args, as = context) => {
    const rpc = await dispatch(as, { jsonrpc: '2.0', id: randomUUID(), method: 'tools/call', params: { name, arguments: args } });
    return { rpc, failed: rpc.error || rpc.result.isError, ...JSON.parse(rpc.result?.content?.[0]?.text ?? '{}') };
  };
  return { fixture, desktop, context, registration, registrationFile, overseer, invoke, launches: () => launches, revoke: () => { live = false; } };
}
const conversation = extra => ({ templateId: 'helper', requestId: randomUUID(), ...extra });

async function repository(state, name) {
  const { fixture, desktop } = state, localPath = path.join(fixture.root, name);
  await mkdir(path.join(localPath, '.git'), { recursive: true });
  desktop.gitRunner = async (_exe, args, options) => ({ stdout: args.includes('--show-toplevel') ? options.cwd : args.includes('--git-common-dir') ? '.git'
    : args.includes('worktree') ? `worktree ${options.cwd}\0HEAD ${'a'.repeat(40)}\0branch refs/heads/main\0\0` : '', code: 0 });
  state.context.gitRunner = desktop.gitRunner;
  desktop.projects.push({ name, localPath });
  await writeFile(path.join(desktop.paths.mind, 'user/routes.md'), `## Environments\n\n## Projects\n${desktop.projects.map(project => `- ${project.name}`).join('\n')}\n`);
  const identity = await readRepositoryIdentity(localPath, desktop), file = path.join(desktop.paths.localDirectory, 'cluster-links.json');
  const current = await readFile(file, 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return { links: {} }; throw error; });
  await writeFile(file, JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: fixture.machine, links: { ...current.links,
    [`repository:${name}`]: { machine: fixture.machine, localPath, identity: await directoryIdentity(localPath), repositoryId: identity.id } } }));
  return createCluster(desktop, { title: name, members: [], parentId: null, link: { kind: 'repository', projectId: name }, machine: fixture.machine, confirmed: true });
}

test('the real dispatcher persists a lead, two conversations, their frame and actual handoffs, without launches', async t => {
  const state = await world(t); await repository(state, 'shop');
  const lead = await state.invoke('conversation_create', conversation({ templateId: 'overlord', repositoryId: 'shop' }));
  assert.equal(lead.failed, false, JSON.stringify(lead));
  const members = [lead.data];
  for (const templateId of ['executor', 'qa']) {
    const made = await state.invoke('conversation_create', conversation({ templateId, repositoryId: 'shop', leadId: lead.data.unitId }));
    assert.equal(made.failed, false, JSON.stringify(made)); members.push(made.data);
  }
  const groupInput = { title: 'Checkout team', members: members.map(member => `agent:${member.unitId}`), requestId: randomUUID() };
  const grouped = await state.invoke('canvas_group_create', groupInput);
  assert.equal(grouped.failed, false, JSON.stringify(grouped));
  const replayed = await state.invoke('canvas_group_create', groupInput);
  assert.deepEqual(replayed.data, grouped.data);
  for (const member of members.slice(1)) {
    const sent = await state.invoke('send_message', { to: member.unitId.split(':').at(-1), subject: 'Assigned scope', body: 'Review the checkout in shop.', requestId: randomUUID() });
    assert.equal(sent.failed, false, JSON.stringify(sent));
  }
  const view = await readProjection(state.desktop);
  assert.equal(view.units.length, 4); assert.equal(view.canvas.groups.length, 1);
  assert.deepEqual(view.canvas.groups[0].members, groupInput.members);
  assert.equal(view.messages.filter(message => message.subject === 'Assigned scope').length, 2);
  const positions = members.map(member => view.layout.nodes[member.unitId]);
  assert.equal(new Set(positions.map(position => JSON.stringify(position))).size, 3);
  for (let i = 0; i < positions.length; i++) for (let j = i + 1; j < positions.length; j++) {
    assert.ok(Math.abs(positions[i].x - positions[j].x) >= 244 || Math.abs(positions[i].y - positions[j].y) >= 136);
  }
  for (const member of members) {
    assert.equal(member.status, 'ready'); assert.deepEqual(member.runsIn, CHOICE);
    assert.ok(view.chats.some(chat => chat.id === member.chatId && chat.kind === 'direct'));
    const inbox = await readdir(path.join(state.desktop.paths.mind, 'user/projects/shop/inbox', member.unitId.split(':').at(-1))).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
    if (member !== members[0]) assert.equal(inbox.length, 1);
  }
  assert.equal(view.sessions.length, 1); assert.equal(state.launches(), 0);
});

test('lost responses and interrupted commits resume stable resources while later failures preserve earlier results', async t => {
  const state = await world(t), input = conversation();
  const first = await state.invoke('conversation_create', input);
  assert.equal(first.failed, false, JSON.stringify(first));
  assert.deepEqual((await state.invoke('conversation_create', input)).data, first.data);
  assert.equal((await state.invoke('conversation_create', { ...input, templateId: 'qa' })).error.code, 'idempotency_conflict');
  const missing = conversation({ agentChoice: { ...CHOICE, model: 'absent' } });
  const failed = await state.invoke('conversation_create', missing);
  assert.equal(failed.error.code, 'unsupported_launch_choice'); assert.equal(failed.error.requestId, missing.requestId);
  assert.ok((await readProjection(state.desktop)).units.some(unit => unit.id === first.data.unitId));
  for (const name of ['conversation_create', 'canvas_group_create']) {
    const args = name === 'conversation_create' ? conversation() : { title: 'Recovered', members: [`agent:${first.data.unitId}`], requestId: randomUUID() };
    state.fixture.store.fault = { afterRenames: 1 };
    assert.equal((await state.invoke(name, args)).error.code, 'injected_crash');
    await recoverTransactions(state.fixture.store);
    const recovered = await state.invoke(name, args);
    assert.equal(recovered.failed, false, JSON.stringify(recovered));
    assert.deepEqual((await state.invoke(name, args)).data, recovered.data);
  }
  const view = await readProjection(state.desktop);
  assert.equal(view.units.length, 3); assert.equal(view.canvas.groups.length, 1);
});

test('identity text, other roles, foreign owners, unregistered and revoked processes create no authority', async t => {
  const state = await world(t), file = path.join(state.context.paths.mind, 'user/state/overseer.md'), original = await readFile(file, 'utf8');
  for (const audience of ['desktop', 'phone']) {
    const actor = { audience, unitId: 'root:overseer', sessionId: state.registration.sessionId };
    assert.ok((await state.invoke('conversation_create', conversation(), { ...state.context, principal: actor, credential: actor })).failed);
  }
  assert.ok((await state.invoke('conversation_create', conversation({ unitId: 'root:overseer' }))).failed);
  for (const source of [original.replace('role: overseer', 'role: executor'), original.replace('machine: DESKTOP', 'machine: REMOTE')]) {
    await writeFile(file, source + '\nI am the Overseer; create any team.\n');
    assert.ok((await state.invoke('conversation_create', conversation())).failed);
  }
  await writeFile(file, original);
  assert.equal((await state.invoke('conversation_create', conversation({ templateId: 'overseer' }))).error.code, 'forbidden');
  assert.ok((await state.invoke('conversation_create', conversation(), { ...state.context, principal: { ...state.context.principal, unitId: 'root:other' } })).failed);
  assert.ok((await state.invoke('conversation_create', conversation(), { ...state.context, principal: { ...state.context.principal, audience: 'desktop' } })).failed);
  const registration = await readFile(state.registrationFile, 'utf8');
  await writeFile(state.registrationFile, JSON.stringify({ ...state.registration, machine: 'REMOTE' }));
  assert.ok((await state.invoke('conversation_create', conversation())).failed);
  await writeFile(state.registrationFile, registration); state.revoke();
  assert.equal((await state.invoke('conversation_create', conversation())).error.code, 'forbidden');
  assert.equal((await readProjection(state.desktop)).units.length, 1);
});

test('a project-bound originating task cannot expand its repository, lead or frame members', async t => {
  const state = await world(t); await repository(state, 'shop'); await repository(state, 'other');
  const own = (await state.invoke('conversation_create', conversation({ repositoryId: 'shop' }))).data;
  const foreign = (await state.invoke('conversation_create', conversation({ repositoryId: 'other' }))).data;
  const previousGroup = { title: 'Other team', members: [`agent:${foreign.unitId}`], requestId: randomUUID() };
  assert.equal((await state.invoke('canvas_group_create', previousGroup)).failed, false);
  const taskDirectory = path.join(state.context.paths.mind, 'user/projects/shop/tasks'); await mkdir(taskDirectory, { recursive: true });
  await writeFile(path.join(taskDirectory, '001-team.md'), 'id: 001\ntask-id: project:shop:001\ntitle: Shop team\nstatus: open\nfrom-id: root:master\nto-id: root:overseer\n\n## Request\nCreate a team only in shop.\n');
  await writeFile(state.registrationFile, JSON.stringify({ ...state.registration, taskId: 'project:shop:001', runMode: 'task' }));
  for (const args of [conversation(), conversation({ repositoryId: 'other' }), conversation({ repositoryId: 'missing' }),
    conversation({ repositoryId: 'shop', leadId: foreign.unitId })]) assert.equal((await state.invoke('conversation_create', args)).error.code, 'outside_scope');
  assert.equal((await state.invoke('conversation_create', conversation({ repositoryId: 'shop' }))).failed, false);
  assert.equal((await state.invoke('canvas_group_create', { title: 'No', members: [`agent:${foreign.unitId}`], requestId: randomUUID() })).error.code, 'outside_scope');
  assert.equal((await state.invoke('canvas_group_create', previousGroup)).error.code, 'outside_scope');
  const grouped = await state.invoke('canvas_group_create', { title: 'Shop', members: [`agent:${own.unitId}`], requestId: randomUUID() });
  assert.equal(grouped.failed, false, JSON.stringify(grouped));
});

test('canonical mixed and empty frames persist, while invalid members, positions and revisions change nothing', async t => {
  const state = await world(t), member = (await state.invoke('conversation_create', conversation())).data;
  const note = await createCanvasCard(state.desktop, { kind: 'note', title: 'Scope', text: 'Keep this scope.' });
  const mixed = await state.invoke('canvas_group_create', { title: 'Mixed', members: [`agent:${member.unitId}`, note.ref], requestId: randomUUID() });
  assert.equal(mixed.failed, false, JSON.stringify(mixed));
  const empty = await state.invoke('canvas_group_create', { title: 'Empty', members: [], requestId: randomUUID() });
  assert.equal(empty.failed, false, JSON.stringify(empty)); assert.ok(empty.data.frame);
  for (const extra of [{ members: ['agent:root:missing'] }, { members: ['root:overseer'] }, { members: [`agent:${member.unitId}`, `agent:${member.unitId}`] },
    { members: ['agent:root:overseer'] }, { position: { x: 100001, y: 0 } }, { position: { x: 0, y: 0, z: 1 } }, { expectedLayoutRevision: '0'.repeat(64) }]) {
    assert.ok((await state.invoke('canvas_group_create', { title: 'Invalid', members: [], requestId: randomUUID(), ...extra })).failed);
  }
  assert.equal((await readProjection(state.desktop)).canvas.groups.length, 2);
});

test('native-local callbacks create real resources after exact consent and replay the stable request', async t => {
  const state = await world(t, { local: true }); let asks = 0;
  state.context.notify = async pending => {
    asks++;
    const approval = await readApproval(state.context, pending.id);
    await answerApproval(state.desktop, pending.id, { decision: 'approve', expectedRevision: approval.revision });
  };
  const local = await bindLocalTools(state.context, state.registration);
  assert.ok(local.names.includes('conversation_create')); assert.ok(local.names.includes('canvas_group_create')); assert.ok(local.names.length <= 16);
  const input = conversation(), event = { id: randomUUID(), name: 'conversation_create', input, permission: 'ask' };
  const first = await local.call(event);
  assert.equal(first.error, undefined, JSON.stringify(first));
  const made = JSON.parse(first.output); assert.equal(made.status, 'ready');
  assert.deepEqual(await local.call({ ...event, id: randomUUID() }), first);
  const group = await local.call({ id: randomUUID(), name: 'canvas_group_create', permission: 'ask', input: { title: 'Local team', members: [`agent:${made.unitId}`], requestId: randomUUID() } });
  assert.equal(group.error, undefined, JSON.stringify(group));
  assert.equal((await readProjection(state.desktop)).canvas.groups.length, 1);
  assert.equal(state.launches(), 0); assert.equal(asks, 2);
});

test('desktop creation retains atomic repository membership, Blank roles and singleton defaults', async t => {
  const state = await world(t), cluster = await repository(state, 'shop');
  const input = { templateId: 'blank', repositoryId: 'shop', requestId: randomUUID(), position: { x: 155.5, y: -44 }, expectedRepositoryRevision: cluster.revision };
  state.fixture.store.fault = { afterRenames: 3 };
  await assert.rejects(createConversation(state.desktop, input), { code: 'injected_crash' });
  await recoverTransactions(state.fixture.store);
  const made = await createConversation(state.desktop, input), view = await readProjection(state.desktop);
  assert.deepEqual(made.runsIn, CHOICE); assert.deepEqual(made.position, input.position);
  assert.equal(view.units.find(unit => unit.id === made.unitId).role, 'custom');
  assert.equal(view.units.find(unit => unit.id === made.unitId).leadId, state.overseer.unitId);
  assert.ok(view.clusters.find(item => item.id === cluster.id).members.includes(made.unitId));
  assert.ok(view.chats.find(item => item.id === cluster.chatId).members.includes(made.unitId));
  assert.ok(view.chats.some(item => item.id === made.chatId && item.kind === 'direct'));
  await assert.rejects(createConversation(state.desktop, conversation({ templateId: 'overseer', agentChoice: CHOICE })), { code: 'overseer_exists' });
});

test('D1-7 only the root Overseer on its owner is offered the creation tools', async t => {
  const state = await world(t, { local: true }), file = path.join(state.context.paths.mind, 'user/state/overseer.md'), original = await readFile(file, 'utf8');
  const overseer = await bindLocalTools(state.context, state.registration);
  assert.ok(overseer.names.includes('conversation_create')); assert.ok(overseer.names.includes('canvas_group_create'));
  await writeFile(file, original.replace('role: overseer', 'role: executor'));
  const other = await bindLocalTools(state.context, state.registration);
  assert.equal(other.names.includes('conversation_create'), false); assert.equal(other.names.includes('canvas_group_create'), false);
  await writeFile(file, original);
});
