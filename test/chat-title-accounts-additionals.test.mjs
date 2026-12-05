import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { world } from './history-fixture.mjs';

// P4, second follow-up: 5 the name of a group chat, 6 sign in on an account, 7 the installer's Additionals shown in Settings.
const refusal = async (w, method, target, body, status, code, options) => {
  const answer = await w.send(method, target, body, options);
  assert.deepEqual([answer.status, answer.json?.error?.code], [status, code], answer.raw);
};

for (const [label, open] of [
  ['a personal group', async w => w.groupChat(['root:builder', 'root:helper'])],
  ['a chat of several units made with POST /chats', async w => w.data('POST', '/chats', { members: ['root:builder', 'root:helper'], title: 'Plants' }, 201)],
]) {
  test(`${label}: PATCH /chats/:id names the chat, and refuses what is not a name`, async t => {
    const w = await world(t);
    await w.unit('builder'); await w.unit('helper');
    const chat = await open(w);
    const target = `/chats/${chat.id}`, revision = (await w.chat(chat.id)).revision;
    await refusal(w, 'PATCH', target, { title: '', expectedRevision: revision }, 422, 'invalid_body');
    await refusal(w, 'PATCH', target, { title: '   ', expectedRevision: revision }, 422, 'invalid_body');
    await refusal(w, 'PATCH', target, { title: 'x'.repeat(81), expectedRevision: revision }, 422, 'invalid_body');
    await refusal(w, 'PATCH', target, { title: 'two\nlines', expectedRevision: revision }, 422, 'invalid_body');
    await refusal(w, 'PATCH', target, { title: 7, expectedRevision: revision }, 422, 'invalid_body');
    await refusal(w, 'PATCH', target, { title: 'Garden', expectedRevision: '0'.repeat(64) }, 409, 'revision_conflict');
    await refusal(w, 'PATCH', target, { title: 'Garden', expectedRevision: revision, extra: 1 }, 400, 'unknown_field');
    await refusal(w, 'PATCH', target, { title: 'Garden', expectedRevision: revision }, 403, 'forbidden', { as: w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token });
    await refusal(w, 'PATCH', `/chats/${randomUUID()}`, { title: 'Garden', expectedRevision: revision }, 404, 'chat_not_found');
    assert.equal((await w.chat(chat.id)).revision, revision, 'a refusal changes nothing');
    const named = await w.data('PATCH', target, { title: `  ${'é'.repeat(80)}  `, expectedRevision: revision });
    assert.equal(named.chat?.title ?? named.title, 'é'.repeat(80));
    assert.equal((await w.chat(chat.id)).title, 'é'.repeat(80));
    // Pinned and the name together.
    const both = await w.data('PATCH', target, { title: 'Garden', pinned: true, expectedRevision: (await w.chat(chat.id)).revision });
    assert.deepEqual([(both.chat ?? both).title, (both.chat ?? both).pinned], ['Garden', true]);
    if (label === 'a personal group') assert.equal((await w.data('GET', '/groups')).items.find(item => item.id === chat.id).title, 'Garden', 'the room has the name too');
    // The room still takes its other changes: its chat and its record stayed together.
    assert.equal((await w.send('PATCH', target, { pinned: false, expectedRevision: (await w.chat(chat.id)).revision })).status, 200);
  });
}

test('a direct chat is not named, and a chat is named when it is made', async t => {
  const w = await world(t);
  await w.unit('builder'); await w.unit('helper');
  const direct = await w.directChat('root:builder');
  await refusal(w, 'PATCH', `/chats/${direct.id}`, { title: 'Mine', expectedRevision: (await w.chat(direct.id)).revision }, 422, 'invalid_body');
  const room = await w.data('POST', '/chats', { members: ['root:builder', 'root:helper'], title: 'Message all' }, 201);
  assert.equal(room.title, 'Message all');
  await refusal(w, 'POST', '/chats', { members: ['root:builder', 'root:helper'], title: 'x'.repeat(81) }, 422, 'invalid_body');
  await refusal(w, 'POST', '/chats', { members: ['root:builder', 'root:helper'], title: '' }, 422, 'invalid_body');
});

test('sign in takes the account beside the client, and opens that account\'s own home', async t => {
  const w = await world(t);
  const added = await w.data('POST', '/settings/accounts', { client: 'claude', label: 'Studio' });
  const account = added.clients.claude.find(item => item.label === 'Studio');
  assert.ok(account);
  w.terminals.length = 0;
  const one = await w.data('POST', '/settings/accounts/sign-in', { client: 'claude', accountId: account.id });
  assert.deepEqual([one.signIn.client, one.signIn.accountId, one.signIn.state], ['claude', account.id, 'opened']);
  assert.equal(w.terminals.length, 1);
  assert.deepEqual([w.terminals[0].client, w.terminals[0].home], ['claude', account.home]);
  // Without the account, or with the default, it is the default account as before.
  const def = await w.data('POST', '/settings/accounts/sign-in', { client: 'claude' });
  assert.equal(def.signIn.accountId, undefined);
  assert.notEqual(w.terminals.at(-1).home, account.home);
  await w.data('POST', '/settings/accounts/sign-in', { client: 'claude', accountId: 'default' });
  assert.equal(w.terminals.length, 3);
  // What it refuses.
  await refusal(w, 'POST', '/settings/accounts/sign-in', { client: 'claude', accountId: 'nobody' }, 404, 'account_unavailable');
  await refusal(w, 'POST', '/settings/accounts/sign-in', { client: 'claude', accountId: '../x' }, 422, 'invalid_body');
  await refusal(w, 'POST', '/settings/accounts/sign-in', { client: 'claude', accountId: 5 }, 422, 'invalid_body');
  await refusal(w, 'POST', '/settings/accounts/sign-in', { client: 'cursor', accountId: 'studio' }, 422, 'invalid_body');
  await refusal(w, 'POST', '/settings/accounts/sign-in', { client: 'claude', accountId: account.id, extra: 1 }, 400, 'unknown_field');
  await refusal(w, 'POST', '/settings/accounts/sign-in', { accountId: account.id }, 422, 'invalid_body');
  await refusal(w, 'POST', '/settings/accounts/sign-in', { client: 'claude', accountId: account.id }, 403, 'forbidden', { as: w.core.credentials.issue({ audience: 'agent', unitId: 'root:builder', capabilities: ['read'] }).token });
  assert.equal(w.terminals.length, 3, 'a refusal opens nothing');
  // Remove still needs its account.
  await refusal(w, 'POST', '/settings/accounts/remove', { client: 'claude', confirmed: true }, 422, 'invalid_body');
});

test('Settings gives the three choices of the installer\'s Additionals, read from the file the installer kept', async t => {
  const w = await world(t);
  assert.equal((await w.data('GET', '/settings/agents')).additionals, null, 'no file: none');
  const file = path.join(w.fixture.paths.localDirectory, 'additionals.json');
  await mkdir(path.dirname(file), { recursive: true });
  const record = { format: 'onem1nd-additionals-v1', machine: w.machine, status: 'recorded-only', knowledge: ['writing', 'research'], ollama: true, lyra: true, share: false };
  await writeFile(file, JSON.stringify(record));
  assert.deepEqual((await w.data('GET', '/settings/agents')).additionals, { status: 'recorded-only', knowledge: ['writing', 'research'], ollama: true, lyra: true, share: false });
  // It is read and shown only: reading it starts nothing and writes nothing.
  assert.equal(w.captured.length, 0);
  // A file of another computer, a damaged file, or one that is not the installer's says nothing.
  await writeFile(file, JSON.stringify({ ...record, machine: 'ELSEWHERE' }));
  assert.equal((await w.data('GET', '/settings/agents')).additionals, null);
  await writeFile(file, '{ not json');
  assert.equal((await w.data('GET', '/settings/agents')).additionals, null);
  await writeFile(file, JSON.stringify({ ...record, format: 'other', ollama: 'yes' }));
  assert.equal((await w.data('GET', '/settings/agents')).additionals, null);
  await writeFile(file, JSON.stringify({ ...record, knowledge: ['ok', 7, ''], ollama: 'yes', share: true }));
  assert.deepEqual((await w.data('GET', '/settings/agents')).additionals, { status: 'recorded-only', knowledge: ['ok'], ollama: false, lyra: true, share: true });
});
