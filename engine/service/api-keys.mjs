import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { CoreError, isUuid } from './identity.mjs';
import { assertNoLinks } from './paths.mjs';
import { atomicWrite, readBytes } from './store.mjs';
import { seal as sealWindows, unseal as unsealWindows } from '../relay-plus/cosmic-keys/dpapi.mjs';

// API keys the person saves for their agent programs (Settings > Agents > API keys).
//
// The value of a key is sealed for the signed-in Windows user before it is written (DPAPI, through the reviewed helper, values
// by pipe only) and the file holds only that sealed text, the last four characters and the person's own name for the key. The
// plain value exists in four places and nowhere else:
//   1. the request body, until the handler that read it returns;
//   2. one Buffer handed to the sealer, wiped as soon as the sealer answers;
//   3. the masking list below, for as long as the key is saved and the service runs, so a transcript line that repeats it is cut;
//   4. nothing else. It is never in an answer, an event, an error, a log line, a receipt or a journal.
// `seal` and `unseal` are taken from the context (`keySeal`, `keyUnseal`) so a test never needs Windows or the real helper.

const FORMAT = 'onem1nd-api-keys-v1';
const NAME_MAX = 40;
const VALUE_MIN = 8;
const VALUE_MAX = 4096;
const KEY_LIMIT = 64;
const ORIGINS = Object.freeze(['manual', 'vault']);
const STATES = Object.freeze(['saved', 'rejected']);
const SEALED = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

function fail(status, code, message) { throw new CoreError(status, code, message); }

// The two providers that take a key line (board 4-01): the program's id, where a key of it begins, the one environment variable its
// program reads (none for Codex: its app server takes the key by a login request, adapters.mjs loginWithKey), and the one request that
// checks a key. A key is sent to its own provider's address and nowhere else.
//   claude: Anthropic keys begin "sk-ant-" (platform.claude.com/docs/en/get-api-key, `export ANTHROPIC_API_KEY="sk-ant-..."`); Claude Code
//     reads ANTHROPIC_API_KEY (`claude --help`, "--bare": "Anthropic auth is strictly ANTHROPIC_API_KEY"); GET /v1/models
//     (platform.claude.com/docs/en/api/models-list); the overview page (…/api/overview, Authentication) lists `x-api-key` (legacy fallback)
//     and `Authorization: Bearer`, and requires `anthropic-version` (2023-06-01 is in the version history, …/api/versioning).
//   codex: OpenAI keys begin "sk-" (and "sk-ant-" is Anthropic's): NOT on any OpenAI page read (their quickstart, API reference overview,
//     help article), kept from knowledge; GET /v1/models with `Authorization: Bearer`
//     (developers.openai.com/api/reference/resources/models/methods/list, …/api/reference/overview#authentication). Codex's app server (0.169.0) does not read an environment
//     variable for it: `account/login/start` with {type:'apiKey', apiKey} signs it in, and with the credentials store `ephemeral` the
//     login stays in that process's memory (no auth file).
export const KEY_PROVIDERS = Object.freeze({
  claude: Object.freeze({ id: 'claude', variable: 'ANTHROPIC_API_KEY', url: 'https://api.anthropic.com/v1/models',
    headers: value => ({ 'x-api-key': value, 'anthropic-version': '2023-06-01' }) }),
  codex: Object.freeze({ id: 'codex', variable: null, url: 'https://api.openai.com/v1/models',
    headers: value => ({ Authorization: `Bearer ${value}` }) }),
});

// The provider a key belongs to, read from its beginning only. null: it names neither.
export function providerOfKey(value) {
  if (typeof value !== 'string') return null;
  if (value.startsWith('sk-ant-')) return 'claude';
  if (value.startsWith('sk-')) return 'codex';
  return null;
}

// One request to the key's own provider. 'accepted'; 'refused' (the provider answered 401 or 403); 'unreachable' (anything else:
// no answer, a server error, a limit). Nothing of the key is kept, logged or put in an error. A test never reaches the network on
// its own: with no `keyFetch` in the context, a process run by the test runner asks nothing and answers 'unreachable'.
export async function checkKey(context, provider, value) {
  const spec = KEY_PROVIDERS[provider];
  if (!spec) return 'refused';
  const doFetch = context.keyFetch ?? (process.env.NODE_TEST_CONTEXT || process.execArgv.includes('--test') ? null : fetch);
  if (typeof doFetch !== 'function') return 'unreachable';
  const url = context.keyEndpoints?.[provider] ?? spec.url;
  try {
    const response = await doFetch(url, { method: 'GET', redirect: 'error', headers: spec.headers(value), signal: AbortSignal.timeout(context.keyCheckTimeoutMs ?? 8000) });
    response.body?.cancel?.().catch?.(() => {});
    if (response.status === 401 || response.status === 403) return 'refused';
    return response.ok ? 'accepted' : 'unreachable';
  } catch { return 'unreachable'; }
}

// The state a key is saved in: no provider, or a provider that refused it, is Rejected; a provider that cannot be reached leaves it saved.
async function judge(context, clean) {
  const provider = providerOfKey(clean);
  if (!provider) return { provider: null, state: 'rejected' };
  return { provider, state: await checkKey(context, provider, clean) === 'refused' ? 'rejected' : 'saved' };
}

// The value of a saved key, for the one program that may start on it: the key must belong to that program's provider and not be
// rejected. It goes to the started process's environment (or login) and nowhere else. null when there is no such key.
// The value is leased to the caller: `release()` (once) when the program it went to has ended or was never started. Until then removing or
// replacing the saved key does not take it out of the masking list. A caller that is not given a release keeps it masked for good.
export async function keyForLaunch(context, client, keyId, { release = null } = {}) {
  if (!KEY_PROVIDERS[client] || !isUuid(keyId)) return null;
  const item = (await readKeys(context)).keys.find(candidate => candidate.id === keyId);
  if (!item || item.provider !== client || item.state !== 'saved') return null;
  const value = await openSealed(context, item.sealed);
  // A value that is about to reach a program is in the masking list before any line of the program is read.
  if (value) {
    remember(value);
    const give = lease(value);
    if (typeof release === 'function') release(give);
  }
  return value;
}

// What one probe of the program with a key found (its models), kept per store until the key is saved again, replaced or removed.
const probes = new WeakMap();
export function keyProbes(context) {
  const store = context?.store;
  if (!store) return new Map();
  if (!probes.has(store)) probes.set(store, new Map());
  return probes.get(store);
}

// The keys a provider can start on, without their values.
export async function usableKeys(context, client) {
  return (await listKeys(context)).filter(item => item.provider === client && item.state === 'saved');
}

export function apiKeysPath(context) { return path.join(context.paths.localDirectory, 'api-keys.json'); }

export function validateKeyName(name) {
  const value = typeof name === 'string' ? name.trim() : '';
  if (!value || value.length > NAME_MAX || /[\u0000-\u001f]/.test(value)) fail(422, 'invalid_body', 'The key name must be one to forty characters.');
  return value;
}

// A key is one run of printable characters. The message never names the value.
export function validateKeyValue(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (clean.length < VALUE_MIN || clean.length > VALUE_MAX || !/^[\x21-\x7e]+$/.test(clean)) fail(422, 'invalid_body', 'The key is not valid.');
  return clean;
}

function sealer(context) {
  const injected = typeof context.keySeal === 'function' && typeof context.keyUnseal === 'function';
  return { available: injected || process.platform === 'win32', seal: injected ? context.keySeal : sealWindows, unseal: injected ? context.keyUnseal : unsealWindows };
}

function unavailable() { return new CoreError(409, 'keys_unavailable', 'Saving keys needs Windows for now.'); }

// The masking list. A transcript line that repeats a saved value is cut before it is written. Values are added when a key is
// saved and when the file is first read after the service starts, and dropped when the key is replaced or removed and no other
// saved key or running session holds the same value.
const masked = new Set();
// One load per store, shared: a second caller waits for the first, so the lines of a transcript are read in the order they came.
const loaded = new WeakMap();

export function maskSavedKeys(text) {
  if (typeof text !== 'string' || masked.size === 0) return text;
  let out = text;
  for (const value of masked) if (out.includes(value)) out = out.split(value).join('[redacted]');
  return out;
}

// The same, for a whole record the program wrote: every string in it, however deep.
export function maskSavedKeysDeep(value) {
  if (masked.size === 0) return value;
  if (typeof value === 'string') return maskSavedKeys(value);
  if (Array.isArray(value)) return value.map(maskSavedKeysDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, maskSavedKeysDeep(child)]));
  return value;
}

// A value handed to a running program is leased: it stays in the masking list while any session started with it runs, whatever happens to
// the saved key (removed, replaced). `forget` of a leased value only retires it; the last release takes it out of the list.
const leases = new Map(), retired = new Set();
function remember(value) { if (value.length >= VALUE_MIN) { masked.add(value); retired.delete(value); } }
function forget(value) { if (leases.get(value) > 0) retired.add(value); else masked.delete(value); }
// Two names may be saved with one value: a value leaves the list only when no other saved key holds it. Only the keys that end the
// same way are opened to compare (QA2-A finding 2).
async function heldByAnother(context, keys, value) {
  for (const item of keys) if (item.last4 === value.slice(-4) && await openSealed(context, item.sealed) === value) return true;
  return false;
}
function lease(value) {
  leases.set(value, (leases.get(value) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (leases.get(value) ?? 1) - 1;
    if (left > 0) { leases.set(value, left); return; }
    leases.delete(value);
    if (retired.delete(value)) masked.delete(value);
  };
}

// Reads the saved keys into the masking list once per store. A key that cannot be opened (another Windows user, no helper) is
// left out; the service never fails because of it.
export function ensureKeyMasking(context) {
  const store = context?.store;
  if (!store) return undefined;
  if (!loaded.has(store)) loaded.set(store, loadKeyMasking(context));
  return loaded.get(store);
}

async function loadKeyMasking(context) {
  try {
    const { keys } = await readKeys(context);
    const { available, unseal } = sealer(context);
    if (!available) return;
    for (const item of keys) {
      const bytes = await unseal(item.sealed).catch(() => null);
      if (!bytes) continue;
      const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
      try { remember(buffer.toString('utf8')); } finally { buffer.fill(0); }
    }
  } catch { /* The masking list is a safeguard, not a requirement for a transcript. */ }
}

function validItem(item) {
  return item && typeof item === 'object' && isUuid(item.id) && typeof item.name === 'string' && item.name.length > 0 && item.name.length <= NAME_MAX
    && (item.provider === null || typeof item.provider === 'string' && item.provider.length <= 40)
    && typeof item.sealed === 'string' && item.sealed.length > 0 && item.sealed.length <= 65536 && SEALED.test(item.sealed)
    && typeof item.last4 === 'string' && item.last4.length === 4 && ORIGINS.includes(item.origin) && STATES.includes(item.state);
}

export async function readKeys(context) {
  const file = apiKeysPath(context);
  await assertNoLinks(file);
  const source = await readBytes(context.store, file);
  if (!source) return { format: FORMAT, keys: [] };
  let record;
  try { record = JSON.parse(source); } catch { fail(422, 'corrupt_resource', 'The saved keys record is not valid.'); }
  if (record?.format !== FORMAT || !Array.isArray(record.keys) || record.keys.length > KEY_LIMIT || !record.keys.every(validItem)
    || new Set(record.keys.map(item => item.id)).size !== record.keys.length) fail(422, 'corrupt_resource', 'The saved keys record is not valid.');
  return { format: FORMAT, keys: record.keys.map(({ id, name, provider, sealed, last4, origin, state }) => ({ id, name, provider, sealed, last4, origin, state })) };
}

async function writeKeys(context, record) {
  const file = apiKeysPath(context);
  await assertNoLinks(file);
  await atomicWrite(context.store, file, Buffer.from(`${JSON.stringify(record)}\n`), { privateFile: true });
}

// What a list or an answer carries for one key: never the value, never the sealed text.
export function keyView(item) {
  return { id: item.id, name: item.name, provider: item.provider, last4: item.last4, state: item.state, origin: item.origin };
}

export async function listKeys(context) { return (await readKeys(context)).keys.map(keyView); }

// Seals one value. The Buffer that carries it to the sealer is wiped as soon as the sealer answers.
async function sealValue(context, clean) {
  const { available, seal } = sealer(context);
  if (!available) throw unavailable();
  const bytes = Buffer.from(clean, 'utf8');
  try {
    const sealed = await seal(bytes);
    if (typeof sealed !== 'string' || !sealed || sealed.length > 65536 || !SEALED.test(sealed)) throw unavailable();
    return sealed;
  } catch (error) {
    throw error instanceof CoreError ? error : unavailable();
  } finally { bytes.fill(0); }
}

async function openSealed(context, sealed) {
  const { available, unseal } = sealer(context);
  if (!available) return null;
  const bytes = await Promise.resolve(unseal(sealed)).catch(() => null);
  if (!bytes) return null;
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try { return buffer.toString('utf8'); } finally { buffer.fill(0); }
}

export async function addKey(context, { name, value, origin = 'manual' }) {
  const label = validateKeyName(name), clean = validateKeyValue(value);
  if (!ORIGINS.includes(origin)) fail(422, 'invalid_body', 'The key origin is not valid.');
  const record = await readKeys(context);
  if (record.keys.length >= KEY_LIMIT) fail(422, 'invalid_body', 'Too many keys are saved.');
  if (record.keys.some(item => item.name.toLowerCase() === label.toLowerCase())) fail(409, 'key_name_taken', 'A key with that name already exists.');
  const sealed = await sealValue(context, clean);
  const { provider, state } = await judge(context, clean);
  const item = { id: randomUUID(), name: label, provider, sealed, last4: clean.slice(-4), origin, state };
  record.keys.push(item);
  await writeKeys(context, record);
  keyProbes(context).delete(item.id);
  remember(clean);
  return keyView(item);
}

export async function replaceKey(context, keyId, { value }) {
  const clean = validateKeyValue(value);
  const record = await readKeys(context);
  const item = record.keys.find(candidate => candidate.id === keyId);
  if (!item) fail(404, 'key_not_found', 'The key does not exist.');
  const sealed = await sealValue(context, clean);
  const before = await openSealed(context, item.sealed);
  const { provider, state } = await judge(context, clean);
  item.sealed = sealed; item.last4 = clean.slice(-4); item.origin = 'manual'; item.provider = provider; item.state = state;
  await writeKeys(context, record);
  keyProbes(context).delete(item.id);
  if (before && !await heldByAnother(context, record.keys.filter(candidate => candidate.id !== keyId), before)) forget(before);
  remember(clean);
  return keyView(item);
}

export async function removeKey(context, keyId) {
  const record = await readKeys(context);
  const item = record.keys.find(candidate => candidate.id === keyId);
  if (!item) fail(404, 'key_not_found', 'The key does not exist.');
  const before = await openSealed(context, item.sealed);
  record.keys = record.keys.filter(candidate => candidate.id !== keyId);
  await writeKeys(context, record);
  keyProbes(context).delete(keyId);
  if (before && !await heldByAnother(context, record.keys, before)) forget(before);
  return { removed: true };
}
