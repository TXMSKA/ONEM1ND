// A stand-in for the routes of the key and local-model package (P11) that Settings > Agents reads, until they land in the service
// (brief P12, "Build against a stand-in of P11's answers", as P2 did for R8). The shapes are the route table of alt-pkg-P11.md:
//   GET  /settings/keys                           { vault: ready | locked | missing, items: [{ id, name, provider, last4, state, origin }] }
//   POST /settings/keys                           machine, name, value  -> the item        (409 key_name_taken for a second key of the name)
//   POST /settings/keys/:keyId/replace            machine, value        -> the item
//   DELETE /settings/keys/:keyId                  machine               -> { removed: true }
//   POST /settings/keys/import                    machine, name, keyId? -> the item, origin vault (423 vault_locked, 409 vault_missing,
//                                                 409 key_name_taken, 422 invalid_body for no name); with keyId, that saved key filled
//   GET  /settings/local carries `record: { file }` when the test sets `state.local.record` (the installer's record cannot be written)
//   GET  /settings/local                          { lyra: { found, state }, ollama: { found, state }, computer: { memoryBytes, graphicsMemoryBytes } }
//   POST /settings/local/:program                 machine, on           -> as the GET
//   POST /settings/local/:program/install         machine               -> as the GET, with the row's `install` { phase, done, total, kind } (the test moves it)
//   GET  /settings/local-models?q=                { computer, items: [{ id, name, sizeBytes, state, percent }] }   (409 ollama_off)
//   POST /settings/local-models/:modelId/:action  machine               -> the item
//   DELETE /settings/local-models/:modelId        machine               -> the item
//   POST /settings/accounts/sign-out              client, accountId
// It never keeps a key's value: only the last four characters, as the service must. `seen` lists every request (method, path, body
// keys), so a test can say what was sent without the value being in the list: bodies are kept with `value` replaced by its length.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GB = 1e9, GIB = 2 ** 30;
export const CATALOGUE = [
  ['qwen-2-5-7b', 'Qwen 2.5 7B', 4.7, 'recommended'], ['llama-3-1-70b', 'Llama 3.1 70B', 43, 'large'], ['gemma-3-12b', 'Gemma 3 12B', 8.1, 'downloading', 62],
  ['mistral-small', 'Mistral Small', 14, 'paused', 28], ['llama-3-2-3b', 'Llama 3.2 3B', 2.0, 'installed'], ['phi-4-14b', 'Phi-4 14B', 9.1, 'failed'],
  ['qwen-2-5-coder-7b', 'Qwen 2.5 Coder 7B', 4.7, 'installed'], ['qwen-3-8b', 'Qwen 3 8B', 5.2, 'recommended'], ['deepseek-r1-8b', 'DeepSeek R1 8B', 5.2, 'get'],
  ['llama-3-1-8b', 'Llama 3.1 8B', 4.9, 'get'], ['gemma-3-4b', 'Gemma 3 4B', 3.3, 'get'], ['mistral-7b', 'Mistral 7B', 4.1, 'get'],
  ['qwen-2-5-32b', 'Qwen 2.5 32B', 20, 'large'], ['granite-3-3-8b', 'Granite 3.3 8B', 4.9, 'get'], ['smollm2-1-7b', 'SmolLM2 1.7B', 1.0, 'get'],
  ['codestral-22b', 'Codestral 22B', 13, 'get'], ['nemotron-mini', 'Nemotron Mini', 2.7, 'get'], ['tinyllama', 'TinyLlama', 0.6, 'get'],
  ['deepseek-r1-70b', 'DeepSeek R1 70B', 43, 'large'], ['nomic-embed', 'Nomic Embed', 0.3, 'get'],
].map(([id, name, size, state, percent]) => ({ id, name, sizeBytes: Math.round(size * GB), state, ...(percent == null ? {} : { percent }) }));

const refuse = (status, code) => Object.assign(new Error(code), { status, code });

export function createStandIn({ vault = 'ready', keys = [], local = null, models = CATALOGUE, computer = { memoryBytes: 32 * GIB, graphicsMemoryBytes: 8 * GIB } } = {}) {
  const state = {
    vault, keys: keys.map(key => ({ provider: 'claude', origin: 'local', state: 'saved', ...key })),
    local: local ?? { lyra: { found: true, state: 'off' }, ollama: { found: true, state: 'off' }, computer },
    models: models.map(model => ({ ...model })), seen: [], count: 0, vaultNames: new Set(['Studio']),
  };
  const note = (method, route, body) => state.seen.push({ method, path: route, body: body && Object.fromEntries(Object.entries(body).map(([key, value]) => [key, key === 'value' ? `<${String(value).length} characters>` : value])) });
  const item = key => ({ ...key });
  const localAnswer = () => ({ lyra: { ...state.local.lyra }, ollama: { ...state.local.ollama }, computer: { ...computer }, ...(state.local.record ? { record: { ...state.local.record } } : {}) });

  async function call(method, route, body, query) {
    note(method, route, body);
    let match;
    if (method === 'GET' && route === '/settings/keys') return { vault: state.vault, items: state.keys.map(item) };
    if (method === 'POST' && route === '/settings/keys') {
      if (state.keys.some(key => key.name === body.name)) throw refuse(409, 'key_name_taken');
      const created = { id: `key-${++state.count}`, name: body.name, provider: 'claude', last4: String(body.value).slice(-4), state: 'saved', origin: 'local' };
      state.keys.push(created);
      return item(created);
    }
    // As the service answers (settings.mjs importFromVault): a name that is empty or taken is refused before Vault is asked, except
    // the card's own name when `keyId` names that saved key, whose value is then replaced (same id, origin vault).
    if (method === 'POST' && route === '/settings/keys/import') {
      if (state.vault === 'missing') throw refuse(409, 'vault_missing');
      const name = String(body?.name ?? '').trim();
      if (!name) throw refuse(422, 'invalid_body');
      const card = body.keyId === undefined ? null : state.keys.find(key => key.id === body.keyId);
      if (body.keyId !== undefined && !card) throw refuse(404, 'key_not_found');
      if (state.keys.some(key => key.name.toLowerCase() === name.toLowerCase() && key.id !== card?.id)) throw refuse(409, 'key_name_taken');
      if (card && card.name.toLowerCase() !== name.toLowerCase()) throw refuse(422, 'invalid_body');
      if (state.vault === 'locked') throw refuse(423, 'vault_locked');
      if (card) { Object.assign(card, { last4: '3f9a', state: 'saved', origin: 'vault' }); return item(card); }
      const created = { id: `key-${++state.count}`, name, provider: 'claude', last4: '3f9a', state: 'saved', origin: 'vault' };
      state.keys.push(created);
      return item(created);
    }
    if ((match = /^\/settings\/keys\/([^/]+)\/replace$/.exec(route)) && method === 'POST') {
      const key = state.keys.find(entry => entry.id === decodeURIComponent(match[1]));
      if (!key) throw refuse(404, 'not_found');
      Object.assign(key, { last4: String(body.value).slice(-4), state: 'saved', origin: 'local' });
      return item(key);
    }
    if ((match = /^\/settings\/keys\/([^/]+)$/.exec(route)) && method === 'DELETE') {
      const id = decodeURIComponent(match[1]);
      if (!state.keys.some(key => key.id === id)) throw refuse(404, 'not_found');
      state.keys = state.keys.filter(key => key.id !== id);
      return { removed: true };
    }
    if (method === 'GET' && route === '/settings/local') return localAnswer();
    if ((match = /^\/settings\/local\/(lyra|ollama)\/install$/.exec(route)) && method === 'POST') {
      const program = match[1];
      if (state.local[program].install && state.local[program].install.phase !== 'failed') return localAnswer();
      if (['lyra', 'ollama'].some(other => state.local[other].install && state.local[other].install.phase !== 'failed')) throw refuse(409, 'install_running');
      if (state.local.record) throw refuse(422, 'corrupt_resource');
      state.local[program].install = { phase: 'downloading', done: 0, total: state.installTotal ?? 140_000_000 };
      return localAnswer();
    }
    if ((match = /^\/settings\/local\/(lyra|ollama)$/.exec(route)) && method === 'POST') {
      const program = match[1];
      state.local[program].state = body.on ? 'on' : 'off';
      if (program === 'lyra' && body.on) state.local.ollama.state = 'on';
      return localAnswer();
    }
    if (method === 'GET' && route === '/settings/local-models') {
      if (state.local.ollama.state !== 'on') throw refuse(409, 'ollama_off');
      const needle = String(query?.q ?? '').toLowerCase();
      return { computer: { ...computer }, items: state.models.filter(model => !needle || model.name.toLowerCase().includes(needle)).map(model => ({ ...model })) };
    }
    if ((match = /^\/settings\/local-models\/([^/]+)\/(download|pause|resume)$/.exec(route)) && method === 'POST') {
      const model = state.models.find(entry => entry.id === decodeURIComponent(match[1]));
      if (!model) throw refuse(404, 'not_found');
      const next = { download: 'downloading', pause: 'paused', resume: 'downloading' }[match[2]];
      Object.assign(model, { state: next, percent: model.percent ?? 0 });
      return { ...model };
    }
    if ((match = /^\/settings\/local-models\/([^/]+)$/.exec(route)) && method === 'DELETE') {
      const model = state.models.find(entry => entry.id === decodeURIComponent(match[1]));
      if (!model) throw refuse(404, 'not_found');
      Object.assign(model, { state: 'get' }); delete model.percent;
      return { ...model };
    }
    if (method === 'POST' && route === '/settings/accounts/sign-out') return { ok: true };
    throw refuse(404, 'not_found');
  }

  // The same answers for a page loaded from the GUI fixture: the envelope the viewer expects, and the two new modules when the
  // service's static list does not carry them yet (they are added to BROWSER_STATIC_FILES by the package that owns http.mjs).
  const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'gui', 'app');
  async function route(request, url) {
    const modules = /\/(settings-agents|settings-agents-copy)\.mjs$/.exec(url.pathname);
    if (modules && request.method === 'GET') return { fulfill: { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' }, body: await readFile(path.join(APP, `${modules[1]}.mjs`), 'utf8') } };
    const prefix = '/api/v1';
    if (!url.pathname.startsWith(`${prefix}/settings/`) || !/^\/settings\/(keys|local|local-models|accounts\/sign-out)/.test(url.pathname.slice(prefix.length))) return null;
    const envelope = data => ({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'standin', readAt: new Date().toISOString(), eventCursor: 0, sync: 'local' } });
    const reply = (status, body) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } });
    try {
      const body = request.body ? JSON.parse(request.body) : undefined;
      const query = Object.fromEntries(url.searchParams);
      return reply(200, envelope(await call(request.method, url.pathname.slice(prefix.length), body, query)));
    } catch (error) {
      return reply(error.status ?? 500, { contract: 'hivem1nd-gui-v3', error: { code: error.code ?? 'failed', message: String(error.message) } });
    }
  }
  // The service's side of an install, moved by the test: a new state for the row, or its end (the program is found and on).
  const setInstall = (program, install) => { if (install) state.local[program].install = install; else delete state.local[program].install; };
  const finishInstall = program => { delete state.local[program].install; Object.assign(state.local[program], { found: true, state: 'on' }); };
  return { state, call, route, seen: state.seen, setInstall, finishInstall };
}

// What GET /settings/agents and GET /settings/accounts say for a set of providers (the shapes main.mjs keeps in `agents` and `accounts`).
// provider: { id, found = true, signed = true, accounts: [{ id, label }] }; the account with id "default" is the default one.
export function agentsWorld({ providers = [], lyra = null } = {}) {
  const items = [], connectedClients = [], accounts = { clients: {}, setup: {} };
  for (const provider of providers) {
    const found = provider.found !== false, signed = found && provider.signed !== false;
    items.push({ id: provider.id, name: provider.id, version: found ? '1.0.0' : null, found, mode: 'on-demand', cli: { state: signed ? 'connected' : 'missing', changes: 0 }, app: { name: null, state: 'missing' } });
    const extra = (provider.accounts ?? []).filter(account => account.id !== 'default');
    if (signed) connectedClients.push({ id: provider.id, title: provider.id, connected: true, models: [{ id: `${provider.id}-model`, title: 'Model 1' }], quota: { known: false },
      accounts: extra.map(account => ({ id: account.id, label: account.label, connected: true, models: [{ id: `${provider.id}-model`, title: 'Model 1' }] })) });
    if (provider.accounts) accounts.clients[provider.id] = provider.accounts.map(account => ({ id: account.id, label: account.id === 'default' ? (account.label ?? '') : account.label, default: account.id === 'default', home: `C:\homes\${account.id}` }));
  }
  if (lyra) items.push({ id: 'lyra', name: 'Lyra', version: null, found: true, mode: 'on-demand', availability: lyra, cli: { state: 'missing', changes: 0 }, app: { name: 'Lyra', state: 'available' } });
  return { agents: { revision: null, reportedAt: '2026-11-12T09:30:00.000Z', items, connectedClients, defaultRunsIn: null }, accounts };
}
