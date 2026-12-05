import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, request } from 'node:http';
import { isIP } from 'node:net';
import { eligibleAddresses } from './addresses.mjs';
import { CoreError, validateMachineName } from '../service/identity.mjs';
import { decodePack, MAX_PACK_BYTES, validateHead } from '../sync/pack.mjs';
import { ENROLL_BODY_LIMIT, ENROLL_ROUTES, enrollmentFailure } from './enrollment.mjs';
import { REKEY_BODY_LIMIT, REKEY_ROUTE, rekeyFailure } from './rekey.mjs';

function hash(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function signature(key, method, route, body, timestamp, nonce) {
  return createHmac('sha256', key).update([method, route, hash(body), timestamp, nonce].join('\n')).digest('hex');
}
function responseSignature(key, nonce, status, body) {
  return createHmac('sha256', key).update(['response', nonce, status, hash(body)].join('\n')).digest('hex');
}
function equal(left, right) {
  return typeof left === 'string' && /^[a-f0-9]{64}$/.test(left) && timingSafeEqual(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}
function unavailable() { return new CoreError(503, 'relan_unavailable', 'The ReLAN member is unavailable.'); }
function unauthorized() { return new CoreError(401, 'unauthorized', 'Unauthorized.'); }
function outRefused() { return new CoreError(403, 'member_put_out', 'The machine was put out of the network.'); }
function lapsed() { return new CoreError(503, 'roster_lapsed', 'This member is waiting for the host of the network.'); }
function authorRefused() { return new CoreError(403, 'author_refused', 'The head is not signed by the machine it names.'); }
// Refusals an authenticated member is told by name, so it can act on them (B21e security); every other one is request_refused.
const NAMED = new Set(['member_put_out', 'roster_lapsed', 'roster_not_host', 'roster_unknown_member', 'roster_refused', 'author_refused', 'roster_busy', 'upload_limit']);

// `serving()` (B21e security) is true while this member holds a current roster lease or is the host: otherwise it serves no history,
// takes none and answers no change, until the host is reachable again. `verifyHead` refuses a head its named author did not sign.
// `roster` answers GET /roster and the lease and handoff requests of the other members (runtime.mjs).
// Author proofs (B21e security 2): a sender first shows the signed head that commits the packs it is about to send (POST /heads/pending);
// a pack that head lists replaces any different bytes that no head commits yet, so an unproven upload never blocks a signed publication.
// Packs and heads in the name of `machine` (this computer) are taken only with such a proof.
const MAX_PENDING = 256;
export async function openRelanListener({ transport, keyProvider, getKey, pairing, enrollment, rekey, admits = () => true, addresses, interfaces, port = 0,
  allowLoopback = false, now = () => Date.now(), longPollMs = 15000, onPeer, getState, hostingNetwork, serving = () => true, verifyHead = null, roster = null, machine = null, isMember = null } = {}) {
  const available = eligibleAddresses(typeof interfaces === 'function' ? interfaces() : interfaces);
  const requested = addresses ?? available.map(item => item.address);
  if (!Array.isArray(requested) || requested.length === 0 || new Set(requested).size !== requested.length) {
    throw new CoreError(422, 'invalid_relan_address', 'No private ReLAN interface is available.');
  }
  for (const address of requested) {
    if (!available.some(item => item.address === address) && !(allowLoopback && isIP(address) === 4 && address.startsWith('127.'))) {
      throw new CoreError(422, 'invalid_relan_address', 'The ReLAN address is not a current private IPv4 interface.');
    }
  }
  await transport?.reclaimUploads?.();
  const nonces = new Map();
  const pending = new Set();
  const proofs = new Map();
  const proofFor = name => {
    const item = proofs.get(name);
    if (item && now() > item.until) proofs.delete(name);
    return proofs.get(name)?.head ?? null;
  };
  const listeners = [];
  let sharedPort = port;
  let revision = 0;
  let closed = false;
  const changed = () => {
    revision += 1;
    for (const wake of [...pending]) wake();
    return revision;
  };
  const decrypt = (packed, material, key) => {
    const decoded = decodePack(packed, { keyProvider: keyProvider ?? (() => key) });
    if (decoded.header.encryption.algorithm !== 'aes-256-gcm') throw new CoreError(422, 'unencrypted_pack', 'ReLAN only transfers encrypted packs.');
    // A pack written before the key changed keeps the key it was written with; the request that carries it is signed with the current one.
    const known = material?.keyId ? [material.keyId, ...(material.previous ?? []).map(item => item.keyId)] : null;
    if (known && !known.includes(decoded.header.encryption.keyId)) throw new CoreError(422, 'encryption_key_missing', 'The ReLAN pack does not use a key of this network.');
    return packed;
  };
  const serve = async (req, res) => {
    let key = null;
    let nonce = '';
    let authenticated = false;
    let pairingRequest = false;
    let enrollRequest = false;
    let rekeyRequest = false;
    const send = (status, value = null, binary = false) => {
      if (res.destroyed || res.writableEnded) return;
      const body = value === null ? Buffer.alloc(0) : binary ? value : Buffer.from(JSON.stringify(value));
      const headers = { 'content-type': binary ? 'application/octet-stream' : 'application/json', 'content-length': body.length, 'cache-control': 'no-store' };
      if (key) headers['x-hivem1nd-signature'] = responseSignature(key, nonce, status, body); // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
      res.writeHead(status, headers); res.end(body);
    };
    const answerCurrent = answer => {
      const check = active => {
        const activeKey = Buffer.isBuffer(active) ? active : active?.key;
        if (!Buffer.isBuffer(activeKey) || !activeKey.equals(key) || !serving()) {
          authenticated = false; key = null; throw unauthorized();
        }
        answer();
      };
      const active = getKey?.();
      return typeof active?.then === 'function' ? active.then(check) : check(active);
    };
    try {
      const route = req.url ?? '';
      const rosterRequest = req.method === 'POST' && (route === '/roster/lease' || route === '/roster/handoff');
      if (req.method === 'POST' && (route === '/pair/start' || route === '/pair/finish')) {
        pairingRequest = true;
        if (!pairing) throw unauthorized();
        const input = JSON.parse((await readBody(req, 16384)).toString('utf8'));
        const peer = req.socket.remoteAddress ?? '';
        const result = route === '/pair/start' ? await pairing.handleStart(input, peer) : await pairing.handleFinish(input, peer);
        send(200, result); return;
      }
      // Asking to join is open to a machine that has no key yet; what it receives is decided by the person of this machine.
      if (req.method === 'POST' && Object.hasOwn(ENROLL_ROUTES, route)) {
        enrollRequest = true;
        if (!enrollment) throw unauthorized();
        const input = JSON.parse((await readBody(req, ENROLL_BODY_LIMIT)).toString('utf8'));
        send(200, await enrollment[ENROLL_ROUTES[route]](input, req.socket.remoteAddress ?? '')); return;
      }
      // A member with an older key asks for the current one; the answer is sealed to the identity pinned for it (rekey.mjs).
      if (req.method === 'POST' && route === REKEY_ROUTE) {
        rekeyRequest = true;
        if (!rekey) throw unauthorized();
        const input = JSON.parse((await readBody(req, REKEY_BODY_LIMIT)).toString('utf8'));
        send(200, await rekey.handleRequest(input, req.socket.remoteAddress ?? '')); return;
      }
      const material = await getKey?.();
      key = Buffer.isBuffer(material) ? material : material?.key;
      if (!Buffer.isBuffer(key) || key.length !== 32) { key = null; throw unauthorized(); }
      const timestamp = req.headers['x-hivem1nd-time']; // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
      nonce = req.headers['x-hivem1nd-nonce']; // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
      const presented = req.headers['x-hivem1nd-signature']; // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
      if (typeof timestamp !== 'string' || !/^[0-9]{1,16}$/.test(timestamp)
        || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{22,64}$/.test(nonce)) throw unauthorized();
      const refuseStale = (peerTime, body) => {
        // An empty state probe signed with the current key can retry with this signed clock hint and a fresh nonce.
        if (req.method !== 'GET' || route !== '/state' || body.length !== 0
          || !equal(presented, signature(key, req.method, route, body, timestamp, nonce))) throw unauthorized();
        send(401, { error: 'unauthorized', peerTime });
      };
      const receivedAt = now();
      if (Math.abs(receivedAt - Number(timestamp)) > 60000) {
        if (req.headers['content-length'] !== '0') throw unauthorized();
        return refuseStale(receivedAt, Buffer.alloc(0));
      }
      for (const [value, until] of nonces) if (now() > until) nonces.delete(value);
      if (!rosterRequest && (nonces.has(nonce) || nonces.size >= 20000)) throw unauthorized();
      const body = await readBody(req, MAX_PACK_BYTES);
      const readAt = now();
      if (Math.abs(readAt - Number(timestamp)) > 60000) return refuseStale(readAt, body);
      if (!equal(presented, signature(key, req.method, route, body, timestamp, nonce))) {
        // A member behind a rotation may verify only this role-only refusal with the key it presented.
        // All state, roster and history routes still require the listener's current key.
        const check = req.headers['x-onem1nd-host-check'], keyId = req.headers['x-onem1nd-host-key'];
        if (req.method === 'GET' && route === '/state' && body.length === 0 && hostingNetwork &&
          check === material?.relanId && typeof check === 'string' && typeof keyId === 'string') {
          const previous = material.previous?.find(item => item.keyId === keyId);
          if (previous && equal(presented, signature(previous.key, req.method, route, body, timestamp, nonce))) {
            key = previous.key;
            send(401, { error: 'unauthorized', relanId: check, hosting: hostingNetwork() === check, machine });
            return;
          }
        }
        throw unauthorized();
      }
      if (!rosterRequest && nonces.has(nonce)) throw unauthorized();
      // Roster authority uses its authenticated per-identity challenge, so refused names consume no shared replay budget.
      if (!rosterRequest) nonces.set(nonce, Number(timestamp) + 60000);
      authenticated = true;
      await onPeer?.({ address: req.socket.remoteAddress, at: now() });
      if (req.method === 'GET' && route === '/state') { send(200, await getState?.() ?? {}); return; }
      if (req.method === 'GET' && route === '/roster') { send(200, { roster: roster?.getRoster() ?? null }); return; }
      if (req.method === 'POST' && (route === '/roster/lease' || route === '/roster/handoff')) {
        if (!roster) throw new CoreError(409, 'roster_not_host', 'This member is not the host of the network.');
        const input = JSON.parse(body.toString('utf8'));
        send(200, route === '/roster/lease' ? await roster.handleLease(input, req.socket.remoteAddress ?? '') : await roster.handleHandoff(input, req.socket.remoteAddress ?? ''));
        return;
      }
      // A member brings the host a later roster it authenticated (B21e security 6): the host takes it as one it fetched itself.
      if (req.method === 'POST' && route === '/roster/offer') {
        if (typeof roster?.handleOffer !== 'function') throw new CoreError(409, 'roster_not_host', 'This member is not the host of the network.');
        send(200, await roster.handleOffer(JSON.parse(body.toString('utf8')), req.socket.remoteAddress ?? ''));
        return;
      }
      // History moves only while this member holds a current lease from the host (or is the host).
      if (!serving()) throw lapsed();
      if (req.method === 'GET' && route === '/heads') {
        const heads = await transport.listHeads();
        // What is sent is what is allowed when it is sent (B21e security 5): a bound that tightened while the request waited applies.
        await answerCurrent(() => send(200, typeof transport.allowsHead === 'function' ? heads.filter(head => transport.allowsHead(head)) : heads)); return;
      }
      if (req.method === 'PUT' && route === '/heads') {
        const head = JSON.parse(body.toString('utf8'));
        if (typeof head?.machine === 'string' && !admits(head.machine, Number(head.sequence))) throw outRefused();
        if (typeof verifyHead === 'function' && !verifyHead(head)) throw authorRefused();
        const result = await transport.writeHead(head);
        changed(); send(200, { changed: result !== false }); return;
      }
      if (req.method === 'POST' && route === '/heads/pending') {
        const head = validateHead(JSON.parse(body.toString('utf8')));
        if (!admits(head.machine, head.sequence)) throw outRefused();
        if (typeof verifyHead !== 'function' || !verifyHead(head)) throw authorRefused();
        proofs.delete(head.machine);
        proofs.set(head.machine, { head, until: now() + Math.max(longPollMs * 4, 60000) });
        while (proofs.size > MAX_PENDING) proofs.delete(proofs.keys().next().value);
        send(200, { accepted: true }); return;
      }
      const pack = route.match(/^\/packs\/([A-Za-z0-9._-]+)\/([1-9][0-9]*)$/);
      if (pack && (req.method === 'GET' || req.method === 'PUT')) {
        const owner = validateMachineName(pack[1]);
        const sequence = Number(pack[2]);
        if (!Number.isSafeInteger(sequence)) throw new CoreError(422, 'invalid_pack', 'The pack sequence is not valid.');
        if (req.method === 'GET') {
          const packed = await transport.readPack(owner, sequence);
          await answerCurrent(() => packed == null || transport.allowsPack?.(owner, sequence) === false ? send(404) : send(200, decrypt(packed, material, key), true)); return;
        }
        // Nothing new is taken in the name of a computer that was put out of the network.
        if (!admits(owner, sequence)) throw outRefused();
        const proof = proofFor(owner);
        if (typeof isMember === 'function' && !isMember(owner) && !(proof && typeof verifyHead === 'function' && verifyHead(proof))) {
          throw new CoreError(403, 'roster_unknown_member', 'The machine is not an admitted member.');
        }
        const result = await transport.writePack(owner, sequence, decrypt(body, material, key), { proof, requireProof: Boolean(machine) && owner === machine });
        changed(); send(200, { changed: result !== false }); return;
      }
      const changes = route.match(/^\/changes\?after=([0-9]+)$/);
      if (req.method === 'GET' && changes) {
        const after = Number(changes[1]);
        if (!Number.isSafeInteger(after)) throw new CoreError(422, 'invalid_body', 'The change revision is not valid.');
        if (after === revision && !closed) await new Promise(resolve => {
          const wake = () => { clearTimeout(timer); pending.delete(wake); res.off('close', wake); resolve(); };
          const timer = setTimeout(wake, longPollMs); timer.unref?.();
          pending.add(wake); res.once('close', wake);
        });
        // A key change or a lapsed lease while it waited (B21e security): the caller authenticated with a key or under a membership
        // that no longer holds, so it is told nothing, not even that something changed.
        await answerCurrent(() => send(200, { revision })); return;
      }
      send(404);
    } catch (error) {
      if (rekeyRequest && rekey) {
        const { status, code } = rekeyFailure(error);
        key = null; send(status, { error: code });
      } else if (enrollRequest && enrollment) {
        const { status, code } = enrollmentFailure(error);
        key = null; send(status, { error: code });
      } else if (!authenticated) {
        const status = pairingRequest && error?.status === 429 ? 429 : 401;
        key = null; send(status, { error: status === 429 ? 'pairing_locked' : 'unauthorized' });
      } else send(error?.status >= 400 && error?.status <= 599 ? error.status : 400, { error: NAMED.has(error?.code) ? error.code : 'request_refused' });
    }
  };
  try {
    for (const address of requested) {
      const sockets = new Set();
      const server = createServer((req, res) => { void serve(req, res); });
      server.requestTimeout = 30000;
      server.headersTimeout = 10000;
      server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(sharedPort, address, () => { server.removeListener('error', reject); resolve(); });
      });
      server.unref();
      sharedPort = server.address().port;
      listeners.push({ address, port: server.address().port, close: () => new Promise(resolve => {
        server.close(() => resolve());
        for (const socket of sockets) socket.destroy();
      }) });
    }
  } catch (error) {
    for (const listener of listeners) await listener.close();
    throw error;
  }
  return {
    listeners: listeners.map(({ address, port: boundPort }) => ({ address, port: boundPort })),
    changed,
    get revision() { return revision; },
    async close() {
      closed = true; changed();
      await Promise.all(listeners.map(listener => listener.close()));
    },
  };
}

export function openRelanTransport({ host, address = host, port, key, keyId, keyProvider = null, now = () => Date.now(), timeoutMs = 20000, onWire } = {}) {
  if (isIP(address) !== 4 || address === '0.0.0.0' || !Number.isInteger(port) || port < 1 || port > 65535
    || !Buffer.isBuffer(key) || key.length !== 32) throw new CoreError(422, 'invalid_relan_transport', 'The ReLAN peer is not valid.');
  let revision = 0;
  const controller = new AbortController();
  const call = (method, route, body = Buffer.alloc(0), signal, hostCheck) => {
    const timestamp = String(now());
    const nonce = randomBytes(24).toString('base64url');
    onWire?.(body);
    return new Promise((resolve, reject) => {
      let receivedResponse = false;
      const req = request({ hostname: address, port, path: route, method, timeout: timeoutMs, agent: false,
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        headers: { ...(hostCheck ? { 'x-onem1nd-host-check': hostCheck } : {}), ...(hostCheck && keyId ? { 'x-onem1nd-host-key': keyId } : {}), 'content-length': body.length, 'x-hivem1nd-time': timestamp, 'x-hivem1nd-nonce': nonce, // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
          'x-hivem1nd-signature': signature(key, method, route, body, timestamp, nonce) } }, response => { // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
        receivedResponse = true;
        const chunks = []; let size = 0;
        response.on('data', chunk => {
          size += chunk.length;
          if (size > MAX_PACK_BYTES) response.destroy(unavailable()); else chunks.push(chunk);
        });
        response.on('error', error => reject(Object.assign(error, { unauthenticatedResponse: true })));
        response.on('end', () => {
          const packed = Buffer.concat(chunks); onWire?.(packed);
          if (!equal(response.headers['x-hivem1nd-signature'], responseSignature(key, nonce, response.statusCode, packed))) return reject(Object.assign(unauthorized(), { unauthenticatedResponse: true })); // Compatibility: wire identifiers keep existing native sessions and paired machines connected.
          if (response.statusCode === 404) { resolve(null); return; }
          if (response.statusCode !== 200) {
            let refusal = null;
            try { refusal = JSON.parse(packed.toString('utf8')); } catch { /* the status decides */ }
            const named = refusal?.error;
            if (hostCheck && response.statusCode === 401 && named === 'unauthorized' && refusal.relanId === hostCheck && typeof refusal.hosting === 'boolean') {
              reject(Object.assign(unauthorized(), { answersAsHost: refusal.hosting, machine: refusal.machine })); return;
            }
            if (method === 'GET' && route === '/state' && response.statusCode === 401 && named === 'unauthorized' && Number.isSafeInteger(refusal.peerTime)) {
              reject(Object.assign(unauthorized(), { peerTime: refusal.peerTime })); return;
            }
            reject(new CoreError(response.statusCode, NAMED.has(named) ? named : 'relan_refused', 'The ReLAN request was refused.')); return;
          }
          resolve(packed);
        });
      });
      req.on('timeout', () => req.destroy(unavailable()));
      req.on('error', error => {
        if (hostCheck) {
          if (receivedResponse || error.code?.startsWith('HPE_')) error.unauthenticatedResponse = true;
          else error.hostUnreachable = true;
        }
        reject(error);
      });
      req.end(body);
    });
  };
  const json = async (...args) => {
    const packed = await call(...args);
    try { return packed === null ? null : JSON.parse(packed.toString('utf8')); } catch { throw unavailable(); }
  };
  const packRoute = (machine, sequence) => {
    validateMachineName(machine);
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw new CoreError(422, 'invalid_pack', 'The pack sequence is not valid.');
    return `/packs/${machine}/${sequence}`;
  };
  const encryptedPack = packed => {
    const decoded = decodePack(packed, { keyProvider: keyProvider ?? (() => key) });
    if (decoded.header.encryption.algorithm !== 'aes-256-gcm') throw new CoreError(422, 'unencrypted_pack', 'ReLAN only transfers encrypted packs.');
    return packed;
  };
  return {
    listHeads: () => json('GET', '/heads'),
    async readPack(machine, sequence) {
      const packed = await call('GET', packRoute(machine, sequence));
      return packed === null ? null : encryptedPack(packed);
    },
    async writePack(machine, sequence, packed) {
      return json('PUT', packRoute(machine, sequence), encryptedPack(Buffer.from(packed)));
    },
    writeHead: head => json('PUT', '/heads', Buffer.from(JSON.stringify(head))),
    // The signed head that commits the packs about to be sent: their author proof (B21e security 2). A listener without the route
    // answers 404, which leaves the upload as it was.
    proposeHead: head => json('POST', '/heads/pending', Buffer.from(JSON.stringify(head))),
    getState: hostCheck => json('GET', '/state', undefined, undefined, hostCheck),
    getRoster: async () => (await json('GET', '/roster'))?.roster ?? null,
    requestLease: body => json('POST', '/roster/lease', Buffer.from(JSON.stringify(body))),
    requestHandoff: body => json('POST', '/roster/handoff', Buffer.from(JSON.stringify(body))),
    offerRoster: value => json('POST', '/roster/offer', Buffer.from(JSON.stringify({ roster: value }))),
    async waitForChange({ signal } = {}) {
      while (true) {
        const result = await json('GET', `/changes?after=${revision}`, Buffer.alloc(0), signal);
        if (!Number.isSafeInteger(result?.revision) || result.revision < 0) throw unavailable();
        if (result.revision === revision) continue;
        revision = result.revision;
        return result;
      }
    },
    close: () => controller.abort(),
  };
}

function readBody(req, maximum) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maximum) { reject(new CoreError(413, 'resource_too_large', 'The ReLAN request is too large.')); req.resume(); }
      else chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}
