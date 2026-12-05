import { createHash, randomUUID } from 'node:crypto';
import { get as httpGet } from 'node:http';
import { connect, createServer } from 'node:net';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCredentialStore } from '../engine/service/security.mjs';
import { encodeQr, formatBits, matrixText, penalty, toSvg } from '../engine/service/qr.mjs';
import { closeHome, eligibleAddresses, openHome, pollHome } from '../engine/service/home.mjs';
import { advanceClock, dispose, makeCoreFixture } from './core-fixture.mjs';
import { pairPhone } from './phone-pairing.mjs';

const SAMPLE = 'http://192.168.1.23:43123/#home=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

test('forced mask 0 matches the primary reference digests', () => {
  const sample = matrixText(encodeQr(SAMPLE, { mask: 0 }).modules);
  const full = matrixText(encodeQr('x'.repeat(106), { mask: 0 }).modules);
  assert.equal(createHash('sha256').update(sample).digest('hex'), '83549c0a12eb68c8716657575309cb4255bb529bfd795aebb1570b256ec34549');
  assert.equal(createHash('sha256').update(full).digest('hex'), '28571cbdad17176449c375be5ff4484c96ab69a72384c1fbe30595e2a902a1f5');
  assert.throws(() => encodeQr('x'.repeat(107)), (error) => error.code === 'qr_too_large');
  const decoded = decodeSymbol(sample);
  assert.equal(decoded, SAMPLE);
  assert.equal(decodeSymbol(full), 'x'.repeat(106));
});

test('every mask keeps function cells, format bits and a quiet SVG', () => {
  for (let mask = 0; mask < 8; mask += 1) {
    const symbol = encodeQr('onem1nd', { mask });
    assert.equal(symbol.modules[3][3], true);
    assert.equal(symbol.modules[5][5], false);
    assert.equal(symbol.modules[30][30], true);
    assert.equal(symbol.modules[29][8], true);
    assert.equal(readFormat(symbol.modules).mask, mask);
    assert.equal(typeof penalty(symbol.modules), 'number');
  }
  const svg = toSvg(encodeQr('onem1nd', { mask: 0 }));
  assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="180" height="180"/);
  assert.match(svg, /<rect x="0" y="0" width="180" height="180" fill="#ffffff"\/>/);
  assert.equal(svg.includes('onem1nd'), false);
});

test('home grants expire exactly, revoke tokens and hand out no key, code or link', async (t) => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const credentials = createCredentialStore({ now: () => fixture.clock.now });
  const events = [];
  const closed = [];
  const context = {
    now: () => fixture.clock.now,
    credentials,
    bus: { emit(event) { events.push(event); } },
    interfaces: () => [{ name: 'Ethernet', address: '192.168.1.23', netmask: '255.255.255.0', internal: false }],
    schedule: (fn, delay) => ({ fn, delay, cleared: false }),
    listen: (address) => listenLoopback(address, closed),
  };
  const grant = await openHome(context, {});
  assert.equal(Date.parse(grant.expiresAt) - Date.parse(grant.openedAt), 43200000);
  assert.equal(grant.addresses[0].origin.startsWith('http://192.168.1.23:'), true);
  for (const field of ['key', 'shortCode', 'links', 'qrPayloads']) assert.equal(Object.hasOwn(grant, field), false, field);
  assert.equal(events[0].data.reason, 'opened');
  const phone = await pairPhone(context, { peer: '192.168.1.23' });
  assert.equal(phone.expiresAt, grant.expiresAt);
  const replacement = await openHome(context, {});
  await assert.rejects(async () => credentials.verify(phone.token), (error) => error.status === 401);
  const second = await pairPhone(context, { peer: '192.168.1.23' });
  assert.equal(second.expiresAt, replacement.expiresAt);
  advanceClock(fixture, 43200000);
  // The next read of home access after the twelfth hour closes it as expired.
  assert.equal((await pollHome(context)).enabled, false);
  await assert.rejects(() => pairPhone(context, { peer: '192.168.1.24' }), { code: 'home_closed' });
  await assert.rejects(async () => credentials.verify(second.token), { status: 401, code: 'invalid_session' });
  const homeEvents = events.filter(event => event.name === 'home.changed');
  assert.equal(homeEvents.at(-1).data.reason, 'expired');
  assert.equal(homeEvents.at(-1).data.home.enabled, false);
  const addresses = eligibleAddresses({
    beta: [{ address: '10.1.1.1', netmask: '255.0.0.0', family: 'IPv4', internal: false }],
    alpha: [{ address: '192.168.0.2', netmask: '255.255.255.0', family: 'IPv4', internal: false }, { address: '8.8.8.8', netmask: '255.255.255.0', family: 'IPv4', internal: false }, { address: 'fe80::1', netmask: 'ffff::', family: 'IPv6', internal: false }],
  });
  assert.deepEqual(addresses.map((item) => item.address), ['192.168.0.2', '10.1.1.1']);
  void closed;
});

test('a failed second bind leaves no listener and a lost interface closes the grant', async () => {
  const closed = [];
  let calls = 0;
  const context = {
    now: () => Date.parse('2026-10-10T12:00:00.000Z'),
    credentials: createCredentialStore({ now: () => Date.parse('2026-10-10T12:00:00.000Z') }),
    bus: { emit() {} },
    interfaces: () => [
      { name: 'a', address: '192.168.1.10', netmask: '255.255.255.0', internal: false },
      { name: 'b', address: '192.168.1.11', netmask: '255.255.255.0', internal: false },
    ],
    listen: async (address) => {
      calls += 1;
      if (calls === 2) throw new Error('bind failed');
      return { address: address.address, netmask: address.netmask, port: 41000, close: async () => { closed.push(address.address); } };
    },
  };
  await assert.rejects(() => openHome(context, { addresses: ['192.168.1.10', '192.168.1.11'] }), (error) => error.code === 'listener_unavailable');
  assert.deepEqual(closed, ['192.168.1.10']);
  assert.equal(context.grant, null);
  context.listen = (address) => listenLoopback(address, []);
  context.interfaces = () => [{ name: 'a', address: '192.168.1.10', netmask: '255.255.255.0', internal: false }];
  await openHome(context, { addresses: ['192.168.1.10'] });
  const token = (await pairPhone(context, { peer: '192.168.1.10' })).token;
  context.interfaces = () => [];
  await pollHome(context);
  assert.equal(context.grant, null);
  await assert.rejects(async () => context.credentials.verify(token), (error) => error.status === 401);
  context.interfaces = () => [
    { name: 'a', address: '192.168.1.10', netmask: '255.255.255.0', internal: false },
    { name: 'b', address: '192.168.1.11', netmask: '255.255.255.0', internal: false },
  ];
  await openHome(context, { addresses: ['192.168.1.10', '192.168.1.11'] });
  context.interfaces = () => [{ name: 'a', address: '192.168.1.10', netmask: '255.255.255.0', internal: false }];
  await pollHome(context);
  assert.equal(context.grant, null);
  await closeHome(context);
});

test('the home listener is the shared dispatcher', async (t) => {
  const addresses = eligibleAddresses();
  assert.ok(addresses.length > 0);
  let hits = 0;
  const now = Date.parse('2026-10-10T12:00:00.000Z');
  const context = {
    now: () => now,
    credentials: createCredentialStore({ now: () => now }),
    bus: { emit() {} },
    interfaces: () => addresses.map((item) => ({ ...item, internal: false })),
    serve(req, res) {
      hits += 1;
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('dispatcher');
    },
  };
  t.after(() => closeHome(context));
  const grant = await openHome(context, { addresses: [addresses[0].address] });
  const body = await new Promise((resolve, reject) => {
    const request = httpGet(`${grant.addresses[0].origin}/`, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    request.on('error', reject);
  });
  assert.equal(body, 'dispatcher');
  assert.equal(hits, 1);
  await closeHome(context);
});

test('home close ends an open phone stream before the request deadline', async (t) => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const available = eligibleAddresses();
  const address = available[0];
  assert.equal(typeof address?.address, 'string');
  const events = [];
  const context = {
    now: () => fixture.clock.now,
    bus: { emit(event) { events.push(event); } },
    interfaces: () => available,
    serve(_req, res) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      res.write('event: stream.ready\ndata: {}\n\n');
    },
  };
  t.after(() => closeHome(context));
  const grant = await openHome(context, { addresses: [address.address] });
  const stream = await openPhoneStream(grant.addresses[0].origin);
  const started = Date.now();
  const replaced = await openHome(context, { addresses: [address.address] });
  assert.equal(Date.now() - started < 2000, true);
  assert.equal(replaced.enabled, true);
  assert.equal(events.some((event) => event.data.reason === 'replaced'), true);
  await ended(stream);
  const next = await openPhoneStream(replaced.addresses[0].origin);
  const closing = Date.now();
  const status = await closeHome(context);
  assert.equal(Date.now() - closing < 2000, true);
  assert.equal(status.enabled, false);
  assert.deepEqual(status.addresses, []);
  assert.equal(events.at(-1).data.reason, 'closed');
  assert.equal(events.at(-1).data.home.enabled, false);
  await ended(next);
  const repeat = await closeHome(context);
  assert.equal(repeat.enabled, false);
  assert.equal(events.filter((event) => event.data.reason === 'closed').length, 1);
});

function ended(socket) {
  if (socket.destroyed) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('phone stream stayed open')), 1000);
    socket.once('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function openPhoneStream(link) {
  const url = new URL(link);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname);
    socket.on('error', () => {});
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('phone stream timed out'));
    }, 2000);
    socket.on('connect', () => {
      socket.write(`GET /api/v1/events HTTP/1.1\r\nHost: ${url.host}\r\nConnection: keep-alive\r\n\r\n`);
    });
    socket.on('data', (chunk) => {
      if (!String(chunk).includes('stream.ready')) return;
      clearTimeout(timer);
      resolve(socket);
    });
  });
}

function listenLoopback(address, closed) {
  const server = createServer((socket) => socket.destroy());
  return new Promise((resolve, reject) => {
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        address: address.address,
        netmask: address.netmask,
        port: server.address().port,
        close: () => new Promise((done) => {
          closed.push(address.address);
          server.close(() => done());
        }),
      });
    });
  });
}

function decodeSymbol(text) {
  const modules = text.split('\n').map((line) => [...line].map((cell) => cell === '1'));
  const { mask } = readFormat(modules);
  const cells = writableCells();
  const bits = cells.map(([x, y]) => {
    const masked = modules[y][x];
    return MASKS[mask](x, y) ? !masked : masked;
  });
  const words = [];
  for (let index = 0; index < 134 * 8; index += 8) {
    let word = 0;
    for (let shift = 0; shift < 8; shift += 1) word = (word << 1) | (bits[index + shift] ? 1 : 0);
    words.push(word);
  }
  const data = words.slice(0, 108);
  assert.deepEqual(remainder(data), words.slice(108));
  const payload = [];
  for (let index = 4; index < 12; index += 1) payload.push(bits[index]);
  let length = 0;
  for (const bit of payload) length = (length << 1) | (bit ? 1 : 0);
  const bytes = [];
  for (let index = 0; index < length; index += 1) {
    let value = 0;
    for (let shift = 0; shift < 8; shift += 1) value = (value << 1) | (bits[12 + index * 8 + shift] ? 1 : 0);
    bytes.push(value);
  }
  return Buffer.from(bytes).toString('utf8');
}

function readFormat(modules) {
  let bits = 0;
  for (let index = 0; index < 15; index += 1) {
    const [x, y] = index <= 5 ? [8, index] : index === 6 ? [8, 7] : index === 7 ? [8, 8] : index === 8 ? [7, 8] : [14 - index, 8];
    if (modules[y][x]) bits |= 1 << index;
  }
  const unmasked = bits ^ 0x5412;
  return { mask: (unmasked >> 10) & 7, bits };
}

function writableCells() {
  const isFunction = Array.from({ length: 37 }, () => Array(37).fill(false));
  const mark = (x, y) => { if (x >= 0 && y >= 0 && x < 37 && y < 37) isFunction[y][x] = true; };
  for (const [cx, cy] of [[3, 3], [33, 3], [3, 33]]) {
    for (let dy = -4; dy <= 4; dy += 1) for (let dx = -4; dx <= 4; dx += 1) mark(cx + dx, cy + dy);
  }
  for (let index = 0; index < 37; index += 1) {
    mark(index, 6);
    mark(6, index);
  }
  for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) mark(30 + dx, 30 + dy);
  for (let index = 0; index < 15; index += 1) {
    const [x, y] = index <= 5 ? [8, index] : index === 6 ? [8, 7] : index === 7 ? [8, 8] : index === 8 ? [7, 8] : [14 - index, 8];
    mark(x, y);
    mark(index <= 7 ? 36 - index : 8, index <= 7 ? 8 : 22 + index);
  }
  mark(8, 29);
  const cells = [];
  let x = 36;
  while (x > 0) {
    if (x === 6) x = 5;
    const upward = ((x + 1) & 2) === 0;
    for (let row = 0; row < 37; row += 1) {
      const y = upward ? 36 - row : row;
      for (const column of [x, x - 1]) if (!isFunction[y][column]) cells.push([column, y]);
    }
    x -= 2;
  }
  return cells;
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x, y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function remainder(data) {
  const multiply = (a, b) => {
    let result = 0;
    for (let i = 0; i < 8; i += 1) {
      if (b & 1) result ^= a;
      b >>>= 1;
      a <<= 1;
      if (a & 0x100) a ^= 0x11d;
    }
    return result;
  };
  let generator = [1];
  let root = 1;
  for (let degree = 0; degree < 26; degree += 1) {
    const next = Array(generator.length + 1).fill(0);
    generator.forEach((coefficient, i) => {
      next[i] ^= coefficient;
      next[i + 1] ^= multiply(coefficient, root);
    });
    generator = next;
    root = multiply(root, 2);
  }
  const work = [...data, ...Array(26).fill(0)];
  for (let i = 0; i < 108; i += 1) {
    const factor = work[i];
    for (let j = 0; j < generator.length; j += 1) work[i + j] ^= multiply(factor, generator[j]);
  }
  return work.slice(108);
}

void randomUUID;
void formatBits;
