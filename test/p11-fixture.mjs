// The service on a throwaway tree for the tests of saved keys, Vault import, Local and local models (P11).
// Nothing here starts an installed program, reads a real account or contacts the real Ollama, Lyra or Vault: the sealer, Vault,
// Lyra and Ollama are fakes, and Ollama is a server on the loopback address of the test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import path from 'node:path';
import { composeCore, writeBeat } from '../engine/service/service.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

export const FAKE_KEY = 'sk-test-FAKE0123456789abcdefXYZ-1234';
export const OTHER_KEY = 'sk-test-OTHER9876543210zyxwvuTSR-5678';

// A sealer that is not the real one: it scrambles, so a file that holds it never holds the value in clear.
export const fakeSealer = {
  keySeal: async bytes => Buffer.from(Buffer.from(bytes).map(byte => byte ^ 0x5a)).toString('base64'),
  keyUnseal: async text => Buffer.from(Buffer.from(text, 'base64').map(byte => byte ^ 0x5a)),
};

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

export const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function until(read, what, { timeout = 10000, every = 20 } = {}) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) assert.fail(`Timed out waiting for ${what}.`);
    await wait(every);
  }
}

// An Ollama on the loopback address. `installed` is what /api/tags lists. A pull is handed to `onPull(model, stream)` so the test
// decides what progress the program reports and when it ends; `stream.closed` is true once the client closed its side.
export async function fakeOllama(t, { installed = [] } = {}) {
  const state = { installed: new Set(installed), pulls: [], deleted: [], requests: [], onPull: null };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : null;
      state.requests.push(`${req.method} ${req.url}`);
      const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };
      if (req.method === 'GET' && req.url === '/api/version') return json(200, { version: '0.0.0-test' });
      if (req.method === 'GET' && req.url === '/api/tags') return json(200, { models: [...state.installed].map(name => ({ name })) });
      if (req.method === 'DELETE' && req.url === '/api/delete') { state.deleted.push(body.model); state.installed.delete(body.model); return json(200, {}); }
      if (req.method === 'POST' && req.url === '/api/pull') {
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        const stream = { model: body.model, closed: false, write: value => { if (!res.writableEnded) res.write(`${JSON.stringify(value)}\n`); }, end: () => res.end() };
        res.on('close', () => { stream.closed = true; });
        state.pulls.push(stream);
        if (state.onPull) return state.onPull(body.model, stream);
        stream.write({ status: 'success' }); state.installed.add(body.model); return stream.end();
      }
      return json(404, {});
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections?.(); server.close(resolve); }));
  state.url = `http://127.0.0.1:${server.address().port}`;
  return state;
}

// The service, with the pieces a test replaces passed as `options`. `Idempotency-Key` is added to every change.
export async function world(t, options = {}) {
  const fixture = await makeCoreFixture({ now: Date.now() });
  const origin = path.join(fixture.root, 'origin');
  await mkdir(origin, { recursive: true });
  const paths = { ...fixture.paths, origin };
  const core = await composeCore({ store: fixture.store, paths, now: () => fixture.clock.now, projects: [], chatAutoStart: false, ...options });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const port = core.http.port;
  const local = await call(port, 'POST', '/api/v1/auth/local', { token: core.bootstrap.secret, body: { embedded: false, hostOrigin: null, look: null, language: null } });
  assert.equal(local.status, 201);
  const token = local.json.data.token;
  await writeBeat({ store: fixture.store, paths, now: () => fixture.clock.now }, 'running');
  const send = (method, target, body, { key = method !== 'GET', as = token } = {}) => call(port, method, `/api/v1${target}`, { token: as, body,
    headers: key ? { 'idempotency-key': key === true ? randomUUID() : key } : {} });
  return { fixture, core, port, token, send, machine: fixture.machine, paths };
}

// Every file under the throwaway root, as text, for a search that must find nothing. A file that is not text is read as bytes.
export async function everyFile(root) {
  const found = [];
  const walk = async directory => {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) found.push({ file, bytes: await readFile(file).catch(() => Buffer.alloc(0)) });
    }
  };
  await walk(root);
  return found;
}
