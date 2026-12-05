import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const origin = 'https://example.invalid';
const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
const key = 'chat-1:cart';
const first = 'window_1';
const next = 'window-2';
const spec = (over = {}) => ({
  chatId: 'chat-1', id: 'cart', assetId: asset(1), width: 460, height: 330, x: 10, y: 20, token: first,
  frameUrl: `${origin}/widget-frame/${'a'.repeat(64)}`, ...over,
});

function fixture(t, { hidden = false } = {}) {
  const windows = [];
  class Window extends EventEmitter {
    destroyed = false;
    focuses = 0;
    shows = 0;
    bounds = 0;
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {}, send() {} });
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    focus() { this.focuses++; }
    showInactive() { this.shows++; }
    setBounds() { this.bounds++; }
    setIgnoreMouseEvents() {}
  }
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin, hidden,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send() {} } }),
  });
  t.after(() => host.closeAll());
  const load = win => win.webContents.emit('did-finish-load');
  return { host, windows, load };
}

test('with no notice the page is shown once the window has loaded, as before', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  assert.equal(windows[0].shows, 0);
  load(windows[0]);
  assert.equal(windows[0].shows, 1);
});

test('a page whose file the app no longer holds is not shown when it loads', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  assert.equal(host.held({ key, token: first, assetId: asset(2) }), true);
  load(windows[0]);
  assert.equal(windows[0].shows, 0);
  assert.equal(host.has(key), true);
});

test('a page loaded for a file the app left is shown once the app returns to that file, and only once', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  host.held({ key, token: first, assetId: asset(2) });
  load(windows[0]);
  host.held({ key, token: first, assetId: asset(3) });
  assert.equal(windows[0].shows, 0);
  host.held({ key, token: first, assetId: asset(1) });
  assert.equal(windows[0].shows, 1);
  host.held({ key, token: first, assetId: asset(1) });
  host.held({ key, token: first, assetId: asset(2) });
  host.held({ key, token: first, assetId: asset(1) });
  assert.equal(windows[0].shows, 1);
});

test('a return to the file before the page loads shows it at the load', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  host.held({ key, token: first, assetId: asset(2) });
  host.held({ key, token: first, assetId: asset(1) });
  assert.equal(windows[0].shows, 0);
  load(windows[0]);
  assert.equal(windows[0].shows, 1);
});

test('a shown page stays shown when the app holds another file', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  load(windows[0]);
  host.held({ key, token: first, assetId: asset(2) });
  assert.equal(windows[0].shows, 1);
  assert.equal(windows[0].isDestroyed(), false);
});

test('a notice with a wrong token, an unknown key or a malformed body changes nothing', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  for (const notice of [
    { key, token: next, assetId: asset(2) }, { key, assetId: asset(2) }, { key: 'chat-1:none', token: first, assetId: asset(2) },
    { key, token: first, assetId: 'not-a-file' }, { key, token: first }, { token: first, assetId: asset(2) }, { key, token: 12345678, assetId: asset(2) },
    null, 'x', [], undefined, 7,
  ]) assert.equal(host.held(notice), false, JSON.stringify(notice));
  load(windows[0]);
  assert.equal(windows[0].shows, 1);
});

test('a notice carries no address and cannot open, focus, move or close a window', t => {
  const { host, windows, load } = fixture(t);
  assert.equal(host.held({ key, token: first, assetId: asset(1) }), false);
  assert.equal(windows.length, 0);
  host.detach(spec());
  load(windows[0]);
  const before = host.size();
  host.held({ key, token: first, assetId: asset(2), frameUrl: `${origin}/widget-frame/${'b'.repeat(64)}`, x: 900, y: 900 });
  host.held({ key, token: first, assetId: asset(1) });
  assert.equal(windows.length, 1);
  assert.equal(windows[0].focuses, 0);
  assert.equal(windows[0].bounds, 0);
  assert.equal(windows[0].isDestroyed(), false);
  assert.equal(host.size(), before);
  assert.equal(host.specFor({ sender: windows[0].webContents, senderFrame: windows[0].webContents.mainFrame }).frameUrl, spec().frameUrl);
});

test('a replaced record shows nothing for the old window, and the new one shows its own page', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  host.detach(spec({ token: next, assetId: asset(2) }));
  assert.equal(windows[0].isDestroyed(), true);
  load(windows[0]);
  assert.equal(windows[0].shows, 0);
  assert.equal(host.held({ key, token: first, assetId: asset(1) }), false);
  host.held({ key, token: next, assetId: asset(2) });
  load(windows[1]);
  assert.equal(windows[1].shows, 1);
});

test('a released record is not shown by a late load or a late notice', t => {
  const { host, windows, load } = fixture(t);
  host.detach(spec());
  host.held({ key, token: first, assetId: asset(2) });
  assert.equal(host.release(key, first), true);
  load(windows[0]);
  assert.equal(host.held({ key, token: first, assetId: asset(1) }), false);
  assert.equal(windows[0].shows, 0);
});

test('the hidden test mode never shows a page', t => {
  const { host, windows, load } = fixture(t, { hidden: true });
  host.detach(spec());
  load(windows[0]);
  host.held({ key, token: first, assetId: asset(1) });
  assert.equal(windows[0].shows, 0);
});

const part = n => ({ id: 'cart', assetId: asset(n), label: 'Revision ' + n, hash: String(n).padStart(64, '0'), widget: { display: 'floating', detachable: true } });
const minted = n => ({ url: origin + '/widget-frame/' + String(n).padStart(64, '0') + '/index.html', package: true, hash: part(n).hash, decided: false, granted: [], permissions: { network: [] } });

function layerFixture(t, bridge) {
  const { document, storage, win } = dom();
  const layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge, mint: (_api, _chat, id) => minted(Number(id.slice(0, 8))), t: name => name });
  document.body.append(layer.element);
  t.after(() => layer.dispose());
  return {
    layer, entry: () => layer.entry('chat-1:cart'), arrive: n => layer.arrive('chat-1', [part(n)]),
    ready: () => win.emit(layer.entry('chat-1:cart').iframe.contentWindow, { onem1nd: 1, type: 'ready' }),
    detach: () => byAction(layer.entry('chat-1:cart').node, 'detach').click(),
  };
}

test('the layer tells the host each file a detached entry holds, with its window token and no address', async t => {
  const told = [];
  const opened = [];
  const bridge = {
    onEvent() { return () => {}; },
    detach(request) { opened.push(request); return Promise.resolve({ ok: true, existing: false }); },
    close() { return Promise.resolve(true); },
    reload() { return Promise.resolve(true); },
    held(notice) { told.push(notice); },
  };
  const w = layerFixture(t, bridge);
  w.arrive(1); await tick(); w.ready(); w.detach(); await tick();
  assert.equal(opened.length, 1);
  assert.equal(w.entry().detached, true);
  assert.deepEqual(told, []);
  w.arrive(2);
  w.arrive(1);
  assert.deepEqual(told, [
    { key: 'chat-1:cart', token: opened[0].token, assetId: asset(2), at: { file: 4, grant: 0, address: 3 } },
    { key: 'chat-1:cart', token: opened[0].token, assetId: asset(1), at: { file: 6, grant: 0, address: 3 } },
  ]);
  await tick();
});

test('an entry in the app with no window tells nothing, and a bridge without the notice is tolerated', async t => {
  const told = [];
  const w = layerFixture(t, { onEvent() { return () => {}; }, detach: async () => ({ ok: true }), close: async () => true, reload: async () => true, held: n => told.push(n) });
  w.arrive(1); await tick(); w.arrive(2); await tick();
  assert.deepEqual(told, []);
  const bare = layerFixture(t, { onEvent() { return () => {}; }, detach: async () => ({ ok: true }), close: async () => true, reload: async () => true });
  bare.arrive(1); await tick(); bare.ready(); bare.detach(); await tick();
  assert.equal(bare.entry().detached, true);
  bare.arrive(2); await tick();
  assert.equal(bare.entry().assetId, asset(2));
});

test('a notice that throws or answers a rejection leaves the entry alone', async t => {
  let calls = 0;
  const w = layerFixture(t, {
    onEvent() { return () => {}; }, detach: async () => ({ ok: true }), close: async () => true, reload: async () => true,
    held() { calls++; if (calls === 1) throw new Error('refused'); return Promise.reject(new Error('refused')); },
  });
  w.arrive(1); await tick(); w.ready(); w.detach(); await tick();
  w.arrive(2); w.arrive(3);
  await tick();
  assert.ok(calls >= 2, 'the host was told at each change and when the old window was taken down');
  assert.equal(w.entry().assetId, asset(3));
});

test('a window the app is closing has no live entry, so it is not shown when its page becomes ready, and a later event from it takes it down', async t => {
  const refusals = [], closes = [], opens = [];
  let receive;
  const windows = [];
  class Window extends EventEmitter {
    destroyed = false;
    shows = 0;
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {}, send() {} });
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    focus() {}
    showInactive() { this.shows++; }
    setBounds() {}
    setIgnoreMouseEvents() {}
  }
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => receive(event) } }),
  });
  t.after(() => host.closeAll());
  const bridge = {
    onEvent(listener) { receive = listener; return () => {}; },
    detach(request) { opens.push(request); return host.detach(request); },
    close(address, token) {
      closes.push([address, token]);
      if (refusals.length) return refusals.shift()();
      return host.release(address, token);
    },
    reload: () => true,
    held: notice => host.held(notice),
  };
  const w = layerFixture(t, bridge);
  w.arrive(1); await tick(); w.ready(); w.detach(); await tick();
  assert.equal(w.entry().detached, true);
  assert.equal(windows.length, 1);
  const token = opens[0].token;
  // The app closes the window and the desktop refuses twice: the window is still there, and the entry is gone.
  const refuse = () => { throw new Error('desktop busy'); };
  refusals.push(refuse, refuse);
  w.layer.close(key);
  await tick();
  assert.equal(w.entry(), null);
  assert.deepEqual(closes, [[key, token], [key, token]]);
  assert.equal(host.size(), 1);
  assert.equal(windows[0].isDestroyed(), false);
  // Its page finishes loading after that: the host does not show it.
  windows[0].webContents.emit('did-finish-load');
  assert.equal(windows[0].shows, 0);
  // An event from that window makes the layer ask the close again, and the window is gone.
  receive({ type: 'state', token, chatId: 'chat-1', id: 'cart', minimized: false, barText: '', x: 10, y: 20 });
  await tick();
  assert.deepEqual(closes, Array(3).fill([key, token]));
  assert.equal(windows[0].isDestroyed(), true);
  assert.equal(host.size(), 0);
  assert.equal(windows[0].shows, 0);
});
