import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { startElectronApp, secureWebPreferences } from '../gui/electron.mjs';
import { MENU_CLOSE_WAIT_MS, STATE_DELAY_MS, WIDGET_MARGIN, checkedMenuEntries, validateWidgetSpec, widgetFileName, widgetWindowOptions } from '../gui/widget-windows-host.mjs';
import { createApi } from '../gui/app/api.mjs';
import { text } from '../gui/app/i18n.mjs';
import { STORAGE_KEY, createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { checkedControls, tipPlace } from '../gui/app/widget-chrome.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { WIDGET_ICON_NAMES } from '../gui/app/components.mjs';
import { byAction, classes, dom, find, tick } from './widgets-dom.mjs';

const SERVICE = 'http://127.0.0.1:41234';
const VIEWER = `${SERVICE}/gui/viewer/`;
const PAGE = `${SERVICE}/app/widget-window.html`;
const FRAME = `${SERVICE}/widget-frame/${'ab'.repeat(32)}`;
const asset = (n) => `${String(n).padStart(8, '0')}-6f4e-4a4b-9a4c-2f1d3c5b7a90.html`;
const AREA = { x: 0, y: 0, width: 1920, height: 1040 };

const spec = (over = {}) => ({
  id: 'cart', chatId: 'chat-1', assetId: asset(1), label: 'Cart preview', width: 460, height: 330, chrome: 'default',
  controls: [{ id: 'desktop', kind: 'toggle', icon: 'desktop', selected: true }], barText: '', minimized: false, frameUrl: FRAME,
  look: { bg: '#191c19', accent: '#7b956e' }, language: 'en', x: 1000, y: 200, size: { width: 460, height: 330 }, ...over,
});

// ---- the electron side, with the dependency injection the other electron tests use

async function fixture(t, { hidden = true, screen = true, downloads = null } = {}) {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ data: {} })));
  const handlers = new Map();
  const listeners = new Map();
  const windows = [];
  const contents = () => Object.assign(new EventEmitter(), {
    mainFrame: { url: '' }, sent: [], send(channel, payload) { this.sent.push([channel, payload]); }, setWindowOpenHandler(handler) { this.openHandler = handler; },
    isDestroyed: () => false, close() {},
  });
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.destroyed = false; this.calls = []; windows.push(this);
      this.webContents = contents(); this.contentView = { addChildView() {}, removeChildView() {} };
    }
    isDestroyed() { return this.destroyed; }
    isVisible() { return false; }
    isMinimized() { return false; }
    getContentSize() { return [1000, 700]; }
    show() { this.calls.push(['show']); }
    showInactive() { this.calls.push(['showInactive']); }
    focus() { this.calls.push(['focus']); }
    setBounds(bounds) { this.calls.push(['setBounds', bounds]); }
    setIgnoreMouseEvents(...args) { this.calls.push(['setIgnoreMouseEvents', ...args]); }
    close() { this.calls.push(['close']); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('closed'); }
    async loadURL(url) { this.webContents.mainFrame.url = url; }
  }
  class View {
    constructor() { this.webContents = contents(); this.webContents.loadURL = async () => {}; }
    setVisible() {}
    setBounds() {}
  }
  const menus = [];
  const popups = [];
  const revealed = [];
  const app = Object.assign(new EventEmitter(), {
    getPath: (name) => (name === 'downloads' && downloads ? downloads : path.resolve('.tmp/electron-widgets')), getAppPath: () => path.resolve('.'),
    setPath() {}, getVersion: () => '3.0.0', requestSingleInstanceLock: () => true, async whenReady() {}, quit() {},
  });
  const permissions = () => Object.assign(new EventEmitter(), { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} });
  const electron = {
    app, BrowserWindow: Window, WebContentsView: View,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: (name, handler) => listeners.set(name, handler) },
    session: { defaultSession: permissions(), fromPartition: permissions }, shell: { showItemInFolder: (file) => revealed.push(file) }, dialog: {},
    Menu: { buildFromTemplate: (template) => { menus.push(template); return { popup: (options) => popups.push(options) }; } },
    ...(screen ? { screen: { getDisplayMatching: () => ({ workArea: AREA }) } } : {}),
  };
  await startElectronApp(electron, ['--user-data-dir', path.resolve('.tmp/electron-widgets'), ...(hidden ? ['--hidden'] : [])], {
    async startConfiguredViewer() { return { viewerUrl: VIEWER }; },
    async createWizardServer({ sessionOptions }) { await sessionOptions.serviceStart({}); return { origin: 'http://127.0.0.1:41235', url: 'http://127.0.0.1:41235/' }; },
  });
  const main = windows[0];
  t.after(() => main.emit('closed'));
  await main.loadURL(VIEWER);
  const fromMain = () => ({ sender: main.webContents, senderFrame: main.webContents.mainFrame });
  const fromWindow = (win) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  const detach = (over) => handlers.get('hivem1nd:widget-detach')(fromMain(), spec(over));
  const send = (win, name, ...values) => listeners.get(`hivem1nd:widget-window:${name}`)(fromWindow(win), ...values);
  const relayed = () => main.webContents.sent.filter(([channel]) => channel === 'hivem1nd:widget-event').map(([, payload]) => payload);
  const widgets = () => windows.filter((item) => item.options.frame === false);
  return { main, windows, widgets, handlers, listeners, fromMain, fromWindow, detach, send, relayed, menus, popups, revealed };
}

const EXPECTED = {
  x: 976, y: 176, width: 460 + 2 * WIDGET_MARGIN, height: 330 + 2 * WIDGET_MARGIN,
  frame: false, transparent: true, backgroundColor: '#00000000', alwaysOnTop: true, skipTaskbar: true, resizable: false, maximizable: false,
  minimizable: false, fullscreenable: false, hasShadow: false, show: false, title: 'Cart preview',
  webPreferences: { ...secureWebPreferences, preload: path.join(path.resolve('.'), 'gui', 'widget-window-preload.cjs') },
};

test('a detach from the verified main window opens one hidden window with exactly the planned options and loads the page', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.detach(), { ok: true, existing: false });
  const [win] = f.widgets();
  assert.equal(f.widgets().length, 1);
  assert.deepEqual(win.options, { ...EXPECTED, focusable: false });
  assert.equal(win.webContents.mainFrame.url, PAGE);
  // The margin is click-through until the page says the pointer is over the container.
  assert.deepEqual(win.calls.filter(([name]) => name === 'setIgnoreMouseEvents'), [['setIgnoreMouseEvents', true, { forward: true }]]);
  // A hidden run never shows it.
  win.webContents.emit('did-finish-load');
  assert.equal(win.calls.some(([name]) => name === 'showInactive' || name === 'show'), false);
  // The locks of the main window: no window.open, no navigation, no webview.
  assert.deepEqual(win.webContents.openHandler({ url: 'https://example.test/' }), { action: 'deny' });
  for (const name of ['will-navigate', 'will-redirect', 'will-attach-webview']) {
    let prevented = false;
    win.webContents.emit(name, { preventDefault() { prevented = true; } }, 'https://evil.test/');
    assert.equal(prevented, true, name);
  }
});

test('outside the hidden mode the window is shown without taking focus once it has loaded', async (t) => {
  const f = await fixture(t, { hidden: false });
  await f.detach();
  const [win] = f.widgets();
  assert.equal('focusable' in win.options, false);
  assert.equal(win.calls.some(([name]) => name === 'showInactive'), false);
  win.webContents.emit('did-finish-load');
  assert.deepEqual(win.calls.filter(([name]) => name === 'showInactive'), [['showInactive']]);
  assert.equal(win.calls.some(([name]) => name === 'show'), false);
});

test('a detach from any other sender, a bad spec or a foreign frame address is refused and opens nothing', async (t) => {
  const f = await fixture(t);
  const stranger = { sender: Object.assign(new EventEmitter(), { mainFrame: { url: VIEWER } }), senderFrame: { url: VIEWER } };
  assert.throws(() => f.handlers.get('hivem1nd:widget-detach')(stranger, spec()), /verified local Map/);
  assert.throws(() => f.handlers.get('hivem1nd:widget-detach')({ sender: f.main.webContents, senderFrame: { url: VIEWER } }, spec()), /verified local Map/);
  const bad = [
    { id: 'Bad Id' }, { id: undefined }, { chatId: '' }, { assetId: '../x.html' }, { width: 5000 }, { height: 10 }, { width: 300.5 }, { chrome: 'wild' },
    { controls: Array.from({ length: 7 }, (_, n) => ({ id: `c${n}`, kind: 'button', text: 'x' })) }, { controls: [{ id: 'a', kind: 'dial' }] },
    { barText: 'x'.repeat(61) }, { x: Infinity }, { y: 'a' }, { size: { width: 9999, height: 100 } }, { look: 'dark' },
    { frameUrl: 'http://evil.test/widget-frame/' + 'ab'.repeat(32) },
    { frameUrl: `${SERVICE}/widget-frame/short` },
    { frameUrl: `${SERVICE}/widget-frame/${'ab'.repeat(32)}?x=1` },
    { frameUrl: `${SERVICE}/api/v1/chats` },
    { frameUrl: `http://user:pw@127.0.0.1:41234/widget-frame/${'ab'.repeat(32)}` },
    { frameUrl: 'not a url' }, { frameUrl: undefined },
  ];
  for (const over of bad) await assert.rejects(async () => f.detach(over), /refused/, JSON.stringify(over).slice(0, 60));
  assert.equal(f.widgets().length, 0);
  assert.throws(() => validateWidgetSpec(null, SERVICE), /refused/);
});

test('the window is placed so the container sits at the given point and is kept on a visible display', async (t) => {
  const f = await fixture(t);
  await f.detach({ x: 9000, y: -400 });
  const [win] = f.widgets();
  // The container is moved inside the work area; the 24 px margin may leave it.
  assert.deepEqual([win.options.x, win.options.y, win.options.width, win.options.height], [AREA.width - 460 - WIDGET_MARGIN, AREA.y - WIDGET_MARGIN, 508, 378]);
  assert.deepEqual(widgetWindowOptions({ spec: { label: 'L' }, bounds: { x: 1, y: 2, width: 3, height: 4 }, preload: 'p', hidden: false, secureWebPreferences }).focusable, undefined);
});

test('the window asks for its spec and only its own page gets it', async (t) => {
  const f = await fixture(t);
  await f.detach();
  const [win] = f.widgets();
  const given = await f.handlers.get('hivem1nd:widget-window:spec')(f.fromWindow(win));
  assert.deepEqual([given.id, given.chatId, given.assetId, given.frameUrl, given.margin, given.language, given.size], ['cart', 'chat-1', asset(1), FRAME, WIDGET_MARGIN, 'en', { width: 460, height: 330 }]);
  assert.deepEqual(given.look, { bg: '#191c19', accent: '#7b956e' });
  assert.equal(given.load, 1);
  assert.equal('x' in given, false);
  assert.throws(() => f.handlers.get('hivem1nd:widget-window:spec')(f.fromMain()), /widget window is required/);
  win.webContents.mainFrame.url = 'https://evil.test/app/widget-window.html';
  assert.throws(() => f.handlers.get('hivem1nd:widget-window:spec')(f.fromWindow(win)), /widget window is required/);
});

test('messages from another webContents or another frame are ignored', async (t) => {
  const f = await fixture(t);
  await f.detach();
  const [win] = f.widgets();
  const stranger = { sender: Object.assign(new EventEmitter(), { mainFrame: { url: PAGE } }), senderFrame: { url: PAGE } };
  const listener = (name) => f.listeners.get(`hivem1nd:widget-window:${name}`);
  for (const name of ['send', 'attach', 'close', 'move', 'bar', 'minimize']) {
    listener(name)(stranger, 'hello');
    listener(name)(f.fromMain(), 'hello');
    listener(name)({ sender: win.webContents, senderFrame: { url: PAGE } }, 'hello');
  }
  assert.deepEqual(f.relayed(), []);
  assert.equal(win.destroyed, false);
  assert.equal(win.calls.some(([name]) => name === 'setBounds'), false);
  // A window of the right sender that is not showing a page of the service is ignored too.
  win.webContents.mainFrame.url = 'https://evil.test/';
  f.send(win, 'send', 'hello');
  assert.deepEqual(f.relayed(), []);
});

test('send, attach and close from the window reach the main window page; the window goes with attach and close', async (t) => {
  const f = await fixture(t);
  await f.detach();
  await f.detach({ id: 'timer', assetId: asset(2), label: 'Timer', size: { width: 230, height: 150 }, width: 230, height: 150, x: 200, y: 200 });
  const [cart, timer] = f.widgets();
  f.send(cart, 'send', '  Option B  ');
  assert.deepEqual(f.relayed(), [{ type: 'send', key: 'chat-1:cart', id: 'cart', chatId: 'chat-1', assetId: asset(1), text: 'Option B' }], 'the answer names the file the window was opened for');
  // More than one an second, empty and too long answers are dropped.
  f.send(cart, 'send', 'again');
  f.send(timer, 'send', '   ');
  f.send(timer, 'send', 'x'.repeat(2001));
  f.send(timer, 'send', 42);
  assert.equal(f.relayed().length, 1);
  f.send(cart, 'bar', 'Total 48.00');
  f.send(cart, 'minimize');
  assert.deepEqual(f.relayed().at(-1), { type: 'state', key: 'chat-1:cart', id: 'cart', chatId: 'chat-1', minimized: true, barText: 'Total 48.00', x: 1000, y: 200 });
  f.send(cart, 'attach');
  assert.deepEqual(f.relayed().at(-1), { type: 'attach', key: 'chat-1:cart', id: 'cart', chatId: 'chat-1', minimized: true, barText: 'Total 48.00' });
  assert.equal(cart.destroyed, true);
  f.send(timer, 'close');
  assert.deepEqual(f.relayed().at(-1), { type: 'close', key: 'chat-1:timer', id: 'timer', chatId: 'chat-1', minimized: false, barText: '' });
  assert.equal(timer.destroyed, true);
  // What a closed window sends is ignored, and nothing is relayed twice.
  const count = f.relayed().length;
  f.send(cart, 'close');
  assert.equal(f.relayed().length, count);
});

test('move and resize keep the container on the display, the state follows after a pause, and hit switches the clicks through', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await fixture(t);
  await f.detach();
  const [win] = f.widgets();
  f.send(win, 'move', 30, -20);
  f.send(win, 'move', 5, 5);
  assert.deepEqual(win.calls.filter(([name]) => name === 'setBounds').map(([, bounds]) => [bounds.x, bounds.y]), [[1006, 156], [1011, 161]]);
  f.send(win, 'move', 'a', 1);
  f.send(win, 'move', 99999, 0);
  f.send(win, 'move', -100000, 0);
  f.send(win, 'move', -5000, 0);
  assert.equal(win.calls.filter(([name]) => name === 'setBounds').at(-1)[1].x, AREA.x - WIDGET_MARGIN);
  // One state after the moves, not one for each.
  assert.equal(f.relayed().length, 0);
  t.mock.timers.tick(STATE_DELAY_MS + 1);
  assert.deepEqual(f.relayed().map((item) => item.type), ['state']);
  assert.deepEqual([f.relayed()[0].x, f.relayed()[0].y], [0, 185]);
  f.send(win, 'resize', 330, 40);
  assert.deepEqual(win.calls.filter(([name]) => name === 'setBounds').at(-1)[1], { x: -24, y: 161, width: 378, height: 88 });
  f.send(win, 'resize', 9, 9);
  f.send(win, 'resize', 330.5, 40);
  assert.equal(win.calls.filter(([name]) => name === 'setBounds').length, 4);
  win.calls.length = 0;
  f.send(win, 'hit', true);
  f.send(win, 'hit', true);
  f.send(win, 'hit', false);
  f.send(win, 'hit', 'yes');
  assert.deepEqual(win.calls, [['setIgnoreMouseEvents', false], ['setIgnoreMouseEvents', true, { forward: true }]]);
});

test('the windows close with the main window and then ignore everything', async (t) => {
  const f = await fixture(t);
  await f.detach();
  await f.detach({ id: 'timer', assetId: asset(2) });
  const widgets = f.widgets();
  assert.equal(widgets.length, 2);
  f.main.emit('close', { preventDefault() {} });
  assert.equal(widgets.every((item) => item.destroyed), true);
  f.send(widgets[0], 'send', 'late');
  assert.deepEqual(f.relayed(), []);
  // The same when the window is already gone.
  const g = await fixture(t);
  await g.detach();
  g.main.emit('closed');
  assert.equal(g.widgets()[0].destroyed, true);
});

test('a second detach of the same widget focuses the window it has and opens no second one', async (t) => {
  const f = await fixture(t, { hidden: false });
  await f.detach();
  assert.deepEqual(await f.detach({ x: 50, y: 60 }), { ok: true, existing: true });
  assert.equal(f.widgets().length, 1);
  assert.deepEqual(f.widgets()[0].calls.filter(([name]) => name === 'focus'), [['focus']]);
  // The same id in another chat is another widget.
  await f.detach({ chatId: 'chat-2' });
  assert.equal(f.widgets().length, 2);
  const h = await fixture(t);
  await h.detach();
  await h.detach();
  assert.equal(h.widgets().length, 1);
  assert.equal(h.widgets()[0].calls.some(([name]) => name === 'focus'), false);
});

test('the app window can take a window down by its key, and a window that fails to load is handed back', async (t) => {
  const f = await fixture(t);
  await f.detach();
  const [win] = f.widgets();
  assert.equal(await f.handlers.get('hivem1nd:widget-attach')(f.fromMain(), 'chat-1:cart'), true);
  assert.equal(win.destroyed, true);
  assert.equal(await f.handlers.get('hivem1nd:widget-close')(f.fromMain(), 'chat-1:cart'), false);
  assert.throws(() => f.handlers.get('hivem1nd:widget-close')({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, 'chat-1:cart'), /verified local Map/);
  assert.deepEqual(f.relayed(), []);
  await f.detach();
  const [, again] = f.widgets();
  again.webContents.emit('did-fail-load', {}, -3, 'failed', PAGE, true);
  assert.deepEqual(f.relayed().map((item) => item.type), ['attach']);
  assert.equal(again.destroyed, true);
  // A window closed from outside is a closed widget.
  await f.detach();
  const third = f.widgets().at(-1);
  third.destroy();
  assert.deepEqual(f.relayed().map((item) => item.type), ['attach', 'close']);
});

test('the spec checker accepts the planned ranges and returns a clean copy', () => {
  const clean = validateWidgetSpec({ ...spec({ size: undefined, language: 'es', extra: 'ignored' }), look: { bg: 'red', accent: 'a;b', other: 'x' } }, SERVICE);
  assert.deepEqual(clean.size, { width: 460, height: 330 });
  assert.deepEqual(clean.look, { bg: 'red' });
  assert.equal(clean.language, 'es');
  assert.equal('extra' in clean, false);
  assert.deepEqual(validateWidgetSpec(spec({ size: undefined, minimized: true }), SERVICE).size, { width: 330, height: 40 });
  assert.deepEqual(validateWidgetSpec(spec({ size: undefined, minimized: true, chrome: 'own', barWidth: 300, barHeight: 50 }), SERVICE).size, { width: 300, height: 50 });
  for (const width of [200, 1600]) assert.equal(validateWidgetSpec(spec({ width }), SERVICE).width, width);
});

// ---- the two preloads

function preloadRun(file) {
  const exposed = {}, calls = [], listeners = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: {
      invoke: (...args) => { calls.push(['invoke', ...args]); return Promise.resolve('answer'); },
      send: (...args) => calls.push(['send', ...args]),
      on: (channel, listener) => { listeners.push(channel); calls.push(['on', channel]); electron.last = listener; },
      removeListener: (channel) => calls.push(['off', channel]),
    },
  };
  return readFile(new URL(`../gui/${file}`, import.meta.url), 'utf8').then((source) => {
    vm.runInNewContext(source, { require: (name) => { assert.equal(name, 'electron'); return electron; } });
    return { exposed, calls, listeners, electron };
  });
}

test('the main preload gives the app window widgets.detach, attach, close, save, reveal, reload, held and onEvent over their own channels', async () => {
  const { exposed, calls, electron } = await preloadRun('preload.cjs');
  assert.deepEqual(Object.keys(exposed.hivem1nd.widgets), ['detach', 'attach', 'close', 'save', 'reveal', 'reload', 'held', 'onEvent']);
  await exposed.hivem1nd.widgets.detach({ id: 'a' });
  await exposed.hivem1nd.widgets.attach('chat-1:a');
  await exposed.hivem1nd.widgets.close('chat-1:a');
  const notice = { key: 'chat-1:a', token: 'window_1', assetId: null, at: { file: 2, grant: 1, address: 1 } };
  exposed.hivem1nd.widgets.held(notice);
  assert.deepEqual(calls, [
    ['invoke', 'hivem1nd:widget-detach', { id: 'a' }], ['invoke', 'hivem1nd:widget-attach', 'chat-1:a'],
    ['invoke', 'hivem1nd:widget-close', 'chat-1:a'], ['send', 'hivem1nd:widget-held', notice],
  ]);
  const heard = [];
  const stop = exposed.hivem1nd.widgets.onEvent((message) => heard.push(message));
  electron.last({}, { type: 'attach' });
  stop();
  assert.deepEqual(heard, [{ type: 'attach' }]);
  assert.deepEqual(calls.slice(-2), [['on', 'hivem1nd:widget-event'], ['off', 'hivem1nd:widget-event']]);
  assert.equal(typeof exposed.hivem1nd.widgets.onEvent(null), 'function');
});

test('the widget window preload exposes onem1ndWidgetWindow and nothing else, over channels scoped to the window', async () => {
  const { exposed, calls } = await preloadRun('widget-window-preload.cjs');
  assert.deepEqual(Object.keys(exposed), ['onem1ndWidgetWindow']);
  const api = exposed.onem1ndWidgetWindow;
  assert.deepEqual(Object.keys(api), ['spec', 'attach', 'close', 'minimize', 'restore', 'send', 'bar', 'move', 'resize', 'hit', 'controlState', 'mounted', 'menu', 'onFrame', 'onDrop']);
  await api.spec();
  api.attach(); api.close(); api.minimize(); api.restore(); api.send('hi'); api.bar('bar'); api.move(1, 2); api.resize(3, 4); api.hit(true); api.hit('yes');
  api.send({}); api.controlState({ id: 'a', selected: true, text: 'T', extra: 1 });
  api.mounted({ load: 1, seq: 1, address: 0, extra: 9 }); api.mounted({ load: 1, seq: 2, address: 7 }); api.mounted({ load: 1, seq: 3 });
  for (const address of [-1, 1.5, '7', undefined]) api.mounted({ load: 1, seq: 4, address });
  for (const bad of [0, 7, -1, 1.5, '7', undefined, {}, { load: 0, seq: 1 }, { load: 1, seq: 0 }]) api.mounted(bad);
  api.mounted();
  api.onFrame(() => {})(); api.onDrop(() => {})();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['invoke', 'hivem1nd:widget-window:spec'],
    ['send', 'hivem1nd:widget-window:attach'], ['send', 'hivem1nd:widget-window:close'], ['send', 'hivem1nd:widget-window:minimize'], ['send', 'hivem1nd:widget-window:restore'],
    ['send', 'hivem1nd:widget-window:send', 'hi'], ['send', 'hivem1nd:widget-window:bar', 'bar'], ['send', 'hivem1nd:widget-window:move', 1, 2],
    ['send', 'hivem1nd:widget-window:resize', 3, 4], ['send', 'hivem1nd:widget-window:hit', true], ['send', 'hivem1nd:widget-window:hit', false],
    ['send', 'hivem1nd:widget-window:send', ''], ['send', 'hivem1nd:widget-window:control-state', { id: 'a', selected: true, text: 'T' }],
    ['send', 'hivem1nd:widget-window:mounted', { load: 1, seq: 1, address: 0 }], ['send', 'hivem1nd:widget-window:mounted', { load: 1, seq: 2, address: 7 }],
    ['send', 'hivem1nd:widget-window:mounted', { load: 1, seq: 3 }],
    ['on', 'hivem1nd:widget-window:frame'], ['off', 'hivem1nd:widget-window:frame'],
    ['on', 'hivem1nd:widget-window:drop'], ['off', 'hivem1nd:widget-window:drop'],
  ]);
});

// ---- the renderer side: the layer in the app window

const ORIGIN = 'http://app.test';
const WORK = { left: 0, top: 56, right: 1440, bottom: 880 };

function layerSetup({ desktop = true, world = dom(), refuse = false, sent = [], mint = null, api = null, held } = {}) {
  const { win, document } = world;
  const calls = [];
  const listeners = [];
  let minted = 0;
  const bridge = {
    held,
    async detach(given) { calls.push(['detach', given]); if (refuse) throw new Error('no'); return { ok: true }; },
    attach(id) { calls.push(['attach', id]); },
    close(id) { calls.push(['close', id]); },
    async reload(request) { calls.push(['reload', request]); return true; },
    onEvent(listener) { listeners.push(listener); return () => { listeners.splice(listeners.indexOf(listener), 1); calls.push(['unsubscribe']); }; },
  };
  const layer = createWidgetLayer(document, {
    window: win, api, t: (key) => text('en', key), language: () => 'en', onSend: (body, item) => sent.push({ body, item }), workArea: () => WORK,
    desktop: () => (desktop ? bridge : null), storage: () => world.storage,
    mint: mint ?? (async () => `${ORIGIN}/widget-frame/${String(++minted).padStart(64, '0')}`),
  });
  document.body.append(layer.element);
  return { world, win, document, layer, calls, listeners, sent, get minted() { return minted; } };
}

async function openOne(s, id = 'cart', number = 1, widget = {}) {
  s.layer.arrive('chat-1', [{ assetId: asset(number), label: `Widget ${id}`, id, height: null, widget: { display: 'floating', detachable: true, ...widget } }]);
  await tick();
  return s.layer.entry(`chat-1:${id}`);
}

const stored = (s) => JSON.parse(s.world.win.store.get(STORAGE_KEY));

test('Detach mints a fresh address, gives the desktop the widget with its screen place, and removes the window from the layer', async () => {
  const s = layerSetup();
  s.win.screenX = 100; s.win.screenY = 40;
  const entry = await openOne(s, 'cart', 1, { controls: [{ id: 'reload', kind: 'button', icon: 'refresh' }] });
  entry.barText = 'Total 48.00';
  const [x, y] = [entry.x, entry.y];
  assert.equal(s.minted, 1);
  byAction(entry.titleBar, 'detach').fire('click');
  await tick(); await tick();
  assert.equal(s.minted, 2);
  assert.equal(s.calls.length, 1);
  const given = s.calls[0][1];
  assert.deepEqual([given.id, given.chatId, given.assetId, given.label, given.width, given.height, given.chrome, given.barText, given.minimized],
    ['cart', 'chat-1', asset(1), 'Widget cart', 420, 300, 'default', 'Total 48.00', false]);
  assert.equal(given.frameUrl, `${ORIGIN}/widget-frame/${'2'.padStart(64, '0')}`);
  assert.deepEqual([given.x, given.y], [100 + x, 40 + y]);
  assert.deepEqual(given.size, { width: 420, height: 300 });
  assert.deepEqual(given.controls.map((item) => item.id), ['reload']);
  assert.deepEqual(given.look, { bg: '#191c19' });
  assert.equal(given.language, 'en');
  assert.equal(s.layer.windows().length, 0);
  assert.equal(entry.node, null);
  assert.equal(entry.iframe, null);
  assert.equal(s.layer.element.children.length, 0);
  const [item] = stored(s).items;
  assert.deepEqual([item.detached, item.desk, item.x, item.y], [true, { x: 100 + x, y: 40 + y }, x, y]);
});

test('a refused detach leaves the window where it is, and a second click while one is under way does nothing', async () => {
  const s = layerSetup({ refuse: true });
  const entry = await openOne(s);
  byAction(entry.titleBar, 'detach').fire('click');
  await tick(); await tick();
  assert.equal(s.layer.windows().length, 1);
  assert.equal(entry.detached, false);
  assert.equal(stored(s).items[0].detached, false);
  const t = layerSetup();
  const other = await openOne(t);
  const button = byAction(other.titleBar, 'detach');
  button.fire('click'); button.fire('click');
  await tick(); await tick();
  assert.equal(t.calls.filter(([name]) => name === 'detach').length, 1);
});

test('an attach event reopens the window in the layer at its last place in the app, with a fresh frame and the state it had', async () => {
  const s = layerSetup();
  const entry = await openOne(s);
  const [x, y] = [entry.x, entry.y];
  byAction(entry.titleBar, 'detach').fire('click');
  await tick(); await tick();
  assert.equal(s.listeners.length, 1);
  s.listeners[0]({ type: 'attach', chatId: 'chat-1', id: 'cart', minimized: true, barText: 'Total 48.00' });
  await tick();
  assert.equal(s.layer.windows().length, 1);
  const back = s.layer.entry('chat-1:cart');
  assert.deepEqual([back.x, back.y, back.detached, back.minimized, back.barText], [x, y, false, true, 'Total 48.00']);
  assert.equal(back.node.parentNode, s.layer.element);
  assert.equal(back.node.attributes['data-state'], 'minimized');
  assert.equal(back.iframe.attributes.src, `${ORIGIN}/widget-frame/${'3'.padStart(64, '0')}`);
  assert.equal(back.iframe.attributes.sandbox, 'allow-scripts');
  const [item] = stored(s).items;
  assert.deepEqual([item.detached, item.minimized, 'desk' in item], [false, true, false]);
  // An event for a window that is not detached, or one nobody knows, changes nothing.
  s.listeners[0]({ type: 'attach', chatId: 'chat-1', id: 'cart' });
  s.listeners[0]({ type: 'attach', chatId: 'chat-9', id: 'none' });
  s.listeners[0](null);
  assert.equal(s.layer.windows().length, 1);
});

test('an answer from the detached window posts through the same path as one from the layer, and bad ones are dropped', async () => {
  const s = layerSetup();
  const entry = await openOne(s);
  byAction(entry.titleBar, 'detach').fire('click');
  await tick(); await tick();
  const named = { assetId: asset(1) };
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'cart', text: '  Option B ', ...named });
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'cart', text: '   ', ...named });
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'x'.repeat(2001), ...named });
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'cart', text: 5, ...named });
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'none', text: 'lost', ...named });
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'names no file' });
  s.listeners[0]({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'names a file that is not one', assetId: 'cart.html' });
  assert.deepEqual(s.sent, [{ body: 'Option B', item: { assetId: asset(1), id: 'cart', label: 'Widget cart', chatId: 'chat-1' } }]);
});

test('a close event forgets the widget, and a state event keeps where the window is and whether it is minimized', async () => {
  const s = layerSetup();
  const entry = await openOne(s);
  const other = await openOne(s, 'timer', 2);
  byAction(entry.titleBar, 'detach').fire('click');
  byAction(other.titleBar, 'detach').fire('click');
  await tick(); await tick();
  s.listeners[0]({ type: 'state', chatId: 'chat-1', id: 'cart', minimized: true, barText: 'Total 48.00', x: 640, y: 300 });
  const kept = stored(s).items.find((item) => item.id === 'cart');
  assert.deepEqual([kept.minimized, kept.barText, kept.desk, kept.detached], [true, 'Total 48.00', { x: 640, y: 300 }, true]);
  s.listeners[0]({ type: 'close', chatId: 'chat-1', id: 'cart' });
  assert.equal(s.layer.has('chat-1:cart'), false);
  assert.deepEqual(stored(s).items.map((item) => item.id), ['timer']);
  // Closing a detached window from the app takes the desktop window down.
  s.layer.close('chat-1:timer');
  assert.deepEqual(s.calls.filter(([name]) => name === 'close'), [['close', 'chat-1:timer']]);
  assert.deepEqual(stored(s).items, []);
});

test('widgets saved as detached are detached again on start in the desktop app, and one the desktop cannot take comes back', async () => {
  const items = [
    { chatId: 'chat-1', assetId: asset(1), id: 'timer', label: 'Timer', widget: { width: 230, height: 150 }, x: 40, y: 60, minimized: true, detached: true, barText: '18:42', desk: { x: 700, y: 500 } },
    { chatId: 'chat-1', assetId: asset(2), id: 'cart', label: 'Cart', widget: {}, x: 50, y: 70, minimized: false, detached: false, barText: '' },
  ];
  const world = dom();
  world.win.store.set(STORAGE_KEY, JSON.stringify({ v: 1, items }));
  const s = layerSetup({ world });
  s.layer.restore();
  await tick(); await tick();
  const detaches = s.calls.filter(([name]) => name === 'detach');
  assert.equal(detaches.length, 1);
  assert.deepEqual([detaches[0][1].id, detaches[0][1].x, detaches[0][1].y, detaches[0][1].minimized, detaches[0][1].barText, detaches[0][1].size],
    ['timer', 700, 500, true, '18:42', { width: 330, height: 40 }]);
  assert.match(detaches[0][1].frameUrl, /\/widget-frame\/0{63}\d$/);
  assert.deepEqual(s.layer.windows().map((entry) => entry.id), ['cart']);
  // The desktop refuses it: the widget comes back to the layer, where its container can be closed.
  const refused = dom();
  refused.win.store.set(STORAGE_KEY, JSON.stringify({ v: 1, items: [items[0]] }));
  const r = layerSetup({ world: refused, refuse: true });
  r.layer.restore();
  await tick(); await tick();
  assert.deepEqual(r.layer.windows().map((entry) => entry.id), ['timer']);
  assert.equal(stored(r).items[0].detached, false);
  // In a browser, with no desktop bridge, a detached widget is only remembered.
  const plain = dom();
  plain.win.store.set(STORAGE_KEY, JSON.stringify({ v: 1, items: [items[0]] }));
  const b = layerSetup({ world: plain, desktop: false });
  b.layer.restore();
  await tick();
  assert.equal(b.layer.windows().length, 0);
  assert.equal(b.layer.records()[0].detached, true);
});

test('the tooltip "Detach to the desktop" shows on hover of Detach and goes with the pointer, and the button has no browser title', async () => {
  const s = layerSetup();
  const entry = await openOne(s);
  const button = byAction(entry.titleBar, 'detach');
  assert.equal(button.attributes.title, undefined);
  assert.equal(button.attributes['aria-label'], 'Detach');
  assert.equal(byAction(entry.titleBar, 'minimize').attributes.title, 'Minimize');
  button.fire('pointerenter');
  const tip = find(s.layer.element, (node) => classes(node).includes('w-tip'));
  assert.equal(tip.textContent, 'Detach to the desktop');
  assert.equal(tip.attributes.role, 'tooltip');
  button.fire('pointerleave');
  assert.equal(find(s.layer.element, (node) => classes(node).includes('w-tip')), null);
  button.fire('focus');
  assert.ok(find(s.layer.element, (node) => classes(node).includes('w-tip')));
  button.fire('blur');
  assert.equal(find(s.layer.element, (node) => classes(node).includes('w-tip')), null);
});

test('the tooltip goes below the button, then above, then beside it, inside its bounds', () => {
  const bounds = { width: 1440, height: 900 };
  const size = { width: 140, height: 28 };
  // The board's own place: below Detach, centred on it, 12 px under the button.
  assert.deepEqual(tipPlace({ left: 1155, top: 136, width: 28, height: 28 }, size, bounds), { x: 1099, y: 176 });
  assert.deepEqual(tipPlace({ left: 1155, top: 860, width: 28, height: 28 }, size, bounds), { x: 1099, y: 820 });
  assert.deepEqual(tipPlace({ left: 1400, top: 136, width: 28, height: 28 }, size, bounds), { x: 1296, y: 176 });
  // A bar of a detached window, with 24 px around it, has no room above or below: beside the button.
  const small = { width: 378, height: 88 };
  assert.deepEqual(tipPlace({ left: 316, top: 30, width: 28, height: 28 }, size, small), { x: 168, y: 30 });
});

test('the layer unsubscribes from the desktop when it is disposed, and the app passes the desktop bridge', async () => {
  const s = layerSetup();
  s.layer.dispose();
  assert.deepEqual(s.calls, [['unsubscribe']]);
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /desktop: \(\) => \(app\.embeddedHost \?\? view\.hivem1nd\)\?\.widgets \?\? null/);
});

// ---- the page of the detached window

function pageSetup({ widget = {}, over = {}, language = 'en', menuAnswer = { kind: 'none' } } = {}) {
  const world = dom();
  const { win, document } = world;
  const root = document.createElement('main');
  document.ids.set('widget-root', root);
  const calls = [];
  const bridge = {};
  const menus = [];
  const framed = [];
  for (const name of ['attach', 'close', 'minimize', 'restore', 'send', 'bar', 'move', 'resize', 'hit', 'controlState']) bridge[name] = (...values) => calls.push([name, ...values]);
  bridge.menu = async (request) => { menus.push(request); return menuAnswer; };
  bridge.onFrame = (listener) => { framed.push(listener); return () => { framed.splice(framed.indexOf(listener), 1); }; };
  bridge.spec = async () => ({
    ...spec({ language, ...widget }), margin: WIDGET_MARGIN, load: 1, ...over,
  });
  const created = createWidgetPage(document, bridge, { window: win });
  return { world, win, document, root, calls, created, bridge, menus, framed };
}

const say = (s, page, data) => s.win.emit(page.entry.iframe.contentWindow, { onem1nd: 1, ...data });
const of = (s, name) => s.calls.filter(([call]) => call === name);

test('the page draws the default container with Attach where the app has Detach, and mounts the frame with the one-time address', async () => {
  const s = pageSetup();
  const page = await s.created.start();
  assert.equal(page.node.parentNode, s.root);
  assert.deepEqual([page.node.style.left, page.node.style.top, page.node.style.width, page.node.style.height], ['24px', '24px', '460px', '330px']);
  assert.equal(page.node.className, 'w-win');
  const bar = page.entry.titleBar;
  assert.deepEqual(bar.children.map((node) => classes(node)[0]), ['icon', 'w-name', 'w-sp', 'w-ctl', 'w-wc']);
  assert.deepEqual(bar.children[4].children.map((node) => [node.attributes['data-widget-action'], node.attributes['aria-label']]), [['minimize', 'Minimize'], ['attach', 'Attach'], ['close', 'Close']]);
  assert.equal(byAction(bar, 'detach'), null);
  assert.equal(byAction(bar, 'attach').attributes.title, undefined);
  const frame = page.entry.iframe;
  assert.equal(frame.attributes.src, FRAME);
  assert.equal(frame.attributes.sandbox, 'allow-scripts');
  assert.equal(frame.attributes.allow, '');
  assert.equal(frame.attributes.referrerpolicy, 'no-referrer');
  // The look of the app window, as variables on the page.
  assert.deepEqual(s.document.documentElement.style.props, { '--bg': '#191c19', '--accent': '#7b956e' });
  say(s, page, { type: 'ready' });
  assert.equal(page.node.attributes['data-widget-load'], 'ready');
  assert.deepEqual(frame.posted[0], { onem1nd: 1, type: 'init', look: { bg: '#191c19', accent: '#7b956e' }, display: 'floating', state: 'expanded', detached: true, language: 'en', chrome: 'default' });
  // The page has no credential and never calls the API.
  const source = await readFile(new URL('../gui/app/widget-window.mjs', import.meta.url), 'utf8');
  assert.equal(/fetch\(|request\(|mintFrame|Authorization|localStorage|sessionStorage|XMLHttpRequest/.test(source), false);
});

test('the page tells the main process when the pointer is over the container and when it is not', async () => {
  const s = pageSetup();
  const page = await s.created.start();
  page.node.rect = { left: 24, top: 24, right: 484, bottom: 354 };
  page.node.fire('pointerenter');
  page.node.fire('pointerenter');
  assert.deepEqual(of(s, 'hit'), [['hit', true]]);
  page.node.fire('pointerleave');
  assert.deepEqual(of(s, 'hit'), [['hit', true], ['hit', false]]);
  // The frame takes the pointer while it is over the widget: the page also looks at where the pointer is.
  s.document.fire('pointermove', { clientX: 100, clientY: 100 });
  s.document.fire('pointermove', { clientX: 5, clientY: 5 });
  assert.deepEqual(of(s, 'hit').map((call) => call[1]), [true, false, true, false]);
});

test('Attach, Close and the minimize and restore of the page reach the main process, and the window is resized to the bar', async () => {
  const s = pageSetup();
  const page = await s.created.start();
  say(s, page, { type: 'ready' });
  byAction(page.entry.titleBar, 'minimize').fire('click');
  assert.equal(page.node.className, 'w-min');
  assert.deepEqual([page.node.style.width, page.node.style.height], ['330px', '40px']);
  assert.deepEqual(of(s, 'resize'), [['resize', 330, 40]]);
  assert.deepEqual(of(s, 'minimize'), [['minimize']]);
  assert.deepEqual(page.entry.iframe.posted.at(-1), { onem1nd: 1, type: 'state', state: 'minimized', detached: true });
  say(s, page, { type: 'bar', text: 'Total 48.00' });
  assert.deepEqual(of(s, 'bar'), [['bar', 'Total 48.00']]);
  assert.equal(find(page.node, (node) => classes(node).includes('w-bar-t')).textContent, 'Total 48.00');
  assert.deepEqual(page.node.children[0].children.map((node) => classes(node)[0]), ['icon', 'w-name', 'w-bar-t', 'w-sp', 'w-wc']);
  byAction(page.node, 'restore').fire('click');
  assert.deepEqual(of(s, 'resize').at(-1), ['resize', 460, 330]);
  assert.deepEqual(of(s, 'restore'), [['restore']]);
  byAction(page.entry.titleBar, 'attach').fire('click');
  byAction(page.entry.titleBar, 'close').fire('click');
  assert.deepEqual([of(s, 'attach').length, of(s, 'close').length], [1, 1]);
  say(s, page, { type: 'attach' });
  say(s, page, { type: 'close' });
  assert.deepEqual([of(s, 'attach').length, of(s, 'close').length], [2, 2]);
  say(s, page, { type: 'detach' });
  assert.equal(of(s, 'attach').length, 2);
  // Escape on the window minimizes it.
  page.restore();
  page.node.fire('keydown', { key: 'Escape' });
  assert.equal(page.entry.minimized, true);
});

test('an answer from the widget goes to the main process only when the page has focus and the frame is the active element', async () => {
  const s = pageSetup();
  const page = await s.created.start();
  say(s, page, { type: 'ready' });
  say(s, page, { type: 'send', text: 'Option B' });
  assert.deepEqual(of(s, 'send'), []);
  s.document.activeElement = page.entry.iframe;
  say(s, page, { type: 'send', text: 'Option B' });
  assert.deepEqual(of(s, 'send'), [['send', 'Option B']]);
  say(s, page, { type: 'send', text: 'again' });
  assert.equal(of(s, 'send').length, 1);
  s.win.emit({ postMessage() {} }, { onem1nd: 1, type: 'send', text: 'from another frame' });
  s.win.advance(0);
  assert.equal(of(s, 'send').length, 1);
});

test('the title bar moves the whole window with the pointer, a press on a button does not, and a press on the bar restores it', async () => {
  const s = pageSetup();
  const page = await s.created.start();
  const bar = page.entry.titleBar;
  page.node.fire('pointerdown', { target: byAction(bar, 'minimize'), screenX: 300, screenY: 300, button: 0, pointerId: 2 });
  assert.equal(page.dragging(), false);
  page.node.fire('pointerdown', { target: bar, screenX: 100, screenY: 100, button: 0, pointerId: 3 });
  assert.equal(page.dragging(), true);
  assert.equal(page.node.captured, 3);
  page.node.fire('pointermove', { screenX: 102, screenY: 101 });
  assert.deepEqual(of(s, 'move'), []);
  page.node.fire('pointermove', { screenX: 110, screenY: 105 });
  page.node.fire('pointermove', { screenX: 120, screenY: 105 });
  assert.deepEqual(of(s, 'move'), [['move', 10, 5], ['move', 10, 0]]);
  assert.ok(classes(page.node).includes('lift'));
  page.node.fire('pointerup', {});
  assert.equal(page.dragging(), false);
  assert.equal(classes(page.node).includes('lift'), false);
  assert.equal(page.entry.minimized, false);
  // A bar: a press and release without a move restores; a drag does not.
  page.minimize();
  page.node.fire('pointerdown', { target: page.node, screenX: 50, screenY: 50, button: 0, pointerId: 4 });
  page.node.fire('pointerup', {});
  assert.equal(page.entry.minimized, false);
  page.minimize();
  page.node.fire('pointerdown', { target: page.node, screenX: 50, screenY: 50, button: 0, pointerId: 4 });
  page.node.fire('pointermove', { screenX: 80, screenY: 50 });
  page.node.fire('pointerup', {});
  assert.equal(page.entry.minimized, true);
  assert.equal(of(s, 'move').at(-1)[1], 30);
});

test('a widget with its own chrome has no container, drags the window through its drag messages and gets the container if it does not declare its buttons', async () => {
  const own = { chrome: 'own', width: 340, height: 420, barWidth: 330, barHeight: 48, size: { width: 340, height: 420 } };
  const s = pageSetup({ widget: own });
  const page = await s.created.start();
  say(s, page, { type: 'ready' });
  say(s, page, { type: 'controls', minimize: true, close: true, detach: true });
  s.win.advance(3001);
  assert.equal(page.entry.fallback, false);
  assert.equal(page.node.className, 'w-win w-own');
  assert.equal(page.node.children[0].children.length, 0);
  assert.deepEqual([page.entry.iframe.style.width, page.entry.iframe.style.height], ['340px', '420px']);
  say(s, page, { type: 'drag', phase: 'start', screenX: 500, screenY: 400 });
  say(s, page, { type: 'drag', phase: 'move', screenX: 520, screenY: 430 });
  say(s, page, { type: 'drag', phase: 'move', screenX: 530, screenY: 430 });
  say(s, page, { type: 'drag', phase: 'end', screenX: 530, screenY: 430 });
  assert.deepEqual(of(s, 'move'), [['move', 20, 30], ['move', 10, 0]]);
  say(s, page, { type: 'minimize' });
  assert.deepEqual(of(s, 'resize').at(-1), ['resize', 330, 48]);
  say(s, page, { type: 'restore' });
  assert.deepEqual(of(s, 'resize').at(-1), ['resize', 340, 420]);
  // No declaration within 3 seconds of ready: the container is drawn around it and the window grows to hold it.
  const late = pageSetup({ widget: own });
  const slow = await late.created.start();
  say(late, slow, { type: 'ready' });
  late.win.advance(3001);
  assert.equal(slow.entry.fallback, true);
  assert.equal(slow.node.className, 'w-win');
  assert.deepEqual(of(late, 'resize').at(-1), ['resize', 366, 486]);
  assert.ok(slow.entry.titleBar);
});

test('the page is drawn in Spanish when the app is, with the tooltip "Montar en ONEM1ND" on Attach', async () => {
  const s = pageSetup({ language: 'es' });
  const page = await s.created.start();
  assert.equal(s.document.documentElement.lang, 'es');
  assert.deepEqual(page.entry.titleBar.children[4].children.map((node) => node.attributes['aria-label']), ['Minimizar', 'Montar', 'Cerrar']);
  const button = byAction(page.entry.titleBar, 'attach');
  button.fire('pointerenter');
  assert.equal(find(s.root, (node) => classes(node).includes('w-tip')).textContent, 'Montar en ONEM1ND');
  button.fire('pointerleave');
  const en = pageSetup();
  const plain = await en.created.start();
  byAction(plain.entry.titleBar, 'attach').fire('pointerenter');
  assert.equal(find(en.root, (node) => classes(node).includes('w-tip')).textContent, 'Attach to ONEM1ND');
});

test('a frame that cannot be shown asks to attach, and the page without a spec draws nothing', async () => {
  const s = pageSetup();
  const page = await s.created.start();
  s.win.advance(8001);
  assert.deepEqual(of(s, 'attach'), [['attach']]);
  assert.equal(page.entry.iframe, null);
  assert.ok(!find(page.node, (node) => node.attributes['data-widget-state'] === 'failed'));
  assert.ok(byAction(page.entry.titleBar, 'close'));
  const bare = pageSetup();
  bare.bridge.spec = async () => { throw new Error('no spec'); };
  assert.equal(await bare.created.start(), null);
  assert.equal(bare.root.children.length, 0);
});

// ---- the files

test('the page and its modules are served by the app route, the page has no inline script or style, and the app policy still lets only itself be framed', async () => {
  const { BROWSER_STATIC_FILES, serveStatic } = await import('../engine/service/http.mjs');
  for (const name of ['widget-chrome.mjs', 'widget-window.html', 'widget-window.mjs']) {
    assert.ok(BROWSER_STATIC_FILES.includes(name), name);
    assert.ok((await serveStatic(path.resolve('gui/app'), name)).length > 0, name);
  }
  const html = await readFile(new URL('../gui/app/widget-window.html', import.meta.url), 'utf8');
  assert.equal(/<style|style=|onload=|onclick=/i.test(html), false);
  assert.deepEqual([...html.matchAll(/<script\b[^>]*>/g)].map((match) => match[0]), ['<script type="module" src="/app/widget-window.mjs">']);
  const http = await readFile(new URL('../engine/service/http.mjs', import.meta.url), 'utf8');
  assert.match(http, /frame-src blob: 'self'; img-src 'self' blob:; style-src 'self'/);
  const builder = await readFile(new URL('../electron-builder.yml', import.meta.url), 'utf8');
  assert.match(builder, /^ {2}- gui\/\*\*$/m);
});

// ---- packages: the address of a package frame, the permissions flag of the spec, saving a file, the window's menu, and a new frame

const PACKAGE_FRAME = `${SERVICE}/widget-frame/${'cd'.repeat(32)}/index.html`;

test('a package address is accepted as a frame address, and nothing else after the token is', () => {
  assert.equal(validateWidgetSpec(spec({ frameUrl: PACKAGE_FRAME }), SERVICE).frameUrl, PACKAGE_FRAME);
  assert.equal(validateWidgetSpec(spec({ frameUrl: FRAME }), SERVICE).frameUrl, FRAME, 'a single-file address still is');
  for (const bad of [
    `${SERVICE}/widget-frame/${'cd'.repeat(32)}/other.html`, `${SERVICE}/widget-frame/${'cd'.repeat(32)}/index.html?x=1`, `${SERVICE}/widget-frame/${'cd'.repeat(32)}/index.html#a`,
    `${SERVICE}/widget-frame/${'cd'.repeat(32)}/index.html/more`, `${SERVICE}/widget-frame/${'cd'.repeat(32)}/sub/index.html`, `${SERVICE}/widget-frame/${'cd'.repeat(32)}/`,
    `${SERVICE}/widget-frame/${'cd'.repeat(32)}/index.HTML`, `${SERVICE}/widget-frame/${'cd'.repeat(32)}/../index.html`, `${SERVICE}/widget-frame/short/index.html`,
    `http://evil.test/widget-frame/${'cd'.repeat(32)}/index.html`, `${SERVICE}/widget-frame//index.html`,
  ]) {
    assert.throws(() => validateWidgetSpec(spec({ frameUrl: bad }), SERVICE), /frame address/, bad);
  }
});

test('a package can be detached: the main window\'s detach opens the window with the package address', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await f.detach({ frameUrl: PACKAGE_FRAME, permissions: true }), { ok: true, existing: false });
  const [win] = f.widgets();
  const page = await f.handlers.get(`hivem1nd:widget-window:spec`)(f.fromWindow(win));
  assert.equal(page.frameUrl, PACKAGE_FRAME);
  assert.equal(page.permissions, true);
});

test('the spec says whether the widget has permissions, a boolean, and nothing else is taken', () => {
  assert.equal(validateWidgetSpec(spec({ permissions: true }), SERVICE).permissions, true);
  assert.equal(validateWidgetSpec(spec({ permissions: false }), SERVICE).permissions, false);
  assert.equal(validateWidgetSpec(spec(), SERVICE).permissions, false, 'a spec that does not say has none');
  for (const bad of ['yes', 1, 0, null, {}, []]) assert.throws(() => validateWidgetSpec(spec({ permissions: bad }), SERVICE), /permissions flag/, JSON.stringify(bad));
});

const ZIPBYTES = (extra = 4) => { const bytes = new Uint8Array(extra); bytes.set([0x50, 0x4b, 0x03, 0x04].slice(0, Math.min(4, extra))); return bytes; };

async function folder(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-downloads-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('save takes only a ZIP of 4 to 50,000,000 bytes, names the file itself, and writes into Downloads', async (t) => {
  const dir = await folder(t);
  const f = await fixture(t, { downloads: dir });
  const save = (request) => f.handlers.get('hivem1nd:widget-save')(f.fromMain(), request);
  const refused = [
    { name: 'Radio', bytes: new Uint8Array([1, 2, 3, 4, 5]) }, { name: 'Radio', bytes: ZIPBYTES(3) }, { name: 'Radio', bytes: new Uint8Array(0) },
    { name: 'Radio', bytes: ZIPBYTES(50_000_001) }, { name: 'Radio', bytes: 'PK\x03\x04 text' }, { name: 'Radio', bytes: [0x50, 0x4b, 0x03, 0x04] }, { name: 'Radio' }, null, 'Radio', 7,
    { name: 'Radio', bytes: new Uint8Array([0x50, 0x4b, 0x05, 0x06, 1, 2]) },
  ];
  for (const [index, request] of refused.entries()) assert.deepEqual(await save(request), { saved: false }, `refused request ${index}`);
  assert.deepEqual(await readdir(dir), [], 'nothing was written for any of them');
  const result = await save({ name: 'Radio', bytes: ZIPBYTES(4) });
  assert.deepEqual(Object.keys(result).sort(), ['id', 'name', 'saved']);
  assert.equal(result.saved, true);
  assert.equal(result.name, 'Radio.m1w');
  assert.match(result.id, /^[0-9a-f]{32}$/);
  assert.equal((await stat(path.join(dir, 'Radio.m1w'))).size, 4);
  assert.deepEqual([...await readFile(path.join(dir, 'Radio.m1w'))], [0x50, 0x4b, 0x03, 0x04]);
  const big = await save({ name: 'Big', bytes: ZIPBYTES(50_000_000) });
  assert.equal(big.saved, true);
  assert.equal((await stat(path.join(dir, 'Big.m1w'))).size, 50_000_000);
  const view = ZIPBYTES(12).subarray(0, 8);
  assert.equal((await save({ name: 'View', bytes: view })).saved, true, 'a view of a bigger buffer is read by its own bounds');
  assert.equal((await save({ name: 'Buffer', bytes: Buffer.from([0x50, 0x4b, 0x03, 0x04, 9]) })).saved, true);
  assert.equal((await save({ name: 'Buffer', bytes: ZIPBYTES(4).buffer })).saved, true, 'an ArrayBuffer too');
});

test('the file name is made by the main process from letters, digits, spaces, - and _ and never leaves the Downloads folder', async (t) => {
  const dir = await folder(t);
  const f = await fixture(t, { downloads: dir });
  const save = (name) => f.handlers.get('hivem1nd:widget-save')(f.fromMain(), { name, bytes: ZIPBYTES(4) });
  for (const [given, made] of [
    ['!!!***', 'widget.m1w'], ['', 'widget.m1w'], [undefined, 'widget.m1w'], [42, 'widget.m1w'], ['..', 'widget.m1w'], ['../../evil', 'evil.m1w'], ['..\\..\\evil', 'evil.m1w'],
    ['a/b\\c', 'abc.m1w'], ['Mi radio_1-b', 'Mi radio_1-b.m1w'], ['  padded   name  ', 'padded name.m1w'], ['C:\\Windows\\x', 'CWindowsx.m1w'], ['con', 'widget.m1w'], ['NUL', 'widget.m1w'],
    ['Radio.exe', 'Radioexe.m1w'], ['x'.repeat(100), `${'x'.repeat(60)}.m1w`], ['Reloj de Bogotá', 'Reloj de Bogotá.m1w'], ['line\nbreak', 'linebreak.m1w'],
  ]) {
    const result = await save(given);
    assert.equal(result.name, made, JSON.stringify(given));
    assert.deepEqual(await readdir(dir), [made], 'one file, in the folder, under that name');
    await rm(path.join(dir, made));
  }
  assert.equal(widgetFileName('  '), 'widget');
  for (const name of await readdir(dir)) assert.match(name, /^[\p{L}\p{N} _-]+\.m1w$/u);
  assert.deepEqual(await readdir(path.dirname(dir)).then((names) => names.filter((name) => name === 'evil.m1w')), []);
});

test('an existing file is never written over: the next free name takes a number, up to (99), then nothing is saved', async (t) => {
  const dir = await folder(t);
  const f = await fixture(t, { downloads: dir });
  const save = () => f.handlers.get('hivem1nd:widget-save')(f.fromMain(), { name: 'Radio', bytes: ZIPBYTES(4) });
  await writeFile(path.join(dir, 'Radio.m1w'), 'mine');
  assert.equal((await save()).name, 'Radio (2).m1w');
  assert.equal((await save()).name, 'Radio (3).m1w');
  assert.equal(await readFile(path.join(dir, 'Radio.m1w'), 'utf8'), 'mine', 'the first file is untouched');
  for (let n = 4; n <= 99; n += 1) await writeFile(path.join(dir, `Radio (${n}).m1w`), 'mine');
  assert.equal((await readdir(dir)).length, 99);
  await writeFile(path.join(dir, 'Radio (100).m1w'), 'mine');
  assert.deepEqual(await save(), { saved: false });
  assert.equal((await readdir(dir)).length, 100, 'no hundredth file was made');
  assert.equal(await readFile(path.join(dir, 'Radio (99).m1w'), 'utf8'), 'mine');
  // A folder that cannot be written to is a failure, not a throw.
  const gone = await fixture(t, { downloads: path.join(dir, 'does', 'not', 'exist') });
  assert.deepEqual(await gone.handlers.get('hivem1nd:widget-save')(gone.fromMain(), { name: 'Radio', bytes: ZIPBYTES(4) }), { saved: false });
});

test('save is taken from the verified main window only: a subframe, a widget window or a stranger is refused', async (t) => {
  const dir = await folder(t);
  const f = await fixture(t, { downloads: dir });
  await f.detach();
  const [win] = f.widgets();
  const request = { name: 'Radio', bytes: ZIPBYTES(4) };
  const save = f.handlers.get('hivem1nd:widget-save');
  assert.throws(() => save({ sender: f.main.webContents, senderFrame: { url: VIEWER } }, request), /verified local Map/);
  assert.throws(() => save(f.fromWindow(win), request), /verified local Map/);
  assert.throws(() => save({ sender: Object.assign(new EventEmitter(), { mainFrame: { url: VIEWER } }), senderFrame: { url: VIEWER } }, request), /verified local Map/);
  assert.deepEqual(await readdir(dir), []);
  for (const name of ['hivem1nd:widget-reveal', 'hivem1nd:widget-reload']) {
    assert.throws(() => f.handlers.get(name)(f.fromWindow(win), {}), /verified local Map/, name);
  }
});

test('reveal shows a file this process saved, by its id, and nothing for any other value; only the last twenty are kept', async (t) => {
  const dir = await folder(t);
  const f = await fixture(t, { downloads: dir });
  const save = (name) => f.handlers.get('hivem1nd:widget-save')(f.fromMain(), { name, bytes: ZIPBYTES(4) });
  const reveal = (value) => f.handlers.get('hivem1nd:widget-reveal')(f.fromMain(), value);
  const first = await save('First');
  assert.equal(await reveal(first.id), true);
  assert.deepEqual(f.revealed, [path.join(dir, 'First.m1w')]);
  for (const value of ['nope', '', 7, null, undefined, {}, [first.id], path.join(dir, 'First.m1w'), '../x', first.id.toUpperCase()]) assert.equal(await reveal(value), false, String(value));
  assert.equal(f.revealed.length, 1, 'no other value shows anything');
  const ids = [first.id];
  for (let n = 1; n < 21; n += 1) ids.push((await save(`Name ${n}`)).id);
  assert.equal(await reveal(first.id), false, 'the first of twenty-one is forgotten');
  assert.equal(await reveal(ids[1]), true);
  assert.equal(await reveal(ids[20]), true);
  assert.equal(new Set(ids).size, 21, 'every id is its own');
});

test('reload gives a detached window the address of a new frame, checked as a detach checks it, and an unknown window nothing', async (t) => {
  const f = await fixture(t);
  await f.detach({ frameUrl: PACKAGE_FRAME });
  const [win] = f.widgets();
  const reload = (request, from = f.fromMain()) => f.handlers.get('hivem1nd:widget-reload')(from, request);
  const next = `${SERVICE}/widget-frame/${'ef'.repeat(32)}/index.html`;
  assert.equal(await reload({ key: 'chat-1:cart', frameUrl: next }), true);
  assert.deepEqual(win.webContents.sent.filter(([channel]) => channel.endsWith(':frame')), [['hivem1nd:widget-window:frame', { frameUrl: next, load: 1 }]]);
  const page = await f.handlers.get('hivem1nd:widget-window:spec')(f.fromWindow(win));
  assert.equal(page.frameUrl, next, 'a page that asks again gets the new address');
  assert.equal(await reload({ key: 'chat-9:none', frameUrl: next }), false, 'an unknown key');
  assert.equal(win.webContents.sent.filter(([channel]) => channel.endsWith(':frame')).length, 1);
  for (const bad of [
    `http://evil.test/widget-frame/${'ef'.repeat(32)}/index.html`, `${SERVICE}/widget-frame/${'ef'.repeat(32)}/other.html`, `${SERVICE}/widget-frame/${'ef'.repeat(32)}/index.html?x=1`,
    `${SERVICE}/api/v1/chats`, 'not a url', 7, null, `${SERVICE}/widget-frame/short`,
  ]) assert.throws(() => reload({ key: 'chat-1:cart', frameUrl: bad }), /frame address/, String(bad));
  assert.throws(() => reload({ key: 'chat-9:none', frameUrl: 'http://evil.test/x' }), /frame address/, 'a foreign address is refused before the key is looked at');
  assert.throws(() => reload({ frameUrl: next }), /reload/);
  assert.throws(() => reload(null), /reload/);
  assert.equal(win.webContents.sent.filter(([channel]) => channel.endsWith(':frame')).length, 1);
});

// The menu a detached window asks for: drawn natively by the main process, so it needs a window that is shown (not the hidden mode).
const LABELS = { permissions: 'Permissions', export: 'Export' };

async function menuFixture(t, over = {}, detach = {}) {
  const f = await fixture(t, { hidden: false, ...over });
  let clock = 1_000_000;
  t.mock.method(Date, 'now', () => clock);
  await f.detach({ frameUrl: PACKAGE_FRAME, ...detach });
  const [win] = f.widgets();
  const ask = (request, from = f.fromWindow(win)) => f.handlers.get('hivem1nd:widget-window:menu')(from, request);
  return { ...f, win, ask, advance: (ms) => { clock += ms; } };
}
const labelsOf = (template) => template.map((entry) => (entry.type === 'separator' ? '--' : entry.label));

test('the window\'s menu is a native menu on that window: the widget\'s items, a separator, Permissions only for a package that declares sites, then Export', async (t) => {
  const f = await menuFixture(t, {}, { permissions: true });
  const answer = f.ask({ items: [{ id: 'refresh', text: 'Refresh' }, { id: 'city', text: 'Change city', icon: 'refresh' }], labels: LABELS });
  assert.equal(f.menus.length, 1);
  assert.deepEqual(labelsOf(f.menus[0]), ['Refresh', 'Change city', '--', 'Permissions', 'Export']);
  assert.equal(f.popups[0].window, f.win, 'it opens on the window it was asked from');
  f.menus[0][0].click();
  assert.deepEqual(await answer, { kind: 'item', id: 'refresh' });
  f.advance(2000);
  f.ask({ items: [], labels: LABELS });
  assert.deepEqual(labelsOf(f.menus[1]), ['Permissions', 'Export'], 'no separator when the widget added nothing');
  f.advance(2000);
  const plain = await menuFixture(t, {}, { permissions: false });
  plain.ask({ items: [{ id: 'a', text: 'A' }], labels: LABELS });
  assert.deepEqual(labelsOf(plain.menus[0]), ['A', '--', 'Export']);
  plain.advance(2000);
  plain.ask({ items: undefined, labels: { permissions: 'Permisos', export: 'Exportar' } });
  assert.deepEqual(labelsOf(plain.menus[1]), ['Exportar']);
});

test('the menu\'s three answers: a widget item, Permissions and Export handed to the app window, and no choice', async (t) => {
  const f = await menuFixture(t, {}, { permissions: true });
  const mainCalls = () => f.main.calls.map(([name]) => name);
  let answer = f.ask({ items: [{ id: 'favorite', text: 'Add to favorites' }], labels: LABELS });
  f.menus[0][0].click();
  assert.deepEqual(await answer, { kind: 'item', id: 'favorite' });
  assert.deepEqual(f.relayed(), [], 'a widget\'s own item is not the app window\'s business');
  f.advance(1500);
  answer = f.ask({ items: [], labels: LABELS });
  const before = f.main.calls.length;
  f.menus[1].find((entry) => entry.label === 'Permissions').click();
  assert.deepEqual(await answer, { kind: 'host' });
  assert.deepEqual(f.relayed(), [{ type: 'permissions', key: 'chat-1:cart', id: 'cart', chatId: 'chat-1' }]);
  assert.deepEqual(f.main.calls.slice(before).map(([name]) => name), ['show', 'focus'], 'the app window comes to the front');
  f.advance(1500);
  answer = f.ask({ items: [], labels: LABELS });
  const focused = mainCalls().length;
  f.menus[2].find((entry) => entry.label === 'Export').click();
  assert.deepEqual(await answer, { kind: 'host' });
  assert.deepEqual(f.relayed().at(-1), { type: 'export', key: 'chat-1:cart', id: 'cart', chatId: 'chat-1' });
  assert.equal(mainCalls().length, focused, 'Export saves in the background: the window does not move');
  f.advance(1500);
  answer = f.ask({ items: [], labels: LABELS });
  f.popups[3].callback();
  assert.deepEqual(await answer, { kind: 'none' });
  assert.equal(MENU_CLOSE_WAIT_MS, 100);
  f.advance(1500);
  answer = f.ask({ items: [{ id: 'a', text: 'A' }], labels: LABELS });
  f.popups[4].callback();
  f.menus[4][0].click();
  assert.deepEqual(await answer, { kind: 'item', id: 'a' }, 'a choice that arrives with the close still counts');
  assert.equal(f.relayed().length, 2);
});

test('the menu is taken only from the page of the window it belongs to, and with items and labels within their limits', async (t) => {
  const f = await menuFixture(t, {}, { permissions: true });
  const stranger = { sender: Object.assign(new EventEmitter(), { mainFrame: { url: PAGE } }), senderFrame: { url: PAGE } };
  assert.throws(() => f.ask({ items: [], labels: LABELS }, stranger), /widget window is required/);
  assert.throws(() => f.ask({ items: [], labels: LABELS }, f.fromMain()), /widget window is required/);
  assert.throws(() => f.ask({ items: [], labels: LABELS }, { sender: f.win.webContents, senderFrame: { url: PAGE } }), /widget window is required/);
  f.win.webContents.mainFrame.url = 'http://evil.test/app/widget-window.html';
  assert.throws(() => f.ask({ items: [], labels: LABELS }), /widget window is required/, 'a window showing another page');
  f.win.webContents.mainFrame.url = PAGE;
  assert.equal(f.menus.length, 0);
  for (const bad of [
    { items: [], labels: { permissions: 'x'.repeat(500), export: 'Export' } }, { items: [], labels: { permissions: 'P', export: 'x'.repeat(41) } }, { items: [], labels: { permissions: 'P' } },
    { items: [], labels: { permissions: 'P', export: '   ' } }, { items: [], labels: { permissions: 7, export: 'E' } }, { items: [], labels: 'P/E' }, { items: [] }, null, 'menu', [],
  ]) assert.throws(() => f.ask(bad), /menu/, JSON.stringify(bad)?.slice(0, 60));
  assert.equal(f.menus.length, 0, 'none of them opened a menu');
  f.advance(1500);
  const nine = Array.from({ length: 9 }, (_, index) => ({ id: `item-${index}`, text: `Item ${index}` }));
  f.ask({ items: [...nine, { id: 'tenth', text: 'Tenth' }], labels: LABELS });
  assert.deepEqual(labelsOf(f.menus[0]).slice(0, 9), [...nine.slice(0, 8).map((item) => item.text), '--']);
  assert.equal(f.menus[0].length, 8 + 1 + 2, 'eight items, a separator, Permissions and Export');
  f.advance(1500);
  f.ask({ items: [{ id: 'Bad Id', text: 'No' }, { id: 'long', text: 'x'.repeat(41) }, { id: 'empty', text: '  ' }, { id: 'ok', text: '  Fine  ' }, { id: 7, text: 'No' }, null, 'x', { id: 'num', text: 5 }], labels: LABELS });
  assert.deepEqual(labelsOf(f.menus[1]), ['Fine', '--', 'Permissions', 'Export']);
  assert.deepEqual(checkedMenuEntries('x'), []);
  assert.deepEqual(checkedMenuEntries([{ id: 'a', text: '<b>x</b>', icon: 'play' }]), [{ id: 'a', text: '<b>x</b>' }], 'text stays text and a native menu draws no icon');
});

test('in the hidden mode no menu opens, and a second menu within a second of the first is refused', async (t) => {
  const hidden = await fixture(t);
  await hidden.detach({ permissions: true });
  const [win] = hidden.widgets();
  const answer = await hidden.handlers.get('hivem1nd:widget-window:menu')(hidden.fromWindow(win), { items: [{ id: 'a', text: 'A' }], labels: LABELS });
  assert.deepEqual(answer, { kind: 'none' });
  assert.equal(hidden.menus.length + hidden.popups.length, 0);
  const f = await menuFixture(t, {}, { permissions: true });
  f.ask({ items: [], labels: LABELS });
  assert.equal(f.menus.length, 1);
  f.advance(999);
  assert.deepEqual(await f.ask({ items: [], labels: LABELS }), { kind: 'none' });
  assert.equal(f.menus.length, 1, 'the second call within the second opened nothing');
  f.advance(1);
  f.ask({ items: [], labels: LABELS });
  assert.equal(f.menus.length, 2, 'a second after the first, another is allowed');
  // The count is kept for each window.
  await f.detach({ id: 'other', permissions: true, frameUrl: `${SERVICE}/widget-frame/${'ee'.repeat(32)}/index.html` });
  const second = f.widgets()[1];
  f.ask({ items: [], labels: LABELS }, f.fromWindow(second));
  assert.equal(f.menus.length, 3);
});

test('a window with a menu open that closes with the main window leaves no menu to answer', async (t) => {
  const f = await menuFixture(t, {}, { permissions: true });
  f.win.destroy();
  assert.throws(() => f.ask({ items: [], labels: LABELS }), /widget window is required/);
});

// ---- the page: a menu through the main process, and a new frame in place of the old one

test('the page asks the main process for the widget\'s menu with the checked items and its two labels, and a choice goes back to the frame', async () => {
  const s = pageSetup({ menuAnswer: { kind: 'item', id: 'refresh' } });
  const page = await s.created.start();
  const frame = page.entry.iframe;
  frame.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 200 });
  s.document.activeElement = frame;
  say(s, page, { type: 'menu', x: 20, y: 30, items: [{ id: 'refresh', text: 'Refresh' }, { id: 'Bad Id', text: 'No' }] });
  await tick(); await tick();
  assert.deepEqual(s.menus, [{ items: [{ id: 'refresh', text: 'Refresh' }], labels: { permissions: 'Permissions', export: 'Export' } }]);
  assert.deepEqual(frame.posted.at(-1), { onem1nd: 1, type: 'menu-select', id: 'refresh' });
  assert.equal(of(s, 'send').length, 0);
});

test('the page draws no request and no line, and the menu is in Spanish when the app is', async () => {
  const s = pageSetup({ language: 'es' });
  const page = await s.created.start();
  say(s, page, { type: 'ready' });
  s.document.activeElement = page.entry.iframe;
  say(s, page, { type: 'menu', x: 1, y: 1, items: [] });
  await tick();
  assert.deepEqual(s.menus[0].labels, { permissions: 'Permisos', export: 'Exportar' });
  assert.equal(page.node.querySelectorAll('[data-widget-access], [data-widget-strip]').length, 0);
  const source = await readFile(new URL('../gui/app/widget-window.mjs', import.meta.url), 'utf8');
  assert.equal(/createAccessStrip|renderAsk|renderRefused|setAccess|openPermissions|saveWidgetFile|widget-access/.test(source), false, 'the page imports none of the screens');
  assert.equal(/fetch\(|request\(|mintFrame|Authorization|localStorage|sessionStorage|XMLHttpRequest|perform\(/.test(source), false, 'and still has no credential and no API');
});

test('a choice other than a widget\'s own item, or a main process that fails, leaves the frame alone', async () => {
  for (const answer of [{ kind: 'host' }, { kind: 'none' }, { kind: 'item', id: 7 }, null, 'item']) {
    const s = pageSetup({ menuAnswer: answer });
    const page = await s.created.start();
    s.document.activeElement = page.entry.iframe;
    say(s, page, { type: 'menu', x: 1, y: 1, items: [{ id: 'a', text: 'A' }] });
    await tick(); await tick();
    assert.equal(page.entry.iframe.posted.some((entry) => entry.type === 'menu-select'), false, JSON.stringify(answer));
  }
  const s = pageSetup();
  s.bridge.menu = async () => { throw new Error('refused'); };
  const page = await s.created.start();
  s.document.activeElement = page.entry.iframe;
  say(s, page, { type: 'menu', x: 1, y: 1, items: [] });
  await tick(); await tick();
  assert.equal(page.entry.iframe.posted.some((entry) => entry.type === 'menu-select'), false);
  const bare = pageSetup();
  delete bare.bridge.menu;
  const barePage = await bare.created.start();
  bare.document.activeElement = barePage.entry.iframe;
  say(bare, barePage, { type: 'menu', x: 1, y: 1, items: [] });
  await tick();
});

test('a new address from the main process mounts a new frame in place of the old one, and the old one is let go', async () => {
  const s = pageSetup({ widget: { frameUrl: PACKAGE_FRAME } });
  const page = await s.created.start();
  assert.equal(s.framed.length, 1);
  const old = page.entry.iframe;
  say(s, page, { type: 'ready' });
  assert.equal(page.node.attributes['data-widget-load'], 'ready');
  const next = `${SERVICE}/widget-frame/${'ef'.repeat(32)}/index.html`;
  s.framed[0]({ frameUrl: next, load: 1 });
  const fresh = page.entry.iframe;
  assert.notEqual(fresh, old);
  assert.equal(fresh.attributes.src, next);
  assert.deepEqual(fresh.attributes, { src: next, sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', allow: '', title: 'Cart preview' });
  assert.equal(old.parentNode, null, 'the old frame is gone from the page');
  assert.equal(page.node.children.at(-1).children.filter((node) => node.tagName === 'IFRAME').length, 1, 'one frame in the body');
  assert.equal(page.node.attributes['data-widget-load'], 'loading', 'the new frame loads again');
  s.win.emit(old.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(page.node.attributes['data-widget-load'], 'loading', 'a message from the old frame is not heard');
  say(s, page, { type: 'ready' });
  assert.equal(page.node.attributes['data-widget-load'], 'ready');
  assert.equal(fresh.posted[0].type, 'init', 'the new frame gets its init');
  assert.equal(s.win.listeners.message.length, 1, 'one channel: the old one was disposed');
  for (const bad of [{ frameUrl: 7, load: 1 }, { load: 1 }, {}, null, 'x', undefined]) s.framed[0](bad);
  assert.equal(page.entry.iframe, fresh, 'an address that is not text changes nothing');
});

test('an own-chrome widget that falls back to the container starts clean with the new frame', async () => {
  const s = pageSetup({ widget: { chrome: 'own', frameUrl: PACKAGE_FRAME } });
  const page = await s.created.start();
  say(s, page, { type: 'ready' });
  s.win.advance(3001);
  assert.equal(page.entry.state, 'ready');
  assert.equal(page.entry.fallback, true);
  s.calls.length = 0;
  s.framed[0]({ frameUrl: `${SERVICE}/widget-frame/${'ef'.repeat(32)}/index.html`, load: 1 });
  assert.equal(page.entry.state, 'loading');
  assert.equal(page.entry.fallback, false);
  assert.equal(of(s, 'resize').length, 1, 'the window goes back to the size of an own-chrome widget');
});

test('the page lets go of the main process\'s news about frames when it is disposed', async () => {
  const s = pageSetup();
  await s.created.start();
  assert.equal(s.framed.length, 1);
  s.created.dispose();
  assert.equal(s.framed.length, 0);
});

// ---- the app window's side of a detached package

const PKG = '00000009-6f4e-4a4b-9a4c-2f1d3c5b7a90.m1w';
let detachedHashes = 0;
const SITES = ['https://stream.example.fm', 'https://cdn.example.fm'];
const ENVELOPE = { contract: 'hivem1nd-gui-v3', meta: { requestId: 'r1', readAt: '2026-11-18T10:00:00.000Z', eventCursor: 0, sync: 'local' }, data: {} };

function packageLayer(extra = {}) {
  const hash = (++detachedHashes).toString(16).padStart(64, 'd');
  const calls = [];
  let granted = [];
  let decided = false;
  let minted = 0;
  const api = createApi({
    location: { origin: ORIGIN, pathname: '/', search: '', hash: '#session=token-1' },
    history: { state: null, replaceState() {} },
    createObjectURL: () => 'blob:1', revokeObjectURL() {},
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (String(url).endsWith('/package')) return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]), { status: 200, headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="Radio.m1w"' } });
      if (init.method === 'PUT') { granted = JSON.parse(init.body).network; decided = true; }
      if (init.method === 'GET' && String(url).endsWith('/widgets/grants')) {
        const grants = decided ? [{ hash, name: 'Radio', network: granted, at: '2026-11-18T10:00:00.000Z', by: 'desktop' }] : [];
        return new Response(JSON.stringify({ ...ENVELOPE, data: { grants } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify(ENVELOPE), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  const saved = [];
  const s = layerSetup({
    api,
    mint: async () => { minted += 1; return { url: `${ORIGIN}/widget-frame/${String(minted).padStart(64, '0')}/index.html`, package: true, permissions: { network: SITES, networkReason: 'To play the stations you pick.' }, granted, decided }; },
    ...extra,
  });
  return { ...s, api, hash, apiCalls: calls, saved, mints: () => minted };
}

async function detachPackage(s, { hash = s.hash } = {}) {
  s.layer.arrive('chat-1', [{ assetId: PKG, label: 'Radio', id: 'radio', height: null, hash, widget: { display: 'floating', detachable: true } }]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  byAction(entry.titleBar, 'detach').fire('click');
  await tick(); await tick();
  return entry;
}

test('the spec a package is detached with says it has permissions; a single-file widget\'s says it has none', async () => {
  const s = packageLayer();
  const entry = await detachPackage(s);
  assert.equal(entry.detached, true);
  const given = s.calls.find(([name]) => name === 'detach')[1];
  assert.equal(given.permissions, true);
  assert.equal(given.frameUrl, `${ORIGIN}/widget-frame/${'2'.padStart(64, '0')}/index.html`);
  assert.equal(given.size.height, 300, 'the strip is not part of what the desktop is given');
  const plain = layerSetup();
  const one = await openOne(plain);
  byAction(one.titleBar, 'detach').fire('click');
  await tick(); await tick();
  assert.equal(plain.calls.find(([name]) => name === 'detach')[1].permissions, false);
  assert.doesNotThrow(() => validateWidgetSpec({ ...given, x: 10, y: 10, frameUrl: given.frameUrl.replace(ORIGIN, SERVICE) }, SERVICE));
});

test('Permissions chosen in the detached window opens the dialog in the app window, and Export saves the file', async () => {
  const s = packageLayer();
  await detachPackage(s);
  s.listeners[0]({ type: 'permissions', key: 'chat-1:radio', chatId: 'chat-1', id: 'radio' });
  await tick(); await tick(); await tick();
  const dialog = s.document.querySelector('dialog');
  assert.ok(dialog, 'the dialog opens in the app window');
  assert.equal(dialog.open, true);
  assert.equal(find(dialog, (node) => node.tagName === 'H2').textContent, 'Radio permissions');
  assert.deepEqual(dialog.querySelectorAll('[role="switch"]').map((node) => node.attributes['aria-checked']), ['false', 'false']);
  s.listeners[0]({ type: 'export', key: 'chat-1:radio', chatId: 'chat-1', id: 'radio' });
  await tick(); await tick(); await tick();
  assert.equal(s.apiCalls.some((call) => String(call.url) === `${ORIGIN}/api/v1/chats/chat-1/widgets/${PKG}/package`), true);
  // Events for a window that is not detached, or one nobody knows, do nothing.
  const before = s.apiCalls.length;
  s.listeners[0]({ type: 'export', key: 'chat-9:none', chatId: 'chat-9', id: 'none' });
  s.listeners[0]({ type: 'permissions', chatId: 'chat-9', id: 'none' });
  await tick();
  assert.equal(s.apiCalls.length, before);
});


test('what the person allowed changing mints the detached widget again and gives the desktop window the new address', async () => {
  const s = packageLayer({ held() {} });
  const { token } = await detachPackage(s);
  s.listeners[0]({ type: 'ready', chatId: 'chat-1', id: 'radio', token, count: 1 });
  const first = s.mints();
  assert.equal(s.calls.some(([name]) => name === 'reload'), false);
  const { setAccess } = await import('../gui/app/widget-access.mjs');
  assert.equal(await setAccess(s.api, s.hash, []), true);
  await tick(); await tick(); await tick();
  assert.equal(s.calls.some(([name]) => name === 'reload'), false, 'nothing was granted before, so the desktop window keeps its frame');
  assert.equal(s.mints(), first);
  assert.equal(await setAccess(s.api, s.hash, SITES), true);
  await tick(); await tick(); await tick();
  const reloads = s.calls.filter(([name]) => name === 'reload');
  assert.equal(reloads.length, 1);
  assert.equal(token, s.calls.find(([name]) => name === 'detach')[1].token);
  assert.match(token, /^[A-Za-z0-9_-]{8,64}$/);
  assert.deepEqual(reloads[0][1], {
    key: 'chat-1:radio', frameUrl: `${ORIGIN}/widget-frame/${String(first + 1).padStart(64, '0')}/index.html`,
    token, at: { file: 1, grant: 4, address: 5 }, count: 1,
  });
  assert.equal(s.mints(), first + 1);
  assert.equal(await setAccess(s.api, s.hash, SITES), true);
  await tick(); await tick(); await tick();
  assert.equal(s.calls.filter(([name]) => name === 'reload').length, 1, 'the same sites again: no new frame');
  assert.equal(await setAccess(s.api, s.hash, []), true);
  await tick(); await tick(); await tick();
  assert.equal(s.calls.filter(([name]) => name === 'reload').length, 2, 'taken back: the window starts again without the internet');
});

test('a detached widget that was closed is not minted again when the access of its package changes', async () => {
  const s = packageLayer();
  const entry = await detachPackage(s);
  s.listeners[0]({ type: 'close', chatId: 'chat-1', id: 'radio', minimized: false, barText: '' });
  const { setAccess } = await import('../gui/app/widget-access.mjs');
  const before = s.mints();
  await setAccess(s.api, s.hash, SITES);
  await tick(); await tick(); await tick();
  assert.equal(s.mints(), before, 'a closed widget is not asked again');
  assert.equal(s.calls.some(([name]) => name === 'reload'), false);
  assert.equal(entry.removed, true);
});

// ---- the corrections of the full QA

test('the main process checks a detach spec as strictly as the part contract: the chat and asset patterns, the address to its path, the controls', async (t) => {
  const f = await fixture(t);
  const bad = [
    { chatId: 'chat 1' }, { chatId: 'a/b' }, { chatId: 'a..b/c' }, { chatId: 'x'.repeat(181) }, { chatId: 'café' },
    { assetId: asset(1).toUpperCase() }, { assetId: asset(1).replace('.html', '.png') }, { assetId: asset(1).replace('.html', '.zip') }, { assetId: 'chooser.html' }, { assetId: `x${asset(1)}` },
    { frameUrl: `${FRAME}?` }, { frameUrl: `${FRAME}#` }, { frameUrl: `${FRAME}/index.html?` }, { frameUrl: `${FRAME}/index.html#` }, { frameUrl: `${FRAME}/other.html` },
    { controls: [{ id: 'a', kind: 'button', icon: 'rocket' }] }, { controls: [{ id: 'a', kind: 'button', icon: 'Play' }] }, { controls: [{ id: 'a', kind: 'button', icon: 'rocket', text: 'x' }] },
    { controls: [{ id: 'a', kind: 'button', icon: 'play' }, { id: 'a', kind: 'toggle', icon: 'check' }] },
    { controls: [{ id: 'a', kind: 'select' }] }, { controls: [{ id: 'a', kind: 'select', options: [] }] },
    { controls: [{ id: 'a', kind: 'select', options: Array.from({ length: 9 }, (_, n) => `o${n}`) }] },
    { controls: [{ id: 'a', kind: 'select', options: ['x'.repeat(41)] }] },
    { controls: [{ id: 'a', kind: 'button' }] }, { controls: [{ id: 'a', kind: 'toggle', text: '' }] },
    { controls: [{ id: 'a', kind: 'button', text: 'x'.repeat(25) }] }, { controls: [{ id: 'a', kind: 'button', text: 'two\nlines' }] },
    { controls: [{ id: 'a', kind: 'button', icon: 'play', options: ['x'] }] }, { controls: [{ id: 'a', kind: 'button', icon: 'play', selected: 'yes' }] },
    { controls: [{ id: 'a', kind: 'button', icon: 'play', handler: 'x' }] }, { controls: [{ id: 'A b', kind: 'button', icon: 'play' }] },
  ];
  for (const over of bad) await assert.rejects(async () => f.detach(over), /refused/, JSON.stringify(over).slice(0, 80));
  assert.equal(f.widgets().length, 0);
  for (const over of [
    { chatId: 'Chat_1-b' }, { assetId: asset(1).replace('.html', '.m1w') }, { frameUrl: `${FRAME}/index.html` },
    { controls: [{ id: 'a', kind: 'button', icon: 'play', text: '', options: [], selected: false }, { id: 'b', kind: 'select', icon: 'timer', options: ['1x', '2x'] }, { id: 'c', kind: 'toggle', text: 'Repeat', selected: true }] },
  ]) assert.doesNotThrow(() => validateWidgetSpec(spec(over), SERVICE), JSON.stringify(over).slice(0, 80));
});

test('the main process and the app say the same of a list of controls', () => {
  const kept = (list) => {
    const out = checkedControls(list);
    return out.length === list.length && out.every((control, at) => {
      const given = list[at];
      return control.id === given.id && control.kind === given.kind && control.icon === (given.icon ?? null) && control.text === (given.text ?? '')
        && control.selected === (given.selected === true) && JSON.stringify(control.options) === JSON.stringify(given.options ?? []);
    });
  };
  const accepted = (list) => { try { validateWidgetSpec(spec({ controls: list }), SERVICE); return true; } catch { return false; } };
  const icons = WIDGET_ICON_NAMES.map((icon, n) => ({ id: `i${n}`, kind: 'button', icon }));
  const cases = [
    [[], true],
    [[{ id: 'play', kind: 'button', icon: 'play' }], true],
    [[{ id: 'repeat', kind: 'toggle', text: 'Repeat', selected: true }], true],
    [[{ id: 'both', kind: 'button', icon: 'timer', text: 'Timer' }], true],
    [[{ id: 'speed', kind: 'select', icon: 'timer', options: ['1x', '2x'] }], true],
    [[{ id: 'speed', kind: 'select', options: Array.from({ length: 8 }, (_, n) => `o${n}`) }], true],
    [[{ id: 'a', kind: 'button', text: 'x'.repeat(24) }], true],
    [icons.slice(0, 6), true],
    [icons.slice(0, 7), false],
    [[{ id: 'a', kind: 'button', icon: 'play' }, { id: 'a', kind: 'toggle', icon: 'check' }], false],
    [[{ id: 'a', kind: 'button', icon: 'rocket' }], false],
    [[{ id: 'a', kind: 'button', icon: 'rocket', text: 'Go' }], false],
    [[{ id: 'a', kind: 'button' }], false],
    [[{ id: 'a', kind: 'toggle' }], false],
    [[{ id: 'a', kind: 'select' }], false],
    [[{ id: 'a', kind: 'select', options: [] }], false],
    [[{ id: 'a', kind: 'select', options: Array.from({ length: 9 }, (_, n) => `o${n}`) }], false],
    [[{ id: 'a', kind: 'select', options: ['x'.repeat(41)] }], false],
    [[{ id: 'a', kind: 'button', text: 'x'.repeat(25) }], false],
    [[{ id: 'a', kind: 'slider', icon: 'play' }], false],
    [[{ id: 'A b', kind: 'button', icon: 'play' }], false],
    [[{ id: '', kind: 'button', icon: 'play' }], false],
  ];
  assert.equal(icons.length, 20);
  for (const [list, expected] of cases) {
    assert.equal(kept(list), expected, `the app: ${JSON.stringify(list).slice(0, 90)}`);
    assert.equal(accepted(list), expected, `the main process: ${JSON.stringify(list).slice(0, 90)}`);
  }
  // What the app itself hands over (its own checked controls) is accepted as it is.
  assert.equal(accepted(checkedControls(cases[4][0])), true);
  assert.equal(accepted(checkedControls([{ id: 'a', kind: 'button', icon: 'play' }, { id: 'b', kind: 'toggle', text: 'Repeat', selected: true }])), true);
});

test('in the detached page a widget with its own design needs minimize, close and detach, and the wait starts at the first ready only', async () => {
  const own = { chrome: 'own', width: 340, height: 420, barWidth: 330, barHeight: 48, size: { width: 340, height: 420 } };
  const missing = pageSetup({ widget: own });
  const page = await missing.created.start();
  say(missing, page, { type: 'ready' });
  say(missing, page, { type: 'controls', minimize: true, close: true });
  missing.win.advance(2999);
  assert.equal(page.entry.fallback, false);
  missing.win.advance(2);
  assert.equal(page.entry.fallback, true, 'detach was not declared');
  assert.ok(page.entry.titleBar);

  const full = pageSetup({ widget: own });
  const kept = await full.created.start();
  say(full, kept, { type: 'ready' });
  say(full, kept, { type: 'controls', minimize: true, close: true, detach: true });
  full.win.advance(3001);
  assert.equal(kept.entry.fallback, false);

  const late = pageSetup({ widget: own });
  const slow = await late.created.start();
  say(late, slow, { type: 'ready' });
  late.win.advance(2000);
  say(late, slow, { type: 'ready' });
  late.win.advance(999);
  assert.equal(slow.entry.fallback, false);
  late.win.advance(1);
  assert.equal(slow.entry.fallback, true, '3 seconds after the first ready, not after the second');
});

test('a frame the app window asked for after the window was open, if it fails or is not ready in time, is not drawn as a failure: the page asks to attach', async () => {
  const NEXT = `${ORIGIN}/widget-frame/${'7'.repeat(64)}/index.html`;
  // The first frame and its replacements return to the app on error.
  const first = pageSetup();
  const opening = await first.created.start();
  opening.entry.iframe.fire('error');
  assert.equal(opening.entry.iframe, null);
  assert.deepEqual(of(first, 'attach'), [['attach']]);

  // A frame mounted after a reload that reports an error.
  const s = pageSetup();
  const page = await s.created.start();
  say(s, page, { type: 'ready' });
  s.framed[0]({ frameUrl: NEXT, load: 1 });
  assert.equal(page.entry.iframe.attributes.src, NEXT);
  page.entry.iframe.fire('error');
  assert.deepEqual(of(s, 'attach'), [['attach']], 'the widget goes back to the app');
  assert.notEqual(page.entry.state, 'failed', 'no failed state is drawn on the desktop');
  assert.notEqual(page.node.attributes['data-widget-load'], 'failed');

  // A frame mounted after a reload that is not ready in time.
  const late = pageSetup();
  const waiting = await late.created.start();
  say(late, waiting, { type: 'ready' });
  late.framed[0]({ frameUrl: NEXT, load: 1 });
  late.win.advance(8000);
  assert.deepEqual(of(late, 'attach'), [['attach']]);
  assert.notEqual(waiting.entry.state, 'failed');

  // One that is ready in time asks for nothing.
  const fine = pageSetup();
  const working = await fine.created.start();
  fine.framed[0]({ frameUrl: NEXT, load: 1 });
  say(fine, working, { type: 'ready' });
  fine.win.advance(20_000);
  assert.deepEqual(of(fine, 'attach'), []);
  assert.equal(working.entry.state, 'ready');
});
