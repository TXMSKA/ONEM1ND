export const REQUEST_DEADLINE_MS = 30_000;
export const SEND_DEADLINE_MS = 10_000;

export class ApiError extends Error {
  constructor(status, code, message, details = {}, retryAt = null, retryAfter = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAt = retryAt;
    this.retryAfter = retryAfter;
  }
}

export function operationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createApi({ location, history, fetch: fetchImpl, clock, createObjectURL, revokeObjectURL, storage = null } = {}) {
  if (!location?.origin) throw new ApiError(0, "invalid_url", "The application origin is missing.");
  const credentials = readFragment(location, history, storage);
  const api = {
    location,
    fetch: (fetchImpl ?? globalThis.fetch).bind(globalThis),
    now: clock ?? (() => Date.now()),
    createObjectURL: createObjectURL ?? globalThis.URL?.createObjectURL?.bind(globalThis.URL),
    revokeObjectURL: revokeObjectURL ?? globalThis.URL?.revokeObjectURL?.bind(globalThis.URL),
    token: credentials.token,
    storage,
    storageKey: credentials.storageKey,
    deadlineMs: REQUEST_DEADLINE_MS,
    uncertain: new Map(),
    controllers: new Set(),
    blobs: new Set(),
    live: null,
    closed: false,
  };
  return api;
}

export function createOperation({ method, path, params, body } = {}) {
  if (typeof method !== "string" || typeof path !== "string") {
    throw new ApiError(0, "invalid_operation", "The operation is not complete.");
  }
  const payload = body === undefined ? undefined : deepFreeze(structuredClone(body));
  return Object.freeze({
    id: operationId(),
    method,
    path: encodeRoute(path, params),
    body: payload,
  });
}

export async function perform(api, spec, retained = null) {
  const operation = retained ?? createOperation(spec);
  try {
    return await request(api, operation.method, operation.path, { operation });
  } catch (error) {
    if (error && typeof error === "object" && error.operation == null) error.operation = operation;
    throw error;
  }
}

export async function request(api, method, path, options = {}) {
  if (api.closed) throw new ApiError(0, "closed", "The session is closed.");
  const operation = options.operation ?? null;
  const actualMethod = operation?.method ?? method;
  const suffix = encodeRoute(operation?.path ?? path, operation ? {} : options.params);
  const url = apiUrl(api.location.origin, withQuery(suffix, options.query));
  const authExchange = isAuthExchange(suffix);
  if (!authExchange && !api.token) throw new ApiError(401, "sign_in_required", "Open the app again to continue.");
  const payload = operation ? operation.body : options.body;
  const encodedBody = payload === undefined ? undefined : JSON.stringify(payload);
  const headers = {
    Accept: options.accept ?? "application/json",
    "Cache-Control": "no-store",
    ...(options.headers ?? {}),
  };
  if (typeof document === "undefined") headers.Origin = api.location.origin;
  if (!authExchange && api.token) headers.Authorization = `Bearer ${api.token}`;
  if (encodedBody !== undefined) headers["Content-Type"] = "application/json";
  if (operation && !authExchange && actualMethod !== "GET" && actualMethod !== "HEAD") {
    headers["Idempotency-Key"] = operation.id;
  }
  const mutation = Boolean(operation) && !authExchange && actualMethod !== "GET" && actualMethod !== "HEAD";
  const send = actualMethod === 'POST' && /^\/(chats|mailboxes)\/[^/]+\/messages$/.test(suffix);
  const parsed = await withDeadline(api, {
    signal: options.signal,
    deadlineMs: options.deadlineMs ?? (send ? SEND_DEADLINE_MS : undefined),
    mutation,
    operation,
    method: actualMethod,
    path: suffix,
  }, async (signal) => {
    const response = await api.fetch(url, {
      method: actualMethod,
      headers,
      body: encodedBody,
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (response.status === 204) return { status: 204, data: null, meta: null };
    const retryAfter = retryAfterMs(response, api.now);
    let json = null;
    const text = await readText(response, signal);
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        if (response.status === 401) forgetSession(api);
        throw new ApiError(response.status, "invalid_response", "The response was not JSON.", {}, null, retryAfter);
      }
    }
    // A Cosmic authentication failure belongs to the remote account. Only a local session failure closes the viewer.
    if ((response.status === 401 && (suffix !== "/relay-plus" || json?.error?.code === "invalid_session")) || json?.error?.code === "home_expired") forgetSession(api);
    if (response.ok) {
      if (json?.contract !== "hivem1nd-gui-v3" || !json.meta?.requestId || !json.meta.readAt || json.meta.eventCursor == null || !["local", "pending", "published"].includes(json.meta?.sync)) { // Compatibility: retain the service wire contract and existing viewer session key.
        throw new ApiError(response.status, "invalid_response", "The response envelope is not valid.", {}, null, retryAfter);
      }
      return { status: response.status, data: json.data, meta: json.meta };
    }
    const error = json?.error ?? {};
    throw new ApiError(
      response.status,
      error.code ?? "request_failed",
      redact(error.message ?? "The request failed.", api),
      error.details ?? {},
      error.retryAt ?? null,
      retryAfter,
    );
  });
  if (operation) api.uncertain.delete(operation.id);
  return parsed;
}

export function retryOperation(api, operation) {
  // A timed-out mutation keeps its key so the repeat reads the stored receipt instead of starting a second effect.
  const retained = api.uncertain.get(operation.id);
  const same = retained?.operation ?? operation;
  return request(api, same.method, same.path, { operation: same });
}

export async function fetchAsset(api, asset, options = {}) {
  if (!api.token) throw new ApiError(401, "sign_in_required", "Open the app again to continue.");
  const url = resolveAssetUrl(api.location.origin, asset?.url);
  return withDeadline(api, { signal: options.signal, deadlineMs: options.deadlineMs ?? api.deadlineMs }, async (signal) => {
    const response = await api.fetch(url, {
      headers: {
        Authorization: `Bearer ${api.token}`,
        Accept: asset?.contentType ?? "image/*",
        ...(typeof document === "undefined" ? { Origin: api.location.origin } : {}),
      },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new ApiError(response.status, "asset_not_found", "The asset could not be read.");
    const mime = String(response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const blob = await readBlob(response, signal);
    if (!mime.startsWith("image/")) throw new ApiError(response.status, "invalid_asset", "The asset is not an image.");
    if (!api.createObjectURL) throw new ApiError(0, "invalid_asset", "This view cannot hold image bytes.");
    const objectUrl = api.createObjectURL(blob);
    api.blobs.add(objectUrl);
    return {
      url: objectUrl,
      contentType: mime,
      revoke() {
        api.blobs.delete(objectUrl);
        api.revokeObjectURL?.(objectUrl);
      },
    };
  });
}

// The bytes of a file the service holds, read with the credential, the way an image's bytes are. The caller says which content type it
// accepts; `disposition` is the answer's content-disposition, from which a file name is taken.
export async function fetchFile(api, asset, options = {}) {
  if (!api.token) throw new ApiError(401, "sign_in_required", "Open the app again to continue.");
  const url = resolveAssetUrl(api.location.origin, asset?.url);
  return withDeadline(api, { signal: options.signal, deadlineMs: options.deadlineMs ?? api.deadlineMs }, async (signal) => {
    const response = await api.fetch(url, {
      headers: {
        Authorization: `Bearer ${api.token}`,
        Accept: asset?.contentType ?? "*/*",
        ...(typeof document === "undefined" ? { Origin: api.location.origin } : {}),
      },
      cache: "no-store",
      redirect: "error",
      signal,
    });
    if (!response.ok) throw new ApiError(response.status, "file_not_found", "The file could not be read.");
    const mime = String(response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (asset?.contentType && mime !== asset.contentType) throw new ApiError(response.status, "invalid_file", "The file is not of the expected kind.");
    const blob = await readBlob(response, signal);
    return { bytes: new Uint8Array(await blob.arrayBuffer()), contentType: mime, disposition: String(response.headers.get("content-disposition") ?? "") };
  });
}

export function dispose(api) {
  api.closed = true;
  clearCredentials(api);
  if (api.live) api.live.stopped = true;
  if (api.live?.timer != null) {
    clearTimeout(api.live.timer);
    api.live.timer = null;
  }
  for (const controller of [...api.controllers]) controller.abort();
  api.controllers.clear();
  for (const url of api.blobs) api.revokeObjectURL?.(url);
  api.blobs.clear();
}

export function clearCredentials(api) {
  api.token = null;
}

// A session the service refused is also dropped from the tab, so the next reload does not offer it again.
export function forgetSession(api) {
  clearCredentials(api);
  if (!api.storageKey) return;
  try { api.storage?.removeItem(api.storageKey); } catch { /* The tab keeps nothing it cannot write. */ }
}

export function apiUrl(origin, suffix) {
  assertSuffix(suffix);
  return `${origin}/api/v1${suffix}`;
}

export function encodeRoute(path, params = {}) {
  if (typeof path !== "string") throw new ApiError(0, "invalid_url", "The route is not valid.");
  assertSuffix(path);
  const queryAt = path.indexOf("?");
  const pathname = queryAt === -1 ? path : path.slice(0, queryAt);
  const query = queryAt === -1 ? "" : path.slice(queryAt);
  const encoded = pathname.replace(/:([A-Za-z][A-Za-z0-9]*)/g, (_, name) => {
    if (!Object.hasOwn(params, name)) throw new ApiError(0, "invalid_path", "A path id is missing.");
    const value = String(params[name]);
    if (value.includes("/") || value.includes("\\") || value.includes("\0")) throw new ApiError(0, "invalid_path", "The path id is not valid.");
    return encodeURIComponent(value);
  });
  for (const segment of encoded.split("/")) {
    if (!segment) continue;
    if (segment.includes(":") || segment.includes("\\") || segment.includes(" ") || /%(?:2f|5c|25)/i.test(segment)) {
      throw new ApiError(0, "invalid_path", "Encode each path id once.");
    }
  }
  return encoded + query;
}

// A desktop viewer (/gui/<viewer>/) keeps its session in the tab's own storage, which lives as long as the tab and is never
// shared with another tab, so a reload reads it back instead of signing the window out. The phone keeps nothing.
function readFragment(location, history, storage) {
  const params = new URLSearchParams(String(location.hash ?? "").replace(/^#/, ""));
  const viewer = /^\/gui\/([^/]+)\//.exec(String(location.pathname ?? ""))?.[1] ?? null;
  const storageKey = viewer ? `hivem1nd.viewer.${viewer}` : null; // Compatibility: retain the service wire contract and existing viewer session key.
  let token = params.get("session");
  try {
    if (storageKey && token !== null) storage?.setItem(storageKey, token);
    else if (storageKey) token = storage?.getItem(storageKey) ?? null;
  } catch { /* Without storage a reload signs the window out, as before. */ }
  if (token !== null) {
    params.delete("session");
    const rest = params.toString();
    const next = `${location.pathname ?? "/"}${location.search ?? ""}${rest ? `#${rest}` : ""}`;
    if (!history?.replaceState) throw new ApiError(0, "invalid_url", "The view cannot clear its fragment.");
    history.replaceState(history.state ?? null, "", next);
  }
  return { token, storageKey };
}

function assertSuffix(path) {
  if (typeof path !== "string" || path.length === 0) throw new ApiError(0, "invalid_url", "The route is not valid.");
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//")) throw new ApiError(0, "invalid_url", "Absolute URLs are not accepted.");
  if (!path.startsWith("/")) throw new ApiError(0, "invalid_url", "The route must stay under the API.");
  if (path === "/api/v1" || path.startsWith("/api/v1/") || path.startsWith("/api/v1?")) throw new ApiError(0, "invalid_url", "The API prefix is already present.");
  const pathname = path.split("?")[0];
  if (pathname === "/mcp" || pathname.startsWith("/mcp/")) throw new ApiError(0, "invalid_url", "The browser does not call that route.");
}

function withQuery(path, query) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}${path.includes("?") ? "&" : "?"}${text}` : path;
}

function isAuthExchange(path) {
  const pathname = path.split("?")[0];
  return pathname === "/auth/local" || pathname === "/auth/phone";
}

async function withDeadline(api, options, work) {
  const deadlineMs = options.deadlineMs ?? api.deadlineMs ?? REQUEST_DEADLINE_MS;
  if (!Number.isFinite(deadlineMs) || deadlineMs < 1) {
    throw new ApiError(0, "invalid_deadline", "The request deadline is not valid.");
  }
  const controller = new AbortController();
  api.controllers.add(controller);
  const caller = options.signal ?? null;
  const onAbort = () => controller.abort(caller?.reason);
  if (caller?.aborted) controller.abort(caller.reason);
  else caller?.addEventListener("abort", onAbort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort("deadline");
  }, deadlineMs);
  try {
    return await work(controller.signal);
  } catch (error) {
    const callerAbort = Boolean(caller?.aborted) && !timedOut;
    const unsettled = timedOut || (error?.name !== "AbortError" && !(error instanceof ApiError));
    if (options.mutation && !callerAbort && unsettled) {
      api.uncertain.set(options.operation.id, {
        at: api.now(),
        method: options.method,
        path: options.path,
        operation: options.operation,
      });
    }
    if (timedOut) throw new ApiError(0, "timeout", "The request timed out.");
    throw error;
  } finally {
    clearTimeout(timer);
    caller?.removeEventListener("abort", onAbort);
    api.controllers.delete(controller);
  }
}

function abortError(signal) {
  const error = new Error("This operation was aborted");
  error.name = "AbortError";
  error.reason = signal?.reason;
  return error;
}

function readChunk(reader, signal) {
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reader.cancel().catch(() => {});
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    reader.read().then((chunk) => {
      signal.removeEventListener("abort", onAbort);
      if (signal.aborted) reject(abortError(signal));
      else resolve(chunk);
    }, (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
  });
}

async function readText(response, signal) {
  if (response.status === 204) return "";
  if (!response.body) {
    if (signal?.aborted) throw abortError(signal);
    return typeof response.text === "function" ? response.text() : "";
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (true) {
      const chunk = await readChunk(reader, signal);
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    try { reader.releaseLock(); } catch { /* The reader was already cancelled. */ }
  }
}

async function readBlob(response, signal) {
  const type = String(response.headers.get("content-type") ?? "");
  if (!response.body) return new Blob([], { type });
  const reader = response.body.getReader();
  const chunks = [];
  try {
    while (true) {
      const chunk = await readChunk(reader, signal);
      if (chunk.done) break;
      chunks.push(chunk.value);
    }
  } finally {
    try { reader.releaseLock(); } catch { /* The reader was already cancelled. */ }
  }
  return new Blob(chunks, { type });
}

function retryAfterMs(response, now) {
  const value = response.headers?.get?.("retry-after");
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const when = Date.parse(value);
  return Number.isFinite(when) ? Math.max(0, when - now()) : null;
}

function redact(message, api) {
  let text = String(message);
  if (api.token) text = text.split(api.token).join("[redacted]");
  return text;
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const item of Object.values(value)) deepFreeze(item);
  return Object.freeze(value);
}

function resolveAssetUrl(origin, assetUrl) {
  if (typeof assetUrl !== "string" || assetUrl.length === 0) throw new ApiError(0, "invalid_url", "The asset URL is missing.");
  let url;
  try {
    url = new URL(assetUrl, `${origin}/`);
  } catch {
    throw new ApiError(0, "invalid_url", "The asset URL is not valid.");
  }
  if (url.origin !== origin || url.username || url.password) throw new ApiError(0, "invalid_url", "The asset URL is not local.");
  return url.href;
}
