import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { lstat, mkdir, open, opendir, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { hasExclusiveReader, readDurableFile } from '../relan/durable-files.mjs';
import { CoreError, canonicalJson, hashBytes, validateMachineName } from '../service/identity.mjs';
import { assertNoLinks } from '../service/paths.mjs';
import { withOriginWrite, writeDurable } from './origin.mjs';
import { decodePack, MAX_PACK_BYTES, packFileName, validateHead } from './pack.mjs';

const CORRUPT_PACK_ERRORS = new Set(['invalid_pack', 'invalid_json', 'corrupt_resource', 'invalid_record_owner', 'resource_too_large', 'pack_too_large']);
const uploadWriters = new Map();

// A transport lists complete heads and reads/writes immutable packs by machine and sequence.
// writeHead publishes only after its packs are durable. waitForChange is optional;
// getTransport is synchronous and a changed instance makes this pass retryable.
// `admits(machine, sequence)` says whether history of a machine up to that sequence is taken: a computer put out of the network (ReLAN,
// task 070 B21e correction) has nothing new taken past the last sequence its network held. A head beyond that is passed over on both sides.
// `verifyHead(head)` (B21e security) says whether a head newer than the one held was written by the machine it names; one that was not
// is passed over, in both directions, for that machine. `signHead(head)` signs this machine's own head as it leaves.
// `refuseUnverified` (F3b): a pass that must bring everything the remote holds (a join's import) fails instead, naming the head and
// its computer, so the caller can try again rather than take an incomplete history as complete.
// Author proofs (B21e security 2): under `verifyHead`, the head a pass copies is the proof of the packs it lists. Bytes that no head
// commits yet and that differ from them (an orphan left by an upload without a proof) are replaced, on either side, instead of
// stopping the publication; the transport is shown the proof first (`proposeHead`) or with each pack.
export async function replicate({ origin, transport = null, getTransport = null, keyProvider = null, admits = null, verifyHead = null, signHead = null,
  refuseUnverified = false } = {}) {
  if (!origin?.paths?.origin || !origin.store || !origin.machine) {
    throw new CoreError(500, 'internal_error', 'Replication needs a local mirror origin.');
  }
  const machine = validateMachineName(origin.machine);
  const selected = getTransport ? getTransport() : transport;
  for (const method of ['listHeads', 'readPack', 'writePack', 'writeHead']) {
    if (typeof selected?.[method] !== 'function') throw new CoreError(500, 'internal_error', `The transport needs ${method}.`);
  }
  const local = openFolderTransport({ directory: origin.paths.origin, store: origin.store, keyProvider,
    admitWrite: (owner, sequence, proof) => (!admits || admits(owner, sequence)) && (!verifyHead || proof && verifyHead(proof)) });
  const checkTransport = () => {
    if (getTransport && getTransport() !== selected) throw new CoreError(409, 'transport_changed', 'The replication transport changed; retry with the current host.');
  };
  const call = async (target, method, ...args) => {
    checkTransport();
    const result = await target[method](...args);
    checkTransport();
    return result;
  };
  const admitted = heads => {
    if (typeof admits !== 'function') return heads;
    for (const [owner, head] of [...heads]) if (!admits(owner, head.sequence)) heads.delete(owner);
    return heads;
  };
  const localHeads = admitted(headsByMachine(await call(local, 'listHeads')));
  const remoteHeads = admitted(headsByMachine(await call(selected, 'listHeads')));
  if (typeof verifyHead === 'function') {
    for (const [owner, head] of localHeads) {
      if (owner !== machine && !verifyHead(head)) localHeads.delete(owner);
    }
    for (const [owner, head] of [...remoteHeads]) {
      if (owner === machine || (localHeads.get(owner)?.sequence ?? -1) >= head.sequence) continue;
      if (verifyHead(head)) continue;
      if (refuseUnverified) {
        throw new CoreError(409, 'head_refused', `The head of ${owner} at sequence ${head.sequence} was refused: its author is not proven by the network roster.`,
          { machine: owner, sequence: head.sequence });
      }
      remoteHeads.delete(owner);
      localHeads.delete(owner);
    }
  }
  const result = { pushed: 0, pulled: 0, headsPushed: 0, headsPulled: 0 };
  let writesAllowed = true;
  const canWrite = owner => writesAllowed && (typeof selected.canWriteMachine !== 'function' || selected.canWriteMachine(owner));
  const publish = async (method, ...args) => {
    const [owner, sequence] = method === 'writeHead' ? [args[0].machine, args[0].sequence] : args;
    if (admits && !admits(owner, sequence)) return false;
    try { await call(selected, method, ...args); return true; }
    catch (error) {
      // Losing Relay+ leaves reads and local application available in this same pass.
      if (error?.code !== 'relayplus_required') throw error;
      writesAllowed = false;
      return false;
    }
  };
  // Publish local work before a slow foreign history can delay its availability to other members.
  const machines = [...new Set([...localHeads.keys(), ...remoteHeads.keys()])].sort((left, right) => Number(right === machine) - Number(left === machine) || left.localeCompare(right, 'en'));
  for (const owner of machines) {
    const localHead = localHeads.get(owner);
    const remoteHead = remoteHeads.get(owner);
    if (localHead && remoteHead) compatibleHeads(localHead, remoteHead);
    if (owner === machine && !localHead) continue;
    const head = owner === machine || (localHead?.sequence ?? -1) >= (remoteHead?.sequence ?? -1) ? localHead : remoteHead;
    // The proof of this head's packs: this machine's own head as it leaves signed, another machine's head its author signed.
    const proof = typeof verifyHead !== 'function' ? null : owner === machine ? (typeof signHead === 'function' ? signHead(head) : null) : verifyHead(head) ? head : null;
    if (owner === machine && verifyHead && signHead && !proof) continue;
    let proposed = false;
    for (const entry of head.packs) {
      const localBytes = await call(local, 'readPack', owner, entry.sequence);
      const localPack = inspectPack(localBytes, head, entry, Boolean(localHead?.packs.some((item) => item.sequence === entry.sequence)), keyProvider, Boolean(proof) && owner !== machine);
      if (owner === machine && !localPack) throw missingPack(owner, entry.sequence);
      const remoteBytes = await call(selected, 'readPack', owner, entry.sequence);
      const remotePack = inspectPack(remoteBytes, head, entry, Boolean(remoteHead?.packs.some((item) => item.sequence === entry.sequence)), keyProvider, Boolean(proof));
      const bytes = localPack ?? remotePack;
      if (!bytes) throw missingPack(owner, entry.sequence);
      if (!remotePack && canWrite(owner)) {
        if (proof && !proposed && typeof selected.proposeHead === 'function') {
          proposed = true;
          // A remote that does not take the proof keeps the upload as it always did; the head itself still has to pass there.
          try { await call(selected, 'proposeHead', proof); } catch (error) { if (error?.code === 'transport_changed') throw error; }
        }
        if (await publish('writePack', owner, entry.sequence, bytes, { proof })) result.pushed += 1;
      }
      if (!localPack && owner !== machine) {
        await call(local, 'writePack', owner, entry.sequence, bytes, { proof });
        result.pulled += 1;
      }
    }
    if ((!remoteHead || remoteHead.sequence < head.sequence) && canWrite(owner)) {
      const outgoing = owner === machine && typeof signHead === 'function' ? signHead(head) : head;
      if (outgoing && await publish('writeHead', outgoing)) result.headsPushed += 1;
    }
    if (owner !== machine && (!localHead || localHead.sequence < head.sequence)) {
      await call(local, 'writeHead', head);
      result.headsPulled += 1;
    }
  }
  return result;
}

// A head sealed with a key from before the network key changed (B21e security) is listed only when `verifyHead` says its author
// signed it: the computer put out still holds that key and could seal a new head under any name with it.
// `isMember` gates unproven uploads. It also enables their aggregate byte/file budget and expiry; listeners enable the same policy
// through `reclaimUploads`, which recovers pending usage from disk on startup. A verified retained head may still restore old history.
export function openFolderTransport({ directory, store = {}, keyProvider = null, encryption = null, verifyHead = null, isMember = null, admitWrite = null,
  uploadLimitBytes = 1000000, uploadTtlMs = 60000, now = () => Date.now() } = {}) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new CoreError(422, 'invalid_path', 'The transport folder must be absolute.');
  const root = path.resolve(directory);
  if (!Number.isSafeInteger(uploadLimitBytes) || uploadLimitBytes < 0 || !Number.isSafeInteger(uploadTtlMs) || uploadTtlMs < 0) {
    throw new CoreError(422, 'invalid_body', 'The upload limits are not valid.');
  }
  let limited = typeof isMember === 'function';
  const proven = new Map();
  const writeUploads = async run => {
    const key = process.platform === 'win32' ? root.toLowerCase() : root;
    const previous = uploadWriters.get(key) ?? Promise.resolve();
    const pending = previous.catch(() => {}).then(run);
    uploadWriters.set(key, pending);
    try { return await pending; }
    finally { if (uploadWriters.get(key) === pending) uploadWriters.delete(key); }
  };
  const machinePath = (machine) => path.join(root, 'machines', validateMachineName(machine));
  const headPath = (machine) => path.join(machinePath(machine), 'head.json');
  const packPath = (machine, sequence) => path.join(machinePath(machine), 'packs', packFileName(sequence));
  // The medium seals heads too: an unauthenticated writer must not inject an empty or altered history head.
  // Legacy packs travel inside this envelope so their immutable local bytes and dependency hashes stay intact.
  const mediumKey = (keyId = encryption?.keyId) => {
    const key = keyProvider?.(keyId);
    if (encryption?.algorithm !== 'aes-256-gcm' || !Buffer.isBuffer(key) || key.length !== 32) {
      throw new CoreError(409, 'encryption_key_missing', 'The medium needs the current network key.');
    }
    return key;
  };
  // What was sealed before the network key changed stays readable with the key it was sealed with; everything written is sealed with
  // the current key.
  const knownKeys = () => [encryption.keyId, ...(Array.isArray(encryption.previous) ? encryption.previous : [])];
  const aad = (machine, sequence, keyId = encryption.keyId) => Buffer.from(canonicalJson({ format: 'onem1nd-medium-v1', machine, sequence, keyId }));
  const seal = (bytes, machine, sequence) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', mediumKey(), nonce);
    cipher.setAAD(aad(machine, sequence));
    const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
    return Buffer.concat([Buffer.from('H1M1'), nonce, cipher.getAuthTag(), ciphertext]);
  };
  const openSealed = (bytes, machine, sequence) => {
    if (bytes.length < 32 || bytes.length > MAX_PACK_BYTES + 32 || bytes.subarray(0, 4).toString('ascii') !== 'H1M1') {
      throw new CoreError(422, 'unauthenticated_medium', 'The medium resource needs authenticated network encryption.');
    }
    for (const keyId of knownKeys()) {
      let key;
      try { key = mediumKey(keyId); } catch (error) { if (keyId === encryption.keyId) throw error; continue; }
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(4, 16));
      decipher.setAAD(aad(machine, sequence, keyId));
      decipher.setAuthTag(bytes.subarray(16, 32));
      try { return { plain: Buffer.concat([decipher.update(bytes.subarray(32)), decipher.final()]), keyId }; } catch { /* the next key of the network */ }
    }
    throw new CoreError(422, 'unauthenticated_medium', 'The medium resource could not be authenticated.');
  };
  const unseal = (bytes, machine, sequence) => openSealed(bytes, machine, sequence).plain;
  const networkPack = (bytes, machine, sequence) => {
    const decoded = decodePack(bytes, { machine, keyProvider });
    if (decoded.header.sequence !== sequence) throw new CoreError(422, 'corrupt_resource', 'The pack sequence does not match its filename.');
    if (decoded.header.encryption.algorithm !== 'aes-256-gcm' || !knownKeys().includes(decoded.header.encryption.keyId)) {
      throw new CoreError(422, 'unencrypted_pack', 'The medium only accepts packs authenticated with a key of this network.');
    }
    return bytes;
  };
  const fileError = (stats) => {
    if (!stats.isFile()) return new CoreError(422, 'unsafe_path', 'The transport resource must be a regular file.');
    if (encryption && stats.size > MAX_PACK_BYTES + 32) return new CoreError(413, 'pack_too_large', 'The medium resource exceeds its size limit.');
    return null;
  };
  const readPackBytes = async (machine, sequence) => {
    const file = packPath(machine, sequence);
    await assertNoLinks(file, { root: store.confineRoot });
    try {
      const stats = await lstat(file);
      const invalid = fileError(stats);
      if (invalid) throw invalid;
      let handle;
      for (let attempt = 0; ; attempt++) {
        const held = hasExclusiveReader(file);
        try { handle = await open(file, 'r'); break; }
        catch (error) {
          if (error.code !== 'EBUSY' || attempt === 3 || !(held || hasExclusiveReader(file))) throw error;
          await new Promise(resolve => setTimeout(resolve, 10 * 2 ** attempt));
        }
      }
      try {
        return await handle.readFile();
      } finally {
        await handle.close();
      }
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      throw error;
    }
  };
  const readHead = async (machine, listing = false) => {
    let invalid;
    const bytes = await readDurableFile(headPath(machine), {
      store,
      validate(stats) {
        invalid = fileError(stats);
        return !invalid;
      },
    });
    if (invalid) throw invalid;
    if (!bytes) return null;
    if (!encryption) return completeHead(bytes, machine);
    const { plain, keyId } = openSealed(bytes, machine, null);
    const head = completeHead(plain, machine);
    if (listing && keyId !== encryption.keyId && !(typeof verifyHead === 'function' && verifyHead(head))) return null;
    return head;
  };
  const readPack = async (machine, sequence) => {
    const bytes = await readPackBytes(machine, sequence);
    if (!bytes || !encryption) return bytes;
    if (bytes.subarray(0, 4).toString('ascii') === 'H1M1') {
      const original = unseal(bytes, machine, sequence);
      const decoded = decodePack(original, { machine, keyProvider });
      if (decoded.header.sequence !== sequence) throw new CoreError(422, 'corrupt_resource', 'The pack sequence does not match its filename.');
      return original;
    }
    return networkPack(bytes, machine, sequence);
  };
  // Pending bytes have no durable authority. Their age and aggregate size are recovered from disk, including after a restart;
  // an in-flight author proof protects a publication until its head lands, and a new proof can always replace orphan bytes.
  const reclaim = async () => {
    const machines = path.join(root, 'machines');
    await assertNoLinks(machines, { root: store.confineRoot });
    await mkdir(machines, { recursive: true });
    let count = 0, bytes = 0;
    for await (const owner of await opendir(machines)) {
      if (owner.isSymbolicLink()) throw new CoreError(422, 'unsafe_path', 'Refusing to follow a transport link.');
      if (!owner.isDirectory()) continue;
      await withOriginWrite(root, owner.name, async () => {
        const head = await readHead(owner.name);
        const committed = new Set(head?.packs.map(item => item.sequence));
        const packs = path.join(machinePath(owner.name), 'packs');
        await assertNoLinks(packs, { root: store.confineRoot });
        let entries;
        try { entries = await opendir(packs); }
        catch (error) { if (error?.code === 'ENOENT') return; throw error; }
        for await (const entry of entries) {
          if (entry.isSymbolicLink()) throw new CoreError(422, 'unsafe_path', 'Refusing to follow a transport link.');
          if (!entry.isFile() || !/^[0-9]+\.pack$/.test(entry.name)) continue;
          const sequence = Number(entry.name.slice(0, -5));
          const file = packPath(owner.name, sequence);
          if (entry.name !== path.basename(file) || committed.has(sequence)) { proven.delete(file); continue; }
          const proof = proven.get(file);
          if (proof && (typeof verifyHead !== 'function' || verifyHead(proof))) continue;
          proven.delete(file);
          const info = await lstat(file);
          if (typeof isMember === 'function' && !isMember(owner.name) || now() - info.mtimeMs >= uploadTtlMs
            || bytes + info.size > uploadLimitBytes || count >= 1024) {
            await unlink(file); continue;
          }
          count += 1; bytes += info.size;
        }
      });
    }
    return { bytes, count };
  };
  const reclaimUploads = () => {
    limited = true;
    return writeUploads(reclaim);
  };
  return {
    reclaimUploads,
    async listHeads() {
      if (limited) await reclaimUploads();
      const directory = path.join(root, 'machines');
      await assertNoLinks(directory, { root: store.confineRoot });
      let entries;
      try {
        entries = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (error?.code === 'ENOENT') return [];
        throw error;
      }
      const heads = [];
      for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
        if (entry.isSymbolicLink()) throw new CoreError(422, 'unsafe_path', 'Refusing to follow a transport link.');
        if (!entry.isDirectory()) continue;
        const head = await readHead(entry.name, true);
        if (head) heads.push(head);
      }
      return heads;
    },
    async readPack(machine, sequence) {
      if (limited) await reclaimUploads();
      return readPack(machine, sequence);
    },
    // `proof` (B21e security 2): a head that commits exactly these bytes, signed by its author when this transport verifies heads. With
    // it the bytes replace any other bytes that no head commits yet; `requireProof` takes nothing uncommitted without one.
    async writePack(machine, sequence, bytes, { proof = null, requireProof = false } = {}) {
      return writeUploads(async () => {
        const usage = limited ? await reclaim() : null;
        return withOriginWrite(root, machine, async () => {
          if (admitWrite && !admitWrite(machine, sequence, proof)) throw new CoreError(403, 'author_refused', 'The network roster does not authorize this pack.');
          const file = packPath(machine, sequence);
          const packed = asBuffer(bytes);
          const decoded = decodePack(packed, { machine, keyProvider });
          if (decoded.header.sequence !== sequence) throw new CoreError(422, 'corrupt_resource', 'The pack sequence does not match its filename.');
          const head = await readHead(machine);
          const committed = head?.packs.find((entry) => entry.sequence === sequence);
          if (committed) validateHead(head, { packBytes: packed, sequence });
          const proved = !committed && proves(proof, machine, sequence, packed) && (typeof verifyHead !== 'function' || verifyHead(proof));
          if (!committed && typeof isMember === 'function' && !isMember(machine)
            && !(proved && typeof verifyHead === 'function')) throw new CoreError(403, 'roster_unknown_member', 'The machine is not an admitted member.');
          if (!committed && requireProof && !proved) throw new CoreError(403, 'author_refused', 'The pack has no proof from the machine it names.');
          const existing = proved ? await readPack(machine, sequence).catch(() => null) : await readPack(machine, sequence);
          if (existing) {
            if (existing.equals(packed)) {
              if (proved) proven.set(file, proof);
              return false;
            }
            if (committed) throw new CoreError(422, 'corrupt_resource', 'The committed pack bytes do not match the head.');
            if (!proved) refuseValidConflict(existing, keyProvider);
          }
          const outgoing = encryption && decoded.header.encryption.algorithm === 'none' ? seal(packed, machine, sequence)
            : encryption ? networkPack(packed, machine, sequence) : packed;
          if (usage && !committed && !proved && (usage.bytes + outgoing.length > uploadLimitBytes || usage.count >= 1024)) {
            throw new CoreError(429, 'upload_limit', 'Unproven uploads exceed their total limit.');
          }
          await writeDurable(store, file, outgoing, [root]);
          if (proved) proven.set(file, proof);
          return true;
        });
      });
    },
    async writeHead(value) {
      const head = completeHead(value);
      return writeUploads(() => withOriginWrite(root, head.machine, async () => {
        if (admitWrite && !admitWrite(head.machine, head.sequence, head)) throw new CoreError(403, 'author_refused', 'The network roster does not authorize this head.');
        if (typeof isMember === 'function' && !isMember(head.machine)
          && !(typeof verifyHead === 'function' && verifyHead(head))) throw new CoreError(403, 'roster_unknown_member', 'The machine is not an admitted member.');
        const previous = await readHead(head.machine);
        if (previous) {
          compatibleHeads(previous, head);
          if (previous.sequence >= head.sequence) return false;
        }
        for (const entry of head.packs) {
          const bytes = await readPack(head.machine, entry.sequence);
          if (!bytes) throw missingPack(head.machine, entry.sequence);
          checkedPack(bytes, head, entry, keyProvider);
        }
        const local = !encryption && !verifyHead && !admitWrite && !isMember && keyProvider?.signLocalHead;
        const bytes = Buffer.from(`${canonicalJson(local ? local(root, head, previous) : head)}\n`, 'utf8');
        await writeDurable(store, headPath(head.machine), encryption ? seal(bytes, head.machine, null) : bytes, [root]);
        for (const entry of head.packs) proven.delete(packPath(head.machine, entry.sequence));
        return true;
      }));
    },
  };
}

function headsByMachine(values) {
  if (!Array.isArray(values)) throw new CoreError(422, 'invalid_pack', 'The transport heads must be a list.');
  const heads = new Map();
  for (const value of values) {
    const head = completeHead(value);
    if (heads.has(head.machine)) throw new CoreError(422, 'invalid_pack', 'The transport repeats a machine head.');
    heads.set(head.machine, head);
  }
  return heads;
}

function completeHead(value, machine = null) {
  const head = validateHead(value, { machine });
  if (head.packs.some((entry, index) => entry.sequence !== index + 1)) throw new CoreError(422, 'invalid_pack', 'The head must include every prior pack sequence.');
  return head;
}

function compatibleHeads(left, right) {
  if (left.sequence >= right.sequence) validateHead(left, { previous: right });
  else validateHead(right, { previous: left });
}

// `replaceable`: the head is an author's proof, so uncommitted bytes that differ from it are an orphan to replace, not a conflict.
function inspectPack(bytes, head, entry, committed, keyProvider, replaceable = false) {
  if (bytes === null || bytes === undefined) return null;
  const packed = asBuffer(bytes);
  if (packed.length === entry.bytes && hashBytes(packed) === entry.hash) return checkedPack(packed, head, entry, keyProvider);
  if (committed) throw new CoreError(422, 'corrupt_resource', 'The committed pack bytes do not match the head.');
  if (!replaceable) refuseValidConflict(packed, keyProvider);
  return null;
}

// A head that commits exactly these bytes at this sequence of this machine.
function proves(proof, machine, sequence, bytes) {
  if (!proof || typeof proof !== 'object' || proof.machine !== machine) return false;
  const entry = Array.isArray(proof.packs) ? proof.packs.find((item) => item?.sequence === sequence) : null;
  return Boolean(entry) && entry.bytes === bytes.length && entry.hash === hashBytes(bytes);
}

function refuseValidConflict(bytes, keyProvider) {
  try {
    decodePack(bytes, { keyProvider });
  } catch (error) {
    if (CORRUPT_PACK_ERRORS.has(error?.code)) return;
    throw error;
  }
  throw new CoreError(409, 'revision_conflict', 'An immutable pack sequence already contains different valid bytes.');
}

function checkedPack(bytes, head, entry, keyProvider) {
  validateHead(head, { packBytes: bytes, sequence: entry.sequence });
  const decoded = decodePack(bytes, { expectedHash: entry.hash, machine: head.machine, keyProvider });
  if (decoded.header.sequence !== entry.sequence) throw new CoreError(422, 'corrupt_resource', 'The pack sequence does not match the head.');
  return bytes;
}

function asBuffer(bytes) {
  if (Buffer.isBuffer(bytes)) return bytes;
  if (bytes instanceof Uint8Array) return Buffer.from(bytes);
  throw new CoreError(422, 'invalid_pack', 'Pack bytes are required.');
}

function missingPack(machine, sequence) {
  return new CoreError(409, 'missing_pack', `The ${machine} pack at sequence ${sequence} is not available; retry replication later.`);
}
