import os from 'node:os';
import path from 'node:path';
import { lstatDurableFile, lstatDurableFileSync, readDurableFile, readDurableFileSync, removeDurableFile, renameDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { openMemberIdentity } from '../relan/rekey.mjs';
import { acceptRoster, headAuthorized, headDigest, MAX_MEMBERS, memberOf, offerBase, rejoinReleases, removedOf, validateRoster, verifySignature } from '../relan/roster.mjs';
import { canonicalJson, CoreError, hashBytes } from '../service/identity.mjs';
import { assertNoLinks, defaultMind, servicePaths } from '../service/paths.mjs';

const format = 'onem1nd-relay-record-v1';
const refused = () => new CoreError(403, 'record_writer_refused', 'The network roster does not authorize this record.');
let lastRoster;
const sightings = new WeakMap();

export function hasMemberIdentity(paths) {
  return Boolean(lstatDurableFileSync(path.join(paths.localDirectory, 'relan-member.json')));
}

export function recordPaths(mind, machine = os.hostname(), localDirectory) {
  if (localDirectory) return { mind, machine, localDirectory };
  const location = { platform: process.platform, env: process.env, home: os.homedir() };
  return servicePaths({ ...location, cosmicPath: path.dirname(defaultMind(location)), mindPath: mind, machine });
}

// This is the roster already accepted in the receiver's private service directory.
// A damaged roster must never turn an enrolled installation into an unpaired one.
export function acceptedRoster(paths) {
  if (!paths.localDirectory) paths = recordPaths(paths.mind, paths.machine);
  const bytes = readDurableFileSync(path.join(paths.localDirectory, 'relan-roster.json'), { limit: 1 << 20 });
  if (bytes === null) return null;
  const file = readDurableFileSync(path.join(paths.localDirectory, 'relan-sighting.json'), { limit: 4 << 20 });
  const sameSighting = file === null ? lastRoster?.file === null : lastRoster?.file?.equals(file);
  if (!lastRoster || lastRoster.machine !== paths.machine || !lastRoster.bytes.equals(bytes) || !sameSighting) {
    const roster = validateRoster(JSON.parse(bytes));
    if (file) sightings.set(roster, verifiedSightings(paths.machine, roster, JSON.parse(file)));
    lastRoster = { machine: paths.machine, bytes, file, roster };
  }
  return lastRoster.roster;
}

// A saved offer authenticates its own removals. Only the service's durable
// cutoff receipt can attest additional records carried across successive offers.
function verifiedSightings(machine, roster, saved) {
  const format = 'onem1nd-relan-sighting-v3';
  const offers = Array.isArray(saved?.offers) ? saved.offers : [{ offer: saved?.offer }];
  const signed = saved?.format === format && Array.isArray(saved.offers) && Array.isArray(saved.heads) &&
    Number.isSafeInteger(saved.at) && verifySignature((memberOf(roster, machine) ?? removedOf(roster, machine))?.sign,
      Buffer.from(canonicalJson([format, machine, offers.map(item => [item?.offer?.signature ?? null, item?.state ?? null,
        item?.at ?? null, item?.names ?? null]), saved.heads, saved.at])), saved.signature);
  const names = new Map();
  for (const item of offers.slice(0, MAX_MEMBERS)) {
    let offer;
    try { offer = validateRoster(item?.offer); } catch { continue; }
    if (offer.relanId !== roster.relanId || offer.genesis !== roster.genesis || offer.signature === roster.signature ||
      acceptRoster(roster, offer) === 'adopt') continue;
    const base = offerBase(offer, roster);
    const retained = signed && Array.isArray(item.names) ? item.names : [];
    const offersOnly = offer.removed.filter(entry => !retained.some(prior => prior?.machine === entry.machine));
    const entries = [...offersOnly, ...retained];
    for (const entry of entries) {
      if (!entry?.machine || entry.machine === machine || names.has(entry.machine) || removedOf(roster, entry.machine) ||
        !roster.legacy && !memberOf(roster, entry.machine)) continue;
      if (entries.filter(value => value?.machine === entry.machine).every(value =>
        rejoinReleases(roster, entry.machine, value, Number.isSafeInteger(value.base) ? value.base : base))) continue;
      names.set(entry.machine, entry);
    }
  }
  return names;
}

export function acceptedRemoval(roster, machine) {
  return removedOf(roster, machine) ?? sightings.get(roster)?.get(machine) ?? null;
}

export function acceptedHead(head, roster) {
  const seen = head && sightings.get(roster)?.get(head.machine);
  if (seen) return head.sequence === seen.sequence && headDigest(head) === seen.digest;
  return headAuthorized(head, roster);
}

function payload(network, admission, machine, bucket, key, value) {
  return Buffer.from(canonicalJson([format, network, admission, machine, bucket, key.toLowerCase(), value]));
}

function signedRecord(wire) {
  if (wire?.relayAuthor?.format !== format) return wire;
  const { relayAuthor, ...record } = wire;
  return { ...relayAuthor, record };
}

function proofFiles(paths, key) {
  if (!/^[a-f0-9]{64}$/i.test(key) || !paths.mind) return [];
  const relay = path.join(paths.mind, 'user', 'relay');
  const name = key.toLowerCase() + '.json';
  // A reader racing relocation or replacement reaches the destination after the source.
  return ['wake/policies/proofs', 'legacy-policy-proofs', 'policy-proofs'].map(directory => path.join(relay, directory, name));
}

// Move the r6 directory together so a write to one binding also preserves every other binding's evidence.
async function relocatePolicyProofs(paths, [original, relocated]) {
  const legacy = path.dirname(original);
  if (!(await lstatDurableFile(legacy))?.isDirectory()) return;
  const directory = path.dirname(relocated);
  if (await lstatDurableFile(directory)) return;
  await assertNoLinks(legacy, { root: paths.mind });
  try { await renameDurableFile(legacy, directory); }
  catch (error) {
    // Another binding can complete the move under its own record lock.
    if (!(await lstatDurableFile(directory))?.isDirectory() || await lstatDurableFile(legacy)) throw error;
  }
}

function parseProofs(bytes) {
  if (!bytes || bytes.length > 8192) return [];
  try {
    const saved = JSON.parse(bytes);
    return Array.isArray(saved) && saved.length <= 2
      ? saved.filter(item => /^[a-f0-9]{64}$/.test(item?.digest) && item.author?.format === format && item.author.network === null)
      : [];
  } catch (error) {
    if (error instanceof SyntaxError) return [];
    throw error;
  }
}

function detachedProofs(file) {
  try { return parseProofs(lstatDurableFileSync(file) && readDurableFileSync(file, { limit: 8192 })); }
  catch (error) {
    if (error instanceof RangeError || error.code === 'EBUSY') return [];
    throw error;
  }
}

async function readPolicyProof(files, digest) {
  for (const file of files) {
    if (!await lstatDurableFile(file)) continue;
    const bytes = await readDurableFile(file, { regularOnly: true, prefixBytes: 8193 });
    const proof = parseProofs(bytes).find(item => item.digest === digest);
    if (proof) return proof;
  }
  return null;
}

function withPolicyProof(paths, key, wire) {
  if (wire?.kind !== 'relay-wake-policy' || Object.hasOwn(wire, 'relayAuthor')) return wire;
  const digest = hashBytes(Buffer.from(canonicalJson(wire)));
  for (const file of proofFiles(paths, key)) {
    const proof = detachedProofs(file).find(item => item.digest === digest);
    if (proof) return { ...wire, relayAuthor: proof.author };
  }
  return wire;
}

// A shared folder can deliver the policy and its proof in either order. Keep
// the proof for the visible revision until the replacement is visible too.
export async function stagePolicyProof(paths, key, previous, record, author) {
  const files = proofFiles(paths, key);
  await relocatePolicyProofs(paths, files);
  const [original, relocated, destination] = files;
  const digest = hashBytes(Buffer.from(canonicalJson(record)));
  const before = previous && hashBytes(Buffer.from(canonicalJson(previous)));
  const prior = before && before !== digest && await readPolicyProof(files, before);
  const kept = prior && !recordVerdict(null, 'policies', key, { ...previous, relayAuthor: prior.author }).refused;
  await writeDurableFile(destination, JSON.stringify([...(kept ? [prior] : []), { digest, author }]));
  for (const old of [original, relocated]) {
    if (await lstatDurableFile(old)) await removeDurableFile(old);
  }
}

export async function removePolicyProof(paths, key) {
  const files = proofFiles(paths, key);
  if (!files.length) return;
  await relocatePolicyProofs(paths, files);
  for (const file of files) {
    if (await lstatDurableFile(file)) await removeDurableFile(file);
  }
}

export async function sealRecord(paths, bucket, key, value, aclRunner) {
  const roster = acceptedRoster(paths);
  if (!roster && !hasMemberIdentity(paths)) return value;
  const member = memberOf(roster, paths.machine);
  if (roster && !member?.sign) throw refused();
  const identity = await openMemberIdentity({ localDirectory: paths.localDirectory, aclRunner });
  if (roster && identity.signPublic !== member.sign) throw refused();
  const record = JSON.parse(JSON.stringify(value));
  const network = roster ? [roster.relanId, roster.genesis] : null;
  const admission = member?.rejoined?.admitted ?? 0;
  const proof = { format, machine: paths.machine, publicKey: identity.signPublic, network, admission,
    signature: identity.sign(payload(network, admission, paths.machine, bucket, key, record)) };
  // Existing status readers project the policy fields directly from the shared JSON.
  if (bucket === 'policies' && record?.kind === 'relay-wake-policy' && !Object.hasOwn(record, 'relayAuthor')) {
    return { ...record, relayAuthor: proof };
  }
  return { ...proof, record };
}

export function recordVerdict(roster, bucket, key, wire, paths) {
  if (paths && bucket === 'policies') wire = withPolicyProof(paths, key, wire);
  wire = signedRecord(wire);
  if (wire === null) return { value: null };
  if (wire?.format !== format) {
    if (!roster) return { value: wire };
    return { refused: true };
  }
  if (!Object.hasOwn(wire, 'record') || typeof wire.machine !== 'string' || !Number.isSafeInteger(wire.admission) || wire.admission < 0 || wire.network !== null &&
    (!roster || !Array.isArray(wire.network) || wire.network.length !== 2 || wire.network[0] !== roster.relanId || wire.network[1] !== roster.genesis)) return { refused: true };
  const member = memberOf(roster, wire.machine);
  const removed = acceptedRemoval(roster, wire.machine);
  if (bucket === 'record-locks' && wire.record?.kind === 'wake-lock' && wire.record.machine !== wire.machine) return { refused: true };
  if (roster && (member ?? removed)?.sign !== wire.publicKey || member && (member.rejoined?.admitted ?? 0) !== wire.admission ||
    !verifySignature(wire.publicKey, payload(wire.network, wire.admission, wire.machine, bucket, key, wire.record), wire.signature)) return { refused: true };
  return removed ? { refused: true, removed, historicalValue: wire.record } : { value: wire.record, machine: wire.machine };
}

function receiptPath(paths, key) {
  if (!/^[a-f0-9]{64}$/i.test(key)) return null;
  return path.join(paths.localDirectory, 'relay-policy-receipts', key.toLowerCase() + '.json');
}

// A stale folder replacement must not erase the survivor's last durable policy.
export async function rememberPolicy(paths, key, wire) {
  const file = receiptPath(paths, key);
  if (!file || signedRecord(wire)?.format !== format) return;
  const bytes = Buffer.from(JSON.stringify(wire));
  if (!(await readDurableFile(file, { maxBytes: 1 << 20, tooLarge: () => new RangeError('Policy receipt exceeds its limit') }))?.equals(bytes)) {
    await writeDurableFile(file, bytes);
  }
}

export async function observePolicy(paths, key, wire) {
  const roster = acceptedRoster(paths);
  const proof = wire?.kind === 'relay-wake-policy' && !Object.hasOwn(wire, 'relayAuthor')
    && await readPolicyProof(proofFiles(paths, key), hashBytes(Buffer.from(canonicalJson(wire))));
  const proved = proof ? { ...wire, relayAuthor: proof.author } : wire;
  if (signedRecord(proved)?.format === format && !recordVerdict(roster, 'policies', key, proved).refused) await rememberPolicy(paths, key, proved);
  return acceptedPolicy(paths, key, wire, roster, proved);
}

export async function forgetPolicy(paths, key) {
  const file = receiptPath(paths, key);
  if (file) {
    await removeDurableFile(file);
    await removeDurableFile(file + '.history');
  }
}

// An exact pack frozen by the signed removal establishes that these bytes
// existed at the cutoff, including a policy from before records had writers.
export async function witnessPolicy(paths, roster, head, key, wire) {
  const file = receiptPath(paths, key);
  if (!file) return;
  await writeDurableFile(file + '.history', JSON.stringify({ genesis: roster.genesis, machine: head.machine,
    cutoff: headDigest(head), hash: hashBytes(Buffer.from(canonicalJson(wire))) }));
}

export function acceptedPolicy(paths, key, wire, roster = acceptedRoster(paths), proved = withPolicyProof(paths, key, wire)) {
  const decision = recordVerdict(roster, 'policies', key, proved);
  if (!decision.refused && (wire !== null || !roster)) return decision.value;
  if (!paths.localDirectory) paths = recordPaths(paths.mind, paths.machine);
  const file = receiptPath(paths, key);
  const receipt = file && readDurableFileSync(file, { limit: 1 << 20 });
  if (receipt) {
    const saved = recordVerdict(roster, 'policies', key, JSON.parse(receipt));
    if (!saved.refused) return saved.value;
  }
  const bytes = file && readDurableFileSync(file + '.history', { limit: 2048 });
  if (bytes && roster && wire !== null) {
    const witness = JSON.parse(bytes);
    const attested = acceptedRemoval(roster, witness.machine)?.digest === witness.cutoff ||
      roster.checkpoints.some(entry => entry.machine === witness.machine && entry.digest === witness.cutoff);
    if (witness.genesis === roster.genesis && attested &&
      witness.hash === hashBytes(Buffer.from(canonicalJson(wire)))) return decision.removed ? decision.historicalValue : wire;
  }
  return null;
}
