import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { clientLabel } from '../gui/app/clusters.mjs';

// The same forms the register check refuses: Spanish copy is neutral and impersonal, with no voseo and no tuteo.
const SECOND_PERSON = /(?<![\p{L}\p{N}_])(vos|tú|tu|tus|ti|te|contigo|podés|tenés|querés|sos|puedes|tienes|quieres|debes|eres|estás|haz|ten|pon|acá|elegí|escribí|abrí|usá|revisá|cancelá|esperá|iniciá)(?![\p{L}\p{N}_])/iu;
const assertVisibleCopy = (language, entries) => assert.deepEqual(entries.filter(([, value]) => SECOND_PERSON.test(value) || /(?<![\p{L}\p{N}_./\\-])(mind|mente)(?![\p{L}\p{N}_./\\-])/iu.test(value)).map(([where]) => where), [], language);

// B21b: sessions in a conversation and who answers (board rows 11.1 to 11.11 and 12). A conversation keeps its messages; a session is one
// run with its own setup; changing who answers starts the next session in the same chat. The setup block, its lists, the summary, the
// folded process, the brief, the state line and its marks, the collision rule of an open list and the B21a leftovers.
const setupModule = () => import('../gui/app/session-setup.mjs');
const chatModule = () => import('../gui/app/session-chat.mjs');
const copyModule = () => import('../gui/app/session-copy.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const at = minutes => new Date(Date.parse('2026-11-12T09:00:00.000Z') + minutes * 60000).toISOString();

const CLAUDE = { id: 'claude', title: 'Claude Code', connected: true, models: [
  { id: 'opus-5-5', title: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], modes: [] }, { id: 'sonnet-5-5', title: 'Sonnet 5.5', efforts: ['low', 'medium', 'high', 'max'], modes: [] },
  { id: 'haiku-5-5', title: 'Haiku 5.5', efforts: ['low', 'medium', 'high'], modes: [] }, { id: 'opus-4-1', title: 'Opus 4.1', efforts: ['low', 'high'], modes: [] },
  { id: 'sonnet-4-5', title: 'Sonnet 4.5', efforts: ['low', 'high'], modes: [] }, { id: 'haiku-4-5', title: 'Haiku 4.5', efforts: ['low'], modes: [] }] };
const CODEX = { id: 'codex', title: 'Codex', connected: true, models: [{ id: 'gpt-5', title: 'GPT-5', efforts: ['low', 'medium', 'high'], modes: [] }, { id: 'gpt-5-mini', title: 'GPT-5 mini', efforts: ['low', 'medium'], modes: [] }] };
const LYRA = { id: 'lyra', title: 'Lyra', connected: true, models: [{ id: 'lyra-base', title: 'Lyra base', efforts: [], modes: ['fast', 'normal'] }, { id: 'lyra-thinking', title: 'Lyra thinking', efforts: [], modes: ['thinking'] }] };
const ITEMS = [{ id: 'claude', found: true }, { id: 'codex', found: true }, { id: 'cursor', found: true }, { id: 'copilot', found: true }, { id: 'antigravity', found: false }];
const TEMPLATES = [{ id: 'blank', role: 'custom', title: 'Blank', description: 'No preset.', revision: 'r0' }, { id: 'executor', role: 'executor', title: 'Executor', description: 'Carry out the tasks given in the repository this conversation works in.', revision: 'r1' },
  { id: 'overlord', role: 'overlord', title: 'Overlord', description: 'Leads a group.', revision: 'r2' }, { id: 'overseer', role: 'overseer', title: 'Overseer', description: 'Manage the whole M1ND.', revision: 'r3' }];
const SHOP = { id: 'cluster-shop', title: 'shop', revision: 'c1', deleted: false, parentId: null, members: [], link: { kind: 'repository', projectId: 'shop' } };

test('the setup block is editable before the session starts: Role, Provider, Model and Effort in one row, then Folders (board 4-01, 4-02)', async () => {
  const { fillSetup, renderSetupBlock, setupChoice, setupModel } = await setupModule();
  const model = fillSetup(setupModel({ kind: 'agent', ordinal: 1 }), { items: ITEMS, clients: [CLAUDE, CODEX, LYRA], templates: TEMPLATES, clusters: [SHOP] });
  const block = renderSetupBlock(document, model, {});
  assert.equal(block.attributes['data-session-setup'], '1');
  // Board change: Preset is Role, Works in is Folders, Instructions and the note leave the card, and there is no Start (the first message starts the session).
  assert.deepEqual(byAttr(block, 'data-setup-row').map(node => node.attributes['data-setup-row']), ['role', 'provider', 'model', 'effort', 'folders']);
  assert.match(copy(block), /Session 1 setup/); assert.doesNotMatch(copy(block), /Everything here can be changed until the session starts/);
  assert.deepEqual(byAttr(block, 'data-setup-field').map(node => copy(node)), ['Executor', clientLabel('claude'), 'Opus', 'Auto']);
  assert.equal(byAttr(block, 'data-setup-instructions').length, 0);
  assert.equal(byAttr(block, 'data-action', 'start-session').length, 0);
  // Effort is Auto by default; the choice the first message starts with carries it, the role and the folders.
  assert.deepEqual(setupChoice(model).runsIn, { client: 'claude', model: 'opus-5-5', effort: 'auto', mode: null });
  assert.equal(setupChoice(model).preset.id, 'executor'); assert.equal(setupChoice(model).place.id, 'cluster-shop'); assert.deepEqual(setupChoice(model).folders, []);
  // Local takes no effort: Model has the whole row and the choice has a mode.
  model.providerId = 'lyra'; model.modelId = null; fillSetup(model, { items: ITEMS, clients: [CLAUDE, CODEX, LYRA], templates: TEMPLATES, clusters: [SHOP] });
  const local = renderSetupBlock(document, model, {});
  assert.deepEqual(byAttr(local, 'data-setup-row').map(node => node.attributes['data-setup-row']), ['role', 'provider', 'model', 'folders']);
  assert.deepEqual(setupChoice(model).runsIn, { client: 'lyra', model: 'lyra-base', effort: null, mode: 'normal' });
  const spanish = renderSetupBlock(document, fillSetup(setupModel({ language: 'es', ordinal: 2 }), { items: ITEMS, clients: [CLAUDE], templates: TEMPLATES, clusters: [SHOP] }), {});
  assert.match(copy(spanish), /Configuración de la sesión 2/); assert.match(copy(spanish), /Proveedor/); assert.match(copy(spanish), /Esfuerzo/); assert.match(copy(spanish), /Carpetas/); assert.match(copy(spanish), /Rol/);
});

test('a started session is a one-line summary that unfolds, read only, with Change who answers on the latest', async () => {
  const { renderSessionSummary, setupWords } = await setupModule();
  const setup = { provider: 'codex', model: 'gpt-5', effort: 'medium', effortMode: 'auto', preset: 'executor', role: 'executor', instructions: 'Carry out the tasks.', worksIn: { clusterId: 'cluster-shop', project: 'shop' } };
  const words = setupWords(setup, { language: 'en', clients: [CODEX], clusters: [SHOP] });
  const session = { id: 's1', ordinal: 1, startedAt: at(2), state: 'registered' };
  const folded = renderSessionSummary(document, session, { words, latest: true, onChange: () => {} });
  assert.match(copy(folded), /Session 1, started at/); assert.match(copy(folded), new RegExp(`${clientLabel('codex')}, GPT-5, Auto effort, Executor, works in Shop`));
  assert.equal(byAttr(folded, 'data-action', 'change-who-answers').length, 0, 'folded shows no change');
  const changes = [];
  const open = renderSessionSummary(document, session, { words, open: true, latest: true, onChange: () => changes.push('change') });
  assert.match(copy(open), /Read only. A change starts a new session./); assert.match(copy(open), /^Auto, chosen per task$/m); assert.match(copy(open), /Carry out the tasks./);
  byAttr(open, 'data-action', 'change-who-answers')[0].listeners.click();
  assert.deepEqual(changes, ['change']);
  const ended = renderSessionSummary(document, { ...session, state: 'stopped', endedAt: at(60) }, { words, open: true, latest: false, onChange: () => {} });
  assert.match(copy(ended), /Session 1, ended at/); assert.equal(byAttr(ended, 'data-action', 'change-who-answers').length, 0, 'only the latest session changes who answers');
});

test('two sessions in one chat: same setup runs stay one session, a changed setup starts the next, the history stays above', async () => {
  const { groupSessions, renderEnded, sessionTimeline } = await chatModule();
  const unit = { id: 'project:shop:dev1', role: 'executor' };
  const codex = { provider: 'codex', model: 'gpt-5', effort: 'medium', effortMode: 'auto', preset: 'executor', worksIn: { clusterId: 'cluster-shop' } };
  const runs = [
    { id: 'r1', unitId: unit.id, client: 'codex', registeredAt: at(2), state: 'stopped', endedAt: at(30), endReason: 'native-acknowledged', setup: codex },
    { id: 'r2', unitId: unit.id, client: 'codex', registeredAt: at(40), state: 'stopped', endedAt: at(62), endReason: 'native-acknowledged', setup: codex },
    { id: 'r3', unitId: unit.id, client: 'claude', registeredAt: at(70), state: 'registered', setup: { ...codex, provider: 'claude', model: 'sonnet-5-5' } },
  ];
  const sessions = groupSessions(runs, unit);
  assert.deepEqual(sessions.map(session => [session.ordinal, session.runIds.join(','), session.state]), [[1, 'r1,r2', 'stopped'], [2, 'r3', 'registered']]);
  const messages = [{ id: 'm0', timestamp: at(1), body: 'Before' }, { id: 'm1', timestamp: at(3), body: 'Start' }, { id: 'm2', timestamp: at(50), body: 'Later' }, { id: 'm3', timestamp: at(72), body: 'Next' }];
  const order = sessionTimeline({ messages, sessions, turns: [{ id: 't1', endedAt: at(4) }] }).map(entry => entry.type === 'message' ? entry.message.id : entry.type === 'session' ? `session${entry.session.ordinal}` : entry.type === 'ended' ? `ended${entry.session.ordinal}` : entry.turn.id);
  assert.deepEqual(order, ['session1', 'm0', 'm1', 't1', 'm2', 'ended1', 'session2', 'm3']);
  assert.match(copy(renderEnded(document, sessions[0], 'en')), /Session 1 ended at .+, stopped by you/);
  assert.match(copy(renderEnded(document, sessions[0], 'es')), /La sesión 1 terminó a las .+, detenida manualmente/);
});

test('providers: every provider registered or detected, a signed-out one with Sign in, and Lyra last when it is found (board 4-01c)', async () => {
  const { providerChoices, renderSetupBlock, setupModel, fillSetup } = await setupModule();
  const list = providerChoices({ items: ITEMS, clients: [CLAUDE, LYRA, { ...CODEX, accounts: [{ id: 'work', label: 'work', connected: true, models: CODEX.models }] }] });
  assert.deepEqual(list.map(item => [item.id, item.state]), [['claude', 'ready'], ['codex', 'ready'], ['codex:work', 'ready'], ['cursor', 'signed-out'], ['copilot', 'unsupported'], ['lyra', 'ready']]);
  assert.equal(list.at(-1).detail, 'Local', 'Lyra says Local, as 4-01c draws it'); assert.equal(list[3].canSignIn, true); assert.equal(list[3].detail, 'Signed out', 'a signed-out provider reads Signed out beside its Sign in (4-01b)');
  assert.equal(list.find(item => item.id === 'claude').models, 'Opus, Sonnet, Haiku');
  assert.deepEqual(providerChoices({ items: [], clients: [] }), [], 'Lyra not found has no row (4-01a, 4-01b)');
  const model = fillSetup(setupModel({}), { items: ITEMS, clients: [CLAUDE, LYRA], templates: TEMPLATES, clusters: [] });
  model.open = 'provider';
  const signs = [];
  const block = renderSetupBlock(document, model, { onSignIn: client => signs.push(client), onToggle() {}, onChoose() {} });
  assert.deepEqual(byAttr(block, 'data-provider-state').map(node => [node.attributes['data-option'], node.attributes['data-provider-state']]),
    [['claude', 'ready'], ['codex', 'signed-out'], ['cursor', 'signed-out'], ['copilot', 'unsupported'], ['lyra', 'ready']]);
  byAttr(block, 'data-action', 'provider-sign-in')[0].listeners.click();
  assert.deepEqual(signs, ['codex']);
  assert.equal(byAttr(block, 'data-action', 'add-provider').length, 0, 'the list ends after the last provider (4-01a..c)'); assert.doesNotMatch(copy(block), /^Add$/m); assert.doesNotMatch(copy(block), /In Settings, Agents/);
  model.signingIn = 'cursor'; fillSetup(model, { items: ITEMS, clients: [CLAUDE, LYRA], templates: TEMPLATES, clusters: [] });
  assert.match(copy(renderSetupBlock(document, model, {})), /Finish in the window that opened/);
});

test('models: the latest of each family first, the others collapsed in Other models, N, a search over all of them', async () => {
  const { familyLabel, modelGroups } = await setupModule();
  const groups = modelGroups(CLAUDE.models);
  assert.deepEqual(groups.items.map(item => item.id), ['opus-5-5', 'sonnet-5-5', 'haiku-5-5']);
  assert.deepEqual(groups.others.map(item => item.id), ['opus-4-1', 'sonnet-4-5', 'haiku-4-5']);
  assert.equal(groups.header, true); assert.equal(groups.expanded, false);
  assert.equal(modelGroups(CLAUDE.models, { chosen: 'sonnet-4-5' }).expanded, true, 'a chosen older model opens the group');
  assert.deepEqual(modelGroups(CLAUDE.models, { query: 'son' }).items.map(item => item.id), ['sonnet-5-5', 'sonnet-4-5']);
  assert.equal(modelGroups(CODEX.models).header, false, 'two common models need no group');
  assert.deepEqual(familyLabel({ title: 'GPT-5 mini' }), { family: 'GPT mini', label: 'GPT mini', versioned: true });
  const { fillSetup, renderSetupBlock, setupModel } = await setupModule();
  const model = fillSetup(setupModel({}), { items: ITEMS, clients: [CLAUDE], templates: TEMPLATES, clusters: [] });
  model.open = 'model';
  const list = renderSetupBlock(document, model, { onToggle() {}, onChoose() {}, onSearch() {}, onOthers() {} });
  assert.equal(byAttr(list, 'title', 'Latest of each family')[0].textContent, 'Latest');
  const others = byAttr(list, 'data-action', 'other-models')[0];
  assert.equal(others.getAttribute('aria-label'), 'Other models, 3'); assert.equal(copy(others), 'Others'); assert.match(copy(list), /6 models/);
  assert.equal(byAttr(list, 'data-option').length, 3, 'the others stay folded');
});

test('effort: Auto chosen per task first and default, the provider\'s manual levels after it, none for Local; each turn names its effort', async () => {
  const { effortChoices, fillSetup, renderSetupBlock, setupModel } = await setupModule();
  assert.deepEqual(effortChoices({ client: 'claude' }, CLAUDE.models[0]).map(item => item.id), ['auto', 'low', 'medium', 'high', 'max']);
  assert.deepEqual(effortChoices({ client: 'lyra' }, LYRA.models[0]), []);
  const model = fillSetup(setupModel({}), { items: ITEMS, clients: [CLAUDE], templates: TEMPLATES, clusters: [] });
  assert.equal(model.effort, 'auto');
  model.open = 'effort';
  const list = renderSetupBlock(document, model, { onToggle() {}, onChoose() {} });
  assert.deepEqual(byAttr(list, 'data-option').map(node => node.attributes['data-option']), ['auto', 'low', 'medium', 'high', 'max']);
  assert.match(copy(list), /^Auto$/m); assert.doesNotMatch(copy(list), /Set for each task by whoever gives it/); assert.equal(byAttr(list, 'title', 'Manual, the same for every task').length, 0, 'no heading in the list (M4.11)'); assert.match(copy(list), /Each turn shows the effort it ran with/);
  const { effortChip, renderTurnFold } = await chatModule();
  assert.equal(effortChip({ effort: 'medium', effortMode: 'auto' }, 'en'), 'Auto: Medium');
  assert.equal(effortChip({ effort: 'high', effortMode: 'manual' }, 'en'), 'High');
  assert.equal(effortChip({ effort: 'medium', effortMode: 'auto' }, 'es'), 'Auto: Medio');
  const fold = renderTurnFold(document, { id: 't', effort: 'low', effortMode: 'auto', ms: 2000, tools: [], files: [{ path: 'a.js', added: 1, removed: 1 }] }, {});
  assert.equal(byAttr(fold, 'data-turn-effort')[0].textContent, 'Auto: Low');
});

test('the turn ends in its final message with its process folded: thinking, tools with times, files with lines, the full log in Work', async () => {
  const { renderTurnFold, turnLine } = await chatModule();
  const turn = { id: 't1', ms: 14000, thought: 'The total drifted by a cent.', effort: 'medium', effortMode: 'auto',
    tools: [{ command: 'rg -n "lineTotal" src/cart', ms: 300, ok: true }, { command: 'npm test -- cart', ms: 12000, ok: false }, { command: 'npm test -- cart', ms: 11000, ok: true }, { command: 'npm run lint', ms: 4000, ok: true }],
    files: [{ path: 'src/cart/total.js', added: 18, removed: 6 }, { path: 'src/cart/total.test.js', added: 41, removed: 0 }, { path: 'src/cart/format.js', added: 3, removed: 3 }] };
  assert.equal(turnLine(turn, 'en'), 'Changed 3 files, ran 4 commands');
  assert.equal(turnLine(turn, 'es'), 'Cambió 3 archivos, ejecutó 4 comandos');
  assert.equal(turnLine({ tools: [{ command: 'x' }], files: [{ path: 'a', added: 1, removed: 0 }], stopped: true }, 'en'), 'Changed 1 file, ran 1 command before it stopped');
  const folded = renderTurnFold(document, turn, {});
  assert.equal(byAttr(folded, 'data-turn-process').length, 0);
  const opened = [];
  byAttr(folded, 'data-action', 'turn-process')[0].listeners.click();
  const open = renderTurnFold(document, turn, { open: true, onToggle: value => opened.push(value), onFullLog: () => opened.push('work') });
  assert.equal(byAttr(open, 'data-turn-tools')[0].attributes['data-turn-tools'], '4');
  assert.deepEqual(byAttr(open, 'data-tool-ok').map(node => node.attributes['data-tool-ok']), ['true', 'false', 'true', 'true']);
  assert.match(copy(open), /\+18/); assert.match(copy(open), /−6/); assert.match(copy(open), /0,3 s|0.3 s/); assert.match(copy(open), /Full log/);
  byAttr(open, 'data-action', 'full-log')[0].listeners.click();
  assert.deepEqual(opened, ['work']);
});

test('the brief handed to an agent is the first thing in its session', async () => {
  const { renderBrief, sessionTimeline } = await chatModule();
  const session = { ordinal: 1, startedAt: at(2), taskId: 'project:shop:004' };
  const order = sessionTimeline({ messages: [{ id: 'm1', timestamp: at(3) }], sessions: [session] }).map(entry => entry.type);
  assert.deepEqual(order, ['session', 'brief', 'message']);
  const request = 'Compute the cart total in euros.\n\nDone when the 18 cart tests pass.\n\nOut of scope: free shipping.\n\nNotes for later.';
  const brief = renderBrief(document, { id: 'project:shop:004', title: 'Cart total in euros', request }, { from: 'Shop lead', at: at(2) });
  assert.match(copy(brief), /Shop lead handed this brief/); assert.match(copy(brief), /Task 4: Cart total in euros/); assert.doesNotMatch(copy(brief), /Notes for later/);
  assert.match(copy(brief), /Show all/);
  assert.match(copy(renderBrief(document, { id: 'project:shop:004', title: 'Cart total in euros', request }, { from: 'Shop lead', open: true })), /Notes for later/);
});

test('each state has its line with its one action, and its mark on the conversation row and the canvas card', async () => {
  const { renderStateLine, stateLineModel } = await chatModule();
  const name = id => ({ codex: 'Codex', claude: 'Claude Code' })[id] ?? id;
  const now = Date.parse(at(12));
  const line = live => stateLineModel(live, { providerName: name, now, alternative: { id: 'claude', title: 'Claude Code' } });
  assert.deepEqual([line({ kind: 'working', at: at(10) }).title, line({ kind: 'working', at: at(10) }).actions.map(action => action.id)], ['Working for 2 min', ['stop']]);
  assert.deepEqual(line({ kind: 'waiting', at: at(12), title: 'Permission to run a command' }).actions.map(action => action.id), ['go-to-ask']);
  assert.deepEqual([line({ kind: 'stopped', at: at(41), detail: 'native-acknowledged' }).detail, line({ kind: 'stopped', at: at(41) }).actions.map(action => action.id)], ['Stopped by you', ['resume']]);
  assert.deepEqual(line({ kind: 'failed', at: at(44), client: 'codex' }).actions.map(action => action.id), ['retry']);
  // A named cause is told with its one action.
  assert.deepEqual([line({ kind: 'failed', client: 'codex', detail: 'client_not_found' }).detail, line({ kind: 'failed', client: 'codex', detail: 'client_not_found' }).actions.map(action => action.id)], ['Codex was not found.', ['open-settings']]);
  assert.deepEqual([line({ kind: 'failed', client: 'codex', detail: 'network_unavailable' }).detail, line({ kind: 'failed', client: 'codex', detail: 'folder_missing' }).detail, line({ kind: 'failed', client: 'codex', detail: 'client_exited' }).actions.map(action => action.id)],
    ['No network connection reached Codex.', 'The folder of this agent is missing.', ['retry']]);
  assert.deepEqual([line({ kind: 'signedout', client: 'codex' }).title, line({ kind: 'signedout', client: 'codex' }).actions.map(action => action.id)], ['Signed out', ['sign-in']]);
  const limit = line({ kind: 'limit', client: 'codex', at: at(70), resetAt: at(90) });
  assert.match(limit.title, /Usage limit reached on Codex at/); assert.match(limit.detail, /It resets at/);
  assert.deepEqual(limit.actions.map(action => [action.id, Boolean(action.primary)]), [['go-on', false], ['wait', true]]);
  assert.equal(limit.actions[0].label, 'Use Claude Code');
  assert.equal(stateLineModel({ kind: 'signedout', client: 'codex' }, { providerName: name, signingIn: true }).title, 'Signing in to Codex');
  assert.equal(stateLineModel({ kind: 'ready' }, {}), null, 'ready has no line');
  const pressed = [];
  const node = renderStateLine(document, line({ kind: 'stopped', at: at(41) }), action => pressed.push(action.id));
  assert.equal(node.attributes['data-session-state'], 'stopped');
  byAttr(node, 'data-action', 'session-resume')[0].listeners.click();
  assert.deepEqual(pressed, ['resume']);
  // The row: the lasting state replaces the preview and carries its mark; an ask waiting keeps its count.
  const { renderConversationList } = await import('../gui/app/conversation-list.mjs');
  const rows = [{ id: 'a', kind: 'unit', unit: { id: 'a', role: 'executor' }, title: 'Dev 1', preview: 'x', unread: 0, asks: 0, live: { kind: 'stopped', at: at(41) } },
    { id: 'b', kind: 'unit', unit: { id: 'b', role: 'executor' }, title: 'Dev 2', preview: 'y', unread: 2, asks: 0, live: { kind: 'limit', resetAt: at(90) } },
    { id: 'c', kind: 'unit', unit: { id: 'c', role: 'executor' }, title: 'Dev 3', preview: 'z', unread: 0, asks: 1, live: { kind: 'waiting' } },
    { id: 'd', kind: 'unit', unit: { id: 'd', role: 'executor' }, title: 'Dev 4', preview: 'w', unread: 0, asks: 0, live: { kind: 'signedout', client: 'codex' } }];
  const host = { children: [], append(...items) { this.children.push(...items); } };
  const panel = renderConversationList(document, { state: { query: '', height: 600, scrollTop: 0 }, rows, language: 'en', onCreate() {}, onSelect() {}, onSearch() {} });
  const rowNodes = byAttr(panel, 'data-conversation');
  assert.deepEqual(rowNodes.map(node => byAttr(node, 'data-live-mark')[0]?.attributes['data-live-mark'] ?? byAttr(node, 'data-ask-badge')[0]?.attributes['data-ask-badge'] ?? null), ['stopped', 'limit', '1', 'signedout']);
  assert.match(copy(rowNodes[0]), /Stopped at/); assert.match(copy(rowNodes[1]), /Usage limit until/); assert.match(copy(rowNodes[3]), new RegExp(`Signed out of ${clientLabel('codex')}`));
  void host;
  // The card: its mark follows the state; its badge counts the asks, not unread messages.
  const { buildCanvasModel } = await import('../gui/app/canvas-model.mjs');
  const model = buildCanvasModel({ units: [{ id: 'project:shop:a', role: 'executor', state: 'in', status: 'idle', unread: 4, live: { kind: 'stopped', at: at(41) } }],
    groups: [{ id: 'shop', title: 'Shop', members: ['project:shop:a'], link: { kind: 'none' } }],
    waiting: [{ id: 'plan-draft:p', kind: 'plan-draft', unitId: 'project:shop:a', state: 'pending' }, { id: 'ask:x', unitId: 'project:shop:a', state: 'pending' }] });
  const card = model.cards.find(item => item.id === 'project:shop:a');
  assert.equal(card.status, 'stopped'); assert.equal(card.pending, 2);
});

test('the Overseer\'s block chooses provider, model and effort; its instructions leave the card with the others', async () => {
  const { fillSetup, renderSetupBlock, setupChoice, setupModel } = await setupModule();
  const model = fillSetup(setupModel({ kind: 'overseer' }), { items: ITEMS, clients: [CLAUDE, LYRA], templates: TEMPLATES, clusters: [SHOP], overseerText: 'Manage the whole M1ND.' });
  const block = renderSetupBlock(document, model, {});
  assert.deepEqual(byAttr(block, 'data-setup-row').map(node => node.attributes['data-setup-row']), ['provider', 'model', 'effort']);
  // Board change: no note and no fixed instructions on the card.
  assert.match(copy(block), /Overseer setup/); assert.doesNotMatch(copy(block), /Only the provider, the model and the effort are chosen here/); assert.doesNotMatch(copy(block), /Fixed for the Overseer/);
  assert.equal(byAttr(block, 'data-setup-fixed').length, 0);
  assert.equal(byAttr(block, 'data-setup-instructions').length, 0, 'nothing to edit');
  assert.equal(setupChoice(model).instructions, null);
});

test('QA 7: the open provider list is drawn in the card, so Model and Effort stay below it; the other lists open over the card', async () => {
  const { renderSetupBlock, setupModel, fillSetup, placeSetupList } = await setupModule();
  const make = open => { const model = fillSetup(setupModel({}), { items: ITEMS, clients: [CLAUDE, LYRA], templates: TEMPLATES, clusters: [] }); model.open = open; return renderSetupBlock(document, model, { onToggle() {}, onChoose() {} }); };
  const provider = byAttr(make('provider'), 'data-setup-list', 'provider')[0];
  assert.equal(String(provider.className).split(' ').includes('ss-inline'), true, String(provider.className));
  const role = byAttr(make('preset'), 'data-setup-list', 'preset')[0] ?? byAttr(make('role'), 'data-setup-list', 'role')[0];
  if (role) assert.equal(String(role.className).split(' ').includes('ss-inline'), false, 'a role list keeps the collision rule');
  // The collision rule leaves the in-card list alone: it is not made fixed.
  const style = {};
  const panel = { querySelector: selector => selector === '.ss-pop' ? { className: 'ss-pop ss-inline', style } : null, ownerDocument: { defaultView: {} } };
  assert.equal(placeSetupList(panel), null);
  assert.deepEqual(style, {});
});

test('with no provider the setup keeps its own Add provider button (3-1); an open provider list has none', async () => {
  const { renderSetupBlock, setupModel, fillSetup } = await setupModule();
  const model = fillSetup(setupModel({}), { items: [], clients: [], templates: TEMPLATES, clusters: [] });
  const adds = [];
  const block = renderSetupBlock(document, model, { onAddProvider: () => adds.push('add'), onToggle() {}, onChoose() {} });
  const buttons = byAttr(block, 'data-action', 'add-provider');
  assert.equal(buttons.length, 1);
  buttons[0].listeners.click();
  assert.deepEqual(adds, ['add']);
});

test('an open list follows the collision rule: down when it fits, otherwise the side with more room, capped, the chosen item in view', async () => {
  const { placeSetupList } = await setupModule();
  const rect = (top, height, left = 276, width = 386) => ({ top, bottom: top + height, left, right: left + width, width, height });
  const make = ({ fieldTop, natural, floorTop = 807 }) => {
    const style = {}, scrollStyle = {}, classes = new Set(), scrollClasses = new Set();
    const chosen = { offsetTop: 460, offsetHeight: 34 };
    const scroll = { style: scrollStyle, scrollTop: 0, scrollHeight: natural * 2, get clientHeight() { return parseFloat(scrollStyle.maxHeight) || natural - 50; }, querySelector: () => chosen,
      getBoundingClientRect: () => ({ height: natural - 50 }), classList: { toggle: (name, on) => on ? scrollClasses.add(name) : scrollClasses.delete(name) } };
    const select = { getBoundingClientRect: () => rect(fieldTop + 20, 38) };
    const field = { getBoundingClientRect: () => rect(fieldTop, 58), querySelector: () => select };
    const block = { getBoundingClientRect: () => rect(fieldTop - 200, 400, 276, 386) };
    const pop = { style, classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) }, querySelector: () => scroll,
      closest: selector => selector === '.ss-setup' ? block : field, getBoundingClientRect: () => ({ height: parseFloat(scrollStyle.maxHeight) ? parseFloat(scrollStyle.maxHeight) + 50 : natural }) };
    const panel = { ownerDocument: { defaultView: { innerHeight: 900 } }, querySelector: selector => selector === '.ss-pop' ? pop : selector === '.transcript' ? { getBoundingClientRect: () => rect(146, 660) } : null,
      querySelectorAll: () => [{ getBoundingClientRect: () => rect(floorTop, 50) }] };
    return { panel, pop, scroll, classes, scrollClasses, style, scrollStyle };
  };
  const room = make({ fieldTop: 320, natural: 300 });
  assert.deepEqual(placeSetupList(room.panel), { up: false, room: 807 - 8 - (340 + 38 + 8) });
  assert.equal(room.style.top, '386px'); assert.equal(room.classes.has('up'), false); assert.equal(room.style.width, '386px');
  const low = make({ fieldTop: 640, natural: 520 });
  const placed = placeSetupList(low.panel);
  assert.equal(placed.up, true, 'near the bottom the long list opens upward');
  assert.equal(low.style.bottom, `${900 - (640 - 6)}px`);
  assert.ok(parseFloat(low.scrollStyle.maxHeight) <= placed.room, 'its height is capped to the room above');
  assert.ok(low.scroll.scrollTop > 0, 'the chosen item is scrolled into view');
  assert.equal(low.scrollClasses.has('fade-b'), true);
});

test('B21a leftovers: the local model offers the ask tools, and the copy is plain and impersonal in Spanish', async () => {
  const { lyraToolDefinitions, validateLyraInput } = await import('../engine/service/lyra.mjs');
  const names = lyraToolDefinitions().map(tool => tool.name);
  for (const name of ['ask_person', 'read_request', 'ask_status', 'read_granted']) assert.ok(names.includes(name), name);
  assert.deepEqual(validateLyraInput('ask_person', { shape: 'choose', title: 'Which rounding?', options: [{ label: 'Each line' }, { label: 'The total' }], requestId: '7d3f4a2e-1b5c-4d6e-8f90-a1b2c3d4e5f6' }).shape, 'choose');
  assert.throws(() => validateLyraInput('ask_status', { askId: 'not-a-uuid' }), { code: 'invalid_body' });
  const { SESSION_COPY } = await copyModule();
  assertVisibleCopy('es', Object.entries(SESSION_COPY).map(([key, pair]) => [`SESSION_COPY.${key}`, pair[1].replace(/M1ND/g, '')]));
  assert.ok(Object.values(SESSION_COPY).every(pair => !/Configuración de Ajustes|Settings/.test(pair[1])), 'Settings is Ajustes in Spanish');
  assert.ok(Object.values(SESSION_COPY).every(pair => !/—/.test(pair.join(' '))), 'no dashes');
});

// N1: one message, one start. The service starts the agent on a message, so the view asks for a start only without one.
test('a first message is sent without a second start; Start with no message asks for the start', async () => {
  const { startUnitSession } = await import('../gui/app/session-view.mjs');
  const run = async message => {
    const calls = [], posted = [];
    const api = { location: { origin: 'http://127.0.0.1:1' }, token: 'token', blobs: new Set(), controllers: new Set(), uncertain: new Map(), now: () => Date.now(), fetch: async (url, init) => {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data: {}, meta: { requestId: 'n1', readAt: new Date().toISOString(), eventCursor: 'n1:1', sync: 'local' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    } };
    const runsIn = { client: 'codex', model: 'strong', effort: 'high', mode: null };
    const unit = { id: 'project:shop:executor-shop', revision: 'a'.repeat(64), runsIn };
    const model = { kind: 'overseer', busy: false, effort: 'high', presetId: null, worksId: null,
      lists: { provider: { available: true, client: 'codex' }, model: { id: 'strong', efforts: ['high'] }, presets: [], places: [] } };
    const app = { api, language: 'en', mode: 'map', disposed: false, store: { view: { sessions: [] } },
      sessionUi: { setups: new Map([[`unit:${unit.id}`, model]]), change: new Map() } };
    const host = { render() {}, post: async body => { posted.push(body); }, refresh: async () => {}, errorText: String };
    await startUnitSession(app, host, unit, message);
    assert.equal(model.failed, null);
    return { posted, starts: calls.filter(call => /^POST .*\/session$/.test(call)) };
  };
  assert.deepEqual(await run('Start with the cart total.'), { posted: ['Start with the cart total.'], starts: [] });
  const silent = await run(null);
  assert.deepEqual([silent.posted, silent.starts.length], [[], 1]);
});

test('Lyra with its grant pending or revoked says so in the setup list and on first open', async () => {
  const { providerChoices } = await setupModule();
  const { agentOptions } = await import('../gui/app/start-api.mjs');
  for (const [availability, en, es] of [['lyra_pending', 'Pending', 'Pendiente'], ['lyra_revoked', 'Revoked', 'Revocado']]) {
    const items = [{ id: 'lyra', found: true, availability }];
    for (const [language, word] of [['en', en], ['es', es]]) {
      assert.equal(providerChoices({ items, clients: [], language })[0].detail, word);
      assert.equal(agentOptions({ items, clients: [], language }).find(option => option.id === 'lyra').note, word);
    }
  }
});
