import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGroup, removeGroup, removeUnit } from '../gui/app/actions.mjs';
import { createApi, request } from '../gui/app/api.mjs';
import { restoreThen } from '../gui/app/conversation-list.mjs';
import { openDirectChat, restoreTarget } from '../gui/app/chats.mjs';
import { createGuiFixture } from './gui-fixture.mjs';
import { Browser } from './visual/chrome.mjs';
import { desktopScene, jsonReply } from './visual/desktop-cover-helpers.mjs';

// Archived is its own list (board 4-12): a head with the way back, the archived conversations, no "New conversation". An archived
// conversation opens with a bar in the place of the message field. Restore is always a route, never Undo: the unit's
// (POST /units/:unitId/restore) or, for a room, the group's (POST /groups/:groupId/restore; a stand-in here until P4's lands).

const ID = 'project:blog:executor-shop';
const envelope = data => ({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'p2-test', readAt: '2026-11-12T10:00:00.000Z', eventCursor: 1, sync: 'local' } });
const apiFor = url => { const parsed = new URL(url); return createApi({ location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash }, history: { replaceState() {} }, fetch: globalThis.fetch.bind(globalThis) }); };

async function archivedScene(t, route) {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const api = apiFor(fixture.desktopUrl);
  const chat = (await openDirectChat(api, [ID])).data;
  const archivedUnit = (await request(api, 'GET', `/units/${encodeURIComponent(ID)}`)).data;
  await removeUnit(api, archivedUnit);
  const scene = await desktopScene({ after() {} }, browser, fixture, 'en', await mkdtemp(path.join(tmpdir(), 'onem1nd-p2-')), { route });
  await scene.visible('[data-conversation="root:overseer"]');
  return { ...scene, chat, api, archivedUnit };
}
// The list is drawn again while it loads, which can replace the button under a click; the click is made again until the list opens.
const openArchived = async ({ page, click }) => {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await click('[data-action="archived-chats"]');
    try { await page.waitFor(() => document.querySelector('[data-archived-head]'), { message: 'the Archived list', timeout: 8000 }); return; } catch { /* click again */ }
  }
  throw new Error('The Archived list did not open.');
};

test('what restores an archived conversation: the unit of a direct chat, the group of a room, never a change id', () => {
  const direct = { id: 'c1', kind: 'direct', archived: true, members: ['root:master', ID] };
  assert.deepEqual(restoreTarget(direct), { kind: 'unit', unitId: ID });
  assert.deepEqual(restoreTarget({ ...direct, changeId: 'chg-1' }), { kind: 'unit', unitId: ID }, 'a change id on the row is not used');
  assert.deepEqual(restoreTarget({ id: 'g1', kind: 'group', archived: true, members: ['root:master', ID, 'root:x'] }), { kind: 'group', groupId: 'g1' });
  assert.equal(restoreTarget({ ...direct, archived: false }), null, 'a conversation that is not archived is not restored');
});

test('after a restore the toast is called when ctx.toast is there, in the language of the app, and nothing breaks when it is not', async () => {
  const sent = [];
  const fetchStub = async (url, init) => {
    sent.push(init.method + ' ' + new URL(url).pathname);
    const data = new URL(url).pathname.endsWith('/view') ? { mind: { machine: 'DESKTOP' } } : {};
    return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'r', readAt: '2026-11-12T10:00:00.000Z', eventCursor: 1, sync: 'local' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const api = createApi({ location: { origin: 'http://127.0.0.1:1', pathname: '/', search: '', hash: '' }, history: { replaceState() {} }, fetch: fetchStub });
  api.token = 'test';
  const toasts = [], drawn = [];
  const room = () => ({ id: 'g-shop', kind: 'group', title: 'Shop team', archived: true, revision: 'rev-1', members: ['root:master', ID] });
  await restoreThen({ api, language: 'en', rerender: () => drawn.push(1), toast: message => toasts.push(message) }, room());
  await restoreThen({ api, language: 'es', rerender: () => drawn.push(1), toast: message => toasts.push(message) }, room());
  assert.deepEqual(toasts, ['Shop team restored.', 'Shop team restaurada.']);
  assert.equal(drawn.length, 2);
  assert.deepEqual(sent, ['GET /api/v1/view', 'POST /api/v1/groups/g-shop/restore', 'GET /api/v1/view', 'POST /api/v1/groups/g-shop/restore']);
  const chat = room();
  await restoreThen({ api, language: 'en', rerender() {} }, chat);
  assert.equal(chat.archived, false, 'without ctx.toast the restore still finishes');
});

test('Archived opens its own list, with a way back, and the conversation list returns', { timeout: 240000 }, async t => {
  const scene = await archivedScene(t);
  const { page, click, chat } = scene;
  assert.ok(await page.eval(() => Boolean(document.querySelector('.o-list .o-new') && document.querySelector('[data-list-heading]'))), 'the conversation list has New conversation and headings');
  await openArchived(scene);
  await page.waitFor(id => document.querySelector('.o-list [data-conversation="chat:' + id + '"]'), { args: [chat.id], message: 'the archived row', timeout: 30000 });
  const state = await page.eval(() => ({
    title: document.querySelector('[data-archived-head] h2')?.textContent, back: document.querySelector('[data-archived-head] [data-action="archived-chats"]')?.getAttribute('aria-label'),
    newButton: Boolean(document.querySelector('.o-list .o-new')), headings: document.querySelectorAll('[data-list-heading]').length,
    overseer: Boolean(document.querySelector('[data-conversation="root:overseer"]')), rows: [...document.querySelectorAll('.o-list [data-conversation]')].map(node => node.getAttribute('data-conversation')),
    footer: [...document.querySelectorAll('.o-list > .o-btn.quiet')].length, search: Boolean(document.querySelector('.o-list [data-conversation-search]')) }));
  assert.equal(state.title, 'Archived'); assert.equal(state.back, 'Back');
  assert.equal(state.newButton, false); assert.equal(state.headings, 0); assert.equal(state.overseer, false);
  assert.ok(state.rows.includes(`chat:${chat.id}`), 'the archived conversation is listed');
  assert.equal(state.footer, 0, 'the Archived button is the way back now'); assert.ok(state.search);
  await click('[data-archived-head] [data-action="archived-chats"]');
  await page.waitFor(() => document.querySelector('.o-list .o-new') && !document.querySelector('[data-archived-head]'), { message: 'the conversation list', timeout: 30000 });
  assert.ok(await page.eval(() => Boolean(document.querySelector('[data-conversation="root:overseer"]'))));
});

test('an archived conversation shows the restore bar and no message field', { timeout: 240000 }, async t => {
  const scene = await archivedScene(t);
  const { page, click, chat } = scene;
  assert.ok(await page.eval(() => Boolean(document.querySelector('.composer'))), 'a conversation has its message field');
  await openArchived(scene);
  await click(`[data-conversation="chat:${chat.id}"]`);
  await page.waitFor(() => document.querySelector('[data-archived-bar]'), { message: 'the restore bar', timeout: 30000 });
  const bar = await page.eval(() => ({ words: document.querySelector('[data-archived-bar] b')?.textContent, restore: document.querySelector('[data-archived-bar] [data-action="restore-archived"]')?.textContent,
    disabled: document.querySelector('[data-archived-bar] [data-action="restore-archived"]')?.disabled, field: Boolean(document.querySelector('.composer-field')), input: Boolean(document.querySelector('.composer, [data-composer]')) }));
  assert.equal(bar.words, 'This conversation is archived.'); assert.equal(bar.restore, 'Restore'); assert.equal(bar.disabled, false);
  assert.equal(bar.field, false, 'no message field'); assert.equal(bar.input, false, 'no message input');
});

test('a change id on the row is ignored: Restore goes by the unit route and never calls Undo', { timeout: 240000 }, async t => {
  const calls = [];
  let chatId = null;
  const route = async (request, url) => {
    if (request.method === 'GET' && url.pathname === '/api/v1/chats' && url.searchParams.get('archived') === 'true') {
      const reply = await fetch(url, { headers: request.headers }), body = await reply.json();
      for (const item of body.data?.items ?? []) { item.changeId = 'change-p2-1'; chatId = item.id; }
      return jsonReply(body, reply.status);
    }
    if (request.method === 'POST' && /\/(undo|restore)$/.test(url.pathname)) { calls.push(decodeURIComponent(url.pathname)); return jsonReply(envelope({ id: ID })); }
    return null;
  };
  const scene = await archivedScene(t, route);
  const { page, click } = scene;
  await openArchived(scene);
  await page.waitFor(() => document.querySelector('.o-list [data-conversation^="chat:"]'), { message: 'the archived row', timeout: 30000 });
  assert.ok(chatId, 'the stand-in gave the row a change id');
  await click('[data-conversation="chat:' + chatId + '"]');
  await page.waitFor(() => document.querySelector('[data-archived-bar]'), { message: 'the restore bar', timeout: 30000 });
  await click('[data-action="restore-archived"]');
  await page.waitFor(() => !document.querySelector('[data-archived-bar]'), { message: 'the bar leaves once restored', timeout: 30000 });
  assert.deepEqual(calls, ['/api/v1/units/' + ID + '/restore']);
  assert.ok(await page.eval(() => Boolean(document.querySelector('.composer'))), 'the message field is back');
});

test('an archived room has an enabled Restore, which calls the group route with the machine and the chat revision', { timeout: 240000 }, async t => {
  const calls = [];
  const route = async (request, url) => {
    if (request.method === 'POST' && /^\/api\/v1\/groups\/[^/]+\/restore$/.test(url.pathname)) { calls.push({ path: url.pathname, body: JSON.parse(request.body ?? '{}') }); return jsonReply(envelope({ id: 'x' })); }
    if (request.method === 'POST' && /\/undo$/.test(url.pathname)) calls.push({ path: url.pathname, wrong: true });
    return null;
  };
  const scene = await archivedScene(t, route);
  const { page, click, api } = scene;
  const group = (await createGroup(api, 'Shop team', ['project:shop:executor-shop', 'root:overseer'])).data;
  await removeGroup(api, group);
  const chat = (await request(api, 'GET', '/chats', { query: { archived: 'true', listed: 'false', limit: '100' } })).data.items.find(item => item.id === group.id);
  assert.ok(chat?.archived && chat.kind === 'group', 'the room left an archived group chat');
  await openArchived(scene);
  await page.waitFor(id => document.querySelector('.o-list [data-conversation="chat:' + id + '"]'), { args: [group.id], message: 'the archived room', timeout: 30000 });
  await click('[data-conversation="chat:' + group.id + '"]');
  await page.waitFor(() => document.querySelector('[data-archived-bar]'), { message: 'the restore bar', timeout: 30000 });
  assert.equal(await page.eval(() => document.querySelector('[data-action="restore-archived"]').disabled), false, 'Restore is not disabled for a room');
  await click('[data-action="restore-archived"]');
  await page.waitFor(() => !document.querySelector('[data-archived-bar]'), { message: 'the bar leaves once restored', timeout: 30000 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/v1/groups/' + group.id + '/restore');
  assert.equal(typeof calls[0].body.machine, 'string', 'the machine is named');
  assert.equal(calls[0].body.expectedRevision, chat.revision);
});

test('Restore calls the unit restore with its machine and revision when the row carries no change id', { timeout: 240000 }, async t => {
  const calls = [];
  const route = async (request, url) => {
    if (request.method === 'POST' && /^\/api\/v1\/units\/[^/]+\/restore$/.test(url.pathname)) { calls.push({ path: decodeURIComponent(url.pathname), body: JSON.parse(request.body ?? '{}') }); return jsonReply(envelope({ id: ID })); }
    if (request.method === 'POST' && /\/undo$/.test(url.pathname)) calls.push({ path: url.pathname, wrong: true });
    return null;
  };
  const scene = await archivedScene(t, route);
  const { page, click, chat, api } = scene;
  await openArchived(scene);
  await click(`[data-conversation="chat:${chat.id}"]`);
  await page.waitFor(() => document.querySelector('[data-archived-bar]'), { message: 'the restore bar', timeout: 30000 });
  const archived = (await request(api, 'GET', '/units', { query: { archived: 'true', limit: '100' } })).data.items.find(item => item.id === ID);
  assert.ok(archived?.revision && archived.machine, 'the archived unit carries a revision and a machine');
  await click('[data-action="restore-archived"]');
  await page.waitFor(() => !document.querySelector('[data-archived-bar]'), { message: 'the bar leaves once restored', timeout: 30000 });
  assert.deepEqual(calls, [{ path: `/api/v1/units/${ID}/restore`, body: { machine: archived.machine, expectedRevision: archived.revision } }]);
});

test('a right click on an archived row offers Restore, which calls the unit restore as the bar does', { timeout: 240000 }, async t => {
  const calls = [];
  const route = async (request, url) => {
    if (request.method === 'POST' && /^\/api\/v1\/units\/[^/]+\/restore$/.test(url.pathname)) { calls.push(decodeURIComponent(url.pathname)); return jsonReply(envelope({ id: ID })); }
    return null;
  };
  const scene = await archivedScene(t, route);
  const { page, chat } = scene;
  await openArchived(scene);
  await page.waitFor(id => document.querySelector('.o-list [data-conversation="chat:' + id + '"]'), { args: [chat.id], message: 'the archived row', timeout: 30000 });
  await page.eval(id => document.querySelector('[data-conversation="chat:' + id + '"]').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 150, clientY: 190 })), chat.id);
  await page.waitFor(() => document.querySelector('[data-context-menu] [data-action="context-restore"]'), { message: 'the row menu', timeout: 20000 });
  assert.equal(await page.eval(() => document.querySelector('[data-context-menu] [data-action="context-restore"]').textContent), 'Restore');
  assert.equal(await page.eval(() => document.querySelectorAll('[data-context-menu] [data-action]').length), 1, 'Restore is the only entry');
  await scene.click('[data-context-menu] [data-action="context-restore"]');
  await page.waitFor(id => !document.querySelector('.o-list [data-conversation="chat:' + id + '"]'), { args: [chat.id], message: 'the row leaves the Archived list', timeout: 30000 });
  assert.deepEqual(calls, [`/api/v1/units/${ID}/restore`]);
});

test('both composer hooks on the one name: an archived chat gets the bar and no chip, any other chat keeps its field and gets the chip', { timeout: 240000 }, async t => {
  const scene = await archivedScene(t);
  const out = await scene.page.eval(async () => {
    const hooks = await import('/app/final-hooks.mjs');
    const field = () => {
      const label = document.createElement('label'); label.className = 'field composer-field';
      const row = document.createElement('div'); row.className = 'composer-row';
      const send = document.createElement('button'); send.className = 'composer-send'; row.append(send); label.append(row);
      return label;
    };
    const unit = { id: 'project:shop:chip', revision: 'r1', machine: 'DESKTOP', runsIn: { client: 'codex', model: 'gpt-5' } };
    const ctx = chat => ({ document, language: 'en', api: { location: { origin: 'http://127.0.0.1:1' } }, unit, chat, session: null, rerender() {} });
    const seen = chat => { const node = hooks.applyFinal('composer', field(), ctx(chat)); return { bar: node.hasAttribute('data-archived-bar'), chip: Boolean(node.querySelector('[data-action="model-chip"]')), field: node.classList.contains('composer-field') }; };
    return { archived: seen({ id: 'c1', kind: 'direct', started: true, archived: true, members: ['root:master', 'project:shop:chip'] }), open: seen({ id: 'c2', kind: 'direct', started: true, archived: false, members: ['root:master', 'project:shop:chip'] }) };
  });
  assert.deepEqual(out.archived, { bar: true, chip: false, field: false }, 'the bar replaces the field and no chip is added');
  assert.deepEqual(out.open, { bar: false, chip: true, field: true }, 'another chat keeps its field and gets the chip');
});
