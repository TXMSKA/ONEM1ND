import { createHash, randomBytes } from 'node:crypto';

export const DEFAULT_QUANTUM_URL = 'https://quantum.txmska.com';

export class RelayPlusError extends Error {
  constructor(status, code, fields = {}, retryAfter = null, reason = null) {
    super(`Relay+: ${code}`);
    this.name = 'RelayPlusError';
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.retryAfter = retryAfter;
    this.reason = reason === 'device_revoked' ? 'device_revoked' : null;
  }
}

class QuantumHttpError extends RelayPlusError {}
export class RelayHeadListingChanged extends RelayPlusError {
  constructor() { super(503, 'relay_head_listing_changed'); }
}

const networkFailures = new WeakSet();
async function networkOperation(action) {
  try { return await action(); }
  catch (cause) {
    const error = cause instanceof Error ? cause : new Error('Quantum request failed', { cause });
    networkFailures.add(error);
    throw error;
  }
}

export async function readRelayBody(response, binary = false) {
  if (binary) return Buffer.from(await networkOperation(() => response.arrayBuffer()));
  if (response.status === 204) return null;
  // Parse after the stream completes so malformed JSON remains a protocol error.
  return JSON.parse(await networkOperation(() => response.text()));
}

// Five minutes lets an enabled account check again even after a bad server clock or header.
export function relayRetryAfter(header, now = Date.now()) {
  if (!header) return null;
  const seconds = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - now) / 1000);
  return Number.isNaN(seconds) ? null : Math.min(300, Math.max(0, seconds));
}

function retryableStatus(status) { return status === 408 || status === 429 || status >= 500; }

export function syncRetryPolicy(error, failures, now = Date.now()) {
  if (classifyRelayFailure(error)) return null;
  const http = error instanceof QuantumHttpError;
  const retryable = error instanceof RelayHeadListingChanged || (http && retryableStatus(error.status));
  if (!retryable && !networkFailures.has(error)) return null;
  const backoff = Math.min(30_000, 2000 * 2 ** Math.min(failures, 4));
  const serverDelay = http ? Math.max(0, (error.retryUntil ?? now) - now) : 0;
  return { delay: Math.max(backoff, serverDelay), serverDelay };
}

function copyPolicies(value) {
  if (!Array.isArray(value)) return [];
  return value.map(item => ({ id: item?.id ?? null, version: item?.version ?? null, path: item?.path ?? null }));
}

// Maps a contract failure onto a safe runtime state. Server request ids and raw bodies stay off this object.
export function classifyRelayFailure(error) {
  if (!error || typeof error !== 'object') return null;
  if (error.reason === 'device_revoked' || error.code === 'device_revoked') {
    return { state: 'authentication-required', reason: 'device-revoked', code: error.code ?? 'unauthorized' };
  }
  if (error.status === 401 || error.code === 'invalid_grant' || error.code === 'unauthorized' || error.code === 'sign_in_required') {
    return { state: 'authentication-required', reason: 'session-expired', code: error.code ?? 'unauthorized' };
  }
  if (error.code === 'account_binding_mismatch') return { state: 'authentication-required', reason: 'session-expired', code: error.code };
  if (error.code === 'acceptance_required') {
    const fields = error.fields ?? error.details ?? {};
    return { state: 'acceptance-required', code: 'acceptance_required', policies: copyPolicies(fields.policies) };
  }
  if (error.code === 'relayplus_required') return { state: 'read-only', code: error.code };
  if (error.status === 403) return { state: 'forbidden', code: error.code ?? 'forbidden' };
  return null;
}

export function createRelayPlusClient({ baseUrl = DEFAULT_QUANTUM_URL, getAccessToken = null, getGeneration = null, onUnauthorized = null,
  beforeRequest, onRetryAfter, now = Date.now, fetch: request = globalThis.fetch } = {}) {
  const base = new URL(baseUrl);
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
      !(base.protocol === 'https:' || base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname))) {
    throw new RelayPlusError(422, 'invalid_quantum_url');
  }
  function assertCurrent(generation) {
    if (getGeneration && getGeneration() !== generation) throw new RelayPlusError(409, 'operation_cancelled');
  }
  async function send(route, options, generation) {
    const headers = new Headers(options.headers);
    if (getAccessToken && options.auth !== false) headers.set('Authorization', `Bearer ${await getAccessToken()}`);
    assertCurrent(generation);
    let body = options.body;
    if (body !== undefined && body !== null && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body);
      headers.set('Content-Type', 'application/json');
    } else if (body != null && !headers.has('Content-Type')) headers.set('Content-Type', 'application/octet-stream');
    const timeout = AbortSignal.timeout(40_000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    const url = new URL(route, base);
    beforeRequest?.();
    const result = await networkOperation(() => request(url, { method: options.method ?? 'GET', headers, body,
      signal, redirect: 'error', credentials: 'omit' }));
    assertCurrent(generation);
    if (!result.ok) {
      // The server's wait starts at the headers, even if the error body stalls.
      const received = now();
      const seconds = relayRetryAfter(result.headers.get('Retry-After'), received);
      const retryUntil = seconds == null ? null : received + seconds * 1000;
      if (seconds > 0 && retryableStatus(result.status)) onRetryAfter?.(retryUntil);
      const failure = await result.json().catch(() => ({}));
      assertCurrent(generation);
      const detail = failure?.error ?? failure ?? {};
      const error = new QuantumHttpError(result.status, detail.code ?? 'request_failed', detail.fields ?? {}, seconds, detail.reason);
      error.retryUntil = retryUntil;
      throw error;
    }
    return result;
  }
  async function response(route, options = {}) {
    if (!route.startsWith('/v1/') || route.startsWith('//')) throw new RelayPlusError(422, 'invalid_quantum_path');
    const guarded = getAccessToken && options.auth !== false && onUnauthorized;
    const generation = getGeneration?.();
    try { return await send(route, options, generation); }
    catch (error) {
      assertCurrent(generation);
      if (!guarded || error?.status !== 401) throw error;
      // One refresh and one repeat for an ordinary expiry. A terminal answer stops later protected traffic.
      if (await onUnauthorized(error, false) !== 'retry') throw error;
      assertCurrent(generation);
      try { return await send(route, options, generation); }
      catch (again) { assertCurrent(generation); if (again?.status === 401) await onUnauthorized(again, true); throw again; }
    }
  }

  return {
    baseUrl: base.origin,
    response,
    async request(route, options = {}) {
      const generation = getGeneration?.();
      const result = await response(route, options);
      const value = await readRelayBody(result, options.binary);
      assertCurrent(generation);
      return value;
    },
  };
}

export function createRelayPlusMessages(client) {
  const route = id => `/v1/relay/messages/${encodeURIComponent(id)}`;
  const list = (kind, { after, limit } = {}) => {
    const query = new URLSearchParams();
    if (after != null) query.set('after', after);
    if (limit != null) query.set('limit', limit);
    return client.request(`/v1/relay/${kind}?${query}`);
  };
  return {
    publish: (recipientDeviceId, ciphertext, id = randomBytes(18).toString('base64url')) => {
      const body = Buffer.from(ciphertext);
      return client.request(route(id), { method: 'PUT', body, headers: {
        'X-Relay-Recipient': recipientDeviceId, 'X-Content-SHA256': createHash('sha256').update(body).digest('hex'),
      } });
    },
    inbox: options => list('inbox', options),
    outbox: options => list('outbox', options),
    async download(id) {
      const result = await client.response(route(id));
      const bytes = Buffer.from(await result.arrayBuffer());
      const checksum = result.headers.get('X-Content-SHA256');
      if (!checksum || createHash('sha256').update(bytes).digest('hex') !== checksum) {
        throw new RelayPlusError(502, 'invalid_message_checksum');
      }
      return bytes;
    },
    delivered: id => client.request(`${route(id)}/delivered`, { method: 'POST' }),
    read: id => client.request(`${route(id)}/read`, { method: 'POST' }),
  };
}
