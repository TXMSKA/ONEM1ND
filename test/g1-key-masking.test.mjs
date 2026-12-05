// Package G1 (QA round 2, slice A, findings 1 and 2): a saved API key never reaches a transcript, a kept conversation or a failure text,
// and it stays in the masking list while any saved key holds its value. Synthetic keys and a fake program only: nothing is started.
import './installed-program.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createNativeAdapter, registerNative, sanitizeSessionTranscript, stopSession } from '../engine/service/adapters.mjs';
import { addKey, keyForLaunch, removeKey, replaceKey } from '../engine/service/api-keys.mjs';
import { compactContext, createContext, readContext } from '../engine/service/context.mjs';
import { recordPlanTranscript } from '../engine/service/runs.mjs';
import { nativeText } from '../engine/service/turn-answer.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const synthetic = (tail = '') => `${['sk', 'ant', randomUUID()].join('-')}${tail}`;
const isMasked = value => sanitizeSessionTranscript({ text: value }).text === '[redacted]';

// A fixture context that can save keys: the sealer is a stand-in, so no Windows helper and no network is used.
async function keyed(t) {
  const fixture = await makeCoreFixture(); t.after(() => dispose(fixture));
  const sealed = new Map();
  return { fixture, context: { ...fixture, now: () => fixture.clock.now, keyFetch: async () => ({ status: 200, ok: true }),
    keySeal: async bytes => { const id = Buffer.from(`k${sealed.size}`).toString('base64'); sealed.set(id, Buffer.from(bytes).toString('utf8')); return id; },
    keyUnseal: async id => Buffer.from(sealed.get(id)) } };
}

async function filesUnder(directory) {
  const found = [];
  for (const entry of await readdir(directory, { withFileTypes: true, recursive: true }).catch(() => [])) {
    if (entry.isFile()) found.push(path.join(entry.parentPath ?? entry.path, entry.name));
  }
  return found;
}
async function anyHolds(directory, value) {
  const files = await filesUnder(directory);
  for (const file of files) if ((await readFile(file, 'utf8')).includes(value)) return { files: files.length, holder: file };
  return { files: files.length, holder: null };
}

// The real Claude adapter on a fake program: the start's init line is answered, and `emit` sends one more line of the program.
async function claudeOnKey(context, KEY, extra = {}) {
  let release;
  const key = keyIds.get(KEY);
  await keyForLaunch(context, 'claude', key.id, { release: give => { release = give; } });
  const spawned = [];
  const spawn = (command, args) => {
    const proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stderr = new EventEmitter(); proc.pid = 6161; proc.exitCode = null; spawned.push(proc);
    proc.sessionId = args[args.indexOf('--session-id') + 1];
    proc.stdin = { write() { queueMicrotask(() => proc.stdout.emit('data', `${JSON.stringify({ type: 'system', subtype: 'init', session_id: proc.sessionId, model: 'm' })}\n`)); }, end() {} };
    proc.kill = () => { proc.killed = true; proc.exitCode = 0; proc.emit('exit', 0); proc.emit('close', 0); };
    return proc;
  };
  const report = { id: 'claude', title: 'claude', connected: true, scopeEnforced: true, boundary: 'confined', models: [{ id: 'm', title: 'm', efforts: ['high'], modes: [] }], quota: { remainingPercent: null, period: null, known: false } };
  const adapter = createNativeAdapter('claude', { command: 'known-client', env: { PATH: process.env.PATH ?? '' }, spawn, describe: async () => report, timeoutMs: 1000,
    enforceScope: async launch => ({ verified: true, spawn: () => spawn(launch.command, launch.args, launch.options) }) });
  const created = await adapter.create({ unitId: 'root:worker', cwd: context.root, model: 'm', effort: 'high', runsIn: { client: 'claude', model: 'm', effort: 'high', mode: null },
    launchScope: { id: 'scope', writeRoots: [] }, accountKey: KEY, accountKeyHold: { release }, ...extra });
  const emit = text => spawned[0].stdout.emit('data', `${JSON.stringify({ type: 'assistant', session_id: spawned[0].sessionId, message: { role: 'assistant', content: [{ type: 'text', text }] } })}\n`);
  return { adapter, created, emit, close: () => { spawned[0]?.kill(); adapter.close(); } };
}
const keyIds = new Map();
async function saveKey(context, name, value) { const item = await addKey(context, { name, value }); keyIds.set(value, item); return item; }

test('a plan role on a Claude key line hands its plan transcript the line with the key cut, and the transcript on disk never holds it', async t => {
  const { fixture, context } = await keyed(t);
  const KEY = synthetic();
  await saveKey(context, 'Plan key', KEY);
  const lines = [];
  const claude = await claudeOnKey(context, KEY, { planTranscript: value => { lines.push(value); } });
  t.after(() => claude.close());
  claude.emit(`ANTHROPIC_API_KEY=${KEY}`);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(lines.length > 0, 'no plan line arrived: the test did not reach the Claude reader');
  const handed = { keyInLine: JSON.stringify(lines).includes(KEY), cut: JSON.stringify(lines).includes('ANTHROPIC_API_KEY=[redacted]') };

  // The writer itself cuts it too, whoever hands it the line (Lyra's plan reader, a fixture), and however deep it sits.
  const runId = randomUUID(), attemptId = randomUUID();
  await recordPlanTranscript(context, runId, attemptId, { type: 'assistant', message: { content: [{ type: 'text', text: `echo ${KEY}` }, { nested: [KEY] }] } });
  const written = await anyHolds(path.join(fixture.paths.localDirectory, 'runs', runId), KEY);
  assert.ok(written.files >= 2, 'the transcript line and its counter were written');
  assert.deepEqual({ ...handed, onDisk: written.holder }, { keyInLine: false, cut: true, onDisk: null }, 'the plan transcript was handed the key, or holds it on disk');
});

test('a kept conversation (native.json, a Compact checkpoint and its summary) never holds a saved key', async t => {
  const { fixture, context } = await keyed(t);
  const KEY = synthetic();
  await saveKey(context, 'Conversation key', KEY);
  // The Claude adapter keeps its answers in contexts/<session>/native.json once the session is registered.
  const claude = await claudeOnKey(context, KEY, {});
  t.after(() => claude.close());
  const sessionId = randomUUID();
  await claude.adapter.registered({}, { sessionId, nativeSessionId: claude.created.nativeSessionId, client: 'claude', unitId: 'root:worker' }, context);
  await claude.adapter.remember({ nativeSessionId: claude.created.nativeSessionId, asked: 'print the environment', answered: `ANTHROPIC_API_KEY=${KEY}` });
  const native = path.join(fixture.paths.localDirectory, 'contexts', sessionId, 'native.json');
  const kept = await readFile(native, 'utf8');
  const remembered = { keyInNative: kept.includes(KEY), cut: kept.includes('ANTHROPIC_API_KEY=[redacted]') };

  // A Compact: the checkpoint the adapter gives and the summary it writes both repeat the key; then the stop keeps the checkpoint again.
  const file = path.join(fixture.paths.mind, 'user', 'state', 'overseer.md');
  await mkdir(path.dirname(file), { recursive: true });
  const choice = { client: 'codex', model: 'strong', effort: 'high', mode: null };
  await writeFile(file, `unit: overseer\nunit-id: root:overseer\nrole: overseer\nstate: in\nmachine: DESKTOP\nruns-in: ${JSON.stringify(choice)}\n\nReady.\n`);
  await writeFile(path.join(fixture.paths.mind, 'rules.md'), 'Current rules.\n');
  const full = { ...context, ownedPids: new Set([5151]), principal: { audience: 'desktop', unitId: 'root:master' }, adapters: {},
    beat: { state: 'running', heartbeatAt: new Date(fixture.clock.now).toISOString() } };
  const adapter = { client: 'codex', capabilities: { create: true, stop: true }, confirm: async () => true,
    readContext: async () => ({ used: 800, capacity: 1000, unit: 'tokens' }),
    checkpointContext: async () => ({ client: 'codex', threadId: 't', history: { turns: [{ text: `token is ${KEY}` }] }, messages: [{ role: 'assistant', content: `export KEY=${KEY}` }] }),
    contextBusy: async () => false, summarizeContext: async () => `The key was ${KEY}.`,
    prepareContext: async input => ({ acknowledged: true, id: input.requestId, messages: [{ role: 'assistant', content: `The key was ${KEY}.` }] }),
    commitContext: async () => true, stop: async () => ({ acknowledged: true }) };
  full.adapters.codex = adapter;
  const registration = await registerNative(full, { client: 'codex', unitId: 'root:overseer', nativeSessionId: 'native-overseer', launchKind: 'cli', runMode: 'chat' });
  const journal = path.join(fixture.paths.localDirectory, 'session-starts', `${randomUUID()}.json`);
  await mkdir(path.dirname(journal), { recursive: true });
  await writeFile(journal, JSON.stringify({ requestId: randomUUID(), sessionId: registration.sessionId, unitId: registration.unitId, client: 'codex', pid: 5151, phase: 'registered' }));
  await createContext(full, registration, adapter);
  const first = await readContext(full, registration.sessionId);
  await compactContext(full, registration.sessionId, { expectedRevision: first.revision });
  await full.store.contextJobs?.get(registration.sessionId);
  await stopSession(full, registration.sessionId, { confirmed: true });
  const contexts = await anyHolds(path.join(fixture.paths.localDirectory, 'contexts', registration.sessionId), KEY);
  assert.ok(contexts.files >= 3, `the checkpoint, its result and native.json were written (${contexts.files} files)`);
  assert.deepEqual({ ...remembered, compactOrStop: contexts.holder }, { keyInNative: false, cut: true, compactOrStop: null }, 'a kept conversation holds the key');
});

test('the failure words of a program are cut of a saved key the generic patterns would leave a part of', async t => {
  const { context } = await keyed(t);
  const KEY = synthetic('.tail+part/end');
  await saveKey(context, 'Odd key', KEY);
  const said = nativeText(`Error: invalid x-api-key ${KEY} (rejected)`);
  assert.equal(said.includes('.tail+part/end'), false, said);
  assert.equal(said.includes(KEY), false, said);
});

test('a value stays masked while any saved key holds it, and leaves the list with the last one', async t => {
  const { context } = await keyed(t);
  const KEY = synthetic(), OTHER = synthetic();
  const work = await addKey(context, { name: 'Work', value: KEY });
  const personal = await addKey(context, { name: 'Personal', value: KEY });
  assert.equal(isMasked(KEY), true);
  await removeKey(context, personal.id);
  assert.equal(isMasked(KEY), true, 'removing "Personal" unmasked the value "Work" still holds');
  const spare = await addKey(context, { name: 'Spare', value: KEY });
  await replaceKey(context, spare.id, { value: OTHER });
  assert.equal(isMasked(KEY), true, 'replacing "Spare" unmasked the value "Work" still holds');
  assert.equal(isMasked(OTHER), true);
  await removeKey(context, work.id);
  assert.equal(isMasked(KEY), false, 'a value no saved key or session holds left the list');
  assert.equal(isMasked(OTHER), true, '"Spare" still holds its new value');
});
