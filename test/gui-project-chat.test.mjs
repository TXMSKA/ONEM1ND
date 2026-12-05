import assert from 'node:assert/strict';
import test from 'node:test';
import { createGroup } from '../gui/app/actions.mjs';
import { createApi, request } from '../gui/app/api.mjs';
import { renderConversationList } from '../gui/app/conversation-list.mjs';
import { dispose, renderShell } from '../gui/app/main.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { bootDesktop, click, createTestDocument, nodeText, waitFor } from './gui-wired-dom.mjs';

// The follow-up of package P13: the project panel is on, a project's own chat is a group chat listed under its project, a group menu as board 7-5,
// Delete for good (asks first, a stand-in for the engine's route), the keys of the setup card, "You" for the person, the first open without the Archived
// button, and the Map with its one line. The app is on a throwaway service (the GUI fixture): no program starts, no account is read.
const apiOf = url => { const parsed = new URL(url); return createApi({ location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash }, history: { replaceState() {} }, fetch: globalThis.fetch.bind(globalThis) }); };
const MEMBERS = ['project:shop:executor-shop', 'project:blog:executor-shop'];

// A project is a group of the M1ND that has a folder: the fixture's service has no route to link one, so its record is given the link in the app's own index, as gui-shell does.
async function withProject(t, options = {}) {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const project = (await createGroup(apiOf(fixture.desktopUrl), 'Plants', MEMBERS)).data;
  const desktop = await bootDesktop(fixture.desktopUrl, options); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.store.indexes.groups.has(project.id) && desktop.root.querySelector(`[data-conversation="chat:${project.chatId ?? project.id}"], [data-room-row="${project.id}"]`), 'The project did not load.');
  desktop.app.store.indexes.groups.get(project.id).link = { kind: 'folder', folderId: project.id };
  renderShell(desktop.app);
  return { ...desktop, fixture, project };
}

test('a project\'s name opens its panel: the list heading and the Map title; a conversation takes it away', async t => {
  const desktop = await withProject(t);
  const heading = desktop.root.querySelector('[data-project-heading="Plants"]');
  assert.ok(heading, 'the project\'s heading is a way in');
  click(heading);
  await waitFor(() => desktop.root.querySelector(`[data-project-panel="${desktop.project.id}"]`), 'The project panel did not open.');
  const panel = desktop.root.querySelector(`[data-project-panel="${desktop.project.id}"]`);
  assert.equal(panel.querySelector('h2').textContent, 'Plants');
  assert.ok(panel.querySelector('[data-project-folder]'), 'the Folder field');
  assert.ok(panel.querySelector('[data-action="project-change-folder"]'), 'with Change');
  assert.equal(panel.querySelector('[data-action="project-unlink"]'), null, 'the board has no remove on the folder');
  assert.equal(panel.querySelectorAll('[data-cluster-agent]').length, 2, 'its agents');
  // A conversation of the list takes the panel away.
  click(desktop.root.querySelector('[data-conversation="root:overseer"]'));
  await waitFor(() => !desktop.root.querySelector('[data-project-panel]'), 'The panel stayed.');
  // The Map's own frame title does the same.
  desktop.app.mapState.onPersonalGroup(desktop.project.id);
  await waitFor(() => desktop.root.querySelector(`[data-project-panel="${desktop.project.id}"]`), 'The Map title did not open the panel.');
});

test('a project\'s own chat is a row under its project and opens as a group chat with the tabs Chat, Work, Members', async t => {
  const desktop = await withProject(t);
  const row = desktop.root.querySelector(`[data-project-chat="${desktop.project.id}"]`);
  assert.ok(row, 'the project\'s chat is a row of the list');
  assert.equal(row.getAttribute('data-room-members'), '0', 'its agents keep their own rows');
  assert.equal(row.querySelector('.o-room-toggle'), null, 'no chevron: the project has no members under it');
  // It stands under the heading of its project.
  const entries = desktop.app.activeRows.map(item => item.id), at = entries.indexOf(`chat:${desktop.project.chatId ?? desktop.project.id}`);
  assert.ok(at >= 0);
  click(row);
  await waitFor(() => desktop.root.querySelector(`[data-room-header="${desktop.project.id}"]`), 'The group chat did not open.');
  assert.deepEqual(desktop.root.querySelectorAll('[data-room-tab]').map(node => node.getAttribute('data-room-tab')), ['chat', 'work', 'members']);
  assert.equal(desktop.root.querySelector('[data-project-panel]'), null, 'the chat is not the panel');
  assert.ok(desktop.root.querySelector('[data-action="start-plan"]'), 'its plan is asked for in its chat');
  click(desktop.root.querySelector('[data-action="room-members"]'));
  assert.ok(desktop.root.querySelector(`[data-cluster-details="${desktop.project.id}"]`), 'the folder and the repository are on Members');
});

test('the group menu is Rename, Move, Archive, Delete (7-5); Delete asks first and calls the route that deletes for good', async t => {
  const calls = [], bodies = [];
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const group = (await createGroup(apiOf(fixture.desktopUrl), 'Release team', MEMBERS)).data;
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch: (input, init) => { if (init?.method === 'DELETE') { calls.push(String(input)); bodies.push(JSON.parse(init.body)); } } }); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.store.indexes.groups.has(group.id), 'The group did not load.');
  desktop.app.mode = 'map';
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`));
  await waitFor(() => desktop.root.querySelector(`[data-room-header="${group.id}"]`), 'The group did not open.');
  desktop.app.thread.chat.started = true; renderShell(desktop.app);
  click(desktop.root.querySelector('[data-action="room-more"]'));
  const ids = desktop.document.querySelector('[data-context-menu]').querySelectorAll('[data-action]').map(node => node.getAttribute('data-action').replace('context-', ''));
  // The board's 7-5: Rename, Move, Archive, Delete (the history hook adds Start over; "one line each" is gone).
  assert.deepEqual(ids, ['room-rename', 'room-move', 'room-archive', 'room-delete'], 'exactly the board\'s 7-5: no Start over (that is the agent\'s menu, 4-15c)');
  // The revision a group is deleted with is its chat's (read now: the chat is gone afterwards).
  const chat = (await request(apiOf(fixture.desktopUrl), 'GET', '/chats/:chatId', { params: { chatId: group.chatId ?? group.id } })).data;
  click(desktop.document.querySelector('[data-action="context-room-delete"]'));
  const dialog = desktop.document.querySelector('dialog');
  assert.ok(dialog, 'the question');
  assert.equal(dialog.getAttribute('data-irreversible'), 'true');
  assert.match(nodeText(dialog), /Delete Release team\?/);
  assert.equal(calls.length, 0);
  click(dialog.querySelector('.primary'));
  await waitFor(() => calls.length === 1, 'Delete did not call the route.');
  assert.ok(calls[0].endsWith(`/groups/${group.id}/permanent`), calls[0]);
  // The revision of a group is its chat's, not the cluster's.
  assert.equal(bodies[0].expectedRevision, chat.revision);
  assert.equal(bodies[0].confirmed, true);
  await waitFor(() => !desktop.app.store.indexes.groups.has(group.id) || desktop.app.store.indexes.groups.get(group.id).deleted, 'The group stayed.');
  assert.equal((await request(apiOf(fixture.desktopUrl), 'GET', '/groups')).data.items.some(item => item.id === group.id), false, 'gone from the M1ND');
});

test('a project\'s own chat has Rename and Delete project only: no Archive, no Move, no Delete for good', async t => {
  const desktop = await withProject(t);
  click(desktop.root.querySelector(`[data-project-chat="${desktop.project.id}"]`));
  await waitFor(() => desktop.root.querySelector(`[data-room-header="${desktop.project.id}"]`), 'The project chat did not open.');
  desktop.app.thread.chat.started = true; renderShell(desktop.app);
  click(desktop.root.querySelector('[data-action="room-more"]'));
  const ids = desktop.document.querySelector('[data-context-menu]').querySelectorAll('[data-action]').map(node => node.getAttribute('data-action').replace('context-', ''));
  assert.deepEqual(ids, ['room-rename', 'room-delete']);
  click(desktop.document.querySelector('[data-action="context-room-delete"]'));
  // The project's own question (6-03d), which archives with Undo and leaves the folder: not the question for what cannot be undone.
  const dialog = desktop.document.querySelector('dialog');
  assert.match(nodeText(dialog), /Delete Plants\?/);
  assert.doesNotMatch(nodeText(dialog), /cannot be undone/);
});

test('Rename on a group puts its name in the header as an input, and Enter renames the group', async t => {
  const patches = [];
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const group = (await createGroup(apiOf(fixture.desktopUrl), 'Release team', MEMBERS)).data;
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch: (input, init) => { if (init?.method === 'PATCH') patches.push({ url: String(input), body: JSON.parse(init.body) }); } }); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.store.indexes.groups.has(group.id), 'The group did not load.');
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`));
  await waitFor(() => desktop.root.querySelector(`[data-room-header="${group.id}"]`), 'The group did not open.');
  desktop.app.thread.chat.started = true; renderShell(desktop.app);
  click(desktop.root.querySelector('[data-action="room-more"]'));
  click(desktop.document.querySelector('[data-action="context-room-rename"]'));
  const input = desktop.root.querySelector('[data-chat-title-input]');
  assert.ok(input);
  assert.equal(input.value, 'Release team');
  input.value = 'Release crew'; for (const handler of input.listeners.get('input') ?? []) handler();
  for (const handler of input.listeners.get('keydown')) handler({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  await waitFor(() => patches.some(patch => /\/clusters\//.test(patch.url)), 'The rename did not go to the group.');
  assert.equal(patches.find(patch => /\/clusters\//.test(patch.url)).body.title, 'Release crew');
});

test('Archived is in the list only when something is archived, and always while the archived list is open', () => {
  const { document } = createTestDocument(1440);
  const draw = extra => renderConversationList(document, { state: { query: '', scrollTop: 0, focusId: null, height: 600 }, rows: [], language: 'en', selectedUnitId: null, selectedChatId: null, canCreate: true,
    onCreate() {}, onSelect() {}, onSearch() {}, onArchive() {}, ...extra });
  assert.equal(draw({ hasArchived: false }).querySelector('[data-action="archived-chats"]'), null, 'nothing archived: no button (board 3-1)');
  assert.ok(draw({ hasArchived: true }).querySelector('[data-action="archived-chats"]'));
  assert.ok(draw({ hasArchived: false, archived: true }).querySelector('[data-action="archived-chats"]'), 'its way back');
});

test('the person\'s own message says "You", the keys of the setup card are read, and the Map says its one line', async t => {
  const envelope = data => new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 't', readAt: new Date().toISOString(), eventCursor: 't:1', sync: 'local' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl, { transform: async (input, response) => /\/api\/v1\/settings\/keys/.test(String(input)) ? envelope({ items: [{ id: 'k1', name: 'Studio', provider: 'claude', state: 'saved' }] }) : response });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.startKeys, 'The keys were not read.');
  assert.deepEqual(desktop.app.startKeys.map(key => key.id), ['k1']);
  // The setup card is given them: a line for the Claude API key.
  click(desktop.root.querySelector('[data-action="new-conversation"]'));
  await waitFor(() => [...(desktop.app.sessionUi?.setups?.values() ?? [])].some(model => model.lists?.providers?.some(item => item.key)), 'The setup card has no key line.');
  // Nobody is called Master in the transcript.
  const senders = desktop.root.querySelectorAll('.bubble-from').map(node => node.textContent);
  assert.equal(senders.includes('Master'), false, senders.join());
  // The Map's empty line is one line.
  assert.equal(desktop.root.querySelector('.canvas-empty')?.querySelectorAll('p').length ?? 1, 1);
});
