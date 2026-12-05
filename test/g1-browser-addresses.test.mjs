// Package G1 (QA round 2, slice C, findings 1 and 5): the hidden browser classifies every IPv6 form by the address it reaches, on the
// typed address, every request the page makes and the proxy's connection alike; and its console drops the query of every address
// with an authority. Loopback only: no private host is contacted, a refusal happens before any connection. No browser is started.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import test from 'node:test';
import { AgentBrowser, addressKind, checkAddress, withoutQuery } from '../engine/service/agent-browser.mjs';
import { connectTarget, startProxy } from '../engine/service/browser-proxy.mjs';

const CRLF = String.fromCharCode(13, 10);

test('every IPv6 form takes the kind of the address it reaches', () => {
  const table = {
    // Mapped (::ffff:a.b.c.d), in the hex form the URL parser and Edge write, and in the dotted form.
    '::ffff:c0a8:101': 'private', '::ffff:a00:1': 'private', '::ffff:192.168.1.1': 'private', '::FFFF:C0A8:0101': 'private', '0:0:0:0:0:ffff:c0a8:101': 'private',
    '::ffff:7f00:1': 'loopback', '::ffff:808:808': 'public', '::ffff:8.8.8.8': 'public', '::ffff:a9fe:a9fe': 'private', '::ffff:0:0': 'private',
    // Compatible (::a.b.c.d).
    '::c0a8:101': 'private', '::192.168.1.1': 'private', '::a00:1': 'private', '::808:808': 'public', '::7f00:1': 'loopback',
    // Translated and NAT64: public only when the IPv4 address is.
    '::ffff:0:c0a8:101': 'private', '::ffff:0:808:808': 'public', '64:ff9b::c0a8:101': 'private', '64:ff9b::192.168.1.1': 'private', '64:ff9b::7f00:1': 'private',
    '64:ff9b::808:808': 'public', '64:ff9b:1::808:808': 'private',
    // 6to4 carries the IPv4 address in its second and third groups.
    '2002:c0a8:101::1': 'private', '2002:808:808::1': 'public',
    // Unspecified, loopback, unique-local, link-local, site-local, multicast.
    '::': 'private', '::1': 'loopback', '0:0:0:0:0:0:0:1': 'loopback', 'fc00::1': 'private', 'fd12:3456::1': 'private', 'fe80::1': 'private', 'fe80::1%12': 'private',
    'febf::1': 'private', 'fec0::1': 'private', 'feff::1': 'private', 'ff02::1': 'private', 'ff0e::1': 'private',
    // Global unicast stays public.
    '2001:4860:4860::8888': 'public', '2606:4700::1111': 'public',
  };
  assert.deepEqual(Object.fromEntries(Object.keys(table).map(address => [address, addressKind(address)])), table);
});

test('the typed address and every request of the page meet the same rule', async () => {
  const resolve = async host => ({ 'mapped.test': [{ address: '::ffff:c0a8:101' }], 'nat.test': [{ address: '64:ff9b::a00:1' }], 'site.test': [{ address: 'fec0::5' }],
    'public6.test': [{ address: '2606:4700::1111' }] })[host] ?? [{ address: '93.184.216.34' }];
  const check = address => checkAddress(address, { resolve });
  for (const refused of ['http://[::ffff:192.168.1.1]/', 'http://[::ffff:c0a8:101]/', 'https://[::ffff:a00:1]:8443/x', 'http://[::c0a8:101]/', 'http://[fec0::1]/',
    'http://[64:ff9b::c0a8:101]/', 'http://[2002:c0a8:101::1]/', 'http://[::]/', 'http://[ff02::1]/', 'http://mapped.test/', 'http://nat.test/', 'http://site.test/']) {
    await assert.rejects(() => check(refused), { code: 'address_refused' }, refused);
  }
  for (const open of ['http://[::ffff:7f00:1]:3000/', 'http://[::1]:3000/', 'http://[::ffff:808:808]/', 'http://[64:ff9b::808:808]/', 'http://[2001:4860:4860::8888]/', 'http://public6.test/']) {
    assert.equal(typeof await check(open), 'string', open);
  }
  // The request filter of a page is the same check: a paused request to a mapped private address is failed, one to a public address goes on.
  const sent = [], handlers = new Map();
  const connection = { send: async (method, params) => { sent.push({ method, params }); return {}; }, on: (session, method, handler) => handlers.set(method, handler) };
  const browser = new AgentBrowser({ child: null, profile: null, connection, port: 0, check });
  browser.sessionId = 'page';
  await browser.prepare({ width: 800, height: 600 });
  handlers.get('Fetch.requestPaused')({ requestId: 'r1', request: { url: 'http://[::ffff:c0a8:101]/img.png' } });
  handlers.get('Fetch.requestPaused')({ requestId: 'r2', request: { url: 'http://[::ffff:808:808]/img.png' } });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(sent.filter(item => item.method.startsWith('Fetch.') && item.method !== 'Fetch.enable').map(item => [item.method, item.params.requestId]).sort(),
    [['Fetch.continueRequest', 'r2'], ['Fetch.failRequest', 'r1']]);
});

test('the proxy refuses a mapped, compatible or site-local private address before it connects, and reaches mapped loopback', async t => {
  // A guard for a proxy that would let one through: any connection it makes to an address that is not loopback is sent to a closed
  // loopback port instead and noted, so this test never contacts another host even when the rule is broken.
  const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:7f00:1', '::ffff:127.0.0.1']);
  const attempted = [], realConnect = net.connect, realRequest = http.request;
  net.connect = function (...args) {
    const host = typeof args[0] === 'object' ? args[0].host : args[1];
    if (LOOPBACK.has(String(host))) return realConnect.apply(net, args);
    attempted.push(String(host));
    return realConnect.call(net, 1, '127.0.0.1', typeof args.at(-1) === 'function' ? args.at(-1) : undefined);
  };
  http.request = function (options, ...rest) {
    if (typeof options !== 'object' || options instanceof URL || LOOPBACK.has(String(options.host))) return realRequest.call(http, options, ...rest);
    attempted.push(String(options.host));
    return realRequest.call(http, { ...options, host: '127.0.0.1', port: 1 }, ...rest);
  };
  t.after(() => { net.connect = realConnect; http.request = realRequest; });
  const reached = [];
  const server = http.createServer((request, response) => { reached.push(request.url); response.end('reached'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const proxy = await startProxy({ resolve: async () => { throw new Error('no names in this test'); } });
  t.after(async () => { await proxy.close(); server.close(); });
  const port = server.address().port;
  const raw = text => new Promise(done => {
    const socket = net.connect(proxy.port, '127.0.0.1', () => socket.write(text));
    let answer = ''; socket.on('data', chunk => { answer += chunk; if (answer.includes(CRLF + CRLF)) { socket.destroy(); done(answer.split(CRLF)[0]); } });
    socket.on('error', () => done('error')); socket.on('close', () => done(answer.split(CRLF)[0] || 'closed'));
  });
  for (const host of ['[::ffff:c0a8:101]', '[::ffff:a00:1]', '[::c0a8:101]', '[fec0::1]', '[64:ff9b::c0a8:101]']) {
    assert.match(await raw(`GET http://${host}:${port}/x HTTP/1.1${CRLF}Host: ${host}${CRLF}Connection: close${CRLF}${CRLF}`), / 403/, `GET ${host}`);
    assert.match(await raw(`CONNECT ${host}:443 HTTP/1.1${CRLF}Host: ${host}:443${CRLF}${CRLF}`), / 403/, `CONNECT ${host}`);
    await assert.rejects(() => connectTarget(host), { code: 'address_refused' }, host);
  }
  assert.match(await raw(`GET http://[::ffff:7f00:1]:${port}/mapped-loopback HTTP/1.1${CRLF}Host: x${CRLF}Connection: close${CRLF}${CRLF}`), / 200/);
  assert.deepEqual(reached, ['/mapped-loopback'], 'only the loopback request reached a listener');
  assert.deepEqual(attempted, [], 'the proxy tried to connect to an address that is not loopback');
});

test('the console drops the query of every address with an authority, ws and wss included', async () => {
  assert.equal(withoutQuery('WebSocket connection to wss://live.example/socket?token=abc123 failed'), 'WebSocket connection to wss://live.example/socket failed');
  assert.equal(withoutQuery('ws://127.0.0.1:5173/?token=abc#frag closed'), 'ws://127.0.0.1:5173/ closed');
  assert.equal(withoutQuery('GET https://a.example/p?q=1 and ftp://files.example/f?x=2 and HTTP://B.example/#top'), 'GET https://a.example/p and ftp://files.example/f and HTTP://B.example/');
  assert.equal(withoutQuery('no address?here and data:text/plain,a?b'), 'no address?here and data:text/plain,a?b');
  // Through the browser's own handler: a network entry for a wss address keeps no query; what the page itself logged stays as written.
  const handlers = new Map();
  const browser = new AgentBrowser({ child: null, profile: null, port: 0, check: async value => value,
    connection: { send: async () => ({}), on: (session, method, handler) => handlers.set(method, handler) } });
  browser.sessionId = 'page';
  await browser.prepare({ width: 800, height: 600 });
  handlers.get('Log.entryAdded')({ entry: { source: 'network', level: 'error', text: "WebSocket connection to 'wss://live.example/socket?token=abc123' failed" } });
  handlers.get('Log.entryAdded')({ entry: { source: 'javascript', level: 'warning', text: 'page said ws://x/?keep=1' } });
  const lines = browser.consoleLines();
  assert.equal(lines.some(line => line.includes('token=abc123')), false, lines.join(' | '));
  assert.ok(lines.some(line => line.includes('wss://live.example/socket')), lines.join(' | '));
  assert.ok(lines.some(line => line.includes('ws://x/?keep=1')), 'what the page logged stays as written');
});
