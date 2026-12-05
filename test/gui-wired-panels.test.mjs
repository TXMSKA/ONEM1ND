import assert from 'node:assert/strict';
import test from 'node:test';
import { dispose, renderShell } from '../gui/app/main.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { bootDesktop, click, nodeText, projectsSeed, waitFor } from './gui-wired-dom.mjs';

// What package P13 wired into the app from other packages' modules, on the app with a throwaway service (the GUI fixture; no program starts, no account
// is read): the group chat that opens with its name ready (board 7-2d, against a stand-in for the title route of the Engine package), the folders of an
// agent's Details (P7: `renderAgentFolders`), and the Pending cards (P7: `renderPendingPanel`).
const A = 'project:blog:executor-shop', B = 'project:shop:executor-shop', C = 'env:web:overlord-web';

test('Message all opens the group with its name in an input; Enter sends the title to the chat route, Escape keeps the name', async t => {
  const writes = [];
  const fixture = await createGuiFixture({ seed: projectsSeed() }); t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch: (input, init) => { if (init?.method === 'PATCH' && /\/chats\//.test(String(input))) writes.push({ url: String(input), body: JSON.parse(init.body) }); } });
  t.after(() => dispose(desktop.app));
  desktop.app.mode = 'map';
  desktop.app.mapState.onGroupMessage([A, B, C]);
  await waitFor(() => desktop.root.querySelector('[data-chat-title-input]'), 'The group did not open with its name ready.');
  const input = desktop.root.querySelector('[data-chat-title-input]');
  assert.equal(input.className, 'o-name-edit');
  assert.equal(desktop.root.querySelector('.rm-title'), null, 'the name it replaces is gone');
  // Escape leaves the name as it is.
  for (const handler of input.listeners.get('keydown')) handler({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(desktop.app.groupNameEdit, null);
  assert.ok(desktop.root.querySelector('.rm-title'), 'the name is back');
  assert.ok(desktop.root.querySelector('[data-room-header]'), 'a group chat made by Message all is shown as a room (board 7-2d)');
  assert.deepEqual(desktop.root.querySelectorAll('[data-room-tab]').map(node => node.getAttribute('data-room-tab')), ['chat', 'work', 'members'], 'the tabs Chat, Work, Members');
  assert.equal(writes.length, 0);
  // A name typed and Enter: the title goes with the chat's revision (the route is the Engine package's; the service here may refuse it, and says so).
  desktop.app.groupNameEdit = { chatId: desktop.app.thread.chat.id, value: '' };
  renderShell(desktop.app);
  const again = desktop.root.querySelector('[data-chat-title-input]');
  again.value = 'Plant screens'; for (const handler of again.listeners.get('input') ?? []) handler();
  for (const handler of again.listeners.get('keydown')) handler({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  await waitFor(() => writes.length === 1, 'Enter did not send the title.');
  assert.equal(writes[0].body.title, 'Plant screens');
  assert.equal(typeof writes[0].body.expectedRevision, 'string');
  assert.ok(writes[0].url.endsWith(`/chats/${encodeURIComponent(desktop.app.thread.chat.id)}`) || writes[0].url.endsWith(`/chats/${desktop.app.thread.chat.id}`));
});

test('an agent\'s Details open with its folders: the main one first, Add with the desktop picker writes the list, and the last folder cannot be removed', async t => {
  const writes = [];
  const picked = 'C:\\shared\\icons';
  const fixture = await createGuiFixture({ seed: projectsSeed() }); t.after(() => fixture.close());
  const host = { browseFolder: async () => picked };
  const desktop = await bootDesktop(fixture.desktopUrl, { host, onFetch: (input, init) => { if (init?.method === 'PATCH' && /\/folders$/.test(String(input))) writes.push(JSON.parse(init.body)); },
    transform: async (input, response) => {
      if (!response.ok || !/\/api\/v1\/units(\/[^/?]+)?(\?.*)?$/.test(String(input))) return response;
      const body = await response.clone().json(), mark = unit => unit && unit.id === A ? { ...unit, folders: ['C:\\plants'] } : unit;
      const data = Array.isArray(body.data?.items) ? { ...body.data, items: body.data.items.map(mark) } : mark(body.data);
      return new Response(JSON.stringify({ ...body, data }), { status: response.status, headers: { 'content-type': 'application/json' } });
    } });
  t.after(() => dispose(desktop.app));
  desktop.app.mode = 'map';
  desktop.app.mapState.selection = new Set([A]); desktop.app.mapState.onSelection([A]);
  await waitFor(() => desktop.app.thread?.chat && (desktop.app.store.indexes.units.get(A)?.folders ?? []).length === 1, 'The conversation did not open with its folder.');
  desktop.app.thread.chat.started = true;
  click(desktop.root.querySelector('[data-action="session-details"]'));
  await waitFor(() => desktop.root.querySelector('[data-agent-folders-panel]'), 'Details did not show the folders.');
  const panel = desktop.root.querySelector('[data-agent-folders-panel]');
  assert.deepEqual(panel.querySelectorAll('[data-folder]').map(row => row.getAttribute('data-folder')), ['C:\\plants']);
  assert.ok(panel.querySelector('[data-folder-main]'), 'the first folder is the main one');
  // The last folder has no way out: the service keeps one at least.
  click(panel.querySelector('[data-action="folder-remove"]'));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(writes.length, 0, 'no write for the last folder');
  // Add: the desktop picker gives the path; the list is written with it after the ones there.
  click(panel.querySelector('[data-action="folder-add"]'));
  await waitFor(() => writes.length === 1, 'Add did not write the folders.');
  assert.deepEqual(writes[0].folders, ['C:\\plants', picked]);
  assert.equal(typeof writes[0].expectedRevision, 'string');
  assert.ok(panel.querySelector('[data-ask-first]') && panel.querySelector('[data-agent-facts]'), 'Ask first and the facts stand under the folders');
});

test('Pending shows one card for each permission that waits, and answers it where it stands', async t => {
  const fixture = await createGuiFixture({ seed: projectsSeed() }); t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl);
  t.after(() => dispose(desktop.app));
  const approval = (id, unitId, display) => ({ id, unitId, action: 'git.push', display, pattern: {}, state: 'pending', revision: `r-${id}`, alwaysAllowed: true });
  desktop.app.asks = { total: 2, items: [
    { id: 'approval:a1', kind: 'approval', state: 'pending', unitId: A, approvalId: 'a1', title: 'git push origin main', action: 'git.push', display: 'git push origin main' },
    { id: 'approval:a2', kind: 'approval', state: 'pending', unitId: B, approvalId: 'a2', title: 'git push origin dev', action: 'git.push', display: 'git push origin dev' }] };
  desktop.app.pendingApprovals = [approval('a1', A, 'git push origin main'), approval('a2', B, 'git push origin dev')];
  desktop.app.mode = 'map'; desktop.app.waitingOpen = true;
  renderShell(desktop.app);
  const panel = desktop.root.querySelector('[data-pending-panel]');
  assert.ok(panel, 'the board\'s Pending panel');
  assert.equal(desktop.root.querySelector('[data-waiting-panel]'), null, 'in place of the list');
  assert.equal(panel.querySelectorAll('[data-approval]').length, 2, 'a card for each');
  assert.equal(panel.querySelector('[data-pending-header]').getAttribute('data-pending-header'), '2');
  assert.match(nodeText(panel), /git push origin main/);
  // Close puts the panel away.
  click(panel.querySelector('[data-action="pending-close"]'));
  assert.equal(desktop.app.waitingOpen, false);
  // A pending ask that is not a permission keeps the list that shows every kind.
  desktop.app.asks = { total: 1, items: [{ id: 'join:j1', kind: 'join', state: 'pending', machine: 'LAPTOP', title: 'LAPTOP' }] };
  desktop.app.waitingOpen = true; renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-pending-panel]'), null);
  assert.ok(desktop.root.querySelector('[data-waiting-panel]'));
});
