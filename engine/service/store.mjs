import { listDurableDirectory, lstatDurableFile, retryDurableOperation, readDurableFile, writeDurableFile, removeDurableFile } from '../relan/durable-files.mjs';
import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdir, opendir, rename } from 'node:fs/promises';
import path from 'node:path';
import { CoreError, canonicalJson, hashBytes, hashText, isUuid, uuidV8 } from './identity.mjs';
import { assertNoLinks, safeRelative } from './paths.mjs';
import { protectLocalFile } from './security.mjs';
import { clearResource } from './watch.mjs';

export const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
const localChanges = new AsyncLocalStorage();
const receiptOperations = new AsyncLocalStorage();
const receiptScans = new WeakMap();

// The projection of the M1ND is built from many files. A service keeps the last build in this cache and throws it away
// when anything it could be built from changes: a write through the store, or a change seen by the file watcher.
// A store without a cache (every test store, a CLI process) rebuilds on every read, as before.
export function createProjectionCache() {
  // A build older than refreshAfterMs is still answered at once while a new one is built behind it; one older than maxAgeMs
  // is never answered, because the beats and observations in it expire with the clock.
  return { generation: 0, entries: new Map(), builds: 0, refreshAfterMs: 15000, maxAgeMs: 120000 };
}

// A write to `target` only matters when the projection reads it: the M1ND, and the run records beside the staging area. The
// objects, changes and ledgers a first publication writes by the thousand are not read by it and leave the cache alone.
export function noteProjectionChange(store, target = null) {
  if (!store?.projectionCache) return;
  if (target !== null && !isInside(store.mindPath, target) && !isInside(path.join(store.localDirectory, 'runs'), target)) return;
  store.projectionCache.generation += 1;
}

// The lock every local change takes is always watched: who took it is kept, so a holder that never lets go can be named
// (see longHeld). The call site is kept as an Error and formatted only when it is read.
const WATCHED_LOCKS = new Set(['local-observation']);

function createLockTable() {
  const tails = new Map();
  const holders = new Map();
  let ticketSeq = 0;
  // ONEM1ND_DEBUG_LOCKS=1 records who holds and who waits for each lock, readable as globalThis.__onemindLocks.
  const debug = process.env.ONEM1ND_DEBUG_LOCKS === '1' ? (globalThis.__onemindLocks ??= { held: new Map(), waiting: new Map(), next: 0 }) : null;
  return {
    longHeld(minimumMs, now = Date.now()) {
      return [...holders.entries()].filter(([, entry]) => now - entry.at >= minimumMs)
        .map(([ticket, entry]) => ({ ticket, key: entry.key, at: entry.at, stack: String(entry.site.stack ?? '') }));
    },
    async acquire(key) {
      const site = WATCHED_LOCKS.has(key) ? new Error('lock holder') : null;
      let release;
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const previous = tails.get(key) ?? Promise.resolve();
      const next = previous.then(() => gate);
      tails.set(key, next);
      next.then(() => {
        if (tails.get(key) === next) tails.delete(key);
      });
      const ticket = debug ? ++debug.next : 0;
      if (debug) debug.waiting.set(ticket, { key, since: Date.now(), stack: new Error().stack });
      await previous;
      if (site) {
        const held = ++ticketSeq;
        holders.set(held, { key, at: Date.now(), site });
        const inner = release;
        release = () => { holders.delete(held); inner(); };
      }
      if (!debug) return release;
      const entry = debug.waiting.get(ticket);
      debug.waiting.delete(ticket);
      debug.held.set(ticket, { ...entry, at: Date.now() });
      return () => { debug.held.delete(ticket); release(); };
    },
  };
}

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function refuseProject() {
  throw new CoreError(422, 'unsafe_path', 'Refusing to write outside a registered project.');
}

function canonicalTarget(target) {
  try {
    if (!target || target.kind !== 'project' || typeof target.project !== 'string' || target.project === '') refuseProject();
    return { kind: 'project', project: target.project, path: safeRelative(target.path) };
  } catch (error) {
    if (error instanceof CoreError && error.code === 'unsafe_path') throw error;
    refuseProject();
  }
}

export function bindProjects(store, projects = []) {
  const next = [];
  for (const project of projects ?? []) {
    if (!project || typeof project.name !== 'string' || project.name === '' || typeof project.localPath !== 'string') continue;
    if (project.eligible === false) continue;
    next.push({ name: project.name, localPath: path.resolve(project.localPath), eligible: true });
  }
  store.projects = next;
}

function resolveRegistered(store, target) {
  const canonical = canonicalTarget(target);
  const project = (store.projects ?? []).find((item) => item.name === canonical.project && item.localPath);
  if (!project) refuseProject();
  const root = path.resolve(project.localPath);
  const resolved = path.resolve(root, ...canonical.path.split('/'));
  if (resolved === root || !isInside(root, resolved)) refuseProject();
  if (store.confineRoot && !isInside(store.confineRoot, resolved)) {
    throw new CoreError(422, 'unsafe_path', 'Refusing to write outside the test root.');
  }
  return { resolved, canonical };
}

export function resolveAuthorized(store, target) {
  return assertAllowed(store, target);
}

function assertAllowed(store, target) {
  if (target && typeof target === 'object' && target.kind === 'project') return resolveRegistered(store, target).resolved;
  const resolved = path.resolve(target);
  if (store.localDirectory && path.relative(store.localDirectory, resolved).replaceAll('\\', '/').toLowerCase().startsWith('additions/repositories/')) {
    throw new CoreError(422, 'unsafe_path', 'Owned checkout publication requires its separate byte-verified recovery record.');
  }
  if (![store.mindPath, store.localDirectory].some((root) => root && isInside(root, resolved))) {
    throw new CoreError(422, 'unsafe_path', 'Refusing to write outside the mind or local service directory.');
  }
  if (store.confineRoot && !isInside(store.confineRoot, resolved)) {
    throw new CoreError(422, 'unsafe_path', 'Refusing to write outside the test root.');
  }
  return resolved;
}

function sidecarsOf(resource, normalized) {
  const out = [];
  if (resource.kind === 'void' && normalized.endsWith('.json')) {
    const stem = normalized.slice(0, -'.json'.length);
    out.push(`${stem}.orig.json`, `${stem}.versions.jsonl`, `${stem}.comments.json`);
  }
  if (resource.kind === 'blueprint') {
    out.push('docs/flows/boards/index.json');
    const legacyId = resource.legacyId;
    if (typeof legacyId === 'string' && legacyId !== '' && !legacyId.includes('/') && !legacyId.includes('\\') && legacyId !== '.' && legacyId !== '..') {
      out.push(`docs/flows/comments/${legacyId}.json`);
    }
  }
  return out;
}

function catalogAllows(catalog, projectName, relative) {
  if (relative === 'docs/flows/library.json') return true;
  if (relative === 'docs/flows/boards/index.json') return true;
  const resources = Array.isArray(catalog?.resources) ? catalog.resources : [];
  const mine = resources.filter((item) => item?.project === projectName && typeof item.path === 'string');
  if (mine.length === 0) return false;
  const allowed = new Set();
  let blueprint = false;
  for (const resource of mine) {
    let normalized;
    try {
      normalized = safeRelative(resource.path);
    } catch {
      continue;
    }
    allowed.add(normalized);
    if (resource.kind === 'blueprint') blueprint = true;
    for (const sidecar of sidecarsOf(resource, normalized)) allowed.add(sidecar);
  }
  if (allowed.has(relative)) return true;
  if (mine.some((resource) => relative.startsWith(`docs/flows/history/${resource.id}/`)
    && isUuid(relative.slice(`docs/flows/history/${resource.id}/`.length).replace(/\.(document\.|comments\.)?json$/, ''))
    && /^[0-9a-f-]{36}\.(json|document\.json|comments\.json)$/.test(relative.slice(`docs/flows/history/${resource.id}/`.length)))) return true;
  return (blueprint || mine.some((item) => item.kind === 'void')) && /^docs\/flows\/assets\/[^/]+$/.test(relative);
}

async function catalogSnapshot(store, entries = []) {
  const catalogPath = path.resolve(store.mindPath, 'user', 'gui', 'resources.json');
  let parsed = null;
  const current = await readBytesRaw(catalogPath);
  if (current) {
    try {
      parsed = JSON.parse(current.toString('utf8'));
    } catch {
      parsed = null;
    }
  }
  for (const entry of entries) {
    if (!entry?.recordPath || path.resolve(entry.recordPath) !== catalogPath) continue;
    const bytes = Buffer.isBuffer(entry.afterBytes) ? entry.afterBytes : Buffer.from(entry.afterBytesBase64 ?? '', 'base64');
    try {
      parsed = JSON.parse(bytes.toString('utf8'));
    } catch {
      throw new CoreError(422, 'invalid_body', 'The resource catalog is not JSON.');
    }
  }
  return parsed;
}

function materialize(store, entry) {
  if (entry?.target?.kind === 'project') return resolveAuthorized(store, entry.target);
  return assertAllowed(store, entry.recordPath);
}

export function createStore({ root, mindPath, localDirectory, now = () => Date.now(), events = [], confineRoot = null, autoRecover = true, projects = [] } = {}) {
  if (!root || !mindPath || !localDirectory) throw new CoreError(500, 'internal_error', 'A store needs a root, mind, and local directory.');
  const store = {
    root: path.resolve(root),
    mindPath: path.resolve(mindPath),
    localDirectory: path.resolve(localDirectory),
    confineRoot: confineRoot ? path.resolve(confineRoot) : null,
    now,
    events,
    locks: createLockTable(),
    hidden: new Map(),
    fault: null,
    writes: [],
    recovered: false,
    recovering: false,
    autoRecover,
    projects: [],
  };
  bindProjects(store, projects);
  return store;
}

export function revisionOf(bytes) {
  return bytes == null ? null : hashBytes(bytes);
}

export async function withLocks(store, keys, operation) {
  const ordered = [...new Set(keys)].sort();
  const releases = [];
  try {
    for (const key of ordered) releases.push(await store.locks.acquire(key));
    return await operation();
  } finally {
    while (releases.length > 0) releases.pop()();
  }
}

export async function withLocalChanges(store, operation) {
  const inherited = localChanges.getStore();
  if (inherited?.get(store)?.active) return operation();
  return withLocks(store, ['local-observation'], () => {
    const lease = { active: true };
    const owners = new Map(inherited ?? []);
    owners.set(store, lease);
    return localChanges.run(owners, async () => {
      try {
        return await operation();
      } finally {
        lease.active = false;
      }
    });
  });
}

// Whether the running work already holds the local changes lock of this store.
export function holdsLocalChanges(store) {
  return localChanges.getStore()?.get(store)?.active === true;
}

// Work started from a timer or watcher belongs to no caller: it must take local-observation itself instead of
// inheriting the lease of whatever call happened to schedule it.
export function withoutLocalChanges(operation) {
  return localChanges.exit(operation);
}

function readBytesRaw(filePath) {
  return readDurableFile(path.resolve(filePath), { validate(info) {
    if (!info.isFile()) throw new CoreError(422, 'unsafe_path', 'Refusing to read a link.');
  } });
}

function readRevisionBytes(store, filePath) {
  const tombstones = path.join(store.localDirectory, 'grant-tombstones.json');
  if (path.relative(tombstones, filePath) !== '') return readBytesRaw(filePath);
  return retryDurableOperation(async () => {
    const bytes = await readBytesRaw(filePath);
    if (bytes === null) return null;
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed?.format !== 'hivem1nd-grant-tombstones-v1' || !Array.isArray(parsed.ids)
      || !parsed.ids.every(id => typeof id === 'string' && id.length > 0)) {
      throw new CoreError(422, 'corrupt_resource', 'The stored grant revocation list is invalid.');
    }
    return bytes;
  });
}

async function ensureRecovered(store) {
  if (store.autoRecover === false || store.recovered || store.recovering) return;
  await recoverTransactions(store);
  store.recovered = true;
}

export async function readBytes(store, filePath) {
  await ensureRecovered(store);
  const resolved = path.resolve(filePath);
  if (store.hidden.has(resolved)) return store.hidden.get(resolved);
  return readBytesRaw(resolved);
}

export async function readRecord(store, filePath) {
  const bytes = await readBytes(store, filePath);
  return { path: path.resolve(filePath), bytes, revision: revisionOf(bytes) };
}

export function checkRevision(currentBytes, expected) {
  const current = revisionOf(currentBytes);
  if (current !== expected) {
    throw new CoreError(409, 'revision_conflict', 'The record changed since it was read.', { currentRevision: current });
  }
  return current;
}

async function publishRecord(store, destination, bytes, { exclusive = false, privateFile = false } = {}) {
  const target = assertAllowed(store, destination);
  const options = { store, exclusive, mode: privateFile ? 0o600 : 0o666, directoryMode: 0o777,
    prepare: privateFile ? temp => protectLocalFile(temp, { store }) : undefined };
  if (!exclusive && store.autoRecover === false && store.confineRoot === store.localDirectory
    && target === path.join(store.localDirectory, 'migration-3.0.0.json')) {
    await publishMigrationProgress(target, bytes, options);
  } else {
    await writeDurableFile(target, bytes, options);
  }
  store.writes.push(target);
  noteProjectionChange(store, target);
  return target;
}

async function publishMigrationProgress(target, bytes, options) {
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  await writeDurableFile(temporary, bytes, { ...options, exclusive: true });
  try {
    const interruption = await retryDurableOperation(async () => {
      await assertNoLinks(target, { root: options.store.confineRoot });
      await readBytesRaw(target);
      try { await rename(temporary, target); }
      catch (error) {
        // The setup proof reconciles an interrupted commit when it next opens.
        // Retrying after rename consumed the stage would hide the original error.
        if (await lstatDurableFile(temporary) === null) return error;
        throw error;
      }
    });
    if (interruption) throw interruption;
  } catch (error) {
    await removeDurableFile(temporary, options).catch(() => {});
    throw error;
  }
}

export function atomicWrite(store, destination, bytes, options) {
  return publishRecord(store, destination, bytes, options);
}

export function exclusiveRecord(store, destination, bytes) {
  return publishRecord(store, destination, bytes, { exclusive: true });
}

function journalFile(store, id) {
  return path.join(store.localDirectory, 'transactions', `${id}.json`);
}

function receiptFile(store, principalHash, key) {
  return path.join(store.localDirectory, 'receipts', principalHash, `${key}.json`);
}

function journalBytes(journal) {
  return Buffer.from(`${canonicalJson(journal)}\n`, 'utf8');
}

function writeJournal(store, file, journal) {
  const privateFile = journal.entries?.some(entry => entry.operation === 'delete' || entry.private);
  return atomicWrite(store, file, journalBytes(journal), { privateFile });
}

function receiptResponse(receipt, response) {
  if (!Array.isArray(receipt.responseFields) || !response || typeof response !== 'object') return response;
  return Object.fromEntries(receipt.responseFields.filter(field => Object.hasOwn(response, field)).map(field => [field, response[field]]));
}

export async function writeReceipt(store, receipt) {
  const safe = {
    principalHash: receipt.principalHash,
    key: receipt.key,
    method: receipt.method,
    path: receipt.path,
    bodyHash: receipt.bodyHash,
    status: receipt.status,
    response: receiptResponse(receipt, receipt.response),
    sync: receipt.sync ?? 'local',
    requestId: receipt.requestId,
    eventCursor: receipt.eventCursor ?? null,
    createdAt: receipt.createdAt,
    expiresAt: receipt.expiresAt,
  };
  await atomicWrite(store, receiptFile(store, safe.principalHash, safe.key), journalBytes(safe));
  return safe;
}

async function readReceipt(store, principalHash, key) {
  const bytes = await readBytesRaw(receiptFile(store, principalHash, key));
  if (!bytes) return null;
  return JSON.parse(bytes.toString('utf8'));
}

async function openReceiptDirectory(directory) {
  return retryDurableOperation(async () => {
    await assertNoLinks(directory);
    try { return await opendir(directory); }
    catch (error) {
      if (error.code === 'ENOENT' && !await lstatDurableFile(directory)) return null;
      throw error;
    }
  });
}

async function* receiptEntries(store) {
  const root = path.join(store.localDirectory, 'receipts');
  const directory = await openReceiptDirectory(root);
  if (!directory) return;
  for await (const principal of directory) {
    yield null;
    if (!principal.isDirectory() || !/^[a-f0-9]{64}$/.test(principal.name)) continue;
    const files = await openReceiptDirectory(path.join(root, principal.name));
    if (!files) continue;
    for await (const file of files) {
      yield file.isFile() && file.name.endsWith('.json') && isUuid(file.name.slice(0, -5))
        ? { principalHash: principal.name, key: file.name.slice(0, -5) } : null;
    }
  }
}

export async function pruneReceipts(store, { limit = 128 } = {}) {
  return withLocks(store, ['receipt-cleanup'], async () => {
    let entries = receiptScans.get(store);
    if (!entries) {
      entries = receiptEntries(store);
      receiptScans.set(store, entries);
    }
    let removed = 0;
    try {
      for (let count = 0; count < limit; count++) {
        const entry = await entries.next();
        if (entry.done) { receiptScans.delete(store); break; }
        if (!entry.value) continue;
        const { principalHash, key } = entry.value;
        await withLocks(store, [`receipt:${principalHash}:${key}`], async () => {
          const file = receiptFile(store, principalHash, key);
          // Expiry precedes the response. Large historical responses need no allocation.
          const prefix = await readDurableFile(file, { regularOnly: true, prefixBytes: 4096 });
          const expiresAt = prefix && /"expiresAt"\s*:\s*"([^"]+)"/.exec(prefix.toString('utf8'))?.[1];
          if (Date.parse(expiresAt) <= store.now()) {
            await removeDurableFile(file, { store });
            removed++;
          }
        });
      }
    } catch (error) {
      await entries.return();
      receiptScans.delete(store);
      throw error;
    }
    return { removed };
  });
}

export async function closeReceiptCleanup(store) {
  return withLocks(store, ['receipt-cleanup'], async () => {
    await receiptScans.get(store)?.return();
    receiptScans.delete(store);
  });
}

function emit(store, events) {
  for (const event of events ?? []) {
    if (event.name === 'editor.removed') {
      const id = event.resourceId ?? event.data?.resourceId;
      const watch = store.changeWatch;
      if (watch) {
        clearResource(watch, id);
        watch.handles.get(id)?.close?.();
        watch.handles.delete(id);
      }
    }
    store.events.push(structuredClone(event));
  }
}

export async function commitTransaction(store, prepared) {
  await ensureRecovered(store);
  if (!isUuid(prepared?.id)) throw new CoreError(422, 'invalid_body', 'The transaction id must be a UUID.');
  const source = prepared.entries ?? [];
  if (source.length === 0) throw new CoreError(422, 'invalid_body', 'A transaction needs at least one record.');
  const resources = source.map((entry) => entry.resource);
  if (new Set(resources).size !== resources.length) throw new CoreError(422, 'invalid_body', 'A transaction cannot change one resource twice.');
  // One lock order for every commit: local-observation, then the resources. Staging the journal needs
  // local-observation, so taking it after the resources inverts the order of any caller that already holds it.
  return withLocalChanges(store, () => withLocks(store, resources, () => commitLocked(store, prepared)));
}

async function commitLocked(store, prepared) {
  const runEntries = prepared.entries.filter(entry => !entry.private && entry.recordPath && /^user\/gui\/(plans|runs)\//.test(path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/')));
  if (runEntries.length) {
    const { validatePlanRunBundle } = await import('./runs.mjs');
    await validatePlanRunBundle({ store, paths: { mind: store.mindPath } }, runEntries.map(entry => ({ target: { kind: 'mind', path: path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/') },
      bytes: entry.afterBytes, deleted: entry.operation === 'delete' })), prepared.sync?.machine ?? JSON.parse(runEntries[0].afterBytes).machine);
  }
  if (prepared.sync && prepared.entries.some(entry => entry.recordPath && /^user\/(?:additions|features|knowledge)\//.test(path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/')))) {
    const { validateAdditionBundle } = await import('./additions.mjs');
    await validateAdditionBundle({ store, paths: { mind: store.mindPath }, now: store.now }, prepared.entries.filter(entry => !entry.private && entry.recordPath && isInside(store.mindPath, entry.recordPath)).map(entry => ({
      target: { kind: 'mind', path: path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/') }, bytes: entry.afterBytes, deleted: entry.operation === 'delete' })), prepared.sync.machine);
  }
  const clusterEntries = prepared.entries.filter(entry => !entry.private && entry.recordPath && /^user\/gui\/groups\/[a-f0-9-]{36}\.json$/.test(path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/')));
  if (clusterEntries.length) {
    const { runIds, readRunRecord } = await import('./runs.mjs');
    for (const entry of clusterEntries.filter(entry => entry.operation !== 'delete' && JSON.parse(entry.afterBytes).deleted === true)) {
      const clusterId = JSON.parse(entry.afterBytes).id;
      for (const id of await runIds({ store, paths: { mind: store.mindPath } })) {
        const run = (await readRunRecord({ store, paths: { mind: store.mindPath } }, id)).record;
        if (run.clusterId === clusterId && ['open', 'stopping'].includes(run.state)) throw new CoreError(409, 'cleanup_unavailable', 'Stop the cluster plan and verify its owned cleanup before removal.');
      }
    }
    const { validateClusterBundle } = await import('./clusters.mjs');
    await validateClusterBundle({ store, paths: { mind: store.mindPath } }, clusterEntries.map(entry => ({
      target: { kind: 'mind', path: path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/') }, bytes: entry.afterBytes, deleted: entry.operation === 'delete' })));
  }
  const checked = [];
  const beforeCatalog = await catalogSnapshot(store);
  const catalog = await catalogSnapshot(store, prepared.entries);
  const destinations = new Set();
  for (const entry of prepared.entries) {
    if (typeof entry.resource !== 'string' || entry.resource === '') throw new CoreError(422, 'invalid_body', 'A transaction entry needs a resource key.');
    const canonical = entry.target?.kind === 'project' ? canonicalTarget(entry.target) : null;
    const operation = entry.operation ?? 'put';
    if (!['put', 'delete'].includes(operation)) throw new CoreError(422, 'invalid_body', 'The journal operation is not valid.');
    if (canonical && !catalogAllows(operation === 'delete' ? beforeCatalog : catalog, canonical.project, canonical.path)) refuseProject();
    const destination = canonical ?? entry.recordPath;
    const recordPath = assertAllowed(store, destination);
    if (destinations.has(recordPath)) throw new CoreError(422, 'invalid_body', 'A transaction cannot change one path twice.');
    destinations.add(recordPath);
    await assertNoLinks(path.dirname(recordPath), { root: store.confineRoot });
    await assertNoLinks(recordPath, { root: store.confineRoot });
    const current = await readRevisionBytes(store, recordPath);
    checkRevision(current, entry.beforeRevision ?? null);
    const afterBytes = operation === 'delete' ? null : Buffer.isBuffer(entry.afterBytes) ? entry.afterBytes : Buffer.from(entry.afterBytesBase64 ?? '', 'base64');
    const afterRevision = revisionOf(afterBytes);
    if (canonical?.path.startsWith('docs/flows/history/') && operation !== 'delete') {
      if (afterBytes.length > 16_000_000) throw new CoreError(413, 'resource_too_large', 'A history object exceeds 16 MB.');
      if (current && !current.equals(afterBytes)) throw new CoreError(409, 'corrupt_resource', 'An immutable history object cannot be replaced.');
    }
    if (Object.hasOwn(entry, 'afterRevision') && entry.afterRevision !== undefined && entry.afterRevision !== afterRevision) {
      throw new CoreError(409, 'revision_conflict', 'The prepared bytes do not match the declared revision.', { currentRevision: revisionOf(current) });
    }
    const saved = {
      resource: canonical ? `project:${canonical.project}:${canonical.path}` : entry.resource,
      beforeRevision: entry.beforeRevision ?? null,
      beforeBytesBase64: current?.toString('base64') ?? null,
      operation,
      afterRevision,
      afterBytesBase64: afterBytes?.toString('base64') ?? null,
      recordPath,
      record: entry.record ?? null,
      private: entry.private === true,
      current,
    };
    if (canonical) saved.target = canonical;
    checked.push(saved);
  }
  const receipt = prepared.receipt ? {
    principalHash: prepared.receipt.principalHash,
    key: prepared.receipt.key,
    method: prepared.receipt.method,
    path: prepared.receipt.path,
    bodyHash: prepared.receipt.bodyHash,
    status: prepared.response?.status ?? 200,
    response: receiptResponse(prepared.receipt, prepared.response?.body ?? null),
    requestId: prepared.receipt.requestId,
    eventCursor: prepared.receipt.eventCursor ?? null,
    createdAt: prepared.receipt.createdAt,
    expiresAt: prepared.receipt.expiresAt,
  } : null;
  const entries = checked.map(({ current, ...entry }) => entry);
  const journal = {
    id: prepared.id,
    phase: 'prepared',
    entries,
    receipt,
    events: prepared.events ?? [],
    emitted: false,
    staged: false,
    sync: prepared.sync ?? null,
    conflicts: [],
    catalogs: { before: beforeCatalog, after: catalog },
    additionAcceptance: prepared.additionAcceptance === true,
  };
  if (entries.length === 1) {
    journal.resource = entries[0].resource;
    journal.beforeRevision = entries[0].beforeRevision;
    journal.afterRevision = entries[0].afterRevision;
    journal.afterBytesBase64 = entries[0].afterBytesBase64;
    journal.recordPath = entries[0].recordPath;
    journal.record = entries[0].record;
  }
  await writeJournal(store, journalFile(store, prepared.id), journal);
  for (const entry of checked) store.hidden.set(entry.recordPath, entry.current);
  try {
    if (store.fault?.afterPrepared) {
      store.fault = null;
      throw new CoreError(500, 'injected_crash', 'Injected crash after journal preparation.');
    }
    let renamed = 0;
    for (const entry of entries) {
      const destination = entry.target?.kind === 'project' ? entry.target : entry.recordPath;
      await applyJournalEntry(store, entry, destination);
      renamed += 1;
      if (store.fault?.afterRenames === renamed) {
        store.fault = null;
        throw new CoreError(500, 'injected_crash', 'Injected crash after a partial transaction.');
      }
    }
    if (store.fault?.beforeReceipt) {
      store.fault = null;
      throw new CoreError(500, 'injected_crash', 'Injected crash before the receipt was published.');
    }
    await stageJournal(store, journal);
    if (store.fault?.afterStage) {
      store.fault = null;
      throw new CoreError(500, 'injected_crash', 'Injected crash after sync staging.');
    }
    if (receipt) await writeReceipt(store, receipt);
    if (store.fault?.afterReceipt) {
      store.fault = null;
      throw new CoreError(500, 'injected_crash', 'Injected crash after receipt publication.');
    }
    const committed = { ...journal, phase: 'committed', emitted: true, staged: true };
    await writeJournal(store, journalFile(store, prepared.id), committed);
    for (const entry of entries) store.hidden.delete(entry.recordPath);
    noteProjectionChange(store);
    emit(store, journal.events);
    if (journal.sync) for (const event of journal.events) store.changeBus?.emit(event);
    return { status: receipt?.status ?? prepared.response?.status ?? 200, body: receipt?.response ?? prepared.response?.body ?? null, id: prepared.id };
  } catch (error) {
    store.recovered = false;
    noteProjectionChange(store);
    throw error;
  }
}

export async function recoverTransactions(store, { beforeRecover } = {}) {
  return withLocalChanges(store, () => recoverTransactionsLocked(store, beforeRecover));
}

async function applyJournalEntry(store, entry, destination) {
  if (entry.operation === 'delete') {
    const file = assertAllowed(store, destination);
    await removeDurableFile(file, { store });
    store.writes.push(file);
    noteProjectionChange(store, file);
  } else {
    await atomicWrite(store, destination, Buffer.from(entry.afterBytesBase64, 'base64'), { privateFile: entry.private });
  }
}

async function recoverTransactionsLocked(store, beforeRecover) {
  if (store.recovering) return [];
  store.recovering = true;
  try {
    // Owner-local project bindings must be readable without recursively replaying journals.
    await beforeRecover?.();
    const directory = path.join(store.localDirectory, 'transactions');
    const names = (await listDurableDirectory(directory)).filter(name => name.endsWith('.json')).sort();
    const recovered = [];
    // Completed journals are immutable history. Read that history in bounded batches; only unfinished journals need
    // resource locks and an ordered replay. Serially opening every historical journal twice delays every restart.
    for (let index = 0; index < names.length; index += 32) {
      const batch = names.slice(index, index + 32);
      const journals = await Promise.all(batch.map(async name => {
        const bytes = await readBytesRaw(path.join(directory, name));
        return bytes ? JSON.parse(bytes.toString('utf8')) : null;
      }));
      for (let offset = 0; offset < batch.length; offset += 1) {
        const journal = journals[offset];
        if (journal?.phase === 'committed' && journal.emitted) {
          for (const entry of journal.entries ?? []) store.hidden.delete(materialize(store, entry));
        } else recovered.push(await recoverOne(store, batch[offset].slice(0, -'.json'.length)));
      }
    }
    if (names.length > 0) noteProjectionChange(store);
    store.recovered = true;
    return recovered.filter(Boolean);
  } finally {
    store.recovering = false;
  }
}

async function recoverOne(store, id) {
  const file = journalFile(store, id);
  const bytes = await readBytesRaw(file);
  if (!bytes) return null;
  const journal = JSON.parse(bytes.toString('utf8'));
  const keys = (journal.entries ?? []).map((entry) => entry.resource);
  return withLocks(store, keys, async () => {
    const freshBytes = await readBytesRaw(file);
    if (!freshBytes) return null;
    const fresh = JSON.parse(freshBytes.toString('utf8'));
    if (fresh.phase === 'conflict') return fresh.id;
    if (fresh.phase === 'committed' && fresh.emitted) {
      for (const entry of fresh.entries ?? []) store.hidden.delete(materialize(store, entry));
      return null;
    }
    const classified = [];
    for (const entry of fresh.entries ?? []) {
      if (!['put', 'delete'].includes(entry.operation ?? 'put') || entry.operation === 'delete' && entry.afterRevision !== null) {
        throw new CoreError(422, 'corrupt_resource', 'The journal operation is not valid.');
      }
      if (entry.target && fresh.catalogs && !catalogAllows(entry.operation === 'delete' ? fresh.catalogs.before : fresh.catalogs.after, entry.target.project, entry.target.path)) refuseProject();
      const recordPath = materialize(store, entry);
      const current = await readRevisionBytes(store, recordPath);
      const revision = revisionOf(current);
      let state = 'conflict';
      if (revision === entry.afterRevision) state = 'applied';
      else if (revision === entry.beforeRevision) state = 'pending';
      classified.push({ entry, recordPath, revision, state });
    }
    const conflicts = classified.filter((item) => item.state === 'conflict').map((item) => ({
      resource: item.entry.resource,
      recordPath: item.recordPath,
      currentRevision: item.revision,
    }));
    if (conflicts.length > 0) {
      if (fresh.additionAcceptance) for (const item of classified.filter(item => item.state === 'applied')) {
        const before = item.entry.beforeBytesBase64;
        await applyJournalEntry(store, { ...item.entry, operation: before === null ? 'delete' : 'put', afterBytesBase64: before }, item.entry.target ?? item.recordPath);
      }
      for (const item of classified) store.hidden.delete(item.recordPath);
      const response = conflictReceiptBody(fresh, conflicts);
      const receipt = fresh.receipt ? { ...fresh.receipt, status: 409, response } : null;
      if (receipt) {
        const existing = await readReceipt(store, receipt.principalHash, receipt.key);
        if (!existing || existing.status !== 409) await writeReceipt(store, receipt);
      }
      const finished = {
        ...fresh,
        receipt: receipt ?? fresh.receipt,
        phase: 'conflict',
        conflicts,
        emitted: false,
        staged: false,
      };
      await writeJournal(store, file, finished);
      return finished.id;
    }
    for (const item of classified) {
      if (item.state === 'pending') {
        const destination = item.entry.target?.kind === 'project' ? item.entry.target : item.recordPath;
        await applyJournalEntry(store, item.entry, destination);
      } else if (item.entry.private && item.entry.operation !== 'delete') {
        await retryDurableOperation(() => protectLocalFile(item.recordPath, { store }));
      }
      store.hidden.delete(item.recordPath);
    }
    await stageJournal(store, fresh);
    if (fresh.receipt) {
      const existing = await readReceipt(store, fresh.receipt.principalHash, fresh.receipt.key);
      if (!existing) await writeReceipt(store, fresh.receipt);
    }
    const finished = { ...fresh, phase: 'committed', conflicts: [], emitted: true, staged: true };
    await writeJournal(store, file, finished);
    if (!fresh.emitted) {
      emit(store, fresh.events ?? []);
      if (fresh.sync) for (const event of fresh.events ?? []) store.changeBus?.emit(event);
    }
    return finished.id;
  });
}

async function stageJournal(store, journal) {
  if (!journal.sync) return [];
  const { openSync, stageTransaction } = await import('../sync/store.mjs');
  const sync = openSync({ store, paths: { mind: store.mindPath, localDirectory: store.localDirectory, machine: journal.sync.machine }, now: store.now, projects: store.projects });
  const entries = journal.entries.filter((entry) => !entry.private).map((entry) => ({
    target: entry.target ?? { kind: 'mind', path: safeRelative(path.relative(store.mindPath, entry.recordPath).replaceAll('\\', '/')) },
    bytes: entry.operation === 'delete' ? null : Buffer.from(entry.afterBytesBase64, 'base64'),
    deleted: entry.operation === 'delete',
    baseHash: entry.beforeRevision,
    id: uuidV8(['journal-change', journal.id, entry.resource, entry.afterRevision]),
  }));
  if (!entries.length) return [];
  return stageTransaction(sync, entries, { transactionId: journal.id, at: journal.sync.at,
    authorizedTargets: journal.entries.filter((entry) => entry.target).map((entry) => entry.target) });
}

export async function commitChange(context, prepared) {
  if (context.bus) context.store.changeBus = context.bus;
  if (context.watch) context.store.changeWatch = context.watch;
  const events = (prepared.events ?? []).map((event) => ({ ...event,
    source: { kind: context.principal?.audience === 'agent' ? 'mcp' : 'gui', id: context.paths.machine, unitId: context.principal?.unitId ?? 'root:master' },
  }));
  const result = await commitTransaction(context.store, { ...prepared, events,
    receipt: context.receipt ?? null,
    sync: { machine: context.paths.machine, at: new Date(context.now()).toISOString() },
  });
  const { noteSync } = await import('../sync/store.mjs');
  noteSync(context, 'pending');
  if (context.pulse) {
    const ids = prepared.entries.filter((entry) => !entry.private).map((entry) => uuidV8(['journal-change', prepared.id, entry.resource, revisionOf(entry.afterBytes)]));
    if ((await context.pulse.changed(ids))?.published === true) noteSync(context, 'published');
  }
  return result.body;
}

export async function prepareChangeUndo(context, { id, permission, resourceIds, entries, events }) {
  if (context.projects) bindProjects(context.store, context.projects);
  const directory = path.join(context.store.localDirectory, 'change-undo');
  await assertNoLinks(directory, { root: context.store.confineRoot });
  await mkdir(directory, { recursive: true });
  await retryDurableOperation(() => protectLocalFile(directory, { store: context.store }));
  const transactions = path.join(context.store.localDirectory, 'transactions');
  await mkdir(transactions, { recursive: true });
  await retryDurableOperation(() => protectLocalFile(transactions, { store: context.store }));
  const undoUntil = new Date(context.now() + 10000).toISOString();
  const record = { format: 'hivem1nd-change-undo-v1', id, permission, resourceIds, undoUntil, undone: false, // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    entries: entries.map((entry) => {
      // A record inside the M1ND stays a M1ND record even when a registered project folder contains the M1ND.
      const mindRecord = (item) => Boolean(context.store.mindPath) && isInside(context.store.mindPath, entry.recordPath) && isInside(item.localPath, context.store.mindPath);
      const project = entry.recordPath && !entry.private ? context.store.projects.find((item) => isInside(item.localPath, entry.recordPath) && !mindRecord(item)) : null;
      const target = entry.target ?? (project ? { kind: 'project', project: project.name, path: path.relative(project.localPath, entry.recordPath).replaceAll('\\', '/') } : null);
      return { resource: target ? `project:${target.project}:${target.path}` : entry.resource, recordPath: entry.recordPath, target,
        afterRevision: entry.operation === 'delete' ? null : revisionOf(entry.afterBytes), beforeBytesBase64: entry.beforeBytes?.toString('base64') ?? null, private: entry.private === true };
    }), events };
  return { undoUntil, entry: { resource: `change-undo:${id}`, recordPath: path.join(directory, `${id}.json`),
    beforeRevision: null, afterBytes: journalBytes(record), private: true } };
}

export function prepareReplaceUndo(context, id, resourceIds, entries) {
  const recordPath = path.join(context.store.localDirectory, 'replace-undo', `${id}.json`);
  const record = { format: 'hivem1nd-replace-undo-v1', id, resourceIds, undone: false, // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    entries: entries.map((entry) => ({ resource: entry.resource, recordPath: entry.recordPath, target: entry.target,
      afterRevision: revisionOf(entry.afterBytes), beforeBytesBase64: entry.beforeBytes?.toString('base64') ?? null })) };
  return { resource: `replace-undo:${id}`, recordPath, beforeRevision: null, afterBytes: journalBytes(record), private: true };
}

export async function readReplaceUndo(context, changeId) {
  if (!isUuid(changeId)) throw new CoreError(404, 'change_not_found', 'The replace operation does not exist.');
  const file = path.join(context.store.localDirectory, 'replace-undo', `${changeId}.json`);
  const bytes = await readBytes(context.store, file);
  if (!bytes) throw new CoreError(404, 'change_not_found', 'The replace operation does not exist.');
  const record = JSON.parse(bytes);
  if (record.format !== 'hivem1nd-replace-undo-v1' || record.id !== changeId || record.undone) { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    throw new CoreError(409, 'undo_conflict', 'The replace operation cannot be undone.');
  }
  const entries = [];
  for (const entry of record.entries) {
    const destination = resolveAuthorized(context.store, entry.target ?? entry.recordPath);
    const current = await readBytes(context.store, destination);
    if (revisionOf(current) !== entry.afterRevision) throw new CoreError(409, 'undo_conflict', 'A changed text or comments record prevents undo.');
    entries.push({ resource: entry.resource, recordPath: destination, target: entry.target, beforeRevision: entry.afterRevision,
      beforeBytes: current, afterBytes: entry.beforeBytesBase64 === null ? null : Buffer.from(entry.beforeBytesBase64, 'base64'),
      ...(entry.beforeBytesBase64 === null ? { operation: 'delete' } : {}) });
  }
  entries.push({ resource: `replace-undo:${changeId}`, recordPath: file, beforeRevision: revisionOf(bytes),
    afterBytes: journalBytes({ ...record, undone: true }), private: true });
  return { resourceIds: record.resourceIds, entries };
}

export async function undoChange(context, changeId) {
  if (!isUuid(changeId)) throw new CoreError(404, 'change_not_found', 'The change does not exist.');
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop can undo a change.');
  return withLocalChanges(context.store, async () => {
    const recordPath = path.join(context.store.localDirectory, 'change-undo', `${changeId}.json`);
    const bytes = await readBytes(context.store, recordPath);
    if (!bytes) throw new CoreError(404, 'change_not_found', 'The change does not exist.');
    const record = JSON.parse(bytes);
    if (record.format !== 'hivem1nd-change-undo-v1' || record.id !== changeId) throw new CoreError(409, 'undo_conflict', 'The undo record is not valid.'); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    if (context.principal.capabilities && !context.principal.capabilities.includes(record.permission)) throw new CoreError(403, 'forbidden', 'The originating change permission is required.');
    if (context.now() >= Date.parse(record.undoUntil)) throw new CoreError(410, 'undo_expired', 'The ten-second undo period ended.');
    if (record.undone) throw new CoreError(409, 'undo_conflict', 'The change was already undone.');
    const entries = [];
    for (const entry of record.entries) {
      const destination = entry.target ?? entry.recordPath;
      const current = await readBytes(context.store, resolveAuthorized(context.store, destination));
      if (revisionOf(current) !== entry.afterRevision) throw new CoreError(409, 'undo_conflict', 'A changed record prevents undo.');
      entries.push({ resource: entry.resource, recordPath: entry.recordPath, ...(entry.target ? { target: entry.target } : {}),
        beforeRevision: entry.afterRevision, operation: entry.beforeBytesBase64 === null ? 'delete' : 'put',
        beforeBytes: current, afterBytes: entry.beforeBytesBase64 === null ? null : Buffer.from(entry.beforeBytesBase64, 'base64'), private: entry.private === true });
    }
    const id = randomUUID();
    entries.push({ resource: `change-undo:${changeId}`, recordPath, beforeRevision: revisionOf(bytes),
      afterBytes: journalBytes({ ...record, undone: true, undoOf: id }), private: true });
    try {
      const result = await commitChange(context, { id, entries, events: record.events,
        response: { status: 200, body: { changeId: id, undoOf: changeId, resourceIds: record.resourceIds } } });
      if (record.events.some(event => event.name === 'cluster.changed')) {
        const { refreshClusterProjects } = await import('./settings.mjs');
        await refreshClusterProjects(context);
      }
      if (record.events.some(event => event.name === 'additions.changed')) {
        const { pruneAdditionDirectories } = await import('./additions.mjs');
        for (const entry of entries) if (entry.operation === 'delete' && entry.beforeBytes && /^user\/additions\/[a-f0-9-]{36}\.json$/.test(path.relative(context.paths.mind, entry.recordPath).replaceAll('\\', '/'))) await pruneAdditionDirectories(context, JSON.parse(entry.beforeBytes));
        const { refreshAdditionProjects } = await import('./service.mjs');
        await refreshAdditionProjects(context);
      }
      return result;
    } catch (error) {
      if (error?.code === 'revision_conflict' || error?.code === 'invalid_pack' && record.events.some(event => event.name === 'additions.changed')) throw new CoreError(409, 'undo_conflict', 'A changed record prevents undo.');
      throw error;
    }
  });
}

function conflictReceiptBody(journal, conflicts) {
  const requestId = journal.receipt?.requestId ?? journal.id;
  return {
    code: 'revision_conflict',
    message: 'The record changed since it was read.',
    requestId,
    operationId: journal.id,
    details: {
      currentRevision: conflicts[0]?.currentRevision ?? null,
      conflicts: conflicts.map((item) => ({
        resource: item.resource,
        requestId,
        operationId: journal.id,
        currentRevision: item.currentRevision,
      })),
    },
  };
}

export async function withReceipt(store, input, operation) {
  if (!isUuid(input?.key)) throw new CoreError(422, 'invalid_body', 'Idempotency-Key must be a UUID.');
  if (!isUuid(input.requestId)) throw new CoreError(422, 'invalid_body', 'The request id must be a UUID.');
  const principalHash = hashText(String(input.principal));
  const bodyHash = hashText(canonicalJson(input.body ?? null));
  if (receiptOperations.getStore() !== store && !holdsLocalChanges(store)) await pruneReceipts(store);
  return withLocks(store, [`receipt:${principalHash}:${input.key}`], async () => {
    await ensureRecovered(store);
    const existing = await readReceipt(store, principalHash, input.key);
    if (existing && Date.parse(existing.expiresAt) > store.now()) {
      if (existing.method !== input.method || existing.path !== input.path || existing.bodyHash !== bodyHash) {
        throw new CoreError(409, 'idempotency_conflict', 'This idempotency key was already used with a different request.');
      }
      return { status: existing.status, body: existing.response, id: existing.requestId, replayed: true, sync: existing.sync ?? 'local' };
    }
    const now = store.now();
    const receipt = {
      principalHash,
      key: input.key,
      method: input.method,
      path: input.path,
      bodyHash,
      requestId: input.requestId,
      eventCursor: input.eventCursor ?? null,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + RECEIPT_TTL_MS).toISOString(),
      ...(input.responseFields ? { responseFields: input.responseFields } : {}),
    };
    return receiptOperations.run(store, () => operation(receipt));
  });
}
