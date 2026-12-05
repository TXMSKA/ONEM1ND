import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// B21a: one ask card for every shape (board row 11, frames 11.12 to 11.27), the renderers folded into it still answer
// through their own engine routes, one ask at a time per conversation, the record line, Waiting with none, one and many.
const card = () => import('../gui/app/ask-card.mjs');
const actionsOf = root => nodes(root).filter(node => node.tagName === 'BUTTON' && node.attributes['data-action']).map(node => node.attributes['data-action']);
const press = (root, action) => nodes(root).find(node => node.attributes?.['data-action'] === action).listeners.click();
const at = '2026-10-10T09:12:00.000Z';

test('each native shape renders in the one card and answers: choose, type, pick, progress, result and stopped, in English and Spanish', async () => {
  const { renderNativeAsk } = await card();
  const answers = [];
  const choose = { id: 'ask:c', askId: 'c', shape: 'choose', state: 'pending', machine: 'DESKTOP', since: at, title: 'Which rounding should the cart use?', purpose: 'The plan is written for the one chosen.',
    options: [{ id: 'o1', label: 'Round each line, then add', detail: 'Matches the invoices' }, { id: 'o2', label: 'Add, then round the total', detail: '' }] };
  const state = {};
  let view = renderNativeAsk(document, choose, { who: 'Shop lead', state, onAnswer: answer => answers.push(answer) });
  assert.equal(view.attributes['data-ask-shape'], 'choose');
  assert.match(copy(view), /Shop lead/); assert.match(copy(view), /DESKTOP/);
  assert.deepEqual(actionsOf(view), ['ask-not-now', 'ask-choose']);
  nodes(view).find(node => node.attributes?.['data-option'] === 'o2').listeners.click();
  view = renderNativeAsk(document, choose, { who: 'Shop lead', state, onAnswer: answer => answers.push(answer) });
  press(view, 'ask-choose');
  const typed = { id: 'ask:t', askId: 't', shape: 'type', state: 'pending', machine: 'LAPTOP', since: at, title: 'Title for the launch post', purpose: 'Used as the heading.' };
  view = renderNativeAsk(document, typed, { who: 'Blog writer', state: { text: 'Ten years of the corner shop' }, onAnswer: answer => answers.push(answer) });
  assert.deepEqual(actionsOf(view), ['ask-skip', 'ask-send']);
  press(view, 'ask-send');
  const items = [{ id: 'a', name: 'pricing', parent: 'C:\\Users\\you\\Web\\shop', path: 'C:\\Users\\you\\Web\\shop\\pricing', files: 214, bytes: 3250585 },
    { id: 'b', name: 'Invoices 2025', parent: 'C:\\Users\\you\\Documents', path: 'C:\\Users\\you\\Documents\\Invoices 2025', files: 1120, bytes: 432013312 }];
  const pick = { id: 'ask:p', askId: 'p', shape: 'pick', state: 'pending', machine: 'LAPTOP', since: at, purpose: 'To compare the pricing rules.', items, omitted: [{ path: 'C:\\Users\\you\\.ssh', reason: 'secret' }] };
  const picked = {};
  view = renderNativeAsk(document, pick, { who: 'Researcher', state: picked, onAnswer: answer => answers.push(answer) });
  assert.match(copy(view), /Read 2 places/); assert.match(copy(view), /2 of 2 selected/); assert.match(copy(view), /\.ssh/);
  nodes(view).find(node => node.attributes?.['data-ask-item'] === 'b').listeners.click();
  view = renderNativeAsk(document, pick, { who: 'Researcher', state: picked, onAnswer: answer => answers.push(answer) });
  assert.match(copy(view), /1 of 2 selected/); assert.match(copy(view), /Read 1/);
  press(view, 'ask-grant');
  assert.deepEqual(answers, [{ decision: 'choose', optionId: 'o2' }, { decision: 'send', text: 'Ten years of the corner shop' }, { decision: 'grant', itemIds: ['a'] }]);
  const reading = { ...pick, state: 'reading', answer: { itemIds: ['a'] }, progress: { files: 100, bytes: 1000, totalFiles: 214, totalBytes: 3250585 } };
  const calls = [];
  view = renderNativeAsk(document, reading, { who: 'Researcher', onStop: () => calls.push('stop'), onRetry: () => calls.push('retry') });
  assert.deepEqual(actionsOf(view), ['ask-stop']); assert.match(copy(view), /100 of 214 files/);
  press(view, 'ask-stop');
  view = renderNativeAsk(document, { ...reading, state: 'stopped' }, { who: 'Researcher', onStop: () => calls.push('stop'), onRetry: () => calls.push('retry') });
  assert.deepEqual(actionsOf(view), ['ask-retry']); assert.match(copy(view), /Reading stopped at 100 of 214 files/);
  press(view, 'ask-retry');
  assert.deepEqual(calls, ['stop', 'retry']);
  view = renderNativeAsk(document, { ...reading, state: 'done', progress: { files: 214, bytes: 3250585, totalFiles: 214, totalBytes: 3250585 } }, { who: 'Researcher' });
  assert.deepEqual(actionsOf(view), []); assert.match(copy(view), /214 files, 3\.1 MB, read/);
  const spanish = renderNativeAsk(document, pick, { who: 'Researcher', language: 'es', state: {} });
  assert.match(copy(spanish), /Leer 2 lugares/); assert.match(copy(spanish), /Ahora no/); assert.match(copy(spanish), /Leer todo/);
});

test('the phone sees a native ask and the join request without a button to answer them', async () => {
  const { renderNativeAsk, renderJoinAsk } = await card();
  const choose = { id: 'ask:c', askId: 'c', shape: 'choose', state: 'pending', since: at, title: 'Which?', options: [{ id: 'o1', label: 'One' }, { id: 'o2', label: 'Two' }] };
  assert.deepEqual(actionsOf(renderNativeAsk(document, choose, { phone: true })), []);
  const join = { id: 'join:j', kind: 'join', shape: 'join', machine: 'STUDIO', since: at, expiresAt: '2026-10-10T09:22:00.000Z', enrollmentId: 'j', verification: '482913' };
  const answers = [];
  const desktop = renderJoinAsk(document, join, { onAnswer: answer => answers.push(answer) });
  assert.match(copy(desktop), /STUDIO asks to join this M1ND/); assert.match(copy(desktop), /482 913/);
  assert.deepEqual(actionsOf(desktop), ['join-decline', 'join-approve']);
  press(desktop, 'join-approve'); press(desktop, 'join-decline');
  assert.deepEqual(answers, ['approve', 'decline']);
  assert.deepEqual(actionsOf(renderJoinAsk(document, join, { phone: true })), []);
});

test('one ask at a time per conversation: the card says 1 of 3 and the two behind it are counted under it', async () => {
  const { askFrame, askStack } = await card();
  const first = askFrame(document, { who: 'Shop developer 1', machine: 'DESKTOP', time: '09:12', position: 1, count: 3, title: 'Run a command' });
  // Board change (P13 follow-up, 4-03f and 12-4): the card draws no "N of M"; the ones behind it are counted under it.
  assert.doesNotMatch(copy(first), /1 of 3/);
  const stack = askStack(document, first, 2);
  assert.equal(stack.attributes['data-ask-stack'], '3');
  assert.match(copy(stack), /2 more asks wait behind this one/);
  assert.match(copy(askStack(document, first, 1, 'es')), /Queda 1 solicitud más detrás de esta/);
  assert.equal(askStack(document, first, 0), first);
});

test('the record line says who asked, what, the answer in the person\'s words and when', async () => {
  const { renderAskRecord } = await card();
  const line = renderAskRecord(document, { kind: 'review', who: 'project:shop:executor-shop', machine: 'DESKTOP', what: 'Cart total in euros', askedAt: '2026-10-10T09:20:00.000Z', answeredAt: '2026-10-10T09:24:00.000Z',
    answer: { decision: 'send-back', text: 'Keep the old rounding for invoices.' } }, { who: 'Shop developer 1' });
  assert.match(copy(line), /Sent back/); assert.match(copy(line), /Keep the old rounding for invoices\./);
  assert.match(copy(line), /by Shop developer 1 on DESKTOP/);
  const chosen = renderAskRecord(document, { kind: 'ask', who: 'x', machine: 'DESKTOP', what: 'Which rounding?', askedAt: at, answeredAt: at, answer: { decision: 'choose', text: 'Round each line, then add' } }, { language: 'es', who: 'Shop lead' });
  assert.match(copy(chosen), /Se eligió "Round each line, then add"/);
});

test('Waiting lists the asks with none, one and many, one row per conversation, and opens each in its conversation', async () => {
  const { renderWaitingAsks } = await card();
  const none = renderWaitingAsks(document, { items: [], total: 0 });
  assert.match(copy(none), /Nothing waits on you\./);
  const one = renderWaitingAsks(document, { items: [{ id: 'a1', kind: 'approval', shape: 'approve', unitId: 'u1', machine: 'DESKTOP', position: 1, count: 1, behind: 0, title: 'npm run build', since: at }], total: 1,
    nameOf: () => 'Shop developer 1', now: Date.parse(at) + 120000 });
  assert.match(copy(one), /1 ask/); assert.match(copy(one), /Shop developer 1 on DESKTOP, 2 min/);
  const opened = [];
  const many = renderWaitingAsks(document, { items: [
    { id: 'a1', kind: 'approval', shape: 'approve', unitId: 'u1', machine: 'DESKTOP', position: 1, count: 3, behind: 2, title: 'Run a command', since: at },
    { id: 'r1', kind: 'review', shape: 'review', unitId: 'u1', machine: 'DESKTOP', position: 2, count: 3, behind: 0, title: 'Task 4', since: at },
    { id: 'j1', kind: 'join', shape: 'join', unitId: 'root:overseer', machine: 'DESKTOP', position: 1, count: 1, behind: 0, title: 'STUDIO', since: at }], total: 4,
    nameOf: id => id, onOpen: item => opened.push(item.id) });
  assert.match(copy(many), /4 asks in 2 conversations, oldest first/); assert.match(copy(many), /2 behind/);
  const rows = nodes(many).filter(node => node.attributes?.['data-waiting-item']);
  assert.deepEqual(rows.map(row => row.attributes['data-waiting-item']), ['a1', 'j1']);
  rows[1].listeners.click();
  assert.deepEqual(opened, ['j1']);
  assert.match(copy(renderWaitingAsks(document, { items: [], total: 0, language: 'es' })), /No hay nada pendiente de respuesta\./);
});

test('the folded renderers draw the one card and still answer through their own routes: permission, session, Git, review and plan', async () => {
  const { renderApproval, renderTask } = await import('../gui/app/inspector.mjs');
  const { renderPlanCard } = await import('../gui/app/plan-view.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  const t = key => text('en', key);
  const answered = [];
  const approval = { id: 'ap', state: 'pending', action: 'process.run', display: 'npm run build', alwaysAllowed: true, desktopOnly: false, createdAt: at };
  const ticks = { checked: true };
  const perm = renderApproval(document, approval, t, (item, decision) => answered.push(decision), false, true, ticks, { who: 'Shop developer 1', machine: 'DESKTOP', time: '09:12', position: 1, count: 3 });
  assert.match(perm.className, /ask-card/); assert.equal(perm.attributes['data-ask-shape'], 'approve');
  assert.match(copy(perm), /Shop developer 1/); assert.doesNotMatch(copy(perm), /1 of 3/);
  // Board 5-1a: Deny, Always and Approve are three buttons; the tick that made Approve answer approve-always is gone.
  assert.deepEqual(actionsOf(perm), ['deny', 'approve-always', 'approve']);
  assert.match(copy(nodes(perm).find(node => node.attributes?.['data-action'] === 'approve-always')), /^Always$/);
  press(perm, 'approve-always'); press(perm, 'approve'); press(perm, 'deny');
  assert.deepEqual(answered, ['approve-always', 'approve', 'deny']);
  const session = renderApproval(document, { ...approval, id: 's', action: 'session.open', pattern: { client: 'codex', machine: 'DESKTOP', runMode: 'task', taskId: 'project:shop:004' }, alwaysAllowed: false }, t, () => {});
  assert.match(copy(session), /Permission to open a session/); assert.match(copy(session), /codex CLI/); assert.match(copy(session), /project:shop:004/);
  const push = renderApproval(document, { ...approval, id: 'g', action: 'git.push', display: 'Push shop to origin/main', pattern: { repository: 'shop', branch: 'main', remote: 'origin' }, alwaysAllowed: false }, t, () => {});
  assert.match(copy(push), /Permission to push changes/); assert.match(copy(push), /main/);
  assert.deepEqual(actionsOf(push), ['deny', 'approve']);
  const statuses = [];
  const review = renderTask(document, { id: 't', number: '004', title: 'Cart total in euros', status: 'review', reviewable: true }, t, (task, status, note) => statuses.push([status, note ?? null]), null, 'Keep the old rounding.');
  assert.match(review.className, /ask-card/); assert.equal(review.attributes['data-ask-shape'], 'review');
  press(review, 'accept'); press(review, 'send-back');
  assert.deepEqual(statuses, [['done', null], ['open', 'Keep the old rounding.']]);
  const runs = [];
  const plan = renderPlanCard(document, { language: 'en', phase: 'ready', title: 'Cart work', branch: 'plan-cart', tasks: [{ id: '1', title: 'Cart total', actor: 'Shop developer 1', runsInLabel: 'Codex', state: 'todo' }] }, { onRun: () => runs.push('run') });
  assert.match(plan.className, /ask-card/); assert.equal(plan.attributes['data-ask-shape'], 'plan');
  press(plan, 'run-plan');
  assert.deepEqual(runs, ['run']);
});

// B21a correction: the review shape of the approved board (frame 11.16), the from-line and the progress of a reading.
const REPORT = 'src/cart/total.js +18 -6\nsrc/cart/total.test.js +41 -0\nsrc/cart/format.js +3 -3\n18 cart tests passed.';
const reviewTask = { id: 't', number: '004', title: 'Cart total in euros', status: 'review', reviewable: true, request: 'Compute the cart total in euros.', report: REPORT };

test('the review card holds the files changed with their lines, the checks line, the note, then Send back and Accept on one row below it', async () => {
  const { renderTask } = await import('../gui/app/inspector.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  const t = key => text('en', key);
  const review = renderTask(document, reviewTask, t, () => {}, null, '');
  const all = nodes(review), at = predicate => all.findIndex(predicate);
  const files = all.filter(node => node.attributes?.['data-review-file']);
  assert.deepEqual(files.map(node => node.attributes['data-review-file']), ['src/cart/total.js', 'src/cart/total.test.js', 'src/cart/format.js']);
  assert.match(copy(files[0]), /\+18/); assert.match(copy(files[0]), /[-−]6/);
  const checks = at(node => node.attributes?.['data-review-checks'] != null);
  assert.ok(checks > at(node => node === files[2]), 'the checks line follows the files');
  assert.match(copy(all[checks]), /18 cart tests passed\./);
  const note = at(node => node.attributes?.['data-note']);
  assert.ok(note > checks, 'the note follows the checks line');
  assert.equal(all[note].attributes.placeholder, 'What to change, sent with Send back');
  const back = all.find(node => node.attributes?.['data-action'] === 'send-back'), accept = all.find(node => node.attributes?.['data-action'] === 'accept');
  assert.ok(at(node => node === back) > note && at(node => node === accept) > note, 'both buttons come after the note');
  const row = all.find(node => node.children.includes(back));
  assert.ok(row.children.includes(accept), 'Send back and Accept share one row');
  const bare = nodes(renderTask(document, { ...reviewTask, report: '' }, t, () => {}, null, ''));
  assert.equal(bare.some(node => node.attributes?.['data-review-file'] || node.attributes?.['data-review-checks'] != null), false, 'a task without them shows none');
  const spanish = renderTask(document, reviewTask, key => text('es', key), () => {}, null, '', undefined, true, false, null, { language: 'es' });
  assert.equal(nodes(spanish).find(node => node.attributes?.['data-note']).attributes.placeholder, 'Qué cambiar, se envía con Devolver');
});

test('a value the task does not carry is not shown as unknown', async () => {
  const { openTaskDetail } = await import('../gui/app/inspector.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  for (const language of ['en', 'es']) {
    const detail = openTaskDetail(document, { id: 't', title: 'Cart total', request: 'Compute it.', report: 'Done.', requirements: [], approvedBy: null }, key => text(language, key));
    assert.doesNotMatch(copy(detail), /Unknown|Desconocido/);
    assert.equal(nodes(detail).some(node => node.attributes?.['data-requirements'] != null || node.attributes?.['data-approved-by'] != null), false);
  }
  const known = openTaskDetail(document, { id: 't', title: 'Cart total', request: '', report: '', requirements: ['SHOP-1'], approvedBy: 'env:web:overlord-web' }, key => text('en', key));
  assert.match(copy(known), /Requirements: SHOP-1/); assert.match(copy(known), /Approved by: env:web:overlord-web/);
});

test('the from-line keeps the machine name whole: only the agent name shortens, and the count and the time keep their place', async () => {
  const { askFrame } = await card();
  const frame = askFrame(document, { who: 'Executor shop', machine: 'DESKTOP', time: '06:12', position: 1, count: 3, title: 'Run' });
  const all = nodes(frame);
  const machine = all.find(node => node.attributes?.['data-ask-machine'] != null);
  assert.ok(machine, 'the machine has its own element');
  assert.match(machine.textContent, /on DESKTOP/);
  assert.equal(machine.className, 'ask-on');
  const from = all.find(node => node.className === 'ask-from');
  // Board change (P13 follow-up, 4-03f and 12-4): no clock time and no "N of M" at the top right of an ask.
  assert.deepEqual(from.children.map(node => node.className), ['ask-fav', 'ask-who']);
  const who = all.find(node => node.className === 'ask-who');
  assert.deepEqual(who.children.map(node => node.className ?? ''), ['ask-name', 'ask-on']);
  assert.match(copy(askFrame(document, { who: 'Ejecutor tienda', machine: 'DESKTOP', language: 'es', time: '06:12' })), /en DESKTOP/);
});

test('a reading shows each place in its own state: done with a check, reading with a spinner, waiting with a dot', async () => {
  const { renderNativeAsk } = await card();
  const items = [{ id: 'a', name: 'pricing', parent: 'C:\\Web\\shop', path: 'C:\\Web\\shop\\pricing', files: 214, bytes: 3250585, read: 166 },
    { id: 'b', name: 'pricing', parent: 'C:\\Web\\shop-2024', path: 'C:\\Web\\shop-2024\\pricing', files: 188, bytes: 3040870, read: 0 },
    { id: 'd', name: 'docs', parent: 'C:\\Web\\shop', path: 'C:\\Web\\shop\\docs', files: 46, bytes: 1258291, read: 46 }];
  const reading = { id: 'ask:r', askId: 'r', shape: 'pick', state: 'reading', machine: 'LAPTOP', since: at, items, answer: { decision: 'grant', itemIds: ['d', 'a', 'b'] },
    progress: { files: 212, bytes: 3565158, totalFiles: 448, totalBytes: 7549746 } };
  const stepsOf = view => nodes(view).filter(node => node.attributes?.['data-ask-step']);
  const steps = stepsOf(renderNativeAsk(document, reading, { who: 'Researcher' }));
  assert.deepEqual(steps.map(node => [node.attributes['data-ask-step'], node.attributes['data-ask-place']]), [['d', 'done'], ['a', 'reading'], ['b', 'waiting']]);
  assert.match(copy(steps[1]), /166 of 214/); assert.match(copy(steps[0]), /46 files/); assert.match(copy(steps[2]), /188 files/);
  const none = stepsOf(renderNativeAsk(document, { ...reading, items: items.map(item => ({ ...item, read: 0 })) }, { who: 'Researcher' }));
  assert.deepEqual(none.map(node => node.attributes['data-ask-place']), ['reading', 'waiting', 'waiting'], 'the first place is the one being read');
  const stopped = stepsOf(renderNativeAsk(document, { ...reading, state: 'stopped' }, { who: 'Researcher' }));
  assert.deepEqual(stopped.map(node => node.attributes['data-ask-place']), ['done', 'stopped', 'waiting']);
});

test('a place keeps the end of its path on the row, so two folders with the same name stay apart; the whole path stays in the tooltip', async () => {
  const { renderNativeAsk } = await card();
  const items = [{ id: 'a', name: 'pricing', parent: 'C:\\Users\\you\\Web\\shop', path: 'C:\\Users\\you\\Web\\shop\\pricing', files: 214, bytes: 3250585 },
    { id: 'b', name: 'pricing', parent: 'C:\\Users\\you\\Web\\shop-2024', path: 'C:\\Users\\you\\Web\\shop-2024\\pricing', files: 188, bytes: 3040870 },
    { id: 'c', name: 'docs', parent: '/home/you/shop', path: '/home/you/shop/docs', files: 3, bytes: 900 }];
  const view = renderNativeAsk(document, { id: 'ask:p', askId: 'p', shape: 'pick', state: 'pending', machine: 'LAPTOP', since: at, purpose: 'Compare.', items }, { who: 'Researcher', state: {} });
  const rows = nodes(view).filter(node => node.attributes?.['data-ask-item']);
  const shown = rows.map(row => nodes(row).find(node => node.className === 'ask-is').textContent);
  assert.deepEqual(shown, ['\u2026\\Web\\shop', '\u2026\\Web\\shop-2024', '\u2026/you/shop']);
  assert.equal(rows[1].attributes.title, 'C:\\Users\\you\\Web\\shop-2024\\pricing');
});
