import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetHost, validateWidgetSpec, WIDGET_CHANNEL, WIDGET_EVENT } from '../gui/widget-windows-host.mjs';

const origin = 'https://example.invalid';
const spec = {
  chatId: 'chat-1', id: 'cart', assetId: '00000001-6f4e-4a4b-9a4c-2f1d3c5b7a90.html',
  width: 460, height: 330, x: 10, y: 20, frameUrl: `${origin}/widget-frame/${'a'.repeat(64)}`,
};
const key = 'chat-1:cart';
const first = 'window_1';
const next = 'window-2';

function fixture(t) {
  const windows = [];
  const events = [];
  class Window extends EventEmitter {
    destroyed = false;
    focuses = 0;
    sent = [];
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {}, send: (...args) => this.sent.push(args),
      });
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    focus() { this.focuses++; }
    setIgnoreMouseEvents() {}
  }
  const main = { isDestroyed: () => false, webContents: { send(channel, event) {
    assert.equal(channel, WIDGET_EVENT);
    events.push(event);
  } } };
  let menuItems;
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin, mainWindow: () => main,
    Menu: { buildFromTemplate(items) { menuItems = items; return { popup() {} }; } },
  });
  t.after(() => host.closeAll());
  const sender = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  const choose = async (win, label) => {
    const answer = host.menu(sender(win), { labels: { permissions: 'Permissions', export: 'Export' } });
    menuItems.find(item => item.label === label).click();
    assert.deepEqual(await answer, { kind: 'host' });
  };
  return { host, windows, events, sender, choose };
}

test('the clean spec keeps a valid token, uses null for omission and refuses malformed tokens', () => {
  assert.equal(validateWidgetSpec(spec, origin).token, null);
  for (const token of ['Aa0_-123', 'Z'.repeat(64)]) {
    assert.equal(validateWidgetSpec({ ...spec, token }, origin).token, token);
  }
  for (const token of [undefined, null, 12345678, [], {}, '', 'x'.repeat(7), 'x'.repeat(65), 'window.1', 'window_1\n']) {
    assert.throws(() => validateWidgetSpec({ ...spec, token }, origin), /window token/);
  }
});

test('a new token silently replaces the window without focusing it, including a window opened without a token', t => {
  for (const original of [spec, { ...spec, token: first }]) {
    const { host, windows, events, sender } = fixture(t);
    host.detach(original);
    const [old] = windows;
    assert.deepEqual(host.detach({ ...spec, token: next }), { ok: true, existing: false });
    assert.equal(old.focuses, 0);
    assert.equal(old.destroyed, true);
    assert.equal(windows.length, 2);
    host.message(sender(old), 'close', []);
    old.webContents.emit('render-process-gone');
    assert.deepEqual(events, []);
    assert.equal(host.size(), 1);
    assert.equal(windows[1].destroyed, false);
  }
});

test('an equal or omitted token focuses the existing window', t => {
  const { host, windows } = fixture(t);
  host.detach({ ...spec, token: first });
  for (const repeat of [{ ...spec, token: first }, spec]) {
    assert.deepEqual(host.detach(repeat), { ok: true, existing: true });
  }
  assert.equal(windows.length, 1);
  assert.equal(windows[0].focuses, 2);
});

test('a stale release or reload leaves the replacement intact, and matching or omitted tokens still work', t => {
  const { host, windows, sender } = fixture(t);
  host.detach({ ...spec, token: first });
  host.detach({ ...spec, token: next });
  const replacement = windows[1];
  const frameUrl = `${origin}/widget-frame/${'b'.repeat(64)}`;
  assert.equal(host.release(key, first), false);
  assert.equal(host.reload({ key, token: first, frameUrl }), false);
  assert.equal(replacement.destroyed, false);
  assert.deepEqual(replacement.sent, []);
  assert.equal(host.specFor(sender(replacement)).frameUrl, spec.frameUrl);
  for (const request of [{ key, token: next, frameUrl }, { key, frameUrl: spec.frameUrl }]) {
    assert.equal(host.reload(request), true);
    assert.deepEqual(replacement.sent.at(-1), [`${WIDGET_CHANNEL}frame`, { frameUrl: request.frameUrl, load: 1 }]);
  }
  assert.equal(host.release(key, next), true);
  host.detach({ ...spec, token: next });
  assert.equal(host.release(key), true);
  assert.equal(host.size(), 0);
});

test('each relayed event carries the token of the sending window', async t => {
  const { host, windows, events, sender, choose } = fixture(t);
  host.detach({ ...spec, token: first, permissions: true });
  host.detach({ ...spec, id: 'timer', token: next });
  const [cart, timer] = windows;
  host.message(sender(timer), 'bar', ['Running']);
  host.message(sender(cart), 'send', ['Answer']);
  host.message(sender(timer), 'control-state', [{ id: 'play', selected: true }]);
  await choose(cart, 'Permissions');
  await choose(timer, 'Export');
  host.message(sender(cart), 'attach', []);
  timer.destroy();
  assert.deepEqual(events.map(({ type, token }) => [type, token]), [
    ['state', next], ['send', first], ['control-state', next], ['permissions', first],
    ['export', next], ['attach', first], ['close', next],
  ]);
});
