import assert from 'node:assert/strict';
import test from 'node:test';
import { createEventBus } from '../engine/service/events.mjs';
import { openHome } from '../engine/service/home.mjs';
import { createCredentialStore } from '../engine/service/security.mjs';

// B21e: devices and the phone, from the service (board row 15). One Devices list holds the computers of this M1ND and the phones
// paired to it, the host and this computer marked. A phone pairs the way a computer joins: it asks, both screens show one code,
// and the person approves it on the computer. No port is opened: the home listener is a stub that binds nothing.
const devices = () => import('../engine/service/devices.mjs');
const T0 = Date.parse('2026-11-13T09:30:00.000Z');
const at = minutes => new Date(T0 + minutes * 60000).toISOString();

function homeContext(clock = { now: T0 }) {
  const credentials = createCredentialStore({ now: () => clock.now });
  const events = [];
  return {
    clock, events, grant: null, credentials, now: () => clock.now,
    bus: { emit: frame => events.push(frame) },
    interfaces: () => [{ name: 'Ethernet', address: '10.0.0.8', netmask: '255.255.255.0', internal: false }],
    listen: async address => ({ address: address.address, netmask: address.netmask, port: 4210, close: async () => {} }),
  };
}

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const PIXEL = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

test('the devices list: one computer alone is the host and this computer', async () => {
  const { devicesView } = await devices();
  const view = devicesView({ self: 'DESKTOP', machines: [], relan: null, phones: [], sessions: [{ id: 's1', machine: 'DESKTOP', state: 'running' }], now: T0 });
  assert.equal(view.host, 'DESKTOP');
  assert.deepEqual(view.counts, { computers: 1, phones: 0 });
  assert.deepEqual(view.items.map(item => [item.kind, item.id, item.host, item.self, item.state, item.sessions]), [['computer', 'DESKTOP', true, true, 'online', 1]]);
});

test('the devices list: some and many, with the host from the network, offline and ended devices, and names given', async () => {
  const { devicesView } = await devices();
  const relan = { paired: true, machine: 'DESKTOP', hosting: true, host: 'DESKTOP', members: [{ machine: 'LAPTOP', seenAt: at(-1) }, { machine: 'OFFICE', seenAt: at(0) }] };
  const machines = [{ id: 'DESKTOP', answers: true, heartbeatAt: at(0) }, { id: 'LAPTOP', answers: true, heartbeatAt: at(0) }, { id: 'OFFICE', answers: true, heartbeatAt: at(0) },
    { id: 'STUDIO', answers: false, heartbeatAt: at(-50) }];
  const sessions = [['DESKTOP', 'running'], ['DESKTOP', 'running'], ['DESKTOP', 'running'], ['LAPTOP', 'running'], ['LAPTOP', 'registered'], ['STUDIO', 'stopped'], ['STUDIO', 'stopped']]
    .map(([machine, state], index) => ({ id: `s${index}`, machine, state }));
  const phones = [{ id: 'p1', name: 'iPhone', browser: 'Safari', pairedAt: at(-20), expiresAt: at(700), endedAt: null, connected: true },
    { id: 'p2', name: 'Pixel', browser: 'Chrome', pairedAt: at(-900), expiresAt: at(-135), endedAt: at(-135), connected: false }];
  const view = devicesView({ self: 'DESKTOP', machines, relan, phones, sessions, joined: { LAPTOP: at(-2 * 1440), OFFICE: at(-10 * 1440), STUDIO: at(-2 * 1440) }, labels: { p1: 'iPhone' }, now: T0 });
  assert.deepEqual(view.counts, { computers: 4, phones: 2 });
  assert.deepEqual(view.items.map(item => item.id), ['DESKTOP', 'LAPTOP', 'OFFICE', 'STUDIO', 'p1', 'p2'], 'this computer first, the others by name, then the phones');
  const by = Object.fromEntries(view.items.map(item => [item.id, item]));
  assert.equal(by.DESKTOP.host && by.DESKTOP.self, true);
  assert.deepEqual([by.LAPTOP.state, by.LAPTOP.sessions, by.LAPTOP.joinedAt], ['online', 2, at(-2 * 1440)]);
  assert.deepEqual([by.STUDIO.state, by.STUDIO.lastSeen, by.STUDIO.sessions, by.STUDIO.stopped], ['offline', at(-50), 0, 2]);
  assert.deepEqual([by.p1.kind, by.p1.state, by.p1.accessUntil, by.p1.browser], ['phone', 'connected', at(700), 'Safari']);
  assert.deepEqual([by.p2.state, by.p2.endedAt], ['ended', at(-135)]);
  // LAPTOP took over as host: DESKTOP is still this computer, and it can host again.
  const taken = devicesView({ self: 'DESKTOP', machines, relan: { ...relan, hosting: false, host: 'LAPTOP' }, phones: [], sessions, now: T0 });
  assert.equal(taken.host, 'LAPTOP');
  assert.deepEqual(taken.items.filter(item => item.host).map(item => item.id), ['LAPTOP']);
  // A name given in the list is shown instead of the machine's own; the machine keeps its identity.
  const named = devicesView({ self: 'DESKTOP', machines, relan, phones: [], sessions, labels: { OFFICE: 'Office tower' }, now: T0 });
  assert.deepEqual([named.items.find(item => item.id === 'OFFICE').name, named.items.find(item => item.id === 'OFFICE').machine], ['Office tower', 'OFFICE']);
});

test('a phone asks to connect: both screens show one code, the computer approves it, and the phone receives its access once', async () => {
  const { askPhone, closePairing, openPairing, pairingView, phoneRecords, phoneRequests, pollPhone, answerPhone } = await devices();
  const home = homeContext();
  await assert.rejects(Promise.resolve().then(() => askPhone(home, { userAgent: IPHONE, peer: '10.0.0.21' })), { code: 'pairing_closed' }, 'nothing asks before the person opens Add a phone');
  await openHome(home, {});
  const opened = openPairing(home);
  assert.deepEqual(opened, pairingView(home));
  assert.equal(opened.open, true);
  assert.equal(opened.until, at(10), 'the pairing stays open ten minutes');
  assert.deepEqual(opened.addresses, ['http://10.0.0.8:4210/phone']);
  const asked = askPhone(home, { userAgent: IPHONE, peer: '10.0.0.21' });
  assert.match(asked.verification, /^\d{6}$/);
  assert.equal(asked.expiresAt, at(10));
  const [pending] = phoneRequests(home);
  assert.deepEqual([pending.id, pending.name, pending.browser, pending.verification, pending.address], [asked.id, 'iPhone', 'Safari', asked.verification, '10.0.0.21'], 'the computer shows the same code');
  assert.equal(Object.hasOwn(pending, 'poll'), false, 'the poll secret stays with the phone');
  assert.deepEqual(pollPhone(home, { id: asked.id, poll: asked.poll }, '10.0.0.21').state, 'pending');
  assert.throws(() => pollPhone(home, { id: asked.id, poll: 'x'.repeat(32) }, '10.0.0.21'), { code: 'pairing_refused' }, 'only the phone that asked reads its answer');
  await assert.rejects(answerPhone(home, { id: asked.id, decision: 'approve', binding: '0'.repeat(32) }), { code: 'pairing_changed' }, 'an approval names the code the person saw');
  const approved = await answerPhone(home, { id: asked.id, decision: 'approve', binding: pending.binding });
  assert.equal(approved.state, 'approved');
  const access = pollPhone(home, { id: asked.id, poll: asked.poll }, '10.0.0.21');
  assert.equal(access.state, 'approved');
  assert.equal(access.audience, 'phone');
  assert.equal(home.credentials.verify(access.token).audience, 'phone');
  assert.equal(access.expiresAt, home.grant.expiresAt, 'access lasts while home access is open (12 hours)');
  assert.equal(pollPhone(home, { id: asked.id, poll: asked.poll }, '10.0.0.21').token, undefined, 'the access is handed over once');
  assert.deepEqual(phoneRequests(home), []);
  const [phone] = phoneRecords(home);
  assert.deepEqual([phone.name, phone.browser, phone.connected, phone.expiresAt], ['iPhone', 'Safari', true, home.grant.expiresAt]);
  closePairing(home);
  assert.equal(pairingView(home).open, false);
  assert.throws(() => askPhone(home, { userAgent: PIXEL, peer: '10.0.0.22' }), { code: 'pairing_closed' }, 'Cancel closes the pairing, not the phones already in');
  assert.equal(home.credentials.verify(access.token).audience, 'phone');
});

test('a phone request declined, expired or repeated releases nothing; Revoke takes a phone out', async () => {
  const { askPhone, endPhone, openPairing, phoneRecords, phoneRequests, pollPhone, answerPhone, phoneAsks } = await devices();
  const home = homeContext();
  await openHome(home, {});
  openPairing(home);
  const first = askPhone(home, { userAgent: PIXEL, peer: '10.0.0.22' });
  const again = askPhone(home, { userAgent: PIXEL, peer: '10.0.0.22' });
  assert.equal(pollPhone(home, { id: first.id, poll: first.poll }, '10.0.0.22').state, 'cancelled', 'a second ask from the same phone replaces the first');
  assert.deepEqual(phoneRequests(home).map(item => item.id), [again.id]);
  const asks = phoneAsks(phoneRequests(home));
  assert.deepEqual([asks[0].kind, asks[0].shape, asks[0].unitId, asks[0].verification, asks[0].device], ['phone', 'join', 'root:overseer', again.verification, 'Pixel'], 'the request waits as an ask in the Overseer conversation');
  await answerPhone(home, { id: again.id, decision: 'decline' });
  assert.deepEqual(pollPhone(home, { id: again.id, poll: again.poll }, '10.0.0.22'), { state: 'declined', expiresAt: again.expiresAt });
  const late = askPhone(home, { userAgent: IPHONE, peer: '10.0.0.23' });
  home.clock.now += 11 * 60000;
  assert.equal(pollPhone(home, { id: late.id, poll: late.poll }, '10.0.0.23').state, 'expired');
  await assert.rejects(answerPhone(home, { id: late.id, decision: 'approve', binding: 'x' }), { code: 'pairing_expired' });
  // Four requests at most wait at a time.
  openPairing(home);
  for (const peer of ['10.0.0.31', '10.0.0.32', '10.0.0.33', '10.0.0.34']) askPhone(home, { userAgent: IPHONE, peer });
  assert.throws(() => askPhone(home, { userAgent: IPHONE, peer: '10.0.0.35' }), { code: 'pairing_busy' });
  const [one] = phoneRequests(home);
  await answerPhone(home, { id: one.id, decision: 'approve', binding: one.binding });
  const token = home.credentials ? phoneRecords(home)[0].token : null;
  assert.equal(token, undefined, 'the list never carries a token');
  const [phone] = phoneRecords(home);
  const ended = endPhone(home, phone.id);
  assert.equal(ended.connected, false);
  assert.equal(ended.endedAt, at(11));
  assert.deepEqual(phoneRecords(home).map(item => [item.id, item.connected, item.endedAt]), [[phone.id, false, at(11)]], 'an ended phone stays listed, with when it ended');
  assert.throws(() => endPhone(home, 'missing'), { code: 'device_not_found' });
});

test('a computer is put out through the network, which changes its key; a phone is put out by ending its access', async () => {
  const { putOutDevice, openPairing, askPhone, phoneRequests, answerPhone, phoneRecords } = await devices();
  const home = homeContext();
  // Without a network there is no computer to put out.
  await assert.rejects(putOutDevice({ home, self: 'DESKTOP' }, 'STUDIO'), { status: 409, code: 'put_out_unavailable' });
  // With one, the network control of the service puts it out, and its refusals (the host, not the host) reach the person as they are.
  const asked = [];
  const relan = async input => { asked.push(input); if (input.machine === 'LAPTOP') throw Object.assign(new Error('host'), { status: 409, code: 'put_out_host' }); return { rotation: 1, out: [{ machine: input.machine, at: at(0) }] }; };
  assert.deepEqual(await putOutDevice({ home, self: 'DESKTOP', relan }, 'STUDIO'), { kind: 'computer', id: 'STUDIO', machine: 'STUDIO', state: 'out', rotation: 1 });
  assert.deepEqual(asked, [{ action: 'put-out', machine: 'STUDIO' }]);
  await assert.rejects(putOutDevice({ home, self: 'DESKTOP', relan }, 'LAPTOP'), { status: 409, code: 'put_out_host' });
  await assert.rejects(putOutDevice({ home, self: 'DESKTOP' }, 'DESKTOP'), { status: 409, code: 'put_out_self' });
  await openHome(home, {});
  openPairing(home);
  askPhone(home, { userAgent: IPHONE, peer: '10.0.0.21' });
  const [request] = phoneRequests(home);
  await answerPhone(home, { id: request.id, decision: 'approve', binding: request.binding });
  const [phone] = phoneRecords(home);
  const result = await putOutDevice({ home, self: 'DESKTOP' }, phone.id);
  assert.deepEqual([result.kind, result.connected], ['phone', false]);
});

test('a computer put out leaves the devices list, and its sessions show away at once', async () => {
  const { devicesView, markPutOut } = await devices();
  const relan = { paired: true, machine: 'DESKTOP', hosting: true, host: 'DESKTOP', members: [{ machine: 'LAPTOP', seenAt: at(0) }], out: [{ machine: 'STUDIO', at: at(-1) }] };
  const machines = [{ id: 'DESKTOP', answers: true, heartbeatAt: at(0) }, { id: 'LAPTOP', answers: true, heartbeatAt: at(0) }, { id: 'STUDIO', answers: true, heartbeatAt: at(0) }];
  const view = devicesView({ self: 'DESKTOP', machines, relan, phones: [], sessions: [{ id: 's1', machine: 'STUDIO', state: 'running' }], now: T0 });
  assert.deepEqual(view.items.map(item => item.id), ['DESKTOP', 'LAPTOP'], 'STUDIO is no longer a device of this M1ND');
  const marked = markPutOut(machines, relan);
  assert.deepEqual(marked.map(item => [item.id, item.answers, item.out === true]), [['DESKTOP', true, false], ['LAPTOP', true, false], ['STUDIO', false, true]]);
  assert.equal(markPutOut(machines, { out: [] }), machines, 'nothing changes while nobody is out');
});

test('names given to devices are kept on this computer', async t => {
  const { readDeviceLabels, renameDevice } = await devices();
  const { makeCoreFixture, dispose } = await import('./core-fixture.mjs');
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, bus: createEventBus({ now: () => fixture.clock.now }) };
  assert.deepEqual(await readDeviceLabels(context), {});
  await renameDevice(context, 'OFFICE', { name: 'Office tower' });
  assert.deepEqual(await readDeviceLabels(context), { OFFICE: 'Office tower' });
  await assert.rejects(renameDevice(context, 'OFFICE', { name: '' }), { code: 'invalid_body' });
  await renameDevice(context, 'OFFICE', { name: null });
  assert.deepEqual(await readDeviceLabels(context), {}, 'an empty name gives the machine its own name back');
});

// Through the service: Add a phone opens home access on a stub listener (no port), the phone's ask waits as an ask in the
// Overseer's conversation with its code, the approval names the code's binding and writes the record of the answer.
test('through the service: Add a phone, the phone ask in the asks list, the approval and its record, the phone in the list', async t => {
  const { request } = await import('node:http');
  const { randomUUID } = await import('node:crypto');
  const { composeCore } = await import('../engine/service/service.mjs');
  const { makeCoreFixture, dispose } = await import('./core-fixture.mjs');
  const { askPhone } = await devices();
  const fixture = await makeCoreFixture();
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [],
    interfaces: () => [{ name: 'Ethernet', address: '10.0.0.8', netmask: '255.255.255.0', internal: false }],
    listen: async address => ({ address: address.address, netmask: address.netmask, port: 4210, close: async () => {} }) });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const port = core.http.port;
  const call = (method, target, { token = null, body } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = request({ host: '127.0.0.1', agent: false, port, method, path: target, headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const raw = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null }); });
    });
    req.on('error', reject); req.end(payload ?? undefined);
  });
  const local = await call('POST', '/api/v1/auth/local', { token: core.bootstrap.secret, body: { embedded: false, hostOrigin: null, look: null, language: null } });
  const token = local.json.data.token;
  const opened = await call('POST', '/api/v1/devices/pairing', { token, body: { open: true } });
  assert.equal(opened.status, 200);
  assert.deepEqual([opened.json.data.open, opened.json.data.addresses], [true, ['http://10.0.0.8:4210/phone']]);
  const asked = askPhone(core.http.home, { userAgent: IPHONE, peer: '10.0.0.21' });
  const asks = (await call('GET', '/api/v1/asks', { token })).json.data;
  const ask = asks.items.find(item => item.kind === 'phone');
  assert.deepEqual([ask.unitId, ask.device, ask.verification], ['root:overseer', 'iPhone', asked.verification], 'the computer shows the code the phone shows');
  assert.equal((await call('POST', `/api/v1/devices/phone-requests/${ask.phoneRequestId}/answer`, { token, body: { decision: 'approve', binding: 'f'.repeat(32) } })).status, 409);
  const approved = await call('POST', `/api/v1/devices/phone-requests/${ask.phoneRequestId}/answer`, { token, body: { decision: 'approve', binding: ask.binding } });
  assert.equal(approved.status, 200);
  const records = await call('GET', '/api/v1/ask-records?unitId=root%3Aoverseer', { token });
  assert.ok(JSON.stringify(records.json).includes('iPhone asks to connect'), 'the answer is recorded like every ask: ' + JSON.stringify(records.json).slice(0, 300));
  const listed = (await call('GET', '/api/v1/devices', { token })).json.data;
  assert.deepEqual(listed.items.filter(item => item.kind === 'phone').map(item => [item.name, item.state, item.browser]), [['iPhone', 'connected', 'Safari']]);
  assert.deepEqual(listed.counts, { computers: 1, phones: 1 });
  assert.equal((await call('GET', '/api/v1/asks', { token })).json.data.items.some(item => item.kind === 'phone'), false, 'an answered request no longer waits');
  // A paired phone stops and resumes a session (board frames 15.26 and 15.27); a first prompt or a task is still given on the computer.
  const phone = core.credentials.issue({ audience: 'phone', expiresAt: new Date(fixture.clock.now + 3600000).toISOString() });
  assert.equal((await call('POST', '/api/v1/sessions/00000000-0000-4000-8000-000000000000/stop', { token: phone.token, body: {} })).json.error.code !== 'phone_read_only', true, 'the phone may stop a session');
  const started = await call('POST', '/api/v1/units/root:overseer/session', { token: phone.token, body: { prompt: 'Go on' } });
  assert.deepEqual([started.status, started.json.error.code], [403, 'phone_read_only']);
});

// B21e second correction, item 1: Add a device, A phone is the one way to pair a phone. The old 12-hour grant the bar's phone panel
// opened (POST /settings/home-network, which handed out a key for a link and a six-character code) is not a route any more; Add a
// phone opens home access by itself and shows only the address of the phone's ask.
test('one way to pair a phone: the old 12-hour grant is not a route, and Add a phone hands out no key or code', async t => {
  const { request } = await import('node:http');
  const { randomUUID } = await import('node:crypto');
  const { composeCore } = await import('../engine/service/service.mjs');
  const { makeCoreFixture, dispose } = await import('./core-fixture.mjs');
  const fixture = await makeCoreFixture();
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [],
    interfaces: () => [{ name: 'Ethernet', address: '10.0.0.8', netmask: '255.255.255.0', internal: false }],
    listen: async address => ({ address: address.address, netmask: address.netmask, port: 4210, close: async () => {} }) });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const port = core.http.port;
  const call = (method, target, { token = null, body } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = request({ host: '127.0.0.1', agent: false, port, method, path: target, headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const raw = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null }); });
    });
    req.on('error', reject); req.end(payload ?? undefined);
  });
  const token = (await call('POST', '/api/v1/auth/local', { token: core.bootstrap.secret, body: { embedded: false, hostOrigin: null, look: null, language: null } })).json.data.token;
  const grant = await call('POST', '/api/v1/settings/home-network', { token, body: { enabled: true } });
  assert.deepEqual([grant.status, grant.json?.error?.code], [404, 'not_found'], 'the old grant is not opened: ' + JSON.stringify(grant.json).slice(0, 200));
  assert.equal(core.http.home.grant ?? null, null, 'no home access was opened');
  const opened = await call('POST', '/api/v1/devices/pairing', { token, body: { open: true } });
  assert.equal(opened.status, 200);
  assert.deepEqual(Object.keys(opened.json.data).sort(), ['addresses', 'open', 'until']);
  assert.deepEqual(opened.json.data.addresses, ['http://10.0.0.8:4210/phone']);
  const settings = (await call('GET', '/api/v1/settings', { token })).json.data;
  for (const field of ['key', 'shortCode', 'links', 'qrPayloads']) assert.equal(Object.hasOwn(settings.home ?? {}, field), false, `Settings hands out no ${field}`);
});

// B21e third correction, item 1: the phone signs in only through the approved pairing. The old exchange of a key in a link or a
// typed code (POST /auth/home) is not a route; the pairing hands the phone its access, and with it the phone stops and resumes.
test('the phone signs in only through the approved pairing: the old key or code exchange is not a route', async t => {
  const { request } = await import('node:http');
  const { randomUUID } = await import('node:crypto');
  const { composeCore } = await import('../engine/service/service.mjs');
  const { makeCoreFixture, dispose } = await import('./core-fixture.mjs');
  const { askPhone, pollPhone } = await devices();
  const fixture = await makeCoreFixture();
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [],
    interfaces: () => [{ name: 'Ethernet', address: '10.0.0.8', netmask: '255.255.255.0', internal: false }],
    listen: async address => ({ address: address.address, netmask: address.netmask, port: 4210, close: async () => {} }) });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const port = core.http.port;
  const call = (method, target, { token = null, body } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = request({ host: '127.0.0.1', agent: false, port, method, path: target, headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`,
      ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method === 'GET' ? {} : { 'idempotency-key': randomUUID() }) } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const raw = Buffer.concat(chunks).toString('utf8'); resolve({ status: res.statusCode, json: raw ? JSON.parse(raw) : null }); });
    });
    req.on('error', reject); req.end(payload ?? undefined);
  });
  const token = (await call('POST', '/api/v1/auth/local', { token: core.bootstrap.secret, body: { embedded: false, hostOrigin: null, look: null, language: null } })).json.data.token;
  assert.equal((await call('POST', '/api/v1/devices/pairing', { token, body: { open: true } })).status, 200);
  for (const body of [{ key: 'k'.repeat(43) }, { code: 'ABCDEF' }]) {
    const old = await call('POST', '/api/v1/auth/home', { body });
    assert.deepEqual([old.status, old.json?.error?.code], [404, 'not_found'], 'the old exchange is not a route: ' + JSON.stringify(old.json).slice(0, 200));
  }
  for (const gone of ['key', 'code', 'pairing']) assert.equal(Object.hasOwn(core.http.home.grant, gone), false, `home access keeps no ${gone} for an exchange`);
  // The approved pairing: the phone asks, the person approves it on the computer beside the same code, the phone receives its access.
  const asked = askPhone(core.http.home, { userAgent: IPHONE, peer: '10.0.0.21' });
  const ask = (await call('GET', '/api/v1/asks', { token })).json.data.items.find(item => item.kind === 'phone');
  assert.equal(ask.verification, asked.verification);
  assert.equal((await call('POST', `/api/v1/devices/phone-requests/${ask.phoneRequestId}/answer`, { token, body: { decision: 'approve', binding: ask.binding } })).status, 200);
  const access = pollPhone(core.http.home, { id: asked.id, poll: asked.poll }, '10.0.0.21');
  assert.deepEqual([access.state, access.audience], ['approved', 'phone']);
  // With that access the phone stops a session and resumes one (board frames 15.26 and 15.27); a first prompt stays on the computer.
  const stopped = await call('POST', '/api/v1/sessions/00000000-0000-4000-8000-000000000000/stop', { token: access.token, body: {} });
  assert.equal([401, 403].includes(stopped.status), false, 'the paired phone may stop a session: ' + JSON.stringify(stopped.json).slice(0, 200));
  const resumed = await call('POST', '/api/v1/units/root:overseer/session', { token: access.token, body: {} });
  assert.equal([401, 403].includes(resumed.status), false, 'the paired phone may resume a session: ' + JSON.stringify(resumed.json).slice(0, 200));
  const prompted = await call('POST', '/api/v1/units/root:overseer/session', { token: access.token, body: { prompt: 'Go on' } });
  assert.deepEqual([prompted.status, prompted.json.error.code], [403, 'phone_read_only']);
});
