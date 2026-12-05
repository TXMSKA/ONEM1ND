import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';

// Rule 14, host side: a record opened with stamps keeps the highest file and grant stamps seen, takes the told file only from the
// message with the highest file stamp, and takes an address only with a stamp above the one it has. A record opened without stamps
// behaves as before.
const origin = 'https://example.invalid';
const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
const frame = c => `${origin}/widget-frame/${c.repeat(64)}`;
const key = 'chat-1:cart';
const token = 'window_1';
const spec = (over = {}) => ({
  chatId: 'chat-1', id: 'cart', assetId: asset(1), width: 460, height: 330, x: 10, y: 20, token, frameUrl: frame('a'), ...over,
});
const at = (file, grant, address) => ({ file, grant, address });
const notice = (assetId, stamps) => ({ key, token, assetId, ...(stamps ? { at: stamps } : {}) });
const bothOrders = (a, b) => [[a, b], [b, a]];

function fixture(t) {
  const windows = [];
  const log = [];
  let ready;
  class Window extends EventEmitter {
    destroyed = false;
    shows = 0;
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {}, setWindowOpenHandler() {}, send: (channel, body) => log.push(['send', channel, body]),
      });
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame.url = url; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    focus() {}
    showInactive() { this.shows++; log.push(['show']); }
    setBounds() {}
    setIgnoreMouseEvents() {}
  }
  const host = createWidgetHost({
    BrowserWindow: Window, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send(_channel, event) { if (event.type === 'ready') ready = event; } } }),
  });
  t.after(() => host.closeAll());
  const load = beforeAnswer => {
    windows[0].webContents.emit('did-finish-load');
    beforeAnswer?.();
    if (ready?.key === key && ready.token === token) host.held({ ...notice(asset(1), at(1, 1, 1)), count: ready.count });
  };
  const sender = () => ({ sender: windows[0].webContents, senderFrame: windows[0].webContents.mainFrame });
  const address = () => host.specFor(sender()).frameUrl;
  const frames = () => log.filter(([kind, channel]) => kind === 'send' && channel === `${WIDGET_CHANNEL}frame`).map(([, , body]) => body.frameUrl);
  return { host, windows, log, load, address, frames };
}

test('file: of two stamped messages the one with the higher file stamp decides the told file, in either order', t => {
  for (const [high, low] of [[asset(1), asset(2)], [asset(2), asset(1)]]) {
    const hi = notice(high, at(3, 1, 1));
    const lo = notice(low, at(2, 1, 1));
    for (const order of bothOrders(hi, lo)) {
      const f = fixture(t);
      f.host.detach(spec({ at: at(1, 1, 1) }));
      for (const message of order) assert.equal(f.host.held(message), true);
      f.load();
      assert.equal(f.windows[0].shows, high === asset(1) ? 1 : 0, `told ${high} by stamp 3, then ${order[0] === hi ? 'the lower after' : 'the lower before'}`);
      f.host.closeAll();
    }
  }
});

test('file: a lower file stamp arriving after a higher one is dropped, and a later higher one is taken', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  f.host.held(notice(asset(2), at(5, 1, 1)));
  f.host.held(notice(asset(1), at(4, 1, 1)));
  f.load();
  assert.equal(f.windows[0].shows, 0);
  f.host.held(notice(asset(1), at(6, 1, 1)));
  assert.equal(f.windows[0].shows, 1);
});

test('file: a closed entry (no file) is told by the higher stamp too', t => {
  for (const order of bothOrders(notice(null, at(4, 1, 1)), notice(asset(1), at(3, 1, 1)))) {
    const f = fixture(t);
    f.host.detach(spec({ at: at(1, 1, 1) }));
    for (const message of order) assert.equal(f.host.held(message), true);
    f.load();
    assert.equal(f.windows[0].shows, 0);
    f.host.closeAll();
  }
});

test('file: a file stamp seen on a reload keeps the record from being current until a message with that stamp tells the file', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: at(2, 1, 2) }), true);
  f.load();
  assert.equal(f.windows[0].shows, 0);
  f.host.held(notice(asset(1), at(1, 1, 2)));
  assert.equal(f.windows[0].shows, 0);
  f.host.held(notice(asset(1), at(2, 1, 2)));
  assert.equal(f.windows[0].shows, 1);
});

test('grant: the highest grant stamp seen is kept whatever the arrival order, and an address older than it is not current', t => {
  for (const order of bothOrders(notice(asset(1), at(1, 5, 4)), notice(asset(1), at(1, 3, 4)))) {
    const f = fixture(t);
    f.host.detach(spec({ at: at(1, 1, 4) }));
    for (const message of order) f.host.held(message);
    f.load();
    assert.equal(f.windows[0].shows, 0, 'grant 5 is above address 4 in both orders');
    assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: at(1, 5, 5) }), true);
    assert.equal(f.windows[0].shows, 1);
    f.host.closeAll();
  }
});

test('grant: a grant stamp on a reload counts too, and an address with the same stamp as the grant is current', t => {
  for (const order of bothOrders({ key, token, frameUrl: frame('b'), at: at(1, 2, 3) }, { key, token, frameUrl: frame('c'), at: at(1, 6, 2) })) {
    const f = fixture(t);
    f.host.detach(spec({ at: at(1, 1, 1) }));
    for (const request of order) assert.equal(f.host.reload(request), true);
    f.load();
    // The address ends at stamp 3 and the grant at stamp 6: older than the grant, so nothing is shown.
    assert.equal(f.windows[0].shows, 0);
    assert.equal(f.host.reload({ key, token, frameUrl: frame('d'), at: at(1, 6, 6) }), true);
    assert.equal(f.windows[0].shows, 1);
    f.host.closeAll();
  }
});

test('address: of two stamped reloads the higher stamp is the address, in either order, and a lower one sends nothing', t => {
  const high = { key, token, frameUrl: frame('b'), at: at(1, 1, 3) };
  const low = { key, token, frameUrl: frame('c'), at: at(1, 1, 2) };
  for (const order of bothOrders(high, low)) {
    const f = fixture(t);
    f.host.detach(spec({ at: at(1, 1, 1) }));
    for (const request of order) assert.equal(f.host.reload(request), true);
    assert.equal(f.address(), frame('b'));
    assert.deepEqual(f.frames(), order[0] === high ? [frame('b')] : [frame('c'), frame('b')]);
    f.host.closeAll();
  }
});

test('address: a stamp equal to the one held is dropped, and the one the window opened with counts as held', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 2) }));
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: at(1, 1, 2) }), true);
  assert.equal(f.host.reload({ key, token, frameUrl: frame('c'), at: at(1, 1, 1) }), true);
  assert.equal(f.address(), frame('a'));
  assert.deepEqual(f.frames(), []);
  assert.equal(f.host.reload({ key, token, frameUrl: frame('d'), at: at(1, 1, 3) }), true);
  assert.equal(f.address(), frame('d'));
  assert.deepEqual(f.frames(), [frame('d')]);
});

test('a page loaded on an address older than the grant is shown by the address that catches up, after the frame is sent', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  // The grant was accepted (stamp 2) before any address minted after it exists.
  assert.equal(f.host.held(notice(asset(1), at(1, 2, 1))), true);
  f.load();
  assert.equal(f.windows[0].shows, 0);
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: at(1, 2, 2) }), true);
  assert.equal(f.windows[0].shows, 1);
  assert.deepEqual(f.log.map(([kind]) => kind), ['send', 'show']);
});

test('a record is shown once whatever the numbers do afterwards', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  f.load(() => assert.equal(f.windows[0].shows, 0));
  assert.equal(f.windows[0].shows, 1);
  f.host.held(notice(asset(2), at(2, 3, 1)));
  f.host.reload({ key, token, frameUrl: frame('b'), at: at(3, 3, 3) });
  f.host.held(notice(asset(1), at(3, 3, 3)));
  assert.equal(f.windows[0].shows, 1);
});

test('even a discarded reload can answer the current ready count', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 3) }));
  const reload = { key, token, frameUrl: frame('b'), at: at(1, 1, 2) };
  for (let i = 0; i < 2; i++) f.windows[0].webContents.emit('did-finish-load');
  for (const count of [undefined, 0, 1, 3, '2']) {
    assert.equal(f.host.reload({ ...reload, count }), true);
    assert.equal(f.windows[0].shows, 0);
  }
  assert.equal(f.host.reload({ ...reload, count: 2 }), true);
  assert.equal(f.address(), frame('a'));
  assert.deepEqual(f.log, [['show']]);
});

test('when the ready answer travels on a newer address the frame is sent before the show', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  f.windows[0].webContents.emit('did-finish-load');
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: at(1, 1, 2), count: 1 }), true);
  assert.deepEqual(f.log, [['send', WIDGET_CHANNEL + 'frame', { frameUrl: frame('b'), addressAt: 2, load: 1 }], ['show']]);
});

test('a record opened without stamps behaves as before, whatever stamps later messages carry', t => {
  const f = fixture(t);
  f.host.detach(spec());
  f.host.held(notice(asset(2), at(9, 9, 9)));
  f.host.held(notice(asset(1), at(1, 1, 1)));
  f.load();
  assert.equal(f.windows[0].shows, 1, 'the later notice tells the file whatever its stamp');
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: at(9, 9, 9) }), true);
  assert.equal(f.host.reload({ key, token, frameUrl: frame('c'), at: at(1, 1, 1) }), true);
  assert.equal(f.address(), frame('c'), 'the later reload is the address');
  assert.deepEqual(f.frames(), [frame('b'), frame('c')]);
});

test('a record with stamps takes a message with none as before', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(4, 4, 4) }));
  f.host.held(notice(asset(2)));
  f.load();
  assert.equal(f.windows[0].shows, 0);
  f.host.held(notice(asset(1)));
  assert.equal(f.windows[0].shows, 1);
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b') }), true);
  assert.equal(f.address(), frame('b'));
});

test('stamps are checked: anything but three whole numbers of zero or more is refused, and a refused one changes nothing', t => {
  const f = fixture(t);
  const bad = [
    7, 'x', [], [1, 1, 1], at(1, 1), { file: 1, grant: 1 }, { ...at(1, 1, 1), extra: 1 }, at(-1, 1, 1), at(1.5, 1, 1), at(1, 'a', 1),
    at(1, 1, null), at(1, 1, NaN), at(1, 1, Infinity), at(1, 1, 2 ** 60),
  ];
  for (const stamps of bad) assert.throws(() => f.host.detach(spec({ at: stamps })), /stamps/, JSON.stringify(stamps));
  assert.equal(f.host.size(), 0);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  for (const stamps of bad) {
    assert.equal(f.host.held(notice(asset(2), stamps)), false, JSON.stringify(stamps));
    assert.throws(() => f.host.reload({ key, token, frameUrl: frame('b'), at: stamps }), /stamps/, JSON.stringify(stamps));
  }
  assert.deepEqual(f.frames(), []);
  f.load();
  assert.equal(f.windows[0].shows, 1);
});

test('an absent stamp is no stamp, and a wrong token still changes nothing', t => {
  const f = fixture(t);
  f.host.detach(spec({ at: at(1, 1, 1) }));
  assert.equal(f.host.held({ key, token: 'window-2', assetId: asset(2), at: at(5, 5, 5) }), false);
  assert.equal(f.host.reload({ key, token: 'window-2', frameUrl: frame('b'), at: at(5, 5, 5) }), false);
  assert.equal(f.host.held({ ...notice(asset(1)), at: null }), true);
  assert.equal(f.host.reload({ key, token, frameUrl: frame('b'), at: null }), true);
  assert.equal(f.address(), frame('b'));
  f.load();
  assert.equal(f.windows[0].shows, 1);
});
