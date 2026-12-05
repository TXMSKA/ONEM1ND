// Package P7 follow-up: environments on the Map (board 3-2f). A folder that holds repositories is an environment; the repositories with no agent are tiles in
// it; a repository with an agent is a project frame; a folder with few repositories is a folded chip; a lone repository is a chip of its own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { ENVIRONMENT_BOX, buildCanvasModel } from '../gui/app/canvas-model.mjs';
import { createMap, renderMap } from '../gui/app/map.mjs';
import { startText } from '../gui/app/start-copy.mjs';
import { createStore } from '../gui/app/state.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

const folder = (id, title, extra = {}) => ({ id, title, members: [], parentId: null, deleted: false, link: { kind: 'folder', folderId: id }, ...extra });
const repo = (id, title, parentId, members = []) => ({ id, title, members, parentId, deleted: false, link: { kind: 'repository', projectId: title } });
const names = ['site', 'garden-site', 'garden-shop', 'shop-web', 'shop-api', 'shop-admin', 'docs-site', 'landing', 'newsletter', 'forms', 'auth-service', 'payments', 'search', 'analytics', 'cms', 'ui-kit', 'icons', 'emails', 'status-page', 'redirects', 'widgets', 'playground'];
const records = () => [
  folder('web', 'Web'), ...names.map((name, i) => repo(`web-${i}`, name, 'web', name === 'shop-web' ? ['root:builder'] : [])),
  folder('games', 'Games'), ...['plant-defense', 'seed-runner', 'garden-tycoon', 'pixel-pots', 'sound-lab', 'level-kit', 'jam-2026', 'prototypes'].map((name, i) => repo(`games-${i}`, name, 'games')),
  folder('notes', 'Notes'), ...['journal', 'recipes', 'reading'].map((name, i) => repo(`notes-${i}`, name, 'notes')),
  folder('blog', 'Blog'), repo('blog-0', 'garden-blog', 'blog'),
];
const UNITS = [{ id: 'root:builder', unit: 'builder', role: 'executor', status: 'idle' }];
const model = (groups = records(), layout = {}) => buildCanvasModel({ groups, units: UNITS, layout });
const byId = (m, id) => m.projects.find(project => project.id === id);

test('3-2f a folder with many repositories is one environment of 152 x 56 tiles, four to a row; the repository with an agent is a project frame', () => {
  const m = model();
  const web = byId(m, 'web');
  assert.deepEqual([web.kind, web.repos, web.folded], ['environment', 22, false]);
  const tiles = m.projects.filter(project => project.kind === 'tile');
  assert.equal(tiles.length, 21, 'every repository with no agent');
  assert.equal(byId(m, 'web-3').kind, undefined, 'shop-web has an agent: a project frame, not a tile');
  // The fourth tile of the first row is shop-api: shop-web has an agent and is a frame.
  assert.deepEqual(tiles.slice(0, 5).map(tile => [tile.title, tile.bounds.x - web.bounds.x, tile.bounds.y - web.bounds.y, tile.bounds.w, tile.bounds.h]),
    [['site', 16, 48, 152, 56], ['garden-site', 180, 48, 152, 56], ['garden-shop', 344, 48, 152, 56], ['shop-api', 508, 48, 152, 56], ['shop-admin', 16, 116, 152, 56]]);
  assert.deepEqual([web.bounds.w, ENVIRONMENT_BOX.tile], [690, { w: 152, h: 56 }]);
  assert.equal(web.bounds.h, 48 + 6 * 68 + 4, 'six rows of tiles for 21');
  assert.ok(tiles.every(tile => tile.bounds.x >= web.bounds.x && tile.bounds.x + tile.bounds.w <= web.bounds.x + web.bounds.w && tile.bounds.y + tile.bounds.h <= web.bounds.y + web.bounds.h), 'the tiles are inside the frame');
  assert.equal(byId(m, 'games-0'), undefined); assert.equal(m.projects.some(project => project.id === 'blog'), false, 'a folder of one repository draws no frame of its own');
});

test('3-2f a folder with few repositories is a folded chip 360 x 44 with its count; a lone repository is a chip of its own', () => {
  const m = model();
  const games = byId(m, 'games'), notes = byId(m, 'notes'), lone = byId(m, 'blog-0');
  for (const chip of [games, notes]) assert.deepEqual([chip.kind, chip.folded, chip.bounds.w, chip.bounds.h], ['environment', true, 360, 44]);
  assert.deepEqual([games.repos, notes.repos], [8, 3]);
  assert.deepEqual([lone.kind, lone.folded, lone.title, lone.bounds.w, lone.bounds.h], ['lone', true, 'garden-blog', 360, 44]);
  assert.equal(m.projects.filter(project => project.kind === 'tile' && project.id.startsWith('games')).length, 0, 'a folded environment draws no tile');
  // One column, from the top, each below the one before and 20 apart.
  const stack = m.projects.filter(project => project.kind !== 'tile');
  assert.ok(stack.every(project => project.bounds.x === 0));
  for (let i = 1; i < stack.length; i++) assert.equal(stack[i].bounds.y, stack[i - 1].bounds.y + stack[i - 1].bounds.h + 20);
});

test('an environment opens or folds as the person saved it, whatever its size', () => {
  const m = model(records(), { groups: { 'cluster:web': { collapsed: true }, 'cluster:notes': { collapsed: false } } });
  assert.equal(byId(m, 'web').folded, true); assert.equal(m.projects.filter(project => project.id.startsWith('web-') && project.kind === 'tile').length, 0);
  assert.equal(byId(m, 'notes').folded, false); assert.equal(m.projects.filter(project => project.kind === 'tile' && project.id.startsWith('notes')).length, 3);
});

test('a folder that has agents of its own, or whose repositories all have agents, stays as it was', () => {
  const own = model([folder('own', 'Own', { members: ['root:builder'] }), repo('r1', 'one', 'own'), repo('r2', 'two', 'own')]);
  assert.deepEqual(own.projects.map(project => [project.id, project.kind ?? 'project']), [['own', 'project'], ['r1', 'project'], ['r2', 'project']]);
  const full = model([folder('f', 'F'), repo('r1', 'one', 'f', ['root:builder'])]);
  assert.deepEqual(full.projects.map(project => project.id), ['r1'], 'the frame of the repository with an agent; the folder draws nothing');
});

test('five projects with agents still make two columns, and environments and chips do not count toward them', () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, title: `P${i}`, members: [], parentId: null, deleted: false, link: { kind: 'none' } }));
  const m = model([...many, folder('web', 'Web'), ...names.slice(0, 12).map((name, i) => repo(`w${i}`, name, 'web'))]);
  assert.deepEqual(m.projects.filter(project => !project.kind).map(project => project.bounds.x), [0, 560, 0, 560, 0]);
  assert.equal(model().projects.filter(project => !project.kind || project.kind !== 'tile').every(project => project.bounds.x === 0), true);
});

test('the Map draws the environment, its tiles and the chips; a tile and a chip open the project; a selected tile is marked', () => {
  const { document, host } = createDom({ language: 'en' });
  const store = createStore();
  store.view = { settings: { language: 'en' }, waiting: [], sessions: [], units: UNITS, projects: [], editors: [] };
  for (const item of UNITS) store.indexes.units.set(item.id, item);
  for (const item of records()) store.indexes.groups.set(item.id, item);
  store.layout = { layout: { nodes: {}, cards: {}, frames: {}, groups: {} }, revision: 'r1' };
  store.capabilities = ['layout.write', 'unit.create', 'chat.manage'];
  const map = createMap({ store });
  const opened = [];
  Object.assign(map, { persist: false, onPersonalGroup: id => opened.push(id), openMenu() {} });
  renderMap(document, host, map);
  const kinds = kind => host.querySelectorAll(`[data-project-kind="${kind}"]`).map(node => node.getAttribute('data-project-frame'));
  assert.equal(kinds('tile').length, 21);
  assert.deepEqual(kinds('environment').sort(), ['games', 'notes', 'web']);
  assert.deepEqual(kinds('lone'), ['blog-0']);
  const count = id => host.querySelector(`[data-project-title="${id}"]`).children.map(child => child.textContent).join('|');
  assert.equal(count('web'), 'Web|22 repositories'); assert.equal(count('games'), 'Games|8 repositories'); assert.equal(count('notes'), 'Notes|3 repositories');
  assert.equal(count('blog-0'), 'garden-blog'); assert.equal(count('web-0'), 'site');
  assert.equal(host.querySelectorAll('[data-project-add]').length, 0, 'no Add agent on an environment or a tile');
  host.querySelector('[data-project-title="web-0"]').fire('click'); host.querySelector('[data-project-title="blog-0"]').fire('click');
  assert.deepEqual(opened, ['web-0', 'blog-0']);
  assert.equal(startText('es', 'mapProjectRepositories', { count: 22 }), '22 repositorios'); assert.equal(startText('es', 'mapProjectRepositoryOne'), '1 repositorio');
  map.selectedGroupId = 'web-1'; renderMap(document, host, map);
  assert.equal(host.querySelector('[data-project-frame="web-1"]').getAttribute('data-selected'), 'true');
  assert.equal(host.querySelector('[data-project-frame="web-0"]').getAttribute('data-selected'), 'false');
});
