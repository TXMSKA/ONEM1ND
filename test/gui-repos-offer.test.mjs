// Repositories found (board 3-2a to 3-2g): the short offer in the Overseer's conversation, the chooser that Choose opens, and what is sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderOffers } from '../gui/app/start-api.mjs';
import { repositorySelection } from '../gui/app/clusters.mjs';
import { startText } from '../gui/app/start-copy.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

// About forty repositories in five folders, the board's own numbers (dev-repos.mjs:9-17).
const FOLDERS = [
  ['Web', ['site', 'garden-site', 'garden-shop', 'shop-web', 'shop-api', 'shop-admin', 'docs-site', 'landing', 'newsletter', 'forms', 'auth-service', 'payments', 'search', 'analytics', 'cms', 'ui-kit', 'icons', 'emails', 'status-page', 'redirects', 'widgets', 'playground']],
  ['Games', ['plant-defense', 'seed-runner', 'garden-tycoon', 'pixel-pots', 'sound-lab', 'level-kit', 'jam-2026', 'prototypes']],
  ['Tools', ['build-scripts', 'backup', 'log-viewer', 'release-notes', 'image-batch', 'csv-tools']],
  ['Notes', ['journal', 'recipes', 'reading']],
  ['Blog', ['garden-blog']],
];
const offer = { id: 'offer-1', revision: 'r1', groups: FOLDERS.map(([title, names]) => ({ id: `g-${title}`, title, path: `C:\\Users\\ana\\${title}`,
  repositories: names.map(name => ({ id: `${title}/${name}`, name, worktrees: name === 'shop-web' ? [{ path: 'C:\\Users\\ana\\Web\\shop-web-fix', branch: 'fix/cart' }] : [] })) })) };
const TOTAL = 40;

const all = (node, test2, out = []) => { if (test2(node)) out.push(node); for (const child of node.children ?? []) all(child, test2, out); return out; };
const byAction = (root, action) => all(root, node => node.getAttribute?.('data-action') === action)[0];
const click = node => { assert.ok(node, 'a button to press'); for (const run of node.listeners.get('click') ?? []) run({ preventDefault() {} }); };
const texts = root => all(root, node => node.tagName === 'BUTTON').map(node => node.textContent);

// The shell: one Set of chosen ids, one function that draws again, the way main.mjs does it.
function shell(language = 'en', { mode = 'summary', selected = repositorySelection(offer), onAnswer = () => {} } = {}) {
  const { document } = createDom({ language });
  const state = { mode, selected: new Set(selected), busy: false, sent: [], root: null };
  const actions = { repository: {
    onAddAll: () => state.sent.push(['all', [...repositorySelection(offer)]]), onChoose: () => { state.mode = 'choose'; draw(); }, onDismiss: () => state.sent.push(['dismiss', []]),
    onToggle: (id, value) => { if (value) state.selected.add(id); else state.selected.delete(id); draw(); },
    onAddSelected: () => state.sent.push(['chosen', [...state.selected]]), onBack: () => { state.mode = 'summary'; draw(); }, onRetry: () => {} }, account: () => ({}) };
  const draw = () => { state.root = renderOffers(document, { language, repository: { offer, mode: state.mode, selected: state.selected, busy: state.busy, error: null } }, actions); };
  draw();
  return { document, state, draw, onAnswer };
}

test('3-2a the offer is a title, a purpose and Add all, Choose, Not now, in both languages', () => {
  for (const [language, title, purpose, buttons] of [
    ['en', '40 repositories were found on this device, in 5 folders.', 'Agents can work in any repository that is added.', ['Add all 40', 'Choose', 'Not now']],
    ['es', 'Se encontraron 40 repositorios en este dispositivo, en 5 carpetas.', 'Los agentes pueden trabajar en cualquier repositorio que se agregue.', ['Agregar los 40', 'Elegir', 'Ahora no']],
  ]) {
    const { state } = shell(language);
    const card = all(state.root, node => node.getAttribute?.('data-offer') === 'repositories')[0];
    assert.equal(all(card, node => node.className === 'ask-title')[0].textContent, title);
    assert.equal(all(card, node => node.className === 'ask-purpose')[0].textContent, purpose);
    assert.deepEqual(texts(card), buttons);
    assert.equal(all(state.root, node => node.getAttribute?.('data-offer-chooser')).length, 0, 'no chooser until Choose');
  }
  const one = shell('en', { selected: [] });
  assert.ok(one.state.root);
});

test('3-2a Add all sends every repository found, Not now sends none', () => {
  const { state } = shell();
  click(byAction(state.root, 'offer-add-all'));
  click(byAction(state.root, 'offer-not-now'));
  assert.equal(state.sent[0][0], 'all'); assert.equal(state.sent[0][1].length, TOTAL);
  assert.deepEqual(state.sent[1], ['dismiss', []]);
});

test('3-2b Choose opens the chooser: title, search, five folders closed with "on of total", hint, Cancel and Add 40', () => {
  for (const [language, title, search, hint, cancel, add, of] of [
    ['en', 'Choose repositories', 'Search', 'A folder with many repositories becomes an environment, and each repository a project. Worktrees show inside their repository.', 'Cancel', 'Add 40', '22 of 22'],
    ['es', 'Elegir repositorios', 'Buscar', 'Una carpeta con muchos repositorios se vuelve un entorno y cada repositorio, un proyecto. Los worktrees aparecen dentro de su repositorio.', 'Cancelar', 'Agregar 40', '22 de 22'],
  ]) {
    const { state } = shell(language);
    click(byAction(state.root, 'offer-choose'));
    const dialog = all(state.root, node => node.getAttribute?.('role') === 'dialog')[0];
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(all(dialog, node => node.className === 'o-dt')[0].textContent, title);
    assert.equal(all(dialog, node => node.getAttribute?.('data-offer-search'))[0].getAttribute('placeholder'), search);
    const folders = all(dialog, node => node.getAttribute?.('data-offer-row') === 'folder');
    assert.equal(folders.length, 5);
    assert.deepEqual(folders.map(row => all(row, node => node.className === 'nx-name')[0].children[0].textContent), ['Web', 'Games', 'Tools', 'Notes', 'Blog']);
    assert.equal(all(folders[0], node => node.className === 'nx-end')[0].textContent, of);
    assert.equal(all(folders[0], node => node.className === 'nx-name')[0].children[1].textContent, 'C:\\Users\\ana\\Web');
    assert.equal(all(dialog, node => node.getAttribute?.('data-offer-row') === 'repository').length, 0, 'folders are closed');
    assert.equal(all(dialog, node => node.className === 'nx-hint').at(-1).textContent, hint);
    assert.deepEqual(all(dialog, node => node.className === 'o-acts')[0].children.map(node => node.textContent), [cancel, add]);
    assert.equal(all(dialog, node => node.className === 'nx-box scrolls').length, 0, 'five rows do not scroll');
  }
});

test('3-2c a folder opens with its repositories; the folder box shows a line when some are off, and the count follows', () => {
  const { state } = shell();
  click(byAction(state.root, 'offer-choose'));
  click(byAction(state.root, 'expand-g-Web'));
  const rows = () => all(state.root, node => node.getAttribute?.('data-offer-row') === 'repository');
  assert.equal(rows().length, 22);
  const shopWeb = rows().find(row => all(row, node => node.tagName === 'B')[0].textContent === 'shop-web');
  assert.match(all(shopWeb, node => node.tagName === 'SMALL')[0].textContent, /shop-web-fix · fix\/cart$/);
  for (const name of ['newsletter', 'forms', 'emails', 'widgets', 'playground']) {
    const box = all(state.root, node => node.getAttribute?.('data-offer-repository') === `Web/${name}`)[0];
    box.checked = false; box.listeners.get('change')[0]();
  }
  const web = all(state.root, node => node.getAttribute?.('data-offer-folder') === 'g-Web')[0];
  assert.equal(web.indeterminate, true);
  assert.equal(web.checked, false);
  assert.equal(all(state.root, node => node.getAttribute?.('data-offer-row') === 'folder')[0].children.at(-1).textContent, '17 of 22');
  assert.equal(byAction(state.root, 'offer-add-selected').textContent, 'Add 35');
  assert.equal(all(state.root, node => node.className === 'nx-box scrolls').length, 1, 'with an open folder the list scrolls');
});

test('3-2c the folder box sets every repository of its folder', () => {
  const { state } = shell();
  click(byAction(state.root, 'offer-choose'));
  const box = () => all(state.root, node => node.getAttribute?.('data-offer-folder') === 'g-Games')[0];
  box().checked = false; box().listeners.get('change')[0]();
  assert.equal(state.selected.size, TOTAL - 8);
  assert.equal(box().checked, false); assert.equal(box().indeterminate, false);
  box().checked = true; box().listeners.get('change')[0]();
  assert.equal(state.selected.size, TOTAL);
});

test('3-2d a search opens the folders with a match by itself and counts all of each folder', () => {
  const { state } = shell();
  state.selected.delete('Web/garden-shop');
  click(byAction(state.root, 'offer-choose'));
  const search = all(state.root, node => node.getAttribute?.('data-offer-search'))[0];
  search.value = 'garden'; search.listeners.get('input')[0]();
  const folders = all(state.root, node => node.getAttribute?.('data-offer-row') === 'folder');
  assert.deepEqual(folders.map(row => all(row, node => node.className === 'nx-name')[0].children[0].textContent), ['Web', 'Games', 'Blog']);
  assert.deepEqual(all(state.root, node => node.getAttribute?.('data-offer-row') === 'repository').map(row => all(row, node => node.tagName === 'B')[0].textContent), ['garden-site', 'garden-shop', 'garden-tycoon', 'garden-blog']);
  assert.equal(all(folders[0], node => node.className === 'nx-end')[0].textContent, '21 of 22');
  search.value = 'zzz'; search.listeners.get('input')[0]();
  assert.equal(all(state.root, node => node.getAttribute?.('data-offer-none')).length, 1);
});

test('3-2e with nothing chosen Add is off and says only Add', () => {
  for (const [language, add] of [['en', 'Add'], ['es', 'Agregar']]) {
    const { state } = shell(language, { selected: [] });
    click(byAction(state.root, 'offer-choose'));
    const button = byAction(state.root, 'offer-add-selected');
    assert.equal(button.textContent, add); assert.equal(button.disabled, true);
    assert.equal(all(state.root, node => node.getAttribute?.('data-offer-row') === 'folder').every(row => all(row, node => node.getAttribute?.('data-offer-folder'))[0].checked === false), true);
  }
});

test('Add N sends the chosen set once, and Cancel closes the chooser', () => {
  const { state } = shell();
  click(byAction(state.root, 'offer-choose'));
  for (const folder of ['g-Games', 'g-Tools', 'g-Notes']) { const box = all(state.root, node => node.getAttribute?.('data-offer-folder') === folder)[0]; box.checked = false; box.listeners.get('change')[0](); }
  assert.equal(byAction(state.root, 'offer-add-selected').textContent, 'Add 23');
  click(byAction(state.root, 'offer-add-selected'));
  assert.equal(state.sent.length, 1);
  assert.equal(state.sent[0][0], 'chosen'); assert.equal(state.sent[0][1].length, 23);
  assert.ok(state.sent[0][1].every(id => id.startsWith('Web/') || id.startsWith('Blog/')));
  click(byAction(state.root, 'offer-back'));
  assert.equal(all(state.root, node => node.getAttribute?.('data-offer-chooser')).length, 0);
});

test('the chooser opens with folders closed again after it was closed, and the words exist in both languages', () => {
  const { state } = shell();
  click(byAction(state.root, 'offer-choose')); click(byAction(state.root, 'expand-g-Web')); click(byAction(state.root, 'offer-back')); click(byAction(state.root, 'offer-choose'));
  assert.equal(all(state.root, node => node.getAttribute?.('data-offer-row') === 'repository').length, 0);
  for (const key of ['repositoriesPurpose', 'chooserTitle', 'chooserSearch', 'chooserCancel', 'chooserAdd', 'chooserAddNone', 'chooserOf', 'chooserHint', 'chooserNone']) {
    for (const language of ['en', 'es']) assert.ok(startText(language, key, { count: 1, on: 1, total: 2 }).length > 0);
  }
});
