import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createNativeAdapter, sanitizeSessionTranscript } from '../engine/service/adapters.mjs';
import { addKey, maskSavedKeys, removeKey } from '../engine/service/api-keys.mjs';
import { createEventBus } from '../engine/service/events.mjs';
import { createStore } from '../engine/service/store.mjs';
import { FAKE_KEY, OTHER_KEY, everyFile, fakeSealer, until, wait, world } from './p11-fixture.mjs';

// The fake key is saved, replaced, imported and sent in refused requests; a program of the person speaks it in its transcript.
// Then nothing the service wrote, answered, announced or printed holds it, in any of the forms it could be copied in.

const HANDSHAKE = thread => [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"onem1nd"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"C:/work"}}',
  `{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"${thread}"}}}`,
];
const forms = secret => [secret, Buffer.from(secret).toString('base64'), Buffer.from(secret).toString('hex'), encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)];

function listen() {
  const written = [];
  const out = process.stdout.write, err = process.stderr.write;
  process.stdout.write = (chunk, ...rest) => { written.push(String(chunk)); return out.call(process.stdout, chunk, ...rest); };
  process.stderr.write = (chunk, ...rest) => { written.push(String(chunk)); return err.call(process.stderr, chunk, ...rest); };
  return { written, stop() { process.stdout.write = out; process.stderr.write = err; } };
}

test('the saved keys appear in no answer, event, log line, transcript, chat or file, and a program is given none', async t => {
  const printed = listen();
  t.after(() => printed.stop());
  const frames = [];
  const bus = createEventBus({ now: () => Date.now(), machine: 'DESKTOP' });
  bus.subscribe({ stableId: 'desktop-1', audience: 'desktop', unitId: 'root:master', capabilities: ['read'], chatIds: [], resourceIds: [] }, {}, frame => frames.push(frame));

  const captured = [];
  let threads = 0;
  const adapter = createNativeAdapter('codex', { fixture: true, models: ['strong'], efforts: ['high'], get transcript() { return HANDSHAKE(`thread-${threads}`); } });
  const create = adapter.create.bind(adapter);
  adapter.create = input => { threads += 1; captured.push(input); return create(input); };
  const vault = createVaultFor(OTHER_KEY);
  const w = await world(t, { ...fakeSealer, bus, chatAutoStart: true, adapters: { codex: adapter }, vaultKeys: vault, ollama: { url: 'http://127.0.0.1:1' } });
  t.after(() => adapter.close?.());

  const answers = [];
  const send = async (...args) => { const answer = await w.send(...args); answers.push(answer.raw); return answer; };
  const body = extra => ({ machine: w.machine, ...extra });

  // Every key route, with the key in the request, and refusals that carry it in the request too.
  const added = await send('POST', '/settings/keys', body({ name: 'Studio', value: FAKE_KEY }));
  assert.equal(added.status, 201);
  await send('POST', '/settings/keys', body({ name: 'Studio', value: FAKE_KEY }));
  await send('POST', '/settings/keys', { machine: 'ELSEWHERE', name: 'Two', value: FAKE_KEY });
  await send('POST', '/settings/keys', body({ name: 'Two', value: FAKE_KEY, provider: 'claude' }));
  await send('POST', '/settings/keys', body({ name: '', value: FAKE_KEY }));
  await send('POST', `/settings/keys/${added.json.data.id}/replace`, body({ value: OTHER_KEY }));
  await send('POST', `/settings/keys/${added.json.data.id}/replace`, body({ value: FAKE_KEY }));
  const imported = await send('POST', '/settings/keys/import', body({ name: 'Vault one' }));
  assert.equal(imported.status, 201, imported.raw);
  for (const target of ['/settings/keys', '/settings/local', '/settings/agents', '/settings/accounts', '/settings/local-models']) await send('GET', target);

  // A program of the person writes both values in what it says, and its reply is posted in the conversation.
  await send('POST', '/units', { unit: 'builder', role: 'executor', scope: 'root', machine: w.machine });
  const unit = await send('GET', '/units/root:builder');
  await send('PATCH', '/units/root:builder/runs-in', { machine: w.machine, runsIn: { client: 'codex', model: 'strong', effort: 'high', mode: null }, useAsDefault: false, expectedRevision: unit.json.data.revision });
  const chat = (await send('POST', '/chats', { members: ['root:builder'], title: 'Plants' })).json.data;
  assert.equal((await send('POST', `/chats/${chat.id}/messages`, { body: 'hello' })).status, 201);
  await until(() => captured.length, 'the agent to start');
  assert.deepEqual(Object.keys(captured[0]).filter(key => forms(FAKE_KEY).some(form => String(JSON.stringify(captured[0][key]) ?? '').includes(form))), [], 'the start request holds no key');
  await captured[0].workTranscript({ method: 'turn/started', params: { threadId: 'thread-1' } });
  await captured[0].workTranscript({ method: 'item/completed', params: { threadId: 'thread-1', item: { type: 'agentMessage', text: `your key is ${FAKE_KEY} and the other is ${OTHER_KEY}` } } });
  await captured[0].workTranscript({ method: 'turn/completed', params: { threadId: 'thread-1' } });
  const reply = await until(async () => (await w.send('GET', `/chats/${chat.id}/messages`)).json.data.items.find(item => item.authorId === 'root:builder'), 'the reply to be posted', { timeout: 20000 });
  assert.match(reply.body, /your key is \[redacted\] and the other is \[redacted\]/, 'the reply was posted with both values cut');
  await wait(300);
  answers.push(JSON.stringify((await w.send('GET', `/chats/${chat.id}/messages`)).json));

  const sessionFiles = (await everyFile(w.fixture.paths.localDirectory)).filter(found => /session-work/.test(found.file) && /transcript/.test(found.file) && !/counter/.test(found.file));
  assert.ok(sessionFiles.some(found => found.bytes.toString('utf8').includes('[redacted]')), 'the transcript line was written with the values cut');

  // The searches.
  const secrets = [FAKE_KEY, OTHER_KEY];
  const holds = text => secrets.flatMap(secret => forms(secret)).find(form => text.includes(form));
  for (const raw of answers) assert.equal(holds(raw), undefined, `an answer holds a key: ${raw.slice(0, 80)}`);
  assert.equal(holds(JSON.stringify(frames)), undefined, 'an event frame holds a key');
  assert.equal(holds(JSON.stringify(w.fixture.events)), undefined, 'a store event holds a key');
  assert.equal(holds(printed.written.join('')), undefined, 'a log line holds a key');
  for (const found of await everyFile(w.fixture.root)) {
    const text = found.bytes.toString('latin1');
    assert.equal(holds(text), undefined, `${path.relative(w.fixture.root, found.file)} holds a key`);
    assert.ok(!secrets.some(secret => found.bytes.includes(Buffer.from(secret, 'utf16le'))), `${found.file} holds a key as UTF-16`);
  }
  assert.ok(frames.length > 0, 'the events were listened to');
});

function createVaultFor(value) {
  return {
    installed: () => true, state: () => 'ready',
    list: async () => [{ id: 'entry-1', label: 'Studio key' }],
    getKey: async () => value,
  };
}

test('masking follows the saved keys: added, kept after a restart, dropped when the key is removed', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'keys-mask-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const localDirectory = path.join(root, 'local');
  await mkdir(localDirectory, { recursive: true });
  const context = { ...fakeSealer, store: createStore({ root, mindPath: path.join(root, 'mind'), localDirectory }), paths: { localDirectory, machine: 'M' } };
  const secret = 'sk-test-MASK0123456789abcdef-9999';
  const line = `before ${secret} after`;
  assert.equal(maskSavedKeys(line), line, 'nothing is cut before a key is saved');
  const item = await addKey(context, { name: 'Masked', value: secret });
  assert.equal(maskSavedKeys(line), 'before [redacted] after');
  assert.deepEqual(sanitizeSessionTranscript({ text: line, nested: [{ more: `${secret}${secret}` }], token: secret }), { text: 'before [redacted] after', nested: [{ more: '[redacted][redacted]' }] });

  // A service that starts later reads the saved file and cuts the value before its first line. A process of its own proves it.
  const script = `
    import { ensureKeyMasking, maskSavedKeys } from ${JSON.stringify(new URL('../engine/service/api-keys.mjs', import.meta.url).href)};
    import { createStore } from ${JSON.stringify(new URL('../engine/service/store.mjs', import.meta.url).href)};
    const root = ${JSON.stringify(root)}, localDirectory = ${JSON.stringify(localDirectory)};
    const context = { store: createStore({ root, mindPath: root + '/mind', localDirectory }), paths: { localDirectory, machine: 'M' },
      keySeal: async b => Buffer.from(b), keyUnseal: async text => Buffer.from(Buffer.from(text, 'base64').map(byte => byte ^ 0x5a)) };
    const line = process.argv[1];
    const before = maskSavedKeys(line);
    await ensureKeyMasking(context);
    process.stdout.write(JSON.stringify({ before, after: maskSavedKeys(line) }));
  `;
  const restarted = JSON.parse(await new Promise((resolve, reject) => execFile(process.execPath, ['--input-type=module', '-e', script, line], { windowsHide: true, timeout: 20000 }, (error, out) => error ? reject(error) : resolve(out))));
  assert.deepEqual(restarted, { before: line, after: 'before [redacted] after' });

  await removeKey(context, item.id);
  assert.equal(maskSavedKeys(line), line, 'a removed key is no longer cut');
});
