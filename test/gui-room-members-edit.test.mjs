import assert from 'node:assert/strict';
import test from 'node:test';
import { createGroup } from '../gui/app/actions.mjs';
import { dispose, renderShell } from '../gui/app/main.mjs';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { bootDesktop, click, nodeText, projectsSeed, waitFor } from './gui-wired-dom.mjs';

// Package P18, board 7-3d (The lead and Change lead, with 7-3a to 7-3c unmoved) and 7-4d (a member taken out, with Undo): a group's Members
// tab has Change lead on the rows that are not the lead and an x on every row; the lead is a field of the group; the x takes an agent out of the
// group chat and offers Undo, which puts it back with the lead it had.
const A = 'project:blog:executor-shop', B = 'project:shop:executor-shop', C = 'env:web:overlord-web';
const view = () => import('../gui/app/room-view.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const unit = (id, alias, role = 'executor', extra = {}) => ({ id, unit: id.split(':')[1], alias, role, scope: { kind: 'root' }, runsIn: { client: 'codex' }, ...extra });
const LEAD = unit('root:shop-lead', null, 'overlord', { unit: 'Shop-lead' });
const DEV1 = unit('root:shop-developer-1', null, 'executor', { unit: 'Shop-developer-1', leadId: 'root:shop-lead' });
const DEV2 = unit('root:shop-developer-2', null, 'executor', { unit: 'Shop-developer-2', leadId: 'root:shop-lead' });
const SHOP = { id: 'g-shop', chatId: 'c-shop', title: 'Shop team', members: [LEAD.id, DEV1.id, DEV2.id], link: { kind: 'none' }, deleted: false };
const UNITS = [LEAD, DEV1, DEV2];

test('the lead of a group is the one it names, else the derived one (clusterLead, roomLeader)', async () => {
  const { roomLeader } = await view();
  assert.equal(roomLeader(SHOP, UNITS).id, LEAD.id, 'derived: the only Overlord whose own lead is outside the group');
  assert.equal(roomLeader({ ...SHOP, leaderId: DEV2.id }, UNITS).id, DEV2.id, 'named: the group record wins');
  assert.equal(roomLeader({ ...SHOP, leaderId: 'root:gone' }, UNITS).id, LEAD.id, 'a lead that is not a member is ignored');
});

test('7-3d: Change lead on each row that is not the lead, an x on every row, in English and Spanish; the rows keep their words', async () => {
  const { renderRoomMembers } = await view();
  const calls = [];
  for (const [language, change, remove, lead] of [['en', 'Change lead', 'Remove', 'Lead'], ['es', 'Cambiar líder', 'Quitar', 'Líder']]) {
    const members = renderRoomMembers(document, { language, cluster: SHOP, units: UNITS, id: 'g-shop', onChangeLead: item => calls.push(['lead', item.id]), onRemove: item => calls.push(['remove', item.id]) });
    const rows = byAttr(members, 'data-room-member');
    assert.equal(rows.length, 3);
    assert.equal(byAttr(rows[0], 'data-action', 'room-change-lead').length, 0, 'the lead has no Change lead');
    assert.equal(byAttr(rows[0], 'data-lead-tag').length, 1);
    assert.equal(byAttr(members, 'data-action', 'room-change-lead').length, 2);
    assert.match(copy(byAttr(rows[1], 'data-action', 'room-change-lead')[0]), new RegExp(`^${change}$`));
    const buttons = byAttr(members, 'data-action', 'room-remove-member');
    assert.equal(buttons.length, 3);
    assert.match(buttons[1].attributes['aria-label'], new RegExp(`^${remove} `));
    assert.match(copy(members), new RegExp(`${lead}`));
    // The row is no button: it holds buttons.
    assert.equal(rows[0].tagName.toLowerCase(), 'div');
  }
  const members = renderRoomMembers(document, { language: 'en', cluster: SHOP, units: UNITS, id: 'g-shop', onChangeLead: item => calls.push(['lead', item.id]), onRemove: item => calls.push(['remove', item.id]) });
  const click1 = node => { const handler = node.listeners.click; handler({ stopPropagation() {} }); };
  click1(byAttr(members, 'data-action', 'room-change-lead')[0]);
  click1(byAttr(members, 'data-action', 'room-remove-member')[2]);
  assert.deepEqual(calls, [['lead', DEV1.id], ['remove', DEV2.id]]);
  // Without the two handlers (a phone, a read only view) the rows are as P14 drew them.
  const plain = renderRoomMembers(document, { language: 'en', cluster: SHOP, units: UNITS, id: 'g-shop' });
  assert.equal(byAttr(plain, 'data-action', 'room-change-lead').length, 0);
  assert.equal(byAttr(plain, 'data-action', 'room-remove-member').length, 0);
});

test('Change lead sets the group\'s lead through the group route; the x takes the agent out with Undo, which gives back the member and the lead', async t => {
  const writes = [];
  const fixture = await createGuiFixture({ seed: projectsSeed() }); t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch: (input, init) => { if (init?.method === 'PATCH' && /\/groups\//.test(String(input))) writes.push(JSON.parse(init.body)); } });
  t.after(() => dispose(desktop.app));
  // A group with its own record (the one the Overseer makes, or Add to group): the lead and the members are fields of the record. A chat made by
  // Message all has no record (question 1 of the report) and its Members tab keeps the rows without the two buttons.
  const made = (await createGroup(desktop.app.api, 'Plant screens', [A, B, C])).data, id = made.id;
  await waitFor(() => desktop.app.store.indexes.groups.get(id), 'The group did not reach the app.');
  await waitFor(() => desktop.root.querySelector('[data-room-members]'), 'The group has no row in the list.');
  click(desktop.root.querySelector('[data-room-members]'));
  await waitFor(() => desktop.app.store.selected.groupId === id, 'The group did not open.');
  desktop.app.roomTabs ??= new Map(); desktop.app.roomTabs.set(id, 'members'); renderShell(desktop.app);
  const rowOf = unitId => desktop.root.querySelectorAll('[data-room-member]').find(node => node.getAttribute('data-room-member') === unitId);
  await waitFor(() => rowOf(A), 'The Members tab did not draw the rows.');
  assert.equal(desktop.root.querySelectorAll('[data-room-member]').length, 3);
  assert.ok(rowOf(C).querySelector('[data-lead-tag]'), 'the Overlord leads by derivation');
  assert.equal(rowOf(C).querySelector('[data-action="room-change-lead"]'), null);
  // Change lead on A.
  click(rowOf(A).querySelector('[data-action="room-change-lead"]'));
  await waitFor(() => desktop.app.store.indexes.groups.get(id)?.leaderId === A, 'The lead did not change.');
  assert.equal(writes.length, 1); assert.equal(writes[0].leaderId, A); assert.equal(typeof writes[0].expectedRevision, 'string');
  await waitFor(() => rowOf(A)?.querySelector('[data-lead-tag]') && !rowOf(C).querySelector('[data-lead-tag]'), 'The Lead tag did not move.');
  assert.ok(rowOf(C).querySelector('[data-action="room-change-lead"]'), 'the old lead now offers Change lead');
  // The x on B (not the lead): out of the group chat, with Undo.
  click(rowOf(B).querySelector('[data-action="room-remove-member"]'));
  await waitFor(() => desktop.app.store.indexes.groups.get(id).members.length === 2, 'The member was not taken out.');
  assert.deepEqual(writes.at(-1).members?.slice().sort(), [A, C].sort());
  await waitFor(() => desktop.root.querySelector('[data-action="map-undo"]'), 'The removal did not offer Undo.');
  assert.match(nodeText(desktop.root), /left the group chat\./);
  click(desktop.root.querySelector('[data-action="map-undo"]'));
  await waitFor(() => desktop.app.store.indexes.groups.get(id).members.length === 3, 'Undo did not put the member back.');
  assert.equal(desktop.app.store.indexes.groups.get(id).leaderId, A, 'the lead is the one it was');
  // The lead taken out takes the lead with it: the group goes back to its derived lead.
  click(rowOf(A).querySelector('[data-action="room-remove-member"]'));
  await waitFor(() => desktop.app.store.indexes.groups.get(id).members.length === 2, 'The lead was not taken out.');
  assert.equal(desktop.app.store.indexes.groups.get(id).leaderId, undefined);
  // A group of two has the x on both rows (7-4a). Taking one of two out leaves one agent: the group is no longer a room and lists no rows; Undo gives both back.
  await waitFor(() => desktop.root.querySelectorAll('[data-action="room-remove-member"]').length === 2, 'A group of two has no x on its rows.');
  click(rowOf(B).querySelector('[data-action="room-remove-member"]'));
  await waitFor(() => desktop.app.store.indexes.groups.get(id).members.length === 1, 'The second member was not taken out.');
  // The group is no longer a room (a room has two agents) and its Members tab lists no rows; a group of one made on its own keeps its row (gui-shell).
  await waitFor(() => desktop.app.store.indexes.groups.get(id).endedRoom === true && desktop.root.querySelectorAll('[data-room-member]').length === 0, 'The group a x left with one agent still lists its agent.');
  const { isRoom } = await import('../gui/app/room-view.mjs');
  assert.equal(isRoom(desktop.app.store.indexes.groups.get(id), [...desktop.app.store.indexes.units.values()]), false);
  // The toast of the lead taken out is still there; the new one is the second.
  await waitFor(() => (desktop.app.resultToasts ?? []).length === 2 && desktop.root.querySelectorAll('[data-action="map-undo"]').length === 2, 'Taking one of two out did not offer Undo.');
  click(desktop.root.querySelectorAll('[data-action="map-undo"]').at(-1)); // the newest toast is the last
  await waitFor(() => desktop.app.store.indexes.groups.get(id).members.length === 2, 'Undo did not give both back.');
  await waitFor(() => desktop.app.store.indexes.groups.get(id).endedRoom === undefined && desktop.root.querySelectorAll('[data-room-member]').length === 2, 'Undo did not bring the two rows back.');
});

test('a group chat made by Message all has its group record: Change lead and the x show on its Members tab (P18b)', async t => {
  const writes = [];
  const fixture = await createGuiFixture({ seed: projectsSeed() }); t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl, { onFetch: (input, init) => { if (init?.method === 'PATCH' && /\/groups\//.test(String(input))) writes.push(JSON.parse(init.body)); } });
  t.after(() => dispose(desktop.app));
  desktop.app.mode = 'map';
  desktop.app.mapState.onGroupMessage([A, B, C]);
  await waitFor(() => desktop.app.thread?.chat?.kind === 'group', 'The group chat did not open.');
  const chatId = desktop.app.thread.chat.id;
  await waitFor(() => desktop.app.store.indexes.groups.get(chatId), 'Message all made no group record.');
  assert.deepEqual([...desktop.app.store.indexes.groups.get(chatId).members].sort(), [A, B, C].sort());
  await waitFor(() => desktop.root.querySelector('[data-room-tab="members"]'), 'The group has no Members tab.');
  click(desktop.root.querySelector('[data-room-tab="members"]'));
  await waitFor(() => desktop.root.querySelectorAll('[data-room-member]').length === 3, 'The Members tab did not draw its rows.');
  assert.equal(desktop.root.querySelectorAll('[data-action="room-change-lead"]').length, 2, 'Change lead on the rows that are not the lead');
  assert.equal(desktop.root.querySelectorAll('[data-action="room-remove-member"]').length, 3);
  const row = unitId => desktop.root.querySelectorAll('[data-room-member]').find(node => node.getAttribute('data-room-member') === unitId);
  click(row(A).querySelector('[data-action="room-change-lead"]'));
  await waitFor(() => desktop.app.store.indexes.groups.get(chatId)?.leaderId === A, 'Change lead did not reach the group of Message all.');
  assert.equal(writes.at(-1).leaderId, A);
});
