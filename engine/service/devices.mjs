import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { CoreError } from './identity.mjs';
import { atomicWrite, readBytes, withLocks } from './store.mjs';

// Devices and the phone (task 070, B21e, board row 15). One Devices list holds the computers of this M1ND and the phones paired
// to it, the computer that hosts and this computer marked. A phone pairs the way a computer joins (B13b): it asks, both screens
// show one six-digit code, and the person approves the request on the computer, beside the same code. Phone requests and access
// live in memory with the home access that carries them (home.mjs); only the names given to devices are kept on disk.
//
// What a phone request binds: the service draws the code and keeps it with the request; the phone that asked receives it with a
// poll secret, and the computer shows it with a binding that its approval must name. A request asked by someone else on the
// network shows another code, so the person who compares the two screens approves only their own phone. Nothing is released
// before the approval; a declined, cancelled, replaced or expired request releases nothing; the access is handed over once.

const ASK_MS = 600000;
const MAX_LIVE = 4;
const MAX_ASKS_PER_PEER = 6;
const RETAIN_MS = 600000;
const LABELS_FORMAT = 'onem1nd-device-names-v1';
const NAME_MAX = 40;

const fail = (status, code, message) => { throw new CoreError(status, code, message); };
const iso = value => new Date(value).toISOString();
const same = (left, right) => {
  const a = createHash('sha256').update(String(left)).digest(), b = createHash('sha256').update(String(right)).digest();
  return timingSafeEqual(a, b);
};

// ---- the list

// `relan` is the network status (engine/relan/runtime.mjs status()), or null when this service has no network. `machines` are the
// projection's machine beats, `sessions` the view's sessions, `phones` what phoneRecords returns, `joined` when each computer's
// record first appeared in this M1ND, `labels` the names given here.
export function devicesView({ self, machines = [], relan = null, phones = [], sessions = [], labels = {}, joined = {}, now = Date.now() } = {}) {
  const host = relan?.paired ? (relan.hosting ? relan.machine ?? self : relan.host ?? null) : self;
  const members = new Map((relan?.members ?? []).map(member => [member.machine, member]));
  const beats = new Map(machines.map(machine => [machine.id, machine]));
  // A computer put out of the network is no longer one of its devices; its history stays.
  const out = new Set((relan?.out ?? []).map(item => item.machine));
  const ids = new Set([self, ...beats.keys(), ...members.keys()].filter(id => id && (id === self || !out.has(id))));
  const running = session => !['stopped', 'ended', 'failed', 'closed'].includes(session.state);
  const computers = [...ids].map(id => {
    const beat = beats.get(id), member = members.get(id);
    const online = id === self || Boolean(member) || beat?.answers === true;
    const mine = sessions.filter(session => session.machine === id);
    return { kind: 'computer', id, machine: id, name: labels[id] || id, self: id === self, host: id === host, state: online ? 'online' : 'offline',
      lastSeen: member?.seenAt ?? beat?.heartbeatAt ?? null, joinedAt: joined[id] ?? null,
      sessions: mine.filter(running).length, stopped: mine.filter(session => !running(session)).length };
  }).sort((left, right) => Number(right.self) - Number(left.self) || left.id.localeCompare(right.id, 'en'));
  const phoneRows = phones.map(phone => ({ kind: 'phone', id: phone.id, name: labels[phone.id] || phone.name, browser: phone.browser ?? null, self: false, host: false,
    state: phone.connected ? 'connected' : 'ended', pairedAt: phone.pairedAt ?? null, accessUntil: phone.expiresAt ?? null, endedAt: phone.connected ? null : phone.endedAt ?? phone.expiresAt ?? iso(now) }))
    .sort((left, right) => Number(left.state === 'ended') - Number(right.state === 'ended') || String(left.pairedAt).localeCompare(String(right.pairedAt)) || left.id.localeCompare(right.id));
  return { self, host, items: [...computers, ...phoneRows], counts: { computers: computers.length, phones: phoneRows.length } };
}

// ---- the phone pairing window, opened by Add a phone on the computer

function grantOf(home) {
  const grant = home.grant;
  if (!grant?.enabled || home.now() >= Date.parse(grant.expiresAt)) return null;
  return grant;
}

function pairingState(home) {
  home.phonePairing ??= { until: null, requests: new Map(), phones: new Map(), asks: new Map() };
  return home.phonePairing;
}

export function pairingView(home) {
  const grant = grantOf(home), state = pairingState(home);
  const open = Boolean(grant && state.until && home.now() < state.until);
  return { open, until: open ? iso(state.until) : null, addresses: open ? (grant.addresses ?? []).map(item => `${item.origin}/phone`) : [] };
}

export function openPairing(home) {
  if (!grantOf(home)) fail(409, 'home_closed', 'Home access is not open.');
  pairingState(home).until = home.now() + ASK_MS;
  emit(home, 'pairing-opened');
  return pairingView(home);
}

export function closePairing(home) {
  const state = pairingState(home);
  state.until = null;
  for (const request of state.requests.values()) if (request.state === 'pending') settle(home, request, 'cancelled');
  emit(home, 'pairing-closed');
  return pairingView(home);
}

function settle(home, request, state) {
  request.state = state;
  request.settledAt = home.now();
}

function purge(home) {
  const state = pairingState(home), now = home.now();
  for (const [id, request] of state.requests) {
    if (request.state === 'pending' && now >= request.expiresAt) settle(home, request, 'expired');
    if (request.state !== 'pending' && now - (request.settledAt ?? now) > RETAIN_MS) state.requests.delete(id);
  }
  for (const [peer, item] of state.asks) if (now - item.since > ASK_MS) state.asks.delete(peer);
}

// What a browser says about itself, as the person would name the phone.
export function phoneIdentity(userAgent = '') {
  const agent = String(userAgent);
  const name = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Pixel \d*/.test(agent) ? 'Pixel' : /Android/.test(agent) ? 'Android phone' : 'Phone';
  const browser = /EdgA?\//.test(agent) ? 'Edge' : /Firefox|FxiOS/.test(agent) ? 'Firefox' : /CriOS|Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'Browser';
  return { name, browser };
}

// The phone asks, from the home network, while the pairing is open. A second ask from the same address replaces the first.
export function askPhone(home, { userAgent = '', peer = 'unknown' } = {}) {
  purge(home);
  const state = pairingState(home);
  if (!pairingView(home).open) fail(409, 'pairing_closed', 'Adding a phone is not open on the computer.');
  const tries = state.asks.get(peer) ?? { count: 0, since: home.now() };
  if (tries.count >= MAX_ASKS_PER_PEER) fail(429, 'pairing_busy', 'This phone asked too many times; it can ask again in 10 minutes.');
  state.asks.set(peer, { ...tries, count: tries.count + 1 });
  for (const request of state.requests.values()) if (request.state === 'pending' && request.peer === peer) settle(home, request, 'cancelled');
  if ([...state.requests.values()].filter(request => request.state === 'pending').length >= MAX_LIVE) fail(429, 'pairing_busy', 'Too many phones wait for an answer.');
  const id = randomBytes(12).toString('base64url'), poll = randomBytes(24).toString('base64url');
  const verification = String(randomInt(1000000)).padStart(6, '0');
  const binding = createHash('sha256').update(JSON.stringify(['onem1nd-phone-v1', id, verification, peer])).digest('hex').slice(0, 32);
  const request = { id, poll, verification, binding, peer, ...phoneIdentity(userAgent), state: 'pending', requestedAt: home.now(), expiresAt: Math.min(home.now() + ASK_MS, Date.parse(home.grant.expiresAt)),
    token: null, handed: false, settledAt: null };
  state.requests.set(id, request);
  emit(home, 'phone-asked');
  return { id, poll, verification, expiresAt: iso(request.expiresAt) };
}

function requestFor(home, id) {
  purge(home);
  const request = typeof id === 'string' ? pairingState(home).requests.get(id) : undefined;
  if (!request) fail(404, 'pairing_unknown', 'The phone request is not known.');
  return request;
}

// The phone that asked reads what became of its request; an approval hands it its access once.
export function pollPhone(home, { id, poll } = {}, peer = 'unknown') {
  const request = requestFor(home, id);
  if (typeof poll !== 'string' || !same(poll, request.poll) || request.peer !== peer) fail(401, 'pairing_refused', 'The phone request was refused.');
  const answer = { state: request.state === 'done' ? 'approved' : request.state, expiresAt: iso(request.expiresAt) };
  if (request.state === 'approved' && !request.handed) {
    request.handed = true; request.state = 'done';
    const phone = pairingState(home).phones.get(request.id);
    return { ...answer, state: 'approved', token: request.token, audience: 'phone', expiresAt: phone.expiresAt, capabilities: request.capabilities };
  }
  return answer;
}

export function cancelPhone(home, { id, poll } = {}, peer = 'unknown') {
  const request = requestFor(home, id);
  if (typeof poll !== 'string' || !same(poll, request.poll) || request.peer !== peer) fail(401, 'pairing_refused', 'The phone request was refused.');
  if (request.state === 'pending') { settle(home, request, 'cancelled'); emit(home, 'phone-cancelled'); }
  return { state: request.state, expiresAt: iso(request.expiresAt) };
}

// What the person of this computer sees: the phones that asked and wait, each with its code.
export function phoneRequests(home) {
  purge(home);
  return [...pairingState(home).requests.values()].filter(request => request.state === 'pending')
    .map(request => ({ id: request.id, name: request.name, browser: request.browser, address: request.peer, verification: request.verification, binding: request.binding,
      requestedAt: iso(request.requestedAt), expiresAt: iso(request.expiresAt) }))
    .sort((left, right) => left.requestedAt.localeCompare(right.requestedAt) || left.id.localeCompare(right.id));
}

// The phone requests as asks in the Overseer's conversation, beside the join requests of computers.
export function phoneAsks(requests = []) {
  return requests.map(request => ({ id: `phone:${request.id}`, kind: 'phone', shape: 'join', state: 'pending', unitId: 'root:overseer', machine: null, device: request.name, browser: request.browser,
    title: request.name, since: request.requestedAt, expiresAt: request.expiresAt, phoneRequestId: request.id, verification: request.verification, binding: request.binding,
    chatId: null, approvalId: null, taskId: null, messageId: null, blocking: true }));
}

export async function answerPhone(home, { id, decision, binding } = {}) {
  const request = requestFor(home, id);
  if (request.state === 'expired') fail(409, 'pairing_expired', 'The phone request expired.');
  if (request.state !== 'pending') fail(409, 'pairing_not_pending', 'The phone request is not waiting for an answer.');
  if (decision === 'decline') { settle(home, request, 'declined'); emit(home, 'phone-declined'); return { id: request.id, state: 'declined' }; }
  if (decision !== 'approve') fail(422, 'invalid_body', 'The answer is approve or decline.');
  if (typeof binding !== 'string' || !same(binding, request.binding)) fail(409, 'pairing_changed', 'The phone request changed since it was shown.');
  const grant = grantOf(home);
  if (!grant) fail(409, 'home_closed', 'Home access is not open.');
  const issued = home.credentials.issue({ audience: 'phone', expiresAt: grant.expiresAt });
  grant.tokens.add(issued.token);
  request.token = issued.token; request.capabilities = issued.capabilities;
  settle(home, request, 'approved');
  pairingState(home).phones.set(request.id, { id: request.id, name: request.name, browser: request.browser, pairedAt: iso(home.now()), expiresAt: grant.expiresAt, endedAt: null, token: issued.token });
  emit(home, 'phones-changed');
  return { id: request.id, state: 'approved', name: request.name, expiresAt: grant.expiresAt };
}

function connected(home, phone) {
  if (phone.endedAt || !phone.token) return false;
  try { return home.credentials.verify(phone.token).audience === 'phone'; } catch { return false; }
}

// The phones paired here, connected or not. A phone whose access ended (expired, closed, ended here) says when.
export function phoneRecords(home) {
  const now = home.now();
  return [...pairingState(home).phones.values()].map(phone => {
    const live = connected(home, phone);
    if (!live && !phone.endedAt) phone.endedAt = iso(Math.min(now, Date.parse(phone.expiresAt)));
    return { id: phone.id, name: phone.name, browser: phone.browser, pairedAt: phone.pairedAt, expiresAt: phone.expiresAt, endedAt: live ? null : phone.endedAt, connected: live };
  });
}

export function endPhone(home, id) {
  const phone = pairingState(home).phones.get(id);
  if (!phone) fail(404, 'device_not_found', 'The device is not in this M1ND.');
  if (phone.token) { home.credentials.revoke(phone.token); home.grant?.tokens?.delete(phone.token); }
  if (!phone.endedAt) phone.endedAt = iso(home.now());
  phone.token = null;
  emit(home, 'phones-changed');
  return phoneRecords(home).find(item => item.id === id);
}

// Putting a device out of this M1ND. A phone is put out by ending its access. A computer is put out by the host of the network, which
// makes a new network key and hands it, sealed, only to the computers that stay (engine/relan/rekey.mjs); `relan` is the network control
// of this service. The host itself is not put out: another computer takes over first.
export async function putOutDevice({ home, self, relan = null }, id) {
  if (id === self) fail(409, 'put_out_self', 'This device cannot put itself out; it can leave from Advanced.');
  if (home && pairingState(home).phones.has(id)) return { kind: 'phone', ...endPhone(home, id) };
  if (typeof relan !== 'function') fail(409, 'put_out_unavailable', 'This device is not part of a network, so there is no computer to put out.');
  let status;
  try { status = await relan({ action: 'put-out', machine: id }); }
  catch (error) {
    if (error?.code === 'relan_unavailable') fail(409, 'put_out_unavailable', 'This device is not part of a network, so there is no computer to put out.');
    // The removal holds and the computer is refused, but the new network key could not be written yet; it is retried (B21e security 4).
    if (['EPERM', 'EBUSY'].includes(error?.code)) fail(503, 'put_out_pending', 'The computer is put out, but the new network key could not be saved yet. It is retried; try again shortly.');
    throw error;
  }
  return { kind: 'computer', id, machine: id, state: 'out', rotation: status?.rotation ?? null };
}

// The machines of the view with the computers put out of the network marked: they no longer answer here, so their sessions show away.
export function markPutOut(machines = [], relan = null) {
  const out = new Set((relan?.out ?? []).map(item => item.machine));
  if (!out.size) return machines;
  return machines.map(machine => out.has(machine.id) ? { ...machine, answers: false, out: true } : machine);
}

function emit(home, reason) {
  try { home.bus?.emit({ name: 'ask.changed', data: { kind: 'phone', reason } }); } catch { /* the list is read again on the next view */ }
}

// ---- names given to devices on this computer

const labelsFile = context => path.join(context.paths.localDirectory, 'device-names.json');

export async function readDeviceLabels(context) {
  const bytes = await readBytes(context.store, labelsFile(context));
  if (!bytes) return {};
  try {
    const value = JSON.parse(bytes);
    if (value?.format !== LABELS_FORMAT || !value.names || typeof value.names !== 'object') return {};
    return Object.fromEntries(Object.entries(value.names).filter(([, name]) => typeof name === 'string' && name.length > 0 && name.length <= NAME_MAX));
  } catch { return {}; }
}

export async function renameDevice(context, id, input = {}) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(id)) fail(422, 'invalid_path', 'The device id is not valid.');
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => key !== 'name')) fail(422, 'invalid_body', 'A rename names only the new name.');
  const name = input.name === null ? null : typeof input.name === 'string' ? input.name.replace(/[\p{Cc}]/gu, '').trim() : undefined;
  if (name === undefined || name === '' || name?.length > NAME_MAX) fail(422, 'invalid_body', `A device name has 1 to ${NAME_MAX} characters.`);
  return withLocks(context.store, ['device-names'], async () => {
    const names = await readDeviceLabels(context);
    if (name === null) delete names[id]; else names[id] = name;
    await atomicWrite(context.store, labelsFile(context), Buffer.from(`${JSON.stringify({ format: LABELS_FORMAT, names }, null, 2)}\n`));
    return { id, name: name ?? id };
  });
}
