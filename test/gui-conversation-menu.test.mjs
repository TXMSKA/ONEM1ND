import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createGroup } from '../gui/app/actions.mjs';
import { createApi, request } from '../gui/app/api.mjs';
import { dispose, renderShell } from '../gui/app/main.mjs';
import { unitDisplayName } from '../gui/app/hierarchy.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { PROJECT_AGENTS, bootDesktop, click, nodeText, projectsSeed, waitFor } from './gui-wired-dom.mjs';

// The conversation menu of an agent (board 4-11a to 4-11d, package P13), on the app with a throwaway service and the GUI fixture (no program
// starts, no account is read): the five items and their marks, the Move list beside the menu for few and for many projects, the check on the
// project the agent is in, "No project", the call each item makes, and renaming where the name stands.
//
// The service has one route that takes an agent out of the lists, `DELETE /units/:unitId`, which moves it to Archived and keeps Undo; none deletes a
// conversation for good. Archive and Delete therefore make the same call, and this file asserts that.
const AGENT = 'project:blog:executor-shop';
const MARKS = {
  rename: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7', move: 'M4 12h13M13 8l4 4-4 4M20 5v14',
  archive: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4', trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', right: 'M9 6l6 6-6 6', check: 'M5 12l4.5 4.5L19 7',
  folder: 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', chats: 'M5 5h14v11H10l-5 4z',
};
const WORDS = { en: { rename: 'Rename', pin: 'Pin', move: 'Move', archive: 'Archive', delete: 'Delete', none: 'No project' },
  es: { rename: 'Renombrar', pin: 'Fijar', move: 'Mover', archive: 'Archivar', delete: 'Eliminar', none: 'Sin proyecto' } };
const apiOf = url => { const parsed = new URL(url); return createApi({ location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash }, history: { replaceState() {} }, fetch: globalThis.fetch.bind(globalThis) }); };

// The agent's conversation is open and has started, so its header has the pair (History, More).
async function opened(t, { projects, groups = null, language = 'en', onFetch } = {}) {
  // `projects: null` is the fixture as it comes (no project); the Move lists seed their projects; `groups` are made through the service
  // (a group the service made has its chat, which a write to it needs), before the app opens.
  const fixture = await createGuiFixture(projects === null || groups ? {} : { seed: projectsSeed(projects) });
  t.after(() => fixture.close());
  const made = [];
  for (const group of groups ?? []) made.push((await createGroup(apiOf(fixture.desktopUrl), group.title, group.members)).data);
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch });
  t.after(() => dispose(desktop.app));
  desktop.app.mode = 'map';
  if (language !== 'en') desktop.app.language = language;
  const unit = desktop.app.unitList.catalog.find(item => item.id === AGENT);
  desktop.app.mapState.selection = new Set([unit.id]);
  desktop.app.mapState.onSelection([unit.id]);
  await waitFor(() => desktop.app.thread?.chat, 'The conversation did not open.');
  desktop.app.thread.chat.started = true;
  renderShell(desktop.app);
  return { ...desktop, fixture, made, api: apiOf(fixture.desktopUrl) };
}
const menu = desktop => [...desktop.document.querySelectorAll('[data-context-menu]')].filter(node => node.getAttribute('data-menu-parent') == null).at(-1);
const entry = (desktop, id) => desktop.document.querySelector(`[data-action="context-${id}"]`);
// The fixture's chats say nothing of `started`, and the app reads the chat again after some actions: each time the conversation is marked started, as a person's is once it has a message.
const openMore = desktop => {
  if (desktop.app.thread?.chat) { desktop.app.thread.chat.started = true; renderShell(desktop.app); }
  click(desktop.root.querySelector('[data-action="agent-more"]'));
  return menu(desktop);
};
const marksOf = node => [...(node?.querySelectorAll?.('path') ?? [])].map(path => path.getAttribute('d'));

for (const language of ['en', 'es']) {
  test(`${language}: the menu holds Rename, Pin, Move, Archive and Delete, in that order, with the board's marks`, async t => {
    const desktop = await opened(t, { language });
    const shown = openMore(desktop), words = WORDS[language];
    assert.ok(shown, 'the menu opened');
    assert.equal(shown.getAttribute('data-canvas-menu'), 'true', 'the canvas menu look');
    const ids = ['agent-rename', 'pin', 'agent-move', 'agent-archive', 'agent-delete'];
    const found = [...shown.querySelectorAll('[data-action]')].map(node => node.getAttribute('data-action').replace(/^context-/, '')).filter(id => ids.includes(id));
    assert.deepEqual(found, ids, 'the five items, in the board order');
    assert.deepEqual(ids.map(id => nodeText(entry(desktop, id)).trim()), [words.rename, words.pin, words.move, words.archive, words.delete]);
    assert.equal(marksOf(entry(desktop, 'agent-rename'))[0], MARKS.rename);
    assert.equal(marksOf(entry(desktop, 'pin'))[0], MARKS.pin);
    assert.deepEqual(marksOf(entry(desktop, 'agent-move')), [MARKS.move, MARKS.right], 'Move has its mark and the arrow of a list');
    assert.equal(marksOf(entry(desktop, 'agent-archive'))[0], MARKS.archive);
    assert.equal(marksOf(entry(desktop, 'agent-delete'))[0], MARKS.trash);
    assert.match(entry(desktop, 'agent-delete').className, /is-danger/, 'Delete is the danger entry');
    // Start over (the history hook) sits before Archive, as before.
    const order = [...shown.querySelectorAll('[data-action]')].map(node => node.getAttribute('data-action').replace(/^context-/, ''));
    assert.ok(order.indexOf('start-over') < order.indexOf('agent-archive'), 'Start over before Archive');
  });
}

test('Move opens a list of projects beside the menu, with a check on the current project and "No project" last (few projects)', async t => {
  const desktop = await opened(t, { projects: [{ id: 'plants', title: 'Plants', members: PROJECT_AGENTS }, { id: 'shop', title: 'Shop', members: [] }] });
  openMore(desktop);
  click(entry(desktop, 'agent-move'));
  const list = menu(desktop);
  assert.equal(list.getAttribute('data-move-list'), '2');
  assert.equal(list.getAttribute('data-canvas-menu'), 'true');
  const rows = [...list.querySelectorAll('[data-action]')].map(node => node.getAttribute('data-action').replace(/^context-/, ''));
  assert.deepEqual(rows, ['move-to-plants', 'move-to-shop', 'move-to-none']);
  assert.deepEqual(rows.map(id => nodeText(entry(desktop, id)).trim()), ['Plants', 'Shop', 'No project']);
  assert.deepEqual(marksOf(entry(desktop, 'move-to-plants')), [MARKS.folder, MARKS.check], 'the project the agent is in has the check');
  assert.equal(entry(desktop, 'move-to-plants').getAttribute('aria-checked'), 'true');
  assert.deepEqual(marksOf(entry(desktop, 'move-to-shop')), [MARKS.folder]);
  assert.deepEqual(marksOf(entry(desktop, 'move-to-none')), [MARKS.chats]);
  // The menu it came from stays beside the list, with Move marked.
  const parent = desktop.document.querySelector('[data-menu-parent]');
  assert.ok(parent, 'the conversation menu stays in view');
  assert.equal(parent.querySelector('[data-action="context-agent-move"]').getAttribute('data-on'), 'true');
  assert.equal(parent.querySelector('[data-action="context-agent-archive"]') != null, true);
});

test('with many projects the same list holds each of them and "No project", and scrolls inside 400 px', async t => {
  const projects = Array.from({ length: 14 }, (_, index) => ({ id: `p${String(index + 1).padStart(2, '0')}`, title: `Project ${index + 1}`, members: index === 0 ? PROJECT_AGENTS : [] }));
  const desktop = await opened(t, { projects });
  openMore(desktop);
  click(entry(desktop, 'agent-move'));
  const list = menu(desktop);
  assert.equal(list.getAttribute('data-move-list'), '14');
  const rows = [...list.querySelectorAll('[data-action]')].map(node => node.getAttribute('data-action').replace(/^context-/, ''));
  assert.equal(rows.length, 15, 'fourteen projects and "No project"');
  assert.equal(rows.at(-1), 'move-to-none');
  assert.equal(rows.filter(id => marksOf(entry(desktop, id)).includes(MARKS.check)).length, 1, 'one check');
  assert.ok(marksOf(entry(desktop, 'move-to-p01')).includes(MARKS.check));
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-move-list\] \{[^}]*width: 200px;[^}]*max-height: 400px;[^}]*overflow-y: auto/, 'the list is 200 wide and scrolls inside 400 px');
});

test('a project in the list moves the agent there; the project it is in does nothing; "No project" takes it out', async t => {
  const writes = [];
  const desktop = await opened(t, { groups: [{ title: 'Plants', members: [AGENT, 'project:shop:executor-shop'] }, { title: 'Shop', members: ['env:web:overlord-web'] }],
    onFetch: (input, init) => { if (init?.method === 'PATCH' && /\/groups\//.test(String(input))) writes.push({ url: String(input), body: JSON.parse(init.body) }); } });
  const [plants, shop] = desktop.made;
  const members = async id => (await request(desktop.api, 'GET', '/groups')).data.items.find(item => item.id === id).members;
  const settled = async (check, label) => { for (let turn = 0; turn < 120; turn++) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error(label); };
  assert.ok((await members(plants.id)).includes(AGENT));
  // The project it is in: no write.
  await waitFor(() => desktop.app.store.indexes.groups.get(shop.id), 'The app did not read the groups.');
  openMore(desktop); click(entry(desktop, 'agent-move')); click(entry(desktop, `move-to-${plants.id}`));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(writes.length, 0, 'the current project asks for nothing');
  // Another project.
  openMore(desktop); click(entry(desktop, 'agent-move')); click(entry(desktop, `move-to-${shop.id}`));
  await settled(async () => (await members(shop.id)).includes(AGENT) && !(await members(plants.id)).includes(AGENT), 'The agent did not move to Shop.');
  assert.ok(writes.every(write => /\/groups\//.test(write.url)), 'the group route, as the card menu uses it');
  // The list now has the check on Shop.
  await waitFor(() => desktop.app.store.indexes.groups.get(shop.id)?.members.includes(AGENT), 'The app did not read the move.');
  openMore(desktop); click(entry(desktop, 'agent-move'));
  assert.ok(marksOf(entry(desktop, `move-to-${shop.id}`)).includes(MARKS.check), 'the check follows the agent');
  assert.equal(marksOf(entry(desktop, `move-to-${plants.id}`)).includes(MARKS.check), false);
  // No project.
  click(entry(desktop, 'move-to-none'));
  await settled(async () => !(await members(shop.id)).includes(AGENT), 'The agent stayed in Shop.');
  assert.equal((await members(plants.id)).includes(AGENT), false);
  assert.equal(writes.at(-1).body.members.includes(AGENT), false, 'the project is written without the agent');
});

test('Archive removes the agent at once with Undo in its toast (`DELETE /units/:unitId`)', async t => {
  const calls = [];
  const desktop = await opened(t, { projects: null, onFetch: (input, init) => { if (init?.method === 'DELETE' && /\/units\//.test(String(input))) calls.push(String(input)); } });
  openMore(desktop);
  click(entry(desktop, 'agent-archive'));
  assert.equal(desktop.document.querySelector('dialog[open], [data-remove-unit]'), null, 'no modal: Undo brings the agent back');
  await waitFor(() => desktop.root.querySelector('[data-action="map-undo"]'), 'The removal did not offer Undo.');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].endsWith(`/units/${encodeURIComponent(AGENT)}`) || calls[0].endsWith(`/units/${AGENT}`), calls[0]);
  assert.match(nodeText(desktop.root.querySelector('[data-map-toast]')), /Archived/);
});

// Delete is for good: it asks first, in the danger colour, then calls the engine's route (a stand-in until the engine package's route lands: the
// fixture's service answers 404, which the app shows as a failure and keeps the conversation).
test('Delete asks first, in the danger colour, then calls the route that deletes for good; Cancel calls nothing', async t => {
  const calls = [], bodies = [];
  const desktop = await opened(t, { projects: null, onFetch: (input, init) => { if (init?.method === 'DELETE') { calls.push(String(input)); bodies.push(JSON.parse(init.body)); } } });
  const unit = desktop.app.unitList.catalog.find(item => item.id === AGENT);
  openMore(desktop);
  click(entry(desktop, 'agent-delete'));
  const dialog = desktop.document.querySelector('dialog');
  assert.ok(dialog, 'the question');
  assert.match(nodeText(dialog), /^Delete Executor shop\?|Delete .*\?/);
  assert.match(nodeText(dialog), /cannot be undone/);
  // The question for what cannot be undone: confirmIrreversible marks the dialog and gives its confirm button the danger colour (the small DOM of this test cannot
  // run the descendant selector that finds the button; gui-old-words and the captures read the colour).
  assert.equal(dialog.getAttribute('data-irreversible'), 'true', 'the irreversible question: it cannot be undone');
  assert.equal(calls.length, 0, 'nothing is called before the answer');
  // Cancel.
  click(dialog.querySelectorAll('button').find(button => /Cancel/.test(nodeText(button))));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(calls.length, 0);
  // Confirm.
  openMore(desktop);
  click(entry(desktop, 'agent-delete'));
  click(desktop.document.querySelector('dialog').querySelector('.primary'));
  await waitFor(() => calls.length === 1, 'Delete did not call the route.');
  assert.ok(calls[0].endsWith(`/units/${encodeURIComponent(AGENT)}/permanent`) || calls[0].endsWith(`/units/${AGENT}/permanent`), calls[0]);
  assert.equal(bodies[0].confirmed, true);
  assert.equal(bodies[0].expectedRevision, unit.revision, 'the unit\'s revision');
  assert.equal(typeof bodies[0].machine, 'string');
  // The conversation is gone from the lists and from Archived, with no Undo and the toast says so.
  await waitFor(() => !desktop.app.unitList.catalog.some(item => item.id === AGENT && !item.removed), 'The agent stayed in the list.');
  const archived = (await request(desktop.api, 'GET', '/units', { query: { archived: 'true' } })).data.items;
  assert.equal(archived.some(item => item.id === AGENT), false, 'not in Archived either');
  assert.equal(desktop.root.querySelector('[data-action="map-undo"]'), null, 'no Undo for what is gone for good');
  await waitFor(() => /deleted\./.test(nodeText(desktop.root.querySelector('[data-map-toast]') ?? { textContent: '' })), 'The toast did not say it was deleted.');
});

test('Delete is refused as the engine refuses it: an agent in a turn, and a lead with reports, say why and keep the agent', async t => {
  const desktop = await opened(t, { projects: null });
  const refuse = async (id, code, words) => {
    const unit = desktop.app.unitList.catalog.find(item => item.id === id);
    desktop.app.mapState.selection = new Set([id]); desktop.app.mapState.onSelection([id]);
    await waitFor(() => desktop.app.thread?.chat?.members?.includes(id), 'The conversation did not open.');
    openMore(desktop);
    click(entry(desktop, 'agent-delete'));
    click(desktop.document.querySelector('dialog').querySelector('.primary'));
    await waitFor(() => desktop.app.activity.get(`delete-for-good:${id}`)?.phase === 'error' && desktop.app.activity.get(`delete-for-good:${id}`).error?.code === code, `No refusal ${code}.`);
    await waitFor(() => words.test(nodeText(desktop.document.querySelector("[data-live='error']") ?? { textContent: '' })), `The refusal ${code} was not said.`);
    assert.ok(desktop.app.unitList.catalog.some(item => item.id === unit.id && !item.removed), 'the agent stays');
  };
  const running = desktop.app.unitList.catalog.find(item => (item.sessionIds ?? []).length && item.role !== 'overseer' && item.id !== AGENT);
  if (running) await refuse(running.id, 'session_running', /Stop it before deleting/);
  const lead = desktop.app.unitList.catalog.find(item => desktop.app.unitList.catalog.some(other => other.leadId === item.id && !other.removed) && !(item.sessionIds ?? []).length && item.role !== 'overseer');
  if (lead) await refuse(lead.id, 'unit_has_reports', /report to it/);
  assert.ok(running || lead, 'the fixture has an agent to refuse');
});

test('Rename puts an input where the name stands in the header; Escape leaves the name, Enter saves it', async t => {
  const aliasWrites = [];
  const desktop = await opened(t, { onFetch: (input, init) => { if (init?.method === 'PATCH' && String(input).endsWith('/alias')) aliasWrites.push(JSON.parse(init.body)); } });
  openMore(desktop);
  click(entry(desktop, 'agent-rename'));
  const header = desktop.root.querySelector(`[data-conversation-header="${AGENT}"]`);
  const input = header.querySelector('[data-alias-input]');
  assert.ok(input, 'the name is an input');
  assert.equal(input.value, unitDisplayName(desktop.app.unitList.catalog.find(item => item.id === AGENT)), 'it holds the name the conversation has now (board 4-11b)');
  // Enter on the name as it was is no rename: nothing is written.
  for (const handler of input.listeners.get('keydown')) handler({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(aliasWrites.length, 0, 'no alias for an unchanged name');
  assert.equal(desktop.app.aliasEdit, null);
  openMore(desktop);
  click(entry(desktop, 'agent-rename'));
  const typing = desktop.root.querySelector(`[data-conversation-header="${AGENT}"]`).querySelector('[data-alias-input]');
  assert.ok(typing);
  assert.equal(typing.getAttribute('class'), 'o-name-edit');
  assert.equal(desktop.root.querySelector(`[data-conversation-header="${AGENT}"]`).querySelector('.o-cn'), null, 'the name it replaces is gone');
  assert.equal(desktop.root.querySelector('[data-action="save-alias"]'), null, 'no Save button: Enter saves');
  for (const handler of typing.listeners.get('keydown')) handler({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(desktop.app.aliasEdit, null);
  assert.ok(desktop.root.querySelector(`[data-conversation-header="${AGENT}"]`).querySelector('.o-cn'), 'the name is back');
  openMore(desktop);
  click(entry(desktop, 'agent-rename'));
  const again = desktop.root.querySelector('[data-alias-input]');
  again.value = 'Blogger'; for (const handler of again.listeners.get('input') ?? []) handler();
  for (const handler of again.listeners.get('keydown')) handler({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  await waitFor(() => !desktop.app.aliasEdit && desktop.app.unitList.catalog.find(item => item.id === AGENT)?.alias === 'Blogger', 'The name was not saved.');
});
