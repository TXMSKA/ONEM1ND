// Changing the network key when a computer is put out (task 070, B21e correction).
//
// Who may receive the new key. Every member holds a long-term X25519 identity (relan-member.json, private like the key). The identity
// trusted for a machine name is the one the host's signed roster binds to it (roster.mjs, B21e security); the identities read in a
// signed /state are only noted (relan-pins.json) to report a change and are never trusted. The computer put out also holds the old
// network key, so the old key alone proves nothing: the new key is released only to the holder of the private identity the roster
// holds for a machine name that is not put out.
//
// The exchange over /rekey/request starts with a signed request that receives a fresh answering-member challenge, without keys or
// liveness confirmation. The asker signs the challenge in a second request; an answered or restart-lost challenge authorizes nothing.
//   S -> M  {version, network, machine: S, member: M, keyId: S's current key id, rotation: S's, identity: idS, publicKey: eS, nonce: nS, time}
//           and proof = HMAC(old key named by keyId, the request): only a machine that held that key can ask at all.
//   M checks the proof, time (60 s), admitted exchange/signing identity and its own single-use challenge, and holds a newer rotation;
//   it draws eM and nM. Refused identities allocate no challenge; each admitted identity has its own slots, one per initiation.
//   Both hash T = H(version, network, S, M, S's rotation, M's rotation, idS, idM, eS, nS, eM, nM) and take
//   kSeal = HKDF(DH(eM, eS) | DH(eM, idS) | DH(idM, eS), salt T): only the holder of idS can open the answer, and only the holder of idM
//   (the identity S pinned for M) can have made it. The answer carries the keys newer than S's rotation and the out list, sealed with
//   AES-256-GCM under kSeal, AAD = T plus "rekey". Nothing in the request or the answer is secret in clear; a replayed request gets an
//   answer only its first sender can open; nothing is written to a log or an event but the outcome.

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { request } from 'node:http';
import path from 'node:path';
import { CoreError, validateMachineName } from '../service/identity.mjs';
import { withDurableFileLock } from './durable-files.mjs';
import { cpaceMultiply } from './cpace.mjs';
import { acceptRoster, memberOf, signerOf, validateRoster, verifySignature } from './roster.mjs';

export const REKEY_VERSION = 'onem1nd-relan-rekey-v1';
export const REKEY_ROUTE = '/rekey/request';
export const REKEY_BODY_LIMIT = 4096;
const IDENTITY_FORMAT = 'onem1nd-relan-member-v1';
const PINS_FORMAT = 'onem1nd-relan-pins-v1';
const BASE_POINT = Buffer.concat([Buffer.from([9]), Buffer.alloc(31)]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const WINDOW_MS = 60000;
const MAX_PINS = 512;
// Outstanding challenges per admitted identity, one per initiation (B21e security 4).
const CHALLENGES_PER_IDENTITY = 8;
// Initiations remembered per identity, so a replay never takes a slot again (B21e security 5).
const SEEN_PER_IDENTITY = 256;

const MESSAGES = {
  rekey_refused: 'The key change was refused.',
  rekey_current: 'This member holds no newer key.',
  rekey_unknown_member: 'This member does not know the identity of the asking machine.',
  member_put_out: 'This device was put out of the network; it can ask to join again.',
  rekey_locked: 'Key change requests from this address are locked for 10 minutes.',
  roster_lapsed: 'This member is waiting for the host of the network.',
};

function b64(value) { return Buffer.from(value).toString('base64url'); }
function refusal(status, code) { return new CoreError(status, code, MESSAGES[code] ?? MESSAGES.rekey_refused); }
function refused() { return refusal(401, 'rekey_refused'); }

function bytes(value, size) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) throw refused();
  const result = Buffer.from(value, 'base64url');
  if (result.length !== size || result.toString('base64url') !== value) throw refused();
  return result;
}

function same(left, right) {
  const a = Buffer.from(String(left)), b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

// ---- the member identity and the pins

// The identity has two halves: the X25519 key of the exchange below and an Ed25519 key that signs this machine's heads, its roster
// requests and, on the host, the roster itself (roster.mjs). A file written before the signing half existed gains it once.
export async function openMemberIdentity(options) {
  const { readPrivateJson, writePrivateJson } = await import('./keys.mjs');
  const name = 'relan-member.json';
  let saved = await readPrivateJson(options, name, 4096);
  if (saved === null) {
    const proposed = { format: IDENTITY_FORMAT, privateKey: b64(randomBytes(32)), signingKey: b64(randomBytes(32)) };
    try {
      await writePrivateJson({ ...options, exclusive: true }, name, proposed);
      saved = proposed;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      saved = await readPrivateJson(options, name, 4096);
      if (saved === null) throw error;
    }
  }
  const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
  if (saved.format !== IDENTITY_FORMAT || !valid(saved.privateKey) || (saved.signingKey !== undefined && !valid(saved.signingKey))) {
    throw new CoreError(422, 'invalid_relan_member', 'The member identity of this device is not valid.');
  }
  const privateKey = Buffer.from(saved.privateKey, 'base64url');
  // Independent processes upgrading the same legacy identity must persist the same signing half.
  const seed = saved.signingKey ? Buffer.from(saved.signingKey, 'base64url')
    : Buffer.from(hkdfSync('sha256', privateKey, Buffer.alloc(0), Buffer.from(IDENTITY_FORMAT + ' signing seed'), 32));
  if (!saved.signingKey) {
    await writePrivateJson(options, name, { ...saved, signingKey: b64(seed) });
  }
  const publicKey = cpaceMultiply(privateKey, BASE_POINT);
  const signer = signerOf(seed);
  return { publicKey, public: b64(publicKey), agree: point => cpaceMultiply(privateKey, point), signPublic: signer.public, sign: signer.sign };
}

// The identities met, by machine name. Public values only; the file is still kept private to this machine.
export async function openPins({ localDirectory, store, aclRunner }) {
  const { readPrivateFile, writePrivateJson } = await import('./keys.mjs');
  const file = path.join(localDirectory, 'relan-pins.json');
  const options = { localDirectory, store, aclRunner };
  async function readPins() {
    const contents = await readPrivateFile(file, { ...options, privateFile: true, validate: info => info.isFile() && info.size <= 131072 });
    const current = {};
    if (contents === null) return current;
    let value;
    try { value = JSON.parse(contents); } catch { /* Malformed diagnostics are learned again. */ }
    if (value?.format === PINS_FORMAT && value.pins && typeof value.pins === 'object') {
      for (const [machine, key] of Object.entries(value.pins)) {
        try { validateMachineName(machine); bytes(key, 32); current[machine] = key; } catch { /* a damaged entry is met again */ }
      }
    }
    return current;
  }
  let pins = await readPins();
  let writing = Promise.resolve();
  const update = action => {
    const pending = withDurableFileLock(file, async () => {
      pins = await readPins();
      return action();
    });
    writing = pending;
    return pending;
  };
  async function save(next) {
    await writePrivateJson(options, 'relan-pins.json', { format: PINS_FORMAT, pins: next });
    pins = next;
  }
  return {
    get: machine => pins[machine] ?? null,
    names: () => Object.keys(pins),
    // The first identity read under a name is kept; another one later is reported, never written over.
    learn(machine, key) {
      return update(async () => {
        if (typeof key !== 'string') return 'none';
        try { validateMachineName(machine); bytes(key, 32); } catch { return 'invalid'; }
        if (pins[machine]) return same(pins[machine], key) ? 'known' : 'changed';
        if (Object.keys(pins).length >= MAX_PINS) return 'full';
        await save({ ...pins, [machine]: key });
        return 'pinned';
      });
    },
    forget(machine) {
      return update(async () => {
        if (!pins[machine]) return;
        const next = { ...pins };
        delete next[machine];
        await save(next);
      });
    },
    flush: () => writing,
  };
}

// ---- the exchange

function transcriptOf({ network, asker, member, from, to, idS, idM, eS, nS, eM, nM }) {
  return createHash('sha256').update(JSON.stringify([REKEY_VERSION, 'transcript', network, asker, member, from, to, b64(idS), b64(idM), b64(eS), b64(nS), b64(eM), b64(nM)])).digest();
}

function sealKey(secret, transcript) {
  return Buffer.from(hkdfSync('sha256', secret, transcript, Buffer.from(`${REKEY_VERSION} seal`), 32));
}

function requestProof(key, body) {
  const { proof: _, ...fields } = body;
  return createHmac('sha256', key).update(JSON.stringify([REKEY_VERSION, 'request', Object.keys(fields).sort().map(name => [name, fields[name]])])).digest('base64url');
}

// The asker signs its request with the signing half of its identity (B21e security 2), so the member it asks can tell a member of its
// roster that reached it from one that only names it.
function requestSigned(body) {
  const { proof: _proof, signature: _signature, ...fields } = body;
  return Buffer.from(JSON.stringify([REKEY_VERSION, 'signed', Object.keys(fields).sort().map(name => [name, fields[name]])]));
}

const REQUEST_FIELDS = ['identity', 'keyId', 'machine', 'member', 'network', 'nonce', 'proof', 'publicKey', 'rotation', 'time', 'version'];

// The member side: answers a member that holds an older key, never one that is out, never one whose identity is not the pinned one.
// The runtime passes `pins` backed by the signed roster (roster.mjs), never by identities first seen in a /state, and `getRoster`, so
// the answer carries the roster version that goes with the key. `signers.get(name)` is the roster's signing key for a machine and
// `authorize(asker, { signed })` the runtime's gate (B21e security 2): a member answers only under a current lease, the host only while
// a member of its roster reached it within the lease length; a request signed by the asker's roster identity is such a reach.
export function createRekeyHost({ getKeyring, identity, pins, machine, now = () => Date.now(), monotonic = () => performance.now(), getRoster = () => null, signers = null, authorize = null, canChallenge = null } = {}) {
  // Outstanding server challenges per admitted identity, one per initiation nonce (B21e security 4): the same signed initiation again
  // gets the challenge it already has, and a new initiation never displaces another one waiting for its answer. Refused callers never
  // occupy a slot.
  const challenges = new Map();
  // Initiations already taken, per identity, for twice the request window (B21e security 5): a replay of one whose challenge was answered
  // or displaced gets that challenge again, which no longer answers, and never takes a slot; only a new signed initiation does.
  const seen = new Map();
  const purge = () => {
    const at = monotonic();
    for (const map of [challenges, seen]) for (const [owner, slots] of map) {
      for (const [nonce, item] of slots) if (at >= item.until) slots.delete(nonce);
      if (slots.size === 0) map.delete(owner);
    }
  };
  return {
    async handleRequest(input) {
      const { keyOf } = await import('./keys.mjs');
      purge();
      const ring = await getKeyring?.();
      if (!ring?.key) throw refused();
      let asker, idS, eS, nS, oldKey;
      try {
        if (!(exact(input, [...REQUEST_FIELDS, 'signature']) || exact(input, [...REQUEST_FIELDS, 'signature', 'challenge']) || exact(input, REQUEST_FIELDS)) || input.version !== REKEY_VERSION) throw refused();
        asker = validateMachineName(input.machine);
        if (input.member !== machine || input.network !== ring.relanId || typeof input.keyId !== 'string' || !ID.test(input.keyId)) throw refused();
        if (!Number.isSafeInteger(input.rotation) || input.rotation < 0 || !Number.isSafeInteger(input.time) || Math.abs(now() - input.time) > WINDOW_MS) throw refused();
        idS = bytes(input.identity, 32); eS = bytes(input.publicKey, 32); nS = bytes(input.nonce, 16);
        oldKey = keyOf(ring, input.keyId);
        // A key this member never held: the asker is the one ahead, or not of this network. Nothing to hand, nothing to blame.
        if (!oldKey) throw refusal(409, 'rekey_current');
        if (typeof input.proof !== 'string' || !same(input.proof, requestProof(oldKey, input))) throw refused();
      } catch (error) {
        if (error?.code === 'rekey_current') throw error;
        throw refused();
      }
      if ((ring.out ?? []).some(item => item.machine === asker)) throw refusal(403, 'member_put_out');
      const pinned = pins.get(asker);
      const signKey = signers?.get(asker) ?? null;
      const signed = typeof input.signature === 'string' && typeof signKey === 'string' && verifySignature(signKey, requestSigned(input), input.signature);
      const owner = `${asker}:${pinned}:${signKey}`;
      const remember = value => {
        const taken = seen.get(owner) ?? new Map();
        taken.set(input.nonce, { value, until: monotonic() + WINDOW_MS * 2 });
        while (taken.size > SEEN_PER_IDENTITY) taken.delete(taken.keys().next().value);
        seen.set(owner, taken);
      };
      if (input.rotation >= (ring.rotation ?? 0)) {
        // An initiation made while nothing newer existed is taken too: replayed after the next put-out it takes no slot.
        if (signed && pinned && same(pinned, input.identity) && input.challenge === undefined) remember(null);
        throw refusal(409, 'rekey_current');
      }
      if (!pinned) throw refusal(403, 'rekey_unknown_member');
      if (!same(pinned, input.identity)) throw refusal(403, 'rekey_refused');
      if (!signed) throw refused();
      if (input.challenge === undefined) {
        if (canChallenge && !canChallenge()) throw refusal(503, 'roster_lapsed');
        const slots = challenges.get(owner) ?? new Map();
        const before = seen.get(owner)?.get(input.nonce);
        if (before && before.value === null) throw refusal(409, 'rekey_current');
        let challenge = slots.get(input.nonce)?.value ?? before?.value;
        if (!challenge) {
          challenge = randomBytes(18).toString('base64url');
          slots.set(input.nonce, { value: challenge, until: monotonic() + WINDOW_MS });
          while (slots.size > CHALLENGES_PER_IDENTITY) slots.delete(slots.keys().next().value);
          challenges.set(owner, slots);
          remember(challenge);
        }
        const roster = getRoster();
        return { challenge, ...(roster ? { roster } : {}) };
      }
      const slots = challenges.get(owner);
      const answered = [...(slots?.entries() ?? [])].find(([, item]) => same(item.value, input.challenge) && monotonic() < item.until);
      if (!answered) throw refused();
      slots.delete(answered[0]);
      if (slots.size === 0) challenges.delete(owner);
      if (typeof authorize === 'function') {
        if (!await authorize(asker, { signed })) throw refusal(503, 'roster_lapsed');
      }
      const eMPriv = randomBytes(32), eM = cpaceMultiply(eMPriv, BASE_POINT), nM = randomBytes(16);
      const transcript = transcriptOf({ network: ring.relanId, asker, member: machine, from: input.rotation, to: ring.rotation, idS, idM: identity.publicKey, eS, nS, eM, nM });
      let secret;
      try { secret = Buffer.concat([cpaceMultiply(eMPriv, eS), cpaceMultiply(eMPriv, idS), identity.agree(eS)]); } catch { throw refused(); }
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', sealKey(secret, transcript), nonce);
      cipher.setAAD(Buffer.concat([transcript, Buffer.from('rekey')]));
      const plaintext = Buffer.from(JSON.stringify({ relanId: ring.relanId, keyId: ring.keyId, key: b64(ring.key), rotation: ring.rotation,
        previous: (ring.previous ?? []).filter(item => item.rotation >= input.rotation).map(item => ({ keyId: item.keyId, key: b64(item.key), rotation: item.rotation })),
        out: ring.out ?? [], roster: getRoster() ?? null }));
      const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
      return { version: REKEY_VERSION, machine, rotation: ring.rotation, identity: identity.public, publicKey: b64(eM), nonce: b64(nM),
        sealed: { nonce: b64(nonce), encrypted: b64(encrypted), tag: b64(cipher.getAuthTag()) } };
    },
  };
}

function post(address, port, value, { timeoutMs = 5000, onWire, signal } = {}) {
  const body = Buffer.from(JSON.stringify(value));
  onWire?.(body);
  return new Promise((resolve, reject) => {
    const req = request({ hostname: address, port, path: REKEY_ROUTE, method: 'POST', timeout: timeoutMs, agent: false, signal,
      headers: { 'content-type': 'application/json', 'content-length': body.length } }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size > 1 << 20) response.destroy(new CoreError(503, 'relan_unavailable', 'The ReLAN member is unavailable.')); else chunks.push(chunk); });
      response.on('error', reject);
      response.on('end', () => {
        const packed = Buffer.concat(chunks); onWire?.(packed);
        let parsed = null;
        try { parsed = JSON.parse(packed.toString('utf8')); } catch { /* The status decides below. */ }
        if (response.statusCode !== 200) {
          const code = typeof parsed?.error === 'string' && MESSAGES[parsed.error] ? parsed.error : 'rekey_refused';
          return reject(new CoreError(response.statusCode, code, MESSAGES[code]));
        }
        if (parsed === null || typeof parsed !== 'object') return reject(refused());
        resolve(parsed);
      });
    });
    req.on('timeout', () => req.destroy(new CoreError(503, 'relan_unavailable', 'The ReLAN member is unavailable.')));
    req.on('error', reject); req.end(body);
  });
}

// The asking side: a member with an older key asks a member that may hold a newer one. Its exchange identity must already be pinned
// or introduced by a host chain authenticated from the saved roster, before a sealed key answer can be accepted.
export async function requestRekey({ address, port, keyring, identity, machine, member, pinned, knownRoster = null, onRoster, now = () => Date.now(), timeoutMs = 5000, onWire, signal } = {}) {
  validateMachineName(machine); validateMachineName(member);
  if (!keyring?.key || !identity) throw refused();
  if (typeof pinned !== 'string' && !knownRoster) throw refusal(403, 'rekey_unknown_member');
  const ePriv = randomBytes(32), eS = cpaceMultiply(ePriv, BASE_POINT), nS = randomBytes(16);
  const body = { version: REKEY_VERSION, network: keyring.relanId, machine, member, keyId: keyring.keyId, rotation: keyring.rotation ?? 0,
    identity: identity.public, publicKey: b64(eS), nonce: b64(nS), time: now() };
  if (typeof identity.sign === 'function') body.signature = identity.sign(requestSigned(body));
  body.proof = requestProof(keyring.key, body);
  const options = { timeoutMs, onWire, signal };
  const issued = await post(address, port, body, options);
  if (!(exact(issued, ['challenge']) || exact(issued, ['challenge', 'roster'])) || typeof issued.challenge !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(issued.challenge)) throw refused();
  if (typeof pinned !== 'string') {
    // The host may have joined after this member went offline. Only its authenticated host chain can introduce its exchange key.
    let shown;
    try { shown = validateRoster(issued.roster); } catch { throw refused(); }
    if (shown.relanId !== keyring.relanId) throw refused();
    const outcome = acceptRoster(shown, knownRoster);
    if (outcome === 'offer') { await onRoster?.(shown); throw refused(); }
    if (outcome !== 'adopt' && !(outcome === 'keep' && shown.signature === knownRoster.signature && shown.version === knownRoster.version)) throw refused();
    const peer = memberOf(shown, member), own = memberOf(shown, machine);
    if (!peer || own?.key !== identity.public || own.sign !== identity.signPublic) throw refused();
    await onRoster?.(shown);
    pinned = peer.key;
  }
  const idM = bytes(pinned, 32);
  body.challenge = issued.challenge;
  body.signature = identity.sign(requestSigned(body));
  body.proof = requestProof(keyring.key, body);
  const answer = await post(address, port, body, options);
  try {
    if (!exact(answer, ['identity', 'machine', 'nonce', 'publicKey', 'rotation', 'sealed', 'version']) || answer.version !== REKEY_VERSION || answer.machine !== member) throw refused();
    if (!same(answer.identity, pinned)) throw refused();
    if (!Number.isSafeInteger(answer.rotation) || answer.rotation <= (keyring.rotation ?? 0)) throw refused();
    if (!exact(answer.sealed, ['encrypted', 'nonce', 'tag'])) throw refused();
    const eM = bytes(answer.publicKey, 32), nM = bytes(answer.nonce, 16);
    const transcript = transcriptOf({ network: keyring.relanId, asker: machine, member, from: keyring.rotation ?? 0, to: answer.rotation, idS: identity.publicKey, idM, eS, nS, eM, nM });
    const secret = Buffer.concat([cpaceMultiply(ePriv, eM), identity.agree(eM), cpaceMultiply(ePriv, idM)]);
    const decipher = createDecipheriv('aes-256-gcm', sealKey(secret, transcript), bytes(answer.sealed.nonce, 12));
    decipher.setAAD(Buffer.concat([transcript, Buffer.from('rekey')]));
    decipher.setAuthTag(bytes(answer.sealed.tag, 16));
    const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(answer.sealed.encrypted, 'base64url')), decipher.final()]).toString('utf8'));
    const { keyringOf } = await import('./keys.mjs');
    const ring = keyringOf(value);
    if (ring.relanId !== keyring.relanId || ring.rotation !== answer.rotation) throw refused();
    if (value.roster && typeof value.roster === 'object') Object.defineProperty(ring, 'roster', { value: value.roster, enumerable: false });
    return ring;
  } catch { throw refused(); }
}

export function rekeyFailure(error) {
  const code = typeof error?.code === 'string' && MESSAGES[error.code] ? error.code : 'rekey_refused';
  const status = error instanceof CoreError && [401, 403, 409, 429, 503].includes(error.status) && MESSAGES[error.code] ? error.status : 401;
  return { status, code };
}
