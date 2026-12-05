// The hidden browser of the agents (decision 12 addition, board 4-08). The real headless Edge starts only on a page this test serves on 127.0.0.1.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addressKind, browserOf, checkAddress, closeBrowser, findEdge } from '../engine/service/agent-browser.mjs';

const PAGE = `<!doctype html><title>Plants</title><body><input id="name"><button id="go" onclick="fetch('/plants').then(() => { document.title = 'Done ' + document.getElementById('name').value; console.warn('icon mint missing'); })">Mark</button></body>`;

test('which addresses are open: this computer and public pages, never another network', async () => {
  assert.deepEqual(['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.32.0.1', '192.168.1.1', '169.254.1.1', '8.8.8.8', '::1', 'fd00::1', 'fe80::1', '2001:4860::1', '::ffff:192.168.0.1'].map(addressKind),
    ['loopback', 'private', 'private', 'public', 'private', 'private', 'public', 'loopback', 'private', 'private', 'public', 'private']);
  const resolve = async host => host === 'rebind.example' ? [{ address: '192.168.0.5' }] : host === 'localhost' ? [{ address: '127.0.0.1' }] : [{ address: '93.184.216.34' }];
  const check = address => checkAddress(address, { resolve, inFolders: async file => file.startsWith('C:\\plants\\') });
  for (const open of ['http://localhost:5173/', 'http://127.0.0.1:8080/a', 'http://[::1]:3000/', 'https://example.com/docs', 'http://8.8.8.8/', 'about:blank', 'data:text/plain,hi', 'file:///C:/plants/index.html']) {
    assert.equal(typeof await check(open), 'string', open);
  }
  for (const [refused, code] of [['http://192.168.1.1/', 'address_refused'], ['http://10.0.0.2:3000/', 'address_refused'], ['http://rebind.example/', 'address_refused'], ['http://user:pw@example.com/', 'address_refused'],
    ['file:///C:/Users/other/secret.txt', 'address_refused'], ['ftp://example.com/', 'address_refused'], ['javascript:alert(1)', 'address_refused'], ['about:config', 'address_refused'], ['not an address', 'invalid_address']]) {
    await assert.rejects(() => check(refused), { code }, refused);
  }
});

test('an agent opens a page, types, clicks, reads the console and takes a screenshot, and the browser closes with its session', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const requests = [];
  const server = http.createServer((request, response) => {
    requests.push(request.url);
    if (request.url === '/plants') { response.setHeader('content-type', 'application/json'); response.end('[]'); return; }
    response.setHeader('content-type', 'text/html'); response.end(PAGE);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-agent-browser-'));
  const registry = new Map();
  context.after(async () => { await closeBrowser(registry, 'session-1'); server.close(); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await browserOf(registry, 'session-1', { directory });
  assert.equal(await browserOf(registry, 'session-1', { directory }), browser, 'one browser for each session');
  assert.deepEqual(await browser.navigate(`${base}/`), { url: `${base}/`, title: 'Plants' });
  await browser.type({ selector: '#name', text: 'basil' });
  await browser.click({ selector: '#go' });
  const { title } = await (async () => { for (let i = 0; i < 100; i += 1) { const now = await browser.where(); if (now.title !== 'Plants') return now; await new Promise(resolve => setTimeout(resolve, 50)); } return browser.where(); })();
  assert.equal(title, 'Done basil');
  const lines = browser.consoleLines();
  assert.ok(lines.includes('GET /plants 200'), lines.join(' | '));
  assert.ok(lines.includes('warn: icon mint missing'), lines.join(' | '));
  assert.ok(lines.every(line => !/[\n\r]/.test(line) && line.length <= 300));
  assert.equal(browser.consoleLines({ clear: true }).length, lines.length);
  assert.deepEqual(browser.consoleLines(), []);
  const shot = await browser.screenshot();
  assert.equal(shot.bytes.subarray(1, 4).toString(), 'PNG');
  assert.equal(shot.title, 'Done basil');
  assert.ok(shot.bytes.length > 1000);
  // Another network is refused before the browser moves, and a request the page makes to it is blocked.
  await assert.rejects(() => browser.navigate('http://192.168.1.1/'), { code: 'address_refused' });
  await assert.rejects(() => browser.click({ selector: '#missing' }), { code: 'not_found' });
  const profiles = await readdir(path.join(directory, 'session-1'));
  assert.equal(profiles.length, 1);
  assert.equal(await closeBrowser(registry, 'session-1'), true);
  assert.equal(registry.size, 0);
  assert.equal(browser.closed, true);
  assert.deepEqual(await readdir(path.join(directory, 'session-1')), [], 'the throwaway profile is gone');
  assert.equal(await closeBrowser(registry, 'session-1'), false);
});

test('a browser left unused is closed after its idle time', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-agent-browser-'));
  const registry = new Map();
  context.after(async () => { await closeBrowser(registry, 'idle'); await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); });
  const browser = await browserOf(registry, 'idle', { directory, idleMs: 300 });
  for (let i = 0; i < 100 && !browser.closed; i += 1) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(browser.closed, true);
  assert.equal(registry.has('idle'), false);
});
