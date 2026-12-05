import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21c, the service side of the notices (board row 13): a conflict is one ask with the versions as options (sync copy, canvas
// layout, editor draft); stop all notes what each session was doing and resume all repeats what was cut; the wait for a usage
// limit is kept by the service and survives a restart.
const asks = () => import('../engine/service/asks.mjs');
const conflicts = () => import('../engine/service/conflicts.mjs');
const stopAll = () => import('../engine/service/stop-all.mjs');
const waits = () => import('../engine/service/limit-waits.mjs');
const UNIT = 'project:shop:executor-shop';
const LEAD = 'project:shop:overlord-shop';

async function world(t) {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const base = { store: f.store, paths: f.paths, now: () => f.clock.now };
  const desktop = { ...base, principal: { audience: 'desktop', unitId: 'root:master' } };
  const put = async (relative, text) => {
    const file = path.join(f.paths.mind, ...relative.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
    return file;
  };
  return { f, base, desktop, put };
}

const state = (unitId, name) => `unit: ${name}\nunit-id: ${unitId}\nrole: executor\nstate: in\nmachine: DESKTOP\nruns-in: {"client":"codex","model":"strong","effort":"auto","mode":null}\n\nReady.\n`;

test('a sync conflict copy becomes one ask in the Overseer conversation; Keep applies the version chosen', async t => {
  const { f, desktop, put } = await world(t);
  const { recordSyncConflicts } = await conflicts();
  const { answerAsk, loadAskItems } = await asks();
  await put('user/notes/shipping.md', 'Free shipping over 50 waits for the next version.\n');
  await put('user/notes/shipping.md.conflict-LAPTOP-20261112T100400000Z', 'Free shipping over 60 starts in May.\n');
  const made = await recordSyncConflicts(desktop, [{ type: 'sync.conflict', path: 'user/notes/shipping.md.conflict-LAPTOP-20261112T100400000Z', id: 'c1' }]);
  assert.equal(made.length, 1);
  // The same event again makes no second ask.
  assert.equal((await recordSyncConflicts(desktop, [{ type: 'sync.conflict', path: 'user/notes/shipping.md.conflict-LAPTOP-20261112T100400000Z', id: 'c1' }])).length, 0);
  const [item] = (await loadAskItems(desktop)).filter(entry => entry.shape === 'conflict');
  assert.equal(item.unitId, 'root:overseer');
  assert.equal(item.state, 'pending');
  assert.equal(item.subjectKind, 'file');
  assert.deepEqual(item.options.map(option => [option.id, option.machine ?? null]), [['current', 'DESKTOP'], ['copy', 'LAPTOP'], ['both', 'LAPTOP']]);
  assert.equal(item.options[1].at, '2026-11-12T10:04:00.000Z');
  assert.match(item.options[1].text, /over 60/);
  const answered = await answerAsk(desktop, item.askId, { decision: 'keep', optionId: 'copy' });
  assert.equal(answered.state, 'answered');
  assert.equal(await readFile(path.join(f.paths.mind, 'user', 'notes', 'shipping.md'), 'utf8'), 'Free shipping over 60 starts in May.\n');
  assert.deepEqual((await readdir(path.join(f.paths.mind, 'user', 'notes'))).filter(name => name.includes('.conflict-')), [], 'the copy is gone');
  await assert.rejects(answerAsk(desktop, item.askId, { decision: 'keep', optionId: 'current' }), { code: 'ask_answered' });
});

test('Keep both leaves the other version beside the file; Not now leaves both where they are', async t => {
  const { f, desktop, put } = await world(t);
  const { recordSyncConflict } = await conflicts();
  const { answerAsk } = await asks();
  await put('user/notes/plan.md', 'Plan A\n');
  await put('user/notes/plan.md.conflict-LAPTOP-20261112T100500000Z', 'Plan B\n');
  const both = await recordSyncConflict(desktop, 'user/notes/plan.md.conflict-LAPTOP-20261112T100500000Z');
  await answerAsk(desktop, both.id, { decision: 'keep', optionId: 'both' });
  assert.equal(await readFile(path.join(f.paths.mind, 'user', 'notes', 'plan.md'), 'utf8'), 'Plan A\n');
  assert.equal(await readFile(path.join(f.paths.mind, 'user', 'notes', 'plan (LAPTOP).md'), 'utf8'), 'Plan B\n');
  await put('user/notes/later.md', 'One\n');
  await put('user/notes/later.md.conflict-LAPTOP-20261112T100600000Z', 'Two\n');
  const later = await recordSyncConflict(desktop, 'user/notes/later.md.conflict-LAPTOP-20261112T100600000Z');
  assert.equal((await answerAsk(desktop, later.id, { decision: 'not-now' })).state, 'declined');
  assert.ok((await readdir(path.join(f.paths.mind, 'user', 'notes'))).includes('later.md.conflict-LAPTOP-20261112T100600000Z'), 'the copy stays');
});

test('the canvas arranged on two computers is a conflict of two layouts, each counting what it moved', async t => {
  const { desktop, put } = await world(t);
  const { recordSyncConflict, layoutDifference } = await conflicts();
  const mine = { format: 'hivem1nd-layout-v1', nodes: { a: { x: 0, y: 0 }, b: { x: 10, y: 0 }, c: { x: 20, y: 0 } }, groups: {}, cards: {}, frames: {} };
  const theirs = { format: 'hivem1nd-layout-v1', nodes: { a: { x: 5, y: 0 }, b: { x: 10, y: 0 }, c: { x: 25, y: 0 } }, groups: { 'project:shop': { x: 0, y: 0, collapsed: false } }, cards: {}, frames: {} };
  await put('user/gui/layout.json', JSON.stringify(mine));
  await put('user/gui/layout.json.conflict-LAPTOP-20261112T100500000Z', JSON.stringify(theirs));
  assert.deepEqual(layoutDifference(Buffer.from(JSON.stringify(mine)), Buffer.from(JSON.stringify(theirs))), { mine: { moved: 2, added: 0 }, theirs: { moved: 2, added: 1 } });
  const ask = await recordSyncConflict(desktop, 'user/gui/layout.json.conflict-LAPTOP-20261112T100500000Z');
  assert.equal(ask.subjectKind, 'layout');
  assert.deepEqual(ask.options.map(option => option.id), ['current', 'copy'], 'one layout is kept: no Keep both');
  assert.deepEqual(ask.options[1].layout, { moved: 2, added: 1 });
});

test('a draft that could not be saved because a newer version was saved elsewhere is a conflict ask that keeps the draft', async t => {
  const { f, desktop } = await world(t);
  const { recordDraftConflict } = await conflicts();
  const { answerAsk, loadAskItems } = await asks();
  const folder = path.join(f.root, 'shop', 'docs');
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, 'Launch post.md');
  await writeFile(file, '# The corner shop turns ten\nSaved on LAPTOP.\n');
  const draft = Buffer.from('# Ten years of the corner shop\nDraft here.\n');
  const ask = await recordDraftConflict(desktop, { file, draft, savedBy: 'LAPTOP' });
  const [item] = (await loadAskItems(desktop)).filter(entry => entry.source === 'draft');
  assert.equal(item.subject.name, 'Launch post');
  assert.deepEqual(item.options.map(option => option.id), ['mine', 'saved', 'both']);
  assert.equal(item.draft, undefined, 'the draft bytes stay with the service');
  await answerAsk(desktop, ask.id, { decision: 'keep', optionId: 'both' });
  assert.equal(await readFile(path.join(folder, 'Launch post, draft.md'), 'utf8'), draft.toString());
  // Keeping the draft over a text that changed again is refused instead of losing that change.
  const second = await recordDraftConflict(desktop, { file, draft: Buffer.from('Another draft.\n') });
  await writeFile(file, 'Changed again.\n');
  await assert.rejects(answerAsk(desktop, second.id, { decision: 'keep', optionId: 'mine' }), { code: 'ask_stale' });
});

test('stop all stops every session here and notes what each was doing; resume all repeats what was cut first', async t => {
  const { f, desktop, put } = await world(t);
  const { stopAllSessions, resumeAllSessions, readStopAll, cutOf } = await stopAll();
  const { turnCollector } = await import('../engine/service/turns.mjs');
  await put('user/state/executor-shop.md', state(UNIT, 'executor-shop'));
  await put('user/state/overlord-shop.md', state(LEAD, 'overlord-shop'));
  f.store.turnCollector = turnCollector();
  f.store.turnCollector.add('s-dev', '2026-10-10T12:00:00.000Z', { jsonrpc: '2.0', method: 'item/started', params: { item: { id: 'c1', type: 'commandExecution', command: 'npm test' } } });
  f.store.turnCollector.add('s-blog', '2026-10-10T12:00:00.000Z', { type: 'assistant', message: { content: [{ type: 'text', text: 'Writing' }] } });
  assert.deepEqual(cutOf([]), { kind: 'safe' });
  const sessions = [{ id: 's-dev', unitId: UNIT, state: 'registered', machine: 'DESKTOP' }, { id: 's-blog', unitId: LEAD, state: 'registered', machine: 'DESKTOP' },
    { id: 's-lead', unitId: LEAD, state: 'stopped', machine: 'DESKTOP' }, { id: 's-far', unitId: UNIT, state: 'registered', machine: 'LAPTOP' }];
  const stopped = [];
  const record = await stopAllSessions(desktop, {}, { sessions, stop: async id => { stopped.push(id); } });
  assert.deepEqual(stopped, ['s-dev', 's-blog'], 'only what runs on this computer, once');
  assert.deepEqual(record.sessions.map(item => [item.sessionId, item.cut.kind, item.cut.what ?? null]), [['s-dev', 'command', 'npm test'], ['s-blog', 'reply', null]]);
  assert.equal((await readStopAll(desktop)).stoppedAt, record.stoppedAt);
  const started = [];
  const resumed = await resumeAllSessions(desktop, {}, { start: async request => { started.push(request); } });
  assert.deepEqual(resumed.resumed.map(item => item.state), ['repeating', 'repeating']);
  assert.match(started[0].prompt, /npm test/); assert.match(started[0].prompt, /Run it again first/);
  assert.match(started[1].prompt, /reply again first/);
  assert.equal(started[0].runMode, 'chat');
  await assert.rejects(resumeAllSessions(desktop, {}, { start: async () => {} }), { code: 'nothing_stopped' });
  await assert.rejects(stopAllSessions({ ...desktop, principal: { audience: 'phone', unitId: 'root:master' } }, {}, { sessions: [], stop: async () => {} }), { code: 'forbidden' });
});

test('the usage limit wait is kept by the service and resumes the session at the reset hour after a restart', async t => {
  const { f, base, desktop, put } = await world(t);
  const { waitForReset, armLimitWaits, readLimitWait } = await waits();
  const { liveState } = await import('../engine/service/sessions.mjs');
  await put('user/state/executor-shop.md', state(UNIT, 'executor-shop'));
  const resetAt = new Date(f.clock.now + 3 * 3600 * 1000).toISOString();
  const first = armLimitWaits(desktop, { schedule: () => ({ first: true }), cancel: () => {}, start: async () => { throw new Error('not before the restart'); } });
  await first.ready;
  await waitForReset(desktop, UNIT, { resetAt });
  assert.equal((await readLimitWait(desktop, UNIT)).resetAt, resetAt);
  // The service stops: its timers are gone. A new service on the same computer arms the kept wait again.
  first.close();
  const timers = [], started = [];
  const second = armLimitWaits({ ...base, principal: { audience: 'desktop', unitId: 'root:master' } }, { schedule: (run, ms) => { timers.push({ run, ms }); return timers.length; }, cancel: () => {},
    start: async request => { started.push(request); } });
  await second.ready;
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 3 * 3600 * 1000);
  await timers[0].run();
  assert.equal(started.length, 1);
  assert.equal(started[0].unitId, UNIT);
  assert.equal(started[0].runMode, 'chat');
  assert.equal(await readLimitWait(desktop, UNIT), null, 'the wait ends once the session started again');
  // The state line knows the wait: a limit reached shows until when it waits.
  const live = liveState({ unit: { id: UNIT }, sessions: [{ id: 's', unitId: UNIT, state: 'registered', quota: { exhausted: true, resetAt } }], limitWait: { resetAt } });
  assert.equal(live.kind, 'limit'); assert.equal(live.waitUntil, resetAt);
});

test('a permission taken back comes back as it was with Undo, under a new id the tombstone does not hide', async t => {
  const { f, desktop, put } = await world(t);
  const { revokeGrant, restoreGrant, listGrants } = await import('../engine/service/approvals.mjs');
  const { revisionOf } = await import('../engine/service/store.mjs');
  const grant = { action: 'process.run', grantedAt: '2026-11-12T09:14:00.000Z', grantedBy: 'root:master', id: 'g0000000-0000-4000-8000-000000000002', pattern: { command: 'npm run build', cwd: 'project:shop' } };
  const file = await put('user/state/executor-shop.md', state(UNIT, 'executor-shop').replace('\n\nReady.', `\napprovals: ${JSON.stringify([grant])}\n\nReady.`));
  const revoked = await revokeGrant(desktop, UNIT, grant.id, { expectedRevision: revisionOf(await readFile(file)) });
  assert.equal(revoked.state, 'revoked');
  assert.deepEqual((await listGrants(desktop, UNIT)).items, []);
  await assert.rejects(restoreGrant({ ...desktop, principal: { audience: 'phone', unitId: 'root:phone' } }, UNIT, grant.id, { expectedRevision: revisionOf(await readFile(file)) }), { code: 'forbidden' });
  const restored = await restoreGrant(desktop, UNIT, grant.id, { expectedRevision: revisionOf(await readFile(file)) });
  const [back] = (await listGrants(desktop, UNIT)).items;
  assert.equal(restored.grantId, back.id);
  assert.notEqual(back.id, grant.id, 'the taken-back id stays a tombstone on every computer');
  assert.deepEqual({ action: back.action, pattern: back.pattern, grantedAt: back.grantedAt, grantedBy: back.grantedBy },
    { action: grant.action, pattern: grant.pattern, grantedAt: grant.grantedAt, grantedBy: grant.grantedBy }, 'the same permission, allowed at the same moment');
  await assert.rejects(restoreGrant(desktop, UNIT, grant.id, { expectedRevision: revisionOf(await readFile(file)) }), { code: 'grant_restored' }, 'Undo restores once');
  await assert.rejects(restoreGrant(desktop, UNIT, 'g0000000-0000-4000-8000-000000000009', { expectedRevision: revisionOf(await readFile(file)) }), { code: 'grant_not_found' });
  const { routeTable } = await import('../engine/service/http.mjs');
  assert.ok(routeTable().some(route => route.method === 'POST' && route.template === '/units/:unitId/approval-grants/:grantId/restore' && route.operation === 'grant.revoke'));
});

test('the routes for stop all, resume all and the limit wait are desktop routes', async () => {
  const { routeTable } = await import('../engine/service/http.mjs');
  const routes = routeTable().map(route => `${route.method} ${route.template} ${route.operation}`);
  for (const line of ['GET /stop-all read', 'POST /stop-all session.stop', 'POST /stop-all/resume session.start', 'POST /units/:unitId/limit-wait session.start', 'DELETE /units/:unitId/limit-wait session.start']) assert.ok(routes.includes(line), line);
});
