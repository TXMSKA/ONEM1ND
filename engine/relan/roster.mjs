// The membership roster of a ReLAN network and the lease that lets a member serve it (task 070, B21e security).
//
// Roster. The host keeps a versioned list of the members, each a machine name bound to the identity it presented in an approved,
// authenticated enrollment (two public keys: the X25519 key of rekey.mjs and an Ed25519 signing key), plus the machines put out
// with the last sequence of theirs that is taken. The host signs each version with its own signing key. A member accepts a roster
// only when it is signed by the host it knows and carries a higher version; a new host is known through the signature of the host
// before it (handoff) or, when that host is away, through the person of the member accepting the take-over. Identities are trusted
// from the roster only, never from a first-seen /state.
//
// Authors. Every member signs the heads it writes (the head lists each pack by hash, so the signature covers the packs); a reader
// takes a head only when its signature matches the roster identity of the machine it names, or, for history written before
// signatures existed, when the head is one the host attested in the roster it made at the upgrade (checkpoints).
//
// Lease. A member serves or exchanges history only while it holds a lease: a roster version signed by the host for that member,
// for a nonce the member chose, valid for a duration counted on the member's monotonic clock from the moment it asked. A replayed
// lease answers no nonce the member is waiting for, so only a reachable host renews one. The host itself serves only while a member
// of its roster asked it for a lease or a key within the same length (B21e security 2, runtime.mjs).
//
// Chain (B21e security 2). Every version keeps the links that brought the network from one host to the next: a handoff signed by the
// host that gave the network away, binding the membership it handed over, or a take-over whose roster the next host signed from the
// exact version it replaced. A member that was away across several of them walks the chain from the host it knows.

import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { canonicalJson, CoreError, validateMachineName } from '../service/identity.mjs';

export const ROSTER_FORMAT = 'onem1nd-relan-roster-v1';
export const LEASE_FORMAT = 'onem1nd-relan-lease-v1';
export const ADMISSION_FORMAT = 'onem1nd-relan-admission-v1';
// The lease length, the one setting of the partition window: how long a member serves after it last reached the host, and how long
// the host serves after a member last reached it. The person decides it; the runtime takes it from here.
export const LEASE_MS = 60000;
export const DEFAULT_LEASE_MS = LEASE_MS;
export const MAX_MEMBERS = 128;
export const MAX_REMOVED = 64;
export const MAX_CHECKPOINTS = 256;
export const MAX_ATTESTED = 256;
const ROSTER_FILE = 'relan-roster.json';
const ROSTER_BYTES = 1 << 20;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

const invalid = () => new CoreError(422, 'invalid_relan_roster', 'The network roster is not valid.');

// ---- signatures

// An Ed25519 signer from a 32-byte seed kept in the member identity file.
export function signerOf(seed) {
  const privateKey = createPrivateKey({ key: Buffer.concat([ED_PKCS8, seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-32);
  return { public: publicKey.toString('base64url'), sign: bytes => sign(null, bytes, privateKey).toString('base64url') };
}

export function verifySignature(publicKey, bytes, signature) {
  if (typeof publicKey !== 'string' || !KEY.test(publicKey) || typeof signature !== 'string' || !SIGNATURE.test(signature)) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED_SPKI, Buffer.from(publicKey, 'base64url')]), format: 'der', type: 'spki' });
    return verify(null, bytes, key, Buffer.from(signature, 'base64url'));
  } catch {
    return false;
  }
}

const bytesOf = (...parts) => Buffer.from(canonicalJson(parts));

// ---- the roster

function identityOf(value) {
  if (!value || typeof value.key !== 'string' || !KEY.test(value.key) || typeof value.sign !== 'string' || !KEY.test(value.sign)) throw invalid();
  return { key: value.key, sign: value.sign };
}

function memberEntry(value) {
  const entry = { machine: validateMachineName(value?.machine), ...identityOf(value) };
  if (value.rejoined === undefined) return entry;
  // B21e security 9: a computer the host put out and then admitted again by an approved join keeps that history here, signed with the
  // roster: the version that put it out and the version that admitted it again (admitJoin writes it, on the host only).
  const proof = value.rejoined;
  if (!proof || typeof proof !== 'object' || Array.isArray(proof) || !Number.isSafeInteger(proof.removed) || proof.removed < 1
    || !Number.isSafeInteger(proof.admitted) || proof.admitted <= proof.removed) throw invalid();
  return { ...entry, rejoined: { removed: proof.removed, admitted: proof.admitted } };
}

function removedEntry(value) {
  const machine = validateMachineName(value?.machine);
  const sequence = value.sequence ?? 0, rotation = value.rotation ?? 0;
  if (!Number.isSafeInteger(sequence) || sequence < 0 || !Number.isSafeInteger(rotation) || rotation < 0 || typeof value.at !== 'string' || value.at.length > 40) throw invalid();
  // A machine let in without an identity of its own (an enrollment that presented none) has no key to remember.
  const identity = value.key === null && value.sign === null ? { key: null, sign: null } : identityOf(value);
  // The exact head of it the host held when it was put out (B21e security 2): nothing else of it is taken, at that sequence or below.
  if (value.digest !== undefined && value.digest !== null && (typeof value.digest !== 'string' || !DIGEST.test(value.digest))) throw invalid();
  // The roster version that put it out (B21e security 8): a late offer it made counts only from a version before that one.
  if (value.version !== undefined && (!Number.isSafeInteger(value.version) || value.version < 1)) throw invalid();
  if (value.policies !== undefined) {
    if (!value.policies || typeof value.policies !== 'object' || Array.isArray(value.policies) || !identity.sign) throw invalid();
    for (const [key, digest] of Object.entries(value.policies)) {
      if (!DIGEST.test(key) || typeof digest !== 'string' || !DIGEST.test(digest)) throw invalid();
    }
  }
  return { machine, ...identity, sequence, rotation, at: value.at, ...(typeof value.digest === 'string' ? { digest: value.digest } : {}),
    ...(value.policies !== undefined ? { policies: { ...value.policies } } : {}),
    ...(value.version !== undefined ? { version: value.version } : {}) };
}

function checkpointEntry(value) {
  if (!Number.isSafeInteger(value?.sequence) || value.sequence < 0 || typeof value.digest !== 'string' || !DIGEST.test(value.digest)) throw invalid();
  return { machine: validateMachineName(value.machine), sequence: value.sequence, digest: value.digest };
}

// Names known before rosters remain signed upgrade metadata; they grant no membership or identity binding.
function attestedEntry(value) {
  const machine = validateMachineName(value?.machine);
  if (value.key !== null && (typeof value.key !== 'string' || !KEY.test(value.key))) throw invalid();
  return { machine, key: value.key };
}

function bodyOf(value) {
  if (!value || value.format !== ROSTER_FORMAT || typeof value.relanId !== 'string' || !ID.test(value.relanId)) throw invalid();
  if (!Number.isSafeInteger(value.version) || value.version < 1 || typeof value.legacy !== 'boolean' || typeof value.issuedAt !== 'string' || value.issuedAt.length > 40) throw invalid();
  // The lineage: drawn when a first roster is made and kept by every version after it, handoffs and take-overs included.
  if (typeof value.genesis !== 'string' || !/^[A-Za-z0-9_-]{16}$/.test(value.genesis)) throw invalid();
  for (const [list, max] of [[value.members, MAX_MEMBERS], [value.removed, MAX_REMOVED], [value.checkpoints, MAX_CHECKPOINTS]]) {
    if (!Array.isArray(list) || list.length > max) throw invalid();
  }
  const members = value.members.map(memberEntry);
  if (members.some(item => item.rejoined && item.rejoined.admitted > value.version)) throw invalid();
  const removed = value.removed.map(removedEntry);
  const checkpoints = value.checkpoints.map(checkpointEntry);
  const names = [...members, ...removed].map(item => item.machine);
  if (new Set(names).size !== names.length) throw invalid();
  const keys = [...members, ...removed].flatMap(item => [item.key, item.sign]).filter(Boolean);
  if (new Set(keys).size !== keys.length) throw invalid();
  const host = validateMachineName(value.host);
  const hostEntry = members.find(item => item.machine === host);
  if (!hostEntry || hostEntry.sign !== value.hostKey) throw invalid();
  let takeover = null;
  if (value.takeover !== null && value.takeover !== undefined) {
    if (!Number.isSafeInteger(value.takeover.base) || value.takeover.base !== value.version - 1) throw invalid();
    takeover = { from: validateMachineName(value.takeover.from), base: value.takeover.base };
  }
  let attested;
  if (value.attested !== undefined) {
    if (!value.legacy || !Array.isArray(value.attested) || value.attested.length > MAX_ATTESTED) throw invalid();
    attested = value.attested.map(attestedEntry);
    if (new Set(attested.map(item => item.machine)).size !== attested.length) throw invalid();
  }
  return { format: ROSTER_FORMAT, relanId: value.relanId, genesis: value.genesis, version: value.version, host, hostKey: value.hostKey, legacy: value.legacy,
    issuedAt: value.issuedAt, members, removed, checkpoints, takeover, ...(attested ? { attested } : {}) };
}

// The membership a version holds: who is in, with which identity, and who is out. A handoff binds it; a take-over keeps it.
export function membershipDigest(roster) {
  return createHash('sha256').update(canonicalJson(['onem1nd-relan-membership-v1', roster.members, roster.removed])).digest('hex');
}

function linkOf(value) {
  if (!value || typeof value !== 'object' || !['handoff', 'takeover'].includes(value.kind ?? 'handoff')) throw invalid();
  const kind = value.kind ?? 'handoff';
  if (!Number.isSafeInteger(value.version) || value.version < 2 || typeof value.toKey !== 'string' || !KEY.test(value.toKey) || typeof value.signature !== 'string') throw invalid();
  const link = { kind, from: validateMachineName(value.from), version: value.version, to: validateMachineName(value.to), toKey: value.toKey, signature: value.signature };
  if (kind === 'handoff') {
    if (typeof value.fromKey !== 'string' || !KEY.test(value.fromKey) || typeof value.membership !== 'string' || !DIGEST.test(value.membership)) throw invalid();
    return { ...link, fromKey: value.fromKey, membership: value.membership };
  }
  if (typeof value.issuedAt !== 'string' || value.issuedAt.length > 40 || typeof value.legacy !== 'boolean') throw invalid();
  return { ...link, issuedAt: value.issuedAt, legacy: value.legacy };
}

// A roster read from anywhere: its own host's signature must hold. Whether that host is the one this member knows is decided by
// acceptRoster below. The handoff and the chain travel beside the signed body; each link carries its own signature.
export function validateRoster(value) {
  const body = bodyOf(value);
  if (!verifySignature(body.hostKey, bytesOf(ROSTER_FORMAT, body), value.signature)) throw invalid();
  const handoff = value.handoff === null || value.handoff === undefined ? null : linkOf({ ...value.handoff, kind: 'handoff' });
  if (value.chain !== undefined && !Array.isArray(value.chain)) throw invalid();
  const chain = (value.chain ?? []).map(linkOf);
  return { ...body, signature: value.signature, handoff, chain };
}

export function signRoster(body, signer) {
  const normalized = bodyOf(body);
  if (normalized.hostKey !== signer.public) throw invalid();
  return { ...normalized, signature: signer.sign(bytesOf(ROSTER_FORMAT, normalized)), handoff: null, chain: [] };
}

// The link that brought the network to the host of `roster`, when that version changed the host.
function arrivalOf(roster) {
  if (roster.handoff) return { ...roster.handoff, kind: 'handoff' };
  if (roster.takeover) return { kind: 'takeover', from: roster.takeover.from, version: roster.version, to: roster.host, toKey: roster.hostKey,
    issuedAt: roster.issuedAt, legacy: roster.legacy, signature: roster.signature };
  return null;
}

// The next version with some fields changed, signed by the signer (the host of the new version). The chain carries on.
export function nextRoster(current, changes, signer, now = Date.now()) {
  const { signature: _signature, handoff: _handoff, chain = [], ...body } = current;
  const arrival = arrivalOf(current);
  const next = { ...body, takeover: null, ...changes, version: current.version + 1, issuedAt: new Date(now).toISOString() };
  // Upgrade metadata is no longer needed after the legacy roster closes.
  if (!next.legacy) delete next.attested;
  const signed = signRoster(next, signer);
  return { ...signed, chain: [...chain, ...(arrival ? [arrival] : [])] };
}

export function createRoster({ relanId, machine, identity, legacy, checkpoints = [], attested = null, now = Date.now() }) {
  return signRoster({ format: ROSTER_FORMAT, relanId, genesis: randomBytes(12).toString('base64url'), version: 1, host: machine, hostKey: identity.signPublic, legacy, issuedAt: new Date(now).toISOString(),
    members: [{ machine, key: identity.public, sign: identity.signPublic }], removed: [], checkpoints: checkpoints.slice(0, MAX_CHECKPOINTS), takeover: null,
    ...(legacy && attested ? { attested: attested.slice(0, MAX_ATTESTED) } : {}) },
  { public: identity.signPublic, sign: identity.sign });
}

const handoffBytes = (relanId, link) => bytesOf('onem1nd-relan-handoff-v2', relanId, link.version, link.from, link.to, link.toKey, link.membership);

// The host of the version before `next` hands the network to the host of `next`, with the membership of `next` (the same as its own).
export function signHandoff(next, previousHost, signer) {
  const link = { from: previousHost, fromKey: signer.public, version: next.version, to: next.host, toKey: next.hostKey, membership: membershipDigest(next) };
  return { ...link, signature: signer.sign(handoffBytes(next.relanId, link)) };
}

function handoffHolds(link, relanId) {
  return verifySignature(link.fromKey, handoffBytes(relanId, link), link.signature);
}

// A take-over link holds when its roster, rebuilt from the exact version it replaced, carries the signature of the computer that took
// over: so the take-over kept every member and every computer put out, whatever came after it.
function takeoverHolds(link, base) {
  if (link.from !== base.host || link.version !== base.version + 1) return false;
  const proposer = memberOf(base, link.to);
  if (!proposer || proposer.sign !== link.toKey) return false;
  const { signature: _signature, handoff: _handoff, chain: _chain, ...body } = base;
  const rebuilt = { ...body, version: link.version, host: link.to, hostKey: link.toKey, legacy: link.legacy, issuedAt: link.issuedAt, takeover: { from: base.host, base: base.version } };
  if (!link.legacy) delete rebuilt.attested;
  try { return verifySignature(link.toKey, bytesOf(ROSTER_FORMAT, bodyOf(rebuilt)), link.signature); } catch { return false; }
}

// The path of hosts from the one `known` names to the one `candidate` names: 'handoff' when every step is signed by the host that
// gave the network away, 'takeover' when its first step is a take-over of exactly `known`, null when there is none.
function chainFrom(candidate, known) {
  const links = [...(candidate.chain ?? []), ...(candidate.handoff ? [{ ...candidate.handoff, kind: 'handoff' }] : [])];
  const start = links.findIndex(link => link.from === known.host && link.version > known.version);
  if (start < 0) return null;
  let kind = 'handoff', host = known.host, key = known.hostKey, version = known.version;
  for (const [index, link] of links.slice(start).entries()) {
    if (link.from !== host || link.version <= version) return null;
    if (link.kind === 'takeover') {
      if (index !== 0 || !takeoverHolds(link, known)) return null;
      kind = 'takeover';
    } else if (link.fromKey !== key || !handoffHolds(link, candidate.relanId)) return null;
    host = link.to; key = link.toKey; version = link.version;
  }
  if (host !== candidate.host || key !== candidate.hostKey || version > candidate.version) return null;
  const last = links[links.length - 1];
  if (last.kind === 'handoff' && last.version === candidate.version && last.membership !== membershipDigest(candidate)) return null;
  return kind;
}

export function handoffValid(next, known) {
  return Boolean(known && next.handoff && chainFrom(next, known) === 'handoff');
}

// A take-over keeps the roster as it was: the same members with the same identities, the same computers put out, the same attested
// history; it may close the first-roster admissions, never open them.
function sameMembership(candidate, known) {
  if (membershipDigest(candidate) !== membershipDigest(known) || canonicalJson(candidate.checkpoints) !== canonicalJson(known.checkpoints)) return false;
  if (candidate.legacy && !known.legacy) return false;
  const allowed = new Set((known.attested ?? []).map(item => canonicalJson(item)));
  return (candidate.attested ?? []).every(item => allowed.has(canonicalJson(item)));
}

// The host this computer was signs the handoff of a take-over that replaced its own version, so every member can follow it.
export function countersign(candidate, known, signer) {
  const replace = link => link.kind === 'takeover' && link.from === known.host && link.version === known.version + 1
    ? { ...signHandoff({ relanId: candidate.relanId, version: link.version, host: link.to, hostKey: link.toKey, members: known.members, removed: known.removed }, known.host, signer), kind: 'handoff' }
    : link;
  if (candidate.version === known.version + 1 && candidate.takeover && !candidate.handoff) return { ...candidate, handoff: signHandoff(candidate, known.host, signer) };
  return { ...candidate, chain: (candidate.chain ?? []).map(replace) };
}

// What a member does with a roster it was shown, given the one it holds. `trusted` is a roster that came sealed from an approved
// enrollment, or one that names this machine with its own identity and arrived as the answer to its own lease request.
//   adopt: take it as the current roster; offer: a take-over waiting for the person; keep: nothing changes.
// A take-over waits for this computer's person, including when this computer is the host it replaces.
export function acceptRoster(candidate, known, { trusted = false } = {}) {
  if (!known) return trusted ? 'adopt' : 'keep';
  if (candidate.relanId !== known.relanId || candidate.genesis !== known.genesis) return 'keep';
  if (candidate.version === known.version) {
    // The same take-over again, now with the handoff of the host it took over from: kept, so it can be passed on to the members.
    if (candidate.signature === known.signature && !known.handoff && candidate.handoff && candidate.takeover && candidate.handoff.from === candidate.takeover.from) {
      const from = memberOf(candidate, candidate.takeover.from);
      const link = { ...candidate.handoff, kind: 'handoff' };
      if (from && link.fromKey === from.sign && link.version === candidate.version && link.to === candidate.host && link.toKey === candidate.hostKey
        && link.membership === membershipDigest(candidate) && handoffHolds(link, candidate.relanId)) return 'adopt';
    }
    return 'keep';
  }
  if (candidate.version < known.version) return 'keep';
  if (candidate.host === known.host && candidate.hostKey === known.hostKey) return 'adopt';
  const path = chainFrom(candidate, known);
  if (path === 'handoff') return 'adopt';
  const proposer = known.members.find(item => item.machine === candidate.host);
  if (candidate.takeover && candidate.takeover.base === known.version && candidate.takeover.from === known.host && proposer && proposer.sign === candidate.hostKey) {
    if (!sameMembership(candidate, known)) return 'keep';
    return 'offer';
  }
  if (path === 'takeover') return 'offer';
  return 'keep';
}

// The version a host-change offer replaced: its own take-over (the signed field), or else a take-over link of its chain.
// B21e security 10 (decided 2026-11-16, QA 4j J-P1): the chain travels beside the signed body, so anyone holding a copy can pad it.
// With `known`, the roster this computer held when it was shown the offer, a link counts only when its own signature verifies from
// exactly that roster (takeoverHolds), so a padded copy resolves to the genuine base, never a higher one; null when none verifies.
// The runtime always passes it. Without it (a caller that holds no roster), the last take-over link in chain order, unauthenticated.
export function offerBase(offer, known) {
  if (Number.isSafeInteger(offer?.takeover?.base)) return offer.takeover.base;
  const links = (Array.isArray(offer?.chain) ? offer.chain : []).filter(link => link?.kind === 'takeover' && Number.isSafeInteger(link.version));
  if (known === undefined) return links.length ? links[links.length - 1].version - 1 : null;
  if (!known || !Number.isSafeInteger(known.version) || !Array.isArray(known.members)) return null;
  return links.some(link => { try { return takeoverHolds(link, known); } catch { return false; } }) ? known.version : null;
}

// B21e security 9 (decided 2026-11-16): a name an offer put out is released on a stayer only by the roster it holds, signed by its host,
// showing that this computer was put out at a version after `base` (the version the offer replaced) and then admitted again by an
// approved join at a later version, with the identity the offer names (key and sign). Membership alone never releases it, nor does a
// roster that no longer shows that history.
export function rejoinReleases(roster, machine, named, base) {
  if (!roster || roster.legacy || !Number.isSafeInteger(base)) return false;
  const member = memberOf(roster, machine);
  const proof = member?.rejoined;
  if (!proof || !Number.isSafeInteger(proof.removed) || !Number.isSafeInteger(proof.admitted)) return false;
  if (proof.removed <= base || proof.admitted <= proof.removed || proof.admitted > roster.version) return false;
  return typeof named?.key === 'string' && typeof named.sign === 'string' && named.key === member.key && named.sign === member.sign;
}

export function memberOf(roster, machine) { return roster?.members.find(item => item.machine === machine) ?? null; }
export function removedOf(roster, machine) { return roster?.removed.find(item => item.machine === machine) ?? null; }

// One identity per name: a key that already belongs to another machine of this roster, present or put out, is refused.
export function identityTaken(roster, machine, identity) {
  if (!identity) return false;
  return [...roster.members, ...roster.removed].some(item => item.machine !== machine && (item.key === identity.key || item.sign === identity.sign
    || item.key === identity.sign || item.sign === identity.key));
}

// ---- persistence

export async function loadRoster(options, relanId) {
  const { readPrivateJson } = await import('./keys.mjs');
  const saved = await readPrivateJson(options, ROSTER_FILE, ROSTER_BYTES, { invalidAsNull: true });
  if (!saved) return null;
  try {
    const roster = validateRoster(saved);
    return relanId && roster.relanId !== relanId ? null : roster;
  } catch {
    return null;
  }
}

export async function saveRoster(options, roster) {
  const { writePrivateJson } = await import('./keys.mjs');
  // Preserve the whole authenticated chain, or refuse before replacing a roster that can still be loaded.
  if (Buffer.byteLength(`${JSON.stringify(roster)}\n`) > ROSTER_BYTES) throw new CoreError(409, 'roster_busy', 'The network roster exceeds its storage limit.');
  await writePrivateJson(options, ROSTER_FILE, roster);
}

export async function removeRoster(options) {
  const { removePrivateJson } = await import('./keys.mjs');
  await removePrivateJson(options, ROSTER_FILE);
}

// ---- leases

const leaseRequestBytes = body => bytesOf('onem1nd-relan-lease-request-v1', body.relanId, body.machine, body.key, body.sign, body.version, body.nonce, body.time,
  body.admission ?? null, body.epoch ?? null, body.purpose ?? 'lease', body.challenge ?? null);

export function leaseRequest({ relanId, machine, identity, version, now, admission = null, epoch = null, purpose = 'lease', challenge = null }) {
  const body = { relanId, machine, key: identity.public, sign: identity.signPublic, version, nonce: randomBytes(18).toString('base64url'), time: now,
    ...(admission ? { admission } : {}), ...(epoch !== null ? { epoch } : {}), ...(challenge !== null ? { challenge } : {}), purpose };
  return { ...body, signature: identity.sign(leaseRequestBytes(body)) };
}

const REQUEST_FIELDS = ['key', 'machine', 'nonce', 'purpose', 'relanId', 'sign', 'signature', 'time', 'version'];

// The host's check of a request made by a member about itself: well formed, fresh and signed by the key it presents.
export function readLeaseRequest(input, { now, windowMs = 60000 } = {}) {
  const keys = Object.keys(input ?? {}).sort();
  const optional = keys.filter(key => !REQUEST_FIELDS.includes(key));
  if (REQUEST_FIELDS.some(key => !keys.includes(key)) || optional.some(key => !['admission', 'epoch', 'challenge'].includes(key))) throw invalidRequest();
  if (typeof input.relanId !== 'string' || !ID.test(input.relanId) || typeof input.nonce !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(input.nonce)) throw invalidRequest();
  // lease: the member asks for its lease; handoff: the member that became the hub asks the host that stopped hosting for the roster;
  // host: the person of the member asked it to host, and it asks the host for the roster while that host still hosts.
  if (!['lease', 'handoff', 'host'].includes(input.purpose) || !Number.isSafeInteger(input.version) || input.version < 0) throw invalidRequest();
  if (!Number.isSafeInteger(input.time) || Math.abs(now - input.time) > windowMs) throw invalidRequest();
  if (input.epoch !== undefined && (!Number.isSafeInteger(input.epoch) || input.epoch < 0)) throw invalidRequest();
  if (input.challenge !== undefined && (typeof input.challenge !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(input.challenge))) throw invalidRequest();
  let machine;
  try { machine = validateMachineName(input.machine); identityOf(input); } catch { throw invalidRequest(); }
  if (!verifySignature(input.sign, leaseRequestBytes(input), input.signature)) throw invalidRequest();
  return { ...input, machine };
}

function invalidRequest() { return new CoreError(401, 'roster_refused', 'The roster request was refused.'); }

const leaseBytes = lease => bytesOf(LEASE_FORMAT, lease.relanId, lease.machine, lease.version, lease.hostKey, lease.nonce, lease.durationMs);

export function signLease({ roster, machine, nonce, durationMs }, signer) {
  const lease = { format: LEASE_FORMAT, relanId: roster.relanId, machine, version: roster.version, hostKey: roster.hostKey, nonce, durationMs };
  return { ...lease, signature: signer.sign(leaseBytes(lease)) };
}

// The member's check of the lease it asked for: the host of the roster it holds signed it, for this machine and this nonce.
export function readLease(value, { roster, machine, nonce }) {
  if (!value || value.format !== LEASE_FORMAT || value.relanId !== roster.relanId || value.machine !== machine || value.nonce !== nonce) return null;
  if (value.version !== roster.version || value.hostKey !== roster.hostKey || !Number.isSafeInteger(value.durationMs) || value.durationMs < 1) return null;
  if (!verifySignature(roster.hostKey, leaseBytes(value), value.signature)) return null;
  return { version: value.version, hostKey: value.hostKey, durationMs: Math.min(value.durationMs, LEASE_MS) };
}

// Compatibility for callers from before approved enrollment became the only admission path.
export function legacyEntry() { return false; }

// ---- admissions: a member that is not the host approved a join; the host adds the machine when the admission reaches it.

const admissionBytes = item => bytesOf(ADMISSION_FORMAT, item.relanId, item.machine, item.key, item.sign, item.by, item.at);

export function signAdmission({ relanId, machine, identity, by, now }, signer) {
  const item = { format: ADMISSION_FORMAT, relanId, machine, key: identity.key, sign: identity.sign, by, at: new Date(now).toISOString() };
  return { ...item, signature: signer.sign(admissionBytes(item)) };
}

export function readAdmission(value, { roster, machine, identity, now, maxAgeMs = 86400000 }) {
  if (!value || value.format !== ADMISSION_FORMAT || value.relanId !== roster.relanId || value.machine !== machine) return false;
  if (value.key !== identity.key || value.sign !== identity.sign) return false;
  const approver = memberOf(roster, value.by);
  const at = Date.parse(value.at);
  if (!approver || !Number.isFinite(at) || now - at > maxAgeMs || at - now > 60000) return false;
  return verifySignature(approver.sign, admissionBytes(value), value.signature);
}

// ---- authors

const HEAD_FIELDS = ['format', 'machine', 'sequence', 'updatedAt', 'packs'];
const headBody = head => Object.fromEntries(HEAD_FIELDS.map(name => [name, head[name]]));
const headBytes = (relanId, head) => bytesOf('onem1nd-head-author-v1', relanId, headBody(head));

export function headDigest(head) {
  return createHash('sha256').update(canonicalJson(headBody(head))).digest('hex');
}

// The approved roster binds the new admission and recipient. Only its host can carry the old removal digest across the join.
export function readmissionHistoryBytes(roster, machine, digest) {
  return bytesOf('onem1nd-readmission-history-v1', roster.signature, machine, digest);
}

export function signHead(head, { relanId, identity }) {
  return { ...headBody(head), signature: identity.sign(headBytes(relanId, head)) };
}

export function headSignedBy(head, relanId, publicKey) {
  return Boolean(publicKey) && verifySignature(publicKey, headBytes(relanId, head), head.signature);
}

// A head is taken when the machine it names signed it with the identity the roster holds for it, or when it is history from before
// signatures that the host attested. Of a machine put out only the exact head the host held when it put it out is taken (B21e
// security 2): it lists every pack of it, so a different head at that sequence or a shorter one is a rewrite and is refused.
export function headAuthorized(head, roster) {
  if (!roster || !head) return false;
  const removed = removedOf(roster, head.machine);
  if (removed) {
    if (head.sequence !== removed.sequence) return false;
    if (removed.digest) return headDigest(head) === removed.digest;
  }
  const entry = removed ?? memberOf(roster, head.machine);
  if (typeof head.signature === 'string') return headSignedBy(head, roster.relanId, entry?.sign);
  const digest = headDigest(head);
  return roster.checkpoints.some(item => item.machine === head.machine && item.sequence === head.sequence && item.digest === digest);
}
