import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { until as untilWithin, wait, world } from './history-fixture.mjs';
// A start waits on the machine (Git, a copy, the program): these tests give each wait two minutes, and a fast one still returns at once.
const until = (read, what, options = {}) => untilWithin(read, what, { timeout: 120000, ...options });

// P20, frame 8-1 and E:9.1: without a copy of its own, one agent writes in a folder at a time. The service is the real one on a throwaway
// tree; the agent program is the fixture adapter. The Git of the first tests is a fake that says it is not installed (nothing is installed
// by a test); the last test uses the Git of the machine on a repository it makes under the test's temporary folder.
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };
const NO_GIT = { run: async (file, args) => { if (file === 'winget') throw new Error('a test never installs Git'); return { code: null, stdout: '', stderr: '', missing: true }; } };
// Git is there, in a folder that is no repository: no copy can be made and nobody is asked anything, so the only thing left is to wait.
const HAS_GIT = { run: async (file, args) => (file === 'git' && args[0] === '--version' ? { code: 0, stdout: 'git version 2.55.0.windows.3\n', stderr: '' } : { code: null, stdout: '', stderr: '', missing: true }) };
const live = items => items.filter(session => session.state !== 'stopped');
const exists = file => access(file).then(() => true, () => false);

async function folderWorld(t, { git = 'present' } = {}) {
  const w = await world(t, { autoStart: true, extra: git === 'real' ? {} : { gitSetup: git === 'absent' ? NO_GIT : HAS_GIT } });
  const folder = path.join(await realpath(w.fixture.root), 'plants');
  await mkdir(folder, { recursive: true });
  const units = {};
  for (const name of ['builder', 'designer']) {
    await w.unit(name);
    await w.chooseRunsIn(`root:${name}`, strong);
    const current = (await w.get(`/units/root:${name}`)).json.data;
    await w.data('PATCH', `/units/root:${name}/folders`, { folders: [folder], machine: w.machine, expectedRevision: current.revision });
    units[name] = await w.directChat(`root:${name}`);
  }
  return { w, folder, units };
}

const liveOf = async (w, name) => (await w.get(`/units/root:${name}`)).json.data.live;
const gitOffers = async w => (await w.data('GET', '/asks')).items.filter(item => item.shape === 'offer' && item.offer === 'git');

test('8-1: a message for an agent whose folder another agent is writing in waits, and the agent\'s state names the writer', async t => {
  const { w, folder, units } = await folderWorld(t);
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  assert.equal(w.captured.length, 1);
  await w.setActivity('root:builder', 'busy');

  const held = await w.say(units.designer.id, 'Change the header colour.');
  await wait(600);
  assert.equal(w.captured.length, 1, 'the designer was not started while the builder writes');
  assert.deepEqual(live(await w.sessions('root:designer')), []);
  assert.deepEqual(await w.inbox('root:designer'), [], 'the message did not reach the agent');
  const state = await until(async () => { const now = await liveOf(w, 'designer'); return now.kind === 'waiting-on' ? now : null; }, 'the designer to wait');
  assert.equal(state.waitingOn, 'root:builder'); assert.equal(state.reason, 'writer');
  assert.equal(state.folder.toLowerCase(), folder.toLowerCase());
  assert.notEqual((await liveOf(w, 'builder')).kind, 'waiting-on');
  assert.ok(held.id);
});

test('E:9.1: the wait ends when the writer\'s turn ends, and the held message goes on and starts the agent', async t => {
  const { w, units } = await folderWorld(t);
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  await w.say(units.designer.id, 'Change the header colour.');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer to wait');
  await w.turn('root:builder', w.captured[0]);
  const started = await until(async () => live(await w.sessions('root:designer'))[0], 'the designer to start once the builder is done');
  assert.ok(started);
  assert.equal(w.captured.length, 2);
  assert.notEqual((await liveOf(w, 'designer')).kind, 'waiting-on');
});

test('8-1: "Stop waiting" lets the held message go on at once, and only the agent that asked', async t => {
  const { w, units } = await folderWorld(t);
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  await w.say(units.designer.id, 'Change the header colour.');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer to wait');
  // Nothing to stop for the agent that does not wait.
  assert.deepEqual((await w.data('POST', '/units/root:builder/stop-waiting', {})).stopped, 0);
  assert.equal((await w.data('POST', '/units/root:designer/stop-waiting', {})).stopped, 1);
  await until(async () => live(await w.sessions('root:designer'))[0], 'the designer to start although the builder still writes');
  assert.notEqual((await liveOf(w, 'designer')).kind, 'waiting-on');
  // A phone does not stop a wait.
  const phone = w.core.credentials.issue({ audience: 'phone', unitId: 'root:master', capabilities: ['read'] });
  assert.equal((await w.send('POST', '/units/root:designer/stop-waiting', {}, { as: phone.token })).status, 403);
});

test('4-03h: "Stop" in the field calls the wait off: the agent does not start when the folder frees, the message stays stored, the line goes', async t => {
  const { w, units } = await folderWorld(t);
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  const held = await w.say(units.designer.id, 'Change the header colour.');
  await until(async () => (await liveOf(w, 'designer')).kind === 'waiting-on' || null, 'the designer to wait');
  // Nothing to call off for the agent that does not wait. A phone calls a wait off as the desktop does (G2 follow-up,
  // test/service-write-queue-stop.test.mjs), but it cannot let the message go on.
  assert.equal((await w.data('POST', '/units/root:builder/call-off-waiting', {})).calledOff, 0);
  const phone = w.core.credentials.issue({ audience: 'phone', unitId: 'root:master', capabilities: ['read'] });
  assert.equal((await w.send('POST', '/units/root:designer/stop-waiting', {}, { as: phone.token })).status, 403);
  assert.equal((await w.data('POST', '/units/root:designer/call-off-waiting', {})).calledOff, 1);
  // The line goes: the agent reads as it did before it waited.
  const after = await liveOf(w, 'designer');
  assert.notEqual(after.kind, 'waiting-on'); assert.equal(after.kind, 'new');
  // The folder frees, and nothing starts; the message is not in the agent's inbox and stays sent, not delivered.
  await w.turn('root:builder', w.captured[0]);
  await wait(1500);
  assert.equal(w.captured.length, 1, 'the designer was not started');
  assert.deepEqual(live(await w.sessions('root:designer')), []);
  assert.deepEqual(await w.inbox('root:designer'), []);
  const stored = async () => (await w.data('GET', `/chats/${units.designer.id}/messages`)).items.find(item => item.id === held.id).delivery.state;
  assert.equal(await stored(), 'stored');
  // A later pass of delivery, as the one at the start of the service, does not hand it over either.
  const { deliverNotifications } = await import('../engine/service/chats.mjs');
  await deliverNotifications({ store: w.fixture.store, paths: w.fixture.paths, now: () => w.fixture.clock.now });
  assert.deepEqual(await w.inbox('root:designer'), []);
  assert.equal(w.captured.length, 1);
  assert.equal(await stored(), 'stored');
  // Calling off again finds nothing; Stop waiting finds nothing to let go on.
  assert.equal((await w.data('POST', '/units/root:designer/call-off-waiting', {})).calledOff, 0);
  assert.equal((await w.data('POST', '/units/root:designer/stop-waiting', {})).stopped, 0);
});

test('E:9.2: without Git, the wait offers to install it once, and the answer never installs on the test computer', async t => {
  const { w, folder, units } = await folderWorld(t, { git: 'absent' });
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  await w.say(units.designer.id, 'Change the header colour.');
  const [offer, ...more] = await until(async () => { const found = await gitOffers(w); return found.length ? found : null; }, 'the offer to install Git');
  assert.equal(more.length, 0);
  assert.deepEqual([offer.unitId, offer.state, offer.folder.toLowerCase()], ['root:designer', 'pending', folder.toLowerCase()]);
  await w.say(units.designer.id, 'And the footer.');
  await wait(300);
  assert.equal((await gitOffers(w)).length, 1, 'asked once for the folder');
  const declined = await w.data('POST', `/asks/${offer.askId}/answer`, { decision: 'not-now' });
  assert.equal(declined.state, 'declined');
  assert.equal((await liveOf(w, 'designer')).kind, 'waiting-on', 'declined: the folder stays in one-writer mode');
});

test('D15: with Git and a clean repository the second agent works in a copy of its own, with no wait, and the copy is joined when its turn ends', async t => {
  const { w, folder, units } = await folderWorld(t, { git: 'real' });
  const git = (...args) => { const answer = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' }); assert.equal(answer.status, 0, answer.stderr); return answer.stdout; };
  git('init', '-q', '-b', 'main');
  await writeFile(path.join(folder, 'app.js'), 'const list = [];\n');
  git('add', '-A'); git('commit', '-q', '-m', 'start');
  await w.say(units.builder.id, 'Add the watering list.');
  await until(async () => live(await w.sessions('root:builder'))[0], 'the builder session');
  await w.settled();
  await w.setActivity('root:builder', 'busy');
  await w.say(units.designer.id, 'Change the header colour.');
  await until(async () => live(await w.sessions('root:designer'))[0], 'the designer session', { timeout: 120000 });
  await w.settled();
  assert.notEqual((await liveOf(w, 'designer')).kind, 'waiting-on');
  const request = w.captured[1];
  const copy = path.join(folder, '.onem1nd', 'designer-1');
  assert.equal(path.resolve(request.cwd).toLowerCase(), copy.toLowerCase(), 'the designer works in its copy');
  assert.deepEqual(request.launchScope.writeRoots.map(root => root.realPath.toLowerCase()), [copy.toLowerCase()]);
  assert.equal(request.launchScope.copyId.length, 36);
  assert.equal(await exists(path.join(copy, 'app.js')), true);
  assert.equal(path.resolve(w.captured[0].cwd).toLowerCase(), folder.toLowerCase(), 'the first writer keeps the folder');
  // The designer writes in its copy; the folder is untouched until its turn ends.
  await writeFile(path.join(copy, 'header.css'), 'header { color: sand; }\n');
  assert.equal(await exists(path.join(folder, 'header.css')), false);
  await w.turn('root:designer', request);
  await until(async () => await exists(path.join(folder, 'header.css')) || null, 'the copy to be joined', { timeout: 120000 });
  assert.equal(await readFile(path.join(folder, 'header.css'), 'utf8'), 'header { color: sand; }\n');
  const lines = await until(async () => { const found = (await w.data('GET', '/work-copies?unitId=root%3Adesigner')).joins; return found.length ? found : null; }, 'the line of the join');
  assert.deepEqual(lines.map(line => [line.state, line.files]), [['joined', 1]]);
});
