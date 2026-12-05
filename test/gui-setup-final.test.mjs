import assert from 'node:assert/strict';
import test from 'node:test';
import { clientLabel } from '../gui/app/clusters.mjs';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { createHistoryFixture } from './history-contract-fixture.mjs';

// Boards 4-01 and 4-02: the setup card holds Role, Provider, Model and Effort in one row, and Folders; no note, no Instructions, no Start.
// The heading follows the board: "Session 1 setup" on a conversation that has not started. A started conversation's transcript holds no
// "Session N setup" text: a change of provider, model or effort is made from the chip in the message field (4-16).
const setupModule = () => import('../gui/app/session-setup.mjs');
const viewModule = () => import('../gui/app/session-view.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const at = minutes => new Date(Date.parse('2026-11-12T09:00:00.000Z') + minutes * 60000).toISOString();

const CLAUDE = { id: 'claude', title: 'Claude', connected: true, models: [{ id: 'opus-5-5', title: 'Opus 5.5', efforts: ['low', 'medium', 'high', 'max'], modes: [] }, { id: 'sonnet-5-5', title: 'Sonnet 5.5', efforts: ['low', 'high'], modes: [] }] };
const CODEX = { id: 'codex', title: 'OpenAI', connected: true, models: [{ id: 'gpt-5', title: 'GPT-5', efforts: ['low', 'medium', 'high'], modes: [] }] };
const LYRA = { id: 'lyra', title: 'Lyra', connected: true, models: [{ id: 'lyra-base', title: 'Lyra base', efforts: [], modes: ['fast', 'normal'] }] };
const ITEMS = [{ id: 'claude', found: true }, { id: 'codex', found: true }];
const TEMPLATES = [{ id: 'executor', role: 'executor', title: 'Builder', description: 'Carry out the tasks.', revision: 'r1' }, { id: 'overseer', role: 'overseer', title: 'Overseer', description: 'Manage the whole M1ND.', revision: 'r3' }];
const PLANTS = { id: 'cluster-plants', title: 'plants', revision: 'c1', deleted: false, parentId: null, members: [], link: { kind: 'repository', projectId: 'plants' } };
const fill = async (options = {}, inputs = {}) => {
  const { fillSetup, setupModel } = await setupModule();
  return fillSetup(setupModel({ kind: 'agent', ordinal: 1, ...options }), { items: ITEMS, clients: [CLAUDE, CODEX, LYRA], templates: TEMPLATES, clusters: [PLANTS], ...inputs });
};

test('the card holds Role, Provider, Model and Effort in one row, then Folders; no note, no Instructions, no Start', async () => {
  const { renderSetupBlock } = await setupModule();
  const model = await fill({ unit: { folders: ['C:\\plants'] } });
  const block = renderSetupBlock(document, model, {});
  assert.deepEqual(byAttr(block, 'data-setup-row').map(node => node.attributes['data-setup-row']), ['role', 'provider', 'model', 'effort', 'folders'], 'the fields and their order');
  assert.match(copy(block), /^Session 1 setup$/m, 'the heading follows the board');
  assert.deepEqual(byAttr(block, 'data-setup-field').map(node => copy(node)), ['Executor', clientLabel('claude'), 'Opus 5.5', 'Auto']);
  // Model and Effort are the two children of one row.
  const rows = nodes(block).filter(node => /\bss-grid\b/.test(node.className ?? ''));
  assert.equal(rows.length, 1, 'one two-column row');
  assert.deepEqual(rows[0].children.map(child => child.attributes['data-setup-row']), ['model', 'effort']);
  assert.equal(byAttr(block, 'data-setup-instructions').length, 0, 'Instructions left the card');
  assert.doesNotMatch(copy(block), /Instructions|Everything here can be changed|Preset|Works in/);
  assert.equal(byAttr(block, 'data-action', 'start-session').length, 0, 'no Start: the first message starts the session');
  assert.equal(byAttr(block, 'data-action', 'cancel-setup').length, 0);
  // The labels are Role and Folders in Spanish too, and the heading is Spanish.
  const spanish = renderSetupBlock(document, await fill({ language: 'es', unit: { folders: [] } }), {});
  assert.match(copy(spanish), /Configuración de la sesión 1/); assert.match(copy(spanish), /^Rol$/m); assert.match(copy(spanish), /^Carpetas$/m); assert.match(copy(spanish), /^Esfuerzo$/m);
});

test('a provider with no effort gives Model the whole row, and the Overseer card has no Role and no Folders', async () => {
  const { renderSetupBlock } = await setupModule();
  const model = await fill({ unit: { folders: [] } });
  model.providerId = 'lyra'; model.modelId = null;
  const { fillSetup } = await setupModule();
  fillSetup(model, { items: ITEMS, clients: [CLAUDE, CODEX, LYRA], templates: TEMPLATES, clusters: [PLANTS] });
  const local = renderSetupBlock(document, model, {});
  assert.deepEqual(byAttr(local, 'data-setup-row').map(node => node.attributes['data-setup-row']), ['role', 'provider', 'model', 'folders']);
  assert.deepEqual(byAttr(local, 'data-setup-field').map(node => copy(node)).slice(1, 2), [clientLabel('lyra')], 'Lyra is named like the others, not Local');
  const overseer = renderSetupBlock(document, await fill({ kind: 'overseer' }, { overseerText: 'Manage the whole M1ND.' }), {});
  assert.deepEqual(byAttr(overseer, 'data-setup-row').map(node => node.attributes['data-setup-row']), ['provider', 'model', 'effort']);
  assert.match(copy(overseer), /Overseer setup/);
  assert.equal(byAttr(overseer, 'data-setup-fixed').length, 0);
});

test('Folders: the first is the main one, each can be removed, Add folder adds, and the box grows', async () => {
  const { renderSetupBlock } = await setupModule();
  const calls = [];
  const model = await fill({ unit: { folders: ['C:\\plants'] } });
  const actions = { onAddFolder: () => calls.push('add'), onRemoveFolder: path => calls.push(['remove', path]) };
  const block = renderSetupBlock(document, model, actions);
  assert.deepEqual(byAttr(block, 'data-folder').map(node => node.attributes['data-folder']), ['C:\\plants']);
  assert.equal(byAttr(block, 'data-folder-main').length, 1); assert.equal(copy(byAttr(block, 'data-folder-main')[0]), 'Main');
  byAttr(block, 'data-action', 'add-folder')[0].listeners.click();
  byAttr(block, 'data-action', 'remove-folder')[0].listeners.click();
  assert.deepEqual(calls, ['add', ['remove', 'C:\\plants']]);
  // None: only the Add folder row. Three: the Main tag stays on the first only. Twelve: a scrolling box and a count under it.
  model.folders = [];
  assert.deepEqual([byAttr(renderSetupBlock(document, model, actions), 'data-folder').length, byAttr(renderSetupBlock(document, model, actions), 'data-action', 'add-folder').length], [0, 1]);
  model.folders = ['C:\\a', 'C:\\b', 'C:\\c'];
  assert.equal(byAttr(renderSetupBlock(document, model, actions), 'data-folder-main').length, 1);
  model.folders = Array.from({ length: 12 }, (_, index) => `C:\\folder-${index}`);
  const many = renderSetupBlock(document, model, actions);
  assert.match(byAttr(many, 'data-setup-folders')[0].className, /scrolls/);
  assert.match(copy(many), /12 folders/);
});

test('the card of a changed session keeps its note, Cancel and Start session N', async () => {
  const { renderSetupBlock } = await setupModule();
  const model = await fill({ ordinal: 2, change: true });
  const block = renderSetupBlock(document, model, {});
  assert.match(copy(block), /Session 2 setup/); assert.match(copy(block), /A new session answers here/);
  assert.equal(byAttr(block, 'data-action', 'cancel-setup').length, 1); assert.match(copy(byAttr(block, 'data-action', 'start-session')[0]), /Start session 2/);
});

// A started conversation's transcript: the session's summary and the messages, never a setup card of its own.
async function transcriptOf(live) {
  const { appendSessions } = await viewModule();
  const unit = { id: 'project:plants:builder', unit: 'builder', role: 'executor', runsIn: { client: 'codex', model: 'gpt-5', effort: 'high' }, live };
  const setup = { provider: 'codex', model: 'gpt-5', effort: 'high', effortMode: 'manual', preset: 'executor', worksIn: { clusterId: 'cluster-plants' } };
  const runs = live.kind === 'new' ? [] : [{ id: 'r1', unitId: unit.id, client: 'codex', registeredAt: at(2), state: 'registered', setup }];
  const app = { language: live.language ?? 'en', layout: 'phone', mode: 'map', root: { ownerDocument: document }, api: { now: () => Date.parse(at(30)) }, startAgents: { items: ITEMS, connectedClients: [CLAUDE, CODEX] },
    store: { view: { sessions: runs, machines: [] }, indexes: { units: new Map([[unit.id, unit]]), groups: new Map([[PLANTS.id, PLANTS]]), tasks: new Map() } }, sessionUi: { setups: new Map(), open: new Set(), turns: new Map(), signingIn: new Set(), waits: new Map(), change: new Map(), templates: TEMPLATES, loading: null, tried: true } };
  const transcript = document.createElement('div');
  appendSessions(app, { machine: () => 'DESKTOP', render() {}, note() {} }, { unit, transcript, messages: [{ id: 'm1', timestamp: at(3), body: 'Add the list.' }], appendMessage: message => transcript.append(Object.assign(document.createElement('article'), { textContent: message.body })) });
  return transcript;
}

test('a started conversation\'s transcript holds no "Session N setup" text; one that has not started shows its card', async () => {
  for (const kind of ['working', 'stopped', 'failed']) {
    const started = await transcriptOf({ kind, at: at(20) });
    assert.doesNotMatch(copy(started), /Session \d+ setup/, `${kind}: no setup card`);
    assert.doesNotMatch(copy(started), /Configuración de la sesión \d+/);
    assert.equal(byAttr(started, 'data-session-setup').length, 0, `${kind}: no setup block`);
    assert.match(copy(started), /Session 1, started at/, 'the summary of the session is what it holds');
    assert.match(copy(started), /Add the list\./);
  }
  const fresh = await transcriptOf({ kind: 'new' });
  assert.match(copy(fresh), /Session 1 setup/, 'the card of a conversation that has not started says Session 1 setup');
  assert.equal(byAttr(fresh, 'data-session-setup')[0].attributes['data-session-setup'], '1');
});

test('Lyra is a provider like the others: the list, the summary and the header say Lyra, never Local', async () => {
  const { providerChoices, setupWords } = await setupModule();
  const { providerName } = await viewModule();
  const { renderConversationHeader } = await import('../gui/app/workspace.mjs');
  assert.equal(providerChoices({ items: ITEMS, clients: [LYRA, CLAUDE] }).find(item => item.id === 'lyra').title, clientLabel('lyra'));
  assert.equal(providerName('en')('lyra'), clientLabel('lyra'));
  assert.equal(setupWords({ provider: 'lyra', model: 'lyra-base' }, { language: 'en', clients: [LYRA] }).provider, clientLabel('lyra'));
  for (const language of ['en', 'es']) {
    const header = renderConversationHeader(document, { unit: { id: 'u', unit: 'builder', role: 'executor', live: { kind: 'ready' }, runsIn: { client: 'lyra', model: 'lyra-base' } }, session: null, language, waiting: false, onMore() {}, place: 'Plants' });
    assert.doesNotMatch(copy(header), /Local/); assert.match(copy(header), new RegExp(clientLabel('lyra', language)));
  }
});

test('POST /conversations carries the folders of the card, the first one the main; none sends no key', async () => {
  const { createConversation } = await viewModule();
  const fixture = createHistoryFixture(), api = fixture.api();
  const seen = [];
  api.fetch = async (url, init) => { seen.push({ method: init.method, path: new URL(url).pathname, body: JSON.parse(init.body), key: init.headers['Idempotency-Key'] }); return fixture.reply({ status: 201, data: { unitId: 'u' } }); };
  const base = { templateId: 'executor', templateRevision: 'r1', agentChoice: { client: 'codex', model: 'gpt-5', effort: 'high', mode: null } };
  await createConversation(api, { ...base, folders: ['C:\\plants', 'C:\\docs'] });
  await createConversation(api, { ...base, folders: [] });
  assert.deepEqual(seen[0].body.folders, ['C:\\plants', 'C:\\docs']);
  assert.equal('folders' in seen[1].body, false);
  assert.equal(seen[0].path, '/api/v1/conversations');
  assert.match(seen[0].key, /^[0-9a-f-]{36}$/);
});

test('a card of a started conversation sends its folders with PATCH /units/:unitId/folders (R7) before it starts the session', async () => {
  const { startUnitSession } = await viewModule();
  const fixture = createHistoryFixture({ started: false }), api = fixture.api();
  const posted = [];
  const unit = fixture.state.unit;
  const model = { kind: 'agent', busy: false, effort: 'high', presetId: 'executor', worksId: 'none', folders: ['C:\\plants', 'C:\\docs'], foldersChanged: true, instructions: '', instructionsEdited: false,
    lists: { provider: { available: true, client: 'codex' }, model: { id: 'gpt-5', efforts: ['high'] }, presets: [{ id: 'executor' }], places: [{ id: 'none', cluster: null }] } };
  const app = { api, language: 'en', mode: 'map', disposed: false, store: { view: { sessions: [] } }, sessionUi: { setups: new Map([[`unit:${unit.id}`, model]]), change: new Map() } };
  await startUnitSession(app, { render() {}, post: async body => { posted.push(body); }, refresh: async () => {}, errorText: String, machine: () => 'DESKTOP' }, unit, 'Start with the list.');
  assert.equal(model.failed, null);
  const call = fixture.state.calls.find(item => item.path === '/units/:unitId/folders');
  assert.deepEqual(call.body, { machine: 'DESKTOP', folders: ['C:\\plants', 'C:\\docs'], expectedRevision: 'u1' });
  assert.deepEqual(fixture.state.unit.folders, ['C:\\plants', 'C:\\docs']);
  assert.deepEqual(posted, ['Start with the list.']);
  assert.equal(model.foldersChanged, false);
  // A card whose folders did not change sends nothing.
  fixture.state.calls.length = 0; model.busy = false;
  await startUnitSession(app, { render() {}, post: async () => {}, refresh: async () => {}, errorText: String, machine: () => 'DESKTOP' }, fixture.state.unit, 'Again.');
  assert.equal(fixture.state.calls.some(item => item.path === '/units/:unitId/folders'), false);
});

test('a stopped, failed, signed-out or silent turn is a bubble above the field with a close; closing it hides it for that turn (board 4-14)', async () => {
  const { renderStateLine, stateLineModel } = await import('../gui/app/session-chat.mjs');
  const { appendSessions } = await viewModule();
  const model = live => stateLineModel(live, { providerName: clientLabel, now: Date.parse(at(30)), alternative: null });
  for (const live of [{ kind: 'stopped', at: at(20) }, { kind: 'failed', at: at(20), client: 'codex' }, { kind: 'signedout', client: 'codex' }, { kind: 'working', quiet: true, at: at(20) }]) {
    const closed = [];
    const bubble = renderStateLine(document, model(live), () => {}, { onClose: () => closed.push(live.kind) });
    assert.equal(byAttr(bubble, 'data-action', 'session-close').length, 1, `${live.kind}: a close`);
    byAttr(bubble, 'data-action', 'session-close')[0].listeners.click();
    assert.deepEqual(closed, [live.kind]);
  }
  for (const live of [{ kind: 'working', at: at(20) }, { kind: 'waiting', at: at(20) }]) {
    assert.equal(byAttr(renderStateLine(document, model(live), () => {}, { onClose: () => {} }), 'data-action', 'session-close').length, 0, `${live.kind}: no close`);
  }
  assert.equal(byAttr(renderStateLine(document, model({ kind: 'stopped' }), () => {}), 'data-action', 'session-close').length, 0, 'no close where nothing closes it');
  // In the conversation: the bubble goes when closed and the redraw leaves it out; another turn brings it back.
  const unit = { id: 'project:plants:builder', unit: 'builder', role: 'executor', runsIn: { client: 'codex', model: 'gpt-5', effort: 'high' } };
  const make = live => ({ language: 'en', layout: 'phone', mode: 'map', root: { ownerDocument: document }, api: { now: () => Date.parse(at(30)) }, startAgents: { items: ITEMS, connectedClients: [CLAUDE, CODEX] },
    store: { view: { sessions: [{ id: 'r1', unitId: unit.id, client: 'codex', registeredAt: at(2), state: 'stopped', endedAt: at(20) }], machines: [] }, indexes: { units: new Map([[unit.id, { ...unit, live }]]), groups: new Map(), tasks: new Map() } },
    sessionUi: { setups: new Map(), open: new Set(), turns: new Map(), signingIn: new Set(), waits: new Map(), change: new Map(), templates: TEMPLATES, loading: null, tried: true } });
  const draw = (app, live) => { let renders = 0; const line = appendSessions(app, { machine: () => 'DESKTOP', render: () => { renders++; }, note() {} }, { unit: { ...unit, live }, transcript: document.createElement('div'), messages: [], appendMessage() {} }); return { line, renders: () => renders }; };
  const app = make({ kind: 'stopped', at: at(20) });
  const first = draw(app, { kind: 'stopped', at: at(20) });
  assert.match(copy(first.line), /Session stopped/);
  byAttr(first.line, 'data-action', 'session-close')[0].listeners.click();
  assert.equal(first.renders(), 1, 'the shell draws again');
  assert.equal(draw(app, { kind: 'stopped', at: at(20) }).line, null, 'closed: nothing above the field');
  assert.match(copy(draw(app, { kind: 'stopped', at: at(41) }).line), /Session stopped/, 'a later stop is a new bubble');
});

test('the bubbles say what the board says: the titles, the cause as the detail, one action; the silent turn keeps Keep waiting only', async () => {
  const { renderStateLine, stateLineModel } = await import('../gui/app/session-chat.mjs');
  const line = (live, language = 'en') => stateLineModel(live, { language, providerName: clientLabel, now: Date.parse(at(30)) });
  assert.deepEqual([line({ kind: 'stopped', at: at(20) }).title, line({ kind: 'stopped', at: at(20) }, 'es').title], ['Session stopped', 'Sesión detenida']);
  assert.deepEqual([line({ kind: 'signedout', client: 'codex' }).title, line({ kind: 'signedout', client: 'codex' }).detail], ['Signed out', `${clientLabel('codex')} is signed out.`]);
  assert.equal(line({ kind: 'signedout', client: 'codex' }, 'es').detail, `${clientLabel('codex', 'es')} sin sesión.`);
  // The detail is the real cause; the action follows it: Open Settings when the program is missing, Retry when trying again can work.
  const missing = line({ kind: 'failed', client: 'codex', detail: 'client_not_found', at: at(20) }), exited = line({ kind: 'failed', client: 'codex', detail: 'client_exited', at: at(20) });
  assert.deepEqual([missing.detail, missing.actions.map(item => item.id)], [`${clientLabel('codex')} was not found.`, ['open-settings']]);
  assert.deepEqual([exited.detail, exited.actions.map(item => item.id)], [`${clientLabel('codex')} closed before it finished.`, ['retry']]);
  const quiet = line({ kind: 'working', quiet: true, at: at(20) });
  assert.deepEqual(quiet.actions.map(item => item.id), ['keep-waiting']);
  assert.equal(quiet.two, undefined, 'one row, as the board');
  // A long detail stays one line: the whole of it is in the title attribute.
  const long = renderStateLine(document, { ...exited, detail: 'A cause that goes on and on about what the program did before it closed, far past one line.' }, () => {});
  assert.match(nodes(long).find(node => node.className === 'ss-sd').attributes.title, /far past one line/);
});

test('Folders under a project: the project\'s name is the Main row until the folders come as paths; removing it leaves the project', async () => {
  const { renderSetupBlock } = await setupModule();
  const removed = [];
  const model = await fill({ unit: { clusterId: PLANTS.id } });
  assert.equal(model.worksId, PLANTS.id);
  const block = renderSetupBlock(document, model, { onRemoveFolder: (path, options) => removed.push([path, options]) });
  assert.equal(byAttr(block, 'data-folder-project')[0].attributes['data-folder-project'], 'Plants');
  assert.equal(copy(byAttr(block, 'data-folder-main')[0]), 'Main');
  byAttr(block, 'data-action', 'remove-folder')[0].listeners.click();
  assert.deepEqual(removed, [[null, { project: true }]]);
  // With real paths the paths are the rows and the project's name is not one.
  const paths = renderSetupBlock(document, Object.assign(model, { folders: ['C:\plants'] }), {});
  assert.equal(byAttr(paths, 'data-folder-project').length, 0);
  assert.equal(byAttr(paths, 'data-folder').length, 1);
});

test('an open list is as wide as its field (4-01a..c: 352 px in the card), not as the card', async () => {
  const { placeSetupList } = await setupModule();
  const rect = (left, width, top = 100, height = 40) => ({ left, width, top, height, bottom: top + height, right: left + width });
  const style = {}, pop = { style, classList: { toggle() {} }, querySelector: () => null, closest: selector => selector === '.ss-setup' ? { getBoundingClientRect: () => rect(276, 386) } : { getBoundingClientRect: () => rect(293, 352), querySelector: () => ({ getBoundingClientRect: () => rect(293, 352, 120, 44) }) },
    getBoundingClientRect: () => ({ height: 200 }) };
  const panel = { ownerDocument: { defaultView: { innerHeight: 900 } }, querySelector: selector => selector === '.ss-pop' ? pop : selector === '.transcript' ? { getBoundingClientRect: () => rect(265, 418, 146, 600) } : null, querySelectorAll: () => [] };
  placeSetupList(panel);
  assert.deepEqual([style.left, style.width], ['293px', '352px']);
});

test('the Model and Effort lists are as wide as their row, left-aligned with it (M4.9); the search placeholder is "Search models"', async () => {
  const { placeSetupList } = await setupModule();
  const rect = (left, width, top = 100, height = 40) => ({ left, width, top, height, bottom: top + height, right: left + width });
  for (const [left, width] of [[293, 168], [493, 152]]) {
    const style = {}, field = { getBoundingClientRect: () => rect(left, width), querySelector: () => ({ getBoundingClientRect: () => rect(left, width, 120, 44) }) };
    const pop = { style, classList: { toggle() {} }, querySelector: () => null, getBoundingClientRect: () => ({ height: 200 }),
      closest: selector => selector === '.ss-setup' ? { getBoundingClientRect: () => rect(276, 386) } : selector === '.ss-grid' ? { getBoundingClientRect: () => rect(293, 352) } : field };
    const panel = { ownerDocument: { defaultView: { innerHeight: 900 } }, querySelector: selector => selector === '.ss-pop' ? pop : selector === '.transcript' ? { getBoundingClientRect: () => rect(265, 418, 146, 600) } : null, querySelectorAll: () => [] };
    placeSetupList(panel);
    assert.deepEqual([style.left, style.width], ['293px', '352px'], `the list opened from the field at ${left} spans the row`);
  }
  const { sessionText } = await import('../gui/app/session-copy.mjs');
  assert.equal(sessionText('en', 'searchModels'), 'Search models');
  assert.equal(sessionText('es', 'searchModels'), 'Buscar modelos');
});

test('a running turn has no bubble on the desktop (Stop is the field\'s Send, 4-14b); the phone keeps its line, and a silent turn keeps its bubble', async () => {
  const { appendSessions } = await viewModule();
  const unit = { id: 'project:plants:builder', unit: 'builder', role: 'executor', runsIn: { client: 'codex', model: 'gpt-5', effort: 'high' } };
  const draw = (layout, live) => {
    const app = { language: 'en', layout, mode: 'map', root: { ownerDocument: document }, api: { now: () => Date.parse(at(30)) }, startAgents: { items: ITEMS, connectedClients: [CLAUDE, CODEX] },
      store: { view: { sessions: [{ id: 'r1', unitId: unit.id, client: 'codex', registeredAt: at(2), state: 'registered' }], machines: [] }, indexes: { units: new Map([[unit.id, { ...unit, live }]]), groups: new Map(), tasks: new Map() } },
      sessionUi: { setups: new Map(), open: new Set(), turns: new Map(), signingIn: new Set(), waits: new Map(), change: new Map(), templates: TEMPLATES, loading: null, tried: true } };
    return appendSessions(app, { machine: () => 'DESKTOP', render() {}, note() {} }, { unit: { ...unit, live }, transcript: document.createElement('div'), messages: [], appendMessage() {} });
  };
  assert.equal(draw('desktop', { kind: 'working', at: at(20) }), null);
  assert.match(copy(draw('phone', { kind: 'working', at: at(20) })), /Working for/);
  assert.match(copy(draw('desktop', { kind: 'working', quiet: true, at: at(20) })), /No output for/);
});
