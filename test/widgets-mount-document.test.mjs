import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import { dom } from './widgets-dom.mjs';

const origin = 'https://example.invalid';
const url = n => origin + '/widget-frame/' + String(n).padStart(64, '0');
const spec = {
  chatId: 'chat', id: 'clock', assetId: '00000001-0000-4000-8000-000000000000.m1w', token: 'window_1',
  x: 0, y: 0, width: 300, height: 200, frameUrl: url(1), at: { file: 1, grant: 1, address: 1 },
};

function fixture(t) {
  let win;
  const relayed = [];
  class Window extends EventEmitter {
    visible = false;
    closed = false;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {}, setWindowOpenHandler() {}, send(channel, value) { this.emit(channel, value); },
    });
    constructor() { super(); win = this; }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    setIgnoreMouseEvents() {}
    isDestroyed() { return this.closed; }
    destroy() { this.closed = true; this.emit('closed'); }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
  }
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin, confirmMounts: true,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => relayed.push(event) } }),
  });
  host.detach(spec);
  t.after(() => host.closeAll());
  const sender = win.webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  const message = (name, ...args) => host.message(event, name, args);
  const notice = { key: 'chat:clock', token: spec.token, assetId: spec.assetId, at: spec.at };
  const answer = count => host.held({ ...notice, count });
  function ready() {
    sender.emit('did-finish-load');
    answer(relayed.at(-1).count);
  }
  const ask = () => host.specFor(event);
  return { host, win, sender, ask, message, notice, answer, ready, relayed };
}

for (const trigger of ['navigation', 'repeated spec request']) {
  test(trigger + ' hides immediately and rejects reports and ready answers from the last document', t => {
    const w = fixture(t);
    const first = w.ask().load;
    w.ready();
    w.message('mounted', { load: first, seq: 5, address: 1 });
    assert.equal(w.win.visible, true);
    for (const [isMainFrame, isSameDocument] of [[false, false], [true, true]]) {
      w.sender.emit('did-start-navigation', { isMainFrame, isSameDocument });
      assert.equal(w.win.visible, true);
    }
    if (trigger === 'navigation') {
      w.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
      assert.equal(w.win.visible, false);
    }
    const next = w.ask().load;
    assert.equal(next, first + 1);
    assert.equal(w.win.visible, false);
    w.answer(1);
    w.host.reload({ ...w.notice, frameUrl: url(1), count: 1 });
    w.message('mounted', { load: next, seq: 1, address: 1 });
    assert.equal(w.win.visible, false);
    w.message('mounted', { load: next, seq: 2 });
    w.ready();
    w.message('mounted', { load: first, seq: 99, address: 1 });
    assert.equal(w.win.visible, false);
    w.message('mounted', { load: next, seq: 3, address: 1 });
    w.message('mounted', { load: first, seq: 100 });
    w.message('mounted', { load: next, seq: 2 });
    w.message('mounted', { load: next, seq: 3 });
    assert.equal(w.win.visible, true);
    w.message('mounted', { load: next, seq: 4 });
    w.message('mounted', { load: next, seq: 3, address: 1 });
    assert.equal(w.win.visible, false);
  });
}

function pageFor(t, w) {
  const { document, win: clock } = dom();
  const root = document.createElement('main');
  document.body.append(root);
  document.ids.set('widget-root', root);
  const calls = [];
  const listen = (channel, fn) => {
    w.sender.on(WIDGET_CHANNEL + channel, fn);
    return () => w.sender.off(WIDGET_CHANNEL + channel, fn);
  };
  const page = createWidgetPage(document, {
    spec: w.ask, onFrame: fn => listen('frame', fn), onDrop: fn => listen('drop', fn),
    mounted(report) {
      calls.push([report, root.querySelector('iframe')?.getAttribute('src')]);
      w.message('mounted', report);
    },
    attach() {
      calls.push(['attach', w.win.visible]);
      w.message('attach');
    },
  });
  t.after(() => page.dispose());
  return { page, calls, root, clock };
}

test('only frames for the spec load can spend an address, before or after the spec answer', async t => {
  const w = fixture(t);
  w.ask();
  const { page, calls, root } = pageFor(t, w);
  const starting = page.start();
  w.host.reload({ ...w.notice, frameUrl: url(2), at: { ...spec.at, address: 2 } });
  const foreign = { frameUrl: url(9), addressAt: 9, load: 1 };
  w.sender.send(WIDGET_CHANNEL + 'frame', foreign);
  await starting;
  const current = root.querySelector('iframe');
  assert.equal(current.getAttribute('src'), url(2));
  w.sender.send(WIDGET_CHANNEL + 'frame', foreign);
  w.sender.send(WIDGET_CHANNEL + 'frame', { ...foreign, load: 3 });
  assert.equal(root.querySelector('iframe'), current);
  assert.deepEqual(calls, [[{ load: 2, seq: 1, address: 2 }, url(2)]]);
});

test('cutoff and explicit removal each report empty once, and replacement reports only its mount', async t => {
  const w = fixture(t);
  const { page, calls } = pageFor(t, w);
  const opened = await page.start();
  w.host.held({ ...w.notice, at: { ...spec.at, grant: 2 }, dropBefore: 2 });
  w.host.reload({ ...w.notice, frameUrl: url(2), at: { ...spec.at, grant: 2, address: 2 } });
  w.host.reload({ ...w.notice, frameUrl: url(3), at: { ...spec.at, grant: 2, address: 3 } });
  opened.dropFrame();
  assert.deepEqual(calls, [
    [{ load: 1, seq: 1, address: 1 }, url(1)], [{ load: 1, seq: 2 }, undefined],
    [{ load: 1, seq: 3, address: 2 }, url(2)], [{ load: 1, seq: 4, address: 3 }, url(3)],
    [{ load: 1, seq: 5 }, undefined],
  ]);
});

for (const failure of ['first frame error', 'replacement timeout']) {
  test(failure + ' reports empty before attach returns the widget to the app', async t => {
    const w = fixture(t);
    const { page, calls, clock } = pageFor(t, w);
    const opened = await page.start();
    w.ready();
    assert.equal(w.win.visible, true);
    const first = failure === 'first frame error';
    if (first) opened.entry.iframe.fire('error');
    else {
      w.host.reload({ ...w.notice, frameUrl: url(2), at: { ...spec.at, address: 2 } });
      clock.advance(8001);
    }
    assert.deepEqual(calls.slice(-2), [[{ load: 1, seq: first ? 2 : 3 }, undefined], ['attach', false]]);
    assert.equal(w.win.isDestroyed(), true);
    assert.equal(w.relayed.at(-1).type, 'attach');
  });
}
