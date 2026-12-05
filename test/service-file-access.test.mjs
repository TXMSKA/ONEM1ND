import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { link, mkdir, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bindLaunchScope, prepareLaunchScope, readScopedFile, verifiedFilePath, verifiedSessionScope, writeScopedFile } from '../engine/service/file-access.mjs';
import { createCluster } from '../engine/service/clusters.mjs';
import { directoryIdentity } from '../engine/service/cluster-git.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { answerApproval, readApproval } from '../engine/service/approvals.mjs';
import { callAppBridge } from '../engine/service/app-bridge.mjs';
import { callTool } from '../engine/service/mcp.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

async function world(t, linked = true) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const root = path.join(fixture.root, 'repository'), other = path.join(fixture.root, 'other');
  await mkdir(root); await mkdir(other);
  const unitId = 'root:worker', sessionId = randomUUID(), folderId = randomUUID();
  const context = { paths: fixture.paths, store: fixture.store, now: () => fixture.clock.now,
    principal: { audience: 'desktop', unitId: 'root:master' }, projects: [], ownedPids: new Set([4242]),
    adapters: { codex: { confirm: async proof => proof.unitId === unitId && proof.nativeSessionId === 'owned' } } };
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'state', 'worker.md'), `unit: worker\nunit-id: ${unitId}\nrole: executor\nstate: in\nmachine: DESKTOP\n\nReady.\n`);
  if (linked) await writeFile(path.join(fixture.paths.localDirectory, 'cluster-links.json'), JSON.stringify({ format: 'hivem1nd-cluster-links-v1', machine: 'DESKTOP', links: { // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    [`folder:${folderId}`]: { localPath: root, machine: 'DESKTOP', identity: await directoryIdentity(root) },
  } }));
  const cluster = await createCluster(context, { title: 'Work', members: [unitId], parentId: null,
    link: linked ? { kind: 'folder', folderId } : { kind: 'none' }, machine: 'DESKTOP', confirmed: true });
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId });
  await bindLaunchScope(context, prepared.scope, { sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  const actor = { ...context, principal: { audience: 'agent', unitId, sessionId } };
  return { fixture, context, actor, root, other, prepared, cluster };
}

test('owned file callbacks enforce revisions, creation identity and bounded secret-free reads', async t => {
  const { actor, root } = await world(t);
  const file = path.join(root, 'owned.txt');
  const created = await writeScopedFile(actor, { path: file, text: 'first', expectedRevision: null });
  assert.equal(created.revision, hashBytes(Buffer.from('first')));
  await assert.rejects(writeScopedFile(actor, { path: file, text: 'overwrite', expectedRevision: null }), { code: 'revision_conflict' });
  const read = await readScopedFile(actor, { path: file });
  assert.equal(read.text, 'first');
  await writeScopedFile(actor, { path: file, text: 'next', expectedRevision: read.revision });
  assert.equal(await readFile(file, 'utf8'), 'next');
  await assert.rejects(writeScopedFile(actor, { path: path.join(root, 'missing', 'child'), text: 'bad', expectedRevision: null }), { code: 'scope_unavailable' });
  await writeFile(path.join(root, '.env'), 'API_KEY=fixture-value\nPORT=1234\n');
  const environment = await readScopedFile(actor, { path: path.join(root, '.env') });
  assert.equal(environment.text, 'API_KEY\nPORT');
  assert.equal(JSON.stringify(environment).includes('fixture-value'), false);
  await writeFile(path.join(root, 'private.key'), '-----BEGIN PRIVATE KEY-----\nfixture-key-bytes\n');
  assert.equal((await readScopedFile(actor, { path: path.join(root, 'private.key') })).text, '');
  await writeFile(path.join(root, 'binary'), Buffer.from([0, 1, 2]));
  await assert.rejects(readScopedFile(actor, { path: path.join(root, 'binary') }), { code: 'scope_unavailable' });
});

test('junctions, hard links, sibling prefixes, Windows aliases and a replaced root grant no file authority', async t => {
  const { actor, root, other } = await world(t);
  await writeFile(path.join(other, 'kept.txt'), 'foreign');
  await symlink(other, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const file of [path.join(root, 'escape', 'kept.txt'), path.join(root, 'escape', 'missing.txt')]) {
    await assert.rejects(writeScopedFile(actor, { path: file, text: 'bad', expectedRevision: null }));
  }
  const hard = path.join(root, 'hard.txt'); await link(path.join(other, 'kept.txt'), hard);
  await assert.rejects(writeScopedFile(actor, { path: hard, text: 'bad', expectedRevision: hashBytes(Buffer.from('foreign')) }), { code: 'scope_unavailable' });
  await assert.rejects(readScopedFile(actor, { path: hard }), { code: 'scope_unavailable' });
  await assert.rejects(verifiedFilePath('relative.txt'), { code: 'scope_unavailable' });
  if (process.platform === 'win32') for (const file of [`${root}\\file:stream`, `${root}\\name.`, '\\\\server\\share\\file']) await assert.rejects(verifiedFilePath(file), { code: 'scope_unavailable' });
  const original = `${root}-old`; await rename(root, original); await mkdir(root);
  await assert.rejects(writeScopedFile(actor, { path: path.join(root, 'bad'), text: 'bad', expectedRevision: null }), { code: 'scope_unavailable' });
  assert.equal(await readFile(path.join(other, 'kept.txt'), 'utf8'), 'foreign');
});

test('outside-cluster consent is bound to one exact operation, revision, actor and session', async t => {
  const { actor, context, other } = await world(t, false);
  const input = { path: path.join(other, 'approved.txt'), text: 'approved', expectedRevision: null, requestId: randomUUID() };
  let approvalId;
  await assert.rejects(writeScopedFile(actor, input), error => { approvalId = error.details.approvalId; return error.code === 'outside_scope'; });
  const pending = await readApproval(context, approvalId);
  assert.equal(pending.alwaysAllowed, false);
  await assert.rejects(answerApproval(context, approvalId, { decision: 'approve-always', expectedRevision: pending.revision }), { code: 'always_unavailable' });
  await answerApproval(context, approvalId, { decision: 'approve', expectedRevision: pending.revision });
  await assert.rejects(writeScopedFile(actor, { ...input, text: 'different', approvalId }), { code: 'outside_scope' });
  await writeScopedFile(actor, { ...input, approvalId });
  assert.equal(await readFile(input.path, 'utf8'), 'approved');
  await assert.rejects(writeScopedFile(actor, { ...input, approvalId }), { code: 'outside_scope' });
  assert.deepEqual((await verifiedSessionScope(actor)).writeRoots, []);
  await assert.rejects(verifiedSessionScope({ ...actor, principal: { ...actor.principal, sessionId: randomUUID() } }));
  actor.ownedPids.clear();
  await assert.rejects(verifiedSessionScope(actor), { code: 'scope_unavailable' });
});

test('a renamed or regrouped cluster keeps the write scope of a running session; a changed link still revokes it', async t => {
  const { context, actor, root, cluster } = await world(t);
  const { patchCluster, readCluster } = await import('../engine/service/clusters.mjs');
  const current = await readCluster(context, cluster.id ?? cluster.cluster?.id ?? cluster.data?.id, { machine: 'DESKTOP' });
  await patchCluster(context, current.id, { title: 'Work, renamed', machine: 'DESKTOP', expectedRevision: current.revision });
  const created = await writeScopedFile(actor, { path: path.join(root, 'after-rename.txt'), text: 'still allowed', expectedRevision: null });
  assert.equal(created.revision, hashBytes(Buffer.from('still allowed')));
  const renamed = await readCluster(context, current.id, { machine: 'DESKTOP' });
  await patchCluster(context, current.id, { link: { kind: 'none' }, machine: 'DESKTOP', expectedRevision: renamed.revision });
  await assert.rejects(writeScopedFile(actor, { path: path.join(root, 'after-unlink.txt'), text: 'not allowed', expectedRevision: null }), { code: 'scope_unavailable' });
});

test('app_open by path gives an agent only the files its session scope reads without approval', async t => {
  const { actor, root, other } = await world(t);
  await writeFile(path.join(root, 'notes.md'), 'Notes');
  await writeFile(path.join(other, 'secret.md'), 'No');
  const events = [];
  const as = principal => ({ ...actor, principal, bus: { emit: event => events.push(event), listening: () => true },
    projects: [{ name: 'repository', localPath: root }, { name: 'other', localPath: other }] });
  const agent = as(actor.principal), desktop = as({ audience: 'desktop', unitId: 'root:master' });
  const position = project => callAppBridge(desktop, { app: 'void', method: 'void.storage.load', params: { location: project, key: `position:${project}` }, clientId: 'check' });
  assert.deepEqual(await callTool(agent, 'app_open', { app: 'void', project: 'repository', path: 'notes.md' }), { opened: true, app: 'void', project: 'repository', path: 'notes.md' });
  assert.equal(events.length, 1);
  for (const input of [{ project: 'other', path: 'secret.md' }, { path: path.join(other, 'secret.md') }]) {
    await assert.rejects(callTool(agent, 'app_open', { app: 'void', ...input }), { code: 'forbidden', status: 403 });
  }
  assert.equal(events.length, 1);
  assert.equal(await position('other'), null);
  assert.equal((await callTool(desktop, 'app_open', { app: 'void', project: 'other', path: 'secret.md' })).opened, true);
  assert.equal((await position('other')).path, 'secret.md');
});

test('D1-4 a root-scope session without a cluster keeps its authority when it is added to a group and loses it only when a workspace is assigned', async t => {
  const { actor, context, root, cluster } = await world(t, false);
  const { patchCluster, readCluster } = await import('../engine/service/clusters.mjs');
  const { replaceHeader } = await import('../engine/service/identity.mjs');
  const empty = await patchCluster(context, cluster.id, { members: [], machine: 'DESKTOP', expectedRevision: cluster.revision });
  const prepared = await prepareLaunchScope(context, { id: randomUUID(), unitId: 'root:worker' });
  await bindLaunchScope(context, prepared.scope, { sessionId: actor.principal.sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  assert.equal((await verifiedSessionScope(actor)).clusterId, null);
  await patchCluster(context, empty.id, { members: ['root:worker'], machine: 'DESKTOP', expectedRevision: (await readCluster(context, empty.id, { machine: 'DESKTOP' })).revision });
  assert.equal((await verifiedSessionScope(actor)).clusterId, null);
  const stateFile = path.join(context.paths.mind, 'user', 'state', 'worker.md');
  await writeFile(stateFile, replaceHeader(replaceHeader(await readFile(stateFile), 'cluster-id', empty.id), 'workspace-revision', randomUUID()));
  await assert.rejects(verifiedSessionScope(actor), { code: 'scope_unavailable' });
  await assert.rejects(writeScopedFile(actor, { path: path.join(root, 'revoked.txt'), text: 'Refused', expectedRevision: null }), { code: 'scope_unavailable' });
});

async function launchedIn(t) {
  const state = await world(t);
  const { replaceHeader } = await import('../engine/service/identity.mjs');
  const stateFile = path.join(state.context.paths.mind, 'user', 'state', 'worker.md');
  await writeFile(stateFile, replaceHeader(await readFile(stateFile), 'cluster-id', state.cluster.id));
  const prepared = await prepareLaunchScope(state.context, { id: randomUUID(), unitId: 'root:worker' });
  await bindLaunchScope(state.context, prepared.scope, { sessionId: state.actor.principal.sessionId, client: 'codex', nativeSessionId: 'owned' }, 4242);
  assert.equal((await verifiedSessionScope(state.actor)).clusterId, state.cluster.id);
  return { ...state, stateFile };
}

test('D1-5 removing an agent from a cluster clears its cluster-id header, so it relaunches at once and the running session is asked to relaunch', async t => {
  const { context, actor, cluster, stateFile } = await launchedIn(t);
  const { patchCluster } = await import('../engine/service/clusters.mjs');
  await patchCluster(context, cluster.id, { members: [], machine: 'DESKTOP', expectedRevision: cluster.revision });
  assert.doesNotMatch(await readFile(stateFile, 'utf8'), /^cluster-id:/m);
  await assert.rejects(verifiedSessionScope(actor), { code: 'scope_unavailable' });
  assert.equal((await prepareLaunchScope(context, { id: randomUUID(), unitId: 'root:worker' })).scope.clusterId, null);
});

test('D1-5 removing the cluster clears the header of its members', async t => {
  const { context, actor, cluster, stateFile } = await launchedIn(t);
  const { removeCluster } = await import('../engine/service/clusters.mjs');
  await removeCluster(context, cluster.id, { machine: 'DESKTOP', confirmed: true, expectedRevision: cluster.revision });
  assert.doesNotMatch(await readFile(stateFile, 'utf8'), /^cluster-id:/m);
  assert.equal((await prepareLaunchScope(context, { id: randomUUID(), unitId: 'root:worker' })).scope.clusterId, null);
});

test('D1-5 a cluster-id header naming a cluster the agent is not in reads as absent', async t => {
  const { context, cluster } = await world(t, false);
  const { clusterChoices } = await import('../engine/service/clusters.mjs');
  const { replaceHeader } = await import('../engine/service/identity.mjs');
  const stateFile = path.join(context.paths.mind, 'user', 'state', 'worker.md');
  await writeFile(stateFile, replaceHeader(await readFile(stateFile), 'cluster-id', randomUUID()));
  const choice = await clusterChoices(context, 'root:worker');
  assert.equal(choice.ambiguous, false);
  assert.equal(choice.clusterId, cluster.id);
});

test('Ask first and the guarded folders reach the service file tools; an approved native change is not asked twice', async t => {
  const { actor, context, root } = await world(t);
  const { NATIVE_APPROVED } = await import('../engine/service/native-permission.mjs');
  const write = (file, extra = {}) => writeScopedFile(actor, { path: file, text: 'x', expectedRevision: null, requestId: randomUUID(), ...extra });
  await write(path.join(root, 'free.txt'));
  await mkdir(path.join(root, '.claude'));
  await assert.rejects(write(path.join(root, '.claude', 'settings.json')), { code: 'outside_scope' });
  await writeFile(path.join(context.paths.localDirectory, 'client-permissions.json'), JSON.stringify({ permissions: [{ id: randomUUID(), machine: 'DESKTOP', client: 'codex',
    actions: ['native.ask-first'], scope: 'hivem1nd-started-sessions', unitId: 'root:worker', grantedAt: new Date(context.now()).toISOString(), grantedBy: 'root:master' }] }));
  await assert.rejects(write(path.join(root, 'asked.txt')), { code: 'outside_scope' });
  await write(path.join(root, 'approved.txt'), { [NATIVE_APPROVED]: true });
  assert.equal(await readFile(path.join(root, 'approved.txt'), 'utf8'), 'x');
});

test('an agent with no folder asks for what it does in its own start folder, and nothing else of the service opens', async t => {
  const { actor, context, prepared } = await world(t, false);
  const { requestNativeOperation } = await import('../engine/service/file-access.mjs');
  const { listApprovals } = await import('../engine/service/approvals.mjs');
  assert.equal(path.basename(prepared.cwd), 'work');
  const boundary = { verified: true, confined: false, authorize: async () => ({ authorized: true }) };
  const ask = { ...actor, nativeApprovalTimeoutMs: 30 };
  assert.equal(await requestNativeOperation(ask, { kind: 'process', command: 'node a.mjs', cwd: prepared.cwd, nativeSessionId: 'owned', id: 'one' }, boundary), false, 'nobody answered');
  const cards = await listApprovals(context, { state: 'cancelled' });
  assert.equal(cards.items.length, 1, 'it asked, and the unanswered card is closed');
  assert.equal(await requestNativeOperation(ask, { kind: 'write', paths: [path.join(prepared.directory, 'scope.json')], nativeSessionId: 'owned', id: 'two' }, boundary), false);
  assert.equal((await listApprovals(context, { state: 'cancelled' })).items.length, 1, 'the file of its authority is never offered');
});
