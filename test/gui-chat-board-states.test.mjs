import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { element } from '../gui/app/components.mjs';
import { applyFinal } from '../gui/app/final-hooks.mjs';
import { createHistoryFixture, createPage } from './history-contract-fixture.mjs';
import '../gui/app/history-view.mjs';
import { closeModelPopover, resetModelChip } from '../gui/app/model-chip.mjs';

// Package P14: the conversation and group chat screens the earlier packages did not compare (board 4-03, 4-04, 4-06, 4-09, 4-10, 7-3, 7-4,
// 11-3, 12-4). For each converted frame: the board's words in both languages, and the class and order of its elements.
const chat = () => import('../gui/app/session-chat.mjs');
const view = () => import('../gui/app/session-view.mjs');
const work = () => import('../gui/app/session-work.mjs');
const rooms = () => import('../gui/app/room-view.mjs');
const asks = () => import('../gui/app/ask-card.mjs');
const devices = () => import('../gui/app/devices-view.mjs');
const classes = node => String(node.getAttribute?.('class') ?? (typeof node.className === 'string' ? node.className : '')).split(/\s+/).filter(Boolean);
const styled = { ...document, createElement(tag) { const node = document.createElement(tag); node.style = {}; return node; } };
const byClass = (root, name) => nodes(root).filter(node => classes(node).includes(name));
const kids = node => (node.children ?? []).filter(child => child && typeof child === 'object');
const shape = node => kids(node).map(child => classes(child).join('.') || child.tagName?.toLowerCase());
const local = (day, hour, minute) => new Date(2026, 11, day, hour, minute, 0).toISOString();

test('4-03d, 4-03e: the running line is a fold with a spinner and the words; the time the turn has run is a plain line under it (board "4 min 12 s")', async () => {
  const { elapsedText, renderLiveFold } = await chat();
  assert.equal(elapsedText('en', 252000), '4 min 12 s'); assert.equal(elapsedText('es', 252000), '4 min 12 s');
  assert.equal(elapsedText('en', 300000), '5 min'); assert.equal(elapsedText('en', 40000), '', 'under a minute nothing is said');
  for (const [language, words] of [['en', 'Thinking'], ['es', 'Pensando']]) {
    const fold = renderLiveFold(document, language, { elapsed: 252000 });
    assert.deepEqual(classes(fold), ['ss-turn', 'ss-now']);
    const line = kids(fold)[0];
    assert.deepEqual(classes(line), ['ss-fold', 'ss-now']);
    assert.deepEqual(kids(line).map(node => classes(node).includes('ss-spin') ? 'spin' : classes(node)[0]), ['spin', 'ss-fold-t', 'ss-dots']);
    assert.deepEqual(kids(fold).map(node => classes(node).join('.')), ['ss-fold.ss-now', 'ss-line.ss-elapsed'], 'the fold, then the time under it');
    assert.equal(copy(byClass(fold, 'ss-fold-t')[0]), words); assert.equal(copy(byClass(fold, 'ss-elapsed')[0]), '4 min 12 s');
  }
  assert.equal(byClass(renderLiveFold(document, 'en', { elapsed: 10000 }), 'ss-elapsed').length, 0, 'no time under a minute');
});

test('4-03f, 4-03g: waiting for you and waiting for the limit are one plain line, a mark and the words', async () => {
  const { renderStateLine, stateLineModel } = await chat();
  const name = id => ({ codex: 'OpenAI' })[id] ?? id;
  const now = Date.parse(local(2, 9, 30));
  const waiting = language => stateLineModel({ kind: 'waiting', at: local(2, 9, 20), client: 'codex', title: 'Run the build' }, { language, providerName: name, now });
  assert.equal(waiting('en').plain, 'Waiting for you'); assert.equal(waiting('es').plain, 'Espera respuesta');
  const pressed = [];
  const line = renderStateLine(document, waiting('en'), action => pressed.push(action.id));
  assert.equal(String(line.tagName).toLowerCase(), 'button'); assert.deepEqual(classes(line), ['ss-state', 'plain', 'waiting']);
  assert.deepEqual(kids(line).map(node => classes(node).join('.')), ['o-mark.waiting', 'ss-st']);
  assert.equal(copy(line), 'Waiting for you'); assert.equal(byClass(line, 'o-btn').length, 0, 'no bubble button');
  line.listeners.click(); assert.deepEqual(pressed, ['go-to-ask'], 'the line still goes to the ask above it');
  const limit = language => stateLineModel({ kind: 'limit', client: 'codex', at: local(2, 9, 20), resetAt: local(2, 14, 0), waitUntil: local(2, 14, 0) }, { language, providerName: name, now, waitingReset: true });
  assert.equal(limit('en').plain, 'Waiting for the OpenAI limit, resets 14:00'); assert.equal(limit('es').plain, 'Espera el límite de OpenAI hasta las 14:00');
  const wait = renderStateLine(document, limit('en'), () => {});
  assert.equal(String(wait.tagName).toLowerCase(), 'div'); assert.deepEqual(classes(wait), ['ss-state', 'plain', 'limitwait']);
  assert.deepEqual(kids(wait).map(node => String(node.tagName).toLowerCase() === 'svg' ? 'icon' : classes(node).join('.')), ['icon', 'ss-st']);
  assert.equal(copy(wait), 'Waiting for the OpenAI limit, resets 14:00');
  // the other states keep their bubble
  const stopped = renderStateLine(document, stateLineModel({ kind: 'stopped', at: local(2, 9, 20) }, { language: 'en', providerName: name, now }), () => {});
  assert.equal(classes(stopped).includes('plain'), false);
});

test('4-04b: the folded process is one row (changes first, then commands, the time at the right); open, it lists files, then commands', async () => {
  const { renderTurnFold, turnLine } = await chat();
  const turn = { id: 't', ms: 300000, effort: 'high', effortMode: 'manual', thought: 'Reading the list.',
    tools: [{ command: 'npm test', ms: 11000, ok: true }, { command: 'npm run build', ms: 8000, ok: true }],
    files: [{ path: 'src/app.js', added: 42, removed: 3 }, { path: 'src/watering.js', added: 58, removed: 0 }, { path: 'src/home.css', added: 11, removed: 2 }] };
  assert.equal(turnLine(turn, 'en'), 'Changed 3 files, ran 2 commands'); assert.equal(turnLine(turn, 'es'), 'Cambió 3 archivos, ejecutó 2 comandos');
  assert.equal(turnLine({ tools: [{ command: 'x' }] }, 'en'), 'Ran 1 command'); assert.equal(turnLine({ files: [{ path: 'a', added: 1, removed: 0 }] }, 'es'), 'Cambió 1 archivo');
  const closed = renderTurnFold(document, turn, { language: 'en' });
  const row = kids(closed)[0];
  assert.deepEqual(kids(row).map(node => classes(node)[0]), ['icon', 'ss-fold-t', 'ss-eff', 'ss-time'].map((name, index) => index === 0 ? classes(kids(row)[0])[0] : name), 'chevron, words, effort, time');
  assert.equal(copy(byClass(row, 'ss-time')[0]), '5 min'); assert.equal(byClass(closed, 'ss-proc').length, 0);
  for (const [language, files, commands] of [['en', 'Files changed', 'Commands'], ['es', 'Archivos cambiados', 'Comandos']]) {
    const open = renderTurnFold(document, turn, { language, open: true });
    const sections = byClass(open, 'ss-sec');
    assert.deepEqual(sections.map(node => classes(node).includes('ss-think') ? 'thinking' : node.attributes['data-turn-files'] ? 'files' : node.attributes['data-turn-tools'] ? 'commands' : 'link'), ['files', 'commands', 'thinking', 'link']);
    assert.equal(copy(byClass(sections[0], 'ss-pt')[0]), `${files}\n3`); assert.equal(copy(byClass(sections[1], 'ss-pt')[0]), `${commands}\n2`);
    assert.deepEqual(byClass(sections[0], 'ss-pr').length, 3); assert.deepEqual(byClass(sections[1], 'ss-pr').length, 2);
  }
  assert.doesNotMatch(copy(renderTurnFold(document, turn, { language: 'en', open: true })), /−0/, 'a file with nothing removed shows only its additions');
});

test('4-06a: a day line stands before the first message of each day when the conversation has more than one', async () => {
  const { dayLabel } = await view();
  const now = Date.parse(local(2, 12, 0));
  assert.equal(dayLabel('en', local(1, 9, 12), now), 'Yesterday'); assert.equal(dayLabel('en', local(2, 10, 2), now), 'Today');
  assert.equal(dayLabel('es', local(1, 9, 12), now), 'Ayer'); assert.equal(dayLabel('es', local(2, 10, 2), now), 'Hoy');
  assert.match(dayLabel('en', local(-20, 9, 0), now), /^\d{1,2} \w{3}/, 'older days name the date');
  const { renderDayLine } = await chat();
  const line = renderDayLine(document, 'Today');
  assert.deepEqual(classes(line), ['hv-date']); assert.equal(line.attributes.role, 'separator'); assert.equal(copy(line), 'Today');
});

test('4-06a, 4-06b: the conversation puts a day line before each day and the new-session line where a session starts', async () => {
  const { appendSessions } = await view();
  const now = Date.parse(local(2, 12, 0));
  const messages = [{ id: 'm1', timestamp: local(1, 9, 12) }, { id: 'm2', timestamp: local(1, 9, 18) }, { id: 'm3', timestamp: local(2, 10, 2) }, { id: 'm4', timestamp: local(2, 10, 4) }];
  const unit = { id: 'project:shop:a', runsIn: { client: 'codex' } };
  const run = (id, at, machine, extra = {}) => ({ id, unitId: unit.id, client: 'codex', registeredAt: at, state: 'registered', machine, setup: { provider: 'codex', model: 'gpt-5', effort: 'high', effortMode: 'manual', ...extra } });
  for (const [language, labels] of [['en', ['Yesterday', 'Today']], ['es', ['Ayer', 'Hoy']]]) {
    const app = { language, layout: 'phone', mode: 'map', disposed: false, api: { now: () => now }, startAgents: { items: [], connectedClients: [] }, inspectorData: null,
      store: { view: { sessions: [run('s1', local(1, 9, 5), 'LAPTOP'), run('s2', local(2, 10, 0), 'DESKTOP')], machines: [] }, indexes: { groups: new Map(), units: new Map(), tasks: new Map() } }, root: { ownerDocument: document, querySelector: () => null } };
    const transcript = element(document, 'div', { class: 'transcript' });
    appendSessions(app, { machine: () => 'DESKTOP', render() {}, unitName: () => '', openWork() {} }, { unit, transcript, messages, appendMessage: message => transcript.append(element(document, 'article', { 'data-message': message.id })) });
    const order = kids(transcript).map(node => classes(node).includes('hv-date') ? `day:${copy(node)}` : classes(node).includes('ss-line') ? `line:${copy(node)}` : node.attributes?.['data-message'] ?? (classes(node).includes('ss-sum') ? 'summary' : classes(node)[0]));
    const day = labels, newOn = language === 'en' ? 'line:New session on DESKTOP' : 'line:Sesión nueva en DESKTOP';
    assert.deepEqual(order.filter(item => !/^(summary|ss-)/.test(item) || item.startsWith('line:')), [`day:${day[0]}`, 'm1', 'm2', `day:${day[1]}`, newOn, 'm3', 'm4'].filter(item => item !== undefined), language);
  }
  // one day: no day line
  const one = { language: 'en', layout: 'phone', mode: 'map', disposed: false, api: { now: () => now }, startAgents: { items: [], connectedClients: [] }, inspectorData: null,
    store: { view: { sessions: [], machines: [] }, indexes: { groups: new Map(), units: new Map(), tasks: new Map() } }, root: { ownerDocument: document, querySelector: () => null } };
  const transcript = element(document, 'div', { class: 'transcript' });
  appendSessions(one, { machine: () => 'DESKTOP', render() {}, unitName: () => '', openWork() {} }, { unit, transcript, messages: messages.slice(2), appendMessage: message => transcript.append(element(document, 'article', { 'data-message': message.id })) });
  assert.equal(byClass(transcript, 'hv-date').length, 0);
});

test('4-06b, 11-3b: a new session is one plain line, an info mark and the words; on another computer it says which', async () => {
  const { renderFresh, sessionTimeline } = await chat();
  for (const [language, plain, on] of [['en', 'New session', 'New session on DESKTOP'], ['es', 'Sesión nueva', 'Sesión nueva en DESKTOP']]) {
    const fresh = renderFresh(document, { ordinal: 2 }, language);
    assert.deepEqual(classes(fresh), ['ss-line']); assert.deepEqual(kids(fresh).map(node => String(node.tagName).toLowerCase()), ['svg', 'span']); assert.equal(copy(fresh), plain);
    assert.equal(copy(renderFresh(document, { ordinal: 2 }, language, 'startedOn', { machine: 'DESKTOP' })), on);
  }
  const timeline = sessionTimeline({ sessions: [{ ordinal: 1, startedAt: local(1, 9, 5), runs: [{ id: 'r1', machine: 'LAPTOP', registeredAt: local(1, 9, 5) }, { id: 'r2', machine: 'DESKTOP', registeredAt: local(2, 14, 0) }] }],
    messages: [{ id: 'm1', timestamp: local(1, 9, 12) }, { id: 'm2', timestamp: local(2, 14, 6) }], turns: [] });
  assert.deepEqual(timeline.map(entry => entry.type === 'fresh' ? `fresh:${entry.note}:${entry.machine}` : entry.type), ['session', 'message', 'fresh:startedOn:DESKTOP', 'message']);
});

test('4-10a, 4-10b: the context meter is one row, a gauge, "Context 34%" and the bar', async () => {
  const { createSessionView, renderContext } = await work();
  for (const [language, words] of [['en', 'Context 34%'], ['es', 'Contexto 34%']]) {
    const view = createSessionView({ id: 'session' });
    view.context = { generationId: 'g', revision: 'r', percent: 34, estimated: false, dismissed: false };
    const root = renderContext(styled, view, language, () => {});
    assert.deepEqual(kids(root).map(node => classes(node)[0]), ['context-label', 'context-bar']);
    assert.deepEqual(kids(kids(root)[0]).map(node => classes(node).join('.')), ['icon.ctx-gauge', 'ctx-words']);
    assert.equal(copy(byClass(root, 'ctx-words')[0]), words);
  }
  const high = createSessionView({ id: 'session' });
  high.context = { generationId: 'g', revision: 'r', percent: 86, estimated: false, dismissed: false };
  const row = renderContext(styled, high, 'en', () => {});
  assert.equal(copy(byClass(row, 'ctx-words')[0]), 'Context 86%'); assert.equal(classes(byClass(row, 'context-bar')[0]).includes('is-full'), true);
  assert.deepEqual(byClass(row, 'context-notice').length, 1, 'the notice with Compact and Clear stays');
  const estimated = createSessionView({ id: 'session' });
  estimated.context = { generationId: 'g', revision: 'r', percent: 40, estimated: true, dismissed: false };
  assert.match(copy(renderContext(styled, estimated, 'es', () => {})), /estimado/, 'an estimate keeps its longer words');
});

test('4-09: what waits in the message field is a box of chips (28 px pills with a bare close) over the field\'s row', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.composer-field:has\(> \.composer-parts\) \{[^}]*border: 1px solid var\(--line2\)[^}]*border-radius: 14px/);
  assert.match(css, /\.composer-part \{[^}]*height: 28px[^}]*padding: 0 8px 0 12px[^}]*border-radius: 999px/);
  assert.match(css, /\.composer-part \.composer-part-remove \{[^}]*width: 12px[^}]*height: 12px/);
  const { renderPendingParts } = await import('../gui/app/chat-media.mjs');
  const t = key => key;
  const row = renderPendingParts(document, [{ kind: 'link', path: 'https://example.com', label: 'plants.json' }, { kind: 'task', path: 'project:shop:004', label: 'Task 4' }], { t, titleOf: () => '', onRemove() {} });
  assert.deepEqual(kids(row).map(chip => [classes(chip).join('.'), ...kids(chip).map(node => classes(node)[0])]), [['composer-part', 'icon', 'composer-part-name', 'composer-part-remove'], ['composer-part', 'icon', 'composer-part-name', 'composer-part-remove']]);
});

test('Executor note: while a turn runs Send is Stop in every conversation, with the chip or without it', async () => {
  for (const withChip of [true, false]) {
    resetModelChip(); closeModelPopover();
    const fixture = createHistoryFixture({ started: true }), { document: page } = createPage({ language: 'en' });
    const unit = { ...fixture.state.unit, status: 'working', live: { kind: 'working', sessionId: 's-live' } };
    if (!withChip) delete unit.runsIn;
    const field = element(page, 'label', { class: 'field composer-field' }, element(page, 'div', { class: 'composer-row' }, element(page, 'button', { type: 'button', class: 'composer-attach' }), element(page, 'input', { class: 'composer', placeholder: 'Message Builder...' }), element(page, 'button', { type: 'button', class: 'composer-send' })));
    applyFinal('composer', field, { document: page, language: 'en', api: fixture.api(), unit, chat: fixture.state.chat, session: withChip ? { id: 's-live', state: 'registered' } : null, rerender() {} });
    const row = kids(field).find(node => classes(node).includes('composer-row'));
    const names = kids(row).map(node => classes(node).join('.'));
    assert.equal(kids(row).some(node => node.getAttribute?.('data-action') === 'stop'), true, `Stop is drawn (chip: ${withChip})`);
    assert.equal(names.includes('hv-chip'), withChip, 'the chip only where the unit has a setup to change');
    assert.equal(kids(row).some(node => node.getAttribute?.('data-action') === 'model-chip'), withChip);
    assert.equal(names.at(-1), 'composer-send', 'Stop takes the place of Send');
    assert.equal(kids(row).find(node => classes(node).includes('composer')).getAttribute('placeholder'), 'Queue a message...');
  }
});

test('7-3a: the group chat header says "Group chat, 3 agents, Designer leads" over its name; the faces and More follow', async () => {
  const { renderRoomHeader, roomSummary } = await rooms();
  const unit = (id, alias, role, client, extra = {}) => ({ id, unit: alias, alias: null, role, scope: { kind: 'root' }, runsIn: { client }, ...extra });
  const units = [unit('root:d', 'Designer', 'overlord', 'claude'), unit('root:b', 'Builder', 'executor', 'codex'), unit('root:r', 'Reviewer', 'executor', 'cursor')];
  const room = { id: 'g', title: 'Plant screens', members: units.map(item => item.id), link: { kind: 'none' }, deleted: false };
  assert.equal(roomSummary('en', room, units), 'Group chat, 3 agents, Designer leads'); assert.equal(roomSummary('es', room, units), 'Chat grupal, 3 agentes, lidera Designer');
  assert.equal(roomSummary('en', { ...room, members: [units[1].id, units[2].id] }, units), 'Group chat, 2 agents, no lead');
  const header = renderRoomHeader(document, { language: 'en', cluster: room, units, onMore() {} });
  assert.deepEqual(kids(header).map(node => classes(node).join('.')), ['agent-avatar.rm-avatar', 'rm-titles', 'rm-faces', 'icon-button.agent-more']);
  assert.equal(copy(byClass(header, 'rm-title')[0]), 'Plant screens'); assert.equal(copy(byClass(header, 'rm-sub')[0]), 'Group chat, 3 agents, Designer leads');
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.rm-head \.rm-faces \{ display: none; \}/, 'the header does not draw the faces');
});

test('7-3b, 7-3d, 7-4e: the @ list and the Members tab carry the Lead tag; "3 agents" and Add agent; the other groups an agent is in', async () => {
  const { memberLine, renderMentionPicker, renderRoomMembers } = await rooms();
  const unit = (id, alias, role, client) => ({ id, unit: alias, alias: null, role, scope: { kind: 'root' }, runsIn: { client } });
  const units = [unit('root:d', 'Designer', 'overlord', 'claude'), unit('root:b', 'Builder', 'executor', 'codex'), unit('root:r', 'Reviewer', 'executor', 'cursor')];
  const room = { id: 'g', title: 'Plant screens', members: units.map(item => item.id), link: { kind: 'none' }, deleted: false };
  const release = { id: 'g2', title: 'Release', members: ['root:b', 'root:r', 'root:z'], link: { kind: 'none' } }, store = { id: 'g3', title: 'Store page', members: ['root:b', 'root:z'], link: { kind: 'none' } };
  const picker = renderMentionPicker(document, { language: 'en', items: units, active: 0, onPick() {}, leadId: 'root:d' });
  assert.deepEqual(byClass(picker, 'rm-pick-item').map(row => kids(row).map(node => classes(node).join('.'))), [['rm-pick-av', 'rm-pick-t', 'rm-tag'], ['rm-pick-av', 'rm-pick-t'], ['rm-pick-av', 'rm-pick-t']]);
  assert.equal(copy(byClass(picker, 'rm-tag')[0]), 'Lead'); assert.equal(copy(byClass(renderMentionPicker(document, { language: 'es', items: units, onPick() {}, leadId: 'root:d' }), 'rm-tag')[0]), 'Líder');
  for (const [language, count, add, lead] of [['en', '3 agents', 'Add agent', 'Lead'], ['es', '3 agentes', 'Agregar agente', 'Líder']]) {
    const members = renderRoomMembers(document, { language, cluster: room, units, id: 'g' });
    assert.deepEqual(kids(members).map(node => classes(node)[0]), ['rm-members-head', 'rm-member-list']);
    assert.deepEqual(kids(kids(members)[0]).map(node => String(node.tagName).toLowerCase()), ['p', 'button']);
    assert.equal(copy(kids(kids(members)[0])[0]), count); assert.equal(copy(kids(kids(members)[0])[1]), add);
    const first = byClass(members, 'rm-member')[0];
    // Board change (P18b): the row has no state words at its end; the state is in the second line (7-3d, 7-4).
    assert.deepEqual(kids(first).map(node => classes(node)[0]), ['rm-member-av', 'rm-member-t']);
    assert.deepEqual(kids(kids(first)[1]).map(node => classes(node)[0]), ['rm-member-n', 'rm-member-s']);
    assert.equal(copy(byClass(first, 'rm-tag')[0]), lead);
  }
  assert.equal(memberLine('en', { ...units[1], machine: null }, null, ['Release', 'Store page']), 'OpenAI, also in Release, Store page');
  assert.equal(memberLine('es', units[2], null, ['Publicación']), 'Cursor, también en Publicación');
  const members = renderRoomMembers(document, { language: 'en', cluster: room, units: [...units, unit('root:z', 'Zed', 'executor', 'codex')], id: 'g', rooms: [room, release, store] });
  assert.deepEqual(byClass(members, 'rm-member-s').map(node => copy(node)), ['Claude', 'OpenAI, also in Release, Store page', 'Cursor, also in Release']);
});

test('7-3a: the group\'s message box says "Message Plant screens..." and the @ list is 240 px', async () => {
  const { roomText } = await rooms();
  assert.equal(roomText('en', 'messageTo', { name: 'Plant screens' }), 'Message Plant screens...'); assert.equal(roomText('es', 'messageTo', { name: 'Pantallas' }), 'Mensaje para Pantallas...');
  const source = await readFile(new URL('../gui/app/room-view.mjs', import.meta.url), 'utf8');
  assert.match(source, /width: `\$\{Math\.min\(box\.width, 240\)\}px`/);
});

test('12-4: Choose one and Type something end in Send; the chosen option is a row of its own', async () => {
  const { renderNativeAsk } = await asks();
  const base = { id: 'a', askId: 'a', machine: 'DESKTOP', since: local(2, 9, 30), position: 1, count: 1, state: 'pending', purpose: '' };
  for (const [language, notNow, send, skip] of [['en', 'Not now', 'Send', 'Skip'], ['es', 'Ahora no', 'Enviar', 'Omitir']]) {
    const choose = renderNativeAsk(document, { ...base, shape: 'choose', title: 'Which colour for the header?', options: [{ id: 'green', label: 'Green' }, { id: 'sand', label: 'Sand' }] }, { language, who: 'Designer', state: { choice: 'green' } });
    assert.deepEqual(byClass(choose, 'o-acts')[0].children.map(button => copy(button)), [notNow, send]);
    assert.deepEqual(kids(choose).map(node => classes(node)[0]), ['ask-from', 'ask-title', 'ask-items', 'o-acts']);
    const rows = byClass(choose, 'opt');
    assert.deepEqual(rows.map(row => [row.attributes['aria-checked'], kids(row).map(node => classes(node)[0])]), [['true', ['o-radio', 'ask-rt']], ['false', ['o-radio', 'ask-rt']]]);
    const type = renderNativeAsk(document, { ...base, shape: 'type', title: 'Name of the app?', placeholder: 'Write here' }, { language, who: 'Writer', state: { text: 'x' } });
    const buttons = byClass(type, 'o-acts')[0].children;
    assert.deepEqual(buttons.map(button => copy(button)), [skip, send]);
    assert.equal(byClass(buttons[1], 'icon').length, 0, 'Send has words only');
  }
});

test('11-3a: a session on a computer that is off is one plain line, the monitor mark, the words, and its button at the right', async () => {
  const { awayLine } = await devices();
  const { renderStateLine } = await chat();
  assert.equal(awayLine('en', { machine: 'LAPTOP', since: null, here: 'DESKTOP' }).plain, 'Runs on LAPTOP, which is off');
  assert.equal(awayLine('es', { machine: 'LAPTOP', since: null, here: 'DESKTOP' }).plain, 'Corre en LAPTOP, que está apagada');
  const pressed = [];
  const line = renderStateLine(document, awayLine('en', { machine: 'LAPTOP', since: null, here: 'DESKTOP' }), action => pressed.push(action.id));
  assert.deepEqual(classes(line), ['ss-state', 'plain', 'away']);
  assert.deepEqual(kids(line).map(node => String(node.tagName).toLowerCase() === 'svg' ? 'icon' : classes(node).join('.')), ['icon', 'ss-st', 'ss-sa']);
  assert.equal(copy(byClass(line, 'ss-st')[0]), 'Runs on LAPTOP, which is off');
  byClass(line, 'o-btn')[0].listeners.click(); assert.deepEqual(pressed, ['continue-here'], 'Continue on this computer stays');
});
