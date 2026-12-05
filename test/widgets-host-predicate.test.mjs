import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';

const origin = 'https://example.invalid';
const key = 'chat:clock';
const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
const frame = n => origin + '/widget-frame/' + n.toString(16).padStart(64, '0');
const at = (file, grant, address) => ({ file, grant, address });
const spec = {
  chatId: 'chat', id: 'clock', token: 'window_1', assetId: asset(1), frameUrl: frame(1),
  x: 10, y: 20, width: 400, height: 300, at: at(1, 1, 1),
};

function fixture(t, options = {}) {
  const windows = [], relayed = [];
  class Window extends EventEmitter {
    visible = false;
    destroyed = false;
    changes = [];
    focuses = 0;
    moves = 0;
    frames = [];
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {},
        send: (channel, payload) => this.frames.push([channel, payload]),
      });
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    setIgnoreMouseEvents() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.visible = false; this.emit('closed'); }
    focus() { this.focuses++; }
    setBounds() { this.moves++; }
    showInactive() { this.visible = true; this.changes.push('show'); }
    hide() { this.visible = false; this.changes.push('hide'); }
  }
  const host = createWidgetHost({
    BrowserWindow: Window, confirmMounts: true, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => relayed.push(event) } }),
    ...options,
  });
  t.after(() => host.closeAll());
  function open(over = {}) {
    const request = { ...spec, ...over };
    host.detach(request);
    const win = windows.at(-1);
    const event = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
    const identity = { key, token: request.token };
    let seq = 0;
    const mount = (address, sender = event, load = 1) => host.message(sender, 'mounted', [{ load, seq: ++seq, address }]);
    const held = (assetId = request.assetId, stamps = request.at, count) => host.held({ ...identity, assetId, at: stamps, count });
    const load = () => win.webContents.emit('did-finish-load');
    const ready = () => { load(); held(request.assetId, request.at, relayed.at(-1).count); };
    const reload = stamps => host.reload({ ...identity, frameUrl: frame(stamps.address), at: stamps });
    return { win, event, mount, held, load, ready, reload };
  }
  return { host, windows, open };
}

test('a counted page waits for its first mount and each new spec ask clears that confirmation', t => {
  const { host, open } = fixture(t);
  const r = open({ at: at(0, 0, 0) });
  assert.equal(host.specFor(r.event).addressAt, 0);
  r.ready();
  assert.equal(r.win.visible, false);
  r.mount(0);
  assert.equal(r.win.visible, true);
  host.specFor(r.event);
  assert.equal(r.win.visible, false);
  r.mount(0, r.event, 2);
  assert.equal(r.win.visible, false);
  r.ready();
  assert.deepEqual(r.win.changes, ['show', 'hide', 'show']);
});

// Exercise each update both before the first counted answer and while the window is visible.
const gates = [
  ['a confirmed address older than the grant', r => r.reload(at(1, 2, 2)), r => r.mount(2)],
  ['a record address older than the grant', r => r.held(asset(1), at(1, 3, 1)), r => {
    r.mount(3); // The record itself has no such address yet.
    r.reload(at(1, 3, 3));
    assert.equal(r.win.visible, false);
    r.mount(3);
  }],
  ['a notice naming a different file', r => r.held(asset(2), at(2, 1, 1)), r => {
    r.held(asset(1), at(1, 1, 1));
    assert.equal(r.win.visible, false);
    r.held(asset(1), at(3, 1, 1));
  }],
  ['a newer file stamp on a reload', r => r.reload(at(2, 1, 1)), r => {
    r.held(asset(1), at(2, 1, 1));
  }],
];
for (const [name, block, restore] of gates) {
  test(name + ' prevents a first show and hides an already visible window until corrected', t => {
    for (const shown of [false, true]) {
      const r = fixture(t).open();
      r.mount(1);
      if (shown) r.ready();
      assert.equal(r.win.visible, shown);
      block(r);
      assert.equal(r.win.visible, false);
      if (!shown) r.ready();
      assert.equal(r.win.visible, false);
      restore(r);
      assert.equal(r.win.visible, true);
      assert.deepEqual(r.win.changes, shown ? ['show', 'hide', 'show'] : ['show']);
    }
  });
}

test('each load hides until the owner answers that load, even with a confirmed address', t => {
  const r = fixture(t).open();
  r.mount(1);
  for (const count of [1, 2]) {
    r.load();
    assert.equal(r.win.visible, false);
    r.held();
    r.held(asset(1), spec.at, count - 1);
    assert.equal(r.win.visible, false);
    r.held(asset(1), spec.at, count);
    assert.equal(r.win.visible, true);
  }
  assert.deepEqual(r.win.changes, ['show', 'hide', 'show']);
});

test('release and replacement retire only the matching record and its successor confirms its own mount', t => {
  for (const shown of [false, true]) {
    const { host, open } = fixture(t);
    const old = open();
    old.ready();
    if (shown) old.mount(1);
    assert.equal(host.release(key, 'window_2'), false);
    assert.equal(old.win.visible, shown);
    const next = open({ token: 'window_2', assetId: asset(2) });
    assert.deepEqual(old.win.changes, shown ? ['show', 'hide'] : []);
    assert.equal(old.win.isDestroyed(), true);
    next.ready();
    old.mount(1);
    old.load();
    assert.equal(old.held(), false);
    assert.equal(old.reload(at(3, 3, 3)), false);
    assert.equal(next.win.visible, false);
    next.mount(1);
    assert.equal(next.win.visible, true);
    assert.equal(host.release(key, 'window_2'), true);
    assert.deepEqual(next.win.changes, ['show', 'hide']);
    assert.equal(host.size(), 0);
  }
});

test('a delayed closed event from a destroyed window leaves the successor as the live record', t => {
  const { host, open } = fixture(t);
  const old = open();
  old.win.destroyed = true;
  const next = open({ token: 'window_2' });
  old.win.emit('closed');
  assert.equal(host.has(key), true);
  next.mount(1);
  next.ready();
  assert.equal(next.win.visible, true);
});

test('a gone notice keeps the record hidden until the outstanding close takes it down', t => {
  for (const shown of [false, true]) {
    const { host, open } = fixture(t);
    const r = open();
    r.mount(1);
    if (shown) r.ready();
    assert.equal(r.win.visible, shown);
    r.held(null, at(2, 1, 1));
    assert.equal(r.win.visible, false);
    if (!shown) r.ready();
    r.held(asset(1), at(1, 1, 1), 1);
    assert.equal(r.win.visible, false);
    assert.equal(r.win.isDestroyed(), false);
    assert.equal(host.has(key), true);
    assert.equal(host.release(key, spec.token), true);
    assert.equal(r.win.isDestroyed(), true);
    assert.equal(host.has(key), false);
  }
});

test('only a mount from the live main frame with an integer within the record address counts', t => {
  const r = fixture(t).open({ at: at(1, 0, 1) });
  r.ready();
  for (const stamp of [2, -1, 0.5, '1', null, undefined, NaN, Infinity]) r.mount(stamp);
  r.mount(1, { sender: r.event.sender, senderFrame: { url: r.event.senderFrame.url } });
  r.mount(1, { sender: r.event.sender, senderFrame: null });
  const own = r.event.senderFrame.url;
  for (const url of [origin + '/other', own.replace('example.invalid', 'other.invalid')]) {
    r.event.senderFrame.url = url;
    r.mount(1);
  }
  r.event.senderFrame.url = own;
  assert.deepEqual(r.win.changes, []);
  r.reload(at(1, 2, 2));
  assert.deepEqual(r.win.changes, []);
  r.mount(2);
  assert.deepEqual(r.win.changes, ['show']);
});

test('a newer grant hides before sending its frame even if delivery fails', t => {
  const r = fixture(t).open();
  r.ready();
  r.mount(1);
  r.win.webContents.send = () => {
    assert.equal(r.win.visible, false);
    throw new Error('frame delivery failed');
  };
  assert.throws(() => r.reload(at(1, 2, 2)), /frame delivery failed/);
  assert.deepEqual(r.win.changes, ['show', 'hide']);
});

test('a same-site refresh stays visible through frame delivery and a late mount cannot lower the mark', t => {
  const r = fixture(t).open();
  r.mount(1);
  r.ready();
  r.reload(at(1, 1, 5));
  assert.deepEqual(r.win.frames, [[WIDGET_CHANNEL + 'frame', { frameUrl: frame(5), addressAt: 5, load: 1 }]]);
  assert.deepEqual(r.win.changes, ['show']);
  r.mount(5);
  r.mount(1);
  r.held(asset(1), at(1, 5, 5));
  assert.deepEqual(r.win.changes, ['show']);
});

test('a file notice can hide a window without opening, focusing, moving or closing one', t => {
  const { host, open, windows } = fixture(t);
  const notice = { key, token: spec.token, assetId: asset(2), at: at(2, 1, 1), frameUrl: frame(9), x: 900, y: 900 };
  assert.equal(host.held(notice), false);
  assert.equal(windows.length, 0);
  const r = open();
  r.mount(1);
  r.ready();
  assert.equal(host.held(notice), true);
  assert.equal(r.win.visible, false);
  assert.deepEqual([windows.length, host.size(), r.win.focuses, r.win.moves, r.win.isDestroyed()], [1, 1, 0, 0, false]);
  assert.deepEqual(r.win.frames, []);
  assert.equal(host.specFor(r.event).frameUrl, spec.frameUrl);
});

test('a duplicate detach focuses only a visible confirmed window and hidden mode never shows one', t => {
  for (const hidden of [false, true]) {
    const { host, open } = fixture(t, { hidden });
    const r = open();
    r.ready();
    host.detach(spec);
    assert.equal(r.win.focuses, 0);
    r.mount(1);
    host.detach(spec);
    assert.equal(r.win.focuses, hidden ? 0 : 1);
    r.held(asset(2), at(2, 1, 1));
    host.detach(spec);
    assert.equal(r.win.focuses, hidden ? 0 : 1);
    assert.deepEqual(r.win.changes, hidden ? [] : ['show', 'hide']);
  }
});

test('an unnumbered record on a confirming host still shows once on load', t => {
  const { host, open } = fixture(t);
  const r = open({ at: null });
  r.load();
  r.held(asset(2), at(2, 2, 2));
  host.specFor(r.event);
  assert.deepEqual(r.win.changes, ['show']);
});
