// Joining a ReLAN network with the permission of a member (task 070, B13b).
//
// Authenticated transcript. The joining machine J has no key yet, so it talks to a member M over M's ReLAN listener with a
// commit-reveal X25519 exchange. Nothing in it is secret before the person decides; everything in it is bound to the decision.
//   1. J -> M  request {version, network, machine, destination, returning, commitment}
//        commitment = H(jPub, nJ, machine, destination, network, returning); J picks (jPriv, jPub, nJ) before it sees anything of M.
//      M -> J  {id, network, publicKey: mPub, nonce: nM, expiresAt}   M refuses a wrong network, a machine name in use, a repeated
//        commitment, a full queue and a locked peer; a second request from the same address replaces the first.
//   2. J -> M  reveal {id, publicKey: jPub, nonce: nJ}   M checks the commitment, the peer address and that DH(mPriv, jPub) is not
//        a low-order point; only then the request is pending and visible to the person.
//   Both sides hash T = H(version, id, network, machine, destination, returning, jPub, nJ, mPub, nM). The six digits of H("verification", T)
//   are the verification code M shows beside the request and J shows to its person; binding = the first 32 hex digits of T. A
//   machine in the middle holds two different transcripts; J committed before seeing mPub and M chose nM before seeing nJ, so it
//   cannot make the two codes agree except by chance (1 in 10^6 per attempt). kPoll and kSeal = HKDF(DH(jPriv, mPub), salt T).
//   Every later call (poll, ack, cancel) carries HMAC(kPoll, call, id, seq) with a seq that only grows, and every answer carries
//   HMAC(kPoll, state, id, seq, ...), so only the holder of jPriv can read or end the request and nobody can replay it.
//
// Key-release boundary. The machine name, the destination and a discovery announcement are claims of an unauthenticated peer:
// they are shown to the person and bound into T, and are never evidence of consent. The network key leaves M in exactly one
// place, the sealed answer of a request whose state is "approved". That state is reached only through approve({id, binding}),
// which the service exposes to desktop authority alone, for a request that is still pending, unexpired and whose binding is the
// one the person was shown. The key is then sealed with kSeal (AES-256-GCM, AAD = T plus "key"), so only the J that holds jPriv
// for this transcript, this destination and this peer can open it. Decline, cancel from either side, expiry, a restart (requests
// live in memory only), another peer address, a bad proof, a repeated seq or a repeated request release nothing. Heads and packs
// are served only to requests signed with the network key, so history stays closed until the key is released.
//
// Identity (B21e security). The joining machine also presents its long-term identity (the X25519 and Ed25519 public keys of rekey.mjs)
// in the request; it is part of the commitment and of T, so the verification code the person compares covers it. On approval the
// member asks the runtime (`onApprove`) to bind that identity to the machine name in the signed roster (roster.mjs) and seals the roster
// beside the keyring. The code pairing (pairing.mjs) releases no key any more: a code join ends in a request of this flow.

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { request } from 'node:http';
import path from 'node:path';
import { CoreError, validateMachineName } from '../service/identity.mjs';
import { cpaceMultiply } from './cpace.mjs';
import { readDurableFile, removeDurableFile } from './durable-files.mjs';
import { keyringOf, keyringPayload, writePrivateJson } from './keys.mjs';
import { verifySignature } from './roster.mjs';

export const ENROLL_VERSION = 'hivem1nd-relan-enroll-v1';
export const JOIN_FORMAT = 'hivem1nd-relan-join-v1';
export const JOIN_PHASES = Object.freeze(['requesting', 'waiting', 'key', 'importing', 'complete', 'declined', 'cancelled', 'expired', 'failed']);

const BASE_POINT = Buffer.concat([Buffer.from([9]), Buffer.alloc(31)]);
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const DESTINATION = /^[A-Za-z0-9_-]{16,64}$/;
const LOCK_MS = 600000;
const MAX_STRIKES = 5;
const MAX_PEERS = 256;
const MAX_SEEN = 4096;
const MAX_ENTRIES = 64;
const MAX_BODY = 4096;

const MESSAGES = {
  enrollment_refused: 'The join request was refused.',
  enrollment_unavailable: 'This device is not a member of a network.',
  enrollment_wrong_network: 'This member belongs to another network.',
  enrollment_replayed: 'The join request was already used.',
  enrollment_busy: 'This member has too many open join requests.',
  enrollment_locked: 'Join requests from this device are locked for 10 minutes.',
  enrollment_unknown: 'The join request is not known to this member.',
  enrollment_not_pending: 'The join request is not waiting for a decision.',
  enrollment_changed: 'The join request changed since it was shown.',
  enrollment_expired: 'The join request expired.',
  machine_name_taken: 'A machine with this name is already part of the network.',
};

function b64(value) { return Buffer.from(value).toString('base64url'); }
function refused() { return new CoreError(401, 'enrollment_refused', MESSAGES.enrollment_refused); }
function refusal(status, code) { return new CoreError(status, code, MESSAGES[code] ?? MESSAGES.enrollment_refused); }
function unavailable() { return new CoreError(503, 'relan_unavailable', 'The ReLAN member is unavailable.'); }

function exact(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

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

export function newDestinationId() { return randomBytes(18).toString('base64url'); }

const withIdentity = (parts, identity) => identity ? [...parts, identity.key, identity.sign] : parts;

export function commitmentOf({ jPub, nJ, machine, destination, network, returning = false, identity = null }) {
  return createHash('sha256').update(JSON.stringify(withIdentity([ENROLL_VERSION, 'commit', b64(jPub), b64(nJ), machine, destination, network ?? null, returning], identity))).digest('base64url');
}

function identityOf(value) {
  if (value === undefined || value === null) return null;
  if (!exact(value, ['key', 'sign'])) throw refused();
  bytes(value.key, 32); bytes(value.sign, 32);
  if (value.key === value.sign) throw refused();
  return { key: value.key, sign: value.sign };
}

// Everything both sides derive from the exchange. `network` is the member's own identity, as the member answered it.
function derive({ id, network, machine, destination, returning = false, identity = null, jPub, nJ, mPub, nM, secret }) {
  const transcript = createHash('sha256').update(JSON.stringify(withIdentity([ENROLL_VERSION, 'transcript', id, network, machine, destination, returning, b64(jPub), b64(nJ), b64(mPub), b64(nM)], identity))).digest();
  const okm = Buffer.from(hkdfSync('sha256', secret, transcript, Buffer.from(`${ENROLL_VERSION} session`), 64));
  const code = createHash('sha256').update('verification').update(transcript).digest().readUInt32BE(0) % 1000000;
  return { transcript, poll: okm.subarray(0, 32), seal: okm.subarray(32), verification: String(code).padStart(6, '0'), binding: transcript.toString('hex').slice(0, 32) };
}

function proof(keys, ...parts) {
  return createHmac('sha256', keys.poll).update(JSON.stringify([ENROLL_VERSION, ...parts])).digest('base64url');
}

function identityProofBytes(keys) {
  return Buffer.concat([Buffer.from(`${ENROLL_VERSION} identity possession\n`), keys.transcript]);
}

function exchangeProof(secret, keys) {
  return createHmac('sha256', secret).update(identityProofBytes(keys)).digest('base64url');
}

function seal(keys, material, extra = null) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keys.seal, nonce);
  cipher.setAAD(Buffer.concat([keys.transcript, Buffer.from('key')]));
  // The whole keyring: a machine let in after a key change still reads the history written with the keys before it. With it, the
  // roster that names the machine and, when this member is not the host, the admission the host takes it in by.
  const plaintext = Buffer.from(JSON.stringify({ ...keyringPayload(material), ...(extra?.roster ? { roster: extra.roster } : {}),
    ...(extra?.admission ? { admission: extra.admission } : {}), ...(extra?.historyProof ? { historyProof: extra.historyProof } : {}) }));
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce: b64(nonce), encrypted: b64(encrypted), tag: b64(cipher.getAuthTag()) };
}

function open(keys, answer) {
  try {
    const decipher = createDecipheriv('aes-256-gcm', keys.seal, bytes(answer.nonce, 12));
    decipher.setAAD(Buffer.concat([keys.transcript, Buffer.from('key')]));
    decipher.setAuthTag(bytes(answer.tag, 16));
    const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(answer.encrypted, 'base64url')), decipher.final()]).toString('utf8'));
    if (typeof value.relanId !== 'string' || !ID.test(value.relanId) || typeof value.keyId !== 'string' || !ID.test(value.keyId)) throw refused();
    const ring = keyringOf({ ...value, key: bytes(value.key, 32) });
    // Carried beside the keyring, not part of it: the keyring compares and saves as it did.
    if (value.roster && typeof value.roster === 'object') Object.defineProperty(ring, 'roster', { value: value.roster, enumerable: false });
    if (value.admission && typeof value.admission === 'object') Object.defineProperty(ring, 'admission', { value: value.admission, enumerable: false });
    if (typeof value.historyProof === 'string') Object.defineProperty(ring, 'historyProof', { value: value.historyProof, enumerable: false });
    return ring;
  } catch { throw refused(); }
}

// The member side: pending requests held in memory for the person of this machine.
export function createEnrollmentHost({ getKey, isNameTaken = async () => false, now = () => Date.now(), ttlMs = 300000, handshakeMs = 60000,
  deliverMs = 120000, retainMs = 60000, maxLive = 4, onChange = () => {}, onApprove = null } = {}) {
  for (const value of [ttlMs, handshakeMs, deliverMs, retainMs, maxLive]) {
    if (!Number.isFinite(value) || value < 1) throw new CoreError(422, 'invalid_relan_timer', 'The enrollment limits must be positive.');
  }
  const entries = new Map();
  const seen = new Map();
  const strikes = new Map();
  const attempts = new Map();
  // Told after the decision is complete, never from inside it.
  const notify = () => queueMicrotask(() => { try { onChange(); } catch { /* A listener cannot interrupt a decision. */ } });

  function finish(entry, state) {
    if (!entry.live) return;
    entry.live = false;
    entry.state = state;
    entry.retainUntil = now() + retainMs;
    entry.sealed = null;
    entry.mPriv = null;
    entry.keys = entry.keys ? { poll: entry.keys.poll, transcript: entry.keys.transcript } : null;
    notify();
  }

  function purge() {
    const at = now();
    for (const [id, entry] of entries) {
      if (entry.live && at >= entry.expiresAt) finish(entry, 'expired');
      if (!entry.live && at >= entry.retainUntil) entries.delete(id);
    }
    for (const [commitment, until] of seen) if (at >= until) seen.delete(commitment);
    for (const [peer, item] of strikes) if (item.until && at >= item.until) strikes.delete(peer);
    for (const [peer, item] of attempts) if (at >= item.until) attempts.delete(peer);
  }

  function admit(peer) {
    const item = strikes.get(peer);
    if (item?.until && now() < item.until) throw refusal(429, 'enrollment_locked');
  }

  function attempt(peer) {
    const item = attempts.get(peer);
    if (item?.count >= MAX_STRIKES) throw refusal(429, 'enrollment_locked');
    // Reserve before any asynchronous lookup; failures and successful reveals keep their place in this window.
    // A full address table refuses new peers instead of evicting an existing peer's budget.
    if (!item && attempts.size >= MAX_PEERS) throw refusal(429, 'enrollment_busy');
    attempts.set(peer, { count: (item?.count ?? 0) + 1, until: item?.until ?? now() + LOCK_MS });
  }

  function strike(peer) {
    const item = strikes.get(peer) ?? { count: 0, until: 0 };
    item.count += 1;
    if (item.count >= MAX_STRIKES) item.until = now() + LOCK_MS;
    strikes.delete(peer);
    strikes.set(peer, item);
    while (strikes.size > MAX_PEERS) strikes.delete(strikes.keys().next().value);
  }

  const summary = entry => ({ id: entry.id, machine: entry.machine, address: entry.peer, destination: entry.destination, returning: entry.returning,
    verification: entry.keys.verification, binding: entry.keys.binding, requestedAt: new Date(entry.revealedAt).toISOString(), expiresAt: new Date(entry.expiresAt).toISOString() });

  // A call after the reveal proves possession of jPriv. Anything else is a strike against the peer.
  function authenticate(input, peer, call) {
    purge();
    admit(peer);
    const entry = typeof input?.id === 'string' ? entries.get(input.id) : undefined;
    if (!entry) { strike(peer); throw refusal(404, 'enrollment_unknown'); }
    const valid = exact(input, ['id', 'proof', 'seq']) && Number.isSafeInteger(input.seq) && input.seq > entry.lastSeq
      && entry.peer === peer && entry.keys?.poll && typeof input.proof === 'string' && same(input.proof, proof(entry.keys, call, entry.id, input.seq));
    if (!valid) { strike(peer); throw refused(); }
    entry.lastSeq = input.seq;
    return entry;
  }

  function answer(entry, seq) {
    const sealed = entry.state === 'approved' ? entry.sealed : null;
    return { state: entry.state, expiresAt: new Date(entry.expiresAt).toISOString(), ...(sealed ?? {}),
      proof: proof(entry.keys, 'state', entry.id, seq, entry.state, sealed?.tag ?? '') };
  }

  return {
    async handleRequest(input, peer = '') {
      purge();
      admit(peer);
      attempt(peer);
      const material = await getKey?.();
      if (!material?.key || material.key.length !== 32) throw refusal(403, 'enrollment_unavailable');
      let machine, identity;
      try {
        const fields = ['commitment', 'destination', 'machine', 'network', 'returning', 'version'];
        if (!(exact(input, fields) || exact(input, [...fields, 'identity'])) || input.version !== ENROLL_VERSION) throw refused();
        machine = validateMachineName(input.machine);
        identity = identityOf(input.identity);
        if (!(input.network === null || typeof input.network === 'string' && ID.test(input.network))) throw refused();
        if (typeof input.destination !== 'string' || !DESTINATION.test(input.destination) || typeof input.returning !== 'boolean') throw refused();
        bytes(input.commitment, 32);
      } catch { strike(peer); throw refused(); }
      if (input.network !== null && input.network !== material.relanId) throw refusal(409, 'enrollment_wrong_network');
      if (seen.has(input.commitment)) { strike(peer); throw refusal(409, 'enrollment_replayed'); }
      if (seen.size >= MAX_SEEN) throw refusal(429, 'enrollment_busy');
      seen.set(input.commitment, now() + ttlMs + handshakeMs); // Taken before anything waits, so two copies of one request cannot both pass.
      if (await isNameTaken(machine, input.returning)) throw refusal(409, 'machine_name_taken');
      // Nothing below waits, so the queue cannot change between the check and the insert.
      purge();
      for (const entry of entries.values()) if (entry.live && entry.peer === peer) finish(entry, 'cancelled'); // One open request per peer: a retry replaces the earlier one.
      if ([...entries.values()].filter(entry => entry.live).length >= maxLive) throw refusal(429, 'enrollment_busy');
      while (entries.size >= MAX_ENTRIES) { // Answered requests are kept for a minute; the oldest go first when the table is full.
        const oldest = [...entries.values()].find(entry => !entry.live);
        if (!oldest) throw refusal(429, 'enrollment_busy');
        entries.delete(oldest.id);
      }
      const at = now();
      const mPriv = randomBytes(32);
      const entry = { id: randomBytes(16).toString('base64url'), peer, state: 'committed', live: true, network: material.relanId, claimed: input.network, machine, identity,
        destination: input.destination, returning: input.returning, commitment: input.commitment, mPriv, mPub: cpaceMultiply(mPriv, BASE_POINT),
        nM: randomBytes(16), createdAt: at, expiresAt: at + handshakeMs, lastSeq: 0, keys: null, sealed: null, retainUntil: 0 };
      entries.set(entry.id, entry);
      return { version: ENROLL_VERSION, id: entry.id, network: entry.network, publicKey: b64(entry.mPub), nonce: b64(entry.nM), expiresAt: new Date(entry.expiresAt).toISOString() };
    },

    async handleReveal(input, peer = '') {
      purge();
      admit(peer);
      const entry = typeof input?.id === 'string' ? entries.get(input.id) : undefined;
      if (!entry) { strike(peer); throw refusal(404, 'enrollment_unknown'); }
      if (!entry.live || entry.state !== 'committed' || entry.peer !== peer) { strike(peer); throw refused(); }
      let keys;
      try {
        if (!exact(input, ['id', 'nonce', 'publicKey', ...(entry.identity ? ['identityProof'] : [])])) throw refused();
        const jPub = bytes(input.publicKey, 32), nJ = bytes(input.nonce, 16);
        if (!same(commitmentOf({ jPub, nJ, machine: entry.machine, destination: entry.destination, network: entry.claimed, returning: entry.returning, identity: entry.identity }), entry.commitment)) throw refused();
        keys = derive({ id: entry.id, network: entry.network, machine: entry.machine, destination: entry.destination, returning: entry.returning, identity: entry.identity,
          jPub, nJ, mPub: entry.mPub, nM: entry.nM, secret: cpaceMultiply(entry.mPriv, jPub) });
        if (entry.identity) {
          const attestation = input.identityProof;
          if (!exact(attestation, ['exchange', 'signature'])
            || !same(attestation.exchange, exchangeProof(cpaceMultiply(entry.mPriv, bytes(entry.identity.key, 32)), keys))
            || !verifySignature(entry.identity.sign, identityProofBytes(keys), attestation.signature)) throw refused();
        }
      } catch { finish(entry, 'cancelled'); strike(peer); throw refused(); }
      entry.keys = keys;
      entry.state = 'pending';
      entry.revealedAt = now();
      entry.expiresAt = entry.revealedAt + ttlMs;
      entry.mPriv = null;
      strikes.delete(peer);
      notify();
      return { state: 'pending', expiresAt: new Date(entry.expiresAt).toISOString() };
    },

    async handlePoll(input, peer = '') {
      const entry = authenticate(input, peer, 'poll');
      return answer(entry, input.seq);
    },

    async handleAck(input, peer = '') {
      const entry = authenticate(input, peer, 'ack');
      if (entry.state === 'approved') { finish(entry, 'done'); }
      return answer(entry, input.seq);
    },

    async handleCancel(input, peer = '') {
      const entry = authenticate(input, peer, 'cancel');
      if (entry.live) finish(entry, 'cancelled');
      return answer(entry, input.seq);
    },

    // What the person of this machine sees: requests that completed the exchange and wait for a decision.
    list() {
      purge();
      return [...entries.values()].filter(entry => entry.state === 'pending').map(summary).sort((left, right) => left.requestedAt.localeCompare(right.requestedAt) || left.id.localeCompare(right.id));
    },

    async approve({ id, binding } = {}) {
      purge();
      const entry = typeof id === 'string' ? entries.get(id) : undefined;
      if (!entry) throw refusal(404, 'enrollment_unknown');
      if (entry.state !== 'pending') throw refusal(409, entry.state === 'expired' ? 'enrollment_expired' : 'enrollment_not_pending');
      if (typeof binding !== 'string' || !same(binding, entry.keys.binding)) throw refusal(409, 'enrollment_changed');
      const material = await getKey?.();
      if (entry.state !== 'pending' || now() >= entry.expiresAt) throw refusal(409, 'enrollment_expired');
      if (!material?.key || material.key.length !== 32 || material.relanId !== entry.network) throw refusal(409, 'enrollment_changed');
      // The runtime binds the name to the identity in the roster first; a refusal there (a name put out, approved on a member that is
      // not the host, an identity of another machine) leaves the request pending and releases nothing.
      const extra = onApprove ? await onApprove({ machine: entry.machine, returning: entry.returning, identity: entry.identity }) : null;
      if (entry.state !== 'pending' || now() >= entry.expiresAt) throw refusal(409, 'enrollment_expired');
      const current = await getKey?.();
      if (!current?.key || current.keyId !== material.keyId) throw refusal(409, 'enrollment_changed');
      entry.sealed = seal(entry.keys, material, extra);
      entry.state = 'approved';
      entry.expiresAt = now() + deliverMs;
      notify();
      return { id: entry.id, state: 'approved', machine: entry.machine, expiresAt: new Date(entry.expiresAt).toISOString() };
    },

    async decline({ id } = {}) {
      purge();
      const entry = typeof id === 'string' ? entries.get(id) : undefined;
      if (!entry) throw refusal(404, 'enrollment_unknown');
      if (entry.state !== 'pending') throw refusal(409, 'enrollment_not_pending');
      finish(entry, 'declined');
      return { id: entry.id, state: 'declined' };
    },

    // A pending request, or an approval the joining machine has not collected yet, is withdrawn.
    async cancel({ id } = {}) {
      purge();
      const entry = typeof id === 'string' ? entries.get(id) : undefined;
      if (!entry) throw refusal(404, 'enrollment_unknown');
      if (!['pending', 'approved'].includes(entry.state)) throw refusal(409, 'enrollment_not_pending');
      finish(entry, 'cancelled');
      return { id: entry.id, state: 'cancelled' };
    },

    // The key changed or the machine closed: nothing sealed under the old identity survives.
    clear() {
      for (const entry of entries.values()) finish(entry, 'cancelled');
      entries.clear();
      seen.clear();
    },
  };
}

function post(address, port, route, value, { timeoutMs = 5000, onWire, signal } = {}) {
  const body = Buffer.from(JSON.stringify(value));
  onWire?.(body);
  return new Promise((resolve, reject) => {
    const req = request({ hostname: address, port, path: route, method: 'POST', timeout: timeoutMs, agent: false, signal,
      headers: { 'content-type': 'application/json', 'content-length': body.length } }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size > 1 << 20) response.destroy(unavailable()); else chunks.push(chunk); });
      response.on('error', reject);
      response.on('end', () => {
        const packed = Buffer.concat(chunks); onWire?.(packed);
        let parsed = null;
        try { parsed = JSON.parse(packed.toString('utf8')); } catch { /* The status decides below. */ }
        if (response.statusCode !== 200) {
          const code = typeof parsed?.error === 'string' && /^[a-z_]{1,40}$/.test(parsed.error) ? parsed.error : 'enrollment_refused';
          return reject(new CoreError(response.statusCode, code, MESSAGES[code] ?? MESSAGES.enrollment_refused));
        }
        if (parsed === null || typeof parsed !== 'object') return reject(refused());
        resolve(parsed);
      });
    });
    req.on('timeout', () => req.destroy(unavailable()));
    req.on('error', reject); req.end(body);
  });
}

function keysOf(join) {
  const { request: saved, network, destination, machine } = join;
  if (!saved || !network?.relanId || !machine) throw new CoreError(409, 'join_not_active', 'The join request is not active.');
  return derive({ id: saved.id, network: network.relanId, machine, destination, returning: join.returning ?? saved.returning ?? false, identity: identityOf(saved.identity), jPub: bytes(saved.jPub, 32), nJ: bytes(saved.nJ, 16),
    mPub: bytes(saved.mPub, 32), nM: bytes(saved.nM, 16), secret: cpaceMultiply(bytes(saved.jPriv, 32), bytes(saved.mPub, 32)) });
}

let lastSeq = 0;
function nextSeq() { lastSeq = Math.max(lastSeq + 1, Date.now()); return lastSeq; }

// The joining side, steps 1 and 2. `machine` is this machine's own name; `network` is what the announcement said (or null).
// Resolves with the request to keep in the join checkpoint: it holds the ephemeral private key and is never sent anywhere.
export async function beginEnrollment({ address, port, network = null, machine, destination, returning = false, identity = null, identityKey = null, timeoutMs = 5000, onWire, signal, check } = {}) {
  validateMachineName(machine);
  if (typeof destination !== 'string' || !DESTINATION.test(destination)) throw new CoreError(422, 'invalid_body', 'The join destination is not valid.');
  let presented;
  try { presented = identityOf(identity); } catch { throw new CoreError(422, 'invalid_body', 'The machine identity is not valid.'); }
  if (presented && (typeof identityKey?.agree !== 'function' || typeof identityKey?.sign !== 'function')) throw refused();
  const jPriv = randomBytes(32), jPub = cpaceMultiply(jPriv, BASE_POINT), nJ = randomBytes(16);
  const options = { timeoutMs, onWire, signal };
  const first = await post(address, port, '/enroll/request', { version: ENROLL_VERSION, network, machine, destination, returning,
    ...(presented ? { identity: presented } : {}), commitment: commitmentOf({ jPub, nJ, machine, destination, network, returning, identity: presented }) }, options);
  let mPub, nM;
  try {
    if (!exact(first, ['expiresAt', 'id', 'network', 'nonce', 'publicKey', 'version']) || first.version !== ENROLL_VERSION
      || typeof first.id !== 'string' || !ID.test(first.id) || typeof first.network !== 'string' || !ID.test(first.network)
      || network !== null && first.network !== network) throw refused();
    mPub = bytes(first.publicKey, 32); nM = bytes(first.nonce, 16);
  } catch { throw refused(); }
  // The member's answer names its network. The caller may stop here, before the person of the member is asked anything.
  await check?.(first.network);
  let keys;
  try {
    keys = derive({ id: first.id, network: first.network, machine, destination, returning, identity: presented, jPub, nJ, mPub, nM, secret: cpaceMultiply(jPriv, mPub) });
  } catch { throw refused(); }
  const attestation = presented ? { exchange: exchangeProof(identityKey?.agree(mPub), keys), signature: identityKey?.sign(identityProofBytes(keys)) } : null;
  const second = await post(address, port, '/enroll/reveal', { id: first.id, publicKey: b64(jPub), nonce: b64(nJ),
    ...(attestation ? { identityProof: attestation } : {}) }, options);
  const expiresAt = Date.parse(second?.expiresAt);
  if (!exact(second, ['expiresAt', 'state']) || second.state !== 'pending' || !Number.isFinite(expiresAt)) throw refused();
  return { network: first.network, verification: keys.verification, binding: keys.binding, expiresAt,
    request: { id: first.id, returning, jPriv: b64(jPriv), jPub: b64(jPub), nJ: b64(nJ), mPub: b64(mPub), nM: b64(nM), ...(presented ? { identity: presented } : {}) } };
}

async function call(join, route, name, options) {
  const keys = keysOf(join);
  const seq = nextSeq();
  const reply = await post(join.target.address, join.target.port, route, { id: join.request.id, seq, proof: proof(keys, name, join.request.id, seq) }, options);
  const state = reply?.state;
  if (!['pending', 'approved', 'declined', 'cancelled', 'expired', 'done'].includes(state) || typeof reply.proof !== 'string'
    || !same(reply.proof, proof(keys, 'state', join.request.id, seq, state, state === 'approved' ? String(reply.tag) : ''))) throw refused();
  return { reply, keys, state };
}

// Asks the member what became of the request. An approval carries the sealed key; it is opened here and nowhere else.
export async function pollEnrollment(join, options = {}) {
  const { reply, keys, state } = await call(join, '/enroll/poll', 'poll', options);
  const expiresAt = Date.parse(reply.expiresAt);
  return { state, expiresAt: Number.isFinite(expiresAt) ? expiresAt : null, ...(state === 'approved'
    ? { material: open(keys, reply), receipt: { nonce: reply.nonce, encrypted: reply.encrypted, tag: reply.tag } } : {}) };
}

// A pending local key replacement retains only the authenticated ciphertext, so a restart can complete an approval already received.
export function restoreEnrollment(join) { return open(keysOf(join), join.receipt); }

export async function ackEnrollment(join, options = {}) { return (await call(join, '/enroll/ack', 'ack', options)).state; }
export async function cancelEnrollment(join, options = {}) { return (await call(join, '/enroll/cancel', 'cancel', options)).state; }

// The join checkpoint: the phases of one entry into a network, kept on the joining machine so a restart resumes them.
export class InvalidJoinCheckpoint extends CoreError {}

export function openJoinCheckpoint({ localDirectory, store, aclRunner } = {}) {
  if (typeof localDirectory !== 'string' || !path.isAbsolute(localDirectory)) throw new CoreError(422, 'invalid_path', 'The join checkpoint needs the local service directory.');
  const file = path.join(localDirectory, 'relan-join.json');
  const options = { localDirectory, store, aclRunner };
  return {
    file,
    async read() {
      const text = await readDurableFile(file, { ...options, privateFile: true,
        validate(info) {
          if (!info.isFile() || info.nlink !== 1) throw new CoreError(422, 'unsafe_path', 'The join checkpoint must be a small regular file.');
          if (info.size > 2 * 1024 * 1024) throw new InvalidJoinCheckpoint(422, 'unsafe_path', 'The join checkpoint must be a small regular file.');
        },
      });
      if (text === null) return null;
      let value;
      try { value = JSON.parse(text); } catch { throw new InvalidJoinCheckpoint(422, 'invalid_relan_join', 'The join checkpoint is not valid.'); }
      if (value?.format !== JOIN_FORMAT || !JOIN_PHASES.includes(value.phase) || typeof value.destination !== 'string' || !DESTINATION.test(value.destination)
        || typeof value.target?.address !== 'string' || !Number.isInteger(value.target?.port) || !(value.network?.relanId === null || ID.test(value.network?.relanId ?? ''))) {
        throw new InvalidJoinCheckpoint(422, 'invalid_relan_join', 'The join checkpoint is not valid.');
      }
      return value;
    },
    async write(value) {
      await writePrivateJson(options, 'relan-join.json', { ...value, format: JOIN_FORMAT });
    },
    async remove() {
      await removeDurableFile(file, options);
    },
  };
}

export const ENROLL_ROUTES = Object.freeze({ '/enroll/request': 'handleRequest', '/enroll/reveal': 'handleReveal', '/enroll/poll': 'handlePoll',
  '/enroll/ack': 'handleAck', '/enroll/cancel': 'handleCancel' });
export const ENROLL_BODY_LIMIT = MAX_BODY;
export function enrollmentFailure(error) {
  const code = typeof error?.code === 'string' && MESSAGES[error.code] ? error.code : 'enrollment_refused';
  const status = error instanceof CoreError && [401, 403, 404, 409, 429].includes(error.status) && MESSAGES[error.code] ? error.status : 401;
  return { status, code };
}
