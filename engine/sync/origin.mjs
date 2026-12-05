import { watch } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';
import { CLIENTS, CoreError, canonicalJson, hashBytes, validateMachineName } from '../service/identity.mjs';
import { listDurableDirectory, readDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { decodePack, encodePack, MAX_PACK_BYTES, packFileName, validateHead } from './pack.mjs';
import { acceptedRoster } from '../relay/record-auth.mjs';
import { headAuthorized, headDigest, memberOf, readmissionHistoryBytes, signHead, validateRoster, verifySignature } from '../relan/roster.mjs';
import { openMemberIdentity } from '../relan/rekey.mjs';

const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const writers = new Map();

// Publication and transport copies share a writer so an older head cannot replace a newer one.
export async function withOriginWrite(directory, machine, run) {
  const resolved = path.join(path.resolve(directory), 'machines', validateMachineName(machine));
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const previous = writers.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(run);
  writers.set(key, pending);
  try {
    return await pending;
  } finally {
    if (writers.get(key) === pending) writers.delete(key);
  }
}

export function openOrigin({ store, paths, now = () => Date.now(), machine, keyProvider = null } = {}) {
  if (!store || !paths?.origin || !paths?.localDirectory || !machine) {
    throw new CoreError(500, 'internal_error', 'An origin needs a store, a folder, and a machine.');
  }
  const origin = {
    store,
    paths,
    now,
    machine: validateMachineName(machine),
    keyProvider,
    fault: null,
    watchers: [],
    closeWatch: null,
  };
  origin.readJournalPack = (sequence) => withOriginWrite(paths.origin, origin.machine, async () => {
    const journal = await readJournal(origin);
    if (journal?.sequence !== sequence) return null;
    if (journal.phase === 'committed') return readCommittedPack(origin, journal, await readHead(origin, origin.machine));
    return readOriginPack(origin, origin.machine, sequence);
  });
  return origin;
}

export function callbackOrigin({ sync, invoke, encode, decode, report }) {
  const directory = path.join(sync.paths.localDirectory, 'outgoing');
  const local = (sequence) => path.join(directory, 'packs', packFileName(sequence));
  const journal = async () => {
    const bytes = await readPublicationFile(path.join(directory, 'publication.json'));
    return bytes ? JSON.parse(bytes) : null;
  };
  const save = (value) => writeDurable(sync.store, path.join(directory, 'publication.json'),
    Buffer.from(`${canonicalJson(value)}\n`), [sync.paths.localDirectory]);
  return {
    callbackBased: true,
    machine: sync.machine,
    recoverOnResume: true,
    readJournalBytes: () => readPublicationFile(path.join(directory, 'publication.json')),
    hasLocalPacks: async () => (await listDurableDirectory(path.join(directory, 'packs'))).length > 0,
    encodePack: encode,
    decodePack: decode,
    readJournalPack: (sequence) => readPublicationFile(local(sequence)),
    publicationBlocked: async () => (await journal())?.phase === 'quarantined',
    async listMachines() {
      const machines = await invoke('listMachines', []);
      if (!Array.isArray(machines) || machines.length > 10000) throw new CoreError(422, 'invalid_pack', 'The machine list is not valid.');
      const valid = new Set();
      for (const machine of machines) {
        try { valid.add(validateMachineName(machine)); }
        catch (error) { report?.(error, 'listMachines', null); }
      }
      return [...valid];
    },
    async readHead(machine) {
      const head = await invoke('readHead', [machine], machine);
      const previous = machine === sync.machine ? await journal() : null;
      if (head === null) {
        if (previous?.phase === 'committed') throw new CoreError(503, 'head_pending', 'The published head is not visible.');
        return null;
      }
      const verified = validateHead(head, { machine });
      if (previous?.phase === 'committed') {
        const committed = verified.packs.find((pack) => pack.sequence === previous.sequence);
        if (!committed) throw new CoreError(503, 'head_pending', 'The published head is not visible.');
        if (committed.hash !== previous.packHash) throw new CoreError(422, 'corrupt_resource', 'The committed digest changed.');
      }
      return verified;
    },
    readPack: (machine, sequence) => invoke('readPack', [machine, sequence], machine, sequence),
    async preparePublication(bytes, charge) {
      const packHash = hashBytes(bytes);
      const previous = await journal();
      if (previous?.phase === 'prepared') {
        if (previous.packHash !== packHash) throw new CoreError(409, 'revision_conflict', 'A prepared publication is immutable.');
        return;
      }
      const decoded = await decode(bytes);
      const sequence = decoded.header.sequence;
      if (decoded.header.machine !== sync.machine || previous && sequence !== previous.sequence + 1) {
        throw new CoreError(409, 'revision_conflict', 'A publication must retain its writer sequence.');
      }
      await writeDurable(sync.store, local(sequence), bytes, [sync.paths.localDirectory]);
      await save({ format: 'hivem1nd-publication-v1', phase: 'prepared', sequence, packHash, bytes: bytes.length,
        ids: decoded.changes.map((change) => change.id), charge });
    },
    async publishPack(bytes) {
      const current = await journal();
      const digest = hashBytes(bytes);
      if (!current || current.packHash !== digest) throw new CoreError(409, 'revision_conflict', 'The durable publication does not match.');
      if (current.phase === 'committed') {
        sync.ackScope = current.ackScope;
        return current;
      }
      const packet = { machine: sync.machine, sequence: current.sequence, digest, bytes };
      const ack = await invoke('publishPack', [packet], sync.machine, current.sequence);
      if (ack?.machine !== packet.machine || ack?.sequence !== packet.sequence || ack?.digest !== digest
        || !['filesystem', 'provider-confirmed'].includes(ack?.ackScope)) {
        throw new CoreError(422, 'invalid_ack', 'The publication acknowledgment does not match.');
      }
      await save({ ...current, phase: 'committed', ackScope: ack.ackScope });
      sync.ackScope = ack.ackScope;
      return ack;
    },
  };
}

export async function publishPack(origin, packBytes) {
  return withOriginWrite(origin.paths.origin, origin.machine, () => publishPackLocked(origin, packBytes));
}

// A returning publisher may endorse its unsigned history after authenticated enrollment.
// Older private commits prove only the last pack and any earlier packs its verified dependencies name.
export function adoptLegacyHead(origin, roster, identity, { historyProof, firstRoster, keyProvider = origin.keyProvider } = {}) {
  return withOriginWrite(origin.paths.origin, origin.machine, async () => {
    const member = memberOf(roster, origin.machine);
    if (!member || member.key !== identity.public || member.sign !== identity.signPublic) return;
    const head = await readHead(origin, origin.machine);
    if (!head || head.signature || headAuthorized(head, roster) || !head.sequence) return;
    const digest = headDigest(head);
    const cutoff = verifySignature(roster.hostKey, readmissionHistoryBytes(roster, origin.machine, digest), historyProof);
    // A private draft may have advanced while this writer was out. Only an approved first admission may use local evidence alone.
    if (!cutoff && (member.rejoined || !verifySignature(roster.hostKey, readmissionHistoryBytes(roster, origin.machine, null), historyProof))) return;
    const first = firstRoster && validateRoster(firstRoster);
    const checkpoint = first?.version === 1 && first.relanId === roster.relanId && first.host === origin.machine &&
      first.hostKey === identity.signPublic && headAuthorized(head, first);
    const journal = cutoff || checkpoint ? null : await readJournal(origin);
    if (!cutoff && !checkpoint && (journal?.format !== 'hivem1nd-publication-v1' || journal.phase !== 'committed' || journal.sequence !== head.sequence ||
      journal.file !== head.packs.at(-1).file || journal.bytes !== head.packs.at(-1).bytes || journal.packHash !== head.packs.at(-1).hash)) return;
    const known = new Map([[head.sequence, head.packs.at(-1).hash]]);
    const committedHead = cutoff || checkpoint || journal.headDigest === digest;
    if (!committedHead && head.packs.length !== head.sequence) return;
    for (let index = head.packs.length - 1; index >= 0; index--) {
      const entry = head.packs[index];
      if (!committedHead && known.get(entry.sequence) !== entry.hash) return;
      const bytes = await readOriginPack(origin, origin.machine, entry.sequence);
      if (!bytes || bytes.length !== entry.bytes || hashBytes(bytes) !== entry.hash) return;
      if (committedHead) continue;
      const pack = decodePack(bytes, { machine: origin.machine, keyProvider });
      if (pack.header.sequence !== entry.sequence) return;
      for (const dependency of pack.dependencies) {
        if (dependency.machine === origin.machine && dependency.sequence < entry.sequence) {
          if (known.has(dependency.sequence) && known.get(dependency.sequence) !== dependency.packHash) return;
          known.set(dependency.sequence, dependency.packHash);
        }
      }
    }
    const expected = canonicalJson(head);
    const beforeRename = async () => {
      const current = await readHead(origin, origin.machine);
      if (acceptedRoster(origin.paths)?.signature !== roster.signature || canonicalJson(current) !== expected) {
        throw Object.assign(new Error('The approved history changed before adoption.'), { code: 'ESTALE' });
      }
    };
    const adopted = committedHead ? head : { ...head, updatedAt: new Date(origin.now()).toISOString() };
    const signed = signHead(adopted, { relanId: roster.relanId, identity });
    try { await writeJson(origin, headPath(origin, origin.machine), signed, beforeRename); }
    catch (error) { if (error.code !== 'ESTALE') throw error; }
  });
}

async function publishHead(origin, next, previous) {
  const roster = acceptedRoster(origin.paths);
  if (roster) {
    if (!memberOf(roster, origin.machine)?.sign || previous && !headAuthorized(previous, roster)) {
      throw new CoreError(403, 'record_writer_refused', 'The network roster does not authorize this history.');
    }
    const identity = await openMemberIdentity({ localDirectory: origin.paths.localDirectory, store: origin.store });
    if (identity.signPublic !== memberOf(roster, origin.machine).sign) throw new CoreError(403, 'record_writer_refused', 'The machine identity does not match its membership.');
    next = signHead(next, { relanId: roster.relanId, identity });
  }
  await writeJson(origin, headPath(origin, origin.machine), next);
}

async function publishPackLocked(origin, packBytes) {
  const bytes = Buffer.isBuffer(packBytes) ? packBytes : Buffer.from(packBytes);
  const digest = hashBytes(bytes);
  const head = await readHead(origin, origin.machine);
  const journal = await readJournal(origin);
  let sequence = (head?.sequence ?? 0) + 1;
  if (journal?.phase === 'prepared') {
    const existing = await readFileIfRegular(packPath(origin, origin.machine, journal.sequence));
    if (existing && hashBytes(existing) !== journal.packHash) {
      throw new CoreError(409, 'revision_conflict', 'A prepared pack sequence cannot be reused for different bytes.');
    }
    if (digest !== journal.packHash) {
      throw new CoreError(409, 'revision_conflict', 'A prepared pack sequence cannot be reused for different bytes.');
    }
    sequence = journal.sequence;
  } else if (journal?.phase === 'committed' && journal.packHash === digest) {
    await readCommittedPack(origin, journal, head);
    return { sequence: journal.sequence, hash: digest, bytes: bytes.length, replayed: true };
  }
  const decoded = decodePack(bytes, { keyProvider: origin.keyProvider });
  await validateProjectPublication(origin, decoded.changes);
  if (decoded.header.machine !== origin.machine) {
    throw new CoreError(422, 'invalid_record_owner', 'The pack machine does not match the origin.');
  }
  if (decoded.header.sequence !== sequence) {
    throw new CoreError(409, 'revision_conflict', 'The pack sequence is not the next origin sequence.');
  }
  if (head?.packs?.some((item) => item.sequence === sequence && item.hash !== digest)) {
    throw new CoreError(409, 'revision_conflict', 'A committed pack sequence cannot be reused for different bytes.');
  }
  // B21e security 5: a pack sealed while a put-out was unsettled is sealed again under the new key (resealPacks), which changes its
  // digest. A publication prepared before that names the old digest; it is prepared again instead of committing a broken dependency.
  if (journal?.phase !== 'prepared') {
    for (const dependency of decoded.dependencies) {
      if (dependency.machine !== origin.machine) continue;
      const listed = head?.packs?.find((item) => item.sequence === dependency.sequence);
      if (!listed || listed.hash !== dependency.packHash) {
        throw Object.assign(new CoreError(409, 'dependency_changed', 'An earlier pack of this device changed; the publication is prepared again.'), { retryable: true });
      }
    }
  }
  const filename = packFileName(sequence);
  // Carry a private witness through a prepared retry only if the entire preceding head was already witnessed.
  const previousDigest = head && headDigest(head);
  // A single-entry legacy head is also fully covered by its private commit.
  // Preserve that evidence before the next independent pack replaces the journal.
  const first = head?.sequence === 1 && head.packs.length === 1 && head.packs[0];
  const witnessed = !head ? sequence === 1 :
    (journal?.phase === 'prepared' ? journal.previousHeadDigest : journal?.headDigest) === previousDigest ||
    first && journal?.phase === 'committed' && journal.format === 'hivem1nd-publication-v1' &&
      journal.sequence === first.sequence && journal.file === first.file && journal.bytes === first.bytes && journal.packHash === first.hash;
  await writeJson(origin, journalPath(origin), {
    format: 'hivem1nd-publication-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    phase: 'prepared',
    sequence,
    packHash: digest,
    bytes: bytes.length,
    file: filename,
    ...(witnessed && head ? { previousHeadDigest: previousDigest } : {}),
  });
  await placePack(origin, sequence, bytes, digest);
  if (origin.fault === 'before-head') {
    origin.fault = null;
    throw new CoreError(500, 'injected_crash', 'Injected crash before the head was replaced.');
  }
  const packs = [...(head?.packs ?? []), { sequence, file: filename, hash: digest, bytes: bytes.length }];
  const next = {
    format: 'hivem1nd-head-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    machine: origin.machine,
    sequence,
    updatedAt: new Date(origin.now()).toISOString(),
    packs,
  };
  validateHead(next, { machine: origin.machine, previous: head ?? undefined, packBytes: bytes, sequence });
  await publishHead(origin, next, head);
  await writeJson(origin, journalPath(origin), {
    format: 'hivem1nd-publication-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    phase: 'committed',
    sequence,
    packHash: digest,
    bytes: bytes.length,
    file: filename,
    ...(witnessed ? { headDigest: headDigest(next) } : {}),
  });
  if (origin.fault === 'after-head') {
    origin.fault = null;
    throw new CoreError(500, 'injected_crash', 'Injected crash after the head was committed.');
  }
  return { sequence, hash: digest, bytes: bytes.length, replayed: false };
}

// B21e security 5: the packs of this machine sealed with `from` (a key held only here while a removal was unsettled) are sealed again
// with `keyId`, the network key that replaced the removed computer's, and the head names their new digests. Nothing sealed with `from`
// ever left this computer, so no reader holds the old digests. A durable transition links each replacement to the committed pack.
// `commit` runs under the same writer lock once the head is written, so no publication sealed with `from` lands after it.
export async function resealPacks(origin, { from, keyId, keyProvider, commit = null }) {
  if (origin.callbackBased) return { resealed: 0, pending: (await journalState(origin)).pending };
  return withOriginWrite(origin.paths.origin, origin.machine, async () => {
    const { pending, journal, head } = await journalState(origin, { keyId, keyProvider });
    if (pending) return { resealed: 0, pending: true };
    const renamed = new Map();
    const packs = [];
    for (const entry of head?.packs ?? []) {
      const file = packPath(origin, origin.machine, entry.sequence);
      const bytes = await readFileIfRegular(file);
      if (!bytes) throw new CoreError(409, 'missing_pack', 'A pack of this device is missing.');
      const digest = hashBytes(bytes);
      if (digest !== entry.hash && !await matchesReseal(origin, keyId, entry, { hash: digest, bytes: bytes.length })) {
        throw new CoreError(422, 'corrupt_resource', 'The committed pack bytes do not match the head.');
      }
      // The key a pack is sealed with is named in its plain header: a pack that names neither key nor a moved dependency stays.
      if (digest === entry.hash && renamed.size === 0 && !bytes.includes(Buffer.from(from))) { packs.push(entry); continue; }
      const decoded = decodePack(bytes, { machine: origin.machine, keyProvider });
      if (decoded.header.sequence !== entry.sequence) throw new CoreError(422, 'corrupt_resource', 'The pack sequence does not match the head.');
      const sealedBy = decoded.header.encryption.keyId ?? null;
      const dependencies = decoded.dependencies.map((item) => item.machine === origin.machine && renamed.has(item.packHash)
        ? { ...item, packHash: renamed.get(item.packHash) } : item);
      const moved = dependencies.some((item, index) => item.packHash !== decoded.dependencies[index].packHash);
      let next = bytes;
      if (sealedBy === from || moved) {
        next = encodePack({ machine: origin.machine, sequence: entry.sequence, changes: decoded.changes,
          objects: [...decoded.objects].map(([hash, raw]) => ({ hash, raw })), dependencies, transactions: decoded.transactions,
          encryption: sealedBy === from ? { algorithm: 'aes-256-gcm', keyId } : sealedBy ? { algorithm: 'aes-256-gcm', keyId: sealedBy } : { algorithm: 'none' }, keyProvider });
        await writeJson(origin, resealPath(origin, entry.sequence), {
          machine: origin.machine, keyId, sequence: entry.sequence,
          previousHash: entry.hash, previousBytes: entry.bytes, packHash: hashBytes(next), bytes: next.length,
        });
        await writeDurable(origin.store, file, next, originRoots(origin));
      }
      const hash = hashBytes(next);
      if (hash !== entry.hash) renamed.set(entry.hash, hash);
      packs.push(hash === entry.hash ? entry : { ...entry, hash, bytes: next.length });
    }
    if (renamed.size > 0) {
      await publishHead(origin, { format: head.format, machine: head.machine, sequence: head.sequence, updatedAt: head.updatedAt, packs }, head);
    }
    if (journal) {
      const entry = packs.find((item) => item.sequence === journal.sequence);
      if (entry.hash !== journal.packHash) {
        await writeJson(origin, journalPath(origin), { ...journal, packHash: entry.hash, bytes: entry.bytes });
      }
    }
    await commit?.();
    return { resealed: renamed.size, pending: false };
  });
}

async function validateProjectPublication(origin, changes) {
  const { projectPathSet } = await import('./store.mjs');
  for (const change of changes) {
    if (change.target.kind !== 'project') continue;
    const project = (origin.store.projects ?? []).find((item) => item.name === change.target.project);
    if (!project) continue;
    const allowed = await projectPathSet(project, { mind: origin.store.mindPath });
    if (allowed.has(change.target.path)) continue;
    const bytes = change.transactionId ? await readPublicationFile(path.join(origin.paths.localDirectory, 'transactions', `${change.transactionId}.json`)) : null;
    const journal = bytes ? JSON.parse(bytes) : null;
    const verified = journal?.entries?.some((entry) => entry.target?.project === change.target.project && entry.target.path === change.target.path
      && (entry.operation ?? 'put') === change.operation && entry.afterRevision === change.hash && entry.beforeRevision === change.baseHash);
    if (!verified) throw new CoreError(422, 'invalid_pack', 'The publication target is not an eligible record.');
  }
}

export function prepareServiceBeat(machine, beat) {
  if (!beat || beat.format !== 'hivem1nd-service-v1' || beat.machine !== machine) { // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    throw new CoreError(422, 'invalid_record_owner', 'A machine publishes only its own heartbeat.');
  }
  if (beat.state !== 'running' && beat.state !== 'stopped') throw new CoreError(422, 'invalid_body', 'The heartbeat state is not valid.');
  if (!TIME.test(beat.heartbeatAt ?? '') || !TIME.test(beat.startedAt ?? '')) throw new CoreError(422, 'invalid_body', 'The heartbeat time must be UTC.');
  return {
    format: 'hivem1nd-service-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    machine,
    state: beat.state,
    version: beat.version,
    heartbeatAt: beat.heartbeatAt,
    startedAt: beat.startedAt,
    clients: heartbeatClients(beat.clients),
  };
}

export async function publishBeat(origin, beat) {
  const record = prepareServiceBeat(origin.machine, beat);
  await writeJson(origin, path.join(machineDir(origin, origin.machine), 'service.json'), record);
  return record;
}

function heartbeatClients(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const records = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || !CLIENTS.includes(item.id) || seen.has(item.id)) continue;
    if (typeof item.enabled !== 'boolean' || typeof item.installed !== 'boolean') continue;
    seen.add(item.id);
    records.push({ id: item.id, enabled: item.enabled, installed: item.installed });
  }
  return records;
}

export async function readHead(origin, machine) {
  if (origin.callbackBased) return origin.readHead(machine);
  const owner = validateMachineName(machine);
  const bytes = await readPublicationFile(headPath(origin, owner));
  if (!bytes) return null;
  return validateHead(bytes, { machine: owner });
}

export async function readOriginPack(origin, machine, sequence) {
  if (origin.callbackBased) return origin.readPack(machine, sequence);
  const owner = validateMachineName(machine);
  return readFileIfRegular(packPath(origin, owner, sequence));
}

export function watchOrigin(origin, listener, { debounceMs = 50 } = {}) {
  if (typeof listener !== 'function') throw new CoreError(422, 'invalid_body', 'The origin watcher needs a listener.');
  const machines = path.join(origin.paths.origin, 'machines');
  let timer = null;
  let closed = false;
  const watchers = [];
  const schedule = (kind) => {
    if (closed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (!closed) listener({ type: kind });
    }, debounceMs);
    timer.unref?.();
  };
  const arm = (directory) => {
    try {
      const watcher = watch(directory, { persistent: false, recursive: process.platform === 'win32' || process.platform === 'darwin' }, (_event, filename) => {
        const name = filename ? String(filename) : '';
        if (!name) {
          schedule('rescan');
          return;
        }
        if (name.endsWith('.tmp') || name.startsWith('.')) return;
        schedule('origin');
      });
      watcher.on('error', () => {
        watcher.close();
        schedule('restart');
        if (!closed) arm(directory);
      });
      watchers.push(watcher);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  };
  origin.closeWatch = async () => {
    closed = true;
    if (timer) clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    origin.watchers = [];
    origin.closeWatch = null;
  };
  origin.watchers = watchers;
  listener({ type: 'reconcile' });
  arm(machines);
  return origin.closeWatch;
}

export async function closeOrigin(origin) {
  if (origin.closeWatch) await origin.closeWatch();
}

export async function writeDurable(store, file, bytes, roots, beforeRename) {
  const resolved = path.resolve(file);
  const allowed = (roots ?? []).filter(Boolean).some((root) => isInside(root, resolved));
  if (!allowed) throw new CoreError(422, 'unsafe_path', 'Refusing to write outside the mind, origin, or registered project.');
  if (store.confineRoot && !isInside(store.confineRoot, resolved)) throw new CoreError(422, 'unsafe_path', 'Refusing to write outside the test root.');
  await writeDurableFile(resolved, bytes, { store, mode: 0o666, directoryMode: 0o777, beforeRename });
  store.writes?.push(resolved);
  return resolved;
}

async function placePack(origin, sequence, bytes, digest) {
  const file = packPath(origin, origin.machine, sequence);
  const existing = await readFileIfRegular(file);
  if (existing) {
    if (hashBytes(existing) !== digest) throw new CoreError(409, 'revision_conflict', 'A committed pack sequence cannot be reused for different bytes.');
    return file;
  }
  return writeDurable(origin.store, file, bytes, originRoots(origin));
}

async function writeJson(origin, file, value, beforeRename) {
  await writeDurable(origin.store, file, Buffer.from(`${canonicalJson(value)}\n`, 'utf8'), originRoots(origin), beforeRename);
}

async function readJournal(origin) {
  const bytes = await readPublicationFile(journalPath(origin));
  if (!bytes) return null;
  const journal = JSON.parse(bytes.toString('utf8'));
  if (journal?.phase !== 'prepared' && journal?.phase !== 'committed') {
    throw new CoreError(422, 'corrupt_resource', 'The publication phase is not valid.');
  }
  return journal;
}

async function readCommittedPack(origin, journal, head) {
  const entry = head?.packs.find((item) => item.sequence === journal.sequence);
  if (journal.format !== 'hivem1nd-publication-v1' || !entry || entry.file !== journal.file
    || entry.hash !== journal.packHash || entry.bytes !== journal.bytes) {
    throw new CoreError(422, 'corrupt_resource', 'The committed publication does not match the head.');
  }
  const bytes = await readOriginPack(origin, origin.machine, entry.sequence);
  if (!bytes || bytes.length !== entry.bytes || hashBytes(bytes) !== entry.hash) {
    throw new CoreError(422, 'corrupt_resource', 'The committed publication does not match the pack.');
  }
  return bytes;
}

async function matchesReseal(origin, keyId, previous, replacement) {
  const record = await readPublicationFile(resealPath(origin, previous.sequence))
    ?? await readPublicationFile(resealPath(origin));
  if (!record) return false;
  const reseal = JSON.parse(record);
  return reseal?.machine === origin.machine && reseal.keyId === keyId && reseal.sequence === previous.sequence
    && reseal.previousHash === previous.hash && reseal.previousBytes === previous.bytes
    && reseal.packHash === replacement.hash && reseal.bytes === replacement.bytes;
}

// A folder pass can settle only when the head lists every pack file and confirms any committed journal.
// If resealing wrote the head before it stopped, the recorded digest change and verified bytes allow the journal update.
// - any other phase, malformed or zero-byte contents, or a failed read of the journal, the head or the pack listing stays pending.
// A callback origin keeps no head here: no journal settles only with no local outgoing pack, and a journal only as a complete
// committed record.
const PACK_NAME = /^\d{12}\.pack$/;

async function journalState(origin, { keyId, keyProvider } = {}) {
  const pending = { pending: true, journal: null };
  try {
    const bytes = await (origin.callbackBased ? origin.readJournalBytes() : readPublicationFile(journalPath(origin)));
    let journal = null;
    if (bytes) {
      try { journal = JSON.parse(bytes.toString('utf8')); } catch { return pending; }
      if (journal?.phase !== 'committed' || !Number.isSafeInteger(journal.sequence) || journal.sequence < 1
        || typeof journal.packHash !== 'string' || journal.packHash.length === 0) return pending;
    }
    if (origin.callbackBased) return journal || !await origin.hasLocalPacks() ? { pending: false, journal } : pending;
    const head = await readHead(origin, origin.machine);
    const listed = new Set(head?.packs.map((item) => item.file));
    const names = await listDurableDirectory(path.join(machineDir(origin, origin.machine), 'packs'));
    if (names.some((name) => {
      const file = process.platform === 'win32' ? name.toLowerCase() : name;
      return PACK_NAME.test(file) && !listed.has(file);
    })) return pending;
    if (journal) {
      const entry = head?.packs.find((item) => item.sequence === journal.sequence);
      if (!entry) return pending;
      if (entry.hash !== journal.packHash) {
        if (!keyId || journal.format !== 'hivem1nd-publication-v1' || journal.file !== entry.file
          || !/^[0-9a-f]{64}$/.test(journal.packHash) || !Number.isSafeInteger(journal.bytes)
          || journal.bytes < 8 || journal.bytes > MAX_PACK_BYTES) return pending;
        if (!await matchesReseal(origin, keyId, { ...entry, hash: journal.packHash, bytes: journal.bytes }, entry)) return pending;
        const pack = await readFileIfRegular(packPath(origin, origin.machine, journal.sequence));
        if (!pack || pack.length !== entry.bytes || hashBytes(pack) !== entry.hash) return pending;
        const { header } = decodePack(pack, { machine: origin.machine, keyProvider });
        if (header.sequence !== entry.sequence) return pending;
      }
    }
    return { pending: false, journal, head };
  } catch {
    return pending;
  }
}

async function readFileIfRegular(file) {
  return readDurableFile(file, { regularOnly: true });
}

function readPublicationFile(file) {
  return readDurableFile(file, { validate(info) {
    if (!info.isFile()) throw new CoreError(422, 'unsafe_path', 'A publication record must be a regular file.');
  } });
}

function originRoots(origin) {
  return [origin.paths.origin, origin.paths.localDirectory, origin.store.confineRoot];
}

function machineDir(origin, machine) {
  return path.join(origin.paths.origin, 'machines', machine);
}

function headPath(origin, machine) {
  return path.join(machineDir(origin, machine), 'head.json');
}

function packPath(origin, machine, sequence) {
  return path.join(machineDir(origin, machine), 'packs', packFileName(sequence));
}

function journalPath(origin) {
  return path.join(origin.paths.localDirectory, 'outgoing', 'publication.json');
}

function resealPath(origin, sequence) {
  const filename = sequence === undefined ? 'publication-reseal.json' : `publication-reseal-${sequence}.json`;
  return path.join(origin.paths.localDirectory, 'outgoing', filename);
}

function isInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

export async function listMachineNames(origin) {
  if (origin.callbackBased) return origin.listMachines();
  const directory = path.join(origin.paths.origin, 'machines');
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') return [];
    throw error;
  }
  return entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).map((entry) => entry.name);
}
