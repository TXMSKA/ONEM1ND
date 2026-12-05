import assert from 'node:assert/strict';
import test from 'node:test';
import { acknowledgeVisible, applyMessageRead, authoredMessages, createThread, incomingMessage, loadMessages, postMessage } from '../gui/app/chats.mjs';
import { createApi, dispose } from '../gui/app/api.mjs';
import { retainThreadViewport } from '../gui/app/chats.mjs';
import { conversationRows } from '../gui/app/conversation-list.mjs';

test('B06 conversations include every existing service, pin the Overseer and reuse hidden direct chats', () => {
  const units = ['executor', 'genesis', 'incubator', 'overseer', 'master'].map(role => ({ id: `root:${role}`, unit: role, role, status: 'idle' }));
  const chats = [{ id: 'overseer-chat', kind: 'direct', members: ['root:master', 'root:overseer'], listed: false },
    { id: 'group-chat', kind: 'group', title: 'Cart team', members: ['root:master', 'root:executor', 'root:genesis'], unread: 2 },
    { id: 'archived', kind: 'group', title: 'Archived', archived: true }];
  const rows = conversationRows({ units, chats });
  assert.equal(rows[0].unit.role, 'overseer');
  assert.equal(rows[0].chat.id, 'overseer-chat');
  assert.equal(rows.length, 5);
  assert.ok(rows.some(row => row.unit?.role === 'genesis'));
  assert.ok(rows.some(row => row.unit?.role === 'incubator'));
  assert.equal(rows.filter(row => row.chat?.id === 'overseer-chat').length, 1);
  assert.equal(conversationRows({ units, chats, query: 'cart', language: 'es' })[0].chat.id, 'group-chat');
  assert.deepEqual(conversationRows({ units, chats, archived: true }).map(row => row.chat.id), ['archived']);
  assert.deepEqual(conversationRows(), []);
  assert.equal(conversationRows({ units: [units[3]] }).length, 1);
  assert.equal(conversationRows({ units: Array.from({ length: 1200 }, (_, index) => ({ id: `root:worker-${index}`, unit: `worker-${index}`, role: 'executor' })) }).length, 1200);
});

test('B06 switching conversations retains the transcript position, draft and selection independently', () => {
  const first = createThread({ id: 'first' }), second = createThread({ id: 'second' });
  const host = { getAttribute: () => 'first', scrollTop: 216, scrollHeight: 2000, clientHeight: 500 };
  const composer = { getAttribute: () => 'first', value: 'Keep this draft', selectionStart: 2, selectionEnd: 6 };
  retainThreadViewport(first, host, composer);
  retainThreadViewport(second, host, composer);
  assert.equal(first.scrollTop, 216);
  assert.equal(first.nearBottom, false);
  assert.equal(first.composer, 'Keep this draft');
  assert.deepEqual(first.composerSelection, [2, 6]);
  assert.equal(second.composer, '');
  assert.equal(second.scrollTop, undefined);
});

test('Chat keeps authored Relay messages, deduplicates shared copies and ignores preload and tool records', () => {
  const authored = { id: 'one', channel: 'message', authorId: 'root:master', recipientIds: ['root:agent'], body: 'Please check.' };
  const bootstrap = { ...authored, id: 'boot', channel: 'bootstrap', body: 'Private launch input' };
  const step = { ...authored, id: 'tool', channel: 'work', body: 'Tool output' };
  assert.deepEqual(authoredMessages([authored, bootstrap, step, { ...authored }]), [authored]);
  const thread = createThread({ id: 'chat' });
  for (const message of [authored, bootstrap, step, authored]) incomingMessage(thread, message);
  assert.deepEqual(thread.messages.map(message => message.id), ['one']);
  thread.composer = 'Unsent draft'; thread.anchorId = 'one';
  assert.equal(thread.messages[0].recipientIds[0], 'root:agent');
  assert.equal(thread.composer, 'Unsent draft');
});

test('visible sent lines never infer their recipient acknowledgment', () => {
  const thread = createThread({ id: 'chat' });
  thread.messages = [{ id: 'sent', channel: 'message', authorId: 'root:master', fromId: 'root:master', read: false },
    { id: 'reply', channel: 'message', authorId: 'root:agent', fromId: 'root:agent', read: false }];
  thread.visibleIds = new Set(['sent', 'reply']);
  assert.deepEqual(acknowledgeVisible(thread), ['reply']);
  assert.equal(applyMessageRead(thread, { chatId: 'chat', readerId: 'root:other', messageIds: ['reply'] }), false);
  assert.equal(thread.messages[1].read, false);
  applyMessageRead(thread, { chatId: 'chat', readerId: 'root:master', messageIds: ['reply'] });
  assert.equal(thread.messages[1].read, true);
  assert.equal(thread.messages[0].read, false);
});

test('a late authoritative chat read clears only the confirmed send uncertainty', async t => {
  let finishRead, noteRead;
  const readHeld = new Promise(resolve => { finishRead = resolve; });
  const readStarted = new Promise(resolve => { noteRead = resolve; });
  const sends = [];
  const api = createApi({ location: { origin: 'http://127.0.0.1:9', hash: '' }, fetch: async (_input, init) => {
    if (init.method === 'POST') {
      sends.push({ id: init.headers['Idempotency-Key'], body: JSON.parse(init.body).body });
      throw new Error('The send response was lost.');
    }
    noteRead(); await readHeld;
    const first = sends[0];
    return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data: { items: [{ id: 'committed-first', operationId: first.id, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
      channel: 'message', authorId: 'root:master', body: first.body }], nextCursor: null, total: 1 },
    meta: { requestId: 'fixture-read', readAt: '2026-10-15T00:00:00.000Z', eventCursor: '1', sync: 'local' } }), { status: 200 });
  } });
  api.token = 'fixture-viewer';
  t.after(() => { finishRead(); dispose(api); });
  const thread = createThread({ id: 'chat-one' });
  const reading = loadMessages(api, thread);
  await readStarted;
  await assert.rejects(postMessage(api, thread, { body: 'First message' }), /send response was lost/);
  await assert.rejects(postMessage(api, thread, { body: 'Second message' }), /send response was lost/);
  const [first, second] = sends;
  assert.equal(api.uncertain.size, 2);
  assert.equal(thread.pendingSends.size, 2);
  const retainedSecond = thread.pendingSends.get(second.id);
  thread.composer = 'Keep the next draft';
  finishRead(); await reading;
  assert.equal(api.uncertain.has(first.id), false);
  assert.equal(api.uncertain.has(second.id), true);
  assert.equal(thread.pendingSends.has(first.id), false);
  assert.equal(thread.pendingSends.get(second.id), retainedSecond);
  assert.equal(thread.messages.filter(message => message.operationId === first.id).length, 1);
  assert.equal(thread.messages.find(message => message.operationId === first.id).id, 'committed-first');
  assert.equal(Boolean(thread.messages.find(message => message.operationId === first.id).failed), false);
  assert.equal(thread.composer, 'Keep the next draft');
});

test('B08 a created conversation is opened as its real direct chat, hidden or listed, and never as a second chat', async t => {
  const { openCreatedConversation } = await import('../gui/app/conversation-dialog.mjs');
  const unit = { id: 'project:shop:qa-aaaa', role: 'qa', revision: 'r' };
  const direct = { id: 'direct-one', kind: 'direct', members: ['root:master', unit.id], listed: false };
  const chats = [direct, { id: 'other', kind: 'direct', members: ['root:master', 'root:overseer'], listed: true }, { id: 'group', kind: 'group', members: ['root:master', unit.id, 'root:overseer'], listed: true }];
  const reads = [];
  const api = createApi({ location: { origin: 'http://127.0.0.1:9', hash: '' }, fetch: async input => {
    const url = new URL(input);
    reads.push(`${decodeURIComponent(url.pathname)}${url.search}`);
    const page = items => ({ items, nextCursor: null, total: items.length });
    const one = url.pathname.match(/\/chats\/([^/]+)$/);
    const data = one ? chats.find(chat => chat.id === decodeURIComponent(one[1])) : url.pathname.endsWith('/chats') ? page(chats.filter(chat => chat.members.includes(url.searchParams.get('unitId')) && String(chat.listed) === url.searchParams.get('listed'))) : unit;
    return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'fixture-read', readAt: '2026-11-11T00:00:00.000Z', eventCursor: '1', sync: 'local' } }), { status: 200 });
  } });
  api.token = 'fixture-viewer';
  t.after(() => dispose(api));
  const opened = await openCreatedConversation(api, { unitId: unit.id, chatId: 'direct-one' });
  assert.equal(opened.chat.id, 'direct-one'); assert.equal(opened.unit.id, unit.id);
  assert.ok(reads.some(read => read.startsWith(`/api/v1/units/${unit.id}`)) && reads.some(read => read.startsWith('/api/v1/chats/direct-one')));
  await assert.rejects(openCreatedConversation(api, { unitId: unit.id, chatId: 'other' }), error => error.code === 'conversation_mismatch');
  await assert.rejects(openCreatedConversation(api, { unitId: unit.id, chatId: 'group' }), error => error.code === 'conversation_mismatch');
  chats.push({ id: 'cluster-chat', kind: 'group', title: 'shop', members: ['root:master', unit.id], listed: true });
  assert.equal((await openCreatedConversation(api, { unitId: unit.id })).chat.id, 'direct-one', 'a cluster chat that holds the unit is not its direct chat');
  await assert.rejects(openCreatedConversation(api, { unitId: unit.id, chatId: 'cluster-chat' }), error => error.code === 'conversation_mismatch');
  direct.members = ['root:master', 'project:shop:someone'];
  assert.equal((await openCreatedConversation(api, { unitId: unit.id })).chat, null, 'a unit with no direct chat yet is selected as the unit');
  await assert.rejects(openCreatedConversation(api, { unitId: unit.id, chatId: 'direct-one' }), error => error.code === 'conversation_mismatch');
});
