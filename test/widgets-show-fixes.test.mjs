import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const key = 'chat:clock';
const hash = 'a'.repeat(64);
const site = 'https://forecast.example';
const origin = 'https://example.invalid';

function fixture(t) {
  const { document, win, storage } = dom();
  const frames = new Map();
  const shows = [];
  let native, receive, grant = [];
  class Window extends EventEmitter {
    constructor() {
      super();
      native = this;
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send() {} });
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    isDestroyed() { return this.destroyed === true; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    showInactive() {
      const spec = host.specFor({ sender: this.webContents });
      shows.push({ frame: frames.get(spec.frameUrl), accepted: layer.entry(key).access.granted });
    }
  }
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => receive(event) } }),
  });
  const bridge = { ...host, close: host.release, onEvent(listener) { receive = listener; } };
  const service = {
    mint() {
      const url = origin + '/widget-frame/' + String(frames.size + 1).padStart(64, '0') + '/index.html';
      frames.set(url, [...grant]);
      return { url, package: true, hash, decided: true, granted: [...grant], permissions: { network: [site] } };
    },
  };
  const layer = createWidgetLayer(document, {
    window: win, storage: () => storage, desktop: () => bridge, mint: () => service.mint(), t: name => name, timeout: null,
  });
  document.body.append(layer.element);
  t.after(() => { layer.dispose(); host.closeAll(); });
  layer.arrive('chat', [{ id: 'clock', assetId: '00000001-0000-4000-8000-000000000000.m1w', hash, widget: { detachable: true } }]);
  return {
    bridge, host, service, shows, entry: () => layer.entry(key),
    detach: () => byAction(layer.entry(key).node, 'detach').click(),
    load: () => native.webContents.emit('did-finish-load'),
    grant(network) { grant = network; },
  };
}

test('detach and reload accept the native address grant at send and roll it back on refusal', async t => {
  const f = fixture(t);
  await tick();
  const board = f.entry().iframe;
  const previous = f.entry().access;
  const refusal = Promise.withResolvers();
  f.grant([site]);
  f.bridge.detach = () => refusal.promise;
  f.detach(); await tick();
  assert.deepEqual(f.entry().access.granted, [site], 'grant at native address send');
  refusal.reject(new Error('desktop busy')); await tick();
  assert.equal(f.entry().access, previous, 'grant after refusal');
  assert.equal(f.entry().iframe, board);

  const ack = Promise.withResolvers();
  f.bridge.detach = spec => { f.host.detach(spec); return ack.promise; };
  f.detach(); await tick();
  f.load();
  assert.deepEqual(f.shows, [{ frame: [site], accepted: [site] }]);
  ack.resolve({ ok: true }); await tick();
  assert.equal(f.entry().detached, true);

  // The read revoked the site, then the service granted it again before minting the reload.
  const reload = Promise.withResolvers();
  let sent, grantAtClose;
  f.bridge.reload = message => { sent = message; return reload.promise; };
  f.bridge.close = (...args) => { grantAtClose = f.entry().access.granted; return f.host.release(...args); };
  await reconcileAccess(() => ({ grants: [{ hash, network: [] }] }), [hash]);
  await tick();
  assert.equal(sent.token, f.entry().token);
  assert.deepEqual(f.entry().access.granted, [site], 'grant at reload send');
  reload.reject(new Error('reload refused')); await tick();
  assert.deepEqual(grantAtClose, [], 'grant after reload refusal');
  assert.equal(f.entry().detached, false);
});

test('a higher grant stamp delivered before the older ready answer holds show until reload', async t => {
  const f = fixture(t);
  await tick();
  f.detach(); await tick();
  let ready;
  f.bridge.held = notice => {
    if (notice.count !== undefined) ready = notice;
    else f.host.held(notice);
  };
  f.load();
  assert.ok(ready?.count > 0);
  const gate = Promise.withResolvers();
  const mint = f.service.mint;
  f.service.mint = () => gate.promise.then(mint);
  f.grant([site]);
  await reconcileAccess(() => ({ grants: [{ hash, network: [site] }] }), [hash]);
  assert.deepEqual(f.entry().access.granted, [site]);
  assert.equal(f.host.held(ready), true);
  assert.deepEqual(f.shows, [], 'old ready answer showed the previous grant');
  gate.resolve(); await tick();
  assert.deepEqual(f.shows, [{ frame: [site], accepted: [site] }]);
});
