import path from 'node:path';
import { listDurableDirectory, readDurableFile, readRequiredDurableFile, removeDurableFile, retryDurableOperation } from '../relan/durable-files.mjs';
import { CoreError, canonicalJson, hashBytes, isUuid, recordHeaders, replaceHeader, uuidV8 } from '../service/identity.mjs';
import { assertNoLinks, resolveTarget } from '../service/paths.mjs';
import { MAX_AGGREGATE_BYTES, MAX_INDEX_ITEMS, compressObject, countLogicalMessages, decodeIncomingPack, isDeterministicNotice, sessionVerdict, validateChange, validateHead } from './pack.mjs';
import { reserveReceipt } from './limits.mjs';
import { openLedger } from './limits.mjs';
import { projectPathSet, removeSyncRevision, resolveIncoming, targetKey } from './store.mjs';
import { bindProjects, resolveAuthorized, withLocalChanges } from '../service/store.mjs';
import { readHead, withOriginWrite, writeDurable } from './origin.mjs';
import { validateCanvasBundle } from '../service/canvas.mjs';
import { validateWorkspaceBundle } from '../service/clusters.mjs';
import { stateUnitId } from '../service/state.mjs';
import { acceptedHead, acceptedRemoval, acceptedRoster, recordVerdict, witnessPolicy } from '../relay/record-auth.mjs';
import { headDigest } from '../relan/roster.mjs';

const FUTURE_MS = 30000;
const RESULT_FORMATS = new Set([
  'hivem1nd-session-result-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  'hivem1nd-approval-result-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  'hivem1nd-approval-answer-result-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  'hivem1nd-grant-revocation-result-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
]);

export function compareVersions(left, right) {
  const earlier = Date.parse(left?.at);
  const later = Date.parse(right?.at);
  if (!Number.isFinite(earlier) || !Number.isFinite(later)) throw new CoreError(422, 'invalid_pack', 'The change time must be UTC.');
  if (earlier !== later) return earlier < later ? -1 : 1;
  if (left.machine !== right.machine) return left.machine < right.machine ? -1 : 1;
  if (left.id !== right.id) return left.id < right.id ? -1 : 1;
  return 0;
}

export function validateOwner({ packMachine, target, record = null, headers = null, bindings = {} } = {}) {
  const format = record?.format ?? null;
  if (/^user\/gui\/(plans|runs)\//.test(target?.path ?? '') && record?.machine !== packMachine) ownerError();
  if (format === 'hivem1nd-session-result-v1') { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const owner = bindings.requests?.[record.requestId]?.targetMachine ?? null;
    if (!owner) return pendingOwner(`request:${record.requestId ?? ''}`);
    if (owner !== packMachine || claimedMachine(record) !== null && claimedMachine(record) !== packMachine) ownerError();
  }
  if (format === 'hivem1nd-approval-result-v1' || format === 'hivem1nd-approval-answer-result-v1') { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const owner = bindings.approvals?.[record.approvalId]?.machine ?? null;
    if (!owner) return pendingOwner(`approval:${record.approvalId ?? ''}`);
    if (owner !== packMachine || claimedMachine(record) !== null && claimedMachine(record) !== packMachine) ownerError();
  }
  if (format === 'hivem1nd-grant-revocation-result-v1') { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const owner = bindings.revocations?.[record.requestId]?.machine ?? null;
    if (!owner) return pendingOwner(`revocation:${record.requestId ?? ''}`);
    if (owner !== packMachine || claimedMachine(record) !== null && claimedMachine(record) !== packMachine) ownerError();
  }
  if (format === 'hivem1nd-session-status-v1') { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const owner = bindings.sessions?.[record.sessionId]?.machine ?? null;
    if (!owner) return pendingOwner(`session:${record.sessionId ?? ''}`);
    if (owner !== packMachine || claimedMachine(record) !== null && claimedMachine(record) !== packMachine) ownerError();
  }
  if (format === 'hivem1nd-service-v1' && record.machine !== packMachine) ownerError(); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  if (isReadReceipt(target?.path)) {
    const reader = receiptMachine(target.path);
    if (!reader || reader !== packMachine || (record?.machine && record.machine !== packMachine)) ownerError();
  }
  if (headers && isDeterministicNotice(headers)) return { state: 'accept', packMachine, format };
  if (headers?.machine && headers.machine !== packMachine) ownerError();
  if (isChatMetadata(target, headers)) {
    assertChat(target, headers);
    return { state: 'accept', packMachine, format };
  }
  if (isMessage(target, headers)) {
    const fromId = headers['from-id'];
    if (target?.kind === 'mind' && fromId === 'root:master' && headers.kind === 'message') {
      // The desktop author has no agent session registration; its message belongs to its publisher.
      if (headers.machine !== packMachine) ownerError();
    } else if (fromId) {
      const actors = actorMachines(bindings, fromId);
      if (actors.length === 0) return pendingOwner(`actor:${fromId}`);
      if (!actors.includes(packMachine)) ownerError();
    } else if (headers.machine !== packMachine) ownerError();
  }
  return { state: 'accept', packMachine, format };
}

export async function applyPack(sync, packBytes, options = {}) {
  const apply = () => applyPackLocked(sync, packBytes, options);
  // A host freezes this same writer's origin before committing its signed removal.
  return withLocalChanges(sync.store, () => options.expectedMachine && sync.paths.origin && !sync.domain
    ? withOriginWrite(sync.paths.origin, options.expectedMachine, apply) : apply());
}

export async function recoverIncomingGroups(sync) {
  return withLocalChanges(sync.store, async () => {
    if (sync.domain) return recoverConsumerGroups(sync);
    bindProjects(sync.store, sync.projects ?? []);
    const directory = path.join(sync.paths.localDirectory, 'received', 'groups');
    const names = await listDurableDirectory(directory);
    const recovered = [];
    for (const name of names.sort()) {
      if (!name.endsWith('.json') || !isUuid(name.slice(0, -5))) continue;
      const file = path.join(directory, name);
      const progress = await readJsonAbsolute(file);
      if (!progress) continue;
      validateGroupProgress(progress, name.slice(0, -5));
      if (progress.done === progress.ops.length && progress.emitted === true) continue;
      if (!await canFinishHistory(sync, progress.machine ?? progress.changes?.[0]?.machine, progress.source)) continue;
      for (const op of progress.ops) await validateRecoveryOp(sync, op);
      await validateClusterOperations(sync, progress.ops);
      await runGroup(sync, progress.id, progress.ops, progress.events, writeRoots(sync, sync.projects), progress.changes, { file, progress });
      recovered.push(progress.id);
    }
    return recovered;
  });
}

async function canFinishHistory(sync, machine, source) {
  const roster = acceptedRoster(sync.paths);
  const removed = acceptedRemoval(roster, machine);
  if (!removed) return true;
  if (!source || !Number.isSafeInteger(source.sequence) || source.sequence > removed.sequence || !sync.paths.origin) return false;
  const head = await readHead(sync, machine);
  return acceptedHead(head, roster) && head.packs.some(entry => entry.sequence === source.sequence && entry.hash === source.digest);
}

async function validateRecoveryOp(sync, op) {
  if (op?.kind === 'marker') {
    if (!/^[a-f0-9]{64}$/.test(op.key ?? '') || typeof op.bytes !== 'string') {
      throw new CoreError(422, 'corrupt_resource', 'The incoming marker journal is not valid.');
    }
    return;
  }
  if (!['write', 'remove'].includes(op?.kind) || typeof op.file !== 'string' || !path.isAbsolute(op.file)
    || op.kind === 'write' && typeof op.bytes !== 'string') {
    throw new CoreError(422, 'corrupt_resource', 'The incoming operation journal is not valid.');
  }
  const file = await concreteFile(sync, op);
  const roots = op.target?.kind === 'project'
    ? (sync.projects ?? []).filter(project => project.eligible !== false).map(project => project.localPath)
    : [sync.paths.mind, sync.paths.localDirectory];
  if (!roots.some(root => root && insideRoot(root, file))) {
    throw new CoreError(422, 'unsafe_path', 'Refusing to recover outside an authorized root.');
  }
  await assertNoLinks(file, { root: sync.store.confineRoot });
}

function insideRoot(root, file) {
  const relative = path.relative(path.resolve(root), path.resolve(file));
  return relative === '' || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function applyPackLocked(sync, packBytes, { provider = { async readHead() { return null; }, async readPack() { return null; } }, bindings = {}, projects = null, ledger = null, expectedMachine = null, expectedSequence = null, retryQuarantined = false } = {}) {
  const decoded = await decodeIncomingPack(packBytes, provider);
  const { machine, sequence } = decoded.header;
  if (expectedMachine !== null && machine !== expectedMachine || expectedSequence !== null && sequence !== expectedSequence) {
    throw new CoreError(422, 'invalid_record_owner', 'The incoming packet does not match its head.');
  }
  const roster = acceptedRoster(sync.paths);
  if (roster) {
    const source = provider;
    provider = { ...source, async readHead(owner) {
      const head = await source.readHead?.(owner);
      return head?.machine === owner && acceptedHead(head, acceptedRoster(sync.paths)) ? head : null;
    } };
    const head = await provider.readHead(machine);
    if (!head) return { status: 'refused', machine, sequence };
    validateHead(head, { machine, packBytes, sequence });
  }
  const appliedMarker = path.join(sync.paths.localDirectory, 'received', machine, `${sequence}.applied.json`);
  const applied = await readJsonAbsolute(appliedMarker);
  if (applied) {
    if (applied.packHash === decoded.packHash && applied.sequence === sequence) return { status: 'applied', replayed: true, machine, sequence };
    throw new CoreError(409, 'revision_conflict', 'An applied pack sequence cannot be reused for different bytes.');
  }
  const verified = await readJsonAbsolute(path.join(sync.paths.localDirectory, 'received', machine, 'head.json'));
  // REC: A committed pack can finish its interrupted receipt without applying its edits twice.
  if (verified?.packs?.some(entry => entry.sequence === sequence)) {
    validateHead(verified, { machine, packBytes, sequence });
    await removeDurableFile(path.join(sync.paths.localDirectory, 'received', 'pending', machine, `${sequence}.json`), { store: sync.store });
    await finishReceipt(sync, decoded, ledger);
    return { status: 'applied', replayed: true, machine, sequence };
  }
  const next = (verified?.sequence ?? 0) + 1;
  if (sequence !== next) {
    await writePending(sync, decoded, decoded.packHash, 'sequence_incomplete');
    return { status: 'pending', code: 'sequence_incomplete', packHash: decoded.packHash };
  }
  const incoming = await resolveIncoming(sync, packBytes, provider, decoded);
  if (sync.domain) return applyConsumerPack(sync, packBytes, incoming, verified, provider, ledger, retryQuarantined);
  const resolvedProjects = projects ?? sync.projects ?? [];
  const remote = await provider.readHead?.(decoded.header.machine);
  if (roster && !remote) return { status: 'refused', machine, sequence };
  if (remote != null) {
    validateHead(remote, {
      machine: decoded.header.machine,
      previous: verified ?? undefined,
      packBytes,
      sequence: decoded.header.sequence,
    });
  } else {
    const packs = [...(verified?.packs ?? []), {
      sequence: decoded.header.sequence,
      file: `${String(decoded.header.sequence).padStart(12, '0')}.pack`,
      hash: decoded.packHash,
      bytes: Buffer.isBuffer(packBytes) ? packBytes.length : Buffer.byteLength(packBytes),
    }];
    validateHead({
      format: 'hivem1nd-head-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
      machine: decoded.header.machine,
      sequence: decoded.header.sequence,
      updatedAt: new Date(sync.now()).toISOString(),
      packs,
    }, { machine: decoded.header.machine, previous: verified ?? undefined, packBytes, sequence: decoded.header.sequence });
  }
  const roots = writeRoots(sync, resolvedProjects);
  if (incoming.status === 'pending') {
    await chargeReceipt(ledger, decoded, packBytes, incoming.objects);
    return { status: 'pending', missing: incoming.missing, packHash: incoming.packHash };
  }
  const prepared = orderCanvasChanges(decoded.changes.map((change) => {
    const raw = change.operation === 'delete' ? null : incoming.objects.get(change.hash);
    return { change, raw, record: parseRecord(raw), headers: parseHeaders(raw) };
  }));
  if (roster) for (const { change, record } of prepared) {
    const target = change.target.kind === 'mind' && /^user\/relay\/(wake\/policies|\.record-locks)\/([a-f0-9]{64})\.json$/i.exec(change.target.path);
    if (!target || change.operation === 'delete') continue;
    const bucket = target[1].toLowerCase() === '.record-locks' ? 'record-locks' : 'policies';
    const verdict = recordVerdict(roster, bucket, target[2], record, sync.paths);
    if (record === null) return { status: 'refused', machine, sequence };
    if (!verdict.refused) {
      if (bucket === 'policies' && verdict.machine === machine && remote) await witnessPolicy(sync.paths, roster, remote, target[2], record);
      continue;
    }
    const legacyPolicy = bucket === 'policies' && record.kind === 'relay-wake-policy' && record.version === 1 &&
      record.key === target[2] && !['format', 'signature', 'writer', 'relayAuthor'].some(field => Object.hasOwn(record, field));
    const attested = remote && (acceptedRemoval(roster, machine)?.digest === headDigest(remote) ||
      roster.checkpoints.some(entry => entry.machine === machine && entry.digest === headDigest(remote)));
    if (!remote || bucket !== 'policies' || !(verdict.removed?.machine === machine || legacyPolicy && attested)) {
      return { status: 'refused', machine, sequence };
    }
    await witnessPolicy(sync.paths, roster, remote, target[2], record);
  }
  const canvasTransactions = new Map();
  for (const item of prepared) {
    const id = item.change.transactionId ?? item.change.id;
    const entries = canvasTransactions.get(id) ?? [];
    entries.push({ target: item.change.target, bytes: item.raw, deleted: item.change.operation === 'delete' });
    canvasTransactions.set(id, entries);
  }
  const canvasSnapshot = new Map();
  for (const entries of canvasTransactions.values()) {
    for (const entry of entries) canvasSnapshot.set(targetKey(entry.target), entry);
    await validateCanvasBundle(sync, [...canvasSnapshot.values()], decoded.header.machine);
    await validateWorkspaceBundle(sync, [...canvasSnapshot.values()], decoded.header.machine);
  }
  if (prepared.some(item => item.change.target.kind === 'mind' && /^user\/(?:additions|features|knowledge)\//.test(item.change.target.path))) {
    const { validateAdditionBundle } = await import('../service/additions.mjs');
    await validateAdditionBundle(sync, prepared.map(item => ({ target: item.change.target, bytes: item.raw, deleted: item.change.operation === 'delete' })), decoded.header.machine);
  }
  const ownerBindings = await mergeOwnerBindings(sync, bindings);
  for (const item of prepared) absorbOwnerRecord(ownerBindings, item.record);
  const missingOwners = [];
  for (const item of prepared) {
    if (item.change.target.kind === 'mind' && item.change.target.path.startsWith('user/relay/sessions/') && item.raw && sessionVerdict(item.raw) !== 'ok') {
      throw new CoreError(422, 'invalid_pack', 'A session registration still carries a local secret.');
    }
    if (Date.parse(item.change.at) > sync.now() + FUTURE_MS) throw new CoreError(422, 'invalid_pack', 'The change time is too far in the future.');
    const verdict = validateOwner({ packMachine: decoded.header.machine, target: item.change.target, record: item.record, headers: item.headers, bindings: ownerBindings });
    if (verdict.state === 'pending') missingOwners.push(verdict.missing);
  }
  if (missingOwners.length > 0) {
    await writePending(sync, decoded, incoming.packHash, 'owner_unavailable');
    return { status: 'pending', code: 'owner_unavailable', missing: missingOwners, packHash: incoming.packHash };
  }
  const packedResources = resourcesInPack(prepared);
  const packedRegistries = registriesInPack(prepared);
  let missingProject = false;
  for (const item of prepared) {
    if (item.change.target.kind !== 'project') continue;
    const project = resolvedProjects.find((entry) => entry.name === item.change.target.project && entry.localPath && entry.eligible !== false);
    if (!project) {
      missingProject = true;
      continue;
    }
    const projectChanges = prepared.filter((entry) => entry.change.target.kind === 'project' && entry.change.target.project === project.name);
    const allowed = await projectPathSet(project, { mind: sync.paths.mind,
      resources: item.change.operation === 'delete' ? [] : packedResources, registries: packedRegistries,
      historyPaths: projectChanges.map((entry) => entry.change.target.path),
      documents: projectChanges.filter((entry) => entry.raw && packedResources.some((resource) => resource.project === project.name && resource.path === entry.change.target.path)).map((entry) => entry.raw) });
    if (!allowed.has(item.change.target.path) && !await recordedChange(sync, item.change)) throw new CoreError(422, 'invalid_pack', 'The target is not an eligible record.');
  }
  if (missingProject) {
    await writePending(sync, decoded, incoming.packHash, 'project_unavailable');
    return { status: 'pending', code: 'project_unavailable', packHash: incoming.packHash };
  }
  for (const item of prepared) await resolveTarget(sync.paths, item.change.target, { projects: resolvedProjects });
  const versions = await readVersions(sync);
  const committedVersions = structuredClone(versions);
  const tombstones = (await readGrantTombstones(grantPath(sync))).ids;
  for (const item of prepared) {
    if (item.record?.format === 'hivem1nd-grant-revocation-result-v1' && item.record.grantId) tombstones.add(item.record.grantId); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  }
  const staged = await readStaged(sync);
  const plans = [];
  const batchBytes = new Map();
  const libraryGroups = new Set(prepared.filter((item) => item.change.transactionId && (item.change.target.path === 'docs/flows/library.json' || item.change.target.path.startsWith('user/additions/') || item.change.target.path.startsWith('user/gui/groups/') || item.change.target.path.startsWith('user/gui/canvas/') || item.change.target.path === 'user/gui/layout.json')).map((item) => item.change.transactionId));
  const transactions = Map.groupBy(prepared.keys(), index => prepared[index].change.transactionId ?? prepared[index].change.id);
  for (const [id, indexes] of transactions) {
    const before = new Map();
    let loses = false;
    for (const index of indexes) {
      const item = prepared[index];
      const key = targetKey(item.change.target);
      const localVersion = competitor(versions.targets[key], staged.get(key));
      const located = await resolveTarget(sync.paths, item.change.target, { projects: resolvedProjects });
      const localBytes = batchBytes.has(key) ? batchBytes.get(key) : await readRegular(located.absolute);
      if (!before.has(key)) before.set(key, { localVersion, localBytes, located });
      if (isImmutable(item) && localBytes && item.raw && !localBytes.equals(item.raw)) {
        throw new CoreError(422, 'corrupt_resource', 'An immutable record cannot be replaced.');
      }
      const raw = item.raw && filterGrants(item.raw, item.record, tombstones);
      const plan = planChange(item, localBytes, localVersion, located, raw);
      plans[index] = plan;
      if (plan.version) versions.targets[key] = plan.version;
      if (plan.version?.id === item.change.id && plan.version.machine === item.change.machine) batchBytes.set(key, raw);
      else if (item.raw ? !localBytes?.equals(item.raw) : localBytes !== null) loses = true;
    }
    if (!loses || !libraryGroups.has(id)) continue;
    for (const index of indexes) {
      const item = prepared[index];
      if (item.raw && item.change.target.kind === 'project' && item.change.target.path.startsWith('docs/flows/history/')) continue;
      const key = targetKey(item.change.target);
      const previous = before.get(key);
      const ops = item.raw && !previous.localBytes?.equals(item.raw) ? [conflictOp(previous.located, item.raw, item.change)] : [];
      plans[index] = { version: previous.localVersion, ops, events: conflictEvents(item, ops) };
      batchBytes.set(key, previous.localBytes);
      if (previous.localVersion) versions.targets[key] = previous.localVersion;
      else delete versions.targets[key];
    }
  }
  if (plans.some((plan) => plan.corrupt)) throw new CoreError(422, 'corrupt_resource', 'An immutable record cannot be replaced.');
  await validateClusterOperations(sync, plans.flatMap(plan => plan.ops));
  await chargeReceipt(ledger, decoded, packBytes, incoming.objects);
  const groups = groupPlans(prepared, plans);
  bindProjects(sync.store, resolvedProjects);
  let completed = 0;
  for (const group of groups) {
    for (const [key, version] of group.versions) committedVersions.targets[key] = version;
    const versionBytes = Buffer.from(`${canonicalJson(committedVersions)}\n`, 'utf8');
    const ops = [...group.ops];
    if (group.version) ops.push({ kind: 'write', file: versionPath(sync), bytes: versionBytes.toString('base64') });
    if (tombstones.size > 0) {
      ops.push({ kind: 'write', file: grantPath(sync), bytes: Buffer.from(`${canonicalJson({ format: 'hivem1nd-grant-tombstones-v1', ids: [...tombstones].sort() })}\n`, 'utf8').toString('base64') }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    }
    await runGroup(sync, group.id, ops, group.events, roots, group.changes, null, { sequence, digest: decoded.packHash });
    completed += 1;
  }
  await checkpoint(sync, decoded, packBytes, ledger);
  sync.store.events.push({ type: 'sync.applied', machine: decoded.header.machine, sequence: decoded.header.sequence });
  return {
    status: 'applied',
    sequence: decoded.header.sequence,
    machine: decoded.header.machine,
    groups: completed,
    changes: committedChanges(prepared, plans),
  };
}

async function applyConsumerPack(sync, packBytes, incoming, verified, provider, ledger, retryQuarantined) {
  const decoded = incoming.decoded;
  const { machine, sequence } = decoded.header;
  const remote = await provider.readHead(machine);
  if (remote === null) {
    await writePending(sync, decoded, decoded.packHash, 'head_unavailable');
    return { status: 'pending', code: 'head_unavailable', packHash: decoded.packHash };
  }
  const head = validateHead(remote, { machine, previous: verified ?? undefined });
  if (!head.packs.some(item => item.sequence === sequence)) {
    await writePending(sync, decoded, decoded.packHash, 'sequence_incomplete');
    return { status: 'pending', code: 'sequence_incomplete', packHash: decoded.packHash };
  }
  validateHead(head, { machine, packBytes, sequence });
  if (incoming.status === 'pending') {
    await chargeReceipt(ledger, decoded, packBytes, incoming.objects);
    return { status: 'pending', missing: incoming.missing, packHash: incoming.packHash };
  }
  const groups = new Map();
  for (const change of decoded.changes) {
    if (change.target.kind !== 'opaque' || change.target.namespace !== sync.namespace || !isUuid(change.transactionId)) {
      throw new CoreError(422, 'invalid_pack', 'The incoming domain transaction is not valid.');
    }
    const group = groups.get(change.transactionId) ?? { transactionId: change.transactionId, at: change.at, entries: [] };
    if (group.at !== change.at) throw new CoreError(422, 'invalid_pack', 'The incoming transaction time changed.');
    const bytes = change.operation === 'delete' ? null : incoming.objects.get(change.hash);
    group.entries.push({ id: change.id, target: change.target.identity, operation: change.operation,
      bytes, baseHash: change.baseHash, messageId: change.messageId });
    groups.set(change.transactionId, group);
  }
  // Validation finishes for the entire pack before any domain transaction can commit.
  for (const group of groups.values()) await validateConsumerGroup(sync, group);
  await chargeReceipt(ledger, decoded, packBytes, incoming.objects);
  const context = { machine, sequence, digest: decoded.packHash, imported: true };
  let completed = 0;
  for (const group of groups.values()) {
    const result = await runConsumerGroup(sync, group, context, null, retryQuarantined);
    if (result === 'pending') {
      await writePending(sync, decoded, decoded.packHash, 'domain_pending');
      return { status: 'pending', code: 'domain_pending', packHash: decoded.packHash };
    }
    completed += 1;
  }
  await checkpoint(sync, decoded, packBytes, ledger);
  sync.store.events.push({ type: 'sync.applied', machine, sequence });
  return { status: 'applied', machine, sequence, groups: completed };
}

async function validateConsumerGroup(sync, group) {
  if (!isUuid(group?.transactionId) || typeof group.at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(group.at)
    || !Number.isFinite(Date.parse(group.at)) || !Array.isArray(group.entries) || group.entries.length === 0) {
    throw new CoreError(422, 'corrupt_resource', 'The incoming transaction journal is not valid.');
  }
  const ids = new Set();
  const messages = new Set();
  const objects = new Map();
  if (group.entries.length > MAX_INDEX_ITEMS) throw new CoreError(413, 'pack_too_large', 'The transaction lists too many changes.');
  for (const entry of group.entries) {
    if (!isUuid(entry?.id) || ids.has(entry.id) || !['put', 'delete'].includes(entry.operation)
      || entry.operation === 'delete' && entry.bytes !== null || entry.operation === 'put' && !Buffer.isBuffer(entry.bytes)) {
      throw new CoreError(422, 'corrupt_resource', 'The incoming transaction entry is not valid.');
    }
    ids.add(entry.id);
    if (entry.bytes !== null) objects.set(hashBytes(entry.bytes), entry.bytes);
    if (entry.messageId !== null) {
      if ((entry.bytes?.length ?? 0) > 1000000) throw new CoreError(413, 'message_too_large', 'The message exceeds 1000000 bytes.');
      messages.add(entry.messageId);
    }
    if (await sync.domain.validate(entry) === false) throw new CoreError(422, 'invalid_schema', 'The domain rejected an incoming change.');
  }
  if (messages.size > 60 || [...objects.values()].reduce((bytes, raw) => bytes + raw.length, 0) > MAX_AGGREGATE_BYTES) {
    throw new CoreError(413, 'pack_too_large', 'The transaction exceeds the shared limits.');
  }
}

function savedConsumerGroup(group) {
  return { ...group, entries: group.entries.map(entry => ({ ...entry, bytes: entry.bytes === null ? null : entry.bytes.toString('base64') })) };
}

function restoredConsumerGroup(group) {
  if (!group || !Array.isArray(group.entries)) throw new CoreError(422, 'corrupt_resource', 'The incoming transaction journal is not valid.');
  return { ...group, entries: group.entries.map(entry => ({ ...entry, bytes: entry.bytes === null ? null : Buffer.from(entry.bytes, 'base64') })) };
}

async function runConsumerGroup(sync, group, context, recovered = null, retryQuarantined = false) {
  const file = path.join(sync.paths.localDirectory, 'received', 'groups', `${group.transactionId}.json`);
  const body = savedConsumerGroup(group);
  const fingerprint = hashBytes(Buffer.from(canonicalJson({ group: body, machine: context.machine })));
  const existing = recovered ?? await readJsonAbsolute(file);
  if (existing && (existing.format !== 'hivem1nd-domain-group-v1' || existing.id !== group.transactionId || existing.fingerprint !== fingerprint)) {
    throw new CoreError(409, 'revision_conflict', 'An incoming transaction id is already in use.');
  }
  const progress = existing ?? { format: 'hivem1nd-domain-group-v1', id: group.transactionId,
    fingerprint, group: body, context, phase: 'prepared' };
  if (progress.phase === 'applied') return 'replayed';
  // Only an explicit resume, after verifying the complete immutable pack again, can retry this journal.
  const retry = progress.phase === 'quarantined' && retryQuarantined;
  if (retry) { progress.phase = 'prepared'; delete progress.error; }
  if (progress.phase !== 'prepared') throw new CoreError(422, 'corrupt_resource', 'The incoming transaction phase is not valid.');
  if (!existing || retry) await writeDurable(sync.store, file, Buffer.from(`${canonicalJson(progress)}\n`, 'utf8'), writeRoots(sync, sync.projects));
  let status;
  try {
    const result = await sync.domain.applyAtomic(group, progress.context);
    status = typeof result === 'string' ? result : result?.status;
    if (!['applied', 'replayed', 'pending'].includes(status)) throw new CoreError(422, 'invalid_schema', 'The domain apply result is not valid.');
  } catch (error) {
    if (error?.retryable === false || error?.retryable !== true && Number.isInteger(error?.status) && error.status >= 400 && error.status < 500 && error.status !== 429) {
      const code = typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,40}$/.test(error.code) ? error.code : 'invalid_schema';
      const failure = { code, retryable: false, operation: 'applyAtomic', machine: context.machine, sequence: context.sequence };
      await writeDurable(sync.store, file, Buffer.from(`${canonicalJson({ ...progress, phase: 'quarantined', error: failure })}\n`, 'utf8'), writeRoots(sync, sync.projects));
    }
    throw error;
  }
  if (status === 'pending') return status;
  await writeDurable(sync.store, file, Buffer.from(`${canonicalJson({ ...progress, phase: 'applied' })}\n`, 'utf8'), writeRoots(sync, sync.projects));
  return status;
}

async function recoverConsumerGroups(sync) {
  const directory = path.join(sync.paths.localDirectory, 'received', 'groups');
  const names = await listDurableDirectory(directory);
  const recovered = [];
  for (const name of names.sort()) {
    if (!name.endsWith('.json') || !isUuid(name.slice(0, -5))) continue;
    const progress = await readJsonAbsolute(path.join(directory, name));
    if (progress?.format !== 'hivem1nd-domain-group-v1' || progress.id !== name.slice(0, -5)
      || progress.context?.imported !== true || typeof progress.context.machine !== 'string'
      || !Number.isSafeInteger(progress.context.sequence) || progress.context.sequence < 1
      || !/^[a-f0-9]{64}$/.test(progress.context.digest ?? '')) {
      throw new CoreError(422, 'corrupt_resource', 'The incoming transaction journal is not valid.');
    }
    if (progress.phase === 'applied' || progress.phase === 'quarantined') continue;
    if (!await canFinishHistory(sync, progress.context.machine, progress.context)) continue;
    const group = restoredConsumerGroup(progress.group);
    await validateConsumerGroup(sync, group);
    const result = await runConsumerGroup(sync, group, progress.context, progress);
    if (result !== 'pending') recovered.push(group.transactionId);
  }
  return recovered;
}

function planChange(item, localBytes, localVersion, located, raw) {
  const incoming = { at: item.change.at, machine: item.change.machine, id: item.change.id };
  const wins = !localVersion || compareVersions(incoming, localVersion) > 0;
  const version = {
    hash: item.change.operation === 'delete' ? null : hashBytes(raw),
    at: item.change.at,
    machine: item.change.machine,
    id: item.change.id,
    deleted: item.change.operation === 'delete',
  };
  const kept = localVersion ? {
    hash: localVersion.hash ?? null,
    at: localVersion.at,
    machine: localVersion.machine,
    id: localVersion.id,
    deleted: Boolean(localVersion.deleted),
  } : null;
  if (item.change.operation === 'delete') {
    if (!wins) return { version: kept, ops: [], events: [] };
    const ops = [];
    if (localBytes) ops.push(conflictOp(located, localBytes, item.change));
    ops.push({ kind: 'remove', file: located.absolute, target: projectTarget(located), priorHash: localBytes ? hashBytes(localBytes) : null });
    return { version, ops, events: conflictEvents(item, ops) };
  }
  if (localVersion?.deleted && !wins) {
    const ops = [conflictOp(located, raw, item.change)];
    return { version: kept, ops, events: conflictEvents(item, ops) };
  }
  if (localBytes && raw && localBytes.equals(raw)) {
    return { version: wins ? version : kept, ops: [], events: [] };
  }
  if (!wins) {
    const ops = [conflictOp(located, raw, item.change)];
    return { version: kept ?? versionFrom(localBytes, localVersion), ops, events: conflictEvents(item, ops) };
  }
  const ops = [];
  const baseMismatch = item.change.baseHash === null || (localBytes && hashBytes(localBytes) !== item.change.baseHash);
  if (localBytes && baseMismatch) ops.push(conflictOp(located, localBytes, item.change));
  ops.push({ kind: 'write', file: located.absolute, target: projectTarget(located), bytes: raw.toString('base64'),
    priorHash: localBytes ? hashBytes(localBytes) : null });
  ops.push(markerOp(item, raw));
  return { version, ops, events: conflictEvents(item, ops) };
}

function conflictOp(located, bytes, change) {
  const stamp = change.at.replace(/[-:]/g, '').replace(/\./g, '');
  const filename = `${path.basename(located.absolute)}.conflict-${change.machine}-${stamp}`;
  const absolute = path.join(path.dirname(located.absolute), filename);
  const slash = located.relative.lastIndexOf('/');
  const relative = `${slash === -1 ? '' : located.relative.slice(0, slash + 1)}${filename}`;
  return { kind: 'write', file: absolute, target: projectTarget(located, relative), bytes: Buffer.from(bytes).toString('base64'), conflict: true, relative };
}

function projectTarget(located, relative = located?.relative) {
  if (located?.kind !== 'project' || typeof relative !== 'string' || relative === '') return undefined;
  return { kind: 'project', project: located.project, path: relative };
}

async function concreteFile(sync, op) {
  if (op?.target?.kind !== 'project') return op.file;
  if (!(sync.store.projects ?? []).some((item) => item.name === op.target.project)) bindProjects(sync.store, sync.projects);
  return resolveAuthorized(sync.store, op.target);
}

function conflictEvents(item, ops) {
  const conflict = ops.find((op) => op.conflict);
  if (!conflict) return [];
  const phase = 'conflict';
  const window = item.change.at;
  const subject = targetKey(item.change.target);
  const id = uuidV8(['notice', phase, window, subject]);
  const body = `id: ${id}\nfrom: master\nto: master\nkind: notice\nphase: ${phase}\nwindow: ${window}\nsubject: ${subject}\n\n${conflict.relative}\n`;
  return [{ type: 'sync.conflict', path: conflict.relative, id: item.change.id, noticeId: id, body }];
}

function markerOp(item, raw) {
  const key = targetKey(item.change.target);
  const id = uuidV8(['applied', item.change.machine, key, hashBytes(raw), item.change.at]);
  return {
    kind: 'marker',
    key,
    bytes: Buffer.from(`${canonicalJson({ hash: hashBytes(raw), deleted: false, at: item.change.at, machine: item.change.machine, id })}\n`, 'utf8').toString('base64'),
  };
}

function committedChanges(prepared, plans) {
  const changes = [];
  const seen = new Set();
  prepared.forEach((item, index) => {
    const plan = plans[index];
    if (!plan?.version || plan.version.id !== item.change.id || seen.has(item.change.id)) return;
    const wrote = item.change.operation === 'delete'
      ? plan.ops.some((op) => op.kind === 'remove')
      : plan.ops.some((op) => op.kind === 'write' && op.conflict !== true);
    if (!wrote) return;
    seen.add(item.change.id);
    changes.push({
      id: item.change.id,
      transactionId: item.change.transactionId ?? null,
      target: item.change.target,
      operation: item.change.operation,
      machine: item.change.machine,
      at: item.change.at,
      hash: item.change.hash ?? null,
    });
  });
  return changes;
}

function groupPlans(prepared, plans) {
  const groups = new Map();
  prepared.forEach((item, index) => {
    const id = item.change.transactionId ?? item.change.id;
    const group = groups.get(id) ?? { id, ops: [], events: [], version: false, changes: [], versions: [] };
    group.changes.push(item.change);
    group.ops.push(...plans[index].ops);
    group.events.push(...plans[index].events);
    if (plans[index].version) { group.version = true; group.versions.push([targetKey(item.change.target), plans[index].version]); }
    groups.set(id, group);
  });
  return [...groups.values()];
}

function orderCanvasChanges(prepared) {
  if (!prepared.some(item => item.change.target.kind === 'mind' && item.change.target.path.startsWith('user/gui/canvas/'))) return prepared;
  const groups = new Map(), hashes = new Map(), creations = new Map();
  for (const item of prepared) {
    const id = item.change.transactionId ?? item.change.id;
    const group = groups.get(id) ?? { items: [], dependencies: new Set() };
    group.items.push(item); groups.set(id, group);
    const key = targetKey(item.change.target);
    if (item.change.hash) hashes.set(`${key}:${item.change.hash}`, id);
    if (item.change.target.kind === 'mind' && item.change.baseHash === null && item.record?.deleted === false) creations.set(item.change.target.path, id);
    if (item.change.target.kind === 'mind' && item.change.baseHash === null && item.raw && /^user\/(?:state|(?:projects|envs)\/[^/]+\/state)\/[^/]+\.md$/.test(item.change.target.path)) creations.set(`agent:${stateUnitId(item.raw, item.change.target.path)}`, id);
  }
  for (const [id, group] of groups) for (const item of group.items) {
    const prior = hashes.get(`${targetKey(item.change.target)}:${item.change.baseHash}`);
    if (prior && prior !== id) group.dependencies.add(prior);
    const refs = [...(Array.isArray(item.record?.members) ? item.record.members : []), item.record?.from, item.record?.to];
    const required = refs.filter(ref => typeof ref === 'string' && /^(note|board|repository):/.test(ref)).map(ref => `user/gui/canvas/cards/${ref.slice(ref.indexOf(':') + 1)}.json`);
    required.push(...refs.filter(ref => typeof ref === 'string' && ref.startsWith('agent:')));
    if (item.change.target.path === 'user/gui/layout.json') {
      for (const ref of Object.keys(item.record?.cards ?? {})) required.push(`user/gui/canvas/cards/${ref.slice(ref.indexOf(':') + 1)}.json`);
      for (const frame of Object.keys(item.record?.frames ?? {})) required.push(`user/gui/canvas/groups/${frame}.json`);
    }
    for (const target of required) {
      const creator = creations.get(target);
      if (creator && creator !== id) group.dependencies.add(creator);
    }
  }
  const ordered = [], done = new Set();
  while (done.size < groups.size) {
    const ready = [...groups].find(([id, group]) => !done.has(id) && [...group.dependencies].every(dependency => done.has(dependency)));
    if (!ready) throw new CoreError(422, 'invalid_canvas', 'The canvas transaction dependencies contain a cycle.');
    done.add(ready[0]); ordered.push(...ready[1].items);
  }
  return ordered;
}

async function recordedChange(sync, change) {
  if (!change.transactionId) return false;
  const { progress: record } = await findGroupJournal(sync, change.transactionId, change.machine);
  return record?.id === change.transactionId && record.changes?.some((item) => canonicalJson(item) === canonicalJson(change));
}

async function validateClusterOperations(sync, ops) {
  const entries = ops.filter(op => ['write', 'remove'].includes(op.kind) && !op.conflict && insideRoot(sync.paths.mind, op.file))
    .map(op => ({ target: { kind: 'mind', path: path.relative(sync.paths.mind, op.file).replaceAll('\\', '/') },
      bytes: op.kind === 'write' ? Buffer.from(op.bytes, 'base64') : null, deleted: op.kind === 'remove' }));
  await validateCanvasBundle(sync, entries);
  await validateWorkspaceBundle(sync, entries);
  if (!entries.some(entry => entry.target.path.startsWith('user/gui/groups/'))) return;
  const { validateClusterBundle } = await import('../service/clusters.mjs');
  await validateClusterBundle(sync, entries);
}

function groupJournalKey(id, machine) {
  return machine === undefined ? id : uuidV8(['incoming-group', machine, id]);
}

async function findGroupJournal(sync, id, machine) {
  const directory = path.join(sync.paths.localDirectory, 'received', 'groups');
  const file = path.join(directory, `${groupJournalKey(id, machine)}.json`);
  const progress = await readJsonAbsolute(file);
  if (progress) return { file, progress };
  const legacy = path.join(directory, `${id}.json`);
  const previous = await readJsonAbsolute(legacy);
  if (previous?.changes?.[0]?.machine === machine) return { file: legacy, progress: previous };
  return { file, progress: null };
}

function groupFingerprint({ id, machine, changes, ops, events, source }) {
  return hashBytes(Buffer.from(JSON.stringify({ id, machine, changes, ops, events, source })));
}

function validateGroupProgress(progress, key) {
  if (!isUuid(progress.id) || (progress.machine !== undefined && typeof progress.machine !== 'string')
    || groupJournalKey(progress.id, progress.machine) !== key || !Array.isArray(progress.ops) || !Array.isArray(progress.events)
    || !Number.isInteger(progress.done) || progress.done < 0 || progress.done > progress.ops.length) {
    throw new CoreError(422, 'corrupt_resource', 'The incoming transaction journal is not valid.');
  }
  if (Object.hasOwn(progress, 'fingerprint') && progress.fingerprint !== groupFingerprint(progress)) {
    throw new CoreError(422, 'corrupt_resource', 'The incoming transaction journal does not match its fingerprint.');
  }
}

async function runGroup(sync, id, ops, events, roots, changes = [], recovered = null, source = undefined) {
  const machine = changes[0]?.machine;
  const { file, progress: existing } = recovered ?? await findGroupJournal(sync, id, machine);
  if (existing && !recovered) {
    validateGroupProgress(existing, path.basename(file, '.json'));
    // The plans can change after a partial apply. The validated incoming changes bind the saved plan.
    if (!Array.isArray(existing.changes) || canonicalJson(existing.changes) !== canonicalJson(changes)) {
      throw new CoreError(409, 'revision_conflict', 'An incoming transaction id is already in use.');
    }
  }
  if (!existing) {
    for (const op of ops) {
      if (op.kind !== 'write' || op.conflict) continue;
      const file = await concreteFile(sync, op);
      const current = path.relative(grantPath(sync), file) === ''
        ? (await readGrantTombstones(file)).bytes : await readRegular(file);
      if (!Object.hasOwn(op, 'priorHash')) op.priorHash = current ? hashBytes(current) : null;
      if (current) {
        op.hidden = `${file}.import-hidden`;
        await writeDurable(sync.store, op.hidden, current, roots);
      }
    }
  }
  const progress = existing ?? { id, machine, done: 0, emitted: false, ops, events, changes, source };
  if (!existing) {
    progress.fingerprint = groupFingerprint(progress);
    await writeDurable(sync.store, file, Buffer.from(`${JSON.stringify(progress)}\n`, 'utf8'), roots);
  }
  while (progress.done < progress.ops.length) {
    await perform(sync, progress.ops[progress.done], roots, progress.ops[progress.done - 1]);
    progress.done += 1;
    await writeDurable(sync.store, file, Buffer.from(`${JSON.stringify(progress)}\n`, 'utf8'), roots);
    if (sync.applyFault?.afterWrites != null && progress.done >= sync.applyFault.afterWrites) {
      sync.applyFault = null;
      throw new CoreError(500, 'injected_crash', 'Injected crash during a transaction group.');
    }
  }
  if (!progress.emitted) {
    for (const event of progress.events) {
      sync.store.events.push({ type: event.type, path: event.path, id: event.id });
      if (event.body) await stageNotice(sync, event, roots);
    }
    progress.emitted = true;
    await writeDurable(sync.store, file, Buffer.from(`${JSON.stringify(progress)}\n`, 'utf8'), roots);
  }
}

async function perform(sync, op, roots, previous) {
  if (op.kind === 'write') {
    const bytes = Buffer.from(op.bytes, 'base64');
    let file = await concreteFile(sync, op);
    const isGrantList = path.relative(grantPath(sync), file) === '';
    if (!op.conflict && (isGrantList || Object.hasOwn(op, 'priorHash'))) {
      const current = isGrantList ? (await readGrantTombstones(file)).bytes : await readRegular(file);
      const currentHash = current ? hashBytes(current) : null;
      if (Object.hasOwn(op, 'priorHash') && currentHash !== op.priorHash) {
        if (current && !current.equals(bytes)) {
          await writeDurable(sync.store, `${file}.conflict-replay-${currentHash.slice(0, 8)}`, current, roots);
        }
        return;
      }
    }
    if (op.conflict) {
      const existing = await readRegular(file);
      if (existing?.equals(bytes)) return;
      if (existing) file = `${file}-${hashBytes(existing).slice(0, 8)}`;
    }
    await writeDurable(sync.store, file, bytes, roots);
    if (!op.conflict && op.target) await noteAppliedWrite(sync.store, op.target, bytes);
    return;
  }
  if (op.kind === 'marker') {
    await writeDurable(sync.store, path.join(sync.paths.localDirectory, 'staging', 'applied', `${op.key}.json`), Buffer.from(op.bytes, 'base64'), roots);
    return;
  }
  if (op.kind === 'remove') {
    const file = await concreteFile(sync, op);
    // Older remove journals kept the prior bytes in the immediately preceding conflict copy.
    let priorHash = op.priorHash;
    if (priorHash === undefined && previous?.conflict && previous.kind === 'write' && previous.file.startsWith(`${op.file}.conflict-`)) {
      priorHash = hashBytes(Buffer.from(previous.bytes, 'base64'));
    }
    // DELETE: Remove the intended revision, including an earlier batch put, and preserve later saves on every attempt.
    await removeSyncRevision(sync, file, priorHash);
  }
}

// An incoming write to a project file is what the person sees in that file from now on (package G11). Whoever keeps a document of the
// file (the file watcher, for the editors) learns it here, still under the local-observation lock of the apply, so an outside write
// that lands before any pass has read these bytes is not measured against an older document. An observer that fails leaves the
// apply as it is: its own pass reads the file later, as before.
async function noteAppliedWrite(store, target, bytes) {
  for (const observe of store?.appliedWriteObservers ?? []) {
    try { await observe(target, bytes); } catch { /* the observer's next pass reads the file */ }
  }
}

async function stageNotice(sync, event, roots) {
  const bytes = Buffer.from(event.body, 'utf8');
  const id = event.noticeId;
  const at = new Date(sync.now()).toISOString();
  const change = validateChange({
    format: 'hivem1nd-change-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    id,
    machine: sync.machine,
    at,
    target: { kind: 'mind', path: `user/inbox/master/${id}.md` },
    operation: 'put',
    hash: hashBytes(bytes),
    size: bytes.length,
    baseHash: null,
    messageId: id,
    transactionId: null,
  }, sync.machine);
  const noticePath = path.join(sync.paths.mind, 'user', 'inbox', 'master', `${id}.md`);
  await writeDurable(sync.store, noticePath, bytes, roots);
  await writeDurable(sync.store, path.join(sync.paths.localDirectory, 'staging', 'objects', `${change.hash}.br`), compressObject(bytes), roots);
  await writeDurable(sync.store, path.join(sync.paths.localDirectory, 'staging', 'changes', `${id}.json`), Buffer.from(`${canonicalJson(change)}\n`, 'utf8'), roots);
}

async function checkpoint(sync, decoded, packBytes, ledger) {
  const machine = decoded.header.machine;
  const file = path.join(sync.paths.localDirectory, 'received', machine, 'head.json');
  const current = await readJsonAbsolute(file);
  const packs = [...(current?.packs ?? [])];
  if ((current?.sequence ?? 0) > 0 && decoded.header.sequence < current.sequence) {
    throw new CoreError(409, 'revision_conflict', 'The head sequence regressed.');
  }
  if (!packs.some((item) => item.sequence === decoded.header.sequence && item.hash === decoded.packHash)) {
    if (packs.some((item) => item.sequence === decoded.header.sequence)) {
      throw new CoreError(409, 'revision_conflict', 'A committed pack sequence cannot be reused for different bytes.');
    }
    packs.push({
      sequence: decoded.header.sequence,
      file: `${String(decoded.header.sequence).padStart(12, '0')}.pack`,
      hash: decoded.packHash,
      bytes: Buffer.isBuffer(packBytes) ? packBytes.length : Buffer.byteLength(packBytes),
    });
  }
  packs.sort((left, right) => left.sequence - right.sequence);
  const head = {
    format: 'hivem1nd-head-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    machine,
    sequence: packs.at(-1).sequence,
    updatedAt: new Date(sync.now()).toISOString(),
    packs,
  };
  validateHead(head, { machine, previous: current ?? undefined, packBytes, sequence: decoded.header.sequence });
  await writeDurable(sync.store, file, Buffer.from(`${canonicalJson(head)}\n`, 'utf8'), writeRoots(sync, sync.projects));
  await finishReceipt(sync, decoded, ledger);
}

async function finishReceipt(sync, decoded, ledger) {
  const { machine, sequence } = decoded.header;
  const roots = writeRoots(sync, sync.projects);
  if (ledger) {
    const data = await readLedgerFile(ledger);
    if ((data.applied[machine] ?? 0) < sequence) {
      data.applied[machine] = sequence;
      await writeDurable(sync.store, ledger.file, Buffer.from(`${canonicalJson(data)}\n`, 'utf8'), roots);
    }
  }
  await writeDurable(sync.store, path.join(sync.paths.localDirectory, 'received', machine, `${sequence}.applied.json`), Buffer.from(`${canonicalJson({
    packHash: decoded.packHash, sequence, targets: decoded.changes.map(change => change.target),
  })}\n`, 'utf8'), roots);
}

async function chargeReceipt(ledger, decoded, packBytes, objects = null) {
  if (!ledger) return;
  const opened = ledger.file ? ledger : openLedger(ledger);
  const bytes = Buffer.isBuffer(packBytes) ? packBytes.length : Buffer.from(packBytes).length;
  const known = new Set(opened.knownMessageIds ?? []);
  const messages = countLogicalMessages({ ...decoded, objects: objects ?? decoded.objects }, known);
  await reserveReceipt(opened, {
    machine: decoded.header.machine,
    id: `${decoded.header.machine}:${decoded.header.sequence}:${decoded.packHash}`,
    messages,
    bytes,
  });
}

async function writePending(sync, decoded, packHash, reason) {
  const file = path.join(sync.paths.localDirectory, 'received', 'pending', decoded.header.machine, `${decoded.header.sequence}.json`);
  const existing = await readJsonAbsolute(file);
  const record = {
    packHash,
    dependencies: [],
    firstSeenAt: existing?.firstSeenAt ?? new Date(sync.now()).toISOString(),
    reason,
  };
  await writeDurable(sync.store, file, Buffer.from(`${canonicalJson(record)}\n`, 'utf8'), writeRoots(sync, sync.projects));
}

function competitor(recorded, staged) {
  if (!recorded) return staged ? { hash: staged.hash, at: staged.at, machine: staged.machine, id: staged.id, deleted: staged.operation === 'delete' } : null;
  if (!staged) return recorded;
  const stagedVersion = { hash: staged.hash, at: staged.at, machine: staged.machine, id: staged.id, deleted: staged.operation === 'delete' };
  return compareVersions(stagedVersion, recorded) > 0 ? stagedVersion : recorded;
}

function versionFrom(localBytes, localVersion) {
  if (localVersion) return localVersion;
  if (!localBytes) return null;
  return null;
}

function filterGrants(raw, record, tombstones) {
  if (!raw || tombstones.size === 0) return raw;
  const parsed = recordHeaders(raw);
  if (parsed.headers.has('approvals')) {
    let approvals;
    try {
      approvals = JSON.parse(parsed.headers.get('approvals'));
    } catch {
      approvals = null;
    }
    if (Array.isArray(approvals)) {
      const filtered = approvals.filter((grant) => !tombstones.has(grantId(grant)));
      if (filtered.length !== approvals.length) return replaceHeader(raw, 'approvals', canonicalJson(filtered));
      return raw;
    }
  }
  if (!record || !Array.isArray(record.grants)) return raw;
  const grants = record.grants.filter((grant) => !tombstones.has(grantId(grant)));
  return Buffer.from(`${canonicalJson({ ...record, grants })}\n`, 'utf8');
}

function grantId(grant) {
  if (typeof grant === 'string') return grant;
  return grant?.id ?? '';
}

function resourcesInPack(prepared) {
  const resources = [];
  for (const item of prepared) {
    if (item.change.target.kind !== 'mind' || item.change.target.path !== 'user/gui/resources.json' || !item.raw) continue;
    const parsed = parseRecord(item.raw);
    if (parsed?.format === 'hivem1nd-resources-v1' && Array.isArray(parsed.resources)) resources.push(...parsed.resources); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  }
  return resources;
}

function registriesInPack(prepared) {
  const registries = [];
  for (const item of prepared) {
    if (item.change.target.kind !== 'mind' || !item.raw) continue;
    if (!/^user\/relay\/editors\/[^/]+\.assets\.json$/.test(item.change.target.path)) continue;
    const parsed = parseRecord(item.raw);
    if (parsed) registries.push(parsed);
  }
  return registries;
}

function isImmutable(item) {
  if (/^user\/gui\/runs\/[^/]+\/log\/\d{12}\.json$/.test(item.change.target.path)) return true;
  if (item.change.target.kind === 'project' && /^docs\/flows\/history\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(json|document\.json|comments\.json)$/.test(item.change.target.path)) return true;
  if (RESULT_FORMATS.has(item.record?.format)) return true;
  if (item.record?.format === 'hivem1nd-session-request-v1' || item.record?.format === 'hivem1nd-approval-v1' || item.record?.format === 'hivem1nd-approval-answer-v1' || item.record?.format === 'hivem1nd-read-v1') return true; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  return /(^|\/)inbox\/[^/]+\/[^/]+\.md$/.test(item.change.target.path) || /(^|\/)archive\/[^/]+\/[^/]+\.md$/.test(item.change.target.path);
}

function parseRecord(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseHeaders(raw) {
  if (!raw) return null;
  const text = raw.toString('utf8');
  if (!text.startsWith('id:') && !text.startsWith('from:')) return null;
  const headers = {};
  for (const line of text.split(/\r?\n/)) {
    if (line === '') break;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return headers;
}

async function readStaged(sync) {
  const map = new Map();
  const directory = path.join(sync.paths.localDirectory, 'staging', 'changes');
  const names = await listDurableDirectory(directory);
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const parsed = await readJsonAbsolute(path.join(directory, name));
    if (!parsed?.target) continue;
    map.set(targetKey(parsed.target), parsed);
  }
  return map;
}

async function readVersions(sync) {
  const parsed = await readJsonAbsolute(versionPath(sync));
  if (!parsed) return { format: 'hivem1nd-sync-versions-v1', targets: {} }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  parsed.targets ??= {};
  return parsed;
}

async function readGrantTombstones(file) {
  return retryDurableOperation(async () => {
    const bytes = await readDurableFile(file, { validate(info) {
      if (!info.isFile()) throw new CoreError(422, 'unsafe_path', 'The grant revocation list must be a regular file.');
    } });
    if (bytes === null) return { ids: new Set(), bytes };
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (parsed?.format !== 'hivem1nd-grant-tombstones-v1' || !Array.isArray(parsed.ids)
      || !parsed.ids.every(id => typeof id === 'string' && id.length > 0)) {
      throw new CoreError(422, 'corrupt_resource', 'The stored grant revocation list is invalid.');
    }
    return { ids: new Set(parsed.ids), bytes };
  });
}

async function readLedgerFile(ledger) {
  const parsed = await readJsonAbsolute(ledger.file);
  if (!parsed) return { format: 'hivem1nd-sync-ledger-v1', admitted: [], outgoing: [], incoming: {}, applied: {}, notices: [] }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  parsed.applied ??= {};
  parsed.incoming ??= {};
  parsed.admitted ??= [];
  parsed.outgoing ??= [];
  parsed.notices ??= [];
  return parsed;
}

async function readJsonAbsolute(file) {
  const bytes = await readRegular(file);
  if (!bytes) return null;
  return JSON.parse(bytes.toString('utf8'));
}

function readRegular(file) {
  return readDurableFile(file, { regularOnly: true });
}

function writeRoots(sync, projects) {
  return [sync.paths.mind, sync.paths.localDirectory, sync.paths.origin, sync.store.confineRoot, ...(projects ?? []).map((project) => project.localPath)];
}

function versionPath(sync) {
  return path.join(sync.paths.localDirectory, 'sync-versions.json');
}

function grantPath(sync) {
  return path.join(sync.paths.localDirectory, 'grant-tombstones.json');
}

function pendingOwner(missing) {
  return { state: 'pending', missing };
}

function claimedMachine(record) {
  return typeof record?.machine === 'string' ? record.machine : null;
}

function normalizedPath(target) {
  return String(target?.path ?? '').replaceAll('\\', '/');
}

function isChatMetadata(target, headers) {
  if (headers?.kind !== 'direct' && headers?.kind !== 'group') return false;
  return /^user\/relay\/chats\/[^/]+\/chat\.md$/.test(normalizedPath(target));
}

function assertChat(target, headers) {
  const id = normalizedPath(target).split('/')[3];
  if (!headers.id || headers.id !== id || !headers['created-by']) ownerError();
  let members;
  try {
    members = JSON.parse(headers.members ?? '');
  } catch {
    ownerError();
  }
  if (!Array.isArray(members) || members.length < 1 || members.some((item) => typeof item !== 'string' || item.length === 0)) ownerError();
  if (!members.includes(headers['created-by'])) ownerError();
}

function isMessage(target, headers) {
  if (!headers) return false;
  const file = normalizedPath(target);
  if (!file || file.endsWith('/chat.md') || /\/tasks\/|\/state\/|\/editors\/|\/catalog\.json$/.test(file)) return false;
  const messagePath = /^user\/relay\/chats\/[^/]+\/[^/]+\.md$/.test(file)
    || file.startsWith('user/inbox/')
    || file.startsWith('user/relay/mailboxes/');
  if (!messagePath) return false;
  if (headers.kind === 'message') return true;
  return Boolean(headers['from-id']) && headers.kind !== 'direct' && headers.kind !== 'group';
}

function actorMachines(bindings, id) {
  const value = bindings.actors?.[id];
  if (!value) return [];
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value;
  if (typeof value.machine === 'string') return [value.machine];
  return [];
}

function isReadReceipt(filePath) {
  return typeof filePath === 'string' && filePath.split('/').includes('read');
}

function receiptMachine(filePath) {
  const parts = filePath.split('/');
  const index = parts.lastIndexOf('read');
  const after = parts.slice(index + 1);
  if (parts[index - 1] === 'relay') return after[0] ?? null;
  return after.length >= 2 ? after[1] : null;
}

async function mergeOwnerBindings(sync, supplied = {}) {
  const bindings = {
    requests: { ...(supplied.requests ?? {}) },
    approvals: { ...(supplied.approvals ?? {}) },
    revocations: { ...(supplied.revocations ?? {}) },
    sessions: { ...(supplied.sessions ?? {}) },
    actors: { ...(supplied.actors ?? {}) },
  };
  if (!sync?.paths?.mind) return bindings;
  const roots = [
    path.join(sync.paths.mind, 'user', 'relay', 'requests'),
    path.join(sync.paths.mind, 'user', 'relay', 'approvals'),
    path.join(sync.paths.mind, 'user', 'relay', 'sessions'),
    path.join(sync.paths.mind, 'user', 'relay', 'registrations'),
  ];
  for (const root of roots) await readOwnerTree(root, (record) => absorbOwnerRecord(bindings, record));
  return bindings;
}

function absorbOwnerRecord(bindings, record) {
  if (!record || typeof record !== 'object') return;
  if (record.format === 'hivem1nd-session-request-v1' && record.id && record.targetMachine) { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    bindings.requests[record.id] = { targetMachine: record.targetMachine };
    bindings.revocations[record.id] = { machine: record.targetMachine };
  }
  if ((record.format === 'hivem1nd-approval-v1' || record.format === 'hivem1nd-approval-binding-v1') && record.machine) { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    const id = record.approvalId ?? record.id;
    if (id) bindings.approvals[id] = { machine: record.machine };
  }
  if (record.kind === 'registration' && record.sessionId && record.machine) {
    bindings.sessions[record.sessionId] = { machine: record.machine };
    if (record.unitId) addActor(bindings, record.unitId, record.machine);
  }
}

function addActor(bindings, unitId, machine) {
  const current = actorMachines(bindings, unitId);
  if (!current.includes(machine)) current.push(machine);
  bindings.actors[unitId] = current;
}

async function readOwnerTree(directory, visit) {
  const entries = await listDurableDirectory(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await readOwnerTree(full, visit);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      visit(JSON.parse(await readRequiredDurableFile(full, 'utf8')));
    } catch (error) {
      if (error instanceof SyntaxError) continue;
      throw error;
    }
  }
}

function ownerError() {
  throw new CoreError(422, 'invalid_record_owner', 'The record is not owned by the publishing machine.');
}
