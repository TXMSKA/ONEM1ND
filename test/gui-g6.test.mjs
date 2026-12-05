import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { createDom } from './canvas-dom-fixture.mjs';
import { text } from '../gui/app/i18n.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { startText } from '../gui/app/start-copy.mjs';

// Package G6: the model list as board M4.9 draws it (part of the setup, one line per model), and the words and glyphs of boards 4-01a..c and 2-x.
const setupModule = () => import('../gui/app/session-setup.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const has = (node, name) => new RegExp(`\\b${name}\\b`).test(node.className ?? node.attributes?.class ?? '');

const levels = ['low', 'medium', 'high'];
const CLAUDE = { id: 'claude', title: 'Claude', connected: true, models: [['opus-5-5', 'Opus 5.5'], ['sonnet-5-5', 'Sonnet 5.5'], ['haiku-5-5', 'Haiku 5.5'], ['opus-4-1', 'Opus 4.1'], ['sonnet-4-5', 'Sonnet 4.5']]
  .map(([id, title]) => ({ id, title, efforts: levels, modes: [] })) };
const LYRA = { id: 'lyra', title: 'Lyra', connected: true, models: [{ id: 'lyra-base', title: 'Lyra base', efforts: [], modes: ['fast', 'normal'] }, { id: 'llama', title: 'Llama 3.1 8B', efforts: [], modes: ['normal'] }] };
const ITEMS = [{ id: 'claude', found: true }];
const TEMPLATES = [{ id: 'executor', role: 'executor', title: 'Builder', description: 'Carry out the tasks.', revision: 'r1' }];
const fill = async (clients, options = {}) => {
  const { fillSetup, setupModel } = await setupModule();
  return fillSetup(setupModel({ kind: 'agent', ordinal: 1, unit: { folders: ['C:\\plants'] }, ...options }), { items: ITEMS, clients, templates: TEMPLATES, clusters: [] });
};
const ACTIONS = { onToggle() {}, onChoose() {}, onSearch() {}, onOthers() {} };

test('the open model list follows the row of Model and Effort inside the setup, and Folders comes after it (M4.9)', async () => {
  const { renderSetupBlock } = await setupModule();
  const model = await fill([CLAUDE]);
  model.open = 'model';
  const block = renderSetupBlock(document, model, ACTIONS);
  const grid = nodes(block).find(node => has(node, 'ss-grid'));
  const list = byAttr(block, 'data-setup-list', 'model')[0];
  assert.deepEqual(grid.children.map(child => child.attributes['data-setup-row'] ?? (child === list ? 'list' : '?')), ['model', 'effort', 'list'], 'the list is the third child of the row, after its two fields');
  assert.equal(byAttr(grid.children[0], 'data-setup-list').length, 0, 'it is not drawn inside the Model field');
  assert.ok(has(list, 'ss-inline') && has(list, 'ss-flow'), String(list.className));
  const order = block.children.map(child => child.attributes?.['data-setup-row'] ?? (has(child, 'ss-grid') ? 'grid' : ''));
  assert.deepEqual(order.filter(Boolean), ['role', 'provider', 'grid', 'folders'], 'Folders stays after the row that holds the list');
  // Closed, the row holds the two fields only.
  model.open = null;
  assert.deepEqual(nodes(renderSetupBlock(document, model, ACTIONS)).find(node => has(node, 'ss-grid')).children.map(child => child.attributes['data-setup-row']), ['model', 'effort']);
});

test('a model is one line (M4.9): "Latest", one line per family, "Others"; no second line; the exact name is the tooltip', async () => {
  const { renderSetupBlock } = await setupModule();
  const model = await fill([CLAUDE]);
  model.open = 'model';
  const list = byAttr(renderSetupBlock(document, model, ACTIONS), 'data-setup-list', 'model')[0];
  assert.equal(copy(nodes(list).find(node => has(node, 'ss-gl'))), 'Latest');
  const rows = byAttr(list, 'data-option');
  assert.deepEqual(rows.map(row => copy(row)), ['Opus', 'Sonnet', 'Haiku']);
  assert.deepEqual(rows.map(row => row.attributes.title), ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5']);
  assert.ok(rows.every(row => has(row, 'one')), 'every row is a one-line row');
  assert.equal(nodes(list).filter(node => has(node, 'ss-od')).length, 0, 'no second line');
  assert.equal(copy(byAttr(list, 'data-action', 'other-models')[0]), 'Others', 'a plain row: no count, no chevron (G7)');
  // A provider that names its models plainly (Local) draws them one per line, with no tooltip.
  const local = await fill([CLAUDE, LYRA], { unit: { folders: [], runsIn: { client: 'lyra', model: 'lyra-base' } } });
  local.providerId = 'lyra'; local.modelId = 'lyra-base'; local.open = 'model';
  const { fillSetup } = await setupModule();
  fillSetup(local, { items: ITEMS, clients: [CLAUDE, LYRA], templates: TEMPLATES, clusters: [] });
  const found = byAttr(byAttr(renderSetupBlock(document, local, ACTIONS), 'data-setup-list', 'model')[0], 'data-option');
  assert.deepEqual(found.map(row => copy(row)), ['Lyra base', 'Llama 3.1 8B']);
  assert.ok(found.every(row => has(row, 'one') && row.attributes.title === undefined));
});

test('the list scrolls with the accent mark of the board lists (M4.9: a 4 px thumb in --ring), and spans both columns of its row', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.ss-pop\.ss-flow \{ grid-column: 1 \/ -1; \}/);
  assert.match(css, /\.ss-flow \.ss-scroll::-webkit-scrollbar-thumb \{ background: var\(--ring\);/);
  assert.match(css, /\.ss-flow \.ss-scroll::-webkit-scrollbar-track \{ background: linear-gradient\(var\(--line\), var\(--line\)\) right top \/ 4px 100% no-repeat;/);
  const grid = css.match(/\.ss-setup \.ss-grid \{ gap: (\d+)px; \}/);
  assert.equal(grid?.[1], '16', 'the list is 16 px under the row (the board: row bottom 268, list top 284)');
});

test('the Spanish title of a new conversation is "Conversación nueva" in its header and its row; the list button stays "Nueva conversación" (4-01a..c)', async () => {
  assert.equal(startText('es', 'draftTitle'), 'Conversación nueva');
  assert.equal(startText('en', 'draftTitle'), 'New conversation');
  assert.equal(startText('es', 'newConversation'), 'Nueva conversación');
  assert.equal(text('es', 'newConversation'), 'Nueva conversación', 'the list button');
  const [main, view] = await Promise.all(['main.mjs', 'session-view.mjs'].map(name => readFile(new URL(`../gui/app/${name}`, import.meta.url), 'utf8')));
  assert.match(main, /id: 'draft:new'[^\n]*title: startText\(app\.language, 'draftTitle'\)/, 'the row of the draft');
  assert.match(view, /name: startText\(language, 'draftTitle'\), sub: sessionText\(language, 'notStarted'\)/, 'the header of the draft');
});

test('Lyra\'s row in the provider list has the cpu glyph of 4-01c, not the cube', async () => {
  const { renderSetupBlock } = await setupModule();
  const model = await fill([CLAUDE, LYRA]);
  model.open = 'provider';
  const list = byAttr(renderSetupBlock(document, model, { ...ACTIONS, onSignIn() {}, onSignInCancel() {} }), 'data-setup-list', 'provider')[0];
  const mark = id => nodes(byAttr(list, 'data-option', id)[0]).find(node => node.attributes?.d !== undefined)?.attributes.d;
  const cpu = 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4';
  assert.equal(mark('lyra'), cpu);
  assert.notEqual(mark('claude'), cpu, 'the other providers keep their own glyph');
});

test('the Settings rail draws Devices as a monitor with a phone and Appearance as a circle with a line (frames 2-x)', () => {
  const { document: dom } = createDom();
  const panel = renderSettings(dom, { tab: 'account', machine: 'DESKTOP', localMachine: 'DESKTOP', language: 'en', canWrite: true, projects: { clusterLinks: [] }, locations: {},
    service: { state: 'running', machine: 'DESKTOP', version: '1.0.0' } }, (key, values) => text('en', key, values), {});
  const mark = id => panel.querySelector(`[data-settings-tab="${id}"]`).querySelector('path').getAttribute('d');
  assert.equal(mark('devices'), 'M3 5h13v9H3zM6.5 18h6M9.5 14v4M18 8h3v11h-3z');
  assert.equal(mark('appearance'), 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 3v18');
});
