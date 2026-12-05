import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// B21c, the notices base in the app (board row 13): the rule of which kind for which situation, the banner order and leaving,
// the toasts stacking and leaving, the modal only for what cannot be undone, the system notification through a fake host, each
// conflict as an ask, stop all and resume all, a standing permission listed and taken back, the kit's instructions in Spanish and
// Works in linking a folder chosen in the picker.
const notices = () => import('../gui/app/notices.mjs');
const askCard = () => import('../gui/app/ask-card.mjs');
const sweep = () => import('../gui/app/stop-all-view.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const at = minutes => new Date(Date.parse('2026-11-12T09:00:00.000Z') + minutes * 60000).toISOString();
const SECOND_PERSON = /(?<![\p{L}\p{N}_])(vos|tú|tu|tus|ti|te|contigo|podés|tenés|querés|sos|puedes|tienes|quieres|debes|eres|estás|haz|ten|pon|acá|elegí|escribí|abrí|usá|revisá|cancelá|esperá|iniciá)(?![\p{L}\p{N}_])/iu;

test('the rule: one kind per situation', async () => {
  const { noticeKind } = await notices();
  const cases = [
    [{ kind: 'service' }, 'banner'], [{ kind: 'offline' }, 'banner'], [{ kind: 'host' }, 'banner'],
    [{ kind: 'result' }, 'toast'], [{ kind: 'error' }, 'toast'], [{ kind: 'error', recoverable: false }, 'state'],
    [{ kind: 'session' }, 'state'], [{ kind: 'choice' }, 'ask'], [{ kind: 'conflict' }, 'ask'],
    [{ kind: 'confirm', irreversible: true }, 'modal'], [{ kind: 'confirm', irreversible: false }, null],
    [{ kind: 'waiting', inFront: false }, 'system'], [{ kind: 'waiting', inFront: true }, null],
  ];
  assert.deepEqual(cases.map(([situation]) => noticeKind(situation)), cases.map(([, kind]) => kind));
});

test('banners: one at a time in the order service, no connection, host away, and each leaves when its condition ends', async () => {
  const { pickBanner, renderBanner, BANNER_ORDER } = await notices();
  assert.deepEqual(BANNER_ORDER, ['service', 'offline', 'host', 'restart']);
  const all = { host: { title: 'Host' }, offline: { title: 'Offline' }, service: { title: 'Stopped', tone: 'error' } };
  assert.equal(pickBanner(all).kind, 'service');
  assert.equal(pickBanner({ host: all.host, offline: all.offline }).kind, 'offline');
  assert.equal(pickBanner({ host: all.host }).kind, 'host');
  assert.equal(pickBanner({}), null, 'no condition, no banner');
  const runs = [];
  const node = renderBanner(document, { kind: 'service', tone: 'error', icon: 'power', title: 'The ONEM1ND service stopped on DESKTOP', detail: 'Nothing runs until it starts again.',
    actions: [{ id: 'service-details', label: 'Details', run: () => runs.push('details') }, { id: 'recover-service', label: 'Restart the service', primary: true, run: () => runs.push('restart') }],
    attributes: { 'data-service-banner': 'stopped' }, copyAttributes: { 'data-service-copy': 'true' } });
  assert.equal(node.attributes.role, 'alert'); assert.equal(node.attributes['data-banner'], 'service'); assert.equal(node.attributes['data-service-banner'], 'stopped');
  assert.match(copy(byAttr(node, 'data-service-copy')[0]), /stopped on DESKTOP/);
  byAttr(node, 'data-action', 'recover-service')[0].listeners.click();
  assert.deepEqual(runs, ['restart']);
  assert.match(byAttr(node, 'data-action', 'recover-service')[0].className, /primary/);
});

test('toasts: up to three, a result leaves after 6 s, an error stays until closed, the oldest result leaves first', async () => {
  const { liveToasts, resultUntil, renderToast, RESULT_MS, TOASTS_SHOWN } = await notices();
  assert.equal(RESULT_MS, 6000); assert.equal(TOASTS_SHOWN, 3);
  const now = 100000;
  const result = (key, at) => ({ key, tone: 'result', at, until: resultUntil(at) });
  assert.deepEqual(liveToasts([result('a', now - 7000), result('b', now - 1000)], now).map(toast => toast.key), ['b'], 'a result leaves after 6 s');
  assert.deepEqual(liveToasts([{ key: 'e', tone: 'error', at: now - 600000 }], now).map(toast => toast.key), ['e'], 'an error stays');
  assert.deepEqual(liveToasts([result('a', now), result('b', now), result('c', now), result('d', now)], now).map(toast => toast.key), ['b', 'c', 'd']);
  assert.deepEqual(liveToasts([{ key: 'e', tone: 'error' }, result('a', now), result('b', now), result('c', now)], now).map(toast => toast.key), ['e', 'b', 'c'], 'the error stays, the oldest result goes');
  assert.equal(resultUntil(now, now + 3000), now + 3000, 'an Undo that ends sooner ends the toast sooner');
  assert.equal(resultUntil(now, now + 10000), now + 6000);
  const closed = [];
  const node = renderToast(document, { tone: 'error', title: 'The message was not sent', detail: 'To Shop lead: the service did not answer in time.',
    action: { id: 'retry-activity', label: 'Retry', run: () => closed.push('retry') }, onClose: () => closed.push('close'), closeAction: 'dismiss-activity' });
  assert.equal(node.attributes.role, 'alert'); assert.equal(node.children[0].className, 'nb-tt', 'the words come first');
  byAttr(node, 'data-action', 'retry-activity')[0].listeners.click(); byAttr(node, 'data-action', 'dismiss-activity')[0].listeners.click();
  assert.deepEqual(closed, ['retry', 'close']);
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.notice-area\.nb-toasts \{[^}]*right: 32px; bottom: 46px/, 'bottom right');
});

test('a modal only for what cannot be undone: anything else acts at once', async () => {
  const { confirmIrreversible } = await notices();
  const shown = [], done = [];
  const show = (doc, spec) => { shown.push(spec.title); const dialog = doc.createElement('dialog'); dialog.querySelector = () => null; return dialog; };
  assert.equal(confirmIrreversible(document, show, { title: 'Stop the session?', irreversible: false, onConfirm: () => done.push('stopped') }), null);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(shown, []); assert.deepEqual(done, ['stopped']);
  const dialog = confirmIrreversible(document, show, { title: 'Remove Shop developer 2?', irreversible: true, onConfirm: () => done.push('removed') });
  assert.deepEqual(shown, ['Remove Shop developer 2?']); assert.equal(dialog.attributes['data-irreversible'], 'true');
  assert.deepEqual(done, ['stopped'], 'removing waits for the answer');
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /function confirmStop[\s\S]{0,400}irreversible: false/, 'stopping one session asks nothing');
  for (const name of ['confirmDeleteMany', 'confirmDeleteBoard', 'removeSettingsAccount']) assert.match(main, new RegExp(`function ${name}[\\s\\S]{0,600}confirmModal\\(`), name);
});

test('the system notification goes through the host when the app is not in front: the first alone, then grouped, and the count', async () => {
  const { systemNotice } = await notices();
  const state = {};
  const one = [{ id: 'a1', who: 'Shop developer 1', what: 'Run a command', title: 'Shop developer 1', detail: 'npm run build, on DESKTOP' }];
  assert.deepEqual(systemNotice(state, one, { inFront: true }), { notice: null, badge: 1 }, 'in front, nothing is notified');
  const fresh = {};
  const first = systemNotice(fresh, one, { inFront: false });
  assert.equal(first.notice.title, 'Shop developer 1'); assert.equal(first.notice.body, 'npm run build, on DESKTOP'); assert.equal(first.badge, 1);
  assert.equal(systemNotice(fresh, one, { inFront: false }).notice, null, 'told once');
  const four = [...one, { id: 'a2', who: 'Shop lead', what: 'Which rounding should the cart use?' }, { id: 'a3', who: 'Researcher on LAPTOP', what: 'Read 4 folders' }, { id: 'a4', who: 'QA', what: 'Review' }];
  const grouped = systemNotice(fresh, four, { inFront: false });
  assert.equal(grouped.notice.title, '4 asks wait in ONEM1ND'); assert.equal(grouped.notice.grouped, true); assert.equal(grouped.badge, 4);
  assert.deepEqual(grouped.notice.lines, ['Shop developer 1: Run a command', 'Shop lead: Which rounding should the cart use?', 'Researcher on LAPTOP: Read 4 folders', 'And 1 more']);
  assert.equal(systemNotice(fresh, four, { inFront: true }).notice, null);
  assert.equal(systemNotice(fresh, [...four, { id: 'a5', who: 'Blog writer', what: 'Title' }], { inFront: false, language: 'es' }).notice.title, '5 solicitudes esperan en ONEM1ND');
  // The desktop bridge carries it; the browser's own notification API is never used, and a hidden test run shows none.
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8'), electron = await readFile(new URL('../gui/electron.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(main, /new Notification\(|Notification\.requestPermission/);
  assert.match(electron, /'hivem1nd:notify'[\s\S]{0,200}if \(hidden/);
  const { startElectronApp } = await import('../gui/electron.mjs');
  assert.equal(typeof startElectronApp, 'function');
});

const SYNC = { id: 'ask:c1', askId: 'c1', kind: 'ask', shape: 'conflict', state: 'pending', unitId: 'root:overseer', machine: 'DESKTOP', since: at(101), source: 'sync', subjectKind: 'note',
  subject: { name: '', otherMachine: 'LAPTOP' }, recommended: 'current', options: [
    { id: 'current', kind: 'version', machine: 'DESKTOP', at: at(62), text: 'Free shipping over 50 waits for the next version.' },
    { id: 'copy', kind: 'version', machine: 'LAPTOP', at: at(64), text: 'Free shipping over 60 starts in May.' },
    { id: 'both', kind: 'both', machine: 'LAPTOP' }] };
const LAYOUT = { ...SYNC, id: 'ask:c2', askId: 'c2', subjectKind: 'layout', options: [{ id: 'current', kind: 'version', machine: 'DESKTOP', at: at(62), layout: { moved: 3, added: 0 } },
  { id: 'copy', kind: 'version', machine: 'LAPTOP', at: at(65), layout: { moved: 2, added: 1 } }], position: 1, count: 3 };
const DRAFT = { ...SYNC, id: 'ask:c3', askId: 'c3', source: 'draft', subjectKind: 'text', subject: { name: 'Launch post', otherMachine: 'LAPTOP' }, recommended: 'saved', options: [
  { id: 'mine', kind: 'draft', machine: 'DESKTOP', at: at(58), words: 640, text: 'Corner shop anniversary' },
  { id: 'saved', kind: 'saved', machine: 'LAPTOP', at: at(63), words: 655, text: 'Corner shop anniversary, final' },
  { id: 'both', kind: 'both', copyName: 'Launch post, draft' }] };

test('each conflict is one ask: the versions as options, Keep and Not now, in English and Spanish', async () => {
  const { renderConflictAsk } = await askCard();
  const answers = [];
  const state = {};
  const sync = renderConflictAsk(document, SYNC, { language: 'en', who: 'Overseer', state, onAnswer: body => answers.push(body), onChange: () => {} });
  assert.equal(sync.attributes['data-ask-shape'], 'conflict'); assert.equal(sync.attributes['data-conflict'], 'note');
  assert.match(copy(sync), /The note was changed on two devices/); assert.match(copy(sync), /DESKTOP and LAPTOP changed it while they were apart/);
  assert.deepEqual(byAttr(sync, 'data-option').map(node => [node.attributes['data-option'], node.attributes['aria-checked']]), [['current', 'true'], ['copy', 'false'], ['both', 'false']]);
  assert.match(copy(sync), /Keep both/); assert.doesNotMatch(copy(sync), /second note/);
  byAttr(sync, 'data-option', 'copy')[0].listeners.click();
  const again = renderConflictAsk(document, SYNC, { language: 'en', who: 'Overseer', state, onAnswer: body => answers.push(body) });
  byAttr(again, 'data-action', 'conflict-keep')[0].listeners.click();
  byAttr(again, 'data-action', 'ask-not-now')[0].listeners.click();
  assert.deepEqual(answers, [{ decision: 'keep', optionId: 'copy' }, { decision: 'not-now' }]);
  const layout = renderConflictAsk(document, LAYOUT, { language: 'en', who: 'Overseer' });
  assert.match(copy(layout), /The canvas was arranged on two devices/); assert.match(copy(layout), /One layout is kept on every device/);
  assert.match(copy(layout), /3 places changed\./); assert.match(copy(layout), /2 places changed and 1 added\./); /* Board change (P13 follow-up, 4-03f, 12-4): an ask draws no "N of M". */ assert.doesNotMatch(copy(layout), /1 of 3/);
  const draft = renderConflictAsk(document, DRAFT, { language: 'en', who: 'Overseer' });
  assert.match(copy(draft), /Two versions of the text Launch post/); assert.match(copy(draft), /saved on LAPTOP/); assert.match(copy(draft), /640 words/);
  assert.match(copy(draft), /Saved as "Launch post, draft" next to it/);
  assert.equal(byAttr(draft, 'data-option', 'saved')[0].attributes['aria-checked'], 'true', 'the recommended version starts chosen');
  for (const item of [SYNC, LAYOUT, DRAFT]) {
    const spanish = copy(renderConflictAsk(document, item, { language: 'es', who: 'Overseer' }));
    assert.match(spanish, /Conservar/); assert.match(spanish, /Ahora no/); assert.doesNotMatch(spanish, SECOND_PERSON);
  }
  assert.match(copy(renderConflictAsk(document, SYNC, { language: 'es', who: 'Overseer' })), /La nota se cambió en dos dispositivos/);
});

const RECORD = { stoppedAt: at(850), resumedAt: null, sessions: [
  { sessionId: 's1', unitId: 'lead', cut: { kind: 'safe' }, state: 'stopped' },
  { sessionId: 's2', unitId: 'dev1', cut: { kind: 'command', what: 'npm test' }, state: 'stopped' },
  { sessionId: 's3', unitId: 'blog', cut: { kind: 'reply' }, state: 'stopped' }] };

test('stop all lists what was cut and offers Resume all; resuming says which repeat what was cut', async () => {
  const { renderSweepPanel } = await sweep();
  const names = { lead: 'Shop lead', dev1: 'Shop developer 1', blog: 'Blog writer' };
  const calls = [];
  const stopped = renderSweepPanel(document, RECORD, { language: 'en', phase: 'stopped', nameOf: id => names[id], onResume: () => calls.push('resume'), onOpen: id => calls.push(id), onClose: () => calls.push('close') });
  assert.match(copy(stopped), /3 sessions stopped/); assert.match(copy(stopped), /Stopped at .+ by you/);
  assert.deepEqual(byAttr(stopped, 'data-sweep-cut').map(node => node.attributes['data-sweep-cut']), ['safe', 'command', 'reply']);
  assert.match(copy(stopped), /Cut while running npm test\. It is repeated first\./); assert.match(copy(stopped), /Cut during a reply/);
  assert.match(copy(stopped), /2 runs were cut\. They are repeated first\./); assert.match(copy(stopped), /Resume all 3/);
  byAttr(stopped, 'data-action', 'resume-all')[0].listeners.click(); byAttr(stopped, 'data-sweep-row', 'dev1')[0].listeners.click();
  assert.deepEqual(calls, ['resume', 'dev1']);
  const resuming = renderSweepPanel(document, { ...RECORD, resumedAt: at(1290), resumed: RECORD.sessions.map(item => ({ ...item, state: item.cut.kind === 'safe' ? 'resumed' : 'repeating' })) }, { language: 'en', phase: 'resuming', nameOf: id => names[id] });
  assert.match(copy(resuming), /Resuming 3 sessions/); assert.match(copy(resuming), /Running npm test again\./); assert.match(copy(resuming), /1 resumed\. 2 repeat what was cut, then go on\./);
  assert.deepEqual(byAttr(resuming, 'data-sweep-tag').map(node => node.attributes['data-sweep-tag']), ['ok', 'run', 'run']);
  const spanish = copy(renderSweepPanel(document, RECORD, { language: 'es', phase: 'stopped', nameOf: id => names[id] }));
  assert.match(spanish, /3 sesiones detenidas/); assert.match(spanish, /Reanudar las 3/); assert.doesNotMatch(spanish, SECOND_PERSON);
  // The bar menu holds Stop all; the service keeps what was cut.
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /id: "stop-all"[\s\S]{0,300}stopAllSessions\(app\)/); assert.match(main, /path: '\/stop-all\/resume'/);
});

test('standing permissions: every Always grant per agent in Settings, Agents and accounts, and Take back', async () => {
  const { renderStandingGrants } = await import('../gui/app/settings.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  const grants = [
    { unitId: 'dev1', machine: 'DESKTOP', grant: { id: 'g1', action: 'process.run', pattern: { command: 'npm test -- cart', cwd: 'C:/shop' }, grantedAt: at(5) } },
    { unitId: 'dev1', machine: 'DESKTOP', grant: { id: 'g2', action: 'process.run', pattern: { command: 'npm run build', cwd: 'C:/shop' }, grantedAt: at(14) } },
    { unitId: 'lead', machine: 'DESKTOP', grant: { id: 'g3', action: 'process.run', pattern: { command: 'git status', cwd: 'C:/shop' }, grantedAt: at(2) } }];
  const taken = [];
  const model = { language: 'en', canRevoke: true, permissions: { unitGrants: grants, agentPermissions: [] },
    unitInfo: id => ({ dev1: { name: 'Shop developer 1', sub: 'Codex, works in shop' }, lead: { name: 'Shop lead', sub: 'Claude Code, works in shop' } })[id] };
  const t = (key, values) => text('en', key, values);
  const parts = renderStandingGrants(document, model, t, { onRevokeGrant: item => taken.push(item.grant.id) });
  const all = { children: parts, attributes: {}, textContent: '' };
  assert.match(copy(all), /3 permissions for 2 agents\. What an agent may do without asking each time\. Taking one back makes it ask again\./);
  assert.deepEqual(parts.slice(1).map(node => node.attributes['data-standing-agent']), ['dev1', 'lead'], 'one card per agent');
  assert.match(copy(parts[1]), /Shop developer 1/); assert.match(copy(parts[1]), /Codex, works in shop, 2 permissions/);
  assert.match(copy(parts[1]), /npm run build/); assert.match(copy(parts[1]), /on DESKTOP/);
  byAttr(parts[1], 'data-action', 'settings-revoke-g2')[0].listeners.click();
  assert.deepEqual(taken, ['g2']);
  assert.equal(byAttr(parts[1], 'data-action', 'settings-revoke-g2')[0].textContent, 'Take back');
  const spanish = renderStandingGrants(document, { ...model, language: 'es' }, (key, values) => text('es', key, values), {});
  assert.match(copy({ children: spanish, attributes: {} }), /3 permisos para 2 agentes/); assert.match(copy(spanish[1]), /Retirar/);
  assert.match(text('en', 'grantTakenBack', { what: 'npm run build' }) + ' ' + text('en', 'grantAsksAgain', { agent: 'Shop developer 1' }), /Taken back: npm run build Shop developer 1 asks again next time\./);
});

test('take back: its toast carries Undo, which restores the permission through the service', async () => {
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  const take = main.match(/function revokeSettingsGrant[\s\S]*?\r?\n}\r?\n/)?.[0] ?? '';
  assert.ok(take, 'the take back function');
  assert.match(take, /approval-grants\/\$\{encodeURIComponent\(item\.grant\.id\)\}\/restore/, 'Undo asks the service to restore the grant');
  assert.match(take, /undo:/, 'the toast offers Undo');
  assert.match(main, /data-action": "settings-undo"|id: "settings-undo"/, 'the Settings toast draws its Undo');
});

test('remove agent: the agent goes to Archived and comes back with Undo, so it acts at once without the irreversible modal', async () => {
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  const remove = main.match(/function removeSelectedUnit[\s\S]*?\r?\n}\r?\n/)?.[0] ?? '';
  assert.ok(remove, 'the removal function');
  assert.doesNotMatch(remove, /confirmModal\(|showDialog\(/, 'no modal for a reversible removal');
  assert.match(remove, /enqueueDeletion\(app, \{ units: \[unit\.id\] \}\)/);
  assert.match(main, /removalText\(app, 'archived'\)[\s\S]{0,200}enqueueUndo/, 'the result toast carries Undo');
});

test('the service stop events reach a stopped mark even when the unit file did not change', async () => {
  const { createStore, applyEvent } = await import('../gui/app/state.mjs');
  const store = createStore();
  const unit = { id: 'project:shop:executor-shop', revision: 'r1', live: { kind: 'working', at: at(0) } };
  store.indexes.units.set(unit.id, unit);
  store.snapshotReady = true;
  const event = (data) => ({ name: 'unit.changed', envelope: { data } });
  const result = await applyEvent(store, null, event({ unit: { ...unit, live: { kind: 'stopped', at: at(10) } } }));
  assert.notEqual(result.duplicate, true, 'a changed session state is not a duplicate');
  assert.equal(store.indexes.units.get(unit.id).live.kind, 'stopped');
  assert.equal((await applyEvent(store, null, event({ unit: { ...unit, live: { kind: 'stopped', at: at(10) } } }))).duplicate, true, 'the same state again is');
});

test('the rename result toast says what the agent is called now and what it was called, with Undo', async () => {
  const { text } = await import('../gui/app/i18n.mjs');
  assert.equal(text('en', 'aliasSaved', { alias: 'Cart developer' }), 'Renamed to Cart developer');
  assert.equal(text('en', 'aliasSavedDetail', { unit: 'Shop developer 2' }), 'Shop developer 2 has a new name.');
  assert.equal(text('es', 'aliasSaved', { alias: 'Cart developer' }), 'Nombre cambiado a Cart developer');
  assert.doesNotMatch(text('es', 'aliasSavedDetail', { unit: 'Shop developer 2' }), SECOND_PERSON);
});

test('standing permissions are their own page inside Ajustes, Agents, with the way back to Agents', async () => {
  const { renderSettings } = await import('../gui/app/settings.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  const grants = [{ unitId: 'dev1', machine: 'DESKTOP', grant: { id: 'g2', action: 'process.run', pattern: { command: 'npm run build', cwd: 'C:/shop' }, grantedAt: at(14) } }];
  const base = { machine: 'DESKTOP', localMachine: 'DESKTOP', canRevoke: true, canWrite: true, agents: { items: [] }, permissions: { unitGrants: grants, agentPermissions: [] },
    unitInfo: () => ({ name: 'Shop developer 1', sub: 'Codex, trabaja en shop' }) };
  for (const [language, title, summary, review, agentsLabel, permissionsLabel] of [
    ['en', 'Permissions always allowed', '1 command for Shop developer 1', 'Review', 'Agents', 'Permissions'],
    ['es', 'Permisos permitidos siempre', '1 comando para Shop developer 1', 'Revisar', 'Agentes', 'Permisos'],
  ]) {
    const t = (key, values) => text(language, key, values);
    const calls = [];
    const actions = { onTab: tab => calls.push(tab) };
    const agents = renderSettings(document, { ...base, language, tab: 'agents' }, t, actions);
    assert.equal(byAttr(agents, 'data-standing-agent').length, 0, 'Agents does not hold the list');
    const section = byAttr(agents, 'data-settings-section', 'agents')[0];
    const open = byAttr(section, 'data-action', 'settings-open-permissions')[0];
    assert.ok(open, 'Agents links to the page');
    const row = nodes(section).find(node => node.children.includes(open));
    assert.equal(copy(row), [title, summary, review].join('\n'));
    assert.equal(copy(open), review);
    open.listeners.click();
    assert.deepEqual(calls, ['permissions']);
    const page = renderSettings(document, { ...base, language, tab: 'permissions' }, t, actions);
    assert.equal(byAttr(page, 'data-settings-tab', 'agents')[0].attributes['aria-current'], 'location');
    const pages = byAttr(byAttr(page, 'data-settings-section', 'agents')[0], 'data-standing-page');
    assert.equal(pages.length, 1);
    const back = byAttr(pages[0], 'data-action', 'settings-back-agents')[0];
    assert.equal(copy(back).trim(), agentsLabel);
    assert.equal(nodes(pages[0]).find(node => node.tagName === 'H3')?.textContent, permissionsLabel);
    assert.equal(byAttr(page, 'data-standing-agent').length, 1);
    back.listeners.click();
    assert.deepEqual(calls, ['permissions', 'agents']);
  }
});

test('the queue under a conflict counts conflicts', async () => {
  const { askStack } = await askCard();
  const card = document.createElement('div');
  assert.match(copy(askStack(document, card, 2, 'en', { conflicts: true })), /2 more conflicts wait behind this one/);
  assert.match(copy(askStack(document, document.createElement('div'), 1, 'en', { conflicts: true })), /1 more conflict waits behind this one/);
  assert.match(copy(askStack(document, document.createElement('div'), 2, 'es', { conflicts: true })), /Quedan 2 conflictos más detrás de este/);
  assert.match(copy(askStack(document, document.createElement('div'), 2, 'en')), /2 more asks wait behind this one/);
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /askStack\(document, entry\.node, entries\.length - 1, app\.language, \{ conflicts: /);
});

test('the preset instructions and the Overseer fixed instructions are in the interface language', async () => {
  const { roleDescription, ROLE_DESCRIPTIONS_ES, kitDescription } = await import('../gui/app/role-copy.mjs');
  const { fillSetup, setupModel, renderSetupBlock } = await import('../gui/app/session-setup.mjs');
  const kit = ['blank', 'overseer', 'adjutant', 'overlord', 'executor', 'incubator', 'genesis', 'ux-designer', 'ui-designer', 'writer', 'game-designer', 'security-consultant', 'qa', 'code-reviewer', 'product-manager', 'helper'];
  assert.deepEqual(Object.keys(ROLE_DESCRIPTIONS_ES).sort(), [...kit].sort(), 'every kit role has its Spanish text');
  for (const id of kit) {
    assert.doesNotMatch(ROLE_DESCRIPTIONS_ES[id], SECOND_PERSON, id);
    assert.doesNotMatch(ROLE_DESCRIPTIONS_ES[id], /(?<![\p{L}\p{N}_./\\-])(mind|mente)(?![\p{L}\p{N}_./\\-])/iu, id);
    if (id !== 'blank') {
      const file = await readFile(new URL(`../roles/${id}.md`, import.meta.url), 'utf8');
      assert.equal(file.split(/\r?\n/).find(line => line.startsWith('description: ')).slice(13), kitDescription(id), `${id}: the kit text the Spanish one translates`);
    }
  }
  const templates = kit.filter(id => id !== 'blank').map(id => ({ id, role: id, title: id, description: kitDescription(id), revision: 'r', source: 'kit' }));
  assert.equal(roleDescription('es', templates.find(item => item.id === 'executor')), ROLE_DESCRIPTIONS_ES.executor);
  assert.equal(roleDescription('en', templates.find(item => item.id === 'executor')), kitDescription('executor'));
  assert.equal(roleDescription('es', { id: 'executor', description: 'Our own rules.', source: 'mind' }), 'Our own rules.', 'a changed role file stays as written');
  const clients = [{ id: 'claude', title: 'Claude Code', connected: true, models: [{ id: 'sonnet-5-5', title: 'Sonnet 5.5', efforts: ['low', 'high'], modes: [] }] }];
  const agent = fillSetup(setupModel({ language: 'es' }), { items: [{ id: 'claude', found: true }], clients, templates, clusters: [] });
  assert.equal(agent.instructions, ROLE_DESCRIPTIONS_ES.executor);
  const overseer = fillSetup(setupModel({ kind: 'overseer', language: 'es' }), { items: [{ id: 'claude', found: true }], clients, templates, clusters: [], overseerText: roleDescription('es', templates[0]) });
  // Board change: the card draws no instructions; the model still holds the Overseer's text in the interface language.
  const block = renderSetupBlock(document, overseer, {});
  assert.equal(byAttr(block, 'data-setup-fixed').length, 0);
  assert.equal(overseer.instructions, ROLE_DESCRIPTIONS_ES.overseer);
  const view = await readFile(new URL('../gui/app/session-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /overseerText = roleDescription\(app\.language/);
});

test('Works in, Link another folder: the folder picker, then the chosen folder is linked and chosen', async () => {
  const { linkChosenFolder } = await import('../gui/app/session-view.mjs');
  const steps = [];
  const linked = await linkChosenFolder({ pick: async () => 'C:\\Users\\you\\Web\\shop-2024', link: async folder => { steps.push(['link', folder]); return { id: 'cluster-new' }; },
    choose: cluster => steps.push(['choose', cluster.id]), fallback: () => steps.push(['settings']) });
  assert.equal(linked.state, 'linked');
  assert.deepEqual(steps, [['link', 'C:\\Users\\you\\Web\\shop-2024'], ['choose', 'cluster-new']]);
  steps.length = 0;
  assert.equal((await linkChosenFolder({ pick: async () => null, link: async () => steps.push('link'), choose: () => steps.push('choose') })).state, 'cancelled');
  assert.deepEqual(steps, [], 'a closed picker links nothing');
  assert.equal((await linkChosenFolder({ pick: null, link: async () => {}, choose: () => {}, fallback: () => steps.push('settings') })).state, 'fallback');
  assert.deepEqual(steps, ['settings']);
  const view = await readFile(new URL('../gui/app/session-view.mjs', import.meta.url), 'utf8'), main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(view, /onLinkFolder: \(\) => linkFolder\(app, host, model\)/);
  assert.match(main, /browseFolder === 'function' \? \(\) => host\.browseFolder\(\)/);
  assert.match(main, /createClusterLink\(app\.api, \{ machine, kind, path: folder/);
});

test('the usage limit wait goes to the service, which keeps it', async () => {
  const view = await readFile(new URL('../gui/app/session-view.mjs', import.meta.url), 'utf8');
  assert.match(view, /path: '\/units\/:unitId\/limit-wait'/);
  assert.doesNotMatch(view, /ui\.waits\.set\(unit\.id, setTimeout/, 'no timer in the open app');
  const { stateLineModel } = await import('../gui/app/session-chat.mjs');
  const line = stateLineModel({ kind: 'limit', client: 'codex', resetAt: at(690), waitUntil: at(690) }, { language: 'en', providerName: id => id, now: Date.parse(at(0)), waitingReset: true });
  assert.ok(line, 'the state line shows the wait');
});

test('the counts of the bar menu agree in number in both languages', async () => {
  const { sweepCount } = await sweep();
  const said = (key, count) => ['en', 'es'].map(language => sweepCount(language, key, count));
  assert.deepEqual(said('menuStopped', 1), ['1 stopped', '1 detenida']);
  assert.deepEqual(said('menuStopped', 3), ['3 stopped', '3 detenidas']);
  assert.deepEqual(said('menuWorking', 1), ['1 working', '1 trabajando']);
  assert.deepEqual(said('menuWorking', 4), ['4 working', '4 trabajando']);
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /hint: sweepCount\(app\.language, 'menuWorking', running\)/);
  assert.match(main, /hint: sweepCount\(app\.language, 'menuStopped', waiting\)/);
});
