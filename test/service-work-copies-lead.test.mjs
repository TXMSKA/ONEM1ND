import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { until as untilWithin, wait, world } from './history-fixture.mjs';

// P20 QA round 2: Ask lead goes to the lead the group has now. The lead is read from the group record when Ask lead is pressed and when a
// lead answers; a lead changed after the request is sent makes the request go again to the new one, and the former lead is refused.
const until = (read, what) => untilWithin(read, what, { timeout: 120000 });
const strong = { client: 'codex', model: 'strong', effort: 'high', mode: null };

async function conflict(t) {
  const w = await world(t, { autoStart: true });
  const folder = path.join(await realpath(w.fixture.root), 'plants');
  await mkdir(folder, { recursive: true });
  for (const name of ['builder', 'designer', 'reviewer', 'checker']) {
    await w.unit(name); await w.chooseRunsIn(`root:${name}`, strong);
  }
  const group = await w.data('POST', '/groups', { title: 'Plant screens', members: ['root:builder', 'root:designer', 'root:reviewer', 'root:checker'] }, 201);
  let revision = (await w.data('PATCH', `/groups/${group.id}`, { leaderId: 'root:reviewer', expectedRevision: group.revision })).revision;
  const git = (...args) => { const answer = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: folder, encoding: 'utf8' }); assert.equal(answer.status, 0, answer.stderr); };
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
  const card = async () => (await asks.loadAskItems(base)).find(item => item.shape === 'conflict' && item.state === 'pending');
  const setLead = async leaderId => { revision = (await w.data('PATCH', `/groups/${group.id}`, { leaderId, expectedRevision: revision })).revision; };
  return { w, folder, copies, asks, base, desktop, agent, card, setLead };
}

const mailTo = async (w, unit) => (await w.inbox(unit)).filter(item => /resolve_conflict/.test(item.body));

test('E:9.4: the lead changed before Ask lead: the new lead is asked and answers, the former lead is refused', async t => {
  const x = await conflict(t);
  const open = await x.card();
  assert.equal(open.leadId, 'root:reviewer');
  await x.setLead('root:checker');
  await x.asks.answerAsk(x.desktop, open.askId, { decision: 'keep', path: 'a.js', side: 'lead' });
  const mail = await until(async () => (await mailTo(x.w, 'root:checker'))[0], 'the request to the new lead');
  assert.match(mail.body, /a\.js/);
  assert.deepEqual(await mailTo(x.w, 'root:reviewer'), [], 'the former lead is not asked');
  assert.equal((await x.card()).leadId, 'root:checker', 'the card shows the lead it asked');
  await assert.rejects(x.copies.resolveConflictAsLead(x.agent('root:reviewer'), { askId: open.askId, path: 'a.js', side: 'copy' }), { code: 'forbidden' });
  const done = await x.copies.resolveConflictAsLead(x.agent('root:checker'), { askId: open.askId, path: 'a.js', side: 'copy' });
  assert.deepEqual([done.state, done.open], ['pending', 1]);
});

test('E:9.4: the lead changed after the request: it goes again to the new lead, and the former lead\'s answer is refused', async t => {
  const x = await conflict(t);
  const open = await x.card();
  await x.asks.answerAsk(x.desktop, open.askId, { decision: 'keep', path: 'a.js', side: 'lead' });
  await until(async () => (await mailTo(x.w, 'root:reviewer'))[0], 'the request to the first lead');
  assert.deepEqual(await mailTo(x.w, 'root:checker'), []);
  await x.setLead('root:checker');
  const mail = await until(async () => (await mailTo(x.w, 'root:checker'))[0], 'the request sent again to the new lead');
  assert.match(mail.body, /a\.js/); assert.match(mail.body, new RegExp(open.askId));
  assert.equal((await mailTo(x.w, 'root:reviewer')).length, 1, 'the former lead is not written to again');
  const [after] = (await x.asks.loadAskItems(x.base)).filter(item => item.askId === open.askId);
  assert.equal(after.leadId, 'root:checker');
  await assert.rejects(x.copies.resolveConflictAsLead(x.agent('root:reviewer'), { askId: open.askId, path: 'a.js', side: 'copy' }), { code: 'forbidden' }, 'a former lead\'s choice is refused');
  await x.copies.resolveConflictAsLead(x.agent('root:checker'), { askId: open.askId, path: 'a.js', side: 'copy' });
  // A lead set again to the first one asks it again, once.
  await x.asks.answerAsk(x.desktop, open.askId, { decision: 'keep', path: 'b.js', side: 'lead' });
  await until(async () => (await mailTo(x.w, 'root:checker')).length >= 2 || null, 'the second row put to the same lead');
  await wait(200);
  assert.equal((await mailTo(x.w, 'root:checker')).length, 2);
  assert.equal((await readFile(path.join(x.folder, 'a.js'), 'utf8')).replaceAll('\r\n', '\n'), 'builder\n', 'nothing was joined before the last row');
});
