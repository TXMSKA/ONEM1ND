import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { pickBanner, renderBanner, bannerToast, renderToast } from '../gui/app/notices.mjs';

// P17: the live states the board draws: 4-03b starting, 4-03c answering, 4-03h waiting for another agent (P20's state), 4-03j queued; and
// 11-4, after a restart. For each: the board's words in both languages, the class and order of its elements.
const chat = () => import('../gui/app/session-chat.mjs');
const words = () => import('../gui/app/session-copy.mjs');
const classes = node => String(node.getAttribute?.('class') ?? (typeof node.className === 'string' ? node.className : '')).split(/\s+/).filter(Boolean);
const byClass = (root, name) => nodes(root).filter(node => classes(node).includes(name));
const kids = node => (node.children ?? []).filter(child => child && typeof child === 'object');
const starting = { kind: 'working', phase: 'starting', at: '2026-12-03T09:12:00.000Z', client: 'codex', requestId: 'r1' };

test('4-03b: the start in progress is a plain line with the ring and "Starting OpenAI"; the phone has Stop, the desktop has it in the field', async () => {
  const { stateLineModel, renderStateLine } = await chat();
  for (const [language, line] of [['en', 'Starting OpenAI'], ['es', 'Iniciando OpenAI']]) {
    const model = stateLineModel(starting, { language, providerName: () => 'OpenAI' });
    assert.deepEqual([model.kind, model.plain, model.actions], ['starting', line, []]);
    const node = renderStateLine(document, model, () => {}, { language });
    assert.deepEqual(classes(node), ['ss-state', 'plain', 'starting']);
    assert.equal(node.getAttribute('data-session-state'), 'starting');
    assert.deepEqual(kids(node).map(child => classes(child).join('.')), ['spinner.ss-ring', 'ss-st']);
    assert.equal(copy(byClass(node, 'ss-st')[0]), line);
  }
  const phone = stateLineModel(starting, { providerName: () => 'OpenAI', phone: true });
  assert.deepEqual(phone.actions.map(action => action.id), ['stop-start']);
  const { liveRowText } = await words();
  assert.deepEqual([liveRowText(starting, 'en'), liveRowText(starting, 'es')], ['Starting', 'Iniciando'], 'the row and the card');
});

test('4-03c: the reply being written is the agent\'s bubble with three dots; its row and card say "Answering"', async () => {
  const { renderAnswering } = await chat();
  const { liveRowText } = await words();
  for (const [language, label] of [['en', 'Answering'], ['es', 'Respondiendo']]) {
    const bubble = renderAnswering(document, language, 'Builder');
    assert.deepEqual(classes(bubble), ['bubble', 'ss-answering']);
    assert.equal(bubble.getAttribute('data-own'), 'false');
    assert.deepEqual(kids(bubble).map(child => classes(child)[0]), ['bubble-meta', 'ss-dots-row']);
    assert.equal(copy(byClass(bubble, 'bubble-from')[0]), 'Builder');
    assert.equal(kids(byClass(bubble, 'ss-dots3')[0]).length, 3);
    assert.equal(liveRowText({ kind: 'working', phase: 'answering', at: '2026-12-03T09:13:00.000Z' }, language), label);
  }
  assert.equal(liveRowText({ kind: 'working', phase: 'answering', quiet: true }, 'en'), null, 'a quiet turn keeps its own line');
  assert.equal(liveRowText({ kind: 'working', phase: 'running', command: 'npm test' }, 'en'), null, 'a running turn is not changed');
});

test('4-03h: waiting for another agent is the state P20 built; the row and the card name the agent, P18\'s refusal note stays first', async () => {
  const { liveRowText } = await words();
  const live = { kind: 'waiting-on', waitingOn: 'project:plants:designer', folder: 'C:\\plants', reason: 'writer', why: 'one_writer' };
  assert.deepEqual([liveRowText(live, 'en'), liveRowText(live, 'es')], ['Waiting for Designer', 'Espera a Designer']);
  const list = await import('../gui/app/conversation-list.mjs');
  const text = await readText('../gui/app/conversation-list.mjs');
  assert.ok(text.indexOf("row.chat?.refusal ? listText(language, 'notConnected'") > 0 && text.indexOf("row.chat?.refusal ? listText(language, 'notConnected'") < text.indexOf('liveRowText(row.live, language'), 'the note comes before the live text');
  assert.ok(list);
});

test('4-03j: a message sent while the agent works reads "Queued"; once the turn ended, read or not yet started it reads as before', async () => {
  const { queuedBehindTurn, sentLineState } = await import('../gui/app/chats.mjs');
  const live = { kind: 'working', at: '2026-12-03T09:12:00.000Z', client: 'codex', sessionId: 's' };
  const sent = at => ({ id: 'm', timestamp: at, delivery: { state: 'delivered', deliveredAt: at, readAt: null } });
  assert.equal(queuedBehindTurn(sent('2026-12-03T09:14:00.000Z'), live), true);
  assert.deepEqual(sentLineState(sent('2026-12-03T09:14:00.000Z'), { queued: true }), { key: 'queuedReceipt', at: null });
  assert.equal(queuedBehindTurn(sent('2026-12-03T09:11:00.000Z'), live), false, 'the message that opened the turn');
  assert.equal(queuedBehindTurn(sent('2026-12-03T09:14:00.000Z'), { ...live, kind: 'ready' }), false, 'the agent is idle');
  assert.equal(queuedBehindTurn(sent('2026-12-03T09:14:00.000Z'), { ...live, phase: 'starting' }), false, 'the program is not up yet');
  assert.equal(queuedBehindTurn({ ...sent('2026-12-03T09:14:00.000Z'), delivery: { state: 'read', readAt: '2026-12-03T09:15:00.000Z' } }, live), false);
  assert.equal(queuedBehindTurn({ ...sent('2026-12-03T09:14:00.000Z'), pending: true }, live), false);
  assert.equal(sentLineState(sent('2026-12-03T09:14:00.000Z')).key, 'deliveredReceipt');
  const main = await readText('../gui/app/main.mjs');
  assert.match(main, /queuedReceipt: \["Queued", "En cola"\]/);
  assert.match(main, /sentLineState\(message, \{ queued: queuedBehindTurn\(message, sessionUnit\?\.live\) \}\)/);
  // The field of a running turn: Stop is Send, Enter queues, Esc stops (built for 4-14b); while a program starts, Stop cancels its request.
  const chip = await readText('../gui/app/model-chip.mjs');
  // While the agent waits for another agent, Stop calls the wait off before anything else (G2; the calls are tested at 4-03h below).
  assert.match(chip, /requestId \? cancelSessionRequest\(ctx\.api, requestId\)\s*: waitingOnAgent\(ctx\.unit\) \? \(openId \? stopSession\(ctx\.api, openId\) : callOffWaiting\(ctx\.api, ctx\.unit\.id\)\)\s*: sessionId \? stopSession\(ctx\.api, sessionId\)/);
  assert.match(chip, /event\.key === 'Escape' && !pointerAway\(ctx\.document, input\)\) \{ event\.preventDefault\?\.\(\); stop\(\)/);
});

test('11-4: the line names the command the restart cut, the banner lists the agents with Resume all and closes', async () => {
  const { bannerConditions } = await import('../gui/app/main.mjs');
  const stopped = { kind: 'stopped', client: 'codex', cut: { kind: 'command', what: 'npm test' } };
  const { stateLineModel, renderStateLine } = await chat();
  for (const [language, line] of [['en', 'Cut off by the restart during npm test'], ['es', 'Interrumpido por el reinicio durante npm test']]) {
    const node = renderStateLine(document, stateLineModel(stopped, { language }), () => {}, { language });
    assert.deepEqual(classes(node), ['ss-state', 'plain', 'cutoff']);
    assert.deepEqual(kids(node).map(child => classes(child).join('.')), ['ss-ic', 'ss-st'], 'the stop mark and the words, no button');
    assert.equal(copy(byClass(node, 'ss-st')[0]), line);
  }
  const units = new Map([['project:plants:builder', { id: 'project:plants:builder' }], ['project:plants:reviewer', { id: 'project:plants:reviewer' }]]);
  for (const [language, title, detail, label] of [['en', 'The service restarted.', '2 agents cut off: Builder, Reviewer.', 'Resume all'], ['es', 'El servicio se reinició.', '2 agentes interrumpidos: Builder, Reviewer.', 'Reanudar todo']]) {
    const record = { by: 'restart', stoppedAt: '2026-12-03T09:14:00.000Z', resumedAt: null, sessions: [
      { unitId: 'project:plants:builder', by: 'restart', state: 'stopped', cut: { kind: 'command', what: 'npm test' } }, { unitId: 'project:plants:reviewer', by: 'restart', state: 'stopped', cut: { kind: 'reply' } }] };
    const app = { language, layout: 'desktop', store: { stream: { state: 'open' }, indexes: { units } }, stopAll: record, restartSeen: true, renders: 0, root: { ownerDocument: document } };
    const banner = pickBanner(bannerConditions(app));
    assert.deepEqual([banner.kind, banner.tone, banner.icon, banner.title, banner.detail], ['restart', 'error', 'alert', title, detail]);
    assert.deepEqual(banner.actions.map(action => [action.id, action.primary, action.label]), [['resume-all-restart', true, label]]);
    const toast = renderToast(document, bannerToast(banner), { language });
    assert.deepEqual(byClass(toast, 'nb-act').map(node => copy(node)), [label]);
    assert.equal(byClass(toast, 'nb-x').length, 1, 'the banner has the close of the frame');
    assert.ok(renderBanner(document, banner));
    // Closing it keeps it away for this restart, not for the next.
    app.restartBannerClosed = record.stoppedAt;
    assert.equal(bannerConditions(app).restart, undefined);
    app.restartBannerClosed = null;
    app.stopAll = { ...record, sessions: record.sessions.slice(0, 1) };
    assert.equal(bannerConditions(app).restart.detail, language === 'en' ? '1 agent cut off: Builder.' : '1 agente interrumpido: Builder.');
    app.stopAll = { ...record, resumedAt: '2026-12-03T09:20:00.000Z' };
    assert.equal(bannerConditions(app).restart, undefined, 'resumed: it leaves');
    app.stopAll = { ...record, by: 'person' };
    assert.equal(bannerConditions(app).restart, undefined, 'a Stop all of the person is not a restart');
    app.stopAll = record; app.restartSeen = false;
    assert.equal(bannerConditions(app).restart, undefined, 'a window opened after the app was closed has no banner (11-4b)');
    app.restartSeen = true; app.layout = 'phone';
    assert.equal(bannerConditions(app).restart, undefined, 'the phone has no Resume all');
  }
});

test('4-03d, 4-03e, 4-03j: the folded line says the step that runs, "3 steps" from the second, the row and the card say the step', async () => {
  const { stepText, liveRowText } = await words();
  const { renderLiveFold } = await chat();
  const edit = { kind: 'edit', name: 'app.js' }, run = { kind: 'run', name: 'npm test' };
  assert.deepEqual([stepText('en', edit), stepText('es', edit)], ['Editing app.js', 'Editando app.js']);
  assert.deepEqual([stepText('en', run), stepText('es', run)], ['Running npm test', 'Ejecutando npm test']);
  assert.deepEqual([stepText('en', { kind: 'read', name: 'plants.json' }), stepText('es', { kind: 'read', name: 'plants.json' })], ['Reading plants.json', 'Leyendo plants.json']);
  assert.deepEqual([stepText('en', { kind: 'search', name: '' }), stepText('es', { kind: 'search', name: '' })], ['Searching', 'Buscando']);
  assert.equal(stepText('en', { kind: 'other', name: 'WebFetch' }), 'WebFetch', 'any other tool says its own name');
  assert.equal(stepText('en', { kind: 'edit', name: '' }), 'Editing', 'a step with no file says only what it does');
  for (const [language, words, count] of [['en', 'Editing app.js', '3 steps'], ['es', 'Editando app.js', '3 pasos']]) {
    const fold = renderLiveFold(document, language, { step: edit, steps: 3 });
    const line = kids(fold)[0];
    assert.deepEqual(kids(line).map(node => classes(node).includes('ss-spin') ? 'spin' : classes(node)[0]), ['spin', 'ss-fold-t', 'ss-time'], 'the ring, the words, the steps; no dots');
    assert.equal(copy(byClass(fold, 'ss-fold-t')[0]), words); assert.equal(copy(byClass(fold, 'ss-time')[0]), count);
    assert.equal(byClass(renderLiveFold(document, language, { step: edit, steps: 1 }), 'ss-time').length, 0, 'one step says no count');
    assert.equal(liveRowText({ kind: 'working', phase: 'running', step: edit, steps: 3 }, language), words, 'the row and the card');
  }
  const running = renderLiveFold(document, 'en', { step: run, steps: 1, elapsed: 252000 });
  assert.deepEqual(kids(running).map(node => classes(node).join('.')), ['ss-fold.ss-now', 'ss-line.ss-elapsed'], '4-03e: the step, then the time under it');
  assert.equal(copy(byClass(running, 'ss-fold-t')[0]), 'Running npm test');
  assert.equal(copy(byClass(renderLiveFold(document, 'en', {}), 'ss-fold-t')[0]), 'Thinking', 'no step: as before');
  assert.equal(liveRowText({ kind: 'working', phase: 'thinking' }, 'en'), null);
});

test('11-4 banner: up to three names in full, more than three "and N more" (en and es)', async () => {
  const { bannerConditions } = await import('../gui/app/main.mjs');
  const ids = ['designer', 'builder', 'reviewer', 'cashier', 'tester', 'editor', 'seo', 'planner', 'seeds', 'accountant', 'sender', 'web'];
  const units = new Map(ids.map(id => [`project:plants:${id}`, { id: `project:plants:${id}` }]));
  const detail = (language, count) => {
    const sessions = ids.slice(0, count).map(id => ({ unitId: `project:plants:${id}`, by: 'restart', state: 'stopped', cut: { kind: 'safe' } }));
    const app = { language, layout: 'desktop', restartSeen: true, store: { stream: { state: 'open' }, indexes: { units } }, stopAll: { by: 'restart', stoppedAt: '2026-12-03T09:14:00.000Z', resumedAt: null, sessions }, root: { ownerDocument: document } };
    return bannerConditions(app).restart.detail;
  };
  assert.deepEqual([1, 3, 4, 12].map(count => detail('en', count)), ['1 agent cut off: Designer.', '3 agents cut off: Designer, Builder, Reviewer.', '4 agents cut off: Designer, Builder, Reviewer and 1 more.', '12 agents cut off: Designer, Builder, Reviewer and 9 more.']);
  assert.deepEqual([1, 3, 12].map(count => detail('es', count)), ['1 agente interrumpido: Designer.', '3 agentes interrumpidos: Designer, Builder, Reviewer.', '12 agentes interrumpidos: Designer, Builder, Reviewer y 9 más.']);
});

test('4-03j: Esc stops the run of the chat the pointer is over, as its own Stop does; it does nothing over no chat or from a text field of another chat', async () => {
  const { stopChatUnderPointer } = await import('../gui/app/main.mjs');
  const calls = [];
  const stop = { disabled: false, click: () => calls.push('stop') };
  const panel = (name, button) => ({ name, contains: node => node === name + '-field', querySelector: selector => selector === '[data-action="stop"]' ? button : null });
  const mine = panel('a', stop), other = panel('b', { disabled: false, click: () => calls.push('other') });
  const fake = (under, active, at = { x: 5, y: 5 }) => ({ pointerAt: at, root: { ownerDocument: { activeElement: active, elementFromPoint: () => under ? { closest: selector => selector === '[data-conversation-panel]' ? under : null } : null } } });
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  assert.equal(stopChatUnderPointer(fake(mine, null), event), true); assert.deepEqual(calls, ['stop']); assert.equal(event.prevented, true);
  assert.equal(stopChatUnderPointer(fake(null, null), { preventDefault() {} }), false, 'over no chat: nothing');
  assert.equal(stopChatUnderPointer({ ...fake(mine, null), pointerAt: null }, { preventDefault() {} }), false, 'no pointer seen yet: nothing');
  const field = { tagName: 'TEXTAREA', closest: selector => selector === '[data-conversation-panel]' ? other : null };
  assert.equal(stopChatUnderPointer(fake(mine, field), { preventDefault() {} }), false, 'the focus is in the text field of another chat');
  const search = { tagName: 'INPUT', closest: () => null };
  assert.equal(stopChatUnderPointer(fake(mine, search), { preventDefault() {} }), true, 'a field that is no chat\'s does not hold it back');
  assert.equal(stopChatUnderPointer(fake(panel('c', null), null), { preventDefault() {} }), false, 'a chat that does not run has no Stop');
  assert.equal(stopChatUnderPointer(fake(panel('d', { disabled: true, click: () => calls.push('disabled') }), null), { preventDefault() {} }), false);
  assert.deepEqual(calls, ['stop', 'stop'], 'only the chat under the pointer stopped');
  const main = await readText('../gui/app/main.mjs');
  assert.match(main, /else \{ stopChatUnderPointer\(app, event\); return; \}/, 'after a menu, a popover, a dialog or a panel has been closed');
  assert.match(main, /addEventListener\?\.\("pointermove"/);
});

test('own bubble and the bar menu are the frames\': 24 px in, 8 by 16 padding, the check 8 px from its words; the bar menu 252 px wide', async () => {
  const main = await readText('../gui/app/main.mjs');
  assert.match(main, /padding: "0 0 0 24px", gap: "4px"/);
  assert.match(main, /color: "var\(--me-text\)", padding: "8px 16px", borderRadius: "16px 16px 4px 16px"/);
  assert.match(main, /margin-right:8px/);
  assert.match(main, /fixedWidth: 252/);
  const { openContextMenu } = await import('../gui/app/hierarchy.mjs');
  const styled = { ...document, body: { append() {} }, createElement(tag) { const node = document.createElement(tag); node.style ??= {}; return node; } };
  const opened = openContextMenu(styled, { x: 10, y: 10, items: [{ id: 'a', label: 'A' }], label: 'More', fixedWidth: 252 });
  assert.equal(opened.menu.style.width, '252px');
});

async function readText(relative) {
  const { readFile } = await import('node:fs/promises');
  return readFile(new URL(relative, import.meta.url), 'utf8');
}

// QA B 7: the field's own Esc and the window's Esc agree: the chat under the pointer, nothing over the Map, nothing from another chat's field.
test("the field's Esc stops its chat only while the pointer is over that chat or has not been seen", async () => {
  const { pointerAway, watchPointer } = await import('../gui/app/model-chip.mjs');
  const panelA = { id: 'a' }, panelB = { id: 'b' };
  const field = panel => ({ closest: selector => selector === '[data-conversation-panel]' ? panel : null });
  // A document that tells what lies under the pointer; the tracker is fed as the window does, by pointermove.
  const page = () => { const listeners = {}; const doc = { under: null, addEventListener: (name, action) => { listeners[name] = action; }, elementFromPoint: () => doc.under, move: () => listeners.pointermove({ clientX: 5, clientY: 5 }) };
    return doc; };
  const over = panel => ({ closest: selector => selector === '[data-conversation-panel]' ? panel : null });
  const doc = page(); watchPointer(doc);
  assert.equal(pointerAway(doc, field(panelA)), false, 'the pointer was not seen: the field stops');
  doc.under = over(panelA); doc.move();
  assert.equal(pointerAway(doc, field(panelA)), false, 'over its own chat: it stops');
  doc.under = over(panelB); doc.move();
  assert.equal(pointerAway(doc, field(panelA)), true, 'over another chat: it does not');
  doc.under = over(null); doc.move();
  assert.equal(pointerAway(doc, field(panelA)), true, 'over the Map: it does not');
  assert.equal(pointerAway(doc, field(null)), false, 'a field outside any chat panel (the phone) is never held back');
  const model = await readText('../gui/app/model-chip.mjs');
  assert.ok(model.includes("event.key === 'Escape' && !pointerAway(ctx.document, input)"), 'the field asks before it stops');
  assert.ok(model.includes('watchPointer(ctx.document)'));
  // The window's Esc then leaves it alone too: the focus is in a field of another chat, or the pointer is over the Map.
  const { stopChatUnderPointer } = await import('../gui/app/main.mjs');
  const calls = [];
  const stop = { disabled: false, click: () => calls.push('stop') };
  const mine = { contains: node => node === 'mine', querySelector: () => stop };
  const app = (under, active) => ({ pointerAt: { x: 1, y: 1 }, root: { ownerDocument: { activeElement: active, elementFromPoint: () => under } } });
  const focused = { tagName: 'TEXTAREA', closest: () => mine };
  assert.equal(stopChatUnderPointer(app(over(null), focused), { preventDefault() {} }), false, 'focus in a chat field, pointer over the Map: nothing');
  assert.deepEqual(calls, []);
}); 

test('4-03h: while the agent waits for another agent the field is the running field: Queue a message, and Stop (en and es)', async () => {
  const { isRunning } = await import('../gui/app/model-chip.mjs');
  assert.equal(isRunning({ live: { kind: 'waiting-on', waitingOn: 'project:plants:designer' } }, null), true);
  assert.equal(isRunning({ live: { kind: 'ready' } }, null), false);
  assert.equal(isRunning({ live: { kind: 'waiting', detail: 'approval' } }, null), false, 'waiting for the person is not a run');
  const { createHistoryFixture, createPage } = await import('./history-contract-fixture.mjs');
  const { applyFinal } = await import('../gui/app/final-hooks.mjs');
  const { resetModelChip, closeModelPopover } = await import('../gui/app/model-chip.mjs');
  const { element } = await import('../gui/app/components.mjs');
  for (const [language, placeholder] of [['en', 'Queue a message...'], ['es', 'Encolar un mensaje...']]) {
    resetModelChip(); closeModelPopover();
    const fixture = createHistoryFixture({ started: true }), { document: page } = createPage({ language });
    const unit = { ...fixture.state.unit, status: 'idle', live: { kind: 'waiting-on', waitingOn: 'project:plants:designer', folder: 'C:\plants', reason: 'writer' } };
    const field = element(page, 'label', { class: 'field composer-field' }, element(page, 'div', { class: 'composer-row' }, element(page, 'button', { type: 'button', class: 'composer-attach' }), element(page, 'input', { class: 'composer', placeholder: 'Message Builder...' }), element(page, 'button', { type: 'button', class: 'composer-send' })));
    applyFinal('composer', field, { document: page, language, api: fixture.api(), unit, chat: fixture.state.chat, session: null, rerender() {} });
    const row = kids(field).find(node => classes(node).includes('composer-row'));
    assert.equal(kids(row).some(node => node.getAttribute?.('data-action') === 'stop'), true, 'Stop is drawn');
    assert.equal(kids(row).find(node => classes(node).includes('composer')).getAttribute('placeholder'), placeholder);
    assert.equal(kids(row).at(-1).getAttribute('data-action'), 'stop', 'Stop takes the place of Send');
  }
});

test('4-03h: Stop in the field while the agent waits for another agent calls the wait off, and Stop waiting is another call', async () => {
  const { callOffWaiting } = await import('../gui/app/actions.mjs');
  const { createApi } = await import('../gui/app/api.mjs');
  const calls = [];
  const api = createApi({ location: { origin: 'http://fixture.invalid' }, fetch: async (url, options) => {
    calls.push([options.method, new URL(url).pathname, options.body && JSON.parse(options.body)]);
    return Response.json({ contract: 'hivem1nd-gui-v3', meta: { requestId: 'x', readAt: new Date(0).toISOString(), eventCursor: '1', sync: 'local' }, data: { calledOff: 1 } });
  } });
  api.token = 'fixture';
  const done = await callOffWaiting(api, 'project:plants:designer');
  assert.deepEqual(calls, [['POST', '/api/v1/units/project%3Aplants%3Adesigner/call-off-waiting', {}]]);
  assert.equal(done.data.calledOff, 1);
  // The line's own button is the other call (session-view.mjs): the message goes on now.
  const view = await readText('../gui/app/session-view.mjs');
  assert.ok(view.includes("path: '/units/:unitId/stop-waiting'"));
  assert.ok(!view.includes('call-off-waiting'), 'the line keeps its meaning');
});

// G2 (QA2-B F1, F2): Stop in the field while the agent waits for another agent calls the wait off whatever sessions it had. An earlier session that
// is stopped is never sent a Stop (after a restart every agent that ran has one); an open session is stopped, and the service calls the wait off first.
test('4-03h: Stop while waiting calls the wait off with no session or a stopped one, and stops an open session (the service then calls the wait off)', async () => {
  const { createHistoryFixture, createPage } = await import('./history-contract-fixture.mjs');
  const { applyFinal } = await import('../gui/app/final-hooks.mjs');
  const { resetModelChip, closeModelPopover } = await import('../gui/app/model-chip.mjs');
  const { element } = await import('../gui/app/components.mjs');
  const { createApi } = await import('../gui/app/api.mjs');
  const cases = [
    ['no session', null, '/call-off-waiting'],
    ['an earlier session, stopped', { id: 'old-session', state: 'stopped', endedAt: '2026-12-04T09:00:00.000Z' }, '/call-off-waiting'],
    ['its session open', { id: 'open-session', state: 'idle' }, '/api/v1/sessions/open-session/stop'],
  ];
  for (const [label, session, expected] of cases) {
    resetModelChip(); closeModelPopover();
    const fixture = createHistoryFixture({ started: true }), { document: page } = createPage({ language: 'en' });
    const calls = [];
    const api = createApi({ location: { origin: 'http://fixture.invalid' }, fetch: async (url, options) => {
      calls.push(`${options.method} ${new URL(url).pathname}`);
      return Response.json({ contract: 'hivem1nd-gui-v3', meta: { requestId: 'x', readAt: new Date(0).toISOString(), eventCursor: '1', sync: 'local' }, data: {} });
    } });
    api.token = 'fixture';
    const unit = { ...fixture.state.unit, status: 'idle', live: { kind: 'waiting-on', waitingOn: 'project:plants:designer', folder: 'C:\plants', reason: 'writer' } };
    const field = element(page, 'label', { class: 'field composer-field' }, element(page, 'div', { class: 'composer-row' }, element(page, 'button', { type: 'button', class: 'composer-attach' }), element(page, 'input', { class: 'composer', placeholder: 'Message Builder...' }), element(page, 'button', { type: 'button', class: 'composer-send' })));
    let rerendered = 0;
    applyFinal('composer', field, { document: page, language: 'en', api, unit, chat: fixture.state.chat, session: session ? { ...session, unitId: unit.id } : null, rerender() { rerendered += 1; } });
    const row = kids(field).find(node => classes(node).includes('composer-row'));
    const stop = kids(row).find(node => node.getAttribute?.('data-action') === 'stop');
    assert.ok(stop, `${label}: Stop is drawn`);
    for (const listener of stop.listeners?.get?.('click') ?? []) await listener({ preventDefault() {}, stopPropagation() {}, currentTarget: stop, target: stop });
    for (let i = 0; i < 50 && !rerendered; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
    const posts = calls.filter(call => call.startsWith('POST '));
    assert.equal(posts.length, 1, `${label}: one call, got ${posts.join(', ')}`);
    assert.ok(posts[0].endsWith(expected), `${label}: expected ${expected}, got ${posts[0]}`);
    assert.ok(!posts.some(call => call.includes('/old-session/')), `${label}: a stopped session is never sent a Stop`);
  }
});
