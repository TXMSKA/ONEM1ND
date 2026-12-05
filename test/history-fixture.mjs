// The service on a throwaway tree, for the tests of parts, Runs in changes, folders and restore (P4). Nothing here starts an
// installed program: the agent is the fixture adapter, and the fixture refuses any other start (installed-program.mjs).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { createNativeAdapter } from '../engine/service/adapters.mjs';
import { composeCore, writeBeat } from '../engine/service/service.mjs';
import { inboxDirectory, parseUnitId } from '../engine/service/identity.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

export function call(port, method, target, { token = null, body = undefined, headers = {} } = {}) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const fail = error => reject(new Error(`${method} ${target}: ${error.message}`, { cause: error }));
    const req = request({ host: '127.0.0.1', agent: false, port, method, path: target, headers: {
      host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } }, res => {
      const chunks = [];
      res.on('error', fail);
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, raw, json: raw && String(res.headers['content-type'] ?? '').includes('json') ? JSON.parse(raw) : null });
      });
    });
    req.on('error', fail);
    req.end(payload ?? undefined);
  });
}

const HANDSHAKE = thread => [
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"onem1nd"}}}',
  '{"jsonrpc":"2.0","id":2,"method":"thread/start","params":{"cwd":"C:/work"}}',
  `{"jsonrpc":"2.0","id":2,"result":{"thread":{"id":"${thread}"}}}`,
];

// The service replaces its files by renaming; on Windows a read that meets the rename gets EBUSY or EPERM for a moment, and a file
// that was renamed away is gone. The test reads again, or says the file is not there.
async function readSettled(file) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await readFile(file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return null;
      if (!['EBUSY', 'EPERM'].includes(error.code) || attempt >= 50) throw error;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  }
}

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Waits until `read` answers something, or says what it last saw.
export async function until(read, what, { timeout = 20000, every = 50 } = {}) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    last = await read();
    if (last) return last;
    if (Date.now() > end) assert.fail(`Timed out waiting for ${what}.`);
    await wait(every);
  }
}

// `chatAutoStart: true` lets a message start the agent, with the fixture adapter standing in for the program. `captured` holds the
// request of every start the adapter was given.
export async function world(t, { autoStart = false, models = ['strong', 'weak'], efforts = ['high', 'low'], extra = {} } = {}) {
  // The clock starts now: a command-line session registered before this process began is taken for one of an earlier service.
  const fixture = await makeCoreFixture({ now: Date.now() });
  const origin = path.join(fixture.root, 'origin');
  await mkdir(origin, { recursive: true });
  const paths = { ...fixture.paths, origin };
  let threads = 0;
  const captured = [], terminals = [];
  const options = { fixture: true, models, efforts, get transcript() { return HANDSHAKE(`thread-${threads}`); } };
  const adapter = createNativeAdapter('codex', options);
  const create = adapter.create.bind(adapter);
  adapter.create = input => { threads += 1; captured.push(input); return create(input); };
  const core = await composeCore({ store: fixture.store, paths, now: () => fixture.clock.now, projects: [], chatAutoStart: autoStart,
    // A sign-in window is only recorded: no terminal opens.
    openTerminal: spec => { terminals.push(spec); },
    adapters: { codex: adapter }, ...extra });
  t.after(async () => { await core.http.close(); await adapter.close?.(); await dispose(fixture); });
  const port = core.http.port;
  const local = await call(port, 'POST', '/api/v1/auth/local', { token: core.bootstrap.secret, body: { embedded: false, hostOrigin: null, look: null, language: null } });
  assert.equal(local.status, 201);
  const token = local.json.data.token;
  await writeBeat({ store: fixture.store, paths, now: () => fixture.clock.now }, 'running');
  const send = (method, target, body, { key = true, as = token } = {}) => call(port, method, `/api/v1${target}`, { token: as, body,
    headers: key ? { 'idempotency-key': randomUUID() } : {} });
  const self = {
    fixture, core, port, token, captured, terminals, send, machine: fixture.machine, mind: paths.mind,
    get: target => send('GET', target, undefined, { key: false }),
    // Every answer is checked to be what it should; a refusal is read with `send`.
    data: async (method, target, body, status = 200) => {
      const answer = await send(method, target, body, { key: method !== 'GET' });
      assert.equal(answer.status, status, `${method} ${target}: ${answer.raw}`);
      return answer.json.data;
    },
    async unit(name = 'builder') {
      const made = await send('POST', '/units', { unit: name, role: 'executor', scope: 'root', machine: fixture.machine });
      assert.equal(made.status, 201, made.raw);
      return made.json.data;
    },
    async chooseRunsIn(unitId, runsIn = { client: 'codex', model: 'strong', effort: 'high', mode: null }) {
      const current = await self.get(`/units/${unitId}`);
      return self.data('PATCH', `/units/${unitId}/runs-in`, { machine: fixture.machine, runsIn, useAsDefault: false, expectedRevision: current.json.data.revision });
    },
    async directChat(unitId = 'root:builder') { return self.data('POST', '/chats', { members: [unitId], title: 'Plants' }, 201); },
    async groupChat(members = ['root:builder']) {
      const group = await self.data('POST', '/groups', { title: 'Team', members }, 201);
      return self.data('GET', `/chats/${group.chatId}`);
    },
    chat: async chatId => (await self.get(`/chats/${chatId}`)).json.data,
    say: async (chatId, text) => (await self.data('POST', `/chats/${chatId}/messages`, { body: text }, 201)).message,
    // The session records on disk, with their file names, to make a session busy or idle.
    async sessionFiles() {
      const directory = path.join(paths.mind, 'user', 'relay', 'sessions');
      const names = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.json'));
      const read = await Promise.all(names.map(async name => ({ file: path.join(directory, name), text: await readSettled(path.join(directory, name)) })));
      return read.filter(item => item.text !== null).map(({ file, text }) => ({ file, record: JSON.parse(text) }));
    },
    async setActivity(unitId, activity) {
      for (const { file, record } of await self.sessionFiles()) {
        if (record.unitId === unitId) await writeFile(file, `${JSON.stringify({ ...record, activity, activityObservedAt: new Date(fixture.clock.now).toISOString() })}\n`);
      }
    },
    // One whole turn, as the program's stream tells it, and the wait until the sessions of the unit say idle.
    async turn(unitId, request) {
      await request.workTranscript({ method: 'turn/started', params: { threadId: 'thread-1' } });
      await request.workTranscript({ method: 'turn/completed', params: { threadId: 'thread-1' } });
      await until(async () => (await self.sessions(unitId)).filter(session => session.state !== 'stopped').every(session => session.activity === 'idle') || null, 'the turn to end');
    },
    // What is in the agent's inbox: the messages written to it, with their bodies.
    async inbox(unitId) {
      const directory = path.join(paths.mind, ...inboxDirectory(parseUnitId(unitId)).split('/'));
      const names = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.md'));
      const read = await Promise.all(names.map(async name => ({ name, text: await readSettled(path.join(directory, name)) })));
      return read.filter(item => item.text !== null).map(({ name, text }) => ({ name, body: text.split(/\r?\n\r?\n/).slice(1).join('\n\n') }));
    },
    // The turn is over: the sessions of the unit say idle, and go on saying it (a late write of the start could say busy again).
    async idle(unitId) {
      let calm = 0;
      for (let attempt = 0; attempt < 40 && calm < 3; attempt += 1) {
        await self.setActivity(unitId, 'idle');
        await wait(100);
        const open = (await self.sessions(unitId)).filter(session => session.state !== 'stopped');
        calm = open.every(session => session.activity === 'idle') ? calm + 1 : 0;
      }
      assert.ok(calm >= 3, 'the sessions would not stay idle');
    },
    // The start journals of this machine: a start is over when each one is registered, stopped or failed.
    async journals() {
      const directory = path.join(fixture.paths.localDirectory, 'session-starts');
      const names = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.json'));
      const read = await Promise.all(names.map(name => readSettled(path.join(directory, name))));
      return read.filter(text => text !== null).map(text => JSON.parse(text));
    },
    async settled() {
      await until(async () => (await self.journals()).every(journal => ['registered', 'stopped', 'failed'].includes(journal.phase)) || null, 'the starts to finish');
      await wait(300);
    },
    sessions: async unitId => (await self.get(`/sessions?unitId=${encodeURIComponent(unitId)}`)).json.data.items,
  };
  return self;
}
