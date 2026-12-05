import { randomBytes, randomUUID } from 'node:crypto';
import { watch } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { eligibleAddresses, parsePeerAddress } from './addresses.mjs';
import { canonicalJson, CoreError, hashBytes, validateMachineName } from '../service/identity.mjs';
import { acceptedRoster, recordVerdict } from '../relay/record-auth.mjs';
import { durableFileFailure, readDurableFile, removeDurableFile } from './durable-files.mjs';
import { adoptLegacyHead, resealPacks, withOriginWrite } from '../sync/origin.mjs';
import { openFolderTransport, replicate } from '../sync/replicate.mjs';
import { openDiscovery, privateAddresses } from './discovery.mjs';
import { ackEnrollment, beginEnrollment, cancelEnrollment, createEnrollmentHost, InvalidJoinCheckpoint, newDestinationId, openJoinCheckpoint, pollEnrollment, restoreEnrollment } from './enrollment.mjs';
import { openRelanListener, openRelanTransport } from './http.mjs';
import { createRelanKey, finishInitialRelanKey, keyOf, loadRelanKey, MAX_OUT, mergeKeyrings, readPrivateJson, saveRelanKey, writePrivateJson } from './keys.mjs';
import { createRekeyHost, openMemberIdentity, openPins, requestRekey } from './rekey.mjs';
import { createPairing, pairRelan } from './pairing.mjs';
import { openKnownPeers, tailscalePeers } from './peers.mjs';
import { acceptRoster, createRoster, handoffValid, headAuthorized, headDigest, headSignedBy, identityTaken, LEASE_MS, leaseRequest, loadRoster,
  MAX_CHECKPOINTS, MAX_MEMBERS, MAX_REMOVED, memberOf, nextRoster, offerBase, readLease, readLeaseRequest, rejoinReleases, removedOf, saveRoster,
  readmissionHistoryBytes, signHandoff, signHead, signLease, validateRoster, verifySignature } from './roster.mjs';

// Sampling tolerates routine wall/monotonic differences up to one second; larger steps end the lease.
const CLOCK_SLACK_MS = 1000;
const REFUSALS_FILE = 'relan-refusals.json';
const REFUSALS_FORMAT = 'onem1nd-relan-refusals-v1';
const MAX_REFUSALS = 256;

// The phases of one entry into a network in which the machine still asks, and those in which it holds the key but not yet the history.
const ACTIVE = new Set(['requesting', 'waiting', 'key', 'importing']);
const IMPORTING = new Set(['key', 'importing']);
// Outstanding challenges per admitted identity (B21e security 4): one per initiation, so an identical replay finds its own and a new
// initiation never displaces another one still waiting for its answer.
const CHALLENGES_PER_IDENTITY = 8;
// Removals seen in an authenticated later roster this computer's person has not accepted yet (B21e security 4).
// The file is signed with this computer's identity (B21e security 5): the heads it froze are bound to the offer it saw; an edited or
// unsigned file keeps the removals with nothing served past them.
// B21e security 6: the file keeps one record per computer that proposed a host change, with its state (pending, rejected, expired);
// a rejection or an expiry ends only the host change, the computers its offers put out stay refused here.
// B21e security 7 (decided 2026-11-15): so does a roster that puts out the proposer itself (state `out`); it never readmits anyone.
const SIGHTING_FILE = 'relan-sighting.json';
const SIGHTING_FORMAT = 'onem1nd-relan-sighting-v3';
const OFFER_STATES = new Set(['pending', 'rejected', 'expired', 'out']);
// Host changes the person rejected (B21e security 5), matched by the signature of the offer itself (B21e security 6): that offer is
// not shown again, and a later offer of the same computer is seen like any other.
const REJECTED_FILE = 'relan-rejected.json';
const REJECTED_FORMAT = 'onem1nd-relan-rejected-v2';
// A key only this computer holds (B21e security 5): it seals what is published while a put-out waits for its key or a removal seen
// here is unsettled, so nothing new is sealed with the key the computer put out still holds. Sealed again with the next network key.
const HOLD_FILE = 'relan-hold.json';
const HOLD_FORMAT = 'onem1nd-relan-hold-v1';
// An unsettled take-over expires (B21e security 5): ten minutes after it was seen, on the wall and the monotonic clock, whichever first.
export const TAKEOVER_MS = 600000;
// Initiations remembered per identity for the request window, so a replay never takes a slot again (B21e security 5).
const SEEN_PER_IDENTITY = 256;
const REQUEST_WINDOW_MS = 120000;

export async function createRelan(options = {}) {
  const { origin, localDirectory = origin?.paths?.localDirectory, store = origin?.store, aclRunner = store?.aclRunner, now = () => Date.now() } = options;
  const machine = validateMachineName(options.machine ?? origin?.machine);
  if (!origin?.paths?.origin || !localDirectory) throw new CoreError(500, 'internal_error', 'ReLAN needs a local mirror and a local directory.');
  const keyOptions = { localDirectory, store, aclRunner };
  const knownPeers = await openKnownPeers({ ...keyOptions, allowLoopback: options.allowLoopback });
  let tailnetPeers = [];
  let tailnetTask = null;
  let nextTailnetAt = 0;
  const remembering = new Map();
  const leftFile = path.join(localDirectory, 'relan-left.json');
  // leaseMs (B21e security): how long a roster lease from the host lets this member serve and exchange history after it asked for it,
  // and how long the host serves after a member last reached it. LEASE_MS in roster.mjs; tests shorten it.
  const timers = { initialMs: 3000, announceMs: 2000, hostLossMs: 10000, tickMs: 250, retryMs: 1000, mediumMs: 5000, joinPollMs: 1000, leaseMs: LEASE_MS, takeoverMs: TAKEOVER_MS, ...options.timers };
  // Lease time runs on a monotonic clock (B21e security 2): a wall clock that jumps neither extends nor revives a lease.
  const monotonic = options.monotonic ?? (() => performance.now());
  for (const value of Object.values(timers)) {
    if (!Number.isFinite(value) || value < 1) throw new CoreError(422, 'invalid_relan_timer', 'ReLAN timers must be positive.');
  }
  const longPollMs = options.longPollMs ?? Math.max(timers.hostLossMs, timers.retryMs * 3);
  if (!Number.isFinite(longPollMs) || longPollMs < 1) throw new CoreError(422, 'invalid_relan_timer', 'The ReLAN long-poll timer must be positive.');
  const startedAt = options.startedAt ?? now();
  let openedAt = now();
  // When this machine last started to meet the others: at start, under a new network key and on new bindings. Until a first window
  // has passed since then, an empty view of the others is not a lost host and this machine does not elect itself.
  let electionFrom = monotonic();
  const peers = new Map();
  const candidates = new Map();
  // Machines of this network that refused this machine's key while it holds no roster: the network already moved to a newer key.
  const refusedBy = new Map();
  let refusalWrites = Promise.resolve();
  let refusalSession = null;
  let uncertainRefusalAt = -Infinity;
  const discoveryWaiters = new Set();
  const probing = new Set();
  const probes = new Set();
  let material = await loadRelanKey(keyOptions);
  let retained = material;
  if (await isLeft()) material = null;
  // This machine's identity in the network (rekey.mjs). The identities met in a signed /state are only noted (pins), to report a
  // change; the identity trusted for a machine is the one the host's signed roster holds (roster.mjs, B21e security).
  let identity, signer;
  const pins = await openPins(keyOptions);
  const catchUpAt = new Map();
  // The roster, the lease that lets this member serve, and a take-over waiting for this computer's person.
  let roster;
  let lease = null;
  let leaseEverAt = null;
  let leaseTask = null;
  let nextLeaseAt = 0;
  // On the host (B21e security 2): when each member of the roster last reached it with its own identity (a lease or a key request), on
  // the monotonic clock, and the lease request nonces already answered. Memory only: a restarted host serves nobody until one does.
  const reached = new Map();
  const leaseChallenges = new Map();
  const leaseSeen = new Map();
  let hintHost = null;
  let takeoverOffer = null;
  // A later roster authenticated here that puts out computers this one still admits: its put-out list applies at once, only the
  // host change waits for the person (B21e security 4). `heads` is what this computer served when it saw it, the most it serves now.
  let sighting = null;
  let expiring = null;
  // Rejected host changes, and the last offer of each computer passed over for that, which the person can still accept.
  let rejected = [];
  const declined = new Map();
  // The local key of an unsettled removal (HOLD_FILE) and the pass that seals its packs again once the new key is in place.
  let hold = null;
  let opening = 0;
  let sealing = null;
  let nextSealAt = 0;
  // The new key of a put-out that could not be written yet (a locked key file): retried until it lands, serving nothing meanwhile.
  let rotating = null;
  let nextRotateAt = 0;
  let handingOff = null;
  let rosterCreating = null;
  let rosterChain = Promise.resolve();
  const rosterFetchAt = new Map();
  let putOutHere = false;
  let creatingKey = null;
  let membership = Promise.resolve();
  let generation = 0;
  let epoch = 0;
  let maxEpoch = 0;
  let hosting = false;
  let host = null;
  let lastHostAt = null;
  let lastEndpoint = null;
  let unconfirmedHost = null;
  let checkpointEndpoint = null;
  let endpointWrites = Promise.resolve();
  let hostCheck = null;
  let nextHostCheck = -Infinity;
  let lastError = null;
  let lastErrorPeer = null;
  let remote = null;
  let remotePeer = null;
  let remoteName = null;
  let closed = false;
  let syncing = null;
  let pending = false;
  let pollTask = null;
  let nextPollAt = 0;
  let retryAt = null;
  let watcher = null;
  let interval = null;
  let announcement = null;
  let discovery = null;
  let listener = null;
  let networking = null;
  let networkSignature = null;
  let networkGeneration = 0;
  // An unavailable network (no private address, a busy port) is a state of the member, never a failure of the service.
  let networkState = { state: 'unavailable', code: 'starting' };
  // The chosen folder is one more place to replicate with, through the same folder transport and the same envelope key.
  const medium = typeof options.medium === 'string' && path.isAbsolute(options.medium) ? path.resolve(options.medium) : null;
  let mediumState = medium ? { state: 'pending' } : null;
  let mediumWatcher = null;
  let nextMediumAt = 0;
  let autoKeying = false;
  let pairing = newPairing();
  // Entering a network with the permission of a member (enrollment.mjs): the checkpoint of this machine's own join, the person's
  // choice between creating a network and joining one, and the requests other machines make to this one.
  const checkpoint = openJoinCheckpoint(keyOptions);
  const entrySetting = options.entry ?? { value: 'auto', get() { return this.value; }, async set(choice) { this.value = choice; return choice; } };
  const joinWaiters = new Set();
  const joinTtlMs = options.joinTtlMs ?? 600000;
  let joining = null;
  let joinTask = null;
  let joinToken = 0;
  let joinAbort = null;
  let approvedJoin = null;
  // The new key after a put-out goes only to the identity the roster holds for a machine that stays, with the roster that goes with it,
  // and only by a computer that serves (B21e security 2): a member under a current lease, the host while a member reaches it.
  let rekey;
  const enrollment = options.enrollment === false ? null : createEnrollmentHost({ getKey: () => material, now, isNameTaken: nameInUse,
    ...(options.enrollment && typeof options.enrollment === 'object' ? options.enrollment : {}), onChange: () => options.onStatus?.(status()), onApprove: admitJoin });

  function keyProvider(keyId) {
    return keyOf(material ?? retained, keyId) ?? (hold && hold.keyId === keyId ? hold.key : null) ?? options.keyProvider?.(keyId) ?? null;
  }

  // ---- the roster and the lease (roster.mjs, B21e security)

  // The roster of the network this machine holds the key of; one of another network does not count.
  function currentRoster() { return roster && material && roster.relanId === material.relanId ? roster : null; }
  function isAuthority() { return currentRoster()?.host === machine; }
  // Put-outs of the held roster whose new key is not this computer's key yet (B21e security 4): on the host, a key file that could not
  // be written; on a stayer, a roster that arrived before its key. The computers put out still hold this key, so nothing is served.
  function pendingRemovals(held = currentRoster()) {
    if (!held || !material) return [];
    return held.removed.filter(item => (item.rotation ?? 0) > (material.rotation ?? 0));
  }
  function currentSighting() {
    const held = currentRoster();
    return sighting && held && sighting.offer.relanId === held.relanId && sighting.offer.genesis === held.genesis ? sighting : null;
  }
  function sighted(name) { return currentSighting()?.names.get(name) ?? null; }
  // The removals of host changes still waiting for the person: the ones shown as out (status). The removals of a host change that
  // was rejected or expired stay refused all the same (outList), until the host's own put-out settles them (B21e security 6).
  function shownOut() {
    const held = currentRoster();
    if (!held) return material?.out ?? [];
    const seen = new Map();
    for (const record of currentSighting()?.offers ?? []) {
      if (record.state !== 'pending') continue;
      for (const [name, item] of record.names) if (!removedOf(held, name) && !seen.has(name)) seen.set(name, item);
    }
    return [...held.removed, ...seen.values()];
  }
  function needsRosterUpgrade(held = currentRoster()) {
    return Boolean(held?.legacy && (material?.rosterGenesis !== held.genesis || held.members.length > 1));
  }
  // This member serves and exchanges history while it holds a lease from the host of its roster that it asked for less than the
  // lease length ago, on the monotonic clock; a wall clock that moved past the lease, or back before the ask, ends it too, and an
  // ended lease stays ended until the host renews it. Without one it keeps its own data and serves nothing.
  // The host serves while it can confirm it still is the host (B21e security 2): another member of its roster reached it with its
  // own identity within the lease length. A host alone in its roster has nobody to be cut off from and serves as before.
  function serving() {
    if (joining?.retryKey || joining && ['requesting', 'waiting', 'key'].includes(joining.phase)) return false;
    const held = currentRoster();
    if (!held || needsRosterUpgrade(held) || pendingRemovals(held).length) return false;
    if (held.host === machine) return hostConfirmed(held);
    if (!lease || lease.lapsed || lease.hostKey !== held.hostKey) return false;
    const wall = now();
    const elapsed = monotonic() - lease.askedMono;
    if (monotonic() >= lease.untilMono || wall >= lease.untilWall || wall < lease.askedWall - CLOCK_SLACK_MS
      || Math.abs(wall - lease.askedWall - elapsed) > CLOCK_SLACK_MS) { lease.lapsed = true; return false; }
    return true;
  }
  function hostConfirmed(held) {
    const others = held.members.filter(item => item.machine !== machine);
    if (others.length === 0) return true;
    const at = monotonic();
    return others.some(item => reached.has(item.machine) && at - reached.get(item.machine) < timers.leaseMs);
  }
  function leaseState() {
    if (!material) return null;
    if (isAuthority()) return 'host';
    if (serving()) return 'current';
    return leaseEverAt === null && now() - openedAt < timers.leaseMs ? 'waiting' : 'lapsed';
  }
  const headVerifier = head => headAuthorized(head, currentRoster());
  // A shared folder carries history only under the same approved roster and lease as the network listener.
  function mediumMode() {
    if (serving() && !currentSighting()) return 'roster';
    return null;
  }
  const ownSigner = head => {
    if (!headVerifier(head)) return null;
    return head.signature ? head : signHead(head, { relanId: material.relanId, identity });
  };
  // A direct local publication can sign one new entry at commit. A later scan of the mirror has no such provenance.
  keyProvider.signLocalHead = (directory, head, previous) => {
    const held = currentRoster();
    if (closed || !material || head.machine !== machine || path.relative(origin.paths.origin, directory) !== '' ||
        head.signature || held && memberOf(held, machine)?.sign !== identity.signPublic ||
        head.sequence !== (previous?.sequence ?? 0) + 1) return head;
    if (previous && !(held ? headAuthorized(previous, held) : headSignedBy(previous, material.relanId, identity.signPublic))) return head;
    return signHead(head, { relanId: material.relanId, identity });
  };

  // A computer put out of the network: nothing new of it is taken past the last sequence the host held when it was put out. With a
  // roster, the roster says who is out (a readmission the host approved clears it on every member); before one, the key file does.
  function outList() {
    const held = currentRoster();
    if (held) {
      const seen = [...(currentSighting()?.names.values() ?? [])].filter(item => !removedOf(held, item.machine));
      return [...held.removed, ...seen].map(({ machine: name, rotation, at, sequence }) => ({ machine: name, rotation, at, sequence }));
    }
    return material?.out ?? [];
  }
  function outEntry(name) { return outList().find(item => item.machine === name) ?? null; }
  function isOut(name) { return outEntry(name) !== null; }
  function admits(name, sequence) {
    const item = outEntry(name);
    return !item || Number.isSafeInteger(sequence) && sequence <= item.sequence;
  }

  function encryption() {
    if (!material) throw new CoreError(409, 'encryption_key_missing', 'Pair this device or host a ReLAN before publishing.');
    // B21e security 5: while a put-out waits for its key or a removal seen here is unsettled, new history is sealed with the key only
    // this computer holds, never with the one the computer put out still holds; it is sealed again with the next key (settleHold).
    // The replacement key becomes current for publishers only after the retained packs are readable under it.
    if (hold || windowOpen()) {
      if (!hold) throw new CoreError(409, 'encryption_key_missing', 'This device is waiting for the new network key.');
      return { algorithm: 'aes-256-gcm', keyId: hold.keyId };
    }
    return { algorithm: 'aes-256-gcm', keyId: material.keyId };
  }

  // ---- the hold key (B21e security 5)

  // A removal is unsettled here while the held roster names a rotation above this computer's key, or a removal sighted is not settled.
  function windowOpen() { return Boolean(material) && (pendingRemovals().length > 0 || currentSighting() !== null); }

  // Written before the window opens, so the first pack sealed in it already has a key that survives a restart.
  async function ensureHold() {
    if (hold || !material) return;
    const value = { keyId: randomUUID(), key: randomBytes(32) };
    await writePrivateJson(keyOptions, HOLD_FILE, { format: HOLD_FORMAT, relanId: material.relanId, keyId: value.keyId, key: value.key.toString('base64url') });
    hold = value;
  }

  // The hold key is written before the roster or sighting that opens its window lands (B21e hang): until then the window looks
  // closed, and the tick must not seal the key away, or the window opens without one and nothing can be published in it.
  async function openingWindow(run) {
    opening += 1;
    try { return await run(); } finally { opening -= 1; }
  }

  function restoreHold(saved) {
    if (saved?.format !== HOLD_FORMAT || typeof saved.keyId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(saved.keyId) || typeof saved.key !== 'string') return;
    const key = Buffer.from(saved.key, 'base64url');
    if (key.length === 32) hold = { keyId: saved.keyId, key };
  }

  // Once the window is closed, the packs sealed with the hold key are sealed again with the current key, which the computer put out
  // does not hold (a rejected or expired host change no longer closes it, B21e security 6); the hold key is dropped under the same
  // writer lock, so nothing sealed with it lands afterwards. Until then nothing of this computer is exchanged.
  function settleHold(startup = false) {
    if (!hold || closed || !material || windowOpen() || opening) return Promise.resolve();
    if (!sealing) {
      const current = material, held = hold;
      sealing = resealPacks(origin, { from: held.keyId, keyId: current.keyId, keyProvider, commit: async () => {
        if (closed || material !== current || hold !== held || windowOpen() || opening) return;
        await removePrivateFile(HOLD_FILE);
        hold = null;
      } }).catch(error => {
        if (startup && durableFileFailure(error)) throw error;
        nextSealAt = monotonic() + timers.retryMs * 5;
        report(error);
      }).finally(() => { sealing = null; });
    }
    return sealing;
  }

  function maintainHold() {
    if (!hold || sealing || closed || windowOpen() || opening || monotonic() < nextSealAt) return;
    settleHold().then(() => { if (!hold) wake(); });
  }

  async function ensureKey() {
    if (material?.initialRoster) await finishFirstRoster();
    if (material) return material;
    if (joinActive()) throw new CoreError(409, 'join_pending', 'This device is joining a network; finish or cancel that first.');
    if (!creatingKey) {
      const currentGeneration = generation;
      creatingKey = (async () => {
        const existed = await loadRelanKey(keyOptions) !== null;
        const migrate = entrySetting.get() === 'auto' && ['folder', 'onedrive'].includes(options.originKind);
        const value = await createRelanKey(migrate ? { ...keyOptions, firstRoster: async first =>
          createRoster({ relanId: first.relanId, machine, identity, legacy: false, checkpoints: await legacyCheckpoints(), now: now() }) } : keyOptions);
        return { value, existed };
      })().then(async ({ value, existed }) => {
        assertOpen();
        if (generation !== currentGeneration) throw new CoreError(409, 'relan_changed', 'The ReLAN membership changed.');
        await clearLeft();
        assertOpen();
        material = value;
        retained = value;
        // A network made here has a roster from its first moment and takes members only through approved joins; a key that was
        // already on disk (made before rosters existed) gets its roster when this machine hosts (legacy, roster.mjs).
        if (material.initialRoster) await finishFirstRoster();
        else if (!currentRoster() && !existed) await createRosterNow({ legacy: false });
        await options.onKey?.(material);
        announce();
        return material;
      }).finally(() => { creatingKey = null; });
    }
    return creatingKey;
  }

  function newPairing() {
    return createPairing({ getKey: () => material, ensureKey, now });
  }

  function ownState() {
    const held = currentRoster();
    const electionEligible = !joining || !['requesting', 'waiting', 'key'].includes(joining.phase);
    return { machine, relanId: material?.relanId ?? null, epoch, hosting, preferred: options.preferred === true, startedAt, uptimeMs: Math.max(0, now() - startedAt), memberKey: identity.public,
      electionEligible, rosterVersion: held?.version ?? 0, rosterHost: held?.host ?? null, rosterLegacy: held?.legacy === true, rosterGenesis: held?.genesis ?? null };
  }

  function status() {
    return {
      ...ownState(),
      paired: material !== null,
      left: material === null && retained !== null,
      host: hosting ? machine : host,
      listeners: listener?.listeners.map(({ address, port }) => ({ address, port })) ?? [],
      discovery: discovery?.listeners ?? [],
      peers: destinations(),
      members: [...peers.values()].filter((peer) => now() - peer.seenAt <= timers.hostLossMs).map(({ machine, hosting, preferred, startedAt, epoch, seenAt, address, port }) => ({ machine, hosting, preferred, startedAt, epoch, seenAt, address, port })).sort((left, right) => left.machine.localeCompare(right.machine, 'en')),
      lastError,
      network: networkState,
      medium: mediumState,
      publishing: material !== null && !joinActive(),
      holding: observationHeld(),
      join: joinView(),
      enrollments: enrollment?.list() ?? [],
      entry: entryView(),
      rotation: (material ?? retained)?.rotation ?? 0,
      out: shownOut().map(({ machine: name, at }) => ({ machine: name, at })),
      putOut: putOutHere,
      roster: currentRoster() ? { version: roster.version, host: roster.host, members: roster.members.map(item => item.machine), legacy: roster.legacy } : null,
      lease: material ? { state: leaseState(), until: !isAuthority() && lease ? new Date(lease.untilWall).toISOString() : null } : null,
      takeover: takeoverOffer ? { machine: takeoverOffer.host, version: takeoverOffer.version } : null,
      hostChanges: hostChanges(),
    };
  }

  // For a later notice screen (B21e security 6): who proposed each host change seen here, when it was seen and when it ends here, its
  // state and the computers it put out. Names, versions and times only. On the host the end is the expiry that puts those computers out
  // (expireSighting); on another computer it is the expiry that drops the host change, and a rejected one has none.
  function hostChanges() {
    const known = currentSighting();
    const authority = isAuthority();
    const iso = value => Number.isFinite(value) ? new Date(value).toISOString() : null;
    const list = (known?.offers ?? []).map(record => ({ machine: record.offer.host, version: record.offer.version, state: record.state, seenAt: iso(record.at),
      expiresAt: authority ? iso(known.at + timers.takeoverMs) : ['rejected', 'out'].includes(record.state) ? null : iso(record.at + timers.takeoverMs + timers.leaseMs),
      out: [...record.names.keys()] }));
    if (takeoverOffer && !list.some(item => item.machine === takeoverOffer.host && item.version === takeoverOffer.version)) {
      list.push({ machine: takeoverOffer.host, version: takeoverOffer.version, state: 'pending', seenAt: null, expiresAt: null, out: [] });
    }
    return [...list, ...lateChanges()];
  }

  function report(error, peer = null) {
    if (!closed) {
      lastError = { code: error?.code ?? 'relan_unavailable', message: error?.message ?? 'ReLAN is unavailable.' };
      lastErrorPeer = peer;
    }
  }

  function announce() {
    if (closed || !material || !listener || !discovery) return;
    discovery.send({ format: 'hivem1nd-relan-v1', relanId: material.relanId, host: machine, epoch, port: listener.listeners[0].port }); // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  }

  function destinations() {
    return [...new Map([...knownPeers.list(), ...tailnetPeers].map((peer) => [`${peer.address}:${peer.port}`, peer])).values()]
      .sort((left, right) => left.address.localeCompare(right.address, 'en') || left.port - right.port);
  }

  function refreshTailnet() {
    if (options.tailscale !== true || closed || tailnetTask || now() < nextTailnetAt) return tailnetTask;
    nextTailnetAt = now() + 30000;
    tailnetTask = tailscalePeers({ execFile: options.execFile }).then((value) => {
      if (!closed) { tailnetPeers = value; announce(); }
    }).finally(() => { tailnetTask = null; });
    return tailnetTask;
  }

  async function remember(address, discoveryPort) {
    if (closed) return;
    let peer;
    try { peer = parsePeerAddress(`${address}:${discoveryPort ?? 43119}`, 43119, { allowLoopback: options.allowLoopback }); } catch { return; }
    if (knownPeers.list().some((known) => known.address === peer.address && known.port === peer.port)) return;
    const key = `${peer.address}:${peer.port}`;
    if (remembering.has(key)) return remembering.get(key);
    const operation = knownPeers.add(peer);
    remembering.set(key, operation);
    try {
      if (await operation) announce();
    } finally {
      remembering.delete(key);
    }
  }

  async function rememberAddress(address) {
    const matches = [...candidates.values()].filter((candidate) => candidate.address === address);
    if (matches.length === 0 && !knownPeers.list().some((peer) => peer.address === address)) await remember(address);
    else for (const candidate of matches) await remember(address, candidate.discoveryPort);
  }

  async function addPeer(value) {
    assertOpen();
    await knownPeers.add(parsePeerAddress(value, 43119, { allowLoopback: options.allowLoopback }));
    announce();
    return status();
  }

  async function removePeer(value) {
    assertOpen();
    await knownPeers.remove(parsePeerAddress(value, 43119, { allowLoopback: options.allowLoopback }));
    return status();
  }

  function receive(packet, source) {
    if (closed || !listener || packet.host === machine || isOut(packet.host)) return;
    for (const [name, peer] of candidates) if (now() - peer.seenAt > timers.hostLossMs * 2) candidates.delete(name);
    const key = `${source.address}:${packet.port}`;
    if (candidates.size >= 256 && !candidates.has(key)) return;
    candidates.set(key, { address: source.address, port: packet.port, discoveryPort: source.port, machine: packet.host, relanId: packet.relanId, seenAt: now() });
    for (const resolve of discoveryWaiters) resolve();
    if (!material || packet.relanId !== material.relanId || probing.has(key)) return;
    const operation = probe(packet, source, key);
    probes.add(operation);
    operation.catch(report).finally(() => probes.delete(operation));
  }

  function saveRefusals({ relanId, keyId }, open = true) {
    const elapsed = monotonic(), wall = now();
    const wallTime = at => Math.ceil(wall - Math.max(0, elapsed - at));
    const entries = [...refusedBy].map(([name, { refusedAt }]) => [name, wallTime(refusedAt)]);
    const uncertainWall = elapsed - uncertainRefusalAt <= timers.hostLossMs ? wallTime(uncertainRefusalAt) : null;
    const saved = { format: REFUSALS_FORMAT, relanId, keyId, entries, open, uncertainWall };
    const write = refusalWrites.then(() => writePrivateJson(keyOptions, REFUSALS_FILE, saved));
    refusalWrites = write.catch(report);
    return write;
  }

  // An open journal may be missing the last refusal. Arm it before a rosterless key can probe.
  function openRefusals(key) {
    if (refusalSession?.key !== key) {
      const session = { key, ready: saveRefusals(key) };
      refusalSession = session;
      session.ready.catch(() => { if (refusalSession === session) refusalSession = null; });
    }
    return refusalSession.ready;
  }

  function restoreRefusals(saved) {
    if (saved?.format !== REFUSALS_FORMAT || saved.relanId !== material.relanId || saved.keyId !== material.keyId
      || !Array.isArray(saved.entries) || saved.entries.length > MAX_REFUSALS) return;
    const wall = now();
    const elapsed = monotonic();
    const restoredAt = time => elapsed - Math.max(0, wall - time);
    if (saved.open === true) uncertainRefusalAt = elapsed;
    else if (Number.isSafeInteger(saved.uncertainWall)) uncertainRefusalAt = restoredAt(saved.uncertainWall);
    for (const entry of saved.entries) {
      if (!Array.isArray(entry) || typeof entry[0] !== 'string' || !Number.isSafeInteger(entry[1])) continue;
      const [name, refusedWall] = entry;
      const refusedAt = restoredAt(refusedWall);
      if (elapsed - refusedAt <= timers.hostLossMs) refusedBy.set(name, { refusedAt });
    }
  }

  async function probe(packet, source, key) {
    probing.add(key);
    const currentMaterial = material;
    const currentNetwork = networkGeneration;
    const endpoint = lastEndpoint;
    const openProbe = clock => openRelanTransport({ address: source.address, port: packet.port, key: currentMaterial.key, keyId: currentMaterial.keyId, keyProvider,
      now: clock, timeoutMs: Math.max(timers.retryMs, timers.tickMs * 2), onWire: options.onWire });
    let transport = openProbe(now);
    let savingRefusals;
    try {
      if (!currentRoster()) {
        await openRefusals(currentMaterial);
        if (closed || currentNetwork !== networkGeneration || material !== currentMaterial) return;
      }
      const requestedAt = now();
      let priorRefusal = refusedBy.get(packet.host);
      let state;
      try {
        state = await transport.getState(currentMaterial.relanId);
      } catch (error) {
        if (closed || currentNetwork !== networkGeneration || material !== currentMaterial || currentRoster() || !Number.isSafeInteger(error?.peerTime)) throw error;
        // The peer authenticated the clock hint with the current key. Use it only for one fresh state request to this endpoint.
        transport.close();
        transport = openProbe(() => error.peerTime);
        priorRefusal = refusedBy.get(packet.host);
        state = await transport.getState(currentMaterial.relanId);
      }
      if (closed || currentNetwork !== networkGeneration || material !== currentMaterial || !validState(state) || state.relanId !== currentMaterial.relanId || state.machine !== packet.host) return;
      if (state.hosting) rememberHost(source.address, packet.port, state.machine);
      // A reply can clear only the refusal already observed when its request was sent.
      if (refusedBy.get(state.machine) === priorRefusal && refusedBy.delete(state.machine)) savingRefusals = saveRefusals(currentMaterial);
      if (lastErrorPeer === key) {
        lastError = null;
        lastErrorPeer = null;
      }
      const seenAt = now();
      peers.set(state.machine, { ...state, rankingStartedAt: seenAt - state.uptimeMs, rankingStartedAfter: requestedAt - state.uptimeMs, address: source.address, port: packet.port, seenAt });
      maxEpoch = Math.max(maxEpoch, state.epoch);
      await meetIdentity(state);
      considerRoster(peers.get(state.machine));
      elect();
      remember(source.address, source.discoveryPort ?? source.port).catch(report);
    } catch (error) {
      if (error?.unauthenticatedResponse && !closed && currentNetwork === networkGeneration && material === currentMaterial &&
        endpoint && lastEndpoint === endpoint && endpoint.relanId === material.relanId &&
        endpoint.address === source.address && endpoint.port === packet.port) setHostUnconfirmed(endpoint);
      // A member of this network that refuses this machine's signature may hold a newer key: ask it for the key, sealed.
      if (error?.code === 'unauthorized' && !closed && currentNetwork === networkGeneration && material === currentMaterial) {
        if (error.answersAsHost === true && error.machine === packet.host) rememberHost(source.address, packet.port, error.machine);
        if (!currentRoster()) {
          refusedBy.delete(packet.host);
          refusedBy.set(packet.host, { refusedAt: monotonic() });
          while (refusedBy.size > MAX_REFUSALS) refusedBy.delete(refusedBy.keys().next().value);
          savingRefusals = saveRefusals(currentMaterial);
        }
        catchUp({ address: source.address, port: packet.port, machine: packet.host }).catch(report);
      }
      else if (currentNetwork === networkGeneration && material === currentMaterial) report(error, key);
    } finally {
      transport.close?.();
      probing.delete(key);
      await savingRefusals;
    }
  }

  function chooseRemote(peer) {
    // A restarted service has a fresh change revision even when its endpoint is unchanged.
    const selectedName = peer ? `${peer.machine}:${peer.address}:${peer.port}:${peer.startedAt}` : null;
    if (selectedName === remoteName) return;
    remote?.close?.();
    remote = null;
    remotePeer = null;
    remoteName = selectedName;
    if (!peer || !material) return;
    remote = openRelanTransport({ address: peer.address, port: peer.port, key: material.key, keyProvider, now, timeoutMs: Math.max(timers.hostLossMs, longPollMs + timers.retryMs), onWire: options.onWire });
    remotePeer = { address: peer.address, port: peer.port, machine: peer.machine };
    const selectedRemote = remote;
    startPoll(selectedRemote);
    wake();
  }

  function unconfirmedView() {
    return !hosting && unconfirmedHost && unconfirmedHost.endpoint === lastEndpoint && unconfirmedHost.key === material &&
      unconfirmedHost.binding === networkGeneration ? unconfirmedHost.view : null;
  }

  function setHostUnconfirmed(endpoint) {
    if (hosting || unconfirmedView()) return;
    unconfirmedHost = { endpoint, key: material, binding: networkGeneration,
      view: { host: endpoint.machine ?? currentRoster()?.host ?? endpoint.address, since: new Date(now()).toISOString() } };
    options.onStatus?.(status());
  }

  function clearUnconfirmedHost() {
    if (!unconfirmedHost) return;
    unconfirmedHost = null;
    options.onStatus?.(status());
  }

  function rememberHost(address, port, machine) {
    const relanId = material.relanId;
    const endpoint = { relanId, address, port, machine };
    // Even at the same address, a fresh host reply supersedes a pending negative check.
    lastEndpoint = endpoint;
    clearUnconfirmedHost();
    nextHostCheck = -Infinity;
    if (checkpointEndpoint?.relanId === relanId && checkpointEndpoint.address === address && checkpointEndpoint.port === port && checkpointEndpoint.machine === machine) return;
    checkpointEndpoint = endpoint;
    endpointWrites = endpointWrites.then(() => writePrivateJson(keyOptions, 'relan-last-host.json', endpoint)).catch(error => {
      if (checkpointEndpoint === endpoint) checkpointEndpoint = null;
      report(error);
    });
  }

  function hostBlocksPromotion(endpoint) {
    const currentMaterial = material, binding = networkGeneration;
    if (hostCheck?.endpoint === endpoint && hostCheck.material === currentMaterial && hostCheck.binding === binding) return hostCheck.result;
    const current = () => !closed && material === currentMaterial && networkGeneration === binding && lastEndpoint === endpoint;
    const transport = openRelanTransport({ ...endpoint, key: currentMaterial.key, keyId: currentMaterial.keyId, now, timeoutMs: Math.max(timers.retryMs, timers.tickMs * 2) });
    const result = transport.getState(endpoint.relanId)
      // An unrecognized refusal (including from an older listener) leaves the last host unresolved.
      .then(state => {
        if (current()) clearUnconfirmedHost();
        if (state?.hosting === true && state.relanId === endpoint.relanId) {
          const held = currentRoster();
          if (held && rejected.some(entry => entry.genesis === held.genesis && entry.host === state.machine)) return false;
          if (current() && state.machine !== endpoint.machine && validState(state)) rememberHost(endpoint.address, endpoint.port, state.machine);
        }
        return state?.hosting !== false && (typeof state?.relanId !== 'string' || state.relanId === endpoint.relanId);
      }, error => {
        if (current()) {
          if (error.unauthenticatedResponse) setHostUnconfirmed(endpoint);
          else clearUnconfirmedHost();
        }
        return !error.hostUnreachable && error.answersAsHost !== false;
      })
      .finally(() => {
        transport.close();
        if (hostCheck?.result === result) hostCheck = null;
      });
    hostCheck = { endpoint, material: currentMaterial, binding, result };
    return result;
  }

  function elect(checked = null) {
    if (closed || !listener || !material) return;
    const at = now();
    for (const [name, peer] of peers) if (at - peer.seenAt > timers.hostLossMs * 2) peers.delete(name);
    for (const [name, peer] of candidates) if (at - peer.seenAt > timers.hostLossMs * 2) candidates.delete(name);
    // A host that is up is not taken over (B21e security 5): a computer of its own network that claims to host it does not win the
    // election here; that host change waits for this computer's person (accept-host or reject-host).
    const held = currentRoster();
    // VETO: a retirement refusal protects the member before its next election step and throughout its unexpired
    // interval across a delayed reply, failed save, restart or backward wall-clock step.
    const elapsedAt = monotonic();
    for (const [name, { refusedAt }] of refusedBy) if (elapsedAt - refusedAt > timers.hostLossMs) refusedBy.delete(name);
    const vetoed = !held && (refusedBy.size > 0 || elapsedAt - uncertainRefusalAt <= timers.hostLossMs);
    const usurper = peer => held?.host === machine && peer.machine !== machine && peer.rosterGenesis === held.genesis && peer.rosterHost !== machine;
    const live = [...peers.values()].filter((peer) => at - peer.seenAt <= timers.hostLossMs && !usurper(peer));
    const hosts = live.filter((peer) => peer.hosting);
    if (hosting && !vetoed) hosts.push({ ...ownState(), seenAt: at });
    // B21e security: among the computers that host, the host of the roster this machine holds comes first, so a hub that a moment
    // of lost contact elected gives way to it; then the higher epoch, then the name.
    // Two computers that each host a roster of their own (a handoff on its way, or two first rosters of a network from before rosters)
    // settle by epoch and name instead, the same way on both sides.
    const authority = held?.host ?? null;
    const rivals = live.some(peer => peer.hosting && peer.rosterHost === peer.machine && (peer.rosterVersion ?? 0) > 0 && peer.machine !== authority);
    const rank = peer => !rivals && peer.machine === authority ? 1 : 0;
    hosts.sort((left, right) => rank(right) - rank(left) || right.epoch - left.epoch || compareName(left, right));
    const winner = hosts[0];
    if (winner) {
      const wasHosting = hosting;
      const previousHost = host;
      hosting = winner.machine === machine;
      if (hosting) unconfirmedHost = null;
      host = winner.machine;
      lastHostAt = hosting ? at : winner.seenAt;
      epoch = Math.max(epoch, winner.epoch);
      maxEpoch = Math.max(maxEpoch, epoch);
      // Initial history import still needs a member when this machine wins the host election after a restart.
      const importing = joining?.phase === 'importing';
      const importingPeer = importing ? live.find(peer => joining.target.machine ? peer.machine === joining.target.machine
        : peer.address === joining.target.address && peer.port === joining.target.port) : null;
      chooseRemote(importing ? importingPeer : hosting ? null : winner);
      if (wasHosting !== hosting || previousHost !== host) {
        announce();
        options.onStatus?.(status());
      }
      return;
    }
    hosting = false;
    host = null;
    chooseRemote(null);
    const waiting = lastHostAt === null ? elapsedAt - electionFrom < timers.initialMs : at - lastHostAt < timers.hostLossMs;
    if (waiting || vetoed) return;
    // A machine that is asking a host to take it in, or taking the key that host gave it, has a host: it never elects itself.
    const own = ownState();
    if (!own.electionEligible) return;
    const candidate = chooseCandidate([{ ...own, rankingStartedAt: startedAt, rankingStartedAfter: startedAt }, ...live.filter(peer => peer.electionEligible !== false)]);
    if (candidate?.machine !== machine) return;
    // HOST: on timeout, recheck the last host of this network before claiming it.
    const endpoint = lastEndpoint;
    if (endpoint?.relanId === material.relanId && endpoint !== checked) {
      if (hostCheck?.endpoint === endpoint || elapsedAt < nextHostCheck) return;
      const binding = networkGeneration, current = material;
      hostBlocksPromotion(endpoint).then(blocked => {
        if (closed || binding !== networkGeneration || material !== current || lastEndpoint !== endpoint) return;
        if (blocked) nextHostCheck = monotonic() + timers.hostLossMs;
        else elect(endpoint);
      }).catch(report);
      return;
    }
    epoch = Math.max(epoch, maxEpoch) + 1;
    maxEpoch = epoch;
    hosting = true;
    host = machine;
    unconfirmedHost = null;
    lastHostAt = at;
    announce();
    options.onStatus?.(status());
  }

  function wake() {
    if (closed) return;
    listener?.changed();
    pending = true;
    if (!syncing) {
      syncing = sync().finally(() => {
        syncing = null;
        if (pending && !closed) wake();
      });
    }
  }

  // Replication with the chosen folder: the same union of immutable packs, read and written through the folder transport.
  // A folder that cannot be reached (a drive that is away, a share that is down) is a state; the next pass tries again.
  async function syncMedium() {
    // A folder is an untrusted medium until this machine holds an approved network key, and it is exchanged with only under a
    // current lease (B21e security): a member that lost the host keeps its data to itself.
    if (!medium || closed || !material || joining && IMPORTING.has(joining.phase)) return;
    const mode = mediumMode();
    if (!mode) return;
    try {
      const member = material;
      const verifyHead = mode === 'roster' ? headVerifier : null;
      const transport = openFolderTransport({ directory: medium, store, encryption: { algorithm: 'aes-256-gcm', keyId: member.keyId, previous: (member.previous ?? []).map(item => item.keyId) }, keyProvider: id => keyOf(member, id),
        verifyHead, ...(mode === 'roster' ? { isMember: name => Boolean(memberOf(currentRoster(), name)) } : {}) });
      const result = await replicate({ origin, getTransport: () => !closed && material === member ? transport : null, keyProvider, admits, verifyHead, signHead: ownSigner });
      if (closed) return;
      mediumState = { state: 'ready' };
      if (result.pulled || result.headsPulled || result.pushed || result.headsPushed) await options.onReplicated?.(result);
    } catch (error) {
      if (closed) return;
      mediumState = { state: 'unavailable', code: error?.code ?? 'medium_unavailable' };
      retryAt = now() + timers.retryMs * 5;
    }
  }

  async function sync() {
    while (pending && !closed) {
      pending = false;
      // Packs sealed with the hold key are sealed again first; while any is left, nothing of this computer leaves it.
      await settleHold();
      if (hold) continue;
      await syncMedium();
      const selectedRemote = remote;
      // An import that met a head it cannot verify has stopped: it is tried again only when the person asks (G5).
      if (importHalted()) continue;
      // A computer that saw a removal it has not taken yet exchanges nothing new: what it would send could reach the computer put out.
      if (!selectedRemote || !material || !serving() || currentSighting()) continue;
      try {
        // A join's import takes no head it cannot verify as complete: the pass fails with that head and the import is tried again (F3b).
        const importing = joining?.phase === 'importing';
        const result = await replicate({ origin, getTransport: () => remote, keyProvider, admits, verifyHead: headVerifier, signHead: ownSigner,
          refuseUnverified: importing });
        lastError = null;
        lastErrorPeer = null;
        retryAt = null;
        if (result.pulled || result.headsPulled || result.pushed || result.headsPushed) await options.onReplicated?.(result);
        // A pass that ended without error has brought everything the member holds; only then does publication begin.
        if (joining?.phase === 'importing' && selectedRemote === remote && material) await finishImport();
      } catch (error) {
        if (selectedRemote === remote && error?.code === 'head_refused' && joining?.phase === 'importing' && material) {
          // The join's import takes no head it cannot verify: it stops, nothing is half written, and the join shows its failed state (G5).
          report(error);
          retryAt = null;
          await haltImport(error);
        } else if (selectedRemote === remote) {
          report(error);
          retryAt = now() + timers.retryMs;
          if (error?.code === 'unauthorized' && remotePeer) catchUp(remotePeer).catch(report);
        }
      }
    }
  }

  function startPoll(transport) {
    const task = poll(transport);
    pollTask = task;
    task.finally(() => {
      if (pollTask === task) pollTask = null;
      nextPollAt = now() + timers.retryMs;
    });
  }

  async function poll(transport) {
    while (!closed && remote === transport) {
      try {
        await transport.waitForChange();
        if (remote !== transport || closed) break;
        wake();
      } catch (error) {
        if (remote !== transport || closed) break;
        report(error);
        if (error?.code === 'unauthorized' && remotePeer) catchUp(remotePeer).catch(report);
        break;
      }
    }
  }

  function networkSnapshot() {
    const addresses = typeof options.addresses === 'function' ? options.addresses() : options.addresses;
    const onlyLoopback = options.allowLoopback && Array.isArray(addresses) && addresses.every(address => typeof address === 'string' && address.startsWith('127.'));
    const interfaces = typeof options.interfaces === 'function' ? options.interfaces() : options.interfaces ?? (onlyLoopback ? [] : networkInterfaces());
    if (addresses === undefined && eligibleAddresses(interfaces).length === 0 || typeof options.addresses === 'function' && Array.isArray(addresses) && addresses.length === 0) {
      return { selected: [], interfaces };
    }
    return { selected: privateAddresses({ addresses, interfaces, allowLoopback: options.allowLoopback }), interfaces };
  }

  function refreshNetwork(initial = false) {
    if (closed) return Promise.resolve();
    if (networking) return networking;
    let snapshot;
    try {
      snapshot = networkSnapshot();
    } catch (error) {
      if (initial) return Promise.reject(error);
      report(error);
      snapshot = { selected: [], interfaces: [] };
    }
    const signature = JSON.stringify(snapshot.selected);
    if (signature === networkSignature) return Promise.resolve();
    const operation = makeNetwork(snapshot, signature);
    networking = operation.catch((error) => {
      networkState = { state: 'unavailable', code: error?.code ?? 'network_unavailable' };
      report(error);
    }).finally(() => { networking = null; });
    return networking;
  }

  async function makeNetwork({ selected, interfaces }, signature) {
    networkGeneration += 1;
    unconfirmedHost = null;
    const oldListener = listener;
    const oldDiscovery = discovery;
    listener = null;
    discovery = null;
    chooseRemote(null);
    hosting = false;
    host = null;
    lastHostAt = null;
    electionFrom = monotonic();
    peers.clear();
    candidates.clear();
    await Promise.allSettled([oldDiscovery?.close(), oldListener?.close()]);
    networkSignature = null;
    if (closed) return;
    if (selected.length === 0) {
      networkSignature = signature;
      networkState = { state: 'unavailable', code: 'no_private_network' };
      options.onStatus?.(status());
      return;
    }
    networkState = { state: 'unavailable', code: 'starting' };
    const folder = openFolderTransport({ directory: origin.paths.origin, store, keyProvider, verifyHead: headVerifier,
      isMember: name => Boolean(memberOf(currentRoster(), name)) });
    // This machine's own head leaves signed by it; the heads of the others leave with the signatures they came with.
    // After a sighting (B21e security 4) it serves at most what it served when it saw the removal and takes nothing new: history made
    // since then never reaches the key the computer put out still holds.
    const frozen = () => currentSighting()?.heads ?? null;
    // A request admitted before a sighting is answered with what is allowed when it is answered (B21e security 5): the bound is read
    // again after every wait, here and by the listener right before it sends the bytes (allowsHead, allowsPack).
    const allowsHead = head => { const held = frozen(); return !held || held.get(head.machine) === head.sequence; };
    const allowsPack = (owner, sequence) => { const held = frozen(); return !held || sequence <= (held.get(owner) ?? 0); };
    const served = { ...folder, allowsHead, allowsPack,
      listHeads: async () => {
        const heads = (await folder.listHeads()).map(head => head.machine === machine && material ? ownSigner(head) : head);
        return heads.filter(head => head && allowsHead(head));
      },
      readPack: async (owner, sequence) => {
        if (!allowsPack(owner, sequence)) return null;
        const bytes = await folder.readPack(owner, sequence);
        return allowsPack(owner, sequence) ? bytes : null;
      },
      writeHead: async (...args) => { if (frozen()) throw sightingRefusal(); return folder.writeHead(...args); },
      writePack: async (...args) => { if (frozen()) throw sightingRefusal(); return folder.writePack(...args); } };
    const openedListener = await openRelanListener({
      transport: served,
      keyProvider,
      getKey: () => material,
      enrollment,
      rekey,
      admits,
      isMember: name => Boolean(memberOf(currentRoster(), name)),
      serving,
      verifyHead: headVerifier,
      machine,
      roster: { getRoster: () => currentRoster(), handleLease, handleHandoff, handleOffer },
      pairing: { handleStart: (...args) => pairing.handleStart(...args), handleFinish: (...args) => serialize(async () => {
        const result = await pairing.handleFinish(...args);
        rememberAddress(args[1]).catch(report);
        return result;
      }) },
      onPeer: ({ address }) => { rememberAddress(address).catch(report); },
      addresses: selected.map((item) => item.address),
      interfaces,
      allowLoopback: options.allowLoopback,
      port: options.port ?? 43120,
      now,
      longPollMs,
      getState: ownState,
      hostingNetwork: () => hosting ? material?.relanId : null,
    });
    let openedDiscovery;
    try {
      if (!closed) openedDiscovery = await openDiscovery({ addresses: selected.map((item) => item.address), interfaces, allowLoopback: options.allowLoopback, ...options.discovery, peers: destinations, onMessage: receive, onError: report });
    } catch (error) {
      await openedListener.close();
      throw error;
    }
    if (closed) {
      await Promise.allSettled([openedListener.close(), openedDiscovery?.close()]);
      return;
    }
    listener = openedListener;
    discovery = openedDiscovery;
    networkSignature = signature;
    networkState = { state: 'available' };
    openedAt = now();
    electionFrom = monotonic();
    lastError = null;
    lastErrorPeer = null;
    announce();
    options.onStatus?.(status());
  }

  // Late offers applied here (B21e security 8).
  let lateOffers = [];
  let pendingLate = null;

  try {
    // Fetch every startup record before creating or upgrading the identity or repairing local state.
    roster = await loadRoster(keyOptions, (material ?? retained)?.relanId);
    // loadRoster strips local fields before the roster is used or shared.
    const local = roster?.host === machine ? (await readPrivateJson(keyOptions, 'relan-roster.json', 1 << 20))?.localReceipt : null;
    const optional = { invalidAsNull: true };
    const endpoint = material && await readPrivateJson(keyOptions, 'relan-last-host.json', 1024, optional);
    if (material && endpoint?.relanId === material.relanId && typeof endpoint.address === 'string' && Number.isInteger(endpoint.port)) {
      try {
        lastEndpoint = { ...parsePeerAddress(`${endpoint.address}:${endpoint.port}`, 43120, { allowLoopback: options.allowLoopback }), relanId: material.relanId };
        if (typeof endpoint.machine === 'string') lastEndpoint.machine = validateMachineName(endpoint.machine);
        checkpointEndpoint = lastEndpoint;
      } catch { /* An invalid endpoint is not a known host. */ }
    }
    const savedRejected = await readPrivateJson(keyOptions, REJECTED_FILE, 65536, optional);
    const savedLate = await readPrivateJson(keyOptions, LATE_FILE, 1 << 20, optional);
    const savedHold = await readPrivateJson(keyOptions, HOLD_FILE, 4096, optional);
    const savedSighting = await readPrivateJson(keyOptions, SIGHTING_FILE, 4 << 20, optional);
    if (material && !currentRoster()) restoreRefusals(await readPrivateJson(keyOptions, REFUSALS_FILE, 65536, optional));
    let savedJoin;
    try { savedJoin = await checkpoint.read(); }
    catch (error) {
      if (!(error instanceof InvalidJoinCheckpoint)) throw error;
      savedJoin = { phase: 'failed', network: { relanId: null }, target: { address: '', port: 0 }, startedAt: now(), error: { code: error.code } };
    }
    identity = await openMemberIdentity(keyOptions);
    signer = { public: identity.signPublic, sign: identity.sign };
    if (material?.initialRoster) await finishFirstRoster();
    rekey = createRekeyHost({ getKeyring: () => material && { ...material, out: outList() }, identity, machine, now, monotonic, getRoster: () => currentRoster(),
      pins: { get: name => memberOf(currentRoster(), name)?.key ?? null }, signers: { get: name => memberOf(currentRoster(), name)?.sign ?? null },
      canChallenge: () => isAuthority() || serving(),
      authorize: (asker, { signed }) => {
        if (signed && isAuthority() && memberOf(currentRoster(), asker)) reached.set(asker, monotonic());
        return serving();
      } });
    restoreRejected(savedRejected);
    restoreLate(savedLate);
    if (local?.receipt && verifySignature(identity.signPublic, receiptBytes(roster, local.receipt), local.signature)
        && !local.receipt.signatures.every(signature => lateOffers.some(item => item.genesis === roster.genesis && item.signatures.includes(signature)))) {
      // Older signed receipts predate the explicit rotation; their roster committed the same target.
      pendingLate = { ...local.receipt, rotation: local.receipt.rotation ?? Math.max(0, ...roster.removed.map(item => item.rotation ?? 0)) };
    }
    restoreHold(savedHold);
    await restoreSighting(savedSighting);
    if (windowOpen()) await ensureHold();
    else await settleHold(true);
    if (material && !currentRoster()) await openRefusals(material);
    await refreshNetwork(true);
    refreshTailnet();
    await mkdir(origin.paths.origin, { recursive: true });
    watcher = watch(origin.paths.origin, { recursive: true }, wake);
    watcher.on('error', report);
    watcher.unref();
    watchMedium();
    interval = setInterval(() => {
      refreshNetwork().catch(report);
      refreshTailnet();
      elect();
      considerAutoKey();
      maintainRoster();
      retryRotation();
      expireSighting();
      maintainHold();
      if (remote && !pollTask && now() >= nextPollAt) startPoll(remote);
      if ((remote || medium) && retryAt !== null && !pending && !syncing && now() >= retryAt) wake();
      if (medium && now() >= nextMediumAt) {
        nextMediumAt = now() + timers.mediumMs;
        watchMedium();
        wake();
      }
    }, timers.tickMs);
    interval.unref();
    announcement = setInterval(announce, timers.announceMs);
    announcement.unref();
    announce();
    joining = savedJoin;
    await resumeJoin();
    if (material) await options.onKey?.(material);
  } catch (error) {
    await close();
    throw error;
  }

  function watchMedium() {
    if (!medium || mediumWatcher || closed) return;
    try {
      mediumWatcher = watch(medium, { recursive: true }, wake);
      mediumWatcher.on('error', () => { mediumWatcher?.close(); mediumWatcher = null; });
      mediumWatcher.unref();
    } catch {
      mediumWatcher = null;
    }
  }

  // A machine that hears no member within the first window hosts its own network: it makes its key and publishes. One that
  // hears a member waits for the person to join it, so a fresh machine never seeds a second history beside the first.
  // A machine that left keeps its key and stays out until it hosts or joins again.
  function considerAutoKey() {
    if (options.autoKey === false || autoKeying || closed || material || retained || creatingKey || candidates.size > 0 || autoKeyHeld()) return;
    if (now() - openedAt < timers.initialMs) return;
    autoKeying = true;
    serialize(async () => {
      if (!material && !retained && !closed && candidates.size === 0 && !autoKeyHeld()) await ensureKey();
    }).catch(report).finally(() => { autoKeying = false; });
  }

  async function showCode() {
    assertOpen();
    await ensureKey();
    assertOpen();
    announce();
    return pairing.showCode();
  }

  async function join(code, target = null) {
    assertOpen();
    if (joinActive()) throw new CoreError(409, 'join_pending', 'This device is already asking to join a network.');
    if (target?.host !== undefined) target = parsePeerAddress(target.host, 43120, { allowLoopback: options.allowLoopback });
    if (target) target = { ...target, ...parsePeerAddress(`${target.address}:${target.port}`, 43120, { allowLoopback: options.allowLoopback }) };
    if (!target) await waitForDiscovery(timers.initialMs + timers.announceMs);
    const choices = target ? [target] : [...candidates.values()].filter((item) => now() - item.seenAt <= timers.hostLossMs).sort((left, right) => compareName(left, right));
    if (choices.length === 0) throw new CoreError(503, 'relan_not_found', 'No ReLAN member has been discovered.');
    let failure;
    for (const candidate of choices) {
      try {
        // B21e security: the code releases no key. It proves that the member reached is the one whose screen shows the code and names
        // its network; the key comes only through the named join ask that follows, once the person approves it.
        const channel = await pairRelan({ address: candidate.address, port: candidate.port, code, timeoutMs: Math.max(timers.hostLossMs, 1000), onWire: options.onWire });
        if (material) {
          if (material.relanId !== channel.relanId) throw historyConflict();
          // Already a member of that network: it meets the member the code reached, with the key it has; nothing is replaced.
          await meet({ address: candidate.address, port: candidate.port, discoveryPort: candidate.discoveryPort });
          return status();
        }
        if (retained && retained.relanId !== channel.relanId) throw historyConflict();
        const result = await askMember({ address: candidate.address, port: candidate.port, machine: candidate.machine ?? null, relanId: channel.relanId,
          ...(candidate.discoveryPort ? { discoveryPort: candidate.discoveryPort } : {}) });
        remember(candidate.address, candidate.discoveryPort).catch(report);
        if (entrySetting.get() !== 'join') await entrySetting.set('join');
        return result;
      } catch (error) {
        if (['relan_history_conflict', 'relan_already_member', 'destination_not_empty', 'machine_name_taken'].includes(error?.code) || closed) throw error;
        failure = error;
      }
    }
    throw failure;
  }

  // The key of the network becomes this machine's own: saved first, then the membership state, then the service is told.
  async function adoptKey(received, approvedRoster, historyProof) {
    assertOpen();
    // The same network after a key change is the same history: the keys before the change stay readable.
    if (retained && (retained.relanId !== received.relanId || retained.keyId === received.keyId && !retained.key.equals(received.key))) throw historyConflict();
    const joined = mergeKeyrings(retained, received, { preferIncoming: true });
    if (joining.returning) await adoptLegacyHead(origin, approvedRoster, identity, { historyProof, firstRoster: joining.firstRoster,
      keyProvider: id => keyOf(joined, id) ?? keyProvider(id) });
    assertOpen();
    await saveRelanKey(keyOptions, joined);
    assertOpen();
    await clearLeft();
    assertOpen();
    generation += 1;
    material = joined;
    retained = joined;
    putOutHere = false;
    if (roster && roster.relanId !== joined.relanId) roster = null;
    lease = null;
    nextLeaseAt = 0;
    takeoverOffer = null;
    pairing = newPairing();
    hosting = false;
    host = null;
    lastHostAt = null;
    electionFrom = monotonic();
    epoch = 0;
    maxEpoch = 0;
    peers.clear();
    chooseRemote(null);
    await options.onKey?.(material);
  }

  function historyConflict() {
    return new CoreError(409, 'relan_history_conflict', 'This local M1ND already belongs to another ReLAN; use a fresh local M1ND to join.');
  }

  function joinActive() { return joining !== null && (ACTIVE.has(joining.phase) || Boolean(joining.retryKey)); }

  // Until the machine has its network it has no history to compare its own files with, so it neither observes nor stages them.
  function observationHeld() { return joinActive() || material === null && ['undecided', 'join'].includes(entrySetting.get()); }

  // The automatic key belongs to a machine that was never asked: it waits for a join in progress and for the person's choice.
  function autoKeyHeld() { return joinActive() || ['undecided', 'join'].includes(entrySetting.get()); }

  function joinable() {
    if (material) return [];
    return [...candidates.values()].filter((item) => now() - item.seenAt <= timers.hostLossMs)
      .map(({ machine, relanId, address, port }) => ({ machine, relanId, address, port })).sort(compareName);
  }

  function entryView() {
    const unconfirmedHost = unconfirmedView();
    return { choice: entrySetting.get(), joinable: joinable(), ...(unconfirmedHost ? { unconfirmedHost } : {}) };
  }

  function joinView() {
    if (!joining) return null;
    return { phase: joining.phase, network: { relanId: joining.network.relanId },
      target: { machine: joining.target.machine ?? null, address: joining.target.address, port: joining.target.port },
      verification: joining.verification ?? null, startedAt: joining.startedAt ?? null, expiresAt: joining.expiresAt ?? null,
      returning: joining.returning === true, error: joining.error ?? null };
  }

  // A machine asking to join may not take the name of one that is in the network, or its packs would collide with that machine's.
  async function nameInUse(name, returning) {
    const at = now();
    if (name === machine) return true;
    if (memberOf(currentRoster(), name)) return true;
    if (!returning && [...peers.values()].some((peer) => peer.machine === name && at - peer.seenAt <= timers.hostLossMs)) return true;
    if (returning) return false;
    return hasOriginHead(name);
  }

  async function hasOriginHead(name) {
    return (await openFolderTransport({ directory: origin.paths.origin, store, keyProvider }).listHeads()).some((head) => head.machine === name);
  }

  // The destination of a join holds no history of its own, unless it is the history of the network being joined again.
  async function emptyDestination(relanId) {
    const heads = await openFolderTransport({ directory: origin.paths.origin, store, keyProvider }).listHeads();
    if (heads.length > 0 && !(retained && relanId && retained.relanId === relanId)) {
      throw new CoreError(409, 'destination_not_empty', 'This local M1ND already holds history of its own; use a fresh local M1ND to join.');
    }
  }

  async function joinTargets(input) {
    if (input.relanId !== undefined && !(typeof input.relanId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(input.relanId))) {
      throw new CoreError(422, 'invalid_body', 'The network identity is not valid.');
    }
    if (input.host !== undefined) {
      if (typeof input.host !== 'string') throw new CoreError(422, 'invalid_body', 'The member address must be a string.');
      const target = parsePeerAddress(input.host, 43120, { allowLoopback: options.allowLoopback });
      return [{ address: target.address, port: target.port, machine: null, relanId: input.relanId ?? null }];
    }
    await waitForDiscovery(timers.initialMs + timers.announceMs);
    const live = [...candidates.values()].filter((item) => now() - item.seenAt <= timers.hostLossMs && (!input.relanId || item.relanId === input.relanId)).sort(compareName);
    if (live.length === 0) throw new CoreError(503, 'relan_not_found', 'No ReLAN member has been discovered.');
    const networks = [...new Set(live.map((item) => item.relanId))];
    if (networks.length > 1) throw new CoreError(409, 'relan_ambiguous', 'Members of more than one network were found; say which one to join.', { networks });
    return live.map(({ address, port, machine: name, relanId, discoveryPort }) => ({ address, port, machine: name, relanId, discoveryPort }));
  }

  async function requestJoin(input = {}) {
    assertOpen();
    if (importHalted()) { await resumeImport(); return; }
    const held = currentRoster();
    const firstLegacyHost = held?.legacy && held.version === 1 && held.host === machine && held.members.length === 1 && held.removed.length === 0;
    if (material && memberOf(held, machine) && !firstLegacyHost && !needsRosterUpgrade(held)) throw new CoreError(409, 'relan_already_member', 'This device is already an admitted member of the network.');
    if (firstLegacyHost && !needsRosterUpgrade(held)) {
      const heads = await openFolderTransport({ directory: origin.paths.origin, store, keyProvider }).listHeads();
      if (heads.length) throw new CoreError(409, 'destination_not_empty', 'This independently hosted network holds history; use a fresh local M1ND to join the other host.');
    }
    if (joinActive()) throw new CoreError(409, 'join_pending', 'This device is already asking to join a network.');
    let failure;
    for (const choice of await joinTargets(input)) {
      try {
        const result = await askMember(choice);
        if (entrySetting.get() !== 'join') await entrySetting.set('join');
        return result;
      } catch (error) {
        if (closed || durableFileFailure(error) || ['relan_history_conflict', 'destination_not_empty', 'machine_name_taken'].includes(error?.code)) throw error;
        failure = error;
      }
    }
    throw failure;
  }

  async function saveJoin(next) {
    await checkpoint.write(next);
    joining = next;
  }

  // Steps 1 and 2 of the exchange with one member, then the wait for its person. The checkpoint is written before anything is sent.
  async function askMember(choice) {
    const claimed = choice.relanId ?? null;
    if (claimed && retained && retained.relanId !== claimed) throw historyConflict();
    if (claimed || !retained) await emptyDestination(claimed);
    const started = { phase: 'requesting', network: { relanId: claimed },
      target: { address: choice.address, port: choice.port, machine: choice.machine ?? null, ...(choice.discoveryPort ? { discoveryPort: choice.discoveryPort } : {}) },
      machine, destination: newDestinationId(), returning: retained !== null && (claimed === null || retained.relanId === claimed), startedAt: now(), request: null };
    await saveJoin(started);
    const controller = new AbortController();
    joinAbort = controller;
    try {
      const begun = await beginEnrollment({ address: started.target.address, port: started.target.port, network: claimed, machine, destination: started.destination,
        returning: started.returning, identity: { key: identity.public, sign: identity.signPublic }, identityKey: identity,
        timeoutMs: Math.max(timers.hostLossMs, 1000), onWire: options.onWire, signal: controller.signal,
        check: async (relanId) => { if (retained && retained.relanId !== relanId) throw historyConflict(); await emptyDestination(relanId); } });
      assertOpen();
      await saveJoin({ ...started, phase: 'waiting', network: { relanId: begun.network }, verification: begun.verification, expiresAt: begun.expiresAt, request: begun.request });
    } catch (error) {
      if (durableFileFailure(error)) throw error;
      await checkpoint.remove();
      joining = null;
      throw error instanceof CoreError ? error : new CoreError(503, 'relan_unavailable', 'The member could not be reached.');
    }
    startJoinTask();
    options.onStatus?.(status());
    return status();
  }

  function wakeJoin() { for (const resolve of [...joinWaiters]) resolve(); }

  function pause(milliseconds) {
    return new Promise((resolve) => {
      const finish = () => { clearTimeout(timer); joinWaiters.delete(finish); resolve(); };
      const timer = setTimeout(finish, milliseconds);
      timer.unref?.();
      joinWaiters.add(finish);
    });
  }

  function startJoinTask() {
    const token = ++joinToken;
    const session = joining;
    joinAbort = new AbortController();
    const task = runJoin(session, token, joinAbort.signal).catch(report).finally(() => { if (joinTask === task) joinTask = null; });
    joinTask = task;
  }

  // Asks the member what became of the request until it is answered, expired or forgotten. Nothing here can end a join but the member's
  // own answer, a proof that no longer verifies, or the time given to it.
  async function runJoin(session, token, signal) {
    const current = () => !closed && joinToken === token;
    while (current()) {
      if (!approvedJoin && now() - session.startedAt > joinTtlMs) { await endJoin(token, 'expired', 'join_timeout'); return; }
      try {
        if (approvedJoin) { await receiveKey(session, token, approvedJoin); return; }
        const answer = await pollEnrollment(session, { onWire: options.onWire, timeoutMs: Math.max(timers.hostLossMs, 1000), signal });
        if (!current()) return;
        if (answer.state === 'pending') { await pause(timers.joinPollMs); continue; }
        if (answer.state === 'approved') {
          approvedJoin = answer.material;
          joining = { ...joining, receipt: answer.receipt };
          await receiveKey(session, token, answer.material); return;
        }
        await endJoin(token, answer.state === 'done' ? 'expired' : answer.state);
        return;
      } catch (error) {
        if (!current()) return;
        if (!joinActive()) { report(error); return; }
        if (error?.code === 'enrollment_unknown') { await endJoin(token, 'expired', 'enrollment_unknown'); return; }
        if (['enrollment_refused', 'join_not_active'].includes(error?.code)) { await endJoin(token, 'failed', error.code); return; }
        report(error);
        await pause(timers.retryMs);
      }
    }
  }

  function endJoin(token, phase, code = null) {
    return serialize(async () => {
      if (joinToken !== token || !joinActive()) return;
      await saveJoin({ ...joining, phase, request: null, error: code ? { code } : null, endedAt: now() });
      options.onStatus?.(status());
    });
  }

  async function receiveKey(session, token, received) {
    const { roster: carried = null, ...joined } = received;
    let adopted = false;
    await serialize(async () => {
      if (joinToken !== token || !(joining?.phase === 'waiting' || joining?.retryKey)) return;
      if (joined.relanId !== joining.network.relanId) {
        approvedJoin = null;
        await saveJoin({ ...joining, phase: 'failed', retryKey: false, request: null, error: { code: 'enrollment_wrong_network' } });
        return;
      }
      let checkpointSaved = false;
      try {
        await emptyDestination(joined.relanId);
        let shown = null;
        if (carried) {
          shown = validateRoster(carried);
          const own = memberOf(shown, machine);
          if (shown.relanId !== joined.relanId || own?.key !== identity.public || own.sign !== identity.signPublic) throw new CoreError(401, 'roster_refused', 'The approved roster does not name this identity.');
        } else throw new CoreError(401, 'roster_refused', 'The approved answer did not carry its roster.');
        // Joining replaces the local roster. Keep its signed first-key snapshot across that write and a retry.
        const firstRoster = joining.firstRoster ?? (joining.returning && roster?.version === 1 && roster.relanId === joined.relanId &&
          roster.host === machine && roster.hostKey === identity.signPublic && roster.checkpoints.some(item => item.machine === machine) ? roster : null);
        await saveJoin({ ...joining, ...(firstRoster ? { firstRoster } : {}), phase: 'key', retryKey: true, receivingKeyId: joined.keyId });
        checkpointSaved = true;
        if (shown) {
          // An approved enrollment may replace an independent first roster of the same pre-roster network.
          await withRoster(() => adoptRoster(shown));
        }
        await adoptKey(joined, shown, received.historyProof);
      } catch (error) {
        if (closed || joinToken !== token) return;
        if (durableFileFailure(error) && !checkpointSaved) throw error;
        if (durableFileFailure(error) || ['EPERM', 'EBUSY'].includes(error?.code)) {
          await saveJoin({ ...joining, phase: 'key', retryKey: true, error: { code: error.code } });
          throw error;
        }
        approvedJoin = null;
        await saveJoin({ ...joining, phase: 'failed', retryKey: false, request: null, error: { code: error?.code ?? 'relan_unavailable' } });
        throw error;
      }
      adopted = true;
      // The member drops what it held for this machine; if that call is lost the held answer is sealed and expires on its own.
      await ackEnrollment(session, { onWire: options.onWire, timeoutMs: Math.max(timers.hostLossMs, 1000) }).catch(() => {});
      await saveJoin({ ...joining, phase: 'importing', request: null, receipt: undefined, firstRoster: undefined, retryKey: false, error: null });
      approvedJoin = null;
    });
    if (adopted) { options.onStatus?.(status()); meet(session.target).catch(report); }
  }

  // The approving member is a known peer from now on: the first election and the first replication do not wait for an announcement.
  async function meet(target) {
    remember(target.address, target.discoveryPort).catch(report);
    const current = material;
    const transport = openRelanTransport({ address: target.address, port: target.port, key: current.key, keyProvider, now, timeoutMs: Math.max(timers.hostLossMs, 1000), onWire: options.onWire });
    const requestedAt = now();
    try {
      const state = await transport.getState();
      if (!closed && material === current && validState(state) && state.relanId === current.relanId) {
        if (state.hosting) rememberHost(target.address, target.port, state.machine);
        const seenAt = now();
        peers.set(state.machine, { ...state, rankingStartedAt: seenAt - state.uptimeMs, rankingStartedAfter: requestedAt - state.uptimeMs, address: target.address, port: target.port, seenAt });
        maxEpoch = state.epoch;
        await meetIdentity(state);
      }
    } catch (error) {
      report(error);
    } finally {
      transport.close?.();
    }
    announce();
    elect();
    wake();
  }

  function importHalted() { return joining?.phase === 'importing' && joining.error?.code === 'head_refused'; }

  function haltImport(error) {
    return serialize(async () => {
      if (!joining || joining.phase !== 'importing' || closed) return;
      await saveJoin({ ...joining, error: { code: error.code } });
      options.onStatus?.(status());
    });
  }

  // Retry on a halted import: the same import starts again from the member, with no new request and no new key.
  // Runs inside serialize (requestJoin is wrapped by it).
  async function resumeImport() {
    await saveJoin({ ...joining, error: null });
    lastError = null;
    lastErrorPeer = null;
    options.onStatus?.(status());
    wake();
  }

  async function finishImport() {
    if (joining?.phase !== 'importing' || !material) return;
    await saveJoin({ ...joining, phase: 'complete', completedAt: now() });
    options.onStatus?.(status());
    await options.onKey?.(material);
  }

  async function cancelJoin() {
    assertOpen();
    if (!joining) return status();
    if (IMPORTING.has(joining.phase) || joining.phase === 'complete') throw new CoreError(409, 'join_not_cancellable', 'The key has already been received; leave the network instead.');
    const current = joining;
    await checkpoint.remove();
    joinToken += 1;
    wakeJoin();
    joinAbort?.abort();
    joinAbort = null;
    approvedJoin = null;
    joining = null;
    if (current.phase === 'waiting' && current.request) await cancelEnrollment(current, { onWire: options.onWire, timeoutMs: Math.max(timers.hostLossMs, 1000) }).catch(report);
    options.onStatus?.(status());
    return status();
  }

  async function resumeJoin() {
    if (!joining) return;
    if (joining.retryKey && joining.request) {
      if (joining.receipt) {
        approvedJoin = restoreEnrollment(joining);
        startJoinTask();
      } else if (material?.keyId === joining.receivingKeyId && memberOf(roster, machine)?.key === identity.public && memberOf(roster, machine)?.sign === identity.signPublic) await saveJoin({ ...joining, phase: 'importing', retryKey: false, request: null });
      else {
        await saveJoin({ ...joining, phase: 'waiting', retryKey: false, error: null });
        startJoinTask();
      }
    } else if (material && ['requesting', 'waiting', 'key'].includes(joining.phase) && material.keyId === joining.receivingKeyId) {
      // The key was saved before the process stopped: only the import is left.
      if (joining.network.relanId === material.relanId) await saveJoin({ ...joining, phase: 'importing', request: null });
      else await saveJoin({ ...joining, phase: 'failed', request: null, error: { code: 'relan_changed' } });
    } else if (joining.phase === 'requesting') await saveJoin({ ...joining, phase: 'expired', request: null, error: { code: 'join_interrupted' } });
    else if (joining.phase === 'importing' && !material) await saveJoin({ ...joining, phase: 'failed', request: null, error: { code: 'encryption_key_missing' } });
    else if (joining.phase === 'complete' && !material) { await checkpoint.remove(); joining = null; }
    else if (joining.phase === 'waiting') {
      if (now() - joining.startedAt > joinTtlMs) await saveJoin({ ...joining, phase: 'expired', request: null, error: { code: 'join_timeout' } });
      else startJoinTask();
    }
  }

  async function chooseEntry(choice) {
    assertOpen();
    if (!['create', 'join'].includes(choice)) throw new CoreError(422, 'invalid_body', 'The choice is create or join.');
    if (choice === 'create') {
      if (joinActive()) throw new CoreError(409, 'join_pending', 'This device is joining a network; finish or cancel that first.');
      await entrySetting.set('create');
      await ensureKey();
    } else {
      if (material) throw new CoreError(409, 'relan_already_member', 'This device already has a network key.');
      await entrySetting.set('join');
    }
    return entryView();
  }

  function enrolling() {
    assertOpen();
    if (!enrollment) throw new CoreError(503, 'enrollment_unavailable', 'This service does not take join requests.');
    return enrollment;
  }

  async function hostHere({ takeover = false } = {}) {
    assertOpen();
    const pending = takeover && unconfirmedView();
    const priorKey = material?.keyId;
    const handoffRequired = () => new CoreError(409, 'host_handoff_required', 'The current host starts the handoff to this device.');
    if (takeover && !pending) throw handoffRequired();
    await ensureKey();
    assertOpen();
    await waitForDiscovery(timers.announceMs);
    await Promise.allSettled([...candidates.values()].filter((peer) => peer.relanId === material.relanId).map((peer) => probe({ host: peer.machine, port: peer.port }, peer, `${peer.address}:${peer.port}`)));
    assertOpen();
    while (!hosting && lastEndpoint?.relanId === material.relanId) {
      const endpoint = lastEndpoint;
      const blocked = await hostBlocksPromotion(endpoint);
      assertOpen();
      if (blocked && !takeover) throw handoffRequired();
      if (lastEndpoint === endpoint) break;
    }
    assertOpen();
    // The roster first: the election prefers the host of the roster, so this computer hosts once the roster names it.
    if (takeover) {
      if (pending !== unconfirmedView()) throw handoffRequired();
      // The fresh check supersedes an earlier, still cached state from this endpoint.
      for (const [name, peer] of peers) {
        if (peer.address === lastEndpoint.address && peer.port === lastEndpoint.port) peers.delete(name);
      }
    }
    await takeAuthority();
    assertOpen();
    if (takeover && pending !== unconfirmedHost?.view) throw handoffRequired();
    if (takeover && material.keyId === priorKey) {
      if (!isAuthority()) throw handoffRequired();
      // An unverifiable reply cannot prove the old host lost this key. Fence its claim before announcing ours.
      await rotate({ takeover: true });
      assertOpen();
    }
    epoch = Math.max(epoch, maxEpoch, ...[...peers.values()].map((peer) => peer.epoch)) + 1;
    maxEpoch = epoch;
    hosting = true;
    unconfirmedHost = null;
    host = machine;
    lastHostAt = now();
    chooseRemote(null);
    announce();
    listener?.changed();
    options.onStatus?.(status());
    return status();
  }

  // ---- the roster (roster.mjs, B21e security)

  // Hosting at the person's word: the roster comes with it. Made here when the network has none yet; handed over by the host when that
  // host is reachable; taken over when it is not. A live host initiates a handoff locally. A take-over keeps membership and every
  // other computer, including the returning host, waits for its own person's acceptance.
  async function takeAuthority() {
    if (!material || closed) return;
    if (!currentRoster() || needsRosterUpgrade()) {
      await createRosterNow({ legacy: true });
      // Another computer holds the roster: this one is taken in first (its lease), then asks for the roster below.
      if (!currentRoster()) { const target = authorityPeer(); if (target) await renewLease(target); }
      if (!currentRoster()) return;
    }
    if (needsRosterUpgrade()) throw new CoreError(409, 'join_on_host', 'This legacy identity must ask to join the upgraded host.');
    if (isAuthority()) return;
    const target = authorityPeer();
    if (target) throw new CoreError(409, 'host_handoff_required', 'The current host starts the handoff to this device.');
    await withRoster(async () => {
      const held = currentRoster();
      if (!held || held.host === machine || closed) return;
      // A take-over also ends the first-roster admissions (legacy): from here on only approved joins add a computer.
      await adoptRoster(nextRoster(held, { host: machine, hostKey: identity.signPublic, legacy: false, takeover: { from: held.host, base: held.version } }, signer, now()));
    });
  }

  function withRoster(run) {
    const operation = rosterChain.then(() => { assertOpen(); return run(); });
    rosterChain = operation.catch(() => {});
    return operation;
  }

  async function legacyCheckpoints() {
    const heads = await openFolderTransport({ directory: origin.paths.origin, store, keyProvider }).listHeads();
    return heads.filter(head => typeof head.signature !== 'string').slice(-MAX_CHECKPOINTS)
      .map(head => ({ machine: head.machine, sequence: head.sequence, digest: headDigest(head) }));
  }

  async function finishFirstRoster() {
    // The key and its signed snapshot were published together. After an interrupted
    // first roster write, resume from that snapshot without scanning the mirror again.
    const first = validateRoster(material.initialRoster);
    if (first.relanId !== material.relanId || first.hostKey !== identity.signPublic || first.host !== machine ||
        first.version !== 1 || first.legacy) throw new CoreError(422, 'invalid_relan_roster', 'The initial ReLAN roster is not valid.');
    if (!currentRoster()) {
      try {
        await saveRoster({ ...keyOptions, exclusive: true }, first);
        roster = first;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        roster = await loadRoster(keyOptions, material.relanId);
        if (roster?.genesis !== first.genesis) throw error;
      }
    }
    material = await finishInitialRelanKey(keyOptions, material);
    retained = material;
  }

  function createRosterNow({ legacy }) {
    return withRoster(async () => {
      if (material?.initialRoster) return finishFirstRoster();
      const held = currentRoster();
      if (!material || closed || held && (!needsRosterUpgrade(held) || held.host !== machine)) return;
      // Another member already holds the roster of this network: this machine is admitted into that one, never starts a second.
      if (!held && [...peers.values()].some(peer => (peer.rosterVersion ?? 0) > 0 && peer.relanId === material.relanId && now() - peer.seenAt <= timers.hostLossMs)) return;
      const checkpoints = legacy ? await legacyCheckpoints() : [];
      const next = held ? nextRoster(held, { legacy: false, members: [{ machine, key: identity.public, sign: identity.signPublic }] }, signer, now())
        : createRoster({ relanId: material.relanId, machine, identity, legacy, checkpoints, now: now() });
      if (legacy && (!held || material.rosterGenesis !== held.genesis)) {
        // The old group key also authenticated readers. Retire it before exposing the first roster, so an unapproved old-key
        // holder cannot read new history while it waits to ask. Saving the key first keeps a crash from exposing an old-key roster.
        const previous = material;
        const upgraded = mergeKeyrings(previous, { relanId: previous.relanId, rosterGenesis: next.genesis, keyId: randomUUID(),
          key: randomBytes(32), rotation: (previous.rotation ?? 0) + 1, out: previous.out });
        await saveRelanKey(keyOptions, upgraded);
        assertOpen();
        generation += 1;
        material = upgraded;
        retained = upgraded;
        lease = null;
        nextLeaseAt = 0;
        pairing = newPairing();
      }
      await adoptRoster(next);
      if (legacy) { listener?.changed(); announce(); await options.onKey?.(material); }
    });
  }

  async function adoptRoster(value, receipt = null) {
    // Finish the previous roster's receipt before its only recovery copy is replaced.
    if (pendingLate) await finishLateReceipt();
    // A version that names a rotation above this computer's key opens the window: the hold key exists before it does.
    let previous = null;
    await openingWindow(async () => {
      if (material && value.relanId === material.relanId && value.removed.some(item => (item.rotation ?? 0) > (material.rotation ?? 0))) await ensureHold();
      // This local receipt commits with the removal. Only the roster itself travels to peers.
      const localReceipt = receipt && { receipt, signature: identity.sign(receiptBytes(value, receipt)) };
      await saveRoster(keyOptions, localReceipt ? { ...value, localReceipt } : value);
      previous = roster;
      roster = value;
      pendingLate = receipt;
    });
    if (takeoverOffer && acceptRoster(takeoverOffer, value) !== 'offer') takeoverOffer = null;
    if (handingOff && value.version >= handingOff.version) handingOff = null;
    await settleSighting(value);
    if (previous?.hostKey !== value.hostKey) { lease = null; nextLeaseAt = 0; }
    else if (previous?.version !== value.version) nextLeaseAt = 0;
    for (const name of [...peers.keys()]) if (isOut(name)) peers.delete(name);
    wake();
    options.onStatus?.(status());
  }

  // A roster shown by a peer, carried by an answer, or sealed in an enrollment. See acceptRoster for what is taken.
  async function applyRoster(raw, { trusted = false } = {}) {
    let value;
    try { value = validateRoster(raw); } catch { return 'invalid'; }
    return withRoster(async () => {
      if (!material || value.relanId !== material.relanId) return 'other';
      const held = currentRoster();
      const outcome = acceptRoster(value, held, { trusted });
      if (outcome === 'offer') {
        // The very offer the person rejected, or one that expired here, is passed over; the person can still accept it (acceptHost).
        // Its removals stay applied (sight); any other offer, a later one of the same computer included, is seen (B21e security 6).
        const ended = currentSighting()?.offers.find(record => record.offer.signature === value.signature && record.state !== 'pending');
        if (isRejected(value) || ended) {
          if (!declined.has(value.host) || declined.get(value.host).version < value.version) declined.set(value.host, value);
          while (declined.size > 16) declined.delete(declined.keys().next().value);
          return 'keep';
        }
        // Its removals apply before the offer is shown, so nobody sees the host change without them.
        await sight(value, held);
        if (!takeoverOffer || takeoverOffer.version < value.version) { takeoverOffer = value; options.onStatus?.(status()); }
        return outcome;
      }
      if (outcome !== 'adopt') return outcome;
      await adoptRoster(value);
      return outcome;
    });
  }

  // Removals apply on sight (B21e security 4): an authenticated later roster that puts out computers the held roster still admits
  // takes them out here at once (outList), whether or not the person has accepted its host change. From that moment this computer
  // serves at most the history it served then, takes and sends nothing new, and no longer counts those computers as reaching it.
  // It is kept on disk, signed, so a restart does not reopen it. A host that is up is not taken over (B21e security 5): an offer that
  // puts the host itself out removes only the others there, and the host keeps every action of its own (put-out, handoff, approval).
  // B21e security 6: one record per computer that proposed a host change. A later offer of it is seen like any other and adds its
  // removals to that record, which keeps the removals of every offer of it seen here whatever became of the host change.
  async function sight(offer, held) {
    const removedHere = held?.host !== machine && offer.removed.some(item => item.machine === machine);
    const fresh = offer.removed.filter(item => item.machine !== machine && !removedOf(held, item.machine));
    if (!fresh.length && !removedHere) return;
    const known = currentSighting();
    const prior = known?.offers.find(record => record.offer.host === offer.host) ?? null;
    if (prior?.offer.signature === offer.signature) return;
    const names = new Map(prior?.names ?? []);
    // Each name keeps the base of the offer that first named it (B21e security 9): only a put-out after that version, then an approved
    // join, releases it (releasedBy). B21e security 10: that base is the offer's signed take-over, or a link of its chain whose own
    // signature verifies from the roster held here (offerBase), so a padded copy of the offer resolves to the genuine base.
    const base = offerBase(offer, held);
    for (const item of fresh) if (!names.has(item.machine)) names.set(item.machine, { ...item, base });
    const live = prior?.state === 'pending';
    const newer = !prior || offer.version >= prior.offer.version;
    const grows = !prior || names.size > prior.names.size || removedHere && !prior.removedHere;
    if (live && !newer && !grows) return;
    const record = { offer: live && !newer ? prior.offer : offer, state: 'pending', at: live ? prior.at : now(),
      deadline: live ? prior.deadline : monotonic() + timers.takeoverMs, names, removedHere: removedHere || Boolean(prior?.removedHere) };
    await openingWindow(async () => {
      await ensureHold();
      let heads = known?.heads ?? null;
      if (!heads) {
        heads = new Map();
        if (serving() && !removedHere) {
          for (const head of await openFolderTransport({ directory: origin.paths.origin, store, keyProvider }).listHeads()) heads.set(head.machine, head.sequence);
        }
      } else if (removedHere) heads = new Map();
      const offers = [...(known?.offers ?? []).filter(item => item !== prior), record].slice(-MAX_MEMBERS);
      await saveSighting(sightingOf(offers, heads, known?.at ?? now(), known?.deadline ?? monotonic() + timers.takeoverMs));
    });
    for (const name of [...peers.keys()]) if (isOut(name)) peers.delete(name);
    if (remotePeer && isOut(remotePeer.machine)) chooseRemote(null);
    listener?.changed();
    options.onStatus?.(status());
  }

  // The names a sighting refuses are those of all its records; `offer` is the latest of them, `at` and `deadline` those of the first.
  function sightingOf(offers, heads, at, deadline) {
    const names = new Map();
    for (const record of offers) for (const [name, item] of record.names) if (!names.has(name)) names.set(name, item);
    const latest = offers.reduce((best, record) => record.offer.version >= best.offer.version ? record : best);
    return { offer: latest.offer, offers, names, heads, removedHere: offers.some(record => record.removedHere), at, deadline };
  }

  // The signature binds the frozen heads, the moment of the sighting, and each record (its offer, state, time and removals) to this
  // computer (B21e security 5 and 6).
  function sightingBytes(value) {
    const offers = Array.isArray(value.offers) ? value.offers.map(item => [item?.offer?.signature ?? null, item?.state ?? null, item?.at ?? null, item?.names ?? null]) : null;
    return Buffer.from(canonicalJson([SIGHTING_FORMAT, machine, offers, value.heads, value.at]));
  }

  async function saveSighting(next) {
    const offers = next.offers.map(record => ({ offer: record.offer, state: record.state, at: record.at, names: JSON.parse(JSON.stringify([...record.names.values()])) }));
    const body = { format: SIGHTING_FORMAT, offer: next.offer, offers, heads: [...next.heads], at: next.at };
    await writePrivateJson(keyOptions, SIGHTING_FILE, { ...body, signature: identity.sign(sightingBytes(body)) });
    sighting = next;
  }

  async function forgetSighting() {
    await removePrivateFile(SIGHTING_FILE);
    sighting = null;
  }

  // On adopting a roster: the names it puts out are now held by it; the accepted host change, or any version after it, replaces its
  // record. A version that puts out the computer that proposed a host change ends that host change, never its removals (B21e security
  // 7): the names that version still admits stay refused here (state `out`) until a version puts them out, then an approved join.
  async function settleSighting(value) {
    const known = currentSighting();
    if (!known) { if (sighting && (!material || sighting.offer.relanId !== material.relanId)) await forgetSighting(); return; }
    let changed = false;
    const offers = [];
    for (const record of known.offers) {
      if (value.signature === record.offer.signature || acceptRoster(value, record.offer) === 'adopt') { changed = true; continue; }
      // A name the version no longer admits as a member is held by it too: no lease, no key and no head of it are taken from it.
      // B21e security 9: a name this computer put out, then admitted again by an approved join after the offer, is released (releasedBy).
      const names = new Map([...record.names].filter(([name, item]) => !removedOf(value, name) && (value.legacy || memberOf(value, name))
        && !releasedBy(value, record.offer, name, [item])));
      const removedHere = record.removedHere && value.host !== machine;
      const state = removedOf(value, record.offer.host) ? 'out' : record.state;
      if (names.size !== record.names.size || removedHere !== record.removedHere || state !== record.state) changed = true;
      if (names.size || removedHere) offers.push({ ...record, names, removedHere, state });
    }
    if (!offers.length) { await forgetSighting(); return; }
    if (!changed) return;
    await saveSighting(sightingOf(offers, known.heads, known.at, known.deadline));
  }

  // B21e security 9 (decided 2026-11-16, QA 4i I-R1): the person on the host put this name out and admitted it again by an approved join,
  // both after the offer that named it here. `held` is a roster signed by this computer's host; every entry of the name must hold the
  // proof (rejoinReleases): put out after the base of the offer that named it, admitted again after that, with the identity it names.
  // Membership alone, or a roster that no longer shows that history, keeps the name refused.
  function releasedBy(held, offer, name, entries) {
    // An entry saved without its base: only a base this roster authenticates (B21e security 10), else none and the name stays refused.
    const fallback = offerBase(offer, held);
    return entries.length > 0 && entries.every(entry => rejoinReleases(held, name, entry, Number.isSafeInteger(entry?.base) ? entry.base : fallback));
  }

  async function restoreSighting(saved) {
    if (!saved) return;
    const held = currentRoster();
    // An edited or unsigned file is refused: the removals of the authenticated offers stay applied, with nothing served past them,
    // and each state falls back to what the signed rejections say. A file from before the records is read the same way.
    const signed = saved.format === SIGHTING_FORMAT && Array.isArray(saved.offers) && Array.isArray(saved.heads) && Number.isSafeInteger(saved.at)
      && typeof saved.signature === 'string' && verifySignature(identity.signPublic, sightingBytes(saved), saved.signature);
    const items = Array.isArray(saved.offers) ? saved.offers.slice(0, MAX_MEMBERS) : [{ offer: saved.offer }];
    const remaining = at => Math.max(0, Math.min(timers.takeoverMs, at + timers.takeoverMs - now()));
    const offers = [];
    for (const item of items) {
      let offer = null;
      try { offer = validateRoster(item?.offer); } catch { offer = null; }
      if (!offer || !held || offer.relanId !== held.relanId || offer.genesis !== held.genesis || held.signature === offer.signature
        || acceptRoster(held, offer) === 'adopt' || offers.some(record => record.offer.host === offer.host)) continue;
      const removedHere = held.host !== machine && Boolean(removedOf(offer, machine));
      const names = new Map();
      // The saved names keep the base they were sighted with (signed file only). B21e security 10: the offer's own removals count only
      // for a name the signed file does not hold, with a base the held roster authenticates (offerBase), else none: the chain beside
      // the offer is not signed, so a padded copy never raises the base of a name, and an edited file never releases one.
      const base = offerBase(offer, held);
      const kept = signed && Array.isArray(item.names) ? item.names : [];
      const keptNames = new Set(kept.map(entry => entry?.machine));
      const entries = [...offer.removed.filter(entry => !keptNames.has(entry.machine)).map(entry => ({ ...entry, base })), ...kept];
      for (const entry of entries) {
        if (typeof entry?.machine !== 'string' || entry.machine === machine || removedOf(held, entry.machine) || !held.legacy && !memberOf(held, entry.machine)
          || names.has(entry.machine)) continue;
        // B21e security 9: released only when every entry of that name passes (releasedBy), the held roster being signed by its host.
        if (releasedBy(held, offer, entry.machine, entries.filter(other => other?.machine === entry.machine))) continue;
        names.set(entry.machine, entry);
      }
      if (!names.size && !removedHere) continue;
      // A proposer the held roster put out ends its host change only (B21e security 7): its names stay refused, restart included.
      const state = removedOf(held, offer.host) ? 'out' : isRejected(offer) ? 'rejected'
        : signed && OFFER_STATES.has(item.state) ? item.state : 'pending';
      const at = signed && Number.isSafeInteger(item.at) ? Math.min(item.at, now()) : now();
      offers.push({ offer, state, at, deadline: monotonic() + remaining(at), names, removedHere });
    }
    if (!offers.length) { await forgetSighting(); return; }
    const removedHere = offers.some(record => record.removedHere);
    const heads = signed && !removedHere ? new Map(saved.heads.filter(item => Array.isArray(item) && typeof item[0] === 'string' && Number.isSafeInteger(item[1]) && item[1] >= 0)) : new Map();
    const at = signed ? Math.min(saved.at, now()) : now();
    const restored = sightingOf(offers, heads, at, monotonic() + remaining(at));
    if (!signed || offers.length !== items.length) await saveSighting(restored);
    else sighting = restored;
    takeoverOffer = shownTakeover();
  }

  // The host change shown to the person: the latest offer still waiting, never one rejected or ended here.
  function shownTakeover(ended = []) {
    const held = currentRoster();
    const known = currentSighting();
    const closedHere = offer => known?.offers.some(record => record.state !== 'pending' && record.offer.signature === offer.signature);
    const candidates = [takeoverOffer, ...(known?.offers ?? []).filter(record => record.state === 'pending').map(record => record.offer)]
      .filter(offer => offer && held && !ended.includes(offer.host) && !isRejected(offer) && !closedHere(offer) && acceptRoster(offer, held) === 'offer');
    return candidates.sort((left, right) => right.version - left.version)[0] ?? null;
  }

  // ---- host changes the person rejects (B21e security 5)

  function rejectedBytes(entries) { return Buffer.from(canonicalJson([REJECTED_FORMAT, machine, entries])); }
  // The offer itself (B21e security 6): its signature, never the computer that proposed it and the version held.
  function isRejected(offer) {
    return typeof offer?.signature === 'string' && rejected.some(item => item.signature === offer.signature);
  }
  function restoreRejected(saved) {
    if (saved?.format !== REJECTED_FORMAT || !Array.isArray(saved.entries) || saved.entries.length > 64 || typeof saved.signature !== 'string'
      || !verifySignature(identity.signPublic, rejectedBytes(saved.entries), saved.signature)) return;
    rejected = saved.entries.filter(item => typeof item?.genesis === 'string' && typeof item.host === 'string' && Number.isSafeInteger(item.version) && typeof item.signature === 'string');
  }
  async function saveRejected(entries) {
    const held = currentRoster();
    const next = entries.filter(item => !held || item.genesis === held.genesis && item.version >= held.version).slice(-32);
    await writePrivateJson(keyOptions, REJECTED_FILE, { format: REJECTED_FORMAT, entries: next, signature: identity.sign(rejectedBytes(next)) });
    rejected = next;
  }

  // Ends the host change of these records (rejected or expired): it is no longer shown and the current host stays. The computers their
  // offers put out stay refused here (B21e security 6). Runs inside withRoster.
  async function endOffers(records, state, hosts) {
    const known = currentSighting();
    if (records.length && known) {
      const offers = known.offers.map(record => records.includes(record) ? { ...record, state } : record);
      await saveSighting({ ...known, offers });
    }
    for (const record of records) {
      if (!declined.has(record.offer.host) || declined.get(record.offer.host).version <= record.offer.version) declined.set(record.offer.host, record.offer);
    }
    while (declined.size > 16) declined.delete(declined.keys().next().value);
    takeoverOffer = shownTakeover(hosts);
    listener?.changed();
    wake();
    options.onStatus?.(status());
  }

  // The person rejects a host change: that offer is remembered by its signature, signed, and not shown again. Runs inside withRoster.
  async function dropOffer(name) {
    const held = currentRoster();
    const record = currentSighting()?.offers.find(item => item.offer.host === name && item.state === 'pending') ?? null;
    const ended = [takeoverOffer?.host === name ? takeoverOffer : null, record?.offer ?? null].filter(Boolean);
    const fresh = held ? ended.filter((offer, index) => !isRejected(offer) && ended.findIndex(other => other.signature === offer.signature) === index) : [];
    if (fresh.length) {
      await saveRejected([...rejected, ...fresh.map(offer => ({ genesis: held.genesis, host: name, version: offer.version, signature: offer.signature }))]);
    }
    if (takeoverOffer?.host === name && (!declined.has(name) || declined.get(name).version <= takeoverOffer.version)) declined.set(name, takeoverOffer);
    await endOffers(record ? [record] : [], 'rejected', [name]);
  }

  // The person of this computer rejects that another computer took over as host: the current host stays. The computers that offer put
  // out stay refused here (B21e security 6, the person's rule of 2026-11-15) until a put-out of the host settles them.
  async function rejectHost(name) {
    assertOpen();
    try { validateMachineName(name); } catch { throw new CoreError(422, 'invalid_body', 'The machine name is not valid.'); }
    if (takeoverOffer?.host !== name && !currentSighting()?.offers.some(record => record.offer.host === name && record.state === 'pending')) {
      throw new CoreError(404, 'takeover_unknown', 'No computer offers to take over as host under that name.');
    }
    await withRoster(() => dropOffer(name));
    return status();
  }

  // An unsettled take-over expires (TAKEOVER_MS). On the host its removals become the host's own put-out, so the computers it names
  // stay out and nothing else stops; that path is left as it was (B21e security 6). On another computer only the host change expires,
  // after the length of a lease more: the computers it put out stay refused here until the host's own put-out settles them, which the
  // offer this computer brings to its host (forwardSighting) leads to.
  function expireSighting() {
    const known = currentSighting();
    if (!known || expiring || closed || !material) return;
    const due = (deadline, at, grace) => monotonic() >= deadline + grace || now() >= at + timers.takeoverMs + grace;
    if (isAuthority() ? !due(known.deadline, known.at, 0) || handingOff && !known.offers.some(record => record.state === 'pending')
      : !known.offers.some(record => record.state === 'pending' && due(record.deadline, record.at, timers.leaseMs))) return;
    expiring = serialize(async () => {
      const current = currentSighting();
      if (!current) return;
      if (isAuthority() && current.names.size && !handingOff) {
        await removeNow([...current.names.keys()]).catch(error => { if (!['EPERM', 'EBUSY'].includes(error?.code)) throw error; });
      }
      if (!currentSighting()) return;
      await withRoster(() => {
        const left = currentSighting();
        const authority = isAuthority();
        const records = (left?.offers ?? []).filter(record => record.state === 'pending' && (authority || due(record.deadline, record.at, timers.leaseMs)));
        return endOffers(records, 'expired', records.map(record => record.offer.host));
      });
    }).catch(report).finally(() => { expiring = null; });
  }

  // A computer that is not the host cannot put anyone out (B21e security 6): it brings each offer it sighted to its current host, with
  // every lease renewal, so the host sights it as well and the host's own put-out reaches this computer and settles it.
  // B21e security 8 (decided 2026-11-16): the offer of a computer the host already put out (state `out`) is brought too while it still
  // names computers here: the host checks it on its own and puts them out late (applyLate).
  async function forwardSighting(transport) {
    const known = currentSighting();
    if (!known || isAuthority()) return;
    for (const record of known.offers) {
      if (!record.names.size) continue;
      try { await transport.offerRoster(record.offer); } catch { /* the next renewal brings it again */ }
    }
  }

  // The host takes an offer a member brings with the same trust as one it fetched itself (acceptRoster through applyRoster).
  async function handleOffer(input) {
    const held = currentRoster();
    if (!held || held.host !== machine) throw new CoreError(409, 'roster_not_host', 'This member is not the host of the network.');
    const outcome = await applyRoster(input?.roster);
    if (outcome === 'keep' && await serialize(() => applyLate(input?.roster)).catch(() => false)) return { outcome: 'late' };
    return { outcome: ['offer', 'keep', 'adopt'].includes(outcome) ? outcome : 'refused' };
  }

  // ---- late offers of a computer already put out (B21e security 8)

  // The base version of the take-over of this computer that brought `offer` to its host: the offer's own take-over, or the last link of
  // its chain when that link is a take-over from this computer straight to the host of the offer. Null for any other shape.
  // B21e security 10 (decided 2026-11-16, QA 4j J-L1): the last link from this computer, so an earlier handoff away and back, or an
  // earlier take-over of this computer, in the network's history no longer hides it.
  function takeoverBase(offer) {
    if (offer.takeover) return offer.takeover.from === machine && !offer.handoff ? offer.takeover.base : null;
    const links = [...offer.chain, ...(offer.handoff ? [{ ...offer.handoff, kind: 'handoff' }] : [])];
    const index = links.findLastIndex(link => link.from === machine);
    const link = links[index];
    if (!link || index !== links.length - 1 || link.kind !== 'takeover' || link.to !== offer.host || link.toKey !== offer.hostKey || link.version > offer.version) return null;
    return link.version - 1;
  }

  // B21e security 10: `base` is a roster this computer held as host, by the history of the roster it holds now: the host of a version
  // is the one the last host change at or before it brought there, or the first host before any change.
  function heldAsHost(held, base) {
    if (!Number.isSafeInteger(base) || base < 1 || base > held.version) return false;
    const arrival = held.handoff ? { ...held.handoff, kind: 'handoff' } : held.takeover ? { from: held.takeover.from, to: held.host, version: held.version } : null;
    const links = [...held.chain, ...(arrival ? [arrival] : [])].filter(link => Number.isSafeInteger(link?.version)).sort((left, right) => left.version - right.version);
    let host = links.length ? links[0].from : held.host;
    for (const link of links) { if (link.version > base) break; host = link.to; }
    return host === machine;
  }

  // A stayer saw a host change this host never saw, and the person here put its proposer out alone (H-R1). The host checks the offer
  // itself, never on the stayer's word: signed by the key its proposer's removal entry keeps, a take-over of this host from a version
  // before the one that put the proposer out, of this network and lineage, and that put-out already in force (its key written, so the
  // computer put out no longer reaches this route). Then the computers it names that are still members here, with the identity it
  // names, go out in one put-out (removeNow: one roster version, one new key). Runs inside serialize. True when it put someone out.
  async function applyLate(raw) {
    let offer;
    try { offer = validateRoster(raw); } catch { return false; }
    const held = currentRoster();
    if (!held || held.host !== machine || closed || handingOff) return false;
    if (offer.relanId !== held.relanId || offer.genesis !== held.genesis || offer.host === machine) return false;
    const removal = removedOf(held, offer.host);
    if (!removal?.sign || removal.sign !== offer.hostKey || (removal.rotation ?? 0) > (material.rotation ?? 0) || !Number.isSafeInteger(removal.version)) return false;
    const base = takeoverBase(offer);
    if (!Number.isSafeInteger(base) || base < 1 || base >= removal.version || !heldAsHost(held, base)) return false;
    // Applied once (signed record, kept across a restart): a replay, after a named computer came back by an approved join, puts nobody out.
    if (pendingLate) await rotate();
    if (lateApplied(offer)) return false;
    const names = [];
    for (const item of offer.removed) {
      const member = memberOf(held, item.machine);
      if (!member || item.machine === machine || item.machine === offer.host || names.includes(item.machine)) continue;
      if (item.sign !== member.sign || item.key !== member.key) continue;
      names.push(item.machine);
    }
    if (!names.length) return false;
    // A key file that cannot be written yet leaves the put-out pending; the tick writes it (retryRotation), after a restart too.
    const receipt = lateReceipt(offer.host, [offer], names, true);
    try { await removeNow(names, receipt); } catch (error) {
      if (!['EPERM', 'EBUSY'].includes(error?.code) || !pendingLate?.signatures.includes(offer.signature) || !pendingRemovals().length) throw error;
    }
    if (!names.every(name => removedOf(currentRoster(), name))) return false;
    listener?.changed();
    options.onStatus?.(status());
    return true;
  }

  // For the notice screen (B21e security 8): a host change this host never saw, whose proposer the person here had put out; a stayer
  // brought it and the computers it named went out late (state `late`, when first and last applied). Names and times only.
  function lateChanges() {
    const held = currentRoster();
    const iso = value => Number.isFinite(value) ? new Date(value).toISOString() : null;
    return lateOffers.filter(item => item.late && item.genesis === held?.genesis).map(item => ({ machine: item.proposer, version: item.version, state: 'late',
      seenAt: iso(item.firstAt), appliedAt: iso(item.appliedAt), expiresAt: null, out: [...item.names] }));
  }

  function lateApplied(offer) {
    const held = currentRoster();
    return lateOffers.some(item => item.genesis === held?.genesis && item.signatures.includes(offer.signature));
  }

  // One record per proposer: the signatures of its offers already applied here (bounded), the computers they put out and when.
  // `late` marks a record shown in hostChanges; the offers a put-out of their proposer carried (proposedOut) are only remembered.
  function lateReceipt(proposer, offers, names, late) {
    return { genesis: offers[0].genesis, proposer, signatures: offers.map(offer => offer.signature), version: Math.max(...offers.map(offer => offer.version)), names, late, at: now() };
  }

  function receiptBytes(held, receipt) {
    return Buffer.from(canonicalJson([LATE_FORMAT, machine, held.signature, receipt]));
  }

  // Runs inside withRoster. A failed write leaves both the old guard and the roster's receipt available for retry.
  async function finishLateReceipt() {
    if (!pendingLate) return;
    if (pendingLate.rotation > (material?.rotation ?? 0)) throw new CoreError(409, 'roster_busy', 'The put-out is waiting for its key.');
    const { genesis, proposer, signatures: applied, version, names, late, at } = pendingLate;
    const prior = lateOffers.find(item => item.genesis === genesis && item.proposer === proposer) ?? null;
    const signatures = [...(prior?.signatures ?? []), ...applied.filter(value => !prior?.signatures.includes(value))].slice(-LATE_SIGNATURES);
    const record = { genesis, proposer, signatures, names: [...new Set([...(prior?.names ?? []), ...names])].slice(-MAX_MEMBERS),
      version: Math.max(prior?.version ?? 0, version), firstAt: prior?.firstAt ?? at, appliedAt: late ? at : prior?.appliedAt ?? null,
      late: late || prior?.late === true };
    const next = [...lateOffers.filter(item => item !== prior && item.genesis === genesis), record].slice(-LATE_RECORDS);
    await writePrivateJson(keyOptions, LATE_FILE, { format: LATE_FORMAT, entries: next, signature: identity.sign(lateBytes(next)) });
    lateOffers = next;
    pendingLate = null;
  }

  function lateBytes(entries) { return Buffer.from(canonicalJson([LATE_FORMAT, machine, entries])); }

  // An edited or unsigned file is refused: nothing is remembered, and a replay is checked again like a new late offer.
  function restoreLate(saved) {
    if (saved?.format !== LATE_FORMAT || !Array.isArray(saved.entries) || saved.entries.length > LATE_RECORDS || typeof saved.signature !== 'string'
      || !verifySignature(identity.signPublic, lateBytes(saved.entries), saved.signature)) return;
    lateOffers = saved.entries.filter(item => typeof item?.genesis === 'string' && typeof item.proposer === 'string' && Array.isArray(item.signatures)
      && item.signatures.every(value => typeof value === 'string') && Array.isArray(item.names) && item.names.every(value => typeof value === 'string')
      && Number.isSafeInteger(item.version) && Number.isSafeInteger(item.firstAt) && (item.appliedAt === null || Number.isSafeInteger(item.appliedAt)) && typeof item.late === 'boolean');
  }

  // The person accepts that another computer took over as host while the host was away.
  async function acceptHost(name) {
    assertOpen();
    // The latest offer of that computer: shown, ended here (rejected or expired, B21e security 6), or passed over since.
    const offer = [takeoverOffer?.host === name ? takeoverOffer : null, currentSighting()?.offers.find(record => record.offer.host === name)?.offer ?? null,
      declined.get(name) ?? null].filter(Boolean).sort((left, right) => right.version - left.version)[0] ?? null;
    if (!offer) throw new CoreError(404, 'takeover_unknown', 'No computer offers to take over as host under that name.');
    await withRoster(async () => {
      const held = currentRoster();
      if (!held || offer.version <= held.version || acceptRoster(offer, held) !== 'offer') throw new CoreError(409, 'takeover_stale', 'The take-over no longer follows the roster of this device.');
      if (rejected.some(item => item.host === name)) await saveRejected(rejected.filter(item => item.host !== name));
      declined.delete(name);
      await adoptRoster(offer);
    });
    return status();
  }

  function livePeer(name) {
    if (!name || name === machine) return null;
    const peer = peers.get(name);
    return peer && now() - peer.seenAt <= timers.hostLossMs ? peer : null;
  }

  // The host of the roster, or, before this member holds one, the host the hub named or the hub itself.
  function authorityPeer() {
    const held = currentRoster();
    if (held) return livePeer(held.host);
    return livePeer(hintHost) ?? (hosting ? null : livePeer(host));
  }

  function maintainRoster() {
    if (closed || !material || !listener || joining && (joining.phase === 'waiting' || joining.retryKey)) return;
    if (hosting && (!currentRoster() || needsRosterUpgrade() && isAuthority()) && !rosterCreating) rosterCreating = createRosterNow({ legacy: true }).catch(report).finally(() => { rosterCreating = null; });
    if (!isAuthority() && !leaseTask && monotonic() >= nextLeaseAt) {
      const target = authorityPeer();
      if (target) leaseTask = renewLease(target).finally(() => { leaseTask = null; });
    }
    if (handingOff && now() > handingOff.until) handingOff = null;
  }

  function considerRoster(peer) {
    if (!peer || !material || peer.relanId !== material.relanId || !Number.isSafeInteger(peer.rosterVersion) || peer.rosterVersion < 1) return;
    const held = currentRoster();
    if (!held) { if (typeof peer.rosterHost === 'string' && !hintHost) hintHost = peer.rosterHost; return; }
    if (peer.rosterVersion > held.version || peer.rosterVersion === held.version && held.takeover && !held.handoff) fetchRoster(peer).catch(() => {});
  }

  async function fetchRoster(peer) {
    const at = now();
    if ((rosterFetchAt.get(peer.machine) ?? 0) > at) return;
    rosterFetchAt.set(peer.machine, at + Math.max(timers.retryMs, 200));
    while (rosterFetchAt.size > 256) rosterFetchAt.delete(rosterFetchAt.keys().next().value);
    const current = material;
    const transport = openRelanTransport({ address: peer.address, port: peer.port, key: current.key, keyProvider, now, timeoutMs: Math.max(timers.retryMs * 3, 1000), onWire: options.onWire });
    try {
      const value = await transport.getRoster();
      if (!closed && material === current && value) await applyRoster(value);
    } finally {
      transport.close?.();
    }
  }

  // The lease: asked of the host by this member, about itself, signed with its identity; answered with the roster when it is newer.
  async function renewLease(target) {
    const current = material;
    const held = currentRoster();
    // The lease counts from the ask, on the monotonic clock; the wall time of the ask only bounds it further (B21e security 2).
    const askedMono = monotonic();
    const askedWall = now();
    let body = leaseRequest({ relanId: current.relanId, machine, identity, version: held?.version ?? 0, now: askedWall });
    const transport = openRelanTransport({ address: target.address, port: target.port, key: current.key, keyProvider, now, timeoutMs: Math.max(timers.retryMs * 3, 1000), onWire: options.onWire });
    try {
      const issued = await transport.requestLease(body);
      if (!issued?.challenge) throw new CoreError(401, 'roster_refused', 'The host did not issue a lease challenge.');
      body = leaseRequest({ relanId: current.relanId, machine, identity, version: held?.version ?? 0, now: now(), challenge: issued.challenge });
      const answer = await transport.requestLease(body);
      if (closed || material !== current) return;
      if (answer?.roster) {
        let shown = null;
        try { shown = validateRoster(answer.roster); } catch { /* refused below */ }
        // Before it holds a roster, a member takes the first one from the host it asked, when that roster names it with its own identity.
        const names = shown && shown.host === target.machine && memberOf(shown, machine)?.sign === identity.signPublic && memberOf(shown, machine)?.key === identity.public;
        await applyRoster(answer.roster, { trusted: !currentRoster() && Boolean(names) });
      }
      if (currentRoster()?.host === target.machine && !closed && material === current) await forwardSighting(transport);
      const now_ = currentRoster();
      const granted = now_ ? readLease(answer?.lease, { roster: now_, machine, nonce: body.nonce }) : null;
      if (!granted) { nextLeaseAt = monotonic() + timers.retryMs; return; }
      const was = serving();
      // Never longer than this computer's own setting, whatever the host granted.
      const durationMs = Math.min(granted.durationMs, timers.leaseMs);
      lease = { untilMono: askedMono + durationMs, untilWall: askedWall + durationMs, askedMono, askedWall, hostKey: granted.hostKey, lapsed: false };
      if (answer.handoff && held) await finishHandoff(held, answer);
      leaseEverAt = now();
      hintHost = null;
      nextLeaseAt = askedMono + Math.max(Math.floor(durationMs / 4), timers.retryMs);
      if (!was) { wake(); options.onStatus?.(status()); }
    } catch (error) {
      if (closed || material !== current) return;
      nextLeaseAt = monotonic() + timers.retryMs;
      if (error?.code === 'unauthorized') catchUp({ address: target.address, port: target.port, machine: target.machine }).catch(report);
      else if (error?.code === 'member_put_out') {
        nextLeaseAt = monotonic() + Math.max(timers.hostLossMs * 4, 5000);
        if (!putOutHere) { putOutHere = true; options.onStatus?.(status()); }
        report(error, `${target.address}:${target.port}`);
      } else if (error?.code === 'roster_not_host') fetchRoster(target).catch(() => {});
    } finally {
      transport.close?.();
    }
  }

  // Lease requests cannot admit anyone. An admitted signer answers this host's fresh single-use challenge before confirming liveness.
  async function handleLease(input) {
    const request = readLeaseRequest(input, { now: now() });
    return withRoster(async () => {
      const held = currentRoster();
      if (!held || held.host !== machine) throw new CoreError(409, 'roster_not_host', 'This member is not the host of the network.');
      if (request.relanId !== held.relanId || request.purpose !== 'lease') throw new CoreError(401, 'roster_refused', 'The roster request was refused.');
      if (removedOf(held, request.machine)) throw new CoreError(403, 'member_put_out', 'This device was put out of the network.');
      const presented = { key: request.key, sign: request.sign };
      const entry = memberOf(held, request.machine);
      if (!entry) throw new CoreError(403, 'roster_unknown_member', 'This device must ask to join and receive approval on the host.');
      if (entry.key !== presented.key || entry.sign !== presented.sign) throw new CoreError(403, 'roster_refused', 'The identity is not the one the roster holds.');
      const owner = `${request.machine}:${entry.sign}`;
      const at = monotonic();
      for (const map of [leaseChallenges, leaseSeen]) for (const [key, slots] of map) {
        for (const [nonce, item] of slots) if (at >= item.until) slots.delete(nonce);
        if (slots.size === 0) map.delete(key);
      }
      if (!request.challenge) {
        // One challenge per initiation (B21e security 4): the same signed initiation again gets the same challenge, a new one its own.
        const slots = leaseChallenges.get(owner) ?? new Map();
        const known = slots.get(request.nonce);
        if (known) return { challenge: known.challenge };
        // An initiation is taken once (B21e security 5): within the request window a replay of one whose challenge was answered or
        // displaced gets that challenge again, which no longer answers, and never a slot. Only a new signed initiation takes one.
        const seen = leaseSeen.get(owner) ?? new Map();
        const before = seen.get(request.nonce);
        if (before) return { challenge: before.challenge };
        const challenge = randomBytes(18).toString('base64url');
        slots.set(request.nonce, { challenge, until: at + Math.min(timers.leaseMs, LEASE_MS) });
        while (slots.size > CHALLENGES_PER_IDENTITY) slots.delete(slots.keys().next().value);
        leaseChallenges.set(owner, slots);
        seen.set(request.nonce, { challenge, until: at + REQUEST_WINDOW_MS });
        while (seen.size > SEEN_PER_IDENTITY) seen.delete(seen.keys().next().value);
        leaseSeen.set(owner, seen);
        return { challenge };
      }
      const slots = leaseChallenges.get(owner);
      const answered = [...(slots?.entries() ?? [])].find(([, item]) => item.challenge === request.challenge && at < item.until);
      if (!answered) throw new CoreError(401, 'roster_refused', 'The lease challenge is no longer current.');
      slots.delete(answered[0]);
      if (slots.size === 0) leaseChallenges.delete(owner);
      // A computer a later roster put out (B21e security 4) is told so with that roster; it gets no lease and confirms nothing here.
      const seen = currentSighting();
      const naming = seen?.offers.find(record => record.names.has(request.machine)) ?? null;
      if (naming) return { roster: naming.offer };
      reached.set(request.machine, at);
      return { roster: request.version < held.version ? held : seen?.offer ?? null,
        ...(handingOff?.to === request.machine ? { handoff: handingOff.handoff, version: handingOff.version } : {}),
        lease: signLease({ roster: held, machine: request.machine, nonce: request.nonce, durationMs: Math.min(timers.leaseMs, LEASE_MS) }, signer) };
    });
  }

  function handleHandoff() {
    throw new CoreError(403, 'roster_refused', 'The person on the current host starts a handoff.');
  }

  async function handoffHost(name) {
    validateMachineName(name);
    return withRoster(async () => {
      const held = currentRoster();
      const target = memberOf(held, name);
      if (!held || !isAuthority()) throw new CoreError(409, 'roster_not_host', 'Only the current host starts a handoff.');
      // A take-over waiting for the person blocks nothing here (B21e security 5); only a computer it put out cannot take the network.
      if (sighted(name)) throw new CoreError(409, 'member_put_out', 'A take-over waiting for the person put that computer out; reject that host change first.');
      if (!target || name === machine) throw new CoreError(409, 'roster_unknown_member', 'The handoff needs another admitted member.');
      const next = { ...held, version: held.version + 1, host: name, hostKey: target.sign };
      handingOff = { to: name, version: next.version, handoff: signHandoff(next, machine, signer), until: now() + Math.max(LEASE_MS, timers.hostLossMs) };
      listener?.changed();
      return status();
    });
  }

  async function finishHandoff(held, answer) {
    await withRoster(async () => {
      const now_ = currentRoster();
      if (!now_ || now_.version !== held.version || answer.version !== held.version + 1) return;
      const next = { ...nextRoster(now_, { host: machine, hostKey: identity.signPublic }, signer, now()), handoff: answer.handoff };
      if (!handoffValid(next, now_)) return;
      await adoptRoster(next);
      epoch = Math.max(epoch, maxEpoch) + 1;
      maxEpoch = epoch;
      hosting = true;
      host = machine;
      lastHostAt = now();
      chooseRemote(null);
      announce();
      listener?.changed();
    });
  }

  // Only a join approved on the current host can bind an identity or clear an exclusion in the roster.
  async function admitJoin({ machine: name, identity: presented, returning }) {
    if (!material) throw new CoreError(409, 'relan_not_member', 'This device is not a member of a network.');
    // A network from before rosters, where nobody holds one yet: the computer whose person approves makes it and hosts it.
    if (!currentRoster()) await createRosterNow({ legacy: true });
    return withRoster(async () => {
      assertOpen();
      const held = currentRoster();
      if (!held) throw new CoreError(409, 'roster_lapsed', 'This device is waiting for the host of the network.');
      if (!presented) throw new CoreError(409, 'identity_required', 'The joining computer did not prove its identity.');
      if (identityTaken(held, name, presented)) throw new CoreError(409, 'identity_in_use', 'That identity belongs to another computer of the network.');
      if (sighted(name)) throw new CoreError(409, 'takeover_pending', 'A host change seen here put this device out; it stays out until the host puts it out, then its join can be approved.');
      if (held.host === machine) {
        if (handingOff) throw new CoreError(409, 'roster_busy', 'The host is handing the network over.');
        const members = held.members.filter(item => item.machine !== name);
        // B21e security 9: the removal entry this join clears is kept as the signed proof that this computer was put out (at the version
        // its removal names) and admitted again here, so a stayer that sighted an offer naming it can honour the person's approval. A
        // removal from before that version was recorded, or one rolled off the list, leaves no proof.
        const removal = removedOf(held, name), prior = memberOf(held, name);
        const rejoined = Number.isSafeInteger(removal?.version) && removal.version <= held.version ? { removed: removal.version, admitted: held.version + 1 }
          : prior?.rejoined && prior.key === presented.key && prior.sign === presented.sign ? prior.rejoined : null;
        if (presented) members.push({ machine: name, ...presented, ...(rejoined ? { rejoined } : {}) });
        if (members.length > MAX_MEMBERS) throw new CoreError(409, 'roster_busy', 'The network has too many members.');
        const next = nextRoster(held, { members, removed: held.removed.filter(item => item.machine !== name), legacy: false }, signer, now());
        await adoptRoster(next);
        if ((material.out ?? []).some(item => item.machine === name)) {
          const ring = { ...material, out: material.out.filter(item => item.machine !== name) };
          await saveRelanKey(keyOptions, ring);
          material = ring;
          retained = ring;
        }
        await pins.forget(name);
        let historyProof;
        if (returning && !removal && !prior?.rejoined) historyProof = signer.sign(readmissionHistoryBytes(next, name, null));
        else if (returning && removal?.digest && removal.key === presented.key && removal.sign === presented.sign) {
          historyProof = signer.sign(readmissionHistoryBytes(next, name, removal.digest));
        }
        return { roster: next, admission: null, historyProof };
      }
      throw new CoreError(409, 'join_on_host', 'The join request must be approved on the current host.');
    });
  }

  // ---- putting a computer out (rekey.mjs)

  // Noted only, to report a machine that answers with another identity than before; nothing is trusted from it (B21e security).
  async function meetIdentity(state) {
    if (!state?.machine || typeof state.memberKey !== 'string') return;
    const outcome = await pins.learn(state.machine, state.memberKey);
    if (outcome === 'changed') report(new CoreError(409, 'member_key_changed', 'A member answered with an identity other than the one met before.'), state.machine);
  }

  // The new key replaces the current one here: the listener, the transports and publication use it from now on; the keys before it
  // stay readable. Nothing sealed under the old key (an approved join not collected yet) survives.
  async function switchKey(next) {
    await saveRelanKey(keyOptions, next);
    assertOpen();
    generation += 1;
    material = next;
    retained = next;
    putOutHere = false;
    pairing = newPairing();
    enrollment?.clear();
    for (const name of [...peers.keys()]) if (isOut(name)) peers.delete(name);
    for (const [key, item] of [...candidates]) if (isOut(item.machine)) candidates.delete(key);
    chooseRemote(null);
    elect();
    listener?.changed();
    announce();
    // The new key is in place: what the window sealed with the hold key is sealed again with it before anything leaves.
    await settleHold();
    wake();
    await options.onKey?.(material);
    options.onStatus?.(status());
  }

  async function putOut(name) {
    assertOpen();
    try { validateMachineName(name); } catch { throw new CoreError(422, 'invalid_body', 'The machine name is not valid.'); }
    if (!material) throw new CoreError(409, 'relan_not_member', 'This device is not a member of a network.');
    const currentHost = hosting ? machine : host;
    if (name === currentHost || name === currentRoster()?.host) throw new CoreError(409, 'put_out_host', 'This device hosts the network. Another computer takes over as host first, then puts it out.');
    if (name === machine) throw new CoreError(409, 'put_out_self', 'This device cannot put itself out; it can leave the network.');
    if (hosting && !currentRoster()) await createRosterNow({ legacy: true });
    if (!isAuthority()) throw new CoreError(409, 'put_out_not_host', 'Only the computer that hosts the network puts a computer out.');
    // A take-over waiting for the person never blocks a put-out here (B21e security 5), the one of the computer that proposed it included.
    // B21e security 7 (decided 2026-11-15): the put-out of a computer that proposed a host change carries the computers its offers
    // named, in the same roster version and under the same new key, so nobody is readmitted and the window closes with it. The
    // proposer comes last, so the bounded list of removals never drops it.
    if (pendingLate) await rotate();
    const named = proposedOut(name);
    // B21e security 8: the offers this put-out carries are remembered as applied once their names are out, so a stayer that brings one
    // later puts nobody out again, even after a named computer came back by an approved join.
    const carried = (currentSighting()?.offers ?? []).filter(record => record.offer.host === name).map(record => record.offer);
    const receipt = named.length && carried.length ? lateReceipt(name, carried, named, false) : null;
    // A put-out whose key could not be written is not done (B21e security 4): asking again writes it, or fails while the old key is current.
    if (removedOf(currentRoster(), name)) {
      if (named.length) await removeNow(named, receipt);
      else await rotate();
      return status();
    }
    const entry = memberOf(currentRoster(), name);
    const known = entry !== null || peers.has(name) || pins.get(name) !== null || await hasOriginHead(name);
    if (!known) throw new CoreError(404, 'member_unknown', 'No computer of this network has that name.');
    if (handingOff) throw new CoreError(409, 'roster_busy', 'The host is handing the network over.');
    await removeNow([...named, name], receipt);
    return status();
  }

  // The computers the offers of `name` named that the held roster still admits, whatever became of its host change here.
  function proposedOut(name) {
    const held = currentRoster();
    const names = new Set();
    for (const record of currentSighting()?.offers ?? []) {
      if (record.offer.host !== name) continue;
      for (const other of record.names.keys()) if (other !== machine && other !== name && memberOf(held, other)) names.add(other);
    }
    return [...names];
  }

  // Hold all affected origin writers in one order until the signed roster has committed their heads.
  async function withRemovalHeads(names, held, commit) {
    const owners = [...new Set(names.map(name => process.platform === 'win32' ? name.toLowerCase() : name))].sort();
    const folder = openFolderTransport({ directory: origin.paths.origin, store, keyProvider });
    function lock(index, policies) {
      if (index === owners.length) return folder.listHeads().then(heads => commit(heads, policies));
      return withOriginWrite(origin.paths.origin, owners[index], () => lock(index + 1, policies));
    }
    return openingWindow(async () => {
      await ensureHold();
      if (!options.withRemovalRecords) return lock(0);
      return options.withRemovalRecords(records => {
        const roster = acceptedRoster(origin.paths);
        if (roster?.signature !== held.signature) throw new CoreError(409, 'roster_busy', 'The removal roster changed.');
        const policies = new Map(), keys = new Set();
        for (const [key, wire] of records) {
          if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || keys.has(key)) throw new CoreError(422, 'invalid_body', 'Invalid or duplicate policy key.');
          keys.add(key);
          const { machine: author, value } = recordVerdict(roster, 'policies', key, wire, origin.paths);
          if (!names.includes(author) || value?.kind !== 'relay-wake-policy') continue;
          if (!policies.has(author)) policies.set(author, {});
          policies.get(author)[key] = hashBytes(Buffer.from(canonicalJson(value)));
        }
        return lock(0, policies);
      });
    });
  }

  // The roster version that puts the computers out comes first, signed by this host, naming the rotation that enforces it. Until that
  // key is written the removal is pending: this computer serves nothing (serving), refuses the computers put out by name, and keeps
  // writing the key (rotate, retried by the tick and after a restart). The stayers take the roster, then the key.
  async function removeNow(names, receipt = null) {
    if (handingOff) throw new CoreError(409, 'roster_busy', 'The host is handing the network over.');
    await withRoster(async () => {
      const held = currentRoster();
      if (!held || held.host !== machine) throw new CoreError(409, 'put_out_not_host', 'Only the computer that hosts the network puts a computer out.');
      await withRemovalHeads(names, held, async (heads, policies) => {
        const rotation = Math.max(material.rotation ?? 0, ...pendingRemovals().map(item => item.rotation)) + 1;
        const at = new Date(now()).toISOString();
        const entries = names.map(name => {
          const entry = memberOf(held, name);
          const last = heads.find(head => head.machine === name) ?? null;
          return { machine: name, key: entry?.key ?? null, sign: entry?.sign ?? null, sequence: last?.sequence ?? 0, rotation, at, ...(last ? { digest: headDigest(last) } : {}),
            ...(policies?.has(name) ? { policies: policies.get(name) } : {}),
            version: held.version + 1 };
        });
        await adoptRoster(nextRoster(held, { members: held.members.filter(item => !names.includes(item.machine)), legacy: false,
          removed: [...held.removed.filter(item => !names.includes(item.machine)), ...entries].slice(-MAX_REMOVED) }, signer, now()), receipt && { ...receipt, rotation });
      });
    });
    await rotate();
  }

  // Writes the key every pending removal of the roster names; only then does this computer serve again. Runs inside serialize.
  async function rotate({ takeover = false } = {}) {
    if (!isAuthority()) return;
    const pending = pendingRemovals();
    try {
      if (pending.length || takeover) {
        const rotation = Math.max((material.rotation ?? 0) + 1, ...pending.map(item => item.rotation));
        const names = new Set(pending.map(item => item.machine));
        const next = mergeKeyrings(material, { relanId: material.relanId, keyId: randomUUID(), key: randomBytes(32), rotation,
          out: [...(material.out ?? []).filter(item => !names.has(item.machine)),
            ...pending.map(({ machine: name, rotation: turn, at, sequence }) => ({ machine: name, rotation: turn, at, sequence }))].slice(-MAX_OUT) });
        await switchKey(next);
      }
      if (pendingLate) await withRoster(finishLateReceipt);
      nextRotateAt = 0;
    } catch (error) {
      nextRotateAt = monotonic() + timers.retryMs;
      throw error;
    }
  }

  // The tick keeps writing a pending key until it lands, after a restart too.
  function retryRotation() {
    if (closed || rotating || !material || !isAuthority() || (!pendingLate && !pendingRemovals().length) || monotonic() < nextRotateAt) return;
    rotating = serialize(() => monotonic() >= nextRotateAt && rotate()).catch(report).finally(() => { rotating = null; });
  }

  // A member that holds an older key asks one that refused its signature for the newer key, sealed to its identity.
  async function catchUp(target) {
    if (closed || !material || !target?.machine || target.machine === machine) return;
    const key = `${target.address}:${target.port}`;
    const at = now();
    if ((catchUpAt.get(key) ?? 0) > at) return;
    catchUpAt.set(key, at + Math.max(timers.retryMs * 5, 500));
    while (catchUpAt.size > 256) catchUpAt.delete(catchUpAt.keys().next().value);
    // The identity the roster holds for that member, never one first seen in its /state (B21e security).
    const pinned = memberOf(currentRoster(), target.machine)?.key ?? null;
    const current = material;
    try {
      const { roster: carried = null, ...ring } = await requestRekey({ address: target.address, port: target.port, keyring: current, identity, machine, member: target.machine, pinned, now,
        knownRoster: currentRoster(), onRoster: async shown => {
          if (closed || material !== current) throw new CoreError(409, 'relan_changed', 'The ReLAN membership changed.');
          return applyRoster(shown);
        },
        timeoutMs: Math.max(timers.hostLossMs, 1000), onWire: options.onWire });
      await serialize(async () => {
        if (material !== current || closed) return;
        if (!carried) throw new CoreError(401, 'roster_refused', 'The key answer did not carry its roster.');
        const outcome = await applyRoster(carried);
        const held = currentRoster();
        if (outcome !== 'adopt' && !(outcome === 'keep' && held?.signature === carried.signature && held?.version === carried.version)) {
          throw new CoreError(401, 'roster_refused', 'The key answer carried an unaccepted roster.');
        }
        await switchKey(mergeKeyrings(current, ring));
      });
    } catch (error) {
      if (closed) return;
      if (error?.code === 'member_put_out') {
        catchUpAt.set(key, now() + Math.max(timers.hostLossMs * 4, 5000));
        if (!putOutHere) { putOutHere = true; options.onStatus?.(status()); }
        report(error, key);
      } else if (error?.code !== 'rekey_current') report(error, key);
    }
  }

  async function leave() {
    assertOpen();
    if (retained) {
      await writePrivateJson(keyOptions, 'relan-left.json', { format: 'hivem1nd-relan-left-v1', relanId: retained.relanId });
    }
    assertOpen();
    generation += 1;
    chooseRemote(null);
    material = null;
    hosting = false;
    host = null;
    epoch = 0;
    maxEpoch = 0;
    lastHostAt = null;
    lastError = null;
    lastErrorPeer = null;
    peers.clear();
    lease = null;
    reached.clear();
    takeoverOffer = null;
    pairing = newPairing();
    enrollment?.clear();
    joinToken += 1;
    approvedJoin = null;
    wakeJoin();
    joinAbort?.abort();
    if (joining) { await checkpoint.remove(); joining = null; }
    await options.onKey?.(null);
    options.onStatus?.(status());
    return status();
  }

  async function close() {
    if (closed) return;
    closed = true;
    generation += 1;
    joinToken += 1;
    wakeJoin();
    joinAbort?.abort();
    enrollment?.clear();
    for (const resolve of discoveryWaiters) resolve();
    clearInterval(interval);
    clearInterval(announcement);
    watcher?.close();
    mediumWatcher?.close();
    mediumWatcher = null;
    remote?.close?.();
    remote = null;
    await Promise.allSettled([membership, networking, tailnetTask, discovery?.close(), listener?.close(), syncing, pollTask, joinTask, leaseTask, rosterChain, sealing, expiring, ...probes, ...remembering.values()]);
    await Promise.allSettled([endpointWrites, hostCheck?.result]);
    if (lastEndpoint && !checkpointEndpoint) await writePrivateJson(keyOptions, 'relan-last-host.json', lastEndpoint).catch(report);
    if (material && refusalSession?.key === material && !currentRoster()) {
      // A failed final checkpoint leaves the open journal for the next process.
      await saveRefusals(material, false).catch(report);
    }
  }

  function assertOpen() {
    if (closed) throw new CoreError(503, 'relan_closed', 'The ReLAN service has closed.');
  }

  function serialize(run) {
    const operation = membership.then(() => { assertOpen(); return run(); });
    membership = operation.catch(() => {});
    return operation;
  }

  async function waitForDiscovery(milliseconds) {
    if (candidates.size > 0) return;
    await new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        discoveryWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, milliseconds);
      discoveryWaiters.add(finish);
    });
    assertOpen();
  }

  async function isLeft() {
    const bytes = await readDurableFile(leftFile, { ...keyOptions, privateFile: true,
      validate(info) {
        if (!info.isFile() || info.size > 4096 || info.nlink !== 1) throw new CoreError(422, 'unsafe_path', 'The ReLAN membership marker must be a regular file.');
      },
    });
    if (bytes === null) return false;
    const value = JSON.parse(bytes);
    if (value.format !== 'hivem1nd-relan-left-v1' || typeof value.relanId !== 'string') throw new CoreError(422, 'invalid_relan_membership', 'The ReLAN membership marker is not valid.');
    return retained?.relanId === value.relanId;
  }

  function removePrivateFile(name) {
    return removeDurableFile(path.join(localDirectory, name), keyOptions);
  }

  function clearLeft() {
    return removeDurableFile(leftFile, keyOptions);
  }

  return { status, addPeer: (value) => serialize(() => addPeer(value)), removePeer: (value) => serialize(() => removePeer(value)), showCode: () => serialize(showCode), join: (...args) => serialize(() => join(...args)), host: input => serialize(() => hostHere(input)), leave: () => serialize(leave),
    ensureKey: () => serialize(async () => { await ensureKey(); return status(); }), wake, close, keyProvider, encryption, admits,
    requestJoin: (input) => serialize(() => requestJoin(input ?? {})), cancelJoin: () => serialize(cancelJoin),
    enrollments: () => enrolling().list(),
    approveEnrollment: (input) => serialize(async () => {
      const asked = enrolling();
      // Retire the pre-roster group key before approve() captures the material it will seal to this request.
      if (!currentRoster() || needsRosterUpgrade()) await createRosterNow({ legacy: true });
      const result = await asked.approve(input ?? {});
      options.onStatus?.(status());
      return result;
    }),
    putOut: (name) => serialize(() => putOut(name)),
    acceptHost: (name) => serialize(() => acceptHost(name)),
    rejectHost: (name) => serialize(() => rejectHost(name)),
    handoffHost: (name) => serialize(() => handoffHost(name)),
    declineEnrollment: async (input) => { const result = await enrolling().decline(input ?? {}); options.onStatus?.(status()); return result; },
    cancelEnrollment: async (input) => { const result = await enrolling().cancel(input ?? {}); options.onStatus?.(status()); return result; },
    entry: entryView, chooseEntry: (choice) => serialize(() => chooseEntry(choice)) };
}

function sightingRefusal() {
  return new CoreError(503, 'roster_lapsed', 'Another computer took over as host and put a computer out; accept it to go on.');
}

function validState(state) {
  try {
    validateMachineName(state?.machine);
    return Number.isFinite(state.startedAt) && Number.isFinite(state.uptimeMs) && state.uptimeMs >= 0 && typeof state.preferred === 'boolean' && typeof state.hosting === 'boolean' && Number.isSafeInteger(state.epoch) && state.epoch >= 0;
  } catch {
    return false;
  }
}

function compareName(left, right) {
  return left.machine < right.machine ? -1 : left.machine > right.machine ? 1 : 0;
}

function chooseCandidate(candidates) {
  const preferred = candidates.some(peer => peer.preferred) ? candidates.filter(peer => peer.preferred) : candidates;
  // Remote uptime was sampled between request and response; overlapping start intervals tie. A wall clock that steps back during
  // the probe gives an interval whose ends are swapped, so each end is read as the lower or upper one: the oldest candidate always
  // stays in, and the choice is never empty (B16, the L10 crash in elect() under a one-hour clock rollback).
  const lower = peer => Math.min(peer.rankingStartedAt, peer.rankingStartedAfter), upper = peer => Math.max(peer.rankingStartedAt, peer.rankingStartedAfter);
  const oldestAt = Math.min(...preferred.map(upper));
  return preferred.filter(peer => lower(peer) <= oldestAt).sort(compareName)[0];
}

// Offers applied late on the host (B21e security 8, decided 2026-11-16): a stayer brought the offer of a computer the person here had
// already put out, and its names went out here. Remembered by signature, signed with this computer's identity, so a replay puts
// nobody out again. One record per proposer, bounded.
const LATE_FILE = 'relan-late.json';
const LATE_FORMAT = 'onem1nd-relan-late-v1';
const LATE_RECORDS = 64;
const LATE_SIGNATURES = 32;
