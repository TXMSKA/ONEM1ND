import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { createNativeAdapter, enqueueStart } from '../engine/service/adapters.mjs';
import { assertAdditionRequest, closeAdditionJobs, inspectAddition, openAdditionUpload,
  readAdditionPreview, retryAdditionPreview, writeAdditionChunk } from '../engine/service/additions.mjs';
import { answerAsk } from '../engine/service/asks.mjs';
import { readMailbox, recoverMailboxReads } from '../engine/service/chats.mjs';
import { recordSyncConflict } from '../engine/service/conflicts.mjs';
import { createText, listHistory, readEditor, removeEditor, replaceText, restoreHistory } from '../engine/service/editors.mjs';
import { createEventBus } from '../engine/service/events.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { servicePaths } from '../engine/service/paths.mjs';
import { planRevision } from '../engine/service/plans.mjs';
import { openRunSupervisor } from '../engine/service/run-supervision.mjs';
import { runFile } from '../engine/service/runs.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { stopService } from '../engine/service/service.mjs';
import { stopAllSessions } from '../engine/service/stop-all.mjs';
import { createStore, recoverTransactions } from '../engine/service/store.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { WEBP } from './media-fixture.mjs';

async function put(file, bytes) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, bytes);
}

async function fixture(t) {
  const parent = path.resolve(import.meta.dirname, '../.tmp/qa-candidate/sweep-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'service-'));
  const paths = servicePaths({ platform: process.platform, home: root, env: { LOCALAPPDATA: root },
    cosmicPath: path.join(root, 'local'), mindPath: path.join(root, 'mind'), machine: 'DESK' });
  const clock = { time: Date.now() };
  const now = () => clock.time;
  const store = createStore({ root, confineRoot: root, localDirectory: paths.localDirectory, mindPath: paths.mind, now });
  store.aclRunner = stubAclRunner();
  const project = path.join(root, 'project');
  for (const dir of [path.join(paths.mind, 'user'), paths.localDirectory, project]) await fs.mkdir(dir, { recursive: true });
  const context = { root, paths, store, now, env: {}, projects: [{ name: 'shop', localPath: project }],
    principal: { stableId: 'owner', audience: 'desktop', unitId: 'root:master' } };
  context.ledger = openLedger({ store, paths, now, machine: paths.machine });
  t.after(async () => { await closeAdditionJobs(context); await fs.rm(root, { recursive: true, force: true }); });
  return { context, project, clock };
}

test('297 recovery preserves a direct message completed after the archive commits', async t => {
  const { context } = await fixture(t);
  const unit = 'root:master';
  const id = randomUUID();
  const inbox = path.join(context.paths.mind, 'user/inbox/master');
  const name = '20261124-101000-LAPTOP-' + id + '.md';
  await fs.mkdir(inbox, { recursive: true });
  // An offline agent can stream the documented /msg file without a body-bytes header.
  const writer = await fs.open(path.join(inbox, name), 'wx');
  t.after(() => writer.close());
  const prefix = [`id: ${id}`, 'from: worker', 'to: master', 'machine: LAPTOP',
    'timestamp: 2026-11-24T13:10:00.000Z', 'date: 2026-11-24 10:10', 'priority: normal',
    'subject: Notes', `thread-id: ${id}`, 'reply-to:', 'reply-requested: false', 'attachments: []', '', 'First line.'].join('\n');
  const tail = '\nFinal decision.\n';
  await writer.writeFile(prefix);
  context.store.fault = { afterReceipt: true };
  await assert.rejects(readMailbox(context, unit, { messageIds: [id] }), { code: 'injected_crash' });
  await writer.writeFile(tail);
  await writer.close();
  const store = createStore({ root: context.root, confineRoot: context.root, mindPath: context.paths.mind,
    localDirectory: context.paths.localDirectory, now: context.now });
  store.aclRunner = context.store.aclRunner;
  await recoverTransactions(store);
  const restart = { ...context, store };
  const archive = path.join(context.paths.mind, 'user/relay/archive/by-unit', Buffer.from(unit).toString('base64url'), name);
  assert.equal(await fs.readFile(archive, 'utf8'), prefix);
  assert.equal(await fs.readFile(path.join(inbox, name), 'utf8'), prefix + tail);
  try { await recoverMailboxReads(restart); }
  catch (error) { if (!['archive_collision', 'revision_conflict'].includes(error.code)) throw error; }
  const copies = await Promise.all([archive, path.join(inbox, name)].map(file =>
    fs.readFile(file, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return null; })));
  assert.ok(copies.includes(prefix + tail), 'Recovery discarded the final decision');
});

test('303 a conflict choice preserves edits made after review', async t => {
  const { context } = await fixture(t);
  const target = path.join(context.paths.mind, 'user/notes.md');
  const copy = 'user/notes.md.conflict-LAPTOP-20261120T023000000Z';
  await put(target, 'Desk draft');
  await put(path.join(context.paths.mind, copy), 'Laptop draft');
  const ask = await recordSyncConflict(context, copy);
  assert.equal(ask.options.find(option => option.id === 'current').text, 'Desk draft');
  await put(target, 'Desk draft with final edits');
  try { await answerAsk(context, ask.id, { decision: 'keep', optionId: 'copy' }); }
  catch (error) { if (!['ask_stale', 'revision_conflict'].includes(error.code)) throw error; }
  assert.equal(await fs.readFile(target, 'utf8'), 'Desk draft with final edits');
});

test('305 stop all accounts for an owned launch awaiting registration', async t => {
  const { context } = await fixture(t);
  const unitId = 'root:worker';
  const state = 'unit: worker\nunit-id: root:worker\nrole: executor\nstate: out\nmachine: DESK\nruns-in: {"client":"cursor","model":"strong","effort":"high","mode":null}\n\n';
  await put(path.join(context.paths.mind, 'user/state/worker.md'), state);
  const signaled = [];
  const adapter = createNativeAdapter('cursor', { fixture: true, models: ['strong'], signaled,
    transcript: ['{"jsonrpc":"2.0","id":2,"result":{"sessionId":"work-chat"}}'] });
  context.adapters = { cursor: adapter };
  context.beat = { state: 'running', heartbeatAt: new Date(context.now()).toISOString() };
  t.after(() => adapter.close());
  const directory = path.join(context.paths.mind, 'user/relay/sessions');
  const staging = Promise.withResolvers(), resume = Promise.withResolvers();
  const rename = fs.rename;
  fs.rename = async (from, to) => {
    if (path.dirname(to) === directory && to.endsWith('.json')) { staging.resolve(); await resume.promise; }
    return rename(from, to);
  };
  syncBuiltinESMExports();
  let timer;
  try {
    const launch = enqueueStart(context, { unitId, client: 'cursor', runMode: 'chat', stateRevision: hashBytes(Buffer.from(state)) });
    await Promise.race([staging.promise, launch.then(() => { throw Error('Registration publication was not observed'); })]);
    assert.equal(context.ownedPids.size, 1);
    const batch = stopAllSessions(context);
    // A future drain that waits for registration must get a chance to finish.
    await Promise.race([batch, new Promise(r => { timer = setTimeout(r, 1200); })]);
    resume.resolve();
    const [, result] = await Promise.all([launch, batch]);
    assert.ok(signaled.length || result.sessions.some(row => row.state === 'failed'),
      'Stop all recorded success while its owned session was still running');
  } finally { clearTimeout(timer); resume.resolve(); fs.rename = rename; syncBuiltinESMExports(); }
});

test('308 restoring a surviving text retains its historical image', async t => {
  const { context, project } = await fixture(t);
  const id = randomUUID() + '.webp';
  const image = path.join(project, 'docs/flows/assets', id);
  await put(image, WEBP);
  const document = { title: 'Field notes', rev: 0, cover: 'assets/' + id, pages: [{ k: 'Entry', en: 'First draft', es: 'Borrador' }] };
  const create = file => createText(context, { project: 'shop', path: 'docs/' + file + '.json', document });
  const discarded = await create('draft');
  const kept = await create('notes');
  const version = (await listHistory(context, kept.id)).items[0];
  const next = await replaceText(context, kept.id, { document: { ...kept.document, cover: 'none' }, expectedRevision: kept.revision });
  const current = await readEditor(context, discarded.id);
  await removeEditor(context, discarded.id, { confirmed: true, expectedRevision: current.revision,
    expectedCommentsRevision: current.commentsRevision, expectedAttachmentRevision: current.attachmentRevision,
    expectedLibraryRevision: current.libraryRevision });
  const restored = await restoreHistory(context, kept.id, version.id, { expectedRevision: next.revision, expectedCommentsRevision: next.commentsRevision });
  assert.equal(restored.document.cover, document.cover);
  const bytes = await fs.readFile(image).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  assert.ok(bytes?.equals(WEBP), 'The restored version must still have its image');
});

test('309 a retained host stays open during a run rescan', async t => {
  const { context } = await fixture(t);
  context.bus = createEventBus({ now: context.now, machine: context.paths.machine });
  const supervisor = await openRunSupervisor(context);
  t.after(() => supervisor.close());
  const id = randomUUID(), at = new Date(context.now()).toISOString();
  const record = planRevision({ format: 'hivem1nd-run-v1', id, planId: randomUUID(), clusterId: randomUUID(),
    machine: context.paths.machine, state: 'open', mode: 'planning', startedAt: at, attempts: [
      { role: 'coordinator', id: randomUUID(), sentAt: at, confirmedAt: null, resolved: false, notifications: [] }],
    watches: [], messages: [], alerts: [], sequence: 0 });
  await put(runFile(context, id), JSON.stringify(record));
  const changed = () => context.bus.emit({ name: 'run.changed', data: { runId: id } });
  changed();
  for (let tries = 0; supervisor.timerCount === 0 && tries < 200; tries++) await new Promise(r => setTimeout(r, 10));
  assert.equal(supervisor.openCount, 1);
  changed();
  // The event listener queues the rescan. Release the last viewer at the next microtask,
  // before the directory read can complete, with the same run still on disk.
  await Promise.resolve();
  const result = await stopService({ options: { paths: context.paths, store: context.store, retainHosts: true },
    nonce: randomUUID(), runSupervisor: supervisor });
  assert.equal(result.inUse, true, 'The open run still needs its host');
});

test('310 adapter shutdown retains ownership until the child exits', async t => {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(),
    stdin: { write() {}, end() {} }, pid: 4243, exitCode: null, kill() { return false; } });
  const adapter = createNativeAdapter('claude', { env: {}, command: 'in-memory-child', spawn(_cmd, args) {
    const id = args[args.indexOf('--session-id') + 1];
    queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ type: 'system', subtype: 'init', session_id: id }) + '\n'));
    return child;
  } });
  t.after(async () => { child.exitCode = 0; child.emit('exit', 0); await adapter.close(); });
  const session = await adapter.create({});
  const proof = { ...session, client: 'claude' };
  assert.equal(await adapter.confirm(proof), true);
  await adapter.close().catch(error => { if (error.code !== 'stop_unavailable') throw error; });
  assert.equal(child.exitCode, null);
  assert.equal(await adapter.confirm(proof), true, 'The live child must remain available for another stop');
});

test('316 expiry preserves a retry committed while the request was reading', async t => {
  const { context, clock } = await fixture(t);
  context.additionOwner = context;
  const machine = context.paths.machine;
  const upload = await openAdditionUpload(context, { machine, name: 'notes' });
  await writeAdditionChunk(context, upload.uploadId, { path: 'notes.md', index: 0, total: 2,
    base64: Buffer.alloc(65536, 97).toString('base64') });
  const review = await inspectAddition(context, { machine, source: { kind: 'folder', uploadId: upload.uploadId }, updateOf: null });
  await context.additionJobs.get(review.id)?.promise;
  assert.equal((await readAdditionPreview(context, review.id)).state, 'failed');
  const file = path.join(context.paths.localDirectory, 'additions/previews', review.id + '.json');
  const record = async () => JSON.parse(await fs.readFile(file, 'utf8'));
  const firstAttempt = (await record()).attemptId;
  clock.time = Date.parse(review.expiresAt) - 1;
  const loaded = Promise.withResolvers(), resume = Promise.withResolvers();
  const open = fs.open;
  let paused = false;
  fs.open = async (target, ...args) => {
    const handle = await open(target, ...args);
    if (target === file && !paused) {
      paused = true;
      const close = handle.close.bind(handle);
      handle.close = async () => { await close(); loaded.resolve(); await resume.promise; };
    }
    return handle;
  };
  syncBuiltinESMExports();
  let timer;
  try {
    const checking = assertAdditionRequest(context, 'read', null, review.id).catch(error => {
      if (error.code !== 'preview_expired') throw error;
    });
    await Promise.race([loaded.promise, checking]);
    assert.ok(paused);
    const retry = retryAdditionPreview(context, review.id).then(async next => {
      assert.equal(next.state, 'inspecting');
      await context.additionJobs.get(review.id)?.promise;
      const nextAttempt = (await record()).attemptId;
      assert.notEqual(nextAttempt, firstAttempt);
      return nextAttempt;
    });
    // If the reader holds the writer lock, let it finish before expiry so the retry can proceed.
    const committedFirst = await Promise.race([retry, new Promise(r => { timer = setTimeout(r, 1800); })]);
    if (committedFirst) clock.time = Date.parse(review.expiresAt);
    resume.resolve();
    const [, nextAttempt] = await Promise.all([checking, retry]);
    assert.equal((await record()).attemptId, nextAttempt, 'Expiry rewound the saved retry');
  } finally { clearTimeout(timer); resume.resolve(); fs.open = open; syncBuiltinESMExports(); }
});
