import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const origin = 'https://example.invalid';
const key = 'chat:clock';
const url = n => origin + '/widget-frame/' + String(n).padStart(64, '0');
const item = { id: 'clock', assetId: '00000001-0000-4000-8000-000000000000.m1w', hash: 'a'.repeat(64), widget: { detachable: true } };
const spec = { ...item, chatId: 'chat', token: 'window_1', x: 0, y: 0, width: 300, height: 200,
  frameUrl: url(1), at: { file: 1, grant: 1, address: 1 } };
const notice = { key, token: spec.token, assetId: item.assetId, at: { file: 1, grant: 2, address: 1 }, dropBefore: 2 };
const replacement = { key, token: spec.token, at: { file: 1, grant: 2, address: 3 }, frameUrl: url(3) };

function fixture(t, { options = { enforceWithdrawal: true }, relay = () => {} } = {}) {
  const events = [], sent = [];
  let win;
  class Window extends EventEmitter {
    visible = false;
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      setWindowOpenHandler() {}, send: (...args) => sent.push(args),
    });
    constructor() { super(); win = this; }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin, confirmMounts: true, ...options,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send(_, event) { events.push(event); relay(event); } } }),
  });
  t.after(() => host.closeAll());
  const sender = () => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  let seq = 0, load;
  function mount(address) {
    load ??= host.specFor(sender()).load;
    host.message(sender(), 'mounted', [{ load, seq: ++seq, address }]);
  }
  return { host, events, sent, sender, mount, get win() { return win; } };
}

function assertFinished(w) {
  assert.equal(w.host.size(), 0);
  assert.equal(w.win.destroyed, true);
  assert.deepEqual(w.events.map(e => [e.type, e.token]), [['attach', spec.token]]);
  assert.throws(() => w.host.specFor(w.sender()), /widget window is required/);
  assert.equal(w.host.reload(replacement), false);
  assert.deepEqual(w.sent, []);
}

for (const mounted of [true, false]) {
  test('held returns the window to the app with ' + (mounted ? 'an older mount' : 'no mount report'), t => {
    const w = fixture(t);
    w.host.detach(spec);
    if (mounted) w.mount(spec.at.address);
    w.host.held(notice);
    assertFinished(w);
  });
}

test('a reload carrying a withdrawal finishes the record before accepting its replacement address', t => {
  const w = fixture(t);
  w.host.detach(spec);
  w.mount(spec.at.address);
  assert.equal(w.host.reload({ ...replacement, dropBefore: 2 }), false);
  assertFinished(w);
});

for (const cutoff of [2, 3]) {
  test('a late cutoff of ' + cutoff + ' preserves the replacement mounted at 3', t => {
    const w = fixture(t);
    w.host.detach(spec);
    w.mount(1);
    w.win.webContents.emit('did-finish-load');
    assert.equal(w.host.reload({ ...replacement, count: 1 }), true);
    w.mount(3);
    assert.equal(w.win.visible, true);
    assert.equal(w.host.held({ ...notice, dropBefore: cutoff, at: { ...replacement.at, grant: cutoff } }), true);
    assert.equal(w.win.visible, true);
    assert.equal(w.win.destroyed, false);
    assert.equal(w.host.size(), 1);
    assert.deepEqual(w.events.map(e => e.type), ['ready']);
    assert.deepEqual(w.sent, [[WIDGET_CHANNEL + 'frame', { frameUrl: url(3), load: 1, addressAt: 3 }]]);
  });
}

test('the default host sends only drop and keeps the record', t => {
  const w = fixture(t, { options: {} });
  w.host.detach(spec);
  w.mount(1);
  assert.equal(w.host.held(notice), true);
  assert.equal(w.host.size(), 1);
  assert.equal(w.win.destroyed, false);
  assert.deepEqual(w.events, []);
  assert.deepEqual(w.sent, [[WIDGET_CHANNEL + 'drop', 2]]);
});

test('a refused reload attaches back before the attach event, with one fresh app mint and no close debt', async t => {
  const board = dom(), mints = [], reloads = [], closes = [];
  const sites = ['https://clock.example'];
  let granted = sites, receive;
  const appMint = Promise.withResolvers();
  const w = fixture(t, { relay(event) { if (event.type !== 'attach') receive(event); } });
  const bridge = {
    onEvent(fn) { receive = fn; return () => {}; },
    detach: w.host.detach,
    held(message) { if (!message.dropBefore) w.host.held(message); },
    reload(message) {
      const answer = w.host.reload(message);
      reloads.push({ message, answer });
      return answer;
    },
    close(key, token) {
      const answer = w.host.release(key, token);
      closes.push([key, token, answer]);
      return answer;
    },
  };
  const layer = createWidgetLayer(board.document, {
    window: board.win, storage: () => board.storage, desktop: () => bridge, t: s => s, timeout: null,
    mint() {
      const result = { url: url(mints.length + 1), hash: item.hash, package: true, decided: true,
        granted: [...granted], permissions: { network: sites } };
      mints.push(result);
      return reloads.length ? appMint.promise.then(() => result) : result;
    },
  });
  t.after(() => layer.dispose());
  board.document.body.append(layer.element);
  layer.arrive('chat', [item]);
  await tick();
  const entry = layer.entry(key);
  byAction(entry.node, 'detach').click();
  await tick();
  const target = entry.desktopWindow;
  w.mount(entry.clock.at.address);
  w.win.webContents.emit('did-finish-load');
  assert.equal(w.win.visible, true);
  granted = [];
  await reconcileAccess(() => ({ grants: [{ hash: item.hash, network: granted }] }), [item.hash]);
  await tick();
  assert.equal(reloads.length, 1);
  assert.ok(reloads[0].message.dropBefore > 0);
  assert.equal(reloads[0].answer, false);
  assert.equal(w.host.size(), 0);
  assert.equal(w.win.destroyed, true);
  assert.deepEqual(w.sent, []);
  assert.equal(entry.detached, false);
  assert.equal(entry.desktopWindow, null);
  assert.deepEqual(closes, [[key, target.token, false]]);
  assert.equal(target.gone, true);
  assert.equal(board.document.querySelector('iframe'), null);
  assert.deepEqual(w.events.map(e => e.type), ['ready', 'attach']);
  receive(w.events.at(-1));
  assert.equal(entry.line.has('attach'), false);
  appMint.resolve();
  await tick();
  assert.deepEqual(mints.map(m => m.granted), [sites, sites, [], []]);
  assert.equal(reloads[0].message.frameUrl, mints[2].url);
  assert.equal(board.document.querySelector('iframe').getAttribute('src'), mints[3].url);
  assert.deepEqual(closes, [[key, target.token, false]]);
});
