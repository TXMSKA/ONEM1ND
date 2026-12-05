import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const origin = 'https://example.invalid';
const key = 'chat:clock';
const sites = ['https://one.invalid', 'https://two.invalid'];
const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
const hash = n => String(n).padStart(64, '0');

async function fixture(t, initial, { loadOnOpen = true } = {}) {
  const board = dom();
  const opens = [], notices = [], reloads = [], mints = [];
  let native, receive, mintGate, openGate, queue = false, granted = initial;
  class Window extends EventEmitter {
    visible = false;
    destroyed = false;
    constructor() {
      super();
      native = this;
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send() {} });
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    setIgnoreMouseEvents() {}
  }
  const host = createWidgetHost({
    BrowserWindow: Window, confirmMounts: true, enforceWithdrawal: true, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => receive(event) } }),
  });
  const bridge = {
    onEvent(fn) { receive = fn; return () => {}; },
    detach(spec) {
      opens.push(spec);
      const answer = host.detach(spec);
      const gate = openGate;
      openGate = null;
      return gate ? gate.promise.then(() => answer) : answer;
    },
    held(message) { notices.push(message); if (!queue) host.held(message); },
    reload(message) { reloads.push(message); return queue || host.reload(message); },
    close: host.release,
  };
  const layer = createWidgetLayer(board.document, {
    window: board.win, storage: () => board.storage, desktop: () => bridge, t: s => s, timeout: null,
    mint(_api, _chat, file) {
      const answer = { url: origin + '/widget-frame/' + hash(mints.length + 1), hash: hash(parseInt(file, 10)),
        package: true, decided: true, permissions: { network: sites }, granted: [...granted] };
      mints.push(answer);
      const gate = mintGate;
      mintGate = null;
      return gate ? gate.promise.then(() => answer) : answer;
    },
  });
  t.after(() => { layer.dispose(); host.closeAll(); });
  const arrive = n => layer.arrive('chat', [{ id: 'clock', assetId: asset(n), hash: hash(n), widget: { detachable: true } }]);
  const entry = () => layer.entry(key);
  const sender = () => ({ sender: native.webContents, senderFrame: native.webContents.mainFrame });
  let documentLoad, seq;
  const mount = address => host.message(sender(), 'mounted', [{ load: documentLoad, seq: ++seq, address }]);
  const load = () => {
    const spec = host.specFor(sender());
    documentLoad = spec.load;
    seq = 0;
    mount(spec.addressAt);
    native.webContents.emit('did-finish-load');
    assert.equal(native.visible, true);
  };
  arrive(1);
  await tick();
  byAction(entry().node, 'detach').click();
  await tick();
  if (loadOnOpen) load();
  return { host, bridge, opens, notices, reloads, mints, entry, arrive, mount, load, sender, window: () => native,
    grant(list) { granted = list; }, queue() { queue = true; },
    holdMint() { return mintGate = Promise.withResolvers(); }, holdOpen() { return openGate = Promise.withResolvers(); } };
}

test('returning to the open file during a refused close remints in the app', async t => {
  const f = await fixture(t, sites, { loadOnOpen: false });
  const token = f.opens[0].token;
  const firstClose = Promise.withResolvers();
  const closes = [];
  f.bridge.close = (key, token) => {
    closes.push([key, token]);
    if (closes.length === 1) return firstClose.promise;
    if (closes.length === 2) throw new Error('desktop busy');
    return f.host.release(key, token);
  };
  f.arrive(2);
  await tick();
  assert.deepEqual(closes, [[key, token]]);
  f.arrive(1);
  firstClose.reject(new Error('desktop busy'));
  await tick();
  assert.deepEqual(closes, [[key, token], [key, token]]);
  assert.equal(f.host.size(), 1);
  assert.deepEqual(f.reloads, []);
  assert.equal(f.entry().desktopWindow, null);
  assert.equal(f.entry().detached, false);
  assert.equal(f.entry().iframe.getAttribute('src'), f.mints.at(-1).url);
  assert.equal(f.mints.at(-1).hash, hash(1));

  f.host.message(f.sender(), 'send', ['probe']);
  await tick();
  assert.deepEqual(closes, Array(3).fill([key, token]));
  assert.equal(f.host.size(), 0);
});

test('B is acknowledged while C is held, then its narrower return attaches back on delivery', async t => {
  const f = await fixture(t, sites);
  const open = f.holdOpen();
  f.arrive(2);
  await tick();
  f.load();
  const b = f.window(), token = f.opens.at(-1).token, grant = f.entry().clock.at.grant;
  const c = f.holdMint();
  f.arrive(3);
  assert.equal(b.visible, false);
  open.resolve();
  await tick();
  assert.equal(f.entry().assetId, asset(3));
  assert.equal(f.entry().shown, asset(2));
  assert.equal(f.entry().accessAssetId, asset(1));
  f.grant([sites[0]]);
  f.queue();
  f.arrive(2);
  await tick();
  c.resolve();
  await tick();
  const [reload] = f.reloads;
  assert.equal(f.reloads.length, 1);
  const { address } = reload.at;
  assert.ok(address > f.opens.at(-1).at.address);
  assert.deepEqual(reload, { key, token, frameUrl: f.mints.at(-1).url,
    at: { file: f.entry().clock.at.file, grant: address, address }, dropBefore: address, count: 1 });
  assert.deepEqual(f.notices.at(-1), { key, token, assetId: asset(2), at: reload.at, dropBefore: address, count: 1 });
  assert.deepEqual(f.entry().desktopWindow.told, { sites: [sites[0]], grant: address, cut: address, count: 1 });
  assert.equal(f.entry().clock.at.grant, grant);
  assert.equal(b.visible, false);

  const before = f.mints.length;
  f.host.held(f.notices.at(-1));
  assert.equal(b.destroyed, true);
  assert.equal(f.host.size(), 0);
  assert.equal(f.host.reload(reload), false);
  await tick();
  assert.equal(f.entry().detached, false);
  assert.equal(f.entry().desktopWindow, null);
  assert.equal(f.mints.length, before + 1);
  assert.deepEqual(f.mints.at(-1).granted, [sites[0]]);
  assert.equal(f.entry().iframe.getAttribute('src'), f.mints.at(-1).url);
});

for (const order of ['notice first', 'address first']) {
  test('a gain waits for the new mount with the ' + order, async t => {
    const f = await fixture(t, [sites[0]]);
    const open = f.opens[0], grant = f.entry().clock.at.grant;
    const pending = f.holdMint();
    f.arrive(2);
    f.grant(sites);
    f.arrive(1);
    const before = f.notices.length;
    f.queue();
    await tick();
    pending.resolve();
    await tick();
    assert.equal(f.notices.length, before + 1);
    assert.equal(f.reloads.length, 1);
    const notice = f.notices.at(-1), [reload] = f.reloads;
    const { address } = reload.at;
    assert.ok(address > open.at.address);
    assert.deepEqual(reload, { key, token: open.token, frameUrl: f.mints.at(-1).url,
      at: { file: f.entry().clock.at.file, grant: address, address }, count: 1 });
    assert.deepEqual(notice, { key, token: open.token, assetId: asset(1), at: reload.at, count: 1 });
    assert.equal(f.entry().clock.at.grant, grant);
    assert.equal(f.window().visible, true);
    const messages = order === 'notice first' ? [['held', notice], ['reload', reload]] : [['reload', reload], ['held', notice]];
    for (const [method, msg] of messages) {
      assert.equal(f.host[method](msg), true);
      assert.equal(f.window().visible, false);
    }
    f.mount(address - 1);
    assert.equal(f.window().visible, false);
    f.mount(address);
    assert.equal(f.window().visible, true);
    const spec = f.host.specFor(f.sender());
    assert.deepEqual([spec.assetId, spec.frameUrl, spec.addressAt, spec.load], [asset(1), reload.frameUrl, address, 2]);
  });
}

test('an equal set in another order changes only the address', async t => {
  const f = await fixture(t, sites);
  const pending = f.holdMint();
  f.arrive(2);
  f.grant([...sites].reverse());
  f.arrive(1);
  const before = f.notices.length;
  await tick();
  pending.resolve();
  await tick();
  assert.equal(f.notices.length, before);
  assert.equal(f.reloads.length, 1);
  const [reload] = f.reloads;
  assert.deepEqual(f.entry().desktopWindow.told, { sites, grant: f.opens[0].at.grant, cut: 0, count: 1 });
  assert.equal(reload.at.grant, f.opens[0].at.grant);
  assert.ok(reload.at.address > f.opens[0].at.address);
  assert.equal(Object.hasOwn(reload, 'dropBefore'), false);
  assert.equal(f.window().visible, true);
});

test('only the ledger message builder calls detach, reload and held on the bridge', async () => {
  const source = await readFile(new URL('../gui/app/widget-windows.mjs', import.meta.url), 'utf8');
  const calls = /(?:\.|\[['"])(detach|reload|held)(?:['"]\])?(?:\?\.)?\s*\(/g;
  const builder = source.match(/^  function sendDesktop\([^]*?^  \}/m)[0];
  assert.deepEqual([...builder.matchAll(calls)].map(m => m[1]), ['detach', 'reload', 'held']);
  assert.deepEqual([...source.replace(builder, '').matchAll(calls)], []);
});
