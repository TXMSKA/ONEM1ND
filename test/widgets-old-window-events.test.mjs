import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const key = 'chat:clock';
const origin = 'https://example.invalid';
const part = n => ({
  id: 'clock', assetId: String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w',
  hash: String(n).padStart(64, '0'), widget: { detachable: true },
});

async function fixture(t) {
  const app = dom(), windows = [], opens = [], closes = [], events = [], sends = [], mints = [];
  const answer = Promise.withResolvers();
  let receive, delayed;
  let pause = false;
  const notices = [], frames = [], menus = [], refusals = [];
  class Window extends EventEmitter {
    shows = 0;
    destroyed = false;
    constructor() {
      super();
      windows.push(this);
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, send: (...args) => frames.push(args) });
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    hide() {}
    showInactive() { this.shows++; }
    setIgnoreMouseEvents() {}
  }
  const host = createWidgetHost({
    Menu: { buildFromTemplate: items => ({ popup: () => menus.push(items) }) },
    BrowserWindow: Window, confirmMounts: true, enforceWithdrawal: true, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: {
      send(_, event) {
        events.push(event);
        if (pause && ['attach', 'close'].includes(event.type)) delayed = event;
        else receive(event);
      },
    } }),
  });
  const desktop = {
    onEvent(fn) { receive = fn; },
    held(message) { notices.push({ message, accepted: host.held(message) }); },
    reload: host.reload,
    close(address, token) {
      closes.push([address, token]);
      if (refusals.shift()) throw new Error('desktop busy');
      return host.release(address, token);
    },
    detach(spec) { opens.push(spec); return opens.length === 2 ? answer.promise : host.detach(spec); },
  };
  const layer = createWidgetLayer(app.document, {
    window: app.win, desktop: () => desktop, storage: () => app.storage, t: key => key, timeout: null,
    onSend: text => sends.push(text),
    mint(_api, _chat, file) {
      const url = origin + '/widget-frame/' + String(mints.length + 1).padStart(64, '0');
      mints.push({ file, url });
      return { url, package: true, hash: part(Number(file.slice(0, 8))).hash, granted: [], decided: true, permissions: { network: [origin] } };
    },
  });
  const entry = () => layer.entry(key);
  const arrive = n => layer.arrive('chat', [part(n)]);
  const sender = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  async function startPage(win) {
    const board = dom(), root = board.document.createElement('main');
    board.document.body.append(root);
    board.document.ids.set('widget-root', root);
    const page = createWidgetPage(board.document, {
      spec: () => host.specFor(sender(win)),
      mounted: report => host.message(sender(win), 'mounted', [report]),
      attach: () => host.message(sender(win), 'attach', []),
    });
    t.after(() => page.dispose());
    const mounted = await page.start();
    win.webContents.emit('did-finish-load');
    return mounted;
  }
  t.after(() => { layer.dispose(); host.closeAll(); });
  app.document.body.append(layer.element);
  arrive(1);
  await tick();
  byAction(entry().node, 'detach').click();
  await tick();
  const page = await startPage(windows[0]);
  assert.equal(windows[0].shows, 1);
  arrive(2);
  await tick();
  assert.equal(opens.length, 2);
  assert.equal(windows.length, 1);
  function deliver() { assert.ok(delayed); pause = false; receive(delayed); }
  return { host, entry, windows, opens, closes, events, sends, mints, page, sender, startPage, answer,
    arrive, notices, frames, menus, refusals, pause: () => { pause = true; }, deliver };
}

function act(w, intent) {
  if (intent === 'close') w.windows[0].destroy();
  else if (intent === 'attach') w.page.attach();
  else w.page.entry.iframe.fire('error');
}

for (const intent of ['close', 'attach', 'frame error']) {
  test(intent + ' of the old window wins before the replacement open answers', async t => {
    const w = await fixture(t);
    const owner = w.entry(), [old, pending] = w.opens;
    assert.notEqual(pending.token, old.token);
    act(w, intent);
    assert.equal(w.events.at(-1).token, old.token);
    assert.equal(w.host.size(), 0);
    assert.notEqual(owner.token, pending.token, 'retire the pending token on delivery');
    await tick();
    function checkLocation() {
      if (intent === 'close') return assert.equal(w.entry(), null);
      assert.equal(w.entry(), owner);
      assert.equal(owner.detached, false);
      const mint = w.mints.at(-1);
      assert.equal(mint.file, pending.assetId);
      assert.notEqual(mint.url, pending.frameUrl);
      assert.equal(owner.iframe.getAttribute('src'), mint.url);
    }
    checkLocation();
    assert.deepEqual(w.closes, [[key, pending.token]], 'the first close preceded delivery of detach');

    const opened = w.host.detach(pending), late = w.windows[1];
    await w.startPage(late);
    w.host.message(w.sender(late), 'send', ['before acknowledgement']);
    assert.deepEqual(w.sends, []);
    w.answer.resolve(opened);
    await tick();
    assert.deepEqual(w.closes, [[key, pending.token], [key, pending.token]]);
    assert.equal(late.shows, 0);
    assert.ok(late.destroyed);
    assert.equal(w.host.size(), 0);
    checkLocation();

    assert.equal(w.host.reload({ key, token: pending.token, frameUrl: pending.frameUrl }), false);
    assert.equal(w.host.held({ key, token: pending.token, assetId: pending.assetId }), false);
    const before = w.events.length;
    w.host.message(w.sender(late), 'attach', []);
    assert.equal(w.events.length, before);
  });

  for (const reply of ['late', 'never']) {
    test(intent + ' retires the delivered replacement before its first spec, open reply ' + reply, async t => {
      const w = await fixture(t);
      const pending = w.opens[1];
      w.pause();
      act(w, intent);
      const result = w.host.detach(pending);
      const win = w.windows[1], sender = w.sender(win);
      const menu = { labels: { permissions: 'Permissions', export: 'Export' } };
      const outstandingMenu = w.host.menu(sender, menu);
      const items = w.menus[0];
      w.arrive(3);
      w.refusals.push(true, true);
      w.deliver();
      await tick();
      assert.ok(w.notices.some(({ message, accepted }) =>
        accepted && message.assetId === null && message.token === pending.token));
      assert.equal(w.host.size(), 1, 'the notice leaves teardown to the close request');
      const attempts = [key, pending.token];
      assert.deepEqual(w.closes, [attempts, attempts], 'try the close and its retry before the open reply');
      assert.equal(w.host.specFor(sender)?.frameUrl, undefined);
      assert.equal(w.host.reload({ key, token: pending.token, frameUrl: pending.frameUrl }), false);
      assert.deepEqual(w.frames, []);
      const before = w.events.length;
      for (const label of ['Export', 'Permissions']) items.find(item => item.label === label).click();
      assert.deepEqual(await outstandingMenu, { kind: 'none' });
      assert.deepEqual(await w.host.menu(sender, menu), { kind: 'none' });
      assert.equal(w.menus.length, 1);
      assert.equal(w.events.length, before);
      // Refuse the event-driven retry so the same record receives every page action.
      w.refusals.push(true);
      w.host.message(sender, 'send', ['ordinary page action']);
      w.host.message(sender, 'control-state', [{ id: 'clock', selected: true }]);
      w.host.message(sender, 'mounted', [{ load: 1, seq: 1, address: pending.at.address }]);
      const identity = { key, id: pending.id, chatId: pending.chatId, token: pending.token, closing: true };
      assert.deepEqual(w.events.slice(before), ['send', 'control-state', 'mounted'].map(type => ({ type, ...identity })));
      assert.deepEqual(w.sends, []);
      await tick();
      const page = await w.startPage(win);
      assert.equal(page?.entry.iframe ?? null, null);
      await tick();
      assert.equal(win.shows, 0);
      assert.equal(win.destroyed, true);
      assert.equal(w.host.size(), 0);
      if (reply === 'late') { w.answer.resolve(result); await tick(); }
      assert.deepEqual(w.closes, Array(4).fill(attempts));
      if (intent === 'close') assert.equal(w.entry(), null);
      else {
        assert.equal(w.entry().detached, false);
        assert.equal(w.entry().assetId, part(3).assetId);
        assert.equal(w.entry().iframe.getAttribute('src'), w.mints.at(-1).url);
      }
    });
  }
}
