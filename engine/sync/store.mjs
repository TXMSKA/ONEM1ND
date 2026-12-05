import { unlink } from 'node:fs/promises';
import { listDurableDirectory, lstatDurableFile, readDurableFile, readRequiredDurableFile, removeDurableFile, retryDurableOperation } from '../relan/durable-files.mjs';
import path from 'node:path';
import { CoreError, canonicalJson, hashBytes, hashText, isUuid, uuidV8 } from '../service/identity.mjs';
import { resolveTarget } from '../service/paths.mjs';
import { atomicWrite, exclusiveRecord, readBytes, withLocalChanges, withLocks } from '../service/store.mjs';
import { MAX_AGGREGATE_BYTES, MAX_INDEX_ITEMS, compressObjectAsync, countLogicalMessages, decodeIncomingPack, decompressObject, isTemporaryName, normalizeTarget, resolveDecodedDependencies, sanitizeSessionRecord, sessionVerdict, validateChange } from './pack.mjs';

const LOCK = 'sync-stage';
const STAGED_READS = 32;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function openSync({ store, paths, now = () => Date.now(), projects = [] } = {}) {
  if (!store || !paths?.localDirectory || !paths?.mind || !paths?.machine) {
    throw new CoreError(500, 'internal_error', 'Sync needs a store and service paths.');
  }
  return { store, paths, now, projects, machine: paths.machine };
}

export function targetKey(target) {
  return hashText(canonicalJson(normalizeTarget(target)));
}

export async function eligibleTargets(sync) {
  const targets = [];
  await walkMind(sync, targets);
  for (const project of sync.projects) {
    if (!project?.localPath || project.eligible === false) continue;
    targets.push(...await projectTargets(sync, project));
  }
  const unique = new Map();
  for (const target of targets) unique.set(`${target.kind}\0${target.project ?? ''}\0${target.path}`, target);
  return [...unique.values()].sort((left, right) => targetKey(left).localeCompare(targetKey(right)));
}

export async function observeLocalChange(sync, target, options = {}) {
  return withLocalChanges(sync.store, () => withLocks(sync.store, [LOCK], () => observeUnlocked(sync, target, options)));
}

export async function stageTransaction(sync, entries, options = {}) {
  return withLocalChanges(sync.store, () => withLocks(sync.store, [LOCK], () => stageUnlocked(sync, entries, options)));
}

export async function stageCommittedGroup(sync, group) {
  return withLocalChanges(sync.store, () => withLocks(sync.store, [LOCK], async () => {
    if (!sync.domain || !isUuid(group?.transactionId) || !Array.isArray(group.entries) || group.entries.length === 0) {
      throw new CoreError(422, 'invalid_body', 'A committed transaction is not valid.');
    }
    if (group.entries.length > MAX_INDEX_ITEMS) throw new CoreError(413, 'pack_too_large', 'The transaction lists too many changes.');
    const at = requireTime(group.at);
    if (!Number.isFinite(Date.parse(at)) || new Date(at).toISOString() !== at) throw new CoreError(422, 'invalid_body', 'The change time must be UTC.');
    const source = [];
    const ids = new Set();
    for (const entry of group.entries) {
      if (!isUuid(entry?.id) || ids.has(entry.id) || !['put', 'delete'].includes(entry.operation)
        || entry.operation === 'delete' && entry.bytes != null
        || entry.operation === 'put' && !(entry.bytes instanceof Uint8Array) && typeof entry.bytes !== 'string') {
        throw new CoreError(422, 'invalid_body', 'A committed change is not valid.');
      }
      ids.add(entry.id);
      source.push({ id: entry.id, target: entry.target, operation: entry.operation,
        hash: entry.operation === 'delete' ? null : hashBytes(Buffer.from(entry.bytes)),
        baseHash: entry.baseHash ?? null, messageId: entry.messageId ?? null });
    }
    const sourceHash = hashText(canonicalJson({ transactionId: group.transactionId, at, entries: source.sort((left, right) => left.id.localeCompare(right.id)) }));
    const known = await listCommittedGroups(sync);
    const existing = known.find(item => item.id === group.transactionId);
    if (existing) {
      if (existing.sourceHash !== sourceHash) throw new CoreError(409, 'revision_conflict', 'The committed transaction changed.');
      return existing.changes;
    }
    if (known.some(item => item.changeIds.some(id => ids.has(id)))) {
      throw new CoreError(409, 'revision_conflict', 'A committed change id is already in use.');
    }
    const prepared = [];
    for (const entry of group.entries) {
      if (await sync.domain.validate(entry) === false) throw new CoreError(422, 'invalid_schema', 'The domain rejected a committed change.');
      const approved = await sync.domain.serialize(entry);
      if (!approved || typeof approved !== 'object') throw new CoreError(422, 'invalid_schema', 'The domain serialization is not valid.');
      const target = normalizeTarget({ kind: 'opaque', namespace: sync.namespace, identity: approved.target });
      const deleted = entry.operation === 'delete';
      if (deleted && approved.bytes != null || !deleted && approved.bytes == null) {
        throw new CoreError(422, 'invalid_schema', 'The domain serialization has an invalid body.');
      }
      if (!deleted && !(approved.bytes instanceof Uint8Array) && typeof approved.bytes !== 'string') {
        throw new CoreError(422, 'invalid_schema', 'The domain serialization has an invalid body.');
      }
      const raw = deleted ? null : Buffer.from(approved.bytes);
      const change = validateChange({
        format: 'hivem1nd-change-v1', id: entry.id, machine: sync.machine, at, target,
        operation: entry.operation, hash: raw === null ? null : hashBytes(raw), size: raw?.length ?? 0,
        baseHash: approved.baseHash ?? null, messageId: approved.messageId ?? null, transactionId: group.transactionId,
      }, sync.machine);
      if (await sync.domain.validate({ id: change.id, target: target.identity, operation: change.operation,
        bytes: raw, baseHash: change.baseHash, messageId: change.messageId }) === false) {
        throw new CoreError(422, 'invalid_schema', 'The domain rejected a serialized change.');
      }
      prepared.push({ change, raw });
    }
    const objects = new Map(prepared.filter(item => item.raw !== null).map(item => [item.change.hash, item.raw]));
    if ([...objects.values()].reduce((bytes, raw) => bytes + raw.length, 0) > MAX_AGGREGATE_BYTES) {
      throw new CoreError(413, 'pack_too_large', 'The transaction expands past 64 MB.');
    }
    if (countLogicalMessages({ changes: prepared.map(item => item.change), objects }) > 60) {
      throw new CoreError(413, 'pack_too_large', 'The transaction exceeds the logical message limit.');
    }
    // Only this manifest makes the group visible; interruption during object writes exposes no partial transaction.
    for (const item of prepared) if (item.raw !== null) await publishObject(sync, item.change.hash, item.raw);
    const changes = prepared.map(item => item.change);
    const record = { id: group.transactionId, at, changeIds: changes.map(item => item.id), changes, sourceHash, phase: 'staged', ackScope: null };
    await atomicWrite(sync.store, transactionPath(sync, group.transactionId), Buffer.from(`${canonicalJson(record)}\n`, 'utf8'));
    return changes;
  }));
}

export async function listCommittedGroups(sync) {
  const directory = path.join(sync.paths.localDirectory, 'staging', 'transactions');
  const names = await listDurableDirectory(directory);
  const groups = [];
  const ids = new Set();
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || !isUuid(name.slice(0, -5))) continue;
    const group = await readJson(sync, path.join(directory, name));
    if (!group || group.id !== name.slice(0, -5) || !['staged', 'published'].includes(group.phase)
      || !Array.isArray(group.changes) || group.changes.length === 0 || !Array.isArray(group.changeIds)
      || group.changeIds.length !== group.changes.length || typeof group.sourceHash !== 'string'
      || !/^[a-f0-9]{64}$/.test(group.sourceHash)) {
      throw new CoreError(422, 'corrupt_resource', 'The committed transaction manifest is not valid.');
    }
    requireTime(group.at);
    group.changes = group.changes.map(change => validateChange(change, sync.machine));
    for (let index = 0; index < group.changes.length; index += 1) {
      const change = group.changes[index];
      if (change.id !== group.changeIds[index] || change.transactionId !== group.id || change.at !== group.at
        || change.target.kind !== 'opaque' || change.target.namespace !== sync.namespace || ids.has(change.id)) {
        throw new CoreError(422, 'corrupt_resource', 'The committed transaction membership is not valid.');
      }
      ids.add(change.id);
    }
    groups.push(group);
  }
  return groups;
}

export async function settleAppliedMarker(sync, target) {
  return withLocalChanges(sync.store, () => withLocks(sync.store, [LOCK], async () => {
    const normalized = await prepareTarget(sync, target);
    const key = targetKey(normalized);
    return settleMarkerUnlocked(sync, normalized, key);
  }));
}

// A watcher keeps this snapshot only within its withLocalChanges callback. Writers
// share that barrier; publication can acknowledge staged records without changing
// their bytes or versions. Newly observed changes are added before the next file.
export async function observationSnapshot(sync) {
  const versions = (await readVersions(sync)).targets;
  const directory = path.join(sync.paths.localDirectory, 'staging', 'applied');
  const names = await listDurableDirectory(directory);
  const markers = new Set(names.filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => name.slice(0, -5)));
  let pending = null;
  return {
    markers,
    note(changes) {
      for (const change of changes) {
        const key = targetKey(change.target);
        versions[key] = { hash: change.hash, deleted: change.operation === 'delete', at: change.at, machine: change.machine, id: change.id };
        if (pending) {
          const entries = pending.get(key) ?? [];
          entries.push(change);
          pending.set(key, entries);
        }
      }
    },
    async unchanged(target, bytes, deleted = false) {
      const key = targetKey(target);
      if (markers.has(key)) return false;
      let source = bytes;
      if (!deleted && target.kind === 'mind' && target.path.startsWith('user/relay/sessions/')) {
        source = sanitizeSessionRecord(bytes);
        if (!source) return true;
      }
      const hash = deleted ? null : hashBytes(source);
      const current = versions[key];
      if (current && current.deleted === deleted && current.hash === hash) return true;
      if (current && !current.retainedLocalId) return false;
      if (!pending) {
        pending = new Map();
        for (const change of await stagedChanges(sync)) {
          const target = targetKey(change.target);
          const entries = pending.get(target) ?? [];
          entries.push(change);
          pending.set(target, entries);
        }
      }
      return pendingMatch(pending.get(key) ?? [], current, key, hash, deleted) !== null;
    },
  };
}

async function completedMarker(sync, key) {
  const stored = await readJson(sync, markerPath(sync, key));
  if (!stored) return null;
  const marker = await completeMarker(sync, key, stored);
  const winner = (await readVersions(sync)).targets[key];
  if (!winner || winner.hash !== (marker.hash ?? null) || winner.at !== marker.at
    || winner.machine !== marker.machine || winner.deleted !== (marker.deleted === true)) return null;
  return { marker, winner };
}

function retainedEdit(marker) {
  const pending = marker.pendingLocal;
  if (pending == null) return null;
  const validTime = typeof pending.at === 'string' && TIME.test(pending.at) && Number.isFinite(Date.parse(pending.at))
    && new Date(pending.at).toISOString() === pending.at;
  const bytes = pending.deleted === false && typeof pending.bytes === 'string' ? Buffer.from(pending.bytes, 'base64') : null;
  const validBody = pending.deleted === true ? pending.hash === null && pending.bytes == null
    : bytes !== null && bytes.toString('base64') === pending.bytes && hashBytes(bytes) === pending.hash;
  if (!validTime || !validBody) throw new CoreError(422, 'corrupt_resource', 'The retained local edit is not valid.');
  return { hash: pending.hash, at: pending.at, deleted: pending.deleted, bytes };
}

async function settleMarkerUnlocked(sync, target, key) {
  const completed = await completedMarker(sync, key);
  if (!completed) return { settled: false };
  const { marker, winner } = completed;
  const pending = retainedEdit(marker);
  let change = null;
  if (pending && pending.hash !== marker.hash) {
    const matches = item => item?.hash === pending.hash && item.at === pending.at
      && item.operation === (pending.deleted ? 'delete' : 'put') && targetKey(item.target) === key;
    const candidate = (await stagedChanges(sync)).find(matches);
    if (isUuid(candidate?.id)) {
      const staged = await readJson(sync, changePath(sync, candidate.id));
      if (staged?.id === candidate.id && matches(staged)) change = staged;
    }
    if (!change) {
      [change] = await stageUnlocked(sync, [{
        target,
        bytes: pending.bytes,
        deleted: pending.deleted,
        at: pending.at,
        baseHash: marker.deleted === true ? null : marker.hash,
      }], {}, winner);
    } else {
      if (!pending.deleted) await readObject(sync, pending.hash);
      await writeVersion(sync, key, { ...winner, retainedLocalId: change.id });
    }
  }
  await removeFile(sync, markerPath(sync, key));
  return { settled: true, winner, change };
}

const SYNC_RANK = { local: 0, pending: 1, published: 2 };

export function noteSync(context, state) {
  if (!context || !Object.hasOwn(SYNC_RANK, state)) return;
  if ((SYNC_RANK[context.syncOutcome] ?? -1) < SYNC_RANK[state]) context.syncOutcome = state;
}

export async function recordSyncFailure(sync, error) {
  const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(error.code) ? error.code : 'sync_failed';
  const record = {
    format: 'hivem1nd-sync-failure-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    phase: 'publication',
    code,
    message: 'Sync failed.',
    retryAt: typeof error?.retryAt === 'string' && TIME.test(error.retryAt) ? error.retryAt : null,
    at: timestamp(sync.now()),
  };
  await atomicWrite(sync.store, failurePath(sync), Buffer.from(`${canonicalJson(record)}\n`, 'utf8'));
  return record;
}

export async function clearSyncFailure(sync) {
  await removeDurableFile(failurePath(sync), { store: sync.store });
}

export async function readSyncFailure(sync) {
  const bytes = await readBytes(sync.store, failurePath(sync));
  if (!bytes) {
    const issues = await readJson(sync, publicationIssuesPath(sync));
    return issues?.revisionConflicts?.length ? { code: 'revision_conflict', message: 'A staged change differs from its published revision.', retryAt: null } : null;
  }
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed?.format !== 'hivem1nd-sync-failure-v1' || typeof parsed.code !== 'string') return null; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    return { code: parsed.code, message: 'Sync failed.', retryAt: parsed.retryAt ?? null };
  } catch {
    return null;
  }
}

function failurePath(sync) {
  return path.join(sync.paths.localDirectory, 'outgoing', 'failure.json');
}

export function publicationIssuesPath(sync) {
  return path.join(sync.paths.localDirectory, 'outgoing', 'issues.json');
}

export async function recordInboundFailure(sync, error) {
  const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(error.code) ? error.code : 'sync_failed';
  const record = {
    format: 'hivem1nd-sync-failure-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    phase: 'receipt',
    code,
    message: safeFailureMessage(error?.message),
    retryAt: typeof error?.retryAt === 'string' && TIME.test(error.retryAt) ? error.retryAt : null,
    at: timestamp(sync.now()),
  };
  await atomicWrite(sync.store, inboundFailurePath(sync), Buffer.from(`${canonicalJson(record)}\n`, 'utf8'));
  return record;
}

export async function clearInboundFailure(sync) {
  await removeDurableFile(inboundFailurePath(sync), { store: sync.store });
}

export async function readInboundFailure(sync) {
  const bytes = await readBytes(sync.store, inboundFailurePath(sync));
  if (!bytes) return null;
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed?.format !== 'hivem1nd-sync-failure-v1' || parsed.phase !== 'receipt' || typeof parsed.code !== 'string') return null; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    return {
      code: parsed.code,
      message: safeFailureMessage(parsed.message),
      retryAt: typeof parsed.retryAt === 'string' && TIME.test(parsed.retryAt) ? parsed.retryAt : null,
      phase: 'receipt',
    };
  } catch {
    return null;
  }
}

function inboundFailurePath(sync) {
  return path.join(sync.paths.localDirectory, 'received', 'failure.json');
}

function safeFailureMessage(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 200 || /[\\/\r\n]/.test(value)) return 'Sync failed.';
  return value;
}

export async function stageBaselines(sync, at = timestamp(sync.now())) {
  const staged = [];
  for (const target of await eligibleTargets(sync)) {
    const located = await resolveTarget(sync.paths, target, { projects: sync.projects });
    const bytes = await readBytes(sync.store, located.absolute);
    if (!bytes) continue;
    const result = await observeLocalChange(sync, target, { bytes, at });
    if (result.staged) staged.push(result.change);
  }
  return staged;
}

export async function readObject(sync, hash) {
  return (await readStagedObject(sync, hash)).raw;
}

// A staged object is kept compressed in the form a pack carries, so a caller that builds a pack takes both the bytes
// and their compressed form and compresses nothing again.
export async function readStagedObject(sync, hash) {
  if (!/^[0-9a-f]{64}$/.test(hash ?? '')) throw new CoreError(422, 'invalid_pack', 'The object hash is not valid.');
  const compressed = await readBytes(sync.store, objectPath(sync, hash));
  if (!compressed) throw new CoreError(404, 'not_found', 'The staged object does not exist.');
  const raw = decompressObject(compressed, 16000000);
  if (hashBytes(raw) !== hash) throw new CoreError(422, 'corrupt_resource', 'The staged object does not match its hash.');
  return { raw, compressed };
}

export async function ackPublished(sync, ids, publishedChanges = null) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new CoreError(422, 'invalid_body', 'Published ids must be a list.');
  return withLocks(sync.store, [LOCK], async () => {
    if (sync.domain) {
      const selected = new Set(ids);
      const groups = (await listCommittedGroups(sync)).filter(group => group.changeIds.some(id => selected.has(id)));
      if (groups.some(group => group.changeIds.some(id => !selected.has(id)))
        || groups.reduce((count, group) => count + group.changeIds.length, 0) !== selected.size) {
        throw new CoreError(422, 'invalid_body', 'A committed transaction must be acknowledged in full.');
      }
      for (const group of groups) {
        if (group.phase === 'published') continue;
        await atomicWrite(sync.store, transactionPath(sync, group.id), Buffer.from(`${canonicalJson({ ...group, phase: 'published', ackScope: sync.ackScope ?? 'filesystem' })}\n`, 'utf8'));
      }
      return { acked: [...selected] };
    }
    if (publishedChanges !== null && !Array.isArray(publishedChanges)) {
      throw new CoreError(422, 'invalid_body', 'Published changes must be a list.');
    }
    const published = publishedChanges === null ? null : new Map(publishedChanges.map(change => {
      const normalized = validateChange(change, sync.machine);
      return [normalized.id, canonicalJson(normalized)];
    }));
    if (published && ids.some(id => !published.has(id))) {
      throw new CoreError(422, 'invalid_body', 'A published change is missing from the acknowledgment.');
    }
    const acked = [];
    for (const id of ids) {
      const source = changePath(sync, id);
      const destination = ackedPath(sync, id);
      const bytes = await readBytes(sync.store, source);
      if (!bytes) {
        const done = acknowledgedChange(sync, id, await readBytes(sync.store, destination));
        if (done && (!published || published.get(id) === canonicalJson(done))) acked.push(id);
        continue;
      }
      if (published && published.get(id) !== canonicalJson(acknowledgedChange(sync, id, bytes))) {
        sync.stagedCache?.delete(`${id}.json`);
        throw new CoreError(409, 'revision_conflict', 'The staged change differs from the published change.', { id });
      }
      await exclusiveRecord(sync.store, destination, bytes).catch(async (error) => {
        if (error?.code !== 'EEXIST') throw error;
        const existing = await readBytes(sync.store, destination);
        if (!existing || !existing.equals(bytes)) {
          sync.stagedCache?.delete(`${id}.json`);
          throw new CoreError(409, 'revision_conflict', 'The published change does not match the staged bytes.', { id });
        }
      });
      // ACK: Archive and remove only the staged revision included in the committed pack, even on retry.
      if (!await removeSyncRevision(sync, source, hashBytes(bytes))) {
        sync.stagedCache?.delete(`${id}.json`);
        throw new CoreError(409, 'revision_conflict', 'The staged change differs from the archived revision.', { id });
      }
      acked.push(id);
    }
    return { acked };
  });
}

export function removeSyncRevision(sync, file, priorHash) {
  return retryDurableOperation(async () => {
    // libuv's Windows exclusive-sharing flag prevents replacement through the hash check.
    const matches = await readDurableFile(file, { store: sync.store, flags: process.platform === 'win32' ? 0x10000000 : undefined, validate(info) {
      if (!info.isFile()) throw new CoreError(422, 'unsafe_path', 'The revision must be a regular file.');
    }, read: async handle => hashBytes(await handle.readFile()) === priorHash });
    if (matches === null) return true;
    if (!matches) return false;
    await unlink(file);
    return true;
  });
}

function acknowledgedChange(sync, id, bytes) {
  if (!bytes?.length) return null;
  try {
    const change = validateChange(JSON.parse(bytes.toString('utf8')), sync.machine);
    return change.id === id ? change : null;
  } catch {
    return null;
  }
}

export async function listStaged(sync) {
  if (sync.domain) return (await listCommittedGroups(sync)).filter(group => group.phase === 'staged').flatMap(group => group.changes);
  return stagedChanges(sync);
}

export async function resolveIncoming(sync, packBytes, provider, decoded = null) {
  const result = await resolveDecodedDependencies(decoded ?? await decodeIncomingPack(packBytes, provider), provider);
  if (result.status !== 'pending' && !sync.domain) {
    const { validatePlanRunBundle } = await import('../service/runs.mjs');
    await validatePlanRunBundle(sync, result.decoded.changes.map(change => ({ target: change.target, bytes: result.objects.get(change.hash), deleted: change.operation === 'delete' })), result.decoded.header.machine);
    const { validateClusterBundle } = await import('../service/clusters.mjs');
    await validateClusterBundle(sync, result.decoded.changes.map(change => ({ target: change.target, bytes: result.objects.get(change.hash), deleted: change.operation === 'delete' })));
    const { validateSettingsSyncRecord } = await import('../service/settings.mjs');
    const incoming = new Map(result.decoded.changes.filter(change => change.operation === 'put').map(change => [change.target.path, result.objects.get(change.hash)]));
    for (const change of result.decoded.changes) {
      if (change.target.kind !== 'mind') continue;
      await validateSettingsSyncRecord(sync, change.target, change.operation === 'put' ? result.objects.get(change.hash) : null, result.decoded.header.machine, incoming);
    }
  }
  const file = pendingPath(sync, result.decoded.header.machine, result.decoded.header.sequence);
  if (result.status !== 'pending') {
    await removeFile(sync, file);
    return result;
  }
  const existing = await readBytes(sync.store, file);
  let firstSeenAt = timestamp(sync.now());
  if (existing) {
    try {
      const parsed = JSON.parse(existing.toString('utf8'));
      if (typeof parsed.firstSeenAt === 'string' && TIME.test(parsed.firstSeenAt)) firstSeenAt = parsed.firstSeenAt;
    } catch {
      firstSeenAt = timestamp(sync.now());
    }
  }
  const record = { packHash: result.packHash, dependencies: result.missing, firstSeenAt };
  await atomicWrite(sync.store, file, Buffer.from(`${canonicalJson(record)}\n`, 'utf8'));
  return result;
}

async function observeUnlocked(sync, target, options) {
  const normalized = await prepareTarget(sync, target);
  const key = targetKey(normalized);
  const at = options.at ? requireTime(options.at) : timestamp(sync.now());
  const deleted = options.deleted === true;
  let source = options.bytes;
  if (!deleted && normalized.kind === 'mind' && normalized.path.startsWith('user/relay/sessions/')) {
    const clean = sanitizeSessionRecord(source);
    if (!clean) return { staged: false, excluded: true };
    source = clean;
  }
  if (!deleted && source == null) throw new CoreError(422, 'invalid_body', 'A change needs its bytes.');
  if (normalized.kind === 'mind' && /^user\/(?:machines\/[^/]+\/settings\.json|relay\/settings-(?:requests|results)\/)/.test(normalized.path)) {
    const { validateSettingsSyncRecord } = await import('../service/settings.mjs');
    await validateSettingsSyncRecord(sync, normalized, deleted ? null : source, options.applied === true ? options.machine ?? sync.machine : sync.machine);
  }
  const nextHash = deleted ? null : hashBytes(Buffer.isBuffer(source) ? source : Buffer.from(source));
  if (options.stage === false) {
    const marker = await readJson(sync, markerPath(sync, key));
    if (marker) {
      const matches = marker.deleted === true ? deleted : marker.hash === nextHash;
      return { staged: false, changed: false, applied: matches, held: !matches };
    }
    const current = (await readVersions(sync)).targets[key] ?? null;
    if (current && current.deleted === deleted && current.hash === nextHash) return { staged: false, changed: false };
    const pending = !current || current.retainedLocalId ? pendingMatch(await stagedChanges(sync), current, key, nextHash, deleted) : null;
    return { staged: false, changed: !pending };
  }
  if (options.applied === true) {
    const id = typeof options.id === 'string' ? options.id : uuidV8(['applied', sync.machine, key, nextHash ?? 'deleted', at]);
    const machine = typeof options.machine === 'string' ? options.machine : sync.machine;
    await atomicWrite(sync.store, markerPath(sync, key), Buffer.from(`${canonicalJson({ hash: nextHash, at, machine, id, deleted })}\n`, 'utf8'));
    return { staged: false, applied: true };
  }
  const storedMarker = await readJson(sync, markerPath(sync, key));
  if (storedMarker) {
    const marker = await completeMarker(sync, key, storedMarker);
    const matches = marker.deleted === true ? deleted : marker.hash === nextHash;
    if (!matches) {
      const pendingLocal = deleted
        ? { hash: null, deleted: true, at }
        : { hash: nextHash, deleted: false, at, bytes: Buffer.from(source).toString('base64') };
      await atomicWrite(sync.store, markerPath(sync, key), Buffer.from(`${canonicalJson(markerBody(marker, { pendingLocal }))}\n`, 'utf8'));
      return { staged: false, held: true };
    }
    if (typeof marker.machine !== 'string' || !marker.machine) return { staged: false, quarantined: true };
    await writeVersion(sync, key, {
      hash: marker.hash,
      at: marker.at,
      machine: marker.machine,
      id: marker.id,
      deleted: marker.deleted === true,
    });
    const { change } = await settleMarkerUnlocked(sync, normalized, key);
    if (change) return { staged: true, cleared: true, change };
    return { staged: false, cleared: true };
  }
  const current = (await readVersions(sync)).targets[key] ?? null;
  if (current && current.deleted === deleted && current.hash === nextHash) return { staged: false, unchanged: true };
  const pending = !current || current.retainedLocalId ? pendingMatch(await stagedChanges(sync), current, key, nextHash, deleted) : null;
  if (pending) return { staged: false, unchanged: true, change: pending };
  const [change] = await stageUnlocked(sync, [{
    target: normalized,
    bytes: source,
    deleted,
    at,
    id: options.id,
    baseHash: current && !current.deleted ? current.hash : null,
    messageId: options.messageId ?? null,
  }]);
  return { staged: true, change };
}

function pendingMatch(changes, current, key, hash, deleted) {
  return changes.find(change => (!current || change.id === current.retainedLocalId)
    && targetKey(change.target) === key && change.hash === hash
    && change.operation === (deleted ? 'delete' : 'put')) ?? null;
}

async function stageUnlocked(sync, entries, options = {}, retainedVersion = null) {
  if (!Array.isArray(entries) || entries.length === 0) throw new CoreError(422, 'invalid_body', 'A transaction needs at least one change.');
  const transactionId = options.transactionId ?? null;
  if (transactionId !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(transactionId)) {
    throw new CoreError(422, 'invalid_body', 'The transaction id must be a UUID.');
  }
  const atDefault = options.at ? requireTime(options.at) : timestamp(sync.now());
  const { validatePlanRunBundle } = await import('../service/runs.mjs');
  await validatePlanRunBundle(sync, entries, sync.machine);
  if (entries.some(entry => entry.target.kind === 'mind' && /^user\/(?:additions|features|knowledge)\//.test(entry.target.path))) {
    const { validateAdditionBundle } = await import('../service/additions.mjs');
    await validateAdditionBundle(sync, entries, sync.machine);
  }
  const { validateClusterBundle } = await import('../service/clusters.mjs');
  await validateClusterBundle(sync, entries);
  const prepared = [];
  for (const entry of entries) {
    const normalized = await prepareTarget(sync, entry.target, options.authorizedTargets);
    const deleted = entry.deleted === true;
    const raw = deleted ? null : Buffer.isBuffer(entry.bytes) ? entry.bytes : Buffer.from(entry.bytes ?? '');
    if (!deleted && entry.bytes == null) throw new CoreError(422, 'invalid_body', 'A change needs its bytes.');
    if (normalized.kind === 'mind' && /^user\/(?:machines\/[^/]+\/settings\.json|relay\/settings-(?:requests|results)\/)/.test(normalized.path)) {
      const { validateSettingsSyncRecord } = await import('../service/settings.mjs');
      const incoming = new Map(entries.filter(item => item.target.kind === 'mind' && !item.deleted).map(item => [item.target.path, item.bytes]));
      await validateSettingsSyncRecord(sync, normalized, raw, sync.machine, incoming);
    }
    const at = entry.at ? requireTime(entry.at) : atDefault;
    const hash = raw ? hashBytes(raw) : null;
    const id = entry.id ?? uuidV8(['change', sync.machine, canonicalJson(normalized), deleted ? 'delete' : 'put', hash ?? 'deleted', at]);
    const change = validateChange({
      format: 'hivem1nd-change-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      id,
      machine: sync.machine,
      at,
      target: normalized,
      operation: deleted ? 'delete' : 'put',
      hash,
      size: raw ? raw.length : 0,
      baseHash: entry.baseHash ?? null,
      messageId: entry.messageId ?? null,
      transactionId,
    }, sync.machine);
    prepared.push({ change, raw });
  }
  const settledKeys = [];
  for (const item of prepared) {
    const key = targetKey(item.change.target);
    const completed = await completedMarker(sync, key);
    if (!completed) continue;
    const pending = retainedEdit(completed.marker);
    const replacesPending = pending && prepared.some(entry => targetKey(entry.change.target) === key && entry.change.hash === pending.hash
      && entry.change.operation === (pending.deleted === true ? 'delete' : 'put'));
    if (pending && pending.hash !== completed.marker.hash && !replacesPending) {
      await settleMarkerUnlocked(sync, item.change.target, key);
    } else settledKeys.push(key);
  }
  for (const item of prepared) {
    if (!item.raw) continue;
    await publishObject(sync, item.change.hash, item.raw);
  }
  for (const item of prepared) await publishChange(sync, item.change);
  if (transactionId) {
    const record = { id: transactionId, changeIds: prepared.map((item) => item.change.id) };
    const file = path.join(sync.paths.localDirectory, 'staging', 'transactions', `${transactionId}.json`);
    const bytes = Buffer.from(`${canonicalJson(record)}\n`, 'utf8');
    try { await exclusiveRecord(sync.store, file, bytes); }
    catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const existing = await readBytes(sync.store, file);
      if (!existing?.equals(bytes)) throw new CoreError(409, 'revision_conflict', 'The staged transaction changed.');
    }
  }
  const versions = await readVersions(sync);
  for (const item of prepared) {
    versions.targets[targetKey(item.change.target)] = retainedVersion ? { ...retainedVersion, retainedLocalId: item.change.id } : {
      hash: item.change.hash,
      at: item.change.at,
      machine: item.change.machine,
      id: item.change.id,
      deleted: item.change.operation === 'delete',
    };
  }
  await saveVersions(sync, versions);
  // A marker goes only after the version that replaces it is on disk.
  if (settledKeys.length) await flushVersions(sync);
  for (const key of settledKeys) await removeFile(sync, markerPath(sync, key));
  if (!retainedVersion) noteOwnStaged(sync, prepared.map((item) => item.change));
  return prepared.map((item) => item.change);
}

// The M1ND files this service staged itself, with the bytes it staged (package F6b). The file watcher reads it to tell the
// events of its own writes from everyone else's: a file that still holds what was staged here is nothing new for a pass.
const OWN_STAGED_LIMIT = 4096;
function ownKey(file) {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function noteOwnStaged(sync, changes) {
  const store = sync.store;
  if (!store || typeof store !== 'object') return;
  const own = store.ownStaged ??= { files: new Map(), folders: new Set() };
  for (const change of changes) {
    if (change.target?.kind !== 'mind') continue;
    const file = ownKey(path.join(sync.paths.mind, ...change.target.path.split('/')));
    own.files.delete(file);
    own.files.set(file, { key: targetKey(change.target), target: change.target, hash: change.hash ?? null });
    own.folders.add(path.dirname(file));
  }
  while (own.files.size > OWN_STAGED_LIMIT) own.files.delete(own.files.keys().next().value);
  if (own.folders.size > OWN_STAGED_LIMIT) own.folders.clear();
}

// What this service last staged for the M1ND file at `file`, or null.
export function ownStagedWrite(store, file) {
  return store?.ownStaged?.files.get(ownKey(file)) ?? null;
}

// Whether this service staged a file directly inside the folder `directory`.
export function ownStagedFolder(store, directory) {
  return store?.ownStaged?.folders.has(ownKey(directory)) === true;
}

async function publishObject(sync, hash, raw) {
  const compressed = await compressObjectAsync(raw);
  if (sync.domain) {
    // A crash cannot leave a truncated final object that prevents retrying its committed outbox group.
    await atomicWrite(sync.store, objectPath(sync, hash), compressed);
    return;
  }
  try {
    await exclusiveRecord(sync.store, objectPath(sync, hash), compressed);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const existing = await readBytes(sync.store, objectPath(sync, hash));
    if (!existing) throw error;
    const decoded = decompressObject(existing, raw.length === 0 ? 1 : raw.length);
    if (!decoded.equals(raw)) throw new CoreError(422, 'corrupt_resource', 'The staged object does not match its hash.');
  }
}

async function publishChange(sync, change) {
  const bytes = Buffer.from(`${canonicalJson(change)}\n`, 'utf8');
  try {
    await exclusiveRecord(sync.store, changePath(sync, change.id), bytes);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const existing = await readBytes(sync.store, changePath(sync, change.id));
    if (!existing || !existing.equals(bytes)) throw new CoreError(409, 'revision_conflict', 'The staged change already exists with different bytes.');
  }
}

async function prepareTarget(sync, target, authorizedTargets = []) {
  const normalized = normalizeTarget(target);
  if (normalized.kind === 'project') {
    const project = sync.projects.find((item) => item.name === normalized.project && item.localPath && item.eligible !== false);
    if (!project) throw new CoreError(409, 'project_unavailable', 'The project is not registered on this device.');
    const allowed = await projectPathSet(project, { mind: sync.paths.mind });
    if (!allowed.has(normalized.path) && !authorizedTargets.some((item) => item.kind === 'project' && item.project === normalized.project && item.path === normalized.path)) throw new CoreError(422, 'invalid_pack', 'The target is not an eligible record.');
  }
  await resolveTarget(sync.paths, normalized, { projects: sync.projects });
  return normalized;
}

async function walkMind(sync, targets) {
  const { additionSyncEligible } = await import('../service/additions.mjs');
  const memo = { records: null };
  await walkDirectory(sync.paths.mind, '', async (relative, absolute) => {
    if (!relative.startsWith('user/')) return;
    const settingsOwner = /^user\/(?:machines\/([^/]+)\/settings\.json|relay\/settings-(?:requests|results)\/([^/]+)\/)/.exec(relative);
    if (settingsOwner && (settingsOwner[1] ?? settingsOwner[2]) !== sync.machine) return;
    if (isInside(sync.paths.origin, absolute) || isInside(sync.paths.localDirectory, absolute) || isInside(sync.paths.staging, absolute)) return;
    if (!await additionSyncEligible(sync, relative, memo)) return;
    if (relative.startsWith('user/relay/sessions/')) {
      const bytes = await readDurableFile(absolute, { regularOnly: true });
      if (bytes === null || sessionVerdict(bytes) === 'excluded') return;
    }
    try {
      targets.push(normalizeTarget({ kind: 'mind', path: relative }));
    } catch {
      return;
    }
  });
}

async function walkDirectory(root, relative, visit) {
  const entries = await listDurableDirectory(path.join(root, ...relative.split('/').filter(Boolean)), { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const next = relative ? `${relative}/${entry.name}` : entry.name;
    const full = path.join(root, ...next.split('/'));
    if (entry.isDirectory()) {
      const stats = await lstatDurableFile(full);
      if (!stats || stats.isSymbolicLink()) continue;
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      if (next === 'user/relay/leases' || next === 'user/relay/credentials' || next === 'user/relay/endpoints') continue;
      await walkDirectory(root, next, visit);
      continue;
    }
    if (!entry.isFile()) continue;
    await visit(next, full);
  }
}

async function projectTargets(sync, project) {
  const allowed = await projectPathSet(project, { mind: sync.paths.mind });
  const targets = [];
  for (const relative of allowed) {
    const absolute = path.resolve(project.localPath, ...relative.split('/'));
    if (isInside(sync.paths.origin, absolute) || isInside(sync.paths.localDirectory, absolute)) continue;
    if (!(await isRegular(absolute))) continue;
    targets.push({ kind: 'project', project: project.name, path: relative });
  }
  return targets;
}

export async function projectPathSet(project, options = {}) {
  const allowed = new Set();
  const add = (relative) => {
    try {
      allowed.add(normalizeTarget({ kind: 'project', project: project.name, path: relative }).path);
    } catch {
      return;
    }
  };
  const resources = await readCatalog(options.mind, project.name);
  add('docs/flows/library.json');
  if (Array.isArray(options.resources)) {
    for (const resource of options.resources) {
      if (resource?.project === project.name) resources.push(resource);
    }
  }
  for (const resource of resources) {
    if (resource?.project !== project.name || typeof resource.path !== 'string') continue;
    add(resource.path);
    for (const sidecar of sidecars(resource)) add(sidecar);
    const history = path.join(project.localPath, 'docs', 'flows', 'history', resource.id ?? '');
    if (isUuid(resource.id)) {
      for (const name of await listDurableDirectory(history)) {
        if (/^[0-9a-f-]{36}\.(json|document\.json|comments\.json)$/.test(name) && isUuid(name.replace(/\.(document\.|comments\.)?json$/, ''))) {
          add(`docs/flows/history/${resource.id}/${name}`);
          const snapshot = path.join(history, name);
          if (name.endsWith('.document.json') && await isRegular(snapshot)) for (const asset of referencedAssets(await readRequiredDurableFile(snapshot))) add(asset);
        }
      }
    }
    const absolute = path.join(project.localPath, ...String(resource.path).split('/'));
    if (await isRegular(absolute)) {
      for (const asset of referencedAssets(await readRequiredDurableFile(absolute))) add(asset);
    }
  }
  for (const relative of options.historyPaths ?? []) {
    if (resources.some((resource) => isUuid(resource.id) && relative.startsWith(`docs/flows/history/${resource.id}/`)
      && /^[0-9a-f-]{36}\.(json|document\.json|comments\.json)$/.test(relative.slice(`docs/flows/history/${resource.id}/`.length))
      && isUuid(relative.split('/').at(-1).replace(/\.(document\.|comments\.)?json$/, '')))) add(relative);
  }
  for (const bytes of options.documents ?? []) for (const asset of referencedAssets(bytes)) add(asset);
  await addRegisteredAssets(options.mind, resources, add);
  if (Array.isArray(options.registries)) {
    const ids = new Set(resources.map((item) => item?.id).filter((id) => typeof id === 'string'));
    for (const parsed of options.registries) {
      if (!ids.has(parsed?.resourceId) || !Array.isArray(parsed.assets)) continue;
      for (const asset of parsed.assets) {
        if (typeof asset !== 'string' || asset === '' || asset.includes('/') || asset.includes('\\') || asset.includes('..')) continue;
        add(`docs/flows/assets/${asset}`);
      }
    }
  }
  return allowed;
}

async function addRegisteredAssets(mind, resources, add) {
  if (!mind) return;
  const ids = new Set(resources.map((item) => item?.id).filter((id) => typeof id === 'string'));
  const directory = path.join(mind, 'user', 'relay', 'editors');
  const names = await listDurableDirectory(directory);
  for (const name of names) {
    if (!name.endsWith('.assets.json')) continue;
    const bytes = await readDurableFile(path.join(directory, name), { regularOnly: true });
    if (!bytes) continue;
    let parsed;
    try {
      parsed = JSON.parse(bytes);
    } catch {
      continue;
    }
    if (!ids.has(parsed?.resourceId) || !Array.isArray(parsed.assets)) continue;
    for (const asset of parsed.assets) {
      if (typeof asset !== 'string' || asset === '' || asset.includes('/') || asset.includes('\\') || asset.includes('..')) continue;
      add(`docs/flows/assets/${asset}`);
    }
  }
}

function sidecars(resource) {
  const out = [];
  if (resource.kind === 'void' && typeof resource.path === 'string' && resource.path.endsWith('.json')) {
    const stem = resource.path.slice(0, -'.json'.length);
    out.push(`${stem}.orig.json`, `${stem}.versions.jsonl`, `${stem}.comments.json`);
  }
  if (resource.kind === 'blueprint') {
    out.push('docs/flows/boards/index.json');
    if (typeof resource.legacyId === 'string' && resource.legacyId) out.push(`docs/flows/comments/${resource.legacyId}.json`);
  }
  return out;
}

function referencedAssets(bytes) {
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    return [];
  }
  const found = [];
  const visit = (value, depth) => {
    if (depth > 40) return;
    if (typeof value === 'string' && /^(?:docs\/flows\/)?assets\/[^/]+$/.test(value)) found.push(value.startsWith('assets/') ? `docs/flows/${value}` : value);
    else if (Array.isArray(value)) value.forEach((item) => visit(item, depth + 1));
    else if (value && typeof value === 'object') Object.values(value).forEach((item) => visit(item, depth + 1));
  };
  visit(parsed, 1);
  return found;
}

async function readCatalog(mind, projectName) {
  if (!mind) return [];
  const file = path.join(mind, 'user', 'gui', 'resources.json');
  const bytes = await readDurableFile(file, { regularOnly: true });
  if (!bytes) return [];
  try {
    const parsed = JSON.parse(bytes);
    const resources = parsed?.format === 'hivem1nd-resources-v1' && Array.isArray(parsed.resources) ? parsed.resources : []; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    return resources.filter((item) => item?.project === projectName);
  } catch {
    return [];
  }
}

async function stagedChanges(sync) {
  const directory = path.join(sync.paths.localDirectory, 'staging', 'changes');
  const names = await listDurableDirectory(directory);
  // A staged change file is written once under its id and never rewritten, so each one is parsed once. Reading every
  // staged change again for every new file made the first start of a large M1ND take hours.
  const cache = sync.stagedCache ??= new Map();
  const present = new Set();
  const changes = [];
  const listed = names.filter((name) => name.endsWith('.json') && !isTemporaryName(name));
  // The first listing after a start reads every staged change. They are read a few at a time instead of one after another.
  const unread = listed.filter((name) => !cache.has(name));
  for (let at = 0; at < unread.length; at += STAGED_READS) {
    await Promise.all(unread.slice(at, at + STAGED_READS).map(async (name) => {
      const parsed = await readJson(sync, path.join(directory, name));
      if (parsed) cache.set(name, Object.freeze(parsed));
    }));
  }
  for (const name of listed) {
    present.add(name);
    if (cache.has(name)) changes.push(cache.get(name));
  }
  for (const name of cache.keys()) if (!present.has(name)) cache.delete(name);
  return changes;
}

async function readVersions(sync) {
  if (sync.versionsDraft?.versions) return sync.versionsDraft.versions;
  const parsed = await readJson(sync, versionPath(sync));
  if (!parsed) return { format: 'hivem1nd-sync-versions-v1', targets: {} }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  if (parsed.format !== 'hivem1nd-sync-versions-v1' || !parsed.targets || typeof parsed.targets !== 'object') { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    throw new CoreError(422, 'corrupt_resource', 'The sync version record is not valid.');
  }
  if (sync.versionsDraft) sync.versionsDraft.versions = parsed;
  return parsed;
}

// Inside a local reconcile pass every writer holds local-observation, so the version record can live in memory
// and be written once at the end. Rewriting the whole growing record for every staged file made the first start
// of a large M1ND take tens of minutes. A staged change without its version entry is matched again on restart.
export async function withVersionBatch(sync, operation) {
  if (sync.versionsDraft) return operation();
  sync.versionsDraft = { versions: null, dirty: false };
  try {
    return await operation();
  } finally {
    await flushVersions(sync);
    sync.versionsDraft = null;
  }
}

async function saveVersions(sync, versions) {
  if (sync.versionsDraft) {
    sync.versionsDraft.versions = versions;
    sync.versionsDraft.dirty = true;
    return;
  }
  await atomicWrite(sync.store, versionPath(sync), Buffer.from(`${canonicalJson(versions)}\n`, 'utf8'));
}

async function flushVersions(sync) {
  const draft = sync.versionsDraft;
  if (!draft?.dirty) return;
  await atomicWrite(sync.store, versionPath(sync), Buffer.from(`${canonicalJson(draft.versions)}\n`, 'utf8'));
  draft.dirty = false;
}

function markerBody(marker, extra = {}) {
  const record = {
    hash: marker.hash ?? null,
    at: marker.at,
    id: marker.id,
    deleted: marker.deleted === true,
    ...extra,
  };
  if (typeof marker.machine === 'string' && marker.machine) record.machine = marker.machine;
  return record;
}

async function completeMarker(sync, key, marker) {
  if (typeof marker.machine === 'string' && marker.machine) return marker;
  const versions = await readVersions(sync);
  const known = versions.targets?.[key];
  const sameBytes = known && known.hash === (marker.hash ?? null) && known.deleted === (marker.deleted === true) && typeof known.machine === 'string';
  if (sameBytes) return { ...marker, machine: known.machine, id: typeof marker.id === 'string' ? marker.id : known.id };
  const machine = await machineFromMarkerId(sync, key, marker);
  return machine ? { ...marker, machine } : marker;
}

async function machineFromMarkerId(sync, key, marker) {
  if (typeof marker.id !== 'string' || typeof marker.hash !== 'string' || typeof marker.at !== 'string') return null;
  const directory = path.join(sync.paths.localDirectory, 'received');
  const entries = await listDurableDirectory(directory, { withFileTypes: true });
  const matches = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name === 'groups' || entry.name === 'pending') continue;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(entry.name)) continue;
    if (uuidV8(['applied', entry.name, key, marker.hash, marker.at]) === marker.id) matches.push(entry.name);
  }
  return matches.length === 1 ? matches[0] : null;
}

async function writeVersion(sync, key, value) {
  const versions = await readVersions(sync);
  versions.targets[key] = value;
  await saveVersions(sync, versions);
  // Callers remove the applied marker next, so this version is written now.
  await flushVersions(sync);
}

async function readJson(sync, file) {
  const bytes = await readBytes(sync.store, file);
  if (!bytes) return null;
  return JSON.parse(bytes.toString('utf8'));
}

async function isRegular(file) {
  return Boolean((await lstatDurableFile(file))?.isFile());
}

async function removeFile(sync, file) {
  if (!isInside(sync.paths.localDirectory, file)) throw new CoreError(422, 'unsafe_path', 'Refusing to write outside the local service directory.');
  await removeDurableFile(file, { store: sync.store });
}

function pendingPath(sync, machine, sequence) {
  return path.join(sync.paths.localDirectory, 'received', 'pending', machine, `${sequence}.json`);
}

function objectPath(sync, hash) {
  return path.join(sync.paths.localDirectory, 'staging', 'objects', `${hash}.br`);
}

function transactionPath(sync, id) {
  return path.join(sync.paths.localDirectory, 'staging', 'transactions', `${id}.json`);
}

function changePath(sync, id) {
  return path.join(sync.paths.localDirectory, 'staging', 'changes', `${id}.json`);
}

function ackedPath(sync, id) {
  return path.join(sync.paths.localDirectory, 'staging', 'acked', `${id}.json`);
}

function markerPath(sync, key) {
  return path.join(sync.paths.localDirectory, 'staging', 'applied', `${key}.json`);
}

function versionPath(sync) {
  return path.join(sync.paths.localDirectory, 'sync-versions.json');
}

function timestamp(now) {
  return requireTime(new Date(now).toISOString());
}

function requireTime(value) {
  if (typeof value !== 'string' || !TIME.test(value)) throw new CoreError(422, 'invalid_body', 'The change time must be UTC.');
  return value;
}

function isInside(parent, child) {
  if (!parent || !child) return false;
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}
