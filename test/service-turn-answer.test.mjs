import assert from 'node:assert/strict';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { createNativeAdapter, enqueueStart, stopSession } from '../engine/service/adapters.mjs';
import { readSessions } from '../engine/service/projection.mjs';
import { liveState } from '../engine/service/sessions.mjs';
import { causeOf, errorWords, nativeText, noteChatTurn, noteDelivery, noteToolReply, readMessages, resetOf, takeChatTurn, turnFailure, turnText } from '../engine/service/turn-answer.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { claudeNative, fakeOwner, MODEL, report } from './native-fakes.mjs';

// N2, the turn comes back: the agent's answer is posted in the chat that asked from the program's own output, a reply made with
// the tool is not repeated, the session is working while the program writes, and a failure says its cause.
const UNIT = 'project:shop:executor-shop';
const entries = (...values) => values.map(value => ({ at: '2026-11-28T10:00:00.000Z', value }));

test('the answer of a turn is the words of each protocol, without thoughts, tools or a subagent', () => {
  assert.equal(turnText(entries(
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't', name: 'Read' }] } },
    { type: 'assistant', parent_tool_use_id: 'x', message: { content: [{ type: 'text', text: 'subagent' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'ready' }] } },
    { type: 'result', result: 'ready' })), 'Looking.\n\nready');
  assert.equal(turnText(entries({ type: 'result', result: 'only the result' })), 'only the result');
  assert.equal(turnText(entries({ type: 'result', is_error: true, result: 'Not logged in' })), '');
  assert.equal(turnText(entries({ method: 'item/completed', params: { item: { type: 'reasoning', text: 'no' } } },
    { method: 'item/completed', params: { item: { type: 'agentMessage', text: 'from codex' } } })), 'from codex');
  assert.equal(turnText(entries({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'from ' } } } },
    { method: 'session/update', params: { update: { sessionUpdate: 'agent_thought_chunk', content: { text: 'no' } } } },
    { method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { text: 'cursor' } } } })), 'from cursor');
});

test('a failure names its cause, keeps the words of the program without secrets and reads the reset hour', () => {
  assert.equal(causeOf('Claude AI usage limit reached|1796000000'), 'usage_limit');
  assert.equal(causeOf('Not logged in · Please run /login'), 'client_signed_out');
  assert.equal(causeOf('getaddrinfo ENOTFOUND api.example.com'), 'network_unavailable');
  assert.equal(causeOf('something else'), null);
  assert.equal(resetOf('limit reached|1796000000'), new Date(1796000000 * 1000).toISOString());
  const limit = turnFailure(entries({ type: 'result', is_error: true, result: 'Claude AI usage limit reached|1796000000' }));
  assert.deepEqual([limit.code, limit.resetAt], ['usage_limit', new Date(1796000000 * 1000).toISOString()]);
  assert.equal(turnFailure(entries({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: 'stream disconnected' } } } })).code, 'network_unavailable');
  assert.equal(turnFailure(entries({ type: 'result', subtype: 'success', result: 'ok' })), null);
  assert.equal(nativeText('token=abc123 for person@example.com').includes('abc123'), false);
  assert.equal(nativeText('for person@example.com').includes('person@'), false);
  // Of the protocol only the errors are kept: the conversation never is.
  assert.equal(errorWords('', '{"type":"assistant","message":{"content":[{"type":"text","text":"rate limit"}]}}\nNot logged in\n'), 'Not logged in');
});

test('a reply made with the tool is not answered twice, and a message that came during the turn stays asked', () => {
  let clock = 100;
  const context = { store: {}, now: () => clock };
  noteChatTurn(context, UNIT, 'chat-a');
  noteToolReply(context, UNIT, 'chat-a');
  assert.deepEqual(takeChatTurn(context, UNIT, 200), { chatId: 'chat-a', answered: true });
  assert.equal(takeChatTurn(context, UNIT, 200), null);
  clock = 300;
  noteChatTurn(context, UNIT, 'chat-a');
  assert.deepEqual(takeChatTurn(context, UNIT, 250, { unseen: true }), { chatId: 'chat-a', answered: false, waiting: true });
  assert.deepEqual(takeChatTurn(context, UNIT, 250), { chatId: 'chat-a', answered: false }, 'the message came while the turn ran');
  assert.deepEqual(takeChatTurn(context, UNIT, 400), { chatId: 'chat-a', answered: false }, 'so the next turn answers it');
  assert.equal(takeChatTurn(context, UNIT, 500), null);
  // A message that came during the turn and was answered by the tool after it does not stay asked.
  noteChatTurn(context, UNIT, 'chat-a');
  clock = 310;
  noteToolReply(context, UNIT, 'chat-a', 'done');
  assert.deepEqual(takeChatTurn(context, UNIT, 250), { chatId: 'chat-a', answered: true, reply: 'done' });
  assert.equal(takeChatTurn(context, UNIT, 500), null);
});

test('a conversation says why its last turn failed until the next one', () => {
  const unit = { id: UNIT, runsIn: { client: 'claude' } };
  const run = failure => [{ id: 's', unitId: UNIT, client: 'claude', state: 'registered', registeredAt: '2026-11-28T09:00:00.000Z', activity: 'idle', failure }];
  const at = '2026-11-28T10:00:00.000Z';
  assert.equal(liveState({ unit, sessions: run({ code: 'client_signed_out', at }) }).kind, 'signedout');
  assert.equal(liveState({ unit, sessions: run({ code: 'usage_limit', at }) }).kind, 'limit');
  assert.deepEqual([liveState({ unit, sessions: run({ code: 'network_unavailable', at }) }).kind, liveState({ unit, sessions: run({ code: 'network_unavailable', at }) }).detail], ['failed', 'network_unavailable']);
  assert.equal(liveState({ unit, sessions: [{ ...run({ code: 'client_exited', at })[0], state: 'stopped' }] }).kind, 'failed', 'a program that ended during a turn failed');
  assert.equal(liveState({ unit, sessions: run(null) }).kind, 'ready');
});

const HANDSHAKE = thread => [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"onem1nd","title":"ONEM1ND","version":"3.0.0"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"C:/work","model":"strong"}}',
  `{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"${thread}"}}}`,
];

async function answered(t, thread, turn, { client = 'codex', model = 'strong', make = null, heldAnswer = undefined } = {}) {
  const { createChat, deliverNotifications, postChat } = await import('../engine/service/chats.mjs');
  const { openLedger } = await import('../engine/sync/limits.mjs');
  const fixture = await makeCoreFixture();
  fixture.clock.now = Date.now();
  const adapter = make?.() ?? createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['low', 'medium', 'high'], transcript: HANDSHAKE(thread), turn });
  const events = [];
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() },
    principal: { unitId: 'root:master', audience: 'desktop' }, heldAnswer, adapters: { [client]: adapter }, projects: [{ name: 'shop', localPath: fixture.root }], ownedPids: new Set(),
    bus: { emit: event => events.push(event) }, ledger: openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.machine }) };
  t.after(async () => { await adapter.close?.(); await dispose(fixture); });
  await mkdir(path.join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(path.join(fixture.paths.mind, 'user', 'state', 'executor-shop.md'),
    `unit: executor-shop\nunit-id: ${UNIT}\nrole: executor\nstate: in\nmachine: DESKTOP\nruns-in: {"client":"${client}","model":"${model}","effort":"auto","mode":null}\n\nReady.\n`);
  const { chat } = await createChat(context, { members: [UNIT] });
  const message = await postChat(context, chat.id, { body: 'Reply with the single word: ready.' });
  await deliverNotifications(context, message.message.id);
  const directory = path.join(fixture.paths.mind, 'user', 'relay', 'chats', chat.id);
  const replies = async () => {
    const found = [];
    for (const name of await readdir(directory)) {
      if (name === 'chat.md' || !name.endsWith('.md')) continue;
      const text = await readFile(path.join(directory, name), 'utf8');
      if (text.includes(`from-id: ${UNIT}`)) found.push(text);
    }
    return found;
  };
  const until = async (check, what) => {
    for (let tries = 0; tries < 1500; tries++) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(`Timed out waiting for ${what}`);
  };
  const session = async () => (await readSessions(context)).find(item => item.unitId === UNIT);
  return { context, fixture, chat, events, replies, until, session };
}

test('a message is answered in the chat from the output of the program, and the view is told', async t => {
  const world = await answered(t, 'thread-a1', [
    '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-a1","item":{"id":"m1","type":"agentMessage","text":""}}}',
    '{"jsonrpc":"2.0","method":"item/completed","params":{"threadId":"thread-a1","item":{"id":"m1","type":"agentMessage","text":"ready"}}}',
    '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-a1","turn":{"id":"t1","status":"completed"}}}',
  ]);
  await world.until(async () => (await world.replies()).length === 1, 'the answer in the chat');
  assert.match((await world.replies())[0], /\n\nready$/);
  await world.until(() => world.events.some(event => event.name === 'message.created' && event.data.message?.fromId === UNIT && event.data.chatId === world.chat.id), 'the event of the answer');
  const activity = world.events.filter(event => event.name === 'session.changed').map(event => event.data.session.activity);
  assert.deepEqual([activity.includes('busy'), activity.at(-1)], [true, 'idle']);
  // What was asked and answered is kept on this machine, for a start that cannot reopen the conversation.
  const kept = path.join(world.context.paths.localDirectory, 'contexts', (await world.session()).id, 'native.json');
  await world.until(async () => JSON.parse(await readFile(kept, 'utf8').catch(() => '{}')).messages?.some(item => item.role === 'user' && item.content.includes('single word')), 'the kept conversation');
});

// A Claude Code agent started by a message: the program takes ONEM1ND's first instruction as a turn of its own, then the turn
// that has the message. `turn` writes one turn as the program streams it.
async function started(t, options = {}) {
  let native = null;
  const world = await answered(t, null, null, { client: 'claude', model: MODEL, ...options, make: () => createNativeAdapter('claude', {
    command: 'claude-fake', env: {}, timeoutMs: 2000, describe: async () => report('claude', 'supervised'), ownProcess: fakeOwner([]),
    createNativeLaunch: () => ({ env: {}, mcp: { name: 'onem1nd-relay', command: 'node', args: [] }, ready() {}, close() {} }),
    spawn: (command, args) => { native = claudeNative(7300); native.nativeId = args[args.indexOf('--session-id') + 1]; return native; },
  }) });
  // The start has ended: what the program writes from here on is read in order, and the next test may start the same agent.
  await world.until(() => world.events.some(event => event.name === 'session.request.changed' && JSON.stringify(event.data).includes('"started"')), 'the start');
  const processed = async () => {
    const root = path.join(world.context.paths.localDirectory, 'session-work', (await world.session()).id, 'transcript', 'counter.json');
    return JSON.parse(await readFile(root, 'utf8').catch(() => '{}')).sequence ?? 0;
  };
  let ended = 0;
  const turn = async (...blocks) => {
    const before = await processed();
    for (const block of blocks) native.stdout.emit('data', `${JSON.stringify({ type: 'assistant', session_id: native.nativeId,
      message: { content: [typeof block === 'string' ? { type: 'text', text: block } : { type: 'tool_use', id: `t${ended}`, name: `mcp__onem1nd-relay__${block.tool}`, input: {} }] } })}\n`);
    native.finishTurn();
    ended += 1;
    // Each message is counted once it is dealt with, and the end of a turn after what it posts.
    await world.until(async () => await processed() >= before + blocks.length + 1, 'the end of the turn');
  };
  const bodies = async () => (await world.replies()).map(text => text.slice(text.indexOf('\n\n') + 2).trim());
  return { ...world, turn, bodies };
}

test('the first turn of a Claude Code agent is not the answer to the message that started it', async t => {
  const world = await started(t);
  await world.turn('The agent reports that it is in.');
  assert.deepEqual(await world.bodies(), []);
  await world.turn({ tool: 'read_inbox' }, 'ready');
  await world.until(async () => (await world.bodies()).length === 1, 'the answer given as text');
  assert.deepEqual(await world.bodies(), ['ready']);
});

test('one reply when the turn with the message answers with the tool, whether its words come before or after', async t => {
  for (const words of [['Sending it now.', { tool: 'send_message' }], [{ tool: 'send_message' }, 'Sent.']]) {
    const world = await started(t);
    await world.turn('The agent reports that it is in.');
    noteToolReply(world.context, UNIT, world.chat.id, 'ready');
    await world.turn({ tool: 'read_inbox' }, ...words);
    await world.turn('Nothing else to add.');
    assert.deepEqual(await world.bodies(), [], 'the tool\'s message is the only reply');
  }
});

test('a first turn that read the message answers it, and the turn after it adds nothing', async t => {
  const world = await started(t);
  await world.turn({ tool: 'read_inbox' }, 'ready');
  await world.until(async () => (await world.bodies()).length === 1, 'the answer');
  await world.turn('I already answered.');
  assert.deepEqual(await world.bodies(), ['ready']);
});

test('a turn stopped by the usage limit posts nothing and shows the limit', async t => {
  const world = await answered(t, 'thread-a2', [
    '{"jsonrpc":"2.0","method":"item/started","params":{"threadId":"thread-a2","item":{"id":"c1","type":"commandExecution","command":"ls"}}}',
    '{"jsonrpc":"2.0","method":"turn/completed","params":{"threadId":"thread-a2","turn":{"id":"t1","status":"failed","error":{"message":"You have hit your usage limit.","codexErrorInfo":"usageLimitExceeded"}}}}',
  ]);
  await world.until(async () => (await world.session())?.failure?.code === 'usage_limit', 'the limit on the session');
  assert.equal((await world.replies()).length, 0);
  assert.equal((await world.session()).quota.exhausted, true);
  assert.equal(liveState({ unit: { id: UNIT }, sessions: [await world.session()] }).kind, 'limit');
});

// Security round 4, one reply per turn: words that no later turn replaces are the reply.
const SHORT = { heldAnswer: { foldMs: 150, waitMs: 600 } };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

test('one turn that was handed the message while it ran: its words are the reply', async t => {
  const world = await started(t, SHORT);
  noteDelivery(world.context, UNIT);
  world.fixture.clock.now += 1000;
  await world.turn('ready');
  await world.until(async () => (await world.bodies()).length === 1, 'the held words');
  await world.turn('Nothing else.');
  assert.deepEqual(await world.bodies(), ['ready']);
});

test('while another turn is still to come the words wait, and its answer replaces them', async t => {
  const world = await started(t, { heldAnswer: { foldMs: 150, waitMs: 120000 } });
  await world.turn('The agent reports that it is in.');
  await pause(250);
  assert.deepEqual(await world.bodies(), [], 'the message is not yet handed over');
  noteDelivery(world.context, UNIT);
  await world.turn({ tool: 'read_inbox' }, 'ready');
  await pause(900);
  assert.deepEqual(await world.bodies(), ['ready']);
});

test('a message that is never handed over is answered with the words that waited', async t => {
  const world = await started(t, SHORT);
  await world.turn('The agent reports that it is in.');
  await world.until(async () => (await world.bodies()).length === 1, 'the held words');
  assert.deepEqual(await world.bodies(), ['The agent reports that it is in.']);
});

test('a later turn that says nothing leaves the held words as the reply', async t => {
  const world = await started(t, SHORT);
  await world.turn('ready');
  noteDelivery(world.context, UNIT);
  await world.turn({ tool: 'read_file' });
  await world.until(async () => (await world.bodies()).length === 1, 'the held words');
  assert.deepEqual(await world.bodies(), ['ready']);
});

test('a session that ends posts what it held, and the next one is asked nothing of it', async t => {
  const world = await started(t);
  await world.turn('Words of the first session.');
  assert.deepEqual(await world.bodies(), []);
  await stopSession(world.context, (await world.session()).id, { confirmed: true });
  await world.until(async () => (await world.bodies()).length === 1, 'the held words');
  assert.equal(takeChatTurn(world.context, UNIT, Date.now()), null, 'nothing stays asked');
  assert.equal(world.context.store.turnedSessions.size, 0);
});

test('the messages count as read only through the server ONEM1ND named', () => {
  const used = name => entries({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name }] } });
  assert.equal(readMessages(used('mcp__onem1nd-relay__read_inbox'), 'onem1nd-relay'), true);
  assert.equal(readMessages(used('mcp__m1nd_tools__history'), 'm1nd tools'), true);
  assert.equal(readMessages(used('mcp__onem1nd-relay__read_inbox'), 'm1nd-tools'), false);
  assert.equal(readMessages(used('mcp__onem1nd-relay__read_inbox'), null), false);
});
