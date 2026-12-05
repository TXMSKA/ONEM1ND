import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// B21a: one ask for everything an agent or the system needs from the person. The service keeps the native asks (choose,
// type, read), measures what an agent asks to read, grants only on the person's answer and writes the record of every answer.
const asks = () => import('../engine/service/asks.mjs');
const AGENT = 'project:shop:executor-shop', SESSION = '11111111-1111-4111-8111-111111111111';

async function put(root, relative, text) {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}

async function world(t) {
  const f = await makeCoreFixture();
  t.after(() => dispose(f));
  const base = { store: f.store, paths: f.paths, now: () => f.clock.now };
  const agent = { ...base, principal: { audience: 'agent', unitId: AGENT, sessionId: SESSION } };
  const desktop = { ...base, principal: { audience: 'desktop', unitId: 'root:master' } };
  const phone = { ...base, principal: { audience: 'phone', unitId: 'root:master' } };
  const shop = path.join(f.home, 'Web', 'shop'), old = path.join(f.home, 'Web', 'shop-2024');
  await put(shop, 'pricing/rules.md', '# Pricing\nRound each line.\n');
  await put(shop, 'pricing/notes.md', 'Free shipping over 50.\n');
  await put(shop, 'pricing/.env', 'TOKEN=FIXTURE_ENV_NEVER_OFFERED');
  await put(shop, 'pricing/node_modules/x/index.js', 'skipped');
  await put(old, 'pricing/rules.md', '# Pricing 2024\nAdd, then round.\n');
  await put(old, 'docs/readme.md', 'Old docs.\n');
  await put(f.home, '.ssh/id_ed25519', 'FIXTURE_KEY_NEVER_OFFERED');
  await put(f.home, 'tokens.json', '{"token":"FIXTURE_TOKEN_NEVER_OFFERED"}');
  return { f, base, agent, desktop, phone, shop, old };
}

const choose = { shape: 'choose', title: 'Which rounding should the cart use?', purpose: 'The plan is written for the one chosen.',
  options: [{ label: 'Round each line, then add', detail: 'Matches the invoices' }, { label: 'Add, then round the total', detail: 'Matches the payment provider' }] };

test('a choose ask and a type ask wait for the desktop, and each answer writes its record line in the person\'s words', async t => {
  const w = await world(t), api = await asks();
  const asked = await api.createAsk(w.agent, { ...choose, requestId: '22222222-2222-4222-8222-222222222222' });
  assert.equal(asked.state, 'pending'); assert.equal(asked.shape, 'choose'); assert.equal(asked.unitId, AGENT); assert.equal(asked.machine, w.f.machine);
  assert.equal(asked.options.length, 2);
  // The same requestId after a lost response returns the same ask.
  assert.equal((await api.createAsk(w.agent, { ...choose, requestId: '22222222-2222-4222-8222-222222222222' })).id, asked.id);
  assert.equal((await api.readAskStatus(w.agent, asked.id)).state, 'pending');
  await assert.rejects(api.answerAsk(w.agent, asked.id, { decision: 'choose', optionId: asked.options[0].id }), { code: 'forbidden' });
  const answered = await api.answerAsk(w.desktop, asked.id, { decision: 'choose', optionId: asked.options[0].id });
  assert.equal(answered.state, 'answered'); assert.equal(answered.answer.optionId, asked.options[0].id);
  assert.equal((await api.readAskStatus(w.agent, asked.id)).answer.label, 'Round each line, then add');
  await assert.rejects(api.answerAsk(w.desktop, asked.id, { decision: 'not-now' }), { code: 'ask_answered' });
  const typed = await api.createAsk(w.agent, { shape: 'type', title: 'Title for the launch post', purpose: 'Used as the heading.', requestId: '33333333-3333-4333-8333-333333333333' });
  await api.answerAsk(w.desktop, typed.id, { decision: 'send', text: 'Ten years of the corner shop' });
  const records = await api.readAskRecords(w.desktop, { project: 'shop' });
  assert.deepEqual(records.items.map(item => [item.what, item.answer.decision, item.answer.text]), [
    ['Which rounding should the cart use?', 'choose', 'Round each line, then add'],
    ['Title for the launch post', 'send', 'Ten years of the corner shop'],
  ]);
  for (const item of records.items) {
    assert.equal(item.who, AGENT); assert.equal(item.machine, w.f.machine);
    assert.ok(Date.parse(item.askedAt) <= Date.parse(item.answeredAt));
  }
  assert.deepEqual((await api.readAskRecords(w.desktop, { project: 'blog' })).items, []);
});

test('one ask at a time per conversation: the rest wait behind it, counted for the row, the card and the bar', async t => {
  const w = await world(t), api = await asks();
  const items = [
    { id: 'approval-1', kind: 'approval', action: 'process.run', unitId: 'a', state: 'pending', since: '2026-10-10T09:12:00.000Z', title: 'npm run build' },
    { id: 'review:t1', kind: 'review', unitId: 'a', state: 'pending', since: '2026-10-10T09:14:00.000Z', taskId: 't1', title: 'Task 4' },
    { id: 'ask:x', kind: 'ask', shape: 'type', unitId: 'a', state: 'pending', since: '2026-10-10T09:16:00.000Z', title: 'Title' },
    { id: 'run:r', kind: 'plan', unitId: 'b', state: 'pending', since: '2026-10-10T09:13:00.000Z', title: 'Plan' },
    { id: 'old', kind: 'approval', unitId: 'b', state: 'expired', since: '2026-10-10T08:00:00.000Z', title: 'Old' },
  ];
  const queued = api.queueAsks(items);
  assert.deepEqual(queued.items.map(item => [item.id, item.shape, item.position, item.count, item.behind]), [
    ['approval-1', 'approve', 1, 3, 2], ['run:r', 'plan', 1, 1, 0], ['review:t1', 'review', 2, 3, 0], ['ask:x', 'type', 3, 3, 0]]);
  assert.equal(queued.total, 4); assert.equal(queued.conversations, 2);
  assert.deepEqual(queued.byUnit, { a: 3, b: 1 });
  for (const n of [1, 2, 3]) w.f.clock.now += 1000, await api.createAsk(w.agent, { shape: 'type', title: `Question ${n}`, purpose: '', requestId: `4444444${n}-4444-4444-8444-444444444444` });
  const listed = api.queueAsks((await api.loadAskItems(w.desktop)).filter(item => item.state === 'pending'));
  assert.deepEqual(listed.items.map(item => [item.title, item.position, item.count]), [['Question 1', 1, 3], ['Question 2', 2, 3], ['Question 3', 3, 3]]);
});

test('reading: measured with sizes, secrets never offered, nothing granted before the answer, a subset is granted, progress counts and Stop withdraws', async t => {
  const w = await world(t), api = await asks();
  const pricing = path.join(w.shop, 'pricing'), oldPricing = path.join(w.old, 'pricing'), docs = path.join(w.old, 'docs');
  const ask = await api.requestRead(w.agent, { paths: [pricing, oldPricing, docs, path.join(w.f.home, '.ssh'), path.join(w.f.home, 'tokens.json')],
    purpose: 'To compare the pricing rules with the 2024 shop.', requestId: '55555555-5555-4555-8555-555555555555' });
  assert.equal(ask.shape, 'pick'); assert.equal(ask.state, 'pending');
  assert.deepEqual(ask.items.map(item => [item.path, item.files, item.bytes]), [
    [pricing, 2, 27 + 23], [oldPricing, 1, 32], [docs, 1, 10]]);
  assert.deepEqual(ask.omitted.map(item => [path.basename(item.path), item.reason]), [['.ssh', 'secret'], ['tokens.json', 'secret']]);
  const offered = JSON.stringify(ask);
  for (const secret of ['.env', 'FIXTURE', 'id_ed25519', 'node_modules']) assert.equal(offered.includes(secret), false, secret);
  // Nothing is readable before the person answers.
  await assert.rejects(api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(pricing, 'rules.md') }), { code: 'ask_not_granted' });
  const granted = await api.answerAsk(w.desktop, ask.id, { decision: 'grant', itemIds: [ask.items[0].id, ask.items[2].id] });
  assert.equal(granted.state, 'reading');
  assert.deepEqual(granted.progress, { files: 0, bytes: 0, totalFiles: 3, totalBytes: 60 });
  const status = await api.readAskStatus(w.agent, ask.id);
  assert.deepEqual(status.granted.map(item => item.path), [pricing, docs]);
  assert.deepEqual(status.granted.flatMap(item => item.files.map(file => path.basename(file.path))).sort(), ['notes.md', 'readme.md', 'rules.md']);
  // Not granted, a secret beside a granted file, and a path outside the grant are all refused.
  await assert.rejects(api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(oldPricing, 'rules.md') }), { code: 'ask_not_granted' });
  await assert.rejects(api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(pricing, '.env') }), { code: 'ask_not_granted' });
  const read = await api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(pricing, 'rules.md') });
  assert.equal(read.text, '# Pricing\nRound each line.\n');
  await api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(pricing, 'rules.md') });
  assert.deepEqual((await api.readAskStatus(w.desktop, ask.id)).progress, { files: 1, bytes: 27, totalFiles: 3, totalBytes: 60 });
  // Each place counts its own reads, so the card shows each place in its own state (B21a correction).
  assert.deepEqual((await api.readAskStatus(w.desktop, ask.id)).items.map(item => [item.path, item.read]), [[pricing, 1], [oldPricing, 0], [docs, 0]]);
  const stopped = await api.stopAsk(w.desktop, ask.id);
  assert.equal(stopped.state, 'stopped');
  await assert.rejects(api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(pricing, 'notes.md') }), { code: 'ask_withdrawn' });
  const again = await api.retryAsk(w.desktop, ask.id);
  assert.equal(again.state, 'reading'); assert.equal(again.progress.files, 1);
  await api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(pricing, 'notes.md') });
  await api.readGrantedFile(w.agent, { askId: ask.id, path: path.join(docs, 'readme.md') });
  const done = await api.readAskStatus(w.desktop, ask.id);
  assert.equal(done.state, 'done'); assert.deepEqual(done.progress, { files: 3, bytes: 60, totalFiles: 3, totalBytes: 60 });
  assert.deepEqual(done.items.map(item => [item.path, item.read]), [[pricing, 2], [oldPricing, 0], [docs, 1]]);
  const records = await api.readAskRecords(w.desktop, { project: 'shop' });
  assert.deepEqual(records.items.map(item => [item.answer.decision, item.answer.paths]), [['grant', [pricing, docs]]]);
});

test('reading: Not now grants nothing and a stale request is refused', async t => {
  const w = await world(t), api = await asks();
  const pricing = path.join(w.shop, 'pricing');
  const first = await api.requestRead(w.agent, { paths: [pricing], purpose: 'Read the rules.', requestId: '66666666-6666-4666-8666-666666666666' });
  const declined = await api.answerAsk(w.desktop, first.id, { decision: 'not-now' });
  assert.equal(declined.state, 'declined');
  await assert.rejects(api.readGrantedFile(w.agent, { askId: first.id, path: path.join(pricing, 'rules.md') }), { code: 'ask_not_granted' });
  const second = await api.requestRead(w.agent, { paths: [pricing], purpose: 'Read the rules.', requestId: '77777777-7777-4777-8777-777777777777' });
  await writeFile(path.join(pricing, 'rules.md'), '# Pricing\nChanged after it was measured.\n');
  await utimes(path.join(pricing, 'rules.md'), new Date('2026-10-11T00:00:00Z'), new Date('2026-10-11T00:00:00Z'));
  await assert.rejects(api.answerAsk(w.desktop, second.id, { decision: 'grant', itemIds: 'all' }), { code: 'ask_stale' });
  assert.equal((await api.readAskStatus(w.desktop, second.id)).state, 'stale');
  await assert.rejects(api.readGrantedFile(w.agent, { askId: second.id, path: path.join(pricing, 'rules.md') }), { code: 'ask_not_granted' });
});

test('phone limits: the phone and agents never answer, stop or retry a native ask; the phone still reads the list', async t => {
  const w = await world(t), api = await asks();
  const asked = await api.createAsk(w.agent, { ...choose, requestId: '88888888-8888-4888-8888-888888888888' });
  const read = await api.requestRead(w.agent, { paths: [path.join(w.shop, 'pricing')], purpose: 'Read.', requestId: '99999999-9999-4999-8999-999999999999' });
  for (const [id, body] of [[asked.id, { decision: 'not-now' }], [read.id, { decision: 'grant', itemIds: 'all' }]]) {
    await assert.rejects(api.answerAsk(w.phone, id, body), error => error.status === 403 && error.code === 'phone_read_only');
  }
  await assert.rejects(api.stopAsk(w.phone, read.id), { code: 'phone_read_only' });
  await assert.rejects(api.retryAsk(w.agent, read.id), { code: 'forbidden' });
  assert.equal((await api.loadAskItems(w.phone)).length, 2);
  assert.deepEqual(api.queueAsks(await api.loadAskItems(w.phone)).items.map(item => item.phone), [false, false]);
  // What the phone answers today stays as it is: a permission it may answer, never Always, never a push.
  const queued = api.queueAsks([{ id: 'p', kind: 'approval', action: 'process.run', desktopOnly: false, unitId: 'a', state: 'pending', since: '1' },
    { id: 'g', kind: 'approval', action: 'git.push', desktopOnly: true, unitId: 'b', state: 'pending', since: '2' },
    { id: 'review:t', kind: 'review', unitId: 'c', state: 'pending', since: '3' }]);
  assert.deepEqual(queued.items.map(item => [item.id, item.phone]), [['p', true], ['g', false], ['review:t', true]]);
});

test('an agent asks only as itself: another agent cannot read its status or its grant', async t => {
  const w = await world(t), api = await asks();
  const read = await api.requestRead(w.agent, { paths: [path.join(w.shop, 'pricing')], purpose: 'Read.', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' });
  await api.answerAsk(w.desktop, read.id, { decision: 'grant', itemIds: 'all' });
  const other = { ...w.base, principal: { audience: 'agent', unitId: 'project:shop:qa-shop', sessionId: SESSION } };
  await assert.rejects(api.readAskStatus(other, read.id), { code: 'forbidden' });
  await assert.rejects(api.readGrantedFile(other, { askId: read.id, path: path.join(w.shop, 'pricing', 'rules.md') }), { code: 'forbidden' });
  await assert.rejects(api.requestRead(w.agent, { paths: ['relative/path'], purpose: 'Read.', requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }), { code: 'invalid_body' });
  await assert.rejects(api.requestRead(w.agent, { paths: [w.f.paths.mind], purpose: 'Read.', requestId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }), { code: 'invalid_body' });
});

test('the folded renderers keep their engine routes and each answer becomes a record line', async () => {
  const api = await asks();
  const approval = { id: 'a1', kind: 'approval', unitId: AGENT, machine: 'DESKTOP', action: 'process.run', display: 'npm run build', createdAt: '2026-10-10T09:12:00.000Z' };
  assert.deepEqual(api.answerRecord({ kind: 'approval', ask: approval, decision: 'approve-always' }).answer, { decision: 'approve-always' });
  const task = { id: 't', kind: 'review', toId: AGENT, title: 'Cart total in euros', number: '004', date: '2026-10-10T09:20:00.000Z' };
  assert.deepEqual(api.answerRecord({ kind: 'review', ask: task, decision: 'open', text: 'Keep the old rounding.' }).answer, { decision: 'send-back', text: 'Keep the old rounding.' });
  assert.equal(api.answerRecord({ kind: 'review', ask: task, decision: 'done' }).answer.decision, 'accept');
  assert.equal(api.answerRecord({ kind: 'plan', ask: { id: 'p', title: 'Cart work', tasks: [{}, {}] } , decision: 'run' }).answer.decision, 'run');
  const join = api.answerRecord({ kind: 'join', ask: { id: 'j', machine: 'STUDIO', requestedAt: '2026-10-10T09:12:00.000Z' }, decision: 'approve' });
  assert.deepEqual([join.who, join.what, join.answer.decision], ['root:overseer', 'STUDIO asks to join', 'approve']);
  assert.equal(api.projectOf('project:shop:executor-shop'), 'shop'); assert.equal(api.projectOf('root:overseer'), null);
  // Session and Git requests, which had no screen, are asks with a title and a body.
  assert.equal(api.askShape({ kind: 'approval', action: 'session.open' }), 'approve');
  assert.equal(api.askShape({ kind: 'approval', action: 'git.push' }), 'approve');
  assert.equal(api.askShape({ kind: 'join' }), 'join');
});

test('the mind importer is gone: no discovery, classification or index, only the exclusion rules the read reuses', async () => {
  const intake = await import('../engine/service/intake.mjs');
  for (const name of ['discoverIntake', 'startIntake', 'readIntake', 'readIntakeIndex', 'stopIntake', 'intakeResourceProjects']) assert.equal(name in intake, false, name);
  assert.equal(intake.excludedPath('C:/Users/you/.ssh/id_ed25519'), true);
  assert.equal(intake.excludedPath('C:/Users/you/Web/shop/tokens.json'), true);
  assert.equal(intake.excludedPath('C:/Users/you/Web/shop/pricing/rules.md'), false);
  assert.equal(intake.credentialLike('api_key = "abcdefghijkl"'), true);
  const { routeTable } = await import('../engine/service/http.mjs');
  const routes = routeTable().map(route => `${route.method} ${route.template}`);
  assert.equal(routes.some(route => route.includes('/intake')), false);
  for (const route of ['GET /asks', 'GET /asks/:askId', 'POST /asks/:askId/answer', 'POST /asks/:askId/stop', 'POST /asks/:askId/retry', 'GET /ask-records']) assert.ok(routes.includes(route), route);
  const { toolSchemas } = await import('../engine/service/mcp.mjs');
  const tools = toolSchemas().map(tool => tool.name);
  for (const name of ['ask_person', 'read_request', 'ask_status', 'read_granted']) assert.ok(tools.includes(name), name);
});
