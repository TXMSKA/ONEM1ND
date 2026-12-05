// The final Map (package P5): projects only, the canvas menu of board 6-02, the bar of a pick (7-2), the New project dialog (6-02b, 6-02c),
// one table of provider names, and no word of the old model on a Map surface.
import assert from 'node:assert/strict';
import test from 'node:test';
import { clientLabel, renderClusterForm } from '../gui/app/clusters.mjs';
import { adoptInitialLayout, createMap, fitMap, renderMap } from '../gui/app/map.mjs';
import { buildCanvasModel } from '../gui/app/canvas-model.mjs';
import { START_COPY, startText } from '../gui/app/start-copy.mjs';
import { createStore } from '../gui/app/state.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

const unit = (id, name, role = 'executor', extra = {}) => ({ id, unit: name, role, status: 'idle', revision: `${name}-rev`, ...extra });
const UNITS = [unit('root:overseer', 'overseer', 'overseer'), unit('root:a', 'alpha'), unit('root:b', 'beta', 'overlord', { runsIn: { client: 'claude', model: 'm' } }),
  unit('root:c', 'gamma', 'executor', { runsIn: { client: 'ollama', model: 'm' } }), unit('root:loose', 'loose')];
const PROJECTS = [{ id: 'plants', title: 'Plants', members: ['root:a', 'root:b'], link: { kind: 'folder', path: 'C:\\plants' } },
  { id: 'garden', title: 'Garden', members: ['root:c'], link: { kind: 'none' } }];

function world({ language = 'en', capabilities = ['layout.write', 'unit.create', 'chat.manage'], extra = {} } = {}) {
  const { document, host } = createDom({ language });
  const store = createStore();
  store.view = { settings: { language }, waiting: [], sessions: [], units: UNITS,
    projects: [{ id: 'shop', title: 'shop', available: true }], editors: [{ id: 'cart', kind: 'blueprint', title: 'Cart flow' }] };
  for (const item of UNITS) store.indexes.units.set(item.id, item);
  for (const item of PROJECTS) store.indexes.groups.set(item.id, item);
  // Everything the old canvas could hold besides agents and projects: it must not be drawn.
  store.indexes.canvasCards.set('note', { id: 'note', kind: 'note', title: 'Shipping', text: 'Free shipping waits.' });
  store.indexes.canvasCards.set('repo', { id: 'repo', kind: 'repository', title: 'shop', resourceId: 'shop' });
  store.indexes.canvasCards.set('board', { id: 'board', kind: 'board', title: 'Cart flow', resourceId: 'cart' });
  store.indexes.canvasGroups.set('frame', { id: 'frame', title: 'Team', members: ['agent:root:a'] });
  store.layout = { layout: { nodes: {}, cards: {}, frames: {}, groups: {} }, revision: 'layout-r1' };
  store.capabilities = capabilities;
  const map = createMap({ store });
  const menus = [];
  Object.assign(map, { persist: false, openMenu: spec => menus.push(spec), onNewConversation() {}, onDelete() {}, ...extra });
  renderMap(document, host, map);
  return { document, host, store, map, menus };
}

// Every string a node shows or names: its text and the attributes that are read aloud or shown on hover.
function strings(node, found = []) {
  if (node.textValue) found.push(node.textValue);
  for (const name of ['aria-label', 'title', 'placeholder']) { const value = node.getAttribute?.(name); if (value) found.push(value); }
  for (const child of node.children ?? []) strings(child, found);
  return found;
}
const OLD_WORDS = /\b(cluster|clusters|hierarchy|group)\b|cl[uú]ster|jerarqu[ií]a|\bgrupo|agrupar/i;

test('the Map renders projects, the agents in them and notes, and nothing else', () => {
  const w = world();
  assert.deepEqual(w.host.querySelectorAll('[data-project-frame]').map(node => node.getAttribute('data-project-frame')).sort(), ['garden', 'plants']);
  assert.deepEqual(w.host.querySelectorAll('[data-kind="agent"]').map(node => node.getAttribute('data-card-ref')).sort(), ['agent:root:a', 'agent:root:b', 'agent:root:c']);
  // An agent in no project, the Overseer, a repository, a board and a frame of the canvas are not drawn; a note is (board M8.8).
  assert.ok(w.host.querySelector('[data-card-ref="note:note"]'));
  for (const ref of ['agent:root:loose', 'agent:root:overseer', 'repository:repo', 'board:board']) assert.equal(w.host.querySelector(`[data-card-ref="${ref}"]`), null, ref);
  assert.equal(w.host.querySelectorAll('[data-canvas-group]').length, 0);
  assert.equal(w.host.querySelectorAll('[data-card-ref]').filter(node => !['agent', 'note'].includes(node.getAttribute('data-kind'))).length, 0);
  assert.equal(w.map.canvasModel.frames.length, 0);
  // Each project has its name and its folder; a project with no folder says nothing about one.
  assert.equal(w.host.querySelector('[data-project-title="plants"]').children[0].textContent, 'Plants');
  assert.equal(w.host.querySelectorAll('.canvas-project-path').map(node => node.textContent).join(), 'C:\\plants');
  // A project holds the agents of its record, in the places the board gives: 20 px in, 52 px down, 304 px apart.
  const model = buildCanvasModel({ units: UNITS, groups: PROJECTS, layout: {} });
  const plants = model.projects.find(project => project.id === 'plants');
  assert.deepEqual(model.byRef.get('agent:root:a').box, { x: 20, y: 52, w: 196, h: 88, round: false });
  assert.deepEqual(model.byRef.get('agent:root:b').box, { x: 324, y: 52, w: 196, h: 88, round: false });
  assert.deepEqual(plants.bounds, { x: 0, y: 0, w: 540, h: 156 });
  assert.deepEqual(model.projects.find(project => project.id === 'garden').bounds, { x: 0, y: 176, w: 540, h: 156 }, 'the next project is 20 px under it');
});

test('a project with no agent says so with Add agent, and a folded one is a chip with its count', () => {
  const empty = world();
  empty.store.indexes.groups.set('empty', { id: 'empty', title: 'Empty', members: [], link: { kind: 'none' } });
  renderMap(empty.document, empty.host, empty.map);
  assert.equal(empty.host.querySelector('[data-project-add="empty"]').children[1].textContent, 'Add agent');
  const folded = world();
  folded.map.saved.groups['cluster:plants'] = { collapsed: true };
  renderMap(folded.document, folded.host, folded.map);
  assert.equal(folded.host.querySelector('[data-card-ref="agent:root:a"]'), null, 'a folded project draws no card');
  assert.equal(folded.host.querySelector('[data-project-title="plants"]').children[1].textContent, '2 agents');
  assert.deepEqual(folded.map.canvasModel.projects.find(project => project.id === 'plants').bounds, { x: 0, y: 0, w: 300, h: 44 });
});

for (const [language, words] of [['en', ['Conversation', 'Note', 'Project', 'Paste', 'Fit']], ['es', ['Conversación', 'Nota', 'Proyecto', 'Pegar', 'Ajustar']]]) {
  test(`the canvas menu has the entries and the order of board 6-02 in ${language}`, () => {
    // The app adds the New project entry; the canvas places it after Note and before Paste.
    const extra = { extraCanvasItems: () => [{ id: 'new-cluster', glyph: 'plus', label: startText(language, 'menuNewCluster'), accessibleLabel: startText(language, 'menuNewClusterFull'), run() {} }] };
    const w = world({ language, extra });
    w.host.dispatch('contextmenu', { clientX: 500, clientY: 400, button: 2 });
    assert.equal(w.menus.length, 1);
    assert.deepEqual(w.menus[0].items.map(item => item.id), ['new-conversation', 'new-note', 'new-cluster', 'paste', 'fit']);
    assert.deepEqual(w.menus[0].items.map(item => item.label), words);
    assert.deepEqual(w.menus[0].items.map(item => item.glyph), ['chats', 'document', 'folder', 'document', 'focus']);
    assert.equal(w.menus[0].items.some(item => item.rule), false, 'one list, no rules');
    assert.equal(w.menus[0].label, language === 'es' ? 'Mapa' : 'Map');
  });
}

test('the canvas menu offers creating the Overseer between Project and Paste, and no Group, Repository or Board', () => {
  const extra = { extraCanvasItems: () => [{ id: 'create-overseer', label: 'Overseer', run() {} }, { id: 'new-cluster', label: 'Project', run() {} }] };
  const w = world({ extra });
  w.host.dispatch('contextmenu', { clientX: 500, clientY: 400, button: 2 });
  assert.deepEqual(w.menus[0].items.map(item => item.id), ['new-conversation', 'new-note', 'new-cluster', 'create-overseer', 'paste', 'fit']);
});

for (const [language, expected] of [['en', ['3 selected', 'Message', 'Move', 'Delete']], ['es', ['3 seleccionados', 'Mensaje', 'Mover', 'Eliminar']]]) {
  test(`the bar of a pick says how many and offers Message, Move and Delete in ${language}`, () => {
    const w = world({ language });
    w.map.selection = new Set(['root:a', 'root:b', 'root:c']);
    renderMap(w.document, w.host, w.map);
    const bar = w.host.querySelector('[data-canvas-ui="selection"]');
    assert.deepEqual([bar.children[0].textContent, ...bar.querySelectorAll('button').map(button => button.children[1].textContent)], expected);
    assert.deepEqual(bar.querySelectorAll('button').map(button => button.getAttribute('data-action')), ['canvas-message', 'canvas-move', 'canvas-delete']);
    assert.equal(bar.getAttribute('aria-label'), expected[0]);
    assert.equal(w.host.querySelector('[data-action="canvas-group"]'), null, 'no Group');
  });
}

for (const [language, expected] of [['en', ['New project', 'Name', 'Folder', 'Browse', 'Cancel', 'Create']], ['es', ['Proyecto nuevo', 'Nombre', 'Carpeta', 'Examinar', 'Cancelar', 'Crear']]]) {
  test(`the New project dialog has a name, a folder with Browse, Cancel and Create in ${language}`, () => {
    const { document } = createDom({ language });
    const calls = [];
    const model = { language, title: '', path: '', linkKind: 'none' };
    const actions = { onName: value => { model.title = value; }, onPath: value => { model.path = value; }, onLinkKind: kind => { model.linkKind = kind; calls.push(kind); }, onCancel() {}, onCreate() {}, onBrowse() {} };
    const form = renderClusterForm(document, model, actions);
    const words = [form.querySelector('h2').textContent, ...form.querySelectorAll('.field-label').map(node => node.textContent), ...form.querySelectorAll('button').map(node => node.textContent)];
    assert.deepEqual(words, expected);
    assert.deepEqual(form.querySelectorAll('input').map(node => node.getAttribute('name')), ['title', 'path']);
    assert.equal(form.querySelector('[name="path"]').getAttribute('placeholder'), language === 'es' ? 'Sin carpeta todavía' : 'No folder yet');
    const create = form.querySelector('[data-action="create-cluster"]');
    assert.equal(create.disabled, true, 'there is no project without a folder');
    // A folder written makes it a project with a folder link and lets Create through; the fields of the old form are gone.
    const path = form.querySelector('[name="path"]'); path.value = 'C:\\garden'; path.fire('input', {});
    assert.equal(create.disabled, false);
    assert.deepEqual(calls, ['folder']);
    for (const old of ['choose-repository', 'choose-folder', 'choose-none']) assert.equal(form.querySelector(`[data-action="${old}"]`), null, old);
    // With no folder picker the app has, Browse is not drawn at all.
    const bare = renderClusterForm(document, { language, title: '', path: '', linkKind: 'none' }, { ...actions, onBrowse: undefined });
    assert.equal(bare.querySelector('[data-action="browse-folder"]'), null);
    // The folder is said to be empty only when the app says so.
    const said = renderClusterForm(document, { language, title: 'Garden', path: 'C:\\garden', linkKind: 'folder', folderEmpty: true }, actions);
    assert.equal(said.querySelector('.start-hint').textContent, language === 'es' ? 'La carpeta está vacía.' : 'The folder is empty.');
  });
}

test('clientLabel returns the five provider names for the five client ids, in both languages', () => {
  const names = { claude: 'Claude', codex: 'OpenAI', cursor: 'Cursor', ollama: 'Ollama', lyra: 'Lyra' };
  for (const language of ['en', 'es']) for (const [id, name] of Object.entries(names)) assert.equal(clientLabel(id, language), name, `${id} ${language}`);
  // The card reads the same function: a project's agent shows the provider, not the role or the model.
  const w = world();
  assert.equal(w.host.querySelector('[data-card-ref="agent:root:b"]').children[1].children[1].textContent, 'Claude');
  assert.equal(w.host.querySelector('[data-card-ref="agent:root:c"]').children[1].children[1].textContent, 'Ollama');
});

test('"cluster", "Hierarchy" and "Group" appear in no string a Map surface renders, in English or Spanish', () => {
  for (const language of ['en', 'es']) {
    const extra = { extraCanvasItems: () => [{ id: 'new-cluster', label: startText(language, 'menuNewCluster'), accessibleLabel: startText(language, 'menuNewClusterFull'), run() {} }] };
    const w = world({ language, extra });
    w.map.selection = new Set(['root:a', 'root:b', 'root:c']);
    renderMap(w.document, w.host, w.map);
    const shown = strings(w.host);
    w.host.dispatch('contextmenu', { clientX: 500, clientY: 400, button: 2 });
    for (const item of w.menus[0].items) shown.push(item.label, item.accessibleLabel ?? '', item.hint ?? '');
    shown.push(w.menus[0].label);
    const { document } = createDom({ language });
    shown.push(...strings(renderClusterForm(document, { language, title: '', path: '', linkKind: 'none', folderEmpty: true }, { onName() {}, onPath() {}, onLinkKind() {}, onCancel() {}, onCreate() {}, onBrowse() {} })));
    // The words the app's own menus, dialogs and toasts on the Map take from the copy table.
    const keys = ['menuLabel', 'mapMenuLabel', 'menuOpen', 'menuOpenChat', 'menuConnect', 'menuMove', 'menuNewAgent', 'menuNewAgentFull', 'menuNewAgentMap', 'menuNewAgentMapFull', 'menuNewCluster', 'menuNewClusterFull',
      'menuNeedsCluster', 'menuNeedsClusterFull', 'menuFit', 'menuRename', 'menuRemove', 'menuRemoveLink', 'menuDelete', 'menuCollapse', 'menuExpand', 'menuNewReport', 'menuNewReportFull',
      'newCluster', 'newClusterHint', 'name', 'folder', 'browse', 'noFolderYet', 'folderEmpty', 'create', 'cancel', 'clusterCreated', 'renameCluster', 'drag', 'inside', 'moveTitle', 'moveTo',
      'detachTitle', 'detachBody', 'detachConfirm', 'detached', 'undo', 'dropMenuLabel', 'mapConversation', 'mapNote', 'mapPaste', 'mapFit', 'mapMenu', 'mapSelected', 'mapSelectedOne', 'mapMessage',
      'mapMove', 'mapDelete', 'mapSelection', 'mapAddAgent', 'mapProjectAgents', 'mapProjectAgentOne', 'mapNoFolder', 'mapProjectActions', 'mapRenameProject', 'clientClaude', 'clientCodex', 'clientCursor', 'clientLyra'];
    for (const key of keys) {
      assert.ok(START_COPY[key], key);
      shown.push(startText(language, key, { name: 'X', count: 2, cluster: 'X' }));
    }
    assert.ok(shown.length > 60);
    for (const text of shown) assert.equal(OLD_WORDS.test(text), false, `${language}: ${text}`);
  }
});

// ---- follow-up: notes, the far view, wire labels, the trace of a removed wire, states, the menu opened with the pointer, the first fit

test('the first fit is repeated when the saved places arrive while the view is still the fitted one', async () => {
  const { document, host } = createDom();
  const store = createStore();
  store.view = { settings: { language: 'en' }, waiting: [], sessions: [], units: UNITS };
  for (const item of UNITS) store.indexes.units.set(item.id, item);
  store.indexes.groups.set('plants', PROJECTS[0]);
  store.capabilities = ['layout.write'];
  const map = createMap({ store });
  renderMap(document, host, map);
  const rect = { left: 0, top: 0, width: 1000, height: 700 };
  const first = { ...fitMap(map, rect) };
  assert.equal(map.autoFit, true);
  // The places the service saved arrive after the first fit: the agents stand far from where the default grid put them.
  const saved = { layout: { nodes: { 'root:a': { x: 3000, y: 2000 }, 'root:b': { x: 3304, y: 2000 } }, cards: {}, groups: {} }, revision: 'layout-r1' };
  assert.equal(adoptInitialLayout(map, saved), true);
  assert.equal(map.refit, true);
  store.layout = saved;
  renderMap(document, host, map);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.notDeepEqual(map.view, first, 'the view moved to the content');
  const bounds = map.canvasModel.projects[0].bounds, view = map.view;
  assert.deepEqual(bounds, { x: 2980, y: 1948, w: 540, h: 156 });
  assert.ok(Math.abs((bounds.x + bounds.w / 2) * view.zoom + view.x - 500) < 1 && Math.abs((bounds.y + bounds.h / 2) * view.zoom + view.y - 350) < 1, 'the project is in the middle of the stage');
  // Once the person has moved the view, a later arrival leaves it alone.
  map.autoFit = false;
  assert.equal(adoptInitialLayout(map, { ...saved, revision: 'layout-r2' }), false);
});

test('a note is drawn beside the projects, to the right of them', () => {
  const w = world();
  const note = w.map.canvasModel.byRef.get('note:note');
  assert.ok(note);
  const right = Math.max(...w.map.canvasModel.projects.map(project => project.bounds.x + project.bounds.w));
  assert.ok(note.x >= right + 40, 'the note stands clear of every project');
  assert.deepEqual([note.width, note.height], [176, 56]);
});

test('more than four projects stand in two columns, so that all of them can be seen at once', () => {
  const projects = Array.from({ length: 12 }, (_, index) => ({ id: `p${index}`, title: `P${index}`, members: [], link: { kind: 'none' } }));
  const model = buildCanvasModel({ units: [], groups: projects, layout: {} });
  assert.deepEqual(model.projects.slice(0, 3).map(project => [project.bounds.x, project.bounds.y]), [[0, 0], [560, 0], [0, 176]]);
  assert.equal(Math.max(...model.projects.map(project => project.bounds.y + project.bounds.h)), 5 * 176 + 156);
  const few = buildCanvasModel({ units: [], groups: projects.slice(0, 4), layout: {} });
  assert.deepEqual(few.projects.map(project => project.bounds.x), [0, 0, 0, 0], 'up to four stay in one column');
});

for (const [language, lead, reports] of [['en', 'Lead', 'Reports to'], ['es', 'Líder', 'Reporta a']]) {
  test(`a wire says Lead on the way to the agent it leads and Reports to on the way back in ${language}`, () => {
    const w = world({ language });
    w.store.indexes.units.set('root:b', { ...UNITS[2], leadId: 'root:a' });
    w.store.indexes.canvasConnections.set('e1', { id: 'e1', kind: 'handoff', from: 'agent:root:a', to: 'agent:root:b' });
    w.store.indexes.canvasConnections.set('e2', { id: 'e2', kind: 'handoff', from: 'agent:root:b', to: 'agent:root:a' });
    w.store.indexes.canvasConnections.set('e3', { id: 'e3', kind: 'handoff', from: 'agent:root:a', to: 'agent:root:c' });
    renderMap(w.document, w.host, w.map);
    assert.equal(w.host.querySelector('[data-connection-label="e1"]').textContent, lead);
    assert.equal(w.host.querySelector('[data-connection-label="e2"]').textContent, reports);
    assert.equal(w.host.querySelector('[data-connection-label="e3"]'), null, 'a wire between two agents with no lead between them says nothing');
    // Zoomed out the labels are not drawn.
    w.map.view.zoom = 0.5; w.map.canvasFar = { value: 1, goal: true };
    renderMap(w.document, w.host, w.map);
    assert.equal(w.host.querySelectorAll('[data-connection-label]').length, 0);
  });
}

test('a removed wire stays as a dashed trace for ten seconds, and is gone when the wire is back', () => {
  const w = world();
  w.map.ghostWires = [{ id: 'gone', kind: 'handoff', d: 'M0 0L10 10', at: Date.now() }, { id: 'old', kind: 'handoff', d: 'M0 0L10 10', at: Date.now() - 20000 }];
  renderMap(w.document, w.host, w.map);
  assert.ok(w.host.querySelector('[data-ghost="gone"]'));
  assert.match(w.host.querySelector('[data-ghost="gone"]').getAttribute('class'), /canvas-ghost/);
  assert.equal(w.host.querySelector('[data-ghost="old"]'), null);
  w.store.indexes.canvasConnections.set('gone', { id: 'gone', kind: 'handoff', from: 'agent:root:a', to: 'agent:root:b' });
  renderMap(w.document, w.host, w.map);
  assert.equal(w.host.querySelector('[data-ghost="gone"]'), null, 'Undo brings the wire back and the trace goes');
});

test('a card shows its state, and one that arrives reads Arriving while it settles in', async () => {
  const w = world();
  assert.equal(w.host.querySelector('[data-card-ref="agent:root:a"]').getAttribute('data-status'), 'idle');
  w.store.indexes.units.set('root:d', unit('root:d', 'delta'));
  w.store.indexes.groups.set('plants', { ...PROJECTS[0], members: [...PROJECTS[0].members, 'root:d'] });
  renderMap(w.document, w.host, w.map);
  const arriving = w.host.querySelector('[data-card-ref="agent:root:d"]');
  assert.equal(arriving.getAttribute('data-arriving'), 'true');
  assert.equal(arriving.querySelector('.canvas-activity').children[1].textContent, 'Arriving');
  assert.equal(w.host.querySelector('[data-card-ref="agent:root:a"]').getAttribute('data-arriving'), null, 'the cards that were there do not');
  await new Promise(resolve => setTimeout(resolve, 760));
  assert.equal(w.host.querySelector('[data-card-ref="agent:root:d"]').getAttribute('data-arriving'), null, 'after 700 ms it is a card like the others');
});

test('a menu opened with the pointer says so, and one opened with the keyboard does not', () => {
  const w = world();
  w.host.dispatch('contextmenu', { clientX: 500, clientY: 400, button: 2 });
  assert.equal(w.menus.at(-1).pointer, true);
  w.host.dispatch('contextmenu', { clientX: 0, clientY: 0, button: 2 });
  assert.equal(w.menus.at(-1).pointer, false);
});

test('the name of a project keeps a readable size when the Map is zoomed out', () => {
  const w = world();
  w.map.view.zoom = 1;
  renderMap(w.document, w.host, w.map);
  assert.equal(w.host.querySelector('.canvas-project-head').style.transform ?? '', '');
  w.map.view.zoom = 0.5; w.map.canvasFar = { value: 1, goal: true };
  renderMap(w.document, w.host, w.map);
  assert.equal(w.host.querySelector('.canvas-project-head').style.transform, 'scale(2)');
});
