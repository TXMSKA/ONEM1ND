// Package P7: the project panel (board 6-08a to 6-08e, 6-11), the folders of an agent (5-3 to 5-5) and the pending cards (5-2).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi, createOperation, request } from '../gui/app/api.mjs';
import * as start from '../gui/app/start-api.mjs';
import { projectAgents, projectResources, renderProjectPanel } from '../gui/app/project-panel.mjs';
import { foldersNote, renderAgentFolders, renderPendingPanel } from '../gui/app/agent-details.mjs';
import { text } from '../gui/app/i18n.mjs';
import { createDom } from './canvas-dom-fixture.mjs';
import { world } from './history-fixture.mjs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const all = (node, match, out = []) => { if (node.tagName && match(node)) out.push(node); for (const child of node.children ?? []) all(child, match, out); return out; };
const first = (node, match) => all(node, match)[0];
const attr = (node, name) => node.getAttribute?.(name);
const byAttr = (root, name, value) => all(root, node => attr(node, name) === value);
const press = node => { assert.ok(node, 'a control to press'); for (const run of node.listeners.get('click') ?? []) run({ preventDefault() {}, target: node }); };
const words = node => node.textContent;

const unit = (id, name, role = 'executor', client = 'claude', extra = {}) => ({ id, unit: name, role, removed: false, runsIn: { client }, ...extra });
const SHOP = { id: 'shop', title: 'Shop', link: { kind: 'repository', projectId: 'shop' }, members: ['root:cashier', 'root:tester'], deleted: false, revision: 'r1' };
const UNITS = [unit('root:cashier', 'Cashier', 'overlord', 'claude'), unit('root:tester', 'Tester', 'executor', 'codex', { leadId: 'root:cashier' })];
const EDITORS = [
  { id: 'b1', kind: 'blueprint', project: 'shop', title: 'Checkout' }, { id: 't1', kind: 'void', project: 'shop', title: 'Return policy' },
  { id: 'b2', kind: 'blueprint', project: 'plants', title: 'Watering plan' },
];
const model = (extra = {}, language = 'en') => ({ language, cluster: SHOP, units: UNITS, link: { clusterId: 'shop', localPath: 'C:\\shop' }, editors: [], tab: 'agents', ...extra });

test('6-08a the panel of a project with few agents: name, count, two tabs, its folder with Change, its agents with the lead first', () => {
  for (const [language, count, tabs, folder, change, lead] of [['en', '2 agents', ['Agents', 'Resources'], 'Folder', 'Change', 'Lead'], ['es', '2 agentes', ['Agentes', 'Recursos'], 'Carpeta', 'Cambiar', 'Líder']]) {
    const { document } = createDom({ language });
    const panel = renderProjectPanel(document, model({}, language), {});
    assert.equal(words(first(panel, node => node.tagName === 'H2')), 'Shop');
    assert.equal(words(first(panel, node => node.className === 'o-cs')), count);
    assert.deepEqual(all(panel, node => node.className === 'session-tab').map(words), tabs);
    assert.deepEqual(all(panel, node => node.className === 'session-tab').map(node => attr(node, 'aria-selected')), ['true', 'false']);
    assert.equal(words(first(panel, node => node.className === 'nx-label').children[0]), folder);
    assert.equal(words(first(panel, node => attr(node, 'data-action') === 'project-change-folder')), change);
    assert.equal(words(first(panel, node => node.className === 'nx-path')), 'C:\\shop');
    const rows = byAttr(panel, 'data-project-list', 'agents')[0].children;
    assert.deepEqual(rows.map(row => [words(first(row, node => node.tagName === 'B')), words(first(row, node => node.tagName === 'SMALL'))]), [['Cashier', 'Claude'], ['Tester', 'OpenAI']]);
    assert.deepEqual(rows.map(row => all(row, node => node.className === 'nx-tag').map(words)), [[lead], []]);
    assert.equal(byAttr(panel, 'data-project-list', 'agents')[0].className, 'nx-box', 'two rows do not scroll');
  }
  assert.deepEqual(projectAgents(SHOP, UNITS).map(item => item.id), ['root:cashier', 'root:tester']);
});

test('6-08b many agents: the list scrolls from the twelfth, the count says all of them', () => {
  const { document } = createDom();
  const many = Array.from({ length: 13 }, (_, i) => unit(`root:a${i}`, `Agent ${String(i).padStart(2, '0')}`, i === 0 ? 'overlord' : 'executor'));
  const panel = renderProjectPanel(document, model({ cluster: { ...SHOP, members: many.map(item => item.id) }, units: many }), {});
  assert.equal(words(first(panel, node => node.className === 'o-cs')), '13 agents');
  const list = byAttr(panel, 'data-project-list', 'agents')[0];
  assert.equal(list.className, 'nx-box scrolls'); assert.equal(list.children.length, 13);
  const eleven = renderProjectPanel(document, model({ cluster: { ...SHOP, members: many.slice(0, 11).map(item => item.id) }, units: many }), {});
  assert.equal(byAttr(eleven, 'data-project-list', 'agents')[0].className, 'nx-box');
  assert.equal(words(first(renderProjectPanel(document, model({ cluster: { ...SHOP, members: ['root:cashier'] } }), {}), node => node.className === 'o-cs')), '1 agent');
});

test('6-08c to 6-08e and 6-11 Resources: none, few and many, only this project\'s boards and texts, each with Open', () => {
  const opened = [];
  for (const [language, none, board, textKind, open] of [['en', 'No boards or texts yet.', 'Blueprint', 'Void', 'Open'], ['es', 'Todavía no hay tableros ni textos.', 'Blueprint', 'Void', 'Abrir']]) {
    const { document } = createDom({ language });
    const empty = renderProjectPanel(document, model({ tab: 'resources', editors: [EDITORS[2]] }, language), {});
    assert.equal(words(first(empty, node => attr(node, 'data-project-empty') === 'resources')), none, 'another project\'s board is not listed');
    assert.equal(all(empty, node => attr(node, 'data-folder')).length, 1, 'the folder shows on this tab too');
    const few = renderProjectPanel(document, model({ tab: 'resources', editors: EDITORS }, language), { onOpenResource: item => opened.push(item.id) });
    assert.deepEqual(all(few, node => node.className === 'session-tab').map(node => attr(node, 'aria-selected')), ['false', 'true']);
    const rows = byAttr(few, 'data-project-list', 'resources')[0].children;
    assert.deepEqual(rows.map(row => [words(first(row, node => node.tagName === 'B')), words(first(row, node => node.tagName === 'SMALL')), attr(row, 'data-resource-kind')]), [['Checkout', board, 'blueprint'], ['Return policy', textKind, 'void']]);
    assert.deepEqual(rows.map(row => words(first(row, node => attr(node, 'data-action') === 'project-open-resource'))), [open, open]);
    press(first(rows[1], node => attr(node, 'data-action') === 'project-open-resource'));
    const lots = Array.from({ length: 14 }, (_, i) => ({ id: `x${i}`, kind: i % 2 ? 'void' : 'blueprint', project: 'shop', title: `Item ${i}` }));
    assert.equal(byAttr(renderProjectPanel(document, model({ tab: 'resources', editors: lots }, language), {}), 'data-project-list', 'resources')[0].className, 'nx-box scrolls');
  }
  assert.deepEqual(opened, ['t1', 't1']);
  assert.deepEqual(projectResources(SHOP, EDITORS).map(item => item.id), ['b1', 't1']);
  assert.deepEqual(projectResources({ ...SHOP, link: { kind: 'folder', folderId: 'x' } }, EDITORS), [], 'a project with no repository name owns no resource');
});

test('the tabs switch in the panel and tell the caller', () => {
  const { document } = createDom();
  const seen = [], m = model({ editors: EDITORS });
  const panel = renderProjectPanel(document, m, { onTab: key => seen.push(key) });
  assert.equal(all(panel, node => attr(node, 'data-project-list') === 'agents').length, 1);
  press(first(panel, node => attr(node, 'data-action') === 'project-tab-resources'));
  assert.equal(all(panel, node => attr(node, 'data-project-list') === 'resources').length, 1);
  assert.equal(attr(panel, 'data-agent-tab'), 'resources');
  press(first(panel, node => attr(node, 'data-action') === 'project-tab-agents'));
  assert.deepEqual(seen, ['resources', 'agents']);
});

test('a project with no folder says so and offers Link folder; one whose folder is not here says that', () => {
  const { document } = createDom();
  const none = renderProjectPanel(document, model({ cluster: { ...SHOP, link: { kind: 'none' } }, link: null }), {});
  assert.equal(words(first(none, node => attr(node, 'data-folder-state') === 'none')), 'No folder');
  assert.equal(words(first(none, node => attr(node, 'data-action') === 'link-folder')), 'Folder');
  assert.equal(all(none, node => attr(node, 'data-action') === 'project-remove-folder').length, 0);
  const missing = renderProjectPanel(document, model({ link: { clusterId: 'shop', localPath: null } }), {});
  assert.equal(attr(first(missing, node => attr(node, 'data-folder-state')), 'data-folder-state'), 'missing');
});

test('a folder is linked, changed and removed through the routes, and the panel reads the path', async t => {
  const w = await world(t);
  const folder = path.join(w.fixture.root, 'plants'), other = path.join(w.fixture.root, 'garden');
  await mkdir(folder, { recursive: true }); await mkdir(other, { recursive: true });
  await writeFile(path.join(folder, 'seed.txt'), 'Kept.\n');
  const api = createApi({ location: { origin: `http://127.0.0.1:${w.port}`, hash: '' }, fetch }); api.token = w.token;
  const calls = [];
  const project = (await start.createCluster(api, { title: 'Plants', parentId: null, link: { kind: 'none' }, machine: w.machine })).data;
  const reread = async () => {
    const cluster = (await request(api, 'GET', '/clusters/:clusterId', { params: { clusterId: project.id }, query: { machine: w.machine } })).data;
    const report = (await request(api, 'GET', '/settings/projects', { query: { machine: w.machine } })).data;
    return { cluster, link: report.clusterLinks.find(item => item.clusterId === project.id), report };
  };
  let state = await reread();
  const { document } = createDom();
  const draw = () => renderProjectPanel(document, { language: 'en', cluster: state.cluster, units: [], link: state.link, editors: [], tab: 'agents' }, {
    onChange: async () => {
      const directory = state.cluster.link.kind === 'none' ? folder : other;
      const made = await start.createClusterLink(api, { machine: w.machine, kind: 'folder', path: directory, expectedReportRevision: state.report.revision }); calls.push('POST /cluster-links');
      const patch = createOperation({ method: 'PATCH', path: '/clusters/:clusterId', params: { clusterId: project.id }, body: { machine: w.machine, link: made.data.link, expectedRevision: state.cluster.revision } }); await request(api, patch.method, patch.path, { operation: patch }); calls.push('PATCH /clusters/:id');
      state = await reread();
    },
  });
  let panel = draw();
  assert.equal(words(first(panel, node => attr(node, 'data-folder-state'))), 'No folder');
  await first(panel, node => attr(node, 'data-action') === 'link-folder').listeners.get('click')[0]({}); // Link folder
  panel = draw();
  assert.equal(words(first(panel, node => node.className === 'nx-path')), folder);
  // Change: the panel's Change button takes the other folder.
  await first(panel, node => attr(node, 'data-action') === 'project-change-folder').listeners.get('click')[0]({});
  panel = draw();
  assert.equal(words(first(panel, node => node.className === 'nx-path')), other);
  // The panel has only Change (board 6-08). The route that removes the link still works and the files stay where they were.
  assert.equal(all(panel, node => attr(node, 'data-action') === 'project-remove-folder').length, 0);
  await start.removeClusterLink(api, project.id, { machine: w.machine, expectedRevision: state.cluster.revision }); calls.push('DELETE /cluster-links/:id'); state = await reread();
  panel = draw();
  assert.equal(words(first(panel, node => attr(node, 'data-folder-state'))), 'No folder');
  assert.deepEqual(calls, ['POST /cluster-links', 'PATCH /clusters/:id', 'POST /cluster-links', 'PATCH /clusters/:id', 'DELETE /cluster-links/:id']);
  assert.equal((await w.get(`/clusters/${project.id}?machine=${w.machine}`)).json.data.link.kind, 'none');
});

test('5-3a to 5-3d the folders of an agent: none, one, four; Main on the first; Changes and Editor beside each; Ask first', () => {
  for (const [language, labels] of [['en', { folders: 'Folders', add: 'Add', none: 'No folder', main: 'Main', changes: 'Changes', editor: 'Editor', ask: 'Ask first', facts: ['Role', 'Provider', 'Project'], noProject: 'No project' }],
    ['es', { folders: 'Carpetas', add: 'Agregar', none: 'Sin carpeta', main: 'Principal', changes: 'Cambios', editor: 'Editor', ask: 'Preguntar antes', facts: ['Rol', 'Proveedor', 'Proyecto'], noProject: 'Sin proyecto' }]]) {
    const { document } = createDom({ language });
    const fact = { role: 'Writer', provider: 'Claude', project: null };
    const none = renderAgentFolders(document, { language, folders: [], ...fact }, {});
    assert.equal(words(first(none, node => attr(node, 'data-folders-none'))), labels.none);
    assert.equal(words(first(none, node => node.className === 'nx-label').children[0]), labels.folders);
    assert.equal(words(first(none, node => attr(node, 'data-action') === 'folder-add')), labels.add);
    assert.deepEqual(all(none, node => node.className === 'fact-label').map(words), labels.facts);
    assert.equal(words(all(none, node => node.className === 'fact-value')[2]), labels.noProject);
    const removed = [], changed = [], edited = [];
    const four = renderAgentFolders(document, { language, folders: ['C:\\plants', 'C:\\plants-api', 'C:\\design\\plants', 'C:\\shared\\icons'], askFirst: true, ...fact, project: 'Plants' }, { onRemove: p => removed.push(p), onChanges: p => changed.push(p), onEditor: p => edited.push(p) });
    const rows = all(four, node => attr(node, 'data-folder'));
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map(row => all(row, node => node.className === 'nx-tag').length), [1, 0, 0, 0]);
    assert.equal(words(first(rows[0], node => node.className === 'nx-tag')), labels.main);
    assert.deepEqual(rows.map(row => all(row, node => attr(node, 'data-action') === 'folder-changes' || attr(node, 'data-action') === 'folder-editor').map(words)), rows.map(() => [labels.changes, labels.editor]));
    press(first(rows[2], node => attr(node, 'data-action') === 'folder-remove')); press(first(rows[1], node => attr(node, 'data-action') === 'folder-changes')); press(first(rows[3], node => attr(node, 'data-action') === 'folder-editor'));
    assert.deepEqual([removed, changed, edited], [['C:\\design\\plants'], ['C:\\plants-api'], ['C:\\shared\\icons']]);
    assert.equal(attr(first(four, node => attr(node, 'data-ask-first')), 'data-ask-first'), 'true');
    assert.equal(attr(first(four, node => attr(node, 'data-action') === 'ask-first'), 'aria-checked'), 'true');
    assert.equal(words(all(four, node => node.className === 'fact-value')[2]), 'Plants');
    const asked = []; const off = renderAgentFolders(document, { language, folders: ['C:\\plants'], askFirst: false, ...fact }, { onAskFirst: value => asked.push(value) });
    press(first(off, node => attr(node, 'data-action') === 'ask-first'));
    assert.deepEqual(asked, [true]);
    assert.equal(first(off, node => attr(node, 'data-action') === 'ask-first').className, 'nx-switch');
    assert.equal(first(four, node => attr(node, 'data-action') === 'ask-first').className, 'nx-switch on');
    assert.equal(all(renderAgentFolders(document, { language, folders: Array.from({ length: 6 }, (_, i) => `C:\\f${i}`), ...fact }, {}), node => node.className === 'nx-box scrolls').length, 1);
  }
});

test('5-4 a folder added during work says it counts from the next message; 5-5 no folder shows a place in the M1ND', () => {
  const { document } = createDom();
  assert.equal(foldersNote('en', ['C:\\shared\\icons']), 'C:\\shared\\icons counts from the next message.');
  assert.equal(foldersNote('es', ['C:\\shared\\icons']), 'C:\\shared\\icons cuenta desde el próximo mensaje.');
  assert.equal(foldersNote('en', []), '');
  const during = renderAgentFolders(document, { language: 'en', folders: ['C:\\plants', 'C:\\shared\\icons'], note: foldersNote('en', ['C:\\shared\\icons']), role: 'Builder', provider: 'OpenAI', project: 'Plants' }, {});
  assert.equal(words(first(during, node => attr(node, 'data-folders-note'))), 'C:\\shared\\icons counts from the next message.');
  const opened = [];
  const place = renderAgentFolders(document, { language: 'en', folders: [], place: 'ONEM1ND\\work\\researcher', role: 'Researcher', provider: 'Claude' }, { onOpenPlace: p => opened.push(p) });
  assert.equal(words(first(place, node => attr(node, 'data-agent-place')).children[0]), 'Place in the M1ND');
  assert.equal(words(first(place, node => attr(node, 'data-agent-place'))).includes('ONEM1ND\\work\\researcher'), true);
  press(first(place, node => attr(node, 'data-action') === 'place-open'));
  assert.deepEqual(opened, ['ONEM1ND\\work\\researcher']);
  assert.equal(all(during, node => attr(node, 'data-agent-place')).length, 0, 'an agent with folders has no place row');
  assert.equal(all(renderAgentFolders(document, { language: 'es', folders: [], place: 'ONEM1ND\\work\\researcher' }, {}), node => node.className === 'nx-label').map(words)[1], 'Lugar en la M1ND');
});

test('5-2b to 5-2d the pending cards: one, four and twelve, each with Deny, Always and Approve; the list scrolls from the fifth', () => {
  for (const [language, title, sub, buttons, close] of [['en', 'Pending', n => n === 1 ? '1 card' : `${n} cards`, ['Deny', 'Always', 'Approve'], 'Close'], ['es', 'Pendientes', n => n === 1 ? '1 tarjeta' : `${n} tarjetas`, ['Denegar', 'Siempre', 'Aprobar'], 'Cerrar']]) {
    const { document } = createDom({ language });
    const t = (key, values) => text(language, key, values);
    const item = i => ({ approval: { id: `a${i}`, action: 'git.push', state: 'pending', display: 'git push origin main' }, who: ['Builder', 'Designer', 'Reviewer', 'Researcher'][i % 4], time: '09:14' });
    for (const count of [1, 4, 12]) {
      const closed = [], answered = [];
      const panel = renderPendingPanel(document, { language, text: t, items: Array.from({ length: count }, (_, i) => item(i)) }, { onClose: () => closed.push(1), onAnswer: (approval, decision) => answered.push([approval.id, decision]) });
      assert.equal(words(first(panel, node => node.className === 'o-cn')), title);
      assert.equal(words(first(panel, node => node.className === 'o-cs')), sub(count));
      assert.equal(words(first(panel, node => attr(node, 'data-action') === 'pending-close')), close);
      const cards = all(panel, node => attr(node, 'data-approval'));
      assert.equal(cards.length, count);
      assert.deepEqual(all(cards[0], node => node.tagName === 'BUTTON').map(words), buttons);
      assert.equal(words(first(cards[0], node => node.className === 'ask-name')), 'Builder');
      const list = first(panel, node => attr(node, 'data-pending-list'));
      assert.equal(list.className.includes('nx-pending'), count > 1); assert.equal(list.className.includes('scrolled'), count > 4);
      press(first(panel, node => attr(node, 'data-action') === 'pending-close'));
      press(first(cards[0], node => attr(node, 'data-action') === 'approve-always'));
      assert.deepEqual([closed.length, answered], [1, [['a0', 'approve-always']]]);
    }
  }
});

test("the setup card shows the absolute path of the project folder as its Main row, and the project name when the path is not known", async () => {
  const { fillSetup, setupModel, renderSetupBlock } = await import('../gui/app/session-setup.mjs');
  const { projectsWithFolder } = await import('../gui/app/session-view.mjs');
  const { document: plain, nodes } = await import('./add-dom-fixture.mjs');
  const PLANTS = { id: 'cluster-plants', title: 'plants', revision: 'c1', deleted: false, parentId: null, members: [], link: { kind: 'repository', projectId: 'plants' } };
  const app = { startProjects: { clusterLinks: [{ clusterId: 'cluster-plants', localPath: 'C:\\plants', available: true }] }, store: { indexes: { groups: new Map([[PLANTS.id, PLANTS]]) } } };
  assert.equal(projectsWithFolder(app)[0].folderPath, 'C:\\plants');
  assert.equal(projectsWithFolder({ ...app, startProjects: null })[0].folderPath, undefined, 'a phone has no path');
  const CLAUDE = { id: 'claude', title: 'Claude', connected: true, models: [{ id: 'm', title: 'M', efforts: ['high'], modes: [] }] };
  for (const [clusters, expected] of [[projectsWithFolder(app), 'C:\\plants'], [[PLANTS], 'Plants']]) {
    const model = fillSetup(setupModel({ kind: 'agent', ordinal: 1 }), { items: [{ id: 'claude', found: true }], clients: [CLAUDE], templates: [], clusters });
    const row = nodes(renderSetupBlock(plain, model, {})).find(node => node.attributes?.['data-folder-project']);
    assert.ok(row, 'the project row is the Main row');
    assert.equal(nodes(row).find(node => node.attributes?.class === 'ss-fname' || node.className === 'ss-fname').textContent, expected);
    assert.equal(nodes(row).some(node => node.attributes?.['data-folder-main'] === 'true'), true);
  }
});

test('5-2b to 5-2d, 5-1d, 5-1e a Git card says where it commits or where it pushes, never a count it does not hold; the Waiting line is the board\'s', async () => {
  const { permissionPurpose, renderApproval } = await import('../gui/app/inspector.mjs');
  const { sessionText } = await import('../gui/app/session-copy.mjs');
  const push = { id: 'p', action: 'git.push', state: 'pending', display: 'git push origin main', pattern: { repository: 'C:\plants', args: ['push', '--force-with-lease', 'origin', 'main'] } };
  const commit = { id: 'c', action: 'git.commit', state: 'pending', pattern: { repository: 'C:\plants', args: ['commit', '-m', 'Icons'] } };
  assert.equal(permissionPurpose('en', push), 'To origin'); assert.equal(permissionPurpose('es', push), 'A origin');
  assert.equal(permissionPurpose('en', commit), 'In C:\plants'); assert.equal(permissionPurpose('es', commit), 'En C:\plants');
  assert.equal(permissionPurpose('en', { ...push, purpose: '1 commit to origin' }), '1 commit to origin', 'a purpose the ask carries is used as it is');
  assert.equal(permissionPurpose('en', { id: 'w', action: 'file.write', pattern: {} }), '');
  const { document } = createDom();
  const card = renderApproval(document, push, (key, values) => text('en', key, values), () => {}, false, true, null, { language: 'en', who: 'Builder' });
  assert.equal(words(first(card, node => node.className === 'ask-purpose')), 'To origin');
  assert.deepEqual(all(card, node => node.className === 'o-perm-t').map(words), [text('en', 'permissionPush')]);
  assert.equal(sessionText('en', 'waitingSince', { time: '09:14' }), 'Waiting for you since 09:14');
  assert.equal(sessionText('es', 'waitingSince', { time: '09:14' }), 'Espera respuesta desde 09:14');
});
