import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { CoreError } from '../service/identity.mjs';
import { readDurableFile, removeDurableFile, withDurableFileLock, writeDurableFile } from './durable-files.mjs';

export { renameDurableFile as renamePrivateFile } from './durable-files.mjs';

function keyFile(options, name = 'relan-key.json') {
  if (typeof options.localDirectory !== 'string' || !path.isAbsolute(options.localDirectory)) {
    throw new CoreError(422, 'invalid_path', 'The ReLAN key needs the local service directory.');
  }
  return path.join(options.localDirectory, name);
}

// The keys a network has used (task 070, B21e correction). Putting a computer out makes a new key (rotation + 1); the keys before it
// are kept as `previous`, so the history written with them stays readable to the members, and the computers put out are listed in
// `out` with the last sequence of theirs each member accepts. All of it lives in the one private key file.
export const MAX_PREVIOUS_KEYS = 32; // Entries per archive page (also the old flat-file limit).
export const MAX_OUT = 64;
const HEADER_BYTES = 65536;
const PAGE_BYTES = 8192;
const PAGED_FORMAT = 'onem1nd-relan-key-pages-v1';
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const MACHINE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const invalid = () => new CoreError(422, 'invalid_relan_key', 'The ReLAN key is not valid.');

function keyBytes(value) {
  if (Buffer.isBuffer(value) && value.length === 32) return Buffer.from(value);
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)) return Buffer.from(value, 'base64url');
  throw invalid();
}

function rotationOf(value) {
  if (value === undefined || value === null) return 0;
  if (!Number.isSafeInteger(value) || value < 0) throw invalid();
  return value;
}

export function keyringOf(value) {
  if (!value || typeof value.relanId !== 'string' || !ID.test(value.relanId) || typeof value.keyId !== 'string' || !ID.test(value.keyId)) throw invalid();
  if (value.rosterGenesis !== undefined && (typeof value.rosterGenesis !== 'string' || !ID.test(value.rosterGenesis))) throw invalid();
  const rotation = rotationOf(value.rotation);
  const previous = value.previous ?? [];
  const out = value.out ?? [];
  if (!Array.isArray(previous) || !Array.isArray(out) || out.length > MAX_OUT) throw invalid();
  const keys = previous.map(item => {
    if (!item || typeof item.keyId !== 'string' || !ID.test(item.keyId) || item.keyId === value.keyId) throw invalid();
    const itemRotation = rotationOf(item.rotation);
    if (itemRotation >= rotation) throw invalid();
    return { keyId: item.keyId, key: keyBytes(item.key), rotation: itemRotation };
  }).sort((left, right) => right.rotation - left.rotation);
  if (new Set(keys.map(item => item.keyId)).size !== keys.length) throw invalid();
  const removed = out.map(item => {
    if (!item || typeof item.machine !== 'string' || !MACHINE.test(item.machine) || typeof item.at !== 'string' || item.at.length > 40) throw invalid();
    const sequence = item.sequence ?? 0;
    if (!Number.isSafeInteger(sequence) || sequence < 0) throw invalid();
    return { machine: item.machine, rotation: rotationOf(item.rotation), at: item.at, sequence };
  });
  if (new Set(removed.map(item => item.machine)).size !== removed.length) throw invalid();
  return { relanId: value.relanId, keyId: value.keyId, key: keyBytes(value.key), rotation, previous: keys, out: removed,
    ...(value.rosterGenesis !== undefined ? { rosterGenesis: value.rosterGenesis } : {}) };
}

function material(value) {
  if (!value || !Buffer.isBuffer(value.key) || value.key.length !== 32) throw invalid();
  return keyringOf(value);
}

// The keyring as it travels inside a sealed answer: keys as text, the out list as it is.
export function keyringPayload(value, { after = -1 } = {}) {
  return { relanId: value.relanId, keyId: value.keyId, key: value.key.toString('base64url'), rotation: value.rotation ?? 0,
    ...(value.rosterGenesis !== undefined ? { rosterGenesis: value.rosterGenesis } : {}),
    previous: (value.previous ?? []).filter(item => item.rotation > after).map(item => ({ keyId: item.keyId, key: item.key.toString('base64url'), rotation: item.rotation })),
    out: (value.out ?? []).map(item => ({ ...item })) };
}

// Two keyrings of one network joined: the newer current key wins, every key either side held stays readable.
export function mergeKeyrings(current, incoming, { preferIncoming = false } = {}) {
  if (!current) return incoming;
  if (current.relanId !== incoming.relanId) throw invalid();
  if (preferIncoming) {
    // A person's approval chooses the host's current key; local branch keys still read this computer's archived records.
    const rotation = incoming.rotation ?? 0;
    const keys = new Map((incoming.previous ?? []).map(item => [item.keyId, item]));
    for (const item of [...(current.previous ?? []), { keyId: current.keyId, key: current.key, rotation: current.rotation ?? 0 }]) {
      if (item.keyId === incoming.keyId || keys.has(item.keyId)) continue;
      if (rotation === 0) throw new CoreError(409, 'relan_key_conflict', 'The approved ReLAN key cannot preserve this device\'s archived keys at rotation zero.');
      keys.set(item.keyId, { ...item, rotation: Math.min(item.rotation ?? 0, rotation - 1) });
    }
    const previous = [...keys.values()].sort((left, right) => right.rotation - left.rotation);
    return { ...incoming, previous, out: incoming.out ?? [] };
  }
  const newer = (incoming.rotation ?? 0) >= (current.rotation ?? 0) ? incoming : current;
  const older = newer === incoming ? current : incoming;
  const keys = new Map();
  for (const item of [...(older.previous ?? []), ...(newer.previous ?? []), { keyId: older.keyId, key: older.key, rotation: older.rotation ?? 0 }]) {
    if (item.keyId !== newer.keyId && !keys.has(item.keyId)) keys.set(item.keyId, item);
  }
  const previous = [...keys.values()].sort((left, right) => right.rotation - left.rotation);
  if (previous.length && previous[0].rotation >= (newer.rotation ?? 0)) throw new CoreError(409, 'relan_key_conflict', 'The ReLAN key cannot preserve a different current key at the same rotation.');
  return { ...newer, previous, out: newer.out ?? [] };
}

// Every key of the ring by its id: the current one first, then the ones before it.
export function keyOf(value, keyId) {
  if (!value) return null;
  if (value.keyId === keyId) return value.key;
  return value.previous?.find(item => item.keyId === keyId)?.key ?? null;
}

// Low-level callers may perform additional checks on the opened descriptor.
export function readPrivateFile(file, options, read) {
  return readDurableFile(file, { ...options, read });
}

export function readRelanKeyBytes(options = {}) {
  return readDurableFile(keyFile(options), { ...options, privateFile: true, directoryAcl: true,
    validate(info) {
      if (!info.isFile() || info.nlink !== 1 || info.size > HEADER_BYTES && (info.size - HEADER_BYTES) % PAGE_BYTES !== 0
        || typeof process.getuid === 'function' && info.uid !== process.getuid()) {
        throw new CoreError(422, 'unsafe_path', 'The ReLAN key must be a private regular file.');
      }
    },
    pages: { headerBytes: HEADER_BYTES, pageBytes: PAGE_BYTES, header: pagedHeader, page: archivePage, invalid },
    changed: () => new CoreError(409, 'relan_key_changed', 'The ReLAN key changed while reading.'),
  });
}

function pagedHeader(bytes, size) {
  if (bytes[0] !== 0x5b || bytes.at(-1) !== 0x2c) throw invalid();
  const header = JSON.parse(bytes.subarray(1, -1));
  if (header?.format !== PAGED_FORMAT || header.pages !== (size - HEADER_BYTES) / PAGE_BYTES ||
      !Number.isSafeInteger(header.pages) || header.pages < 2 || Object.hasOwn(header, 'previous')) throw invalid();
  return header;
}

function archivePage(bytes, last) {
  if (bytes.at(-1) !== (last ? 0x5d : 0x2c)) throw invalid();
  const keys = JSON.parse(bytes.subarray(0, -1));
  if (!Array.isArray(keys) || !keys.length || keys.length > MAX_PREVIOUS_KEYS || !last && keys.length !== MAX_PREVIOUS_KEYS) throw invalid();
  return keys;
}

function archiveFrame(value, size, prefix, delimiter) {
  const text = Buffer.from(prefix + JSON.stringify(value));
  if (text.length >= size) throw invalid();
  const frame = Buffer.alloc(size, 0x20);
  text.copy(frame);
  frame.write(delimiter, size - 1, 'ascii');
  return frame;
}

export async function loadRelanKey(options = {}) {
  const bytes = await readRelanKeyBytes(options);
  if (bytes === null) return null;
  if (bytes.length > HEADER_BYTES) {
    const header = pagedHeader(bytes.subarray(0, HEADER_BYTES), bytes.length);
    const previous = [];
    for (let offset = HEADER_BYTES; offset < bytes.length; offset += PAGE_BYTES) {
      previous.push(...archivePage(bytes.subarray(offset, offset + PAGE_BYTES), offset + PAGE_BYTES === bytes.length));
    }
    return keyringOf({ ...header, previous });
  }
  const value = JSON.parse(bytes);
  if (value.format !== 'hivem1nd-relan-key-v1' || typeof value.key !== 'string'
    || !/^[A-Za-z0-9_-]{43}$/.test(value.key)) throw new CoreError(422, 'invalid_relan_key', 'The saved ReLAN key is not valid.');
  const saved = material({ ...value, key: Buffer.from(value.key, 'base64url') });
  if (value.initialRoster !== undefined) Object.defineProperty(saved, 'initialRoster', { value: value.initialRoster });
  return saved;
}

async function writeRelanKey(options, value, initialRoster) {
  const saved = material(value);
  const payload = keyringPayload(saved);
  if (payload.previous.length <= MAX_PREVIOUS_KEYS) {
    const record = { format: 'hivem1nd-relan-key-v1', ...payload };
    if (initialRoster !== undefined) record.initialRoster = initialRoster;
    await writePrivateJson(options, 'relan-key.json', record);
    if (initialRoster !== undefined) Object.defineProperty(saved, 'initialRoster', { value: initialRoster });
  } else {
    // One durable replacement commits the header and every page. Readers holding the old
    // file see the old generation, and removing the private file removes the entire archive.
    const { previous, ...current } = payload;
    const pages = Math.ceil(previous.length / MAX_PREVIOUS_KEYS);
    const frames = [archiveFrame({ format: PAGED_FORMAT, pages, ...current }, HEADER_BYTES, '[', ',')];
    for (let i = 0; i < previous.length; i += MAX_PREVIOUS_KEYS) {
      const end = i + MAX_PREVIOUS_KEYS;
      frames.push(archiveFrame(previous.slice(i, end), PAGE_BYTES, '', end >= previous.length ? ']' : ','));
    }
    await writeDurableFile(keyFile(options), Buffer.concat(frames), { ...options, privateFile: true });
  }
  return saved;
}

export async function saveRelanKey(options = {}, value) {
  return withDurableFileLock(keyFile(options), () => writeRelanKey(options, value));
}

export function finishInitialRelanKey(options, first) {
  return withDurableFileLock(keyFile(options), async () => {
    const current = await loadRelanKey(options);
    if (current?.relanId !== first.relanId) throw new CoreError(409, 'relan_key_changed', 'The initial ReLAN key changed.');
    if (!current.initialRoster) return current;
    if (current.keyId !== first.keyId || current.initialRoster.signature !== first.initialRoster.signature) throw invalid();
    return writeRelanKey(options, current);
  });
}

export async function createRelanKey(options = {}, proposed) {
  return withDurableFileLock(keyFile(options), async () => {
    const existing = await loadRelanKey(options);
    if (existing) return existing;
    try {
      const first = proposed ?? {
        relanId: randomUUID(), keyId: randomUUID(), key: randomBytes(32),
      };
      const initialRoster = await options.firstRoster?.(first);
      return await writeRelanKey({ ...options, exclusive: true }, first, initialRoster);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const winner = await loadRelanKey(options);
      if (!winner) throw error;
      return winner;
    }
  });
}

export function removeRelanKey(options = {}) {
  return removeDurableFile(keyFile(options), options);
}

export function removePrivateJson(options, name) {
  return removeDurableFile(keyFile(options, name), options);
}

export function writePrivateJson(options, name, value, beforeRename) {
  return writeDurableFile(keyFile(options, name), JSON.stringify(value) + '\n', { ...options, privateFile: true, beforeRename });
}

export async function readPrivateJson(options, name, limit = 65536, { invalidAsNull = false } = {}) {
  const bytes = await readDurableFile(keyFile(options, name), { ...options, privateFile: true,
    validate(info) {
      if (!info.isFile() || info.nlink !== 1 || typeof process.getuid === 'function' && info.uid !== process.getuid()) {
        throw new CoreError(422, 'unsafe_path', 'A ReLAN private file must be a private regular file.');
      }
      if (info.size <= limit) return true;
      if (invalidAsNull) return false;
      throw new CoreError(422, 'unsafe_path', 'A ReLAN private file must be a private regular file.');
    },
  });
  if (bytes === null) return null;
  try { return JSON.parse(bytes); } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (invalidAsNull) return null;
    throw new CoreError(422, 'invalid_relan_key', 'A ReLAN private file is not valid.');
  }
}
