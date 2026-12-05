// QA finding 5: the address the hidden browser connects to is the one that was checked. Edge reaches the net only through the proxy of
// browser-proxy.mjs, which resolves the name once and connects to the address it approved. Real Edge, on pages a test serves on 127.0.0.1.
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AgentBrowser, findEdge } from '../engine/service/agent-browser.mjs';
import { AddressRefused, connectTarget, startProxy } from '../engine/service/browser-proxy.mjs';

const CRLF = String.fromCharCode(13, 10);

test('a name is approved only for the kind of address it must have, and the connection is made to the approved address', async () => {
  const names = { 'public.test': [{ address: '93.184.216.34' }], 'mixed.test': [{ address: '93.184.216.34' }, { address: '10.0.0.7' }], 'private.test': [{ address: '192.168.1.9' }],
    'rebind.test': [{ address: '127.0.0.1' }], 'localhost': [{ address: '127.0.0.1' }], 'app.localhost': [{ address: '127.0.0.1' }], 'wrong.localhost': [{ address: '8.8.8.8' }] };
  const resolve = async host => { if (!names[host]) throw new Error('no such name'); return names[host]; };
  assert.equal(await connectTarget('public.test', { resolve }), '93.184.216.34');
  assert.equal(await connectTarget('localhost', { resolve }), '127.0.0.1');
  assert.equal(await connectTarget('app.localhost', { resolve }), '127.0.0.1');
  assert.equal(await connectTarget('127.0.0.1', { resolve }), '127.0.0.1');
  assert.equal(await connectTarget('[::1]', { resolve }), '::1');
  assert.equal(await connectTarget('8.8.8.8', { resolve }), '8.8.8.8');
  for (const name of ['mixed.test', 'private.test', 'rebind.test', 'wrong.localhost', '192.168.1.1', '10.0.0.1', '[fd00::1]']) {
    await assert.rejects(() => connectTarget(name, { resolve }), error => error instanceof AddressRefused && error.code === 'address_refused', name);
  }
  await assert.rejects(() => connectTarget('nowhere.test', { resolve }), { code: 'address_unreachable' });
});

test('the proxy refuses a tunnel and a request to a name that resolves to a private address, and sends a request to an approved address', async (context) => {
  const seen = [];
  const server = http.createServer((request, response) => { seen.push(request.url); response.end('there'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const resolve = async host => host === 'rebind.test' ? [{ address: '127.0.0.1' }] : host === 'private.test' ? [{ address: '192.168.1.9' }] : [{ address: '127.0.0.1' }];
  const proxy = await startProxy({ resolve });
  context.after(async () => { await proxy.close(); server.close(); });
  const port = server.address().port;
  const ask = (target, request) => new Promise(done => {
    const socket = net.connect(proxy.port, '127.0.0.1', () => socket.write(request(target)));
    let text = '';
    socket.on('data', chunk => { text += chunk; if (text.includes(CRLF + CRLF)) socket.end(); });
    socket.on('close', () => done(text.split(CRLF)[0]));
    socket.on('error', () => done('error'));
  });
  const connect = target => `CONNECT ${target} HTTP/1.1${CRLF}Host: ${target}${CRLF}${CRLF}`;
  assert.match(await ask(`rebind.test:${port}`, connect), /^HTTP\/1\.1 403/);
  assert.match(await ask(`private.test:${port}`, connect), /^HTTP\/1\.1 403/);
  assert.match(await ask('192.168.1.1:443', connect), /^HTTP\/1\.1 403/);
  assert.match(await ask(`127.0.0.1:${port}`, connect), /^HTTP\/1\.1 200/, 'a literal loopback address is this computer');
  const plain = host => `GET http://${host}:${port}/secret HTTP/1.1${CRLF}Host: ${host}:${port}${CRLF}Connection: close${CRLF}${CRLF}`;
  assert.match(await ask('rebind.test', plain), /^HTTP\/1\.1 403/);
  assert.match(await ask('private.test', plain), /^HTTP\/1\.1 403/);
  assert.deepEqual(seen, [], 'nothing reached the server for a refused name');
  assert.match(await ask('127.0.0.1', plain), /^HTTP\/1\.1 200/);
  assert.deepEqual(seen, ['/secret']);
});

test('Edge cannot reach a name that resolves to a private address by the address, a redirect or a sub-request', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(`${request.headers.host}${request.url}`);
    if (request.url === '/redirect') { response.writeHead(302, { location: `http://rebind.test:${server.address().port}/redirected` }); response.end(); return; }
    if (request.url === '/page') {
      response.setHeader('content-type', 'text/html');
      response.end(`<!doctype html><title>Page</title><script>fetch('http://rebind.test:${server.address().port}/sub').catch(() => console.warn('sub blocked'))</script><img src="http://rebind.test:${server.address().port}/image.png">`);
      return;
    }
    response.setHeader('content-type', 'text/html'); response.end('<title>Plain</title>ok');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-proxy-'));
  // The check of the browser lets everything through, so what refuses is only the proxy, on the connection itself.
  const browser = await AgentBrowser.launch({ directory, check: async address => address, resolve: async host => host === 'rebind.test' ? [{ address: '127.0.0.1' }] : [{ address: '192.168.1.9' }] });
  context.after(async () => { await browser.close(); server.close(); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await browser.navigate(`${base}/plain`)).title, 'Plain', 'this computer by its address works through the proxy');
  await assert.rejects(() => browser.navigate(`http://rebind.test:${server.address().port}/direct`), { code: 'address_unreachable' });
  await browser.navigate(`${base}/redirect`).catch(() => undefined);
  await browser.navigate(`${base}/page`);
  await new Promise(resolve => setTimeout(resolve, 800));
  assert.deepEqual(seen.filter(item => item.startsWith('rebind.test')), [], `the server saw a request made by a name: ${seen.join(' ')}`);
  assert.ok(seen.includes(`127.0.0.1:${server.address().port}/redirect`));
  assert.ok(browser.consoleLines().some(line => line.includes('sub blocked') || /Failed|ERR_|blocked/i.test(line)), browser.consoleLines().join(' | '));
});
