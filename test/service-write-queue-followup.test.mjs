import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { until as untilWithin, wait, world } from './history-fixture.mjs';
// A start waits on the machine (Git, a copy, the program): these tests give each wait two minutes, and a fast one still returns at once.
const until = (read, what, options = {}) => untilWithin(read, what, { timeout: 120000, ...options });

// P20 follow-up: every start goes through the write queue, a wait says why no copy was made (E:9.3), and the lead resolves a conflict
// through `resolve_conflict` (E:9.4). The service is the real one on a throwaway tree with the fixture adapter. Git is a fake that is
// there but sees no repository, or the Git of the machine on a repository made under the test's temporary folder; nothing is installed.
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const HAS_GIT = { run: async (file, args) => (file === 'git' && args[0] === '--version' ? { code: 0, stdout: 'git version 2.55.0.windows.3\n', stderr: '' } : { code: null, stdout: '', stderr: '', missing: true }) };
const live = items => items.filter(session => session.state !== 'stopped');
const liveOf = async (w, name) => (await w.get(`/units/root:${name}`)).json.data.live;

async function folderWorld(t, { git = 'present', names = ['builder', 'designer'] } = {}) {
  const w = await world(t, { autoStart: true, extra: git === 'real' ? {} : { gitSetup: HAS_GIT } });
  const folder = path.join(await realpath(w.fixture.root), 'plants');
  await mkdir(folder, { recursive: true });
  const units = {};
  for (const name of names) {
    await w.unit(name);
    await w.chooseRunsIn(`root:${name}`, strong);
    const current = (await w.get(`/units/root:${name}`)).json.data;
    await w.data('PATCH', `/units/root:${name}/folders`, { folders: [folder], machine: w.machine, expectedRevision: current.revision });
    units[name] = await w.directChat(`root:${name}`);
  }
  return { w, folder, units };
}

const gitIn = folder => (...args) => {
  const answer = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' });
  assert.equal(answer.status, 0, answer.stderr);
};

async function builderWrites(w, units) {
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
}

const startRoute = async (w, name) => {
  const unit = (await w.get(`/units/root:${name}`)).json.data;
  const answer = await w.send('POST', `/units/root:${name}/session`, { runMode: 'chat', expectedRevision: unit.revision });
  assert.equal(answer.status, 202, answer.raw);
};

test('E:9.1: the Start button waits for the writer too, says why no copy was made, and goes on when the writer\'s turn ends', async t => {
  const { w, units } = await folderWorld(t);
  await builderWrites(w, units);
  await startRoute(w, 'designer');
  const state = await until(async () => { const now = await liveOf(w, 'designer'); return now.kind === 'waiting-on' ? now : null; }, 'the designer start to wait');
  assert.equal(state.waitingOn, 'root:builder'); assert.equal(state.why, 'not_repository', 'the folder is no repository: the cause is named');
  assert.equal(w.captured.length, 1, 'no second program was started in the folder');
  await w.turn('root:builder', w.captured[0]);
  await until(async () => live(await w.sessions('root:designer'))[0], 'the designer to start once the builder is done');
  assert.equal(w.captured.length, 2);
});

test('8-1: "Stop waiting" lets a waiting start go on at once', async t => {
  const { w, units } = await folderWorld(t);
  await builderWrites(w, units);
  await startRoute(w, 'designer');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer start to wait');
  assert.equal((await w.data('POST', '/units/root:designer/stop-waiting', {})).stopped, 0, 'a start holds no message');
  await until(async () => live(await w.sessions('root:designer'))[0], 'the designer to start although the builder still writes');
});

test('4-03h: "Stop" in the field calls a waiting start off: the agent does not start when the writer is done', async t => {
  const { w, units } = await folderWorld(t);
  await builderWrites(w, units);
  await startRoute(w, 'designer');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer start to wait');
  assert.equal((await w.data('POST', '/units/root:designer/call-off-waiting', {})).calledOff, 0, 'a start holds no message');
  await until(async () => (await liveOf(w, 'designer')).kind !== 'waiting-on' || null, 'the line to go');
  await w.turn('root:builder', w.captured[0]);
  await new Promise(resolve => setTimeout(resolve, 1500));
  assert.equal(w.captured.length, 1, 'no second program was started');
  assert.deepEqual(live(await w.sessions('root:designer')), []);
});

test('E:9.3: a folder with changes not saved in Git says so, and the wait names the cause', async t => {
  const { w, folder, units } = await folderWorld(t, { git: 'real' });
  const git = gitIn(folder);
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(folder, 'app.js'), 'x\n'); git('add', '-A'); git('commit', '-q', '-m', 'start');
  await writeFile(path.join(folder, 'app.js'), 'changed\n');
  await builderWrites(w, units);
  await w.say(units.designer.id, 'Change the header colour.');
  const state = await until(async () => { const now = await liveOf(w, 'designer'); return now.kind === 'waiting-on' ? now : null; }, 'the designer to wait');
  assert.equal(state.why, 'uncommitted');
});

test('a start called off while it waits ends there; a plan\'s agent waits without ever having a copy; the writer\'s end lets a start go on', async t => {
  const { w, folder } = await folderWorld(t);
  const queue = await import('../engine/service/write-queue.mjs');
  const context = { store: w.fixture.store, paths: w.fixture.paths, now: () => w.fixture.clock.now };
  queue.claimWrite(context, folder, 'root:builder');
  let cancelled = false;
  const waiting = queue.admitStart(context, 'root:designer', { copy: false, cancelled: async () => cancelled });
  assert.equal(await Promise.race([waiting, wait(700).then(() => 'still waiting')]), 'still waiting');
  assert.equal(queue.writerWaits(context).get('root:designer').why, 'one_writer', 'a plan agent never tries a copy');
  cancelled = true;
  assert.deepEqual(await waiting, { cancelled: true });
  assert.equal(queue.writerWaits(context).size, 0);
  const second = queue.admitStart(context, 'root:designer', { copy: false });
  await wait(300);
  await queue.endWrite(context, 'root:builder');
  assert.equal((await second).hold, false);
});

test('E:9.4: the lead resolves a conflict through resolve_conflict; the row shows who chose; only that lead, only a row it was asked about', async t => {
  const { w, folder } = await folderWorld(t, { git: 'real' });
  await w.unit('reviewer');
  const group = await w.data('POST', '/groups', { title: 'Plant screens', members: ['root:builder', 'root:designer', 'root:reviewer'] }, 201);
  await w.data('PATCH', `/groups/${group.id}`, { leaderId: 'root:reviewer', expectedRevision: group.revision });
  const git = gitIn(folder);
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(folder, 'a.js'), 'x\n'); await writeFile(path.join(folder, 'b.js'), 'x\n'); git('add', '-A'); git('commit', '-q', '-m', 'start');
  const copies = await import('../engine/service/work-copies.mjs'), asks = await import('../engine/service/asks.mjs');
  const base = { store: w.fixture.store, paths: w.fixture.paths, now: () => w.fixture.clock.now, ledger: w.core.runtime.ledger };
  const desktop = { ...base, principal: { audience: 'desktop', unitId: 'root:master' } };
  const agent = unitId => ({ ...base, principal: { audience: 'agent', unitId, sessionId: '11111111-1111-4111-8111-111111111111' } });
  const builder = await copies.createCopy(base, { unitId: 'root:builder', folder, label: 'Builder' });
  const designer = await copies.createCopy(base, { unitId: 'root:designer', folder, label: 'Designer' });
  for (const name of ['a.js', 'b.js']) { await writeFile(path.join(builder.path, name), 'builder\n'); await writeFile(path.join(designer.path, name), 'designer\n'); }
  await copies.joinCopy(base, builder.id);
  assert.equal((await copies.joinCopy(base, designer.id)).state, 'conflict');
  const [card] = (await asks.loadAskItems(base)).filter(item => item.shape === 'conflict' && item.state === 'pending');
  assert.equal(card.leadId, 'root:reviewer', 'the group has a lead');
  await assert.rejects(copies.resolveConflictAsLead(agent('root:reviewer'), { askId: card.askId, path: 'a.js', side: 'copy' }), { code: 'not_asked' });
  await asks.answerAsk(desktop, card.askId, { decision: 'keep', path: 'a.js', side: 'lead' });
  const mail = await until(async () => (await w.inbox('root:reviewer'))[0], 'the message to the lead');
  assert.match(mail.body, /resolve_conflict/); assert.match(mail.body, new RegExp(card.askId)); assert.match(mail.body, /a\.js/);
  await assert.rejects(copies.resolveConflictAsLead(agent('root:builder'), { askId: card.askId, path: 'a.js', side: 'copy' }), { code: 'forbidden' }, 'a party is not the lead');
  await assert.rejects(copies.resolveConflictAsLead(agent('root:reviewer'), { askId: card.askId, path: 'b.js', side: 'copy' }), { code: 'not_asked' }, 'only a row the person asked about');
  await assert.rejects(copies.resolveConflictAsLead(agent('root:reviewer'), { askId: card.askId, path: 'a.js', side: 'both' }), { code: 'invalid_body' });
  const done = await copies.resolveConflictAsLead(agent('root:reviewer'), { askId: card.askId, path: 'a.js', side: 'copy' });
  assert.deepEqual([done.state, done.open], ['pending', 1]);
  const [after] = (await asks.loadAskItems(base)).filter(item => item.askId === card.askId);
  assert.deepEqual(after.rows.map(row => [row.path, row.choice, row.chosenBy]), [['a.js', 'copy', 'root:reviewer'], ['b.js', null, null]]);
  await assert.rejects(copies.resolveConflictAsLead(agent('root:reviewer'), { askId: card.askId, path: 'a.js', side: 'folder' }), { code: 'conflict_decided' });
  // The person picks the last row on the card: the join runs with both answers.
  assert.equal((await asks.answerAsk(desktop, card.askId, { decision: 'keep', path: 'b.js', side: 'folder' })).state, 'answered');
  assert.equal((await readFile(path.join(folder, 'a.js'), 'utf8')).replaceAll('\r\n', '\n'), 'designer\n', 'the lead kept the designer\'s copy');
  assert.equal((await readFile(path.join(folder, 'b.js'), 'utf8')).replaceAll('\r\n', '\n'), 'builder\n', 'the person kept the folder\'s version');
  await assert.rejects(copies.resolveConflictAsLead(agent('root:reviewer'), { askId: card.askId, path: 'a.js', side: 'copy' }), { code: 'ask_answered' });
  await assert.rejects(copies.resolveConflictAsLead(desktop, { askId: card.askId, path: 'a.js', side: 'copy' }), { code: 'forbidden' });
});

test('the tool resolve_conflict is registered, and a winget call is refused from a test or a script under .work', async () => {
  const { toolSchemas } = await import('../engine/service/mcp.mjs');
  const tool = toolSchemas().find(item => item.name === 'resolve_conflict');
  assert.deepEqual(tool.inputSchema.required, ['askId', 'path', 'side']);
  assert.deepEqual(tool.inputSchema.properties.side.enum, ['copy', 'folder']);
  const { fromTestOrScript } = await import('../engine/service/git-setup.mjs');
  assert.equal(fromTestOrScript({}, [], 'C:\\Program Files\\ONEM1ND\\resources\\app\\main.js'), false, 'the running app may');
  assert.equal(fromTestOrScript({}, ['--test'], 'x.mjs'), true);
  assert.equal(fromTestOrScript({ NODE_TEST_CONTEXT: 'child' }, [], 'x.mjs'), true);
  assert.equal(fromTestOrScript({}, [], 'C:\\Users\\a\\ONEM1ND\\.work\\pkg-P20-captures\\cap.mjs'), true);
  assert.equal(fromTestOrScript({}, [], 'C:/repo/test/run.mjs'), true);
  assert.equal(fromTestOrScript({ ONEM1ND_FIXTURE: '1' }, [], 'main.js'), true);
});

test('a context with no store has no waits and no queue to fail on', async () => {
  const queue = await import('../engine/service/write-queue.mjs');
  assert.equal(queue.writerWaits({}).size, 0);
  assert.equal(queue.writerWaits({ paths: {} }).size, 0);
  assert.equal(queue.writerWaits(undefined).size, 0);
  assert.deepEqual(await queue.endWrite({ now: () => 0 }, 'root:builder'), [], 'nothing waits, nothing is freed');
  assert.deepEqual(await queue.stopWaiting({}, 'root:builder'), []);
  const { detectGit } = await import('../engine/service/git-setup.mjs');
  const answer = await detectGit({ gitSetup: { run: async () => ({ code: null, stdout: '', stderr: '', missing: true }) } });
  assert.equal(answer.installed, false, 'Git is read with no store too');
});
