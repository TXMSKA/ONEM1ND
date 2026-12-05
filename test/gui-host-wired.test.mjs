import assert from 'node:assert/strict';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dispose, renderShell } from '../gui/app/main.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { bootDesktop, click, nodeText, projectsSeed, waitFor } from './gui-wired-dom.mjs';

// The desktop host wired to the app (package P13), with a fake host in place of `window.hivem1nd` and the app on a throwaway service (the GUI
// fixture: no program starts, no account is read). What the host is told (the computer's notice, the taskbar count, the tray), what it
// calls back (Open on a notice) and the folder chip's menu.
//
// A turn finished when its unit went from `live.kind` working to ready; it failed when it went from working to failed, signed out or limit
// (engine\service\sessions.mjs liveState). The first sight of a unit tells nothing.
const A = 'project:blog:executor-shop', B = 'project:shop:executor-shop', C = 'env:web:overlord-web';

function fakeHost() {
  const calls = { notify: [], badge: [], tray: [], folder: [], open: [] };
  let listener = null;
  return { calls,
    notify: notice => { calls.notify.push(notice); return true; }, setBadge: count => { calls.badge.push(count); },
    setTray: counts => { calls.tray.push(counts); return counts; }, openFolder: path => { calls.folder.push(path); return true; },
    onNoticeOpen: fn => { listener = fn; return () => { listener = null; }; }, fire: target => listener?.(target), get listening() { return listener != null; } };
}

// The app, behind another window (no focus), with the units in a project.
async function behind(t, host = fakeHost(), transform = null) {
  const fixture = await createGuiFixture({ seed: projectsSeed() });
  t.after(() => fixture.close());
  const desktop = await bootDesktop(fixture.desktopUrl, { host, transform });
  t.after(() => dispose(desktop.app));
  // The fixture holds questions of its own; these tests count only what they make happen.
  desktop.app.asks = { total: 0, items: [] };
  desktop.document.hasFocus = () => false;
  return { ...desktop, host, fixture };
}
// A unit's live state is on the unit the app reads, in the list and in the index.
function setLive(app, id, live) {
  for (const unit of [app.store.indexes.units.get(id), app.unitList.catalog.find(item => item.id === id)]) if (unit) unit.live = live;
}
const live = (kind, extra = {}) => ({ kind, at: '2026-12-03T09:00:00.000Z', client: 'codex', ...extra });
const turn = (desktop, id, from, to, extra) => { setLive(desktop.app, id, live(from)); renderShell(desktop.app); setLive(desktop.app, id, live(to, extra)); renderShell(desktop.app); };

test('the app registers once for Open on a notice, and lets go of it when it ends', async t => {
  const host = fakeHost();
  const desktop = await behind(t, host);
  assert.equal(host.listening, true);
  renderShell(desktop.app); renderShell(desktop.app);
  dispose(desktop.app);
  assert.equal(host.listening, false, 'the listener is taken away with the app');
});

test('a turn that finished is told once, with its own title, the conversation as its target and the project', async t => {
  const desktop = await behind(t);
  turn(desktop, A, 'working', 'ready');
  const sent = desktop.host.calls.notify;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'done');
  assert.match(sent[0].title, /finished$/);
  assert.equal(sent[0].target, `unit:${A}`);
  assert.equal(sent[0].action, 'Open');
  renderShell(desktop.app); renderShell(desktop.app);
  assert.equal(desktop.host.calls.notify.length, 1, 'a drawing again tells nothing more');
});

test('a turn that failed is told once, and a signed-out provider says so', async t => {
  const desktop = await behind(t);
  turn(desktop, B, 'working', 'signedout');
  const sent = desktop.host.calls.notify;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'failed');
  assert.match(sent[0].title, /failed$/);
  assert.match(sent[0].body, /is signed out\.$/, 'the line says why');
  assert.equal(sent[0].target, `unit:${B}`);
  renderShell(desktop.app);
  assert.equal(desktop.host.calls.notify.length, 1);
});

test('a question that waits is told once as "needs you", with the ask as its target', async t => {
  const desktop = await behind(t);
  desktop.app.asks = { total: 1, items: [{ id: 'approval:ask-1', kind: 'approval', state: 'pending', unitId: C, title: 'git push origin main', approvalId: 'ask-1', action: 'git.push', display: 'git push origin main' }] };
  renderShell(desktop.app);
  const sent = desktop.host.calls.notify;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].kind, 'needs');
  assert.match(sent[0].title, /needs you$/);
  assert.equal(sent[0].target, 'approval:ask-1');
  assert.equal(sent[0].body, 'Permission to push: git push origin main', 'the board line 11-2c');
  renderShell(desktop.app);
  assert.equal(desktop.host.calls.notify.length, 1, 'the same question is not told again');
});

test('three things that happen between two drawings are one grouped notice, "3 notices from Plants"', async t => {
  const desktop = await behind(t);
  for (const id of [A, B]) { setLive(desktop.app, id, live('working')); }
  renderShell(desktop.app);
  setLive(desktop.app, A, live('ready')); setLive(desktop.app, B, live('failed'));
  desktop.app.asks = { total: 1, items: [{ id: 'approval:ask-2', kind: 'approval', state: 'pending', unitId: C, title: 'git push', approvalId: 'ask-2', action: 'git.push', display: 'git push' }] };
  renderShell(desktop.app);
  const sent = desktop.host.calls.notify;
  assert.equal(sent.length, 1, 'one notice for the three');
  assert.equal(sent[0].grouped, true);
  assert.equal(sent[0].title, '3 notices from Plants');
  assert.equal(sent[0].target, 'project:Plants');
  assert.match(sent[0].body, /finished/); assert.match(sent[0].body, /failed/); assert.match(sent[0].body, /needs you/);
  renderShell(desktop.app); renderShell(desktop.app);
  assert.equal(desktop.host.calls.notify.length, 1, 'told once');
});

test('with the app in front nothing is told, and what finished meanwhile is forgotten', async t => {
  const desktop = await behind(t);
  desktop.document.hasFocus = () => true;
  turn(desktop, A, 'working', 'ready');
  assert.equal(desktop.host.calls.notify.length, 0);
  desktop.document.hasFocus = () => false;
  renderShell(desktop.app);
  assert.equal(desktop.host.calls.notify.length, 0, 'a turn seen in front is not told when the window goes behind');
});

test('the tray counts follow the agents at work and the questions that wait, and are sent only when they change', async t => {
  const desktop = await behind(t);
  renderShell(desktop.app);
  const first = desktop.host.calls.tray.at(-1);
  assert.deepEqual({ working: first.working, waiting: first.waiting, language: first.language }, { working: 0, waiting: 0, language: 'en' });
  setLive(desktop.app, A, live('working')); setLive(desktop.app, B, live('working'));
  desktop.app.asks = { total: 1, items: [{ id: 'approval:ask-3', kind: 'approval', state: 'pending', unitId: C, title: 'x', approvalId: 'ask-3', action: 'git.push', display: 'x' }] };
  renderShell(desktop.app);
  const counts = desktop.host.calls.tray.at(-1);
  assert.deepEqual({ working: counts.working, waiting: counts.waiting }, { working: 2, waiting: 1 });
  const sent = desktop.host.calls.tray.length;
  renderShell(desktop.app); renderShell(desktop.app);
  assert.equal(desktop.host.calls.tray.length, sent, 'unchanged counts are not sent again');
  assert.equal(desktop.host.calls.badge.at(-1), 1, 'the taskbar counts the questions');
  setLive(desktop.app, A, live('ready'));
  renderShell(desktop.app);
  assert.equal(desktop.host.calls.tray.at(-1).working, 1);
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.equal(desktop.host.calls.tray.at(-1).language, 'es', 'the tray menu speaks the app\'s language');
});

test('Open on a notice opens what its target names: a conversation, a project, the question, or the list of what waits', async t => {
  const desktop = await behind(t);
  desktop.host.fire(`unit:${A}`);
  await waitFor(() => desktop.app.store.selected.unitId === A && desktop.app.thread?.chat, 'The conversation did not open.');
  assert.equal(desktop.app.mode, 'map');
  desktop.host.fire('project:Plants');
  await waitFor(() => desktop.app.store.selected.groupId === 'plants', 'The project did not open.');
  desktop.app.asks = { total: 1, items: [{ id: 'approval:ask-4', kind: 'approval', state: 'pending', unitId: B, title: 'x', approvalId: 'ask-4', action: 'git.push', display: 'x' }] };
  desktop.host.fire('approval:ask-4');
  await waitFor(() => desktop.app.store.selected.unitId === B || desktop.app.waitingRecord || desktop.app.openTaskId !== undefined, 'The question did not open.');
  desktop.host.fire('waiting');
  assert.equal(desktop.app.waitingOpen, true);
});

// The agent's folders (R7: `unit.folders`, the first the main one) as the service would answer them: the fixture's own service has no route for them,
// so what it answers about the unit is given the folders on its way to the app. The folders are real directories, as the service requires.
let FOLDERS = [];
const giveFolders = async (input, response) => {
  if (!FOLDERS.length || !response.ok || !/\/api\/v1\/units(\/[^/?]+)?(\?.*)?$/.test(String(input))) return response;
  const body = await response.clone().json(), mark = unit => unit && unit.id === A ? { ...unit, folders: FOLDERS } : unit;
  const data = Array.isArray(body.data?.items) ? { ...body.data, items: body.data.items.map(mark) } : mark(body.data);
  return new Response(JSON.stringify({ ...body, data }), { status: response.status, headers: { 'content-type': 'application/json' } });
};
async function withFolders(desktop, count) {
  const base = await mkdtemp(path.join(tmpdir(), 'onem1nd-p13-')), folders = [];
  for (let index = 0; index < count; index++) { const folder = path.join(base, `folder${index + 1}`); await mkdir(folder); folders.push(folder); }
  FOLDERS = folders;
  desktop.app.mode = 'map';
  desktop.app.mapState.selection = new Set([A]);
  desktop.app.mapState.onSelection([A]);
  await waitFor(() => desktop.app.thread?.chat, 'The conversation did not open.');
  await waitFor(() => (desktop.app.store.indexes.units.get(A)?.folders ?? []).length === count, 'The app did not read the folders.');
  desktop.app.thread.chat.started = true;
  renderShell(desktop.app);
  return folders;
}

test('a right click on the folder chip offers "Open in explorer", which gives the main folder to the host', async t => {
  const desktop = await behind(t, fakeHost(), giveFolders);
  const folders = await withFolders(desktop, 3);
  const chip = desktop.root.querySelector('[data-folder-main]');
  assert.equal(chip.getAttribute('data-folder-main'), folders[0]);
  assert.equal(desktop.root.querySelector('[data-folders-more]').getAttribute('data-folders-more'), '2');
  for (const handler of chip.listeners.get('contextmenu')) handler({ preventDefault() {}, clientX: 560, clientY: 96 });
  const menu = desktop.document.querySelector('[data-folder-menu]');
  assert.ok(menu, 'the chip has a menu');
  assert.equal(menu.getAttribute('data-canvas-menu'), 'true');
  const entries = menu.querySelectorAll('[data-action]');
  assert.deepEqual(entries.map(node => node.getAttribute('data-action')), ['context-open-folder']);
  assert.match(nodeText(entries[0]), /^Open in explorer$/);
  click(entries[0]);
  assert.deepEqual(desktop.host.calls.folder, [folders[0]], 'the host gets the main folder');
  // The +N chip has no menu.
  assert.equal(desktop.root.querySelector('[data-folders-more]').listeners.get('contextmenu') ?? null, null);
});

test('a window with no host that can open a folder does nothing and says nothing', async t => {
  const host = fakeHost(); delete host.openFolder;
  const desktop = await behind(t, host, giveFolders);
  await withFolders(desktop, 1);
  for (const handler of desktop.root.querySelector('[data-folder-main]').listeners.get('contextmenu')) handler({ preventDefault() {}, clientX: 1, clientY: 1 });
  click(desktop.document.querySelector('[data-action="context-open-folder"]'));
  assert.equal(host.calls.folder.length, 0);
});
