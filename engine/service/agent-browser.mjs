// The hidden browser every agent gets as ONEM1ND's own tools (decision 12 addition, board 4-08): open an address, click, type, read the
// console, take a screenshot. It is the Microsoft Edge every Windows computer has, started headless with a throwaway profile and driven
// over its DevTools protocol with Node's own WebSocket; nothing is downloaded or installed. One browser per agent session, closed when
// the session ends or after ten minutes unused. Addresses: this computer, and public web pages; a `file:` address only inside the
// agent's own folders (the caller says which).
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AddressRefused, addressKind, connectTarget, startProxy, systemResolve } from './browser-proxy.mjs';

export { addressKind };

export const IDLE_MS = 10 * 60 * 1000;
export const VIEWPORT = Object.freeze({ width: 1280, height: 800 });
export const EDGE_PATHS = Object.freeze([
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]);
const CONSOLE_KEEP = 200, LINE_MAX = 300, NAVIGATE_MS = 20000, RENDER_MS = 4000;

export class BrowserError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const fail = (code, message) => { throw new BrowserError(code, message); };

// The Edge of this computer, or null: `ONEM1ND_EDGE` names another program for a test, never for a person.
export function findEdge(env = process.env) {
  // When it is named, only it is used: a name that does not exist means no browser (a test of that case), not the Edge of the computer.
  if (env.ONEM1ND_EDGE) return existsSync(env.ONEM1ND_EDGE) ? env.ONEM1ND_EDGE : null;
  return EDGE_PATHS.find(candidate => existsSync(candidate)) ?? null;
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// A wait that only bounds another (a page load, a close) and must not keep the process alive after the thing it bounds is done.
// The browsers started and not yet closed: when this process ends they end with it, and a browser that will not close does not keep the process alive.
const live = new Set();
let exitHooked = false;
function track(child) {
  live.add(child);
  child.unref();
  if (exitHooked) return;
  exitHooked = true;
  process.once('exit', () => { for (const item of live) { try { item.kill(); } catch { /* gone */ } } });
}
const bound = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  return port;
}

async function until(predicate, { timeout, message }) {
  const start = Date.now();
  for (;;) {
    let value = null;
    try { value = await predicate(); } catch { value = null; }
    if (value) return value;
    if (Date.now() - start > timeout) fail('browser_unavailable', `Timed out waiting for ${message}.`);
    await delay(40);
  }
}

// ---- which addresses the browser may reach (the connections themselves are checked in browser-proxy.mjs)

// Whether the browser may go to `address`. `resolve` and `inFolders` are the caller's (tests give their own).
export async function checkAddress(address, { inFolders = async () => false, resolve = systemResolve } = {}) {
  let url;
  try { url = new URL(String(address)); } catch { fail('invalid_address', 'That is not an address.'); }
  if (url.protocol === 'about:') return url.href === 'about:blank' ? url.href : fail('address_refused', 'Only about:blank is open of about: pages.');
  if (url.protocol === 'data:' || url.protocol === 'blob:') return url.href;
  if (url.protocol === 'file:') {
    let file;
    try { file = fileURLToPath(url); } catch { fail('address_refused', 'That file address is not valid.'); }
    if (!await inFolders(file)) fail('address_refused', 'A file is opened only inside the agent folders.');
    return url.href;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('address_refused', 'Only http, https and files of the agent folders are opened.');
  if (url.username || url.password) fail('address_refused', 'An address with a name or a password is not opened.');
  // The same decision the proxy makes on the connection, made here first so that a refusal reads at once; the proxy is what binds it to the connection.
  try { await connectTarget(url.hostname, { resolve }); } catch (error) { if (error instanceof AddressRefused) fail(error.code, error.message); throw error; }
  return url.href;
}

// ---- the DevTools connection
class Connection {
  constructor(socket) {
    this.socket = socket; this.nextId = 1; this.pending = new Map(); this.listeners = new Map();
    socket.addEventListener('message', event => this.onMessage(event.data));
    socket.addEventListener('close', () => { for (const { reject } of this.pending.values()) reject(new BrowserError('browser_closed', 'The browser closed.')); this.pending.clear(); });
  }
  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', () => reject(new BrowserError('browser_unavailable', 'The browser did not answer.')), { once: true }); });
    return new Connection(socket);
  }
  onMessage(data) {
    const message = JSON.parse(String(data));
    if (message.id) {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      if (message.error) entry.reject(new BrowserError('browser_error', `${entry.method}: ${message.error.message}`)); else entry.resolve(message.result ?? {});
      return;
    }
    for (const handler of this.listeners.get(`${message.sessionId ?? ''}:${message.method}`) ?? []) handler(message.params);
  }
  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(sessionId, method, handler) {
    const key = `${sessionId ?? ''}:${method}`;
    this.listeners.set(key, [...(this.listeners.get(key) ?? []), handler]);
  }
  off(sessionId) { for (const key of [...this.listeners.keys()]) if (key.startsWith(`${sessionId}:`)) this.listeners.delete(key); }
  close() { try { this.socket.close(); } catch { /* already closed */ } }
}

// A text with its addresses cut before their query or fragment: every scheme with an authority (http, https, ws, wss, ftp…), not
// only the web's (QA2-C finding 5).
export const withoutQuery = value => String(value ?? '').replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#]+)[?#]\S*/gi, '$1');
const oneLine = value => String(value ?? '').replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, LINE_MAX);
const remote = object => object?.value !== undefined ? (typeof object.value === 'string' ? object.value : JSON.stringify(object.value)) : object?.description ?? object?.type ?? '';
const LEVELS = { warning: 'warn', error: 'error', log: 'log', info: 'info', debug: 'debug', assert: 'error' };

// One hidden browser: a single page, a console log, the address policy applied to every request it makes.
export class AgentBrowser {
  constructor({ child, profile, connection, port, check, proxy = null }) {
    Object.assign(this, { child, profile, connection, port, check, proxy, sessionId: null, targetId: null, lines: [], requests: new Map(), closed: false });
  }

  // `resolve(host)` is the lookup of names, the proxy's (tests give their own). Every connection the browser makes goes through the proxy of
  // browser-proxy.mjs: loopback included (`<-loopback>`), QUIC and direct WebRTC off, and the browser's own name resolution off.
  static async launch({ directory, check, executable = findEdge(), viewport = VIEWPORT, resolve = systemResolve } = {}) {
    if (!executable) fail('browser_unavailable', 'Microsoft Edge was not found on this computer.');
    await mkdir(directory, { recursive: true });
    const profile = await mkdtemp(path.join(directory, 'profile-'));
    const port = await freePort();
    const proxy = await startProxy({ resolve });
    const child = spawn(executable, [
      '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--remote-debugging-address=127.0.0.1',
      `--proxy-server=http://127.0.0.1:${proxy.port}`, '--proxy-bypass-list=<-loopback>', '--disable-quic', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-component-update', '--disable-background-networking',
      '--disable-default-apps', '--disable-translate', '--mute-audio', '--force-device-scale-factor=1', '--hide-crash-restore-bubble',
      '--disable-features=Translate,MediaRouter,OptimizationHints', `--window-size=${viewport.width},${viewport.height}`, 'about:blank',
    ], { stdio: 'ignore', windowsHide: true });
    track(child);
    const browser = new AgentBrowser({ child, profile, connection: null, port, check, proxy });
    try {
      const info = await until(async () => {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`).catch(() => null);
        return response?.ok ? response.json() : null;
      }, { timeout: 30000, message: 'the browser' });
      browser.connection = await Connection.connect(info.webSocketDebuggerUrl);
      const { targetId } = await browser.connection.send('Target.createTarget', { url: 'about:blank' });
      browser.targetId = targetId;
      browser.sessionId = (await browser.connection.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
      await browser.prepare(viewport);
    } catch (error) {
      await browser.close();
      throw error;
    }
    return browser;
  }

  send(method, params) { return this.connection.send(method, params, this.sessionId); }
  on(method, handler) { this.connection.on(this.sessionId, method, handler); }

  async prepare(viewport) {
    await Promise.all(['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable'].map(method => this.send(method)));
    await this.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });
    this.on('Runtime.consoleAPICalled', event => this.note(`${LEVELS[event.type] ?? event.type}: ${(event.args ?? []).map(remote).join(' ')}`));
    this.on('Runtime.exceptionThrown', event => this.note(`error: ${event.exceptionDetails?.exception?.description ?? event.exceptionDetails?.text ?? 'exception'}`));
    // What the browser itself reports about a request carries its address: the query is left out, as in the request lines below (what the page logged stays as written).
    this.on('Log.entryAdded', event => {
      if (event.entry?.source !== 'network' || event.entry.level !== 'info') this.note(`${LEVELS[event.entry?.level] ?? event.entry?.level}: ${event.entry?.source === 'network' ? withoutQuery(event.entry?.text) : event.entry?.text ?? ''}`);
    });
    this.on('Network.requestWillBeSent', event => this.requests.set(event.requestId, event.request?.method ?? 'GET'));
    this.on('Network.responseReceived', event => {
      // The method, the path without its query and the status ("GET /plants 200"): a query can carry what must not reach a chat.
      let target = event.response?.url ?? '';
      try { target = new URL(target).pathname; } catch { /* a data address */ }
      this.note(`${this.requests.get(event.requestId) ?? 'GET'} ${target} ${event.response?.status ?? ''}`);
    });
    this.on('Page.javascriptDialogOpening', () => { this.send('Page.handleJavaScriptDialog', { accept: false }).catch(() => undefined); });
    // Every request the page makes (a redirect, an image, a script) meets the same policy as the address that was typed.
    await this.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    this.on('Fetch.requestPaused', event => {
      this.check(event.request.url).then(
        () => this.send('Fetch.continueRequest', { requestId: event.requestId }),
        () => this.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' }),
      ).catch(() => undefined);
    });
  }

  note(line) {
    const text = oneLine(line);
    if (!text) return;
    this.lines.push(text);
    if (this.lines.length > CONSOLE_KEEP) this.lines.splice(0, this.lines.length - CONSOLE_KEEP);
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result.exceptionDetails) fail('page_error', oneLine(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text));
    return result.result?.value;
  }

  async navigate(address) {
    const href = await this.check(address);
    const loaded = new Promise(resolve => { this.on('Page.loadEventFired', resolve); });
    const navigation = await this.send('Page.navigate', { url: href });
    if (navigation.errorText) fail('address_unreachable', `The page did not open: ${navigation.errorText}.`);
    await Promise.race([loaded, bound(NAVIGATE_MS)]);
    return this.where();
  }

  async where() {
    const info = await this.evaluate('({ url: location.href, title: document.title })');
    return { url: String(info?.url ?? ''), title: oneLine(info?.title) };
  }

  async point({ selector, x, y }) {
    if (typeof selector === 'string' && selector) {
      const rect = await this.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return null; node.scrollIntoView({ block: 'center', inline: 'center' }); const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`);
      if (!rect) fail('not_found', 'Nothing visible matches that selector.');
      return rect;
    }
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
    return fail('invalid_arguments', 'Give a selector, or x and y.');
  }

  async click(target) {
    const at = await this.point(target);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    for (const type of ['mousePressed', 'mouseReleased']) await this.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    await delay(100);
    return this.where();
  }

  async type({ text, selector, enter = false }) {
    if (typeof selector === 'string' && selector) {
      const found = await this.evaluate(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node) return false; node.focus(); if ('select' in node) node.select?.(); return true; })()`);
      if (!found) fail('not_found', 'Nothing matches that selector.');
    }
    if (text) await this.send('Input.insertText', { text });
    if (enter) for (const type of ['rawKeyDown', 'keyUp']) await this.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'rawKeyDown' ? { text: '\r' } : {}) });
    await delay(100);
    return this.where();
  }

  consoleLines({ clear = false } = {}) {
    const lines = [...this.lines];
    if (clear) this.lines.length = 0;
    return lines;
  }

  // A picture of an address in a page of its own that is closed after (the picture of a board is an SVG data address): the page of the agent is not touched.
  // It gives up after RENDER_MS (a stalled page must not hold an answer back): the page is closed and the call fails.
  render(address, { width, height }) {
    let timer;
    const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new BrowserError('render_timeout', 'The picture took too long.')), RENDER_MS); timer.unref?.(); });
    return Promise.race([this.renderPage(address, { width, height }), limit]).finally(() => clearTimeout(timer));
  }

  async renderPage(address, { width, height }) {
    const { targetId } = await this.connection.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await this.connection.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => this.connection.send(method, params, sessionId);
    try {
      await send('Page.enable');
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const loaded = new Promise(resolve => this.connection.on(sessionId, 'Page.loadEventFired', resolve));
      await send('Page.navigate', { url: address });
      await Promise.race([loaded, bound(NAVIGATE_MS)]);
      await send('Runtime.evaluate', { expression: 'document.fonts ? document.fonts.ready.then(() => true) : true', awaitPromise: true, returnByValue: true });
      const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
      return Buffer.from(data, 'base64');
    } finally {
      this.connection.off(sessionId);
      await this.connection.send('Target.closeTarget', { targetId }).catch(() => undefined);
    }
  }

  async screenshot() {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false });
    return { bytes: Buffer.from(data, 'base64'), ...await this.where() };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.connection?.close();
    const exited = new Promise(resolve => this.child.once('exit', resolve));
    // Edge starts other processes of its own (the renderers, the crash handler): the whole tree goes at once, while the first one is still there
    // to name it; where there is no taskkill the process itself is killed.
    if (this.child.exitCode === null && this.child.pid && process.platform === 'win32') {
      await new Promise(resolve => spawn('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).once('exit', resolve));
    }
    try { this.child.kill(); } catch { /* gone */ }
    await Promise.race([exited, bound(3000)]);
    live.delete(this.child);
    await this.proxy?.close().catch(() => undefined);
    await rm(this.profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => undefined);
  }
}

// ---- one browser for each agent session
// `registry` is any Map the caller keeps (the service keeps one in its store). A browser that was closed is made again on the next call.
export async function browserOf(registry, sessionId, { directory, inFolders, idleMs = IDLE_MS, executable } = {}) {
  let entry = registry.get(sessionId);
  // A browser that closed is made again; one that is still being launched is the one every caller of that moment waits for.
  if (entry?.browser?.closed) { clearTimeout(entry.timer); registry.delete(sessionId); entry = undefined; }
  if (!entry) {
    const created = { browser: null, timer: null, launching: null };
    created.launching = AgentBrowser.launch({ directory: path.join(directory, sessionId), executable, check: address => checkAddress(address, { inFolders }) })
      .then(browser => { created.browser = browser; return browser; }, error => { if (registry.get(sessionId) === created) registry.delete(sessionId); throw error; });
    registry.set(sessionId, created);
    entry = created;
  }
  const browser = entry.browser ?? await entry.launching;
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => { closeBrowser(registry, sessionId).catch(() => undefined); }, idleMs);
  entry.timer.unref?.();
  return browser;
}

export async function closeBrowser(registry, sessionId) {
  const entry = registry.get(sessionId);
  if (!entry) return false;
  registry.delete(sessionId);
  clearTimeout(entry.timer);
  await (entry.browser ?? entry.launching?.catch(() => null))?.close?.();
  return true;
}

export async function closeAllBrowsers(registry) {
  await Promise.all([...registry.keys()].map(sessionId => closeBrowser(registry, sessionId).catch(() => undefined)));
}

// The browsers a process leaves behind when it ends: killed at once, their profiles left for the next start to clean.
export function killOnExit(registry) {
  const stop = () => { for (const entry of registry.values()) { try { entry.browser?.child?.kill(); } catch { /* gone */ } } };
  process.once('exit', stop);
}
