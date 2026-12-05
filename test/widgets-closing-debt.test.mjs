import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetLayer, STORAGE_KEY } from '../gui/app/widget-windows.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const key = 'chat:clock';
const origin = 'https://example.invalid';
const asset = n => String(n).padStart(8, '0') + '-0000-4000-8000-000000000000.html';

function fixture(t) {
  const { document, win, storage } = dom();
  const opens = [], closes = [], sends = [], refusals = [];
  let sender, receive;
  class Window extends EventEmitter {
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
      sender = { sender: this.webContents };
    }
    isDestroyed() { return this.destroyed === true; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
  }
  const host = createWidgetHost({
    BrowserWindow: Window, hidden: true, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => receive(event) } }),
  });
  const bridge = {
    onEvent(listener) { receive = listener; },
    detach(spec) { opens.push(spec); return host.detach(spec); },
    close(address, token) {
      closes.push([address, token]);
      if (refusals.length) return refusals.shift()();
      return host.release(address, token);
    },
  };
  const service = { mint: (_api, _chat, id) => origin + '/widget-frame/' + id.slice(0, 8).padStart(64, '0') + '/index.html' };
  const layer = createWidgetLayer(document, {
    window: win, storage: () => storage, desktop: () => bridge, t: name => name,
    mint: (...args) => service.mint(...args), onSend: text => sends.push(text),
  });
  document.body.append(layer.element);
  t.after(() => { layer.dispose(); host.closeAll(); });
  const entry = () => layer.entry(key);
  return {
    layer, host, bridge, service, opens, closes, sends, entry, refusals, storage,
    arrive: n => layer.arrive('chat', [{ id: 'clock', assetId: asset(n), widget: { detachable: true } }]),
    detach: () => byAction(entry().node, 'detach').click(),
    event: (type, token, chatId = 'chat') => receive({ type, token, chatId, id: 'clock', assetId: asset(1), text: 'probe' }),
    message: type => host.message(sender, type, type === 'send' ? ['probe'] : []),
  };
}

function refuse() { throw new Error('desktop busy'); }

async function open(w, version = 1) {
  w.arrive(version);
  await tick();
  w.detach();
  await tick();
  assert.equal(w.host.size(), 1);
  return w.opens.at(-1).token;
}

test('one refusal closes the actual window after the entry and saved record are gone', async t => {
  const w = fixture(t);
  const token = await open(w);
  w.refusals.push(refuse);
  w.layer.close(key);
  assert.equal(w.entry(), null);
  assert.deepEqual(w.layer.records(), []);
  assert.deepEqual(JSON.parse(w.storage.getItem(STORAGE_KEY)).items, []);
  await tick();
  assert.deepEqual(w.closes, [[key, token], [key, token]]);
  assert.equal(w.host.size(), 0);
});

test('two refusals leave one ask per matching event, even with a successor and a pending answer', async t => {
  const w = fixture(t);
  const token = await open(w);
  const answer = Promise.withResolvers();
  w.refusals.push(refuse, refuse, () => answer.promise);
  w.layer.close(key);
  w.arrive(2);
  const successor = w.entry();
  await tick();
  assert.ok(successor.iframe);
  w.event('state', token, 'other');
  w.event('close', 'wrong-token');
  w.event('send', undefined);
  assert.equal(w.closes.length, 2);
  w.message('send');
  w.message('minimize');
  assert.equal(w.closes.length, 3);
  answer.reject(new Error('still busy'));
  await tick();
  assert.equal(w.closes.length, 3);
  w.message('restore');
  await tick();
  w.event('close', token);
  assert.deepEqual(w.closes, Array(4).fill([key, token]));
  assert.deepEqual(w.sends, []);
  assert.equal(w.entry(), successor);
  assert.equal(w.host.size(), 0);
});

test('a successor open replaces the debt while the predecessor close answer is held', async t => {
  const w = fixture(t);
  const token = await open(w);
  const answer = Promise.withResolvers();
  w.refusals.push(() => answer.promise);
  w.layer.close(key);
  const successor = await open(w, 2);
  answer.reject(new Error('old refusal'));
  await tick();
  w.event('close', token);
  assert.deepEqual(w.closes, [[key, token]]);
  assert.equal(w.host.size(), 1);
  assert.equal(w.entry().token, successor);
});

for (const existing of [false, true]) {
  const move = existing ? 'a detach that finds an existing window' : 'a late open for a closed entry';
  test(move + ' retires its own token', async t => {
    const w = fixture(t);
    const answer = Promise.withResolvers();
    const detach = w.bridge.detach;
    w.bridge.detach = spec => {
      detach(spec);
      if (existing) assert.equal(w.host.detach(spec).existing, true);
      return answer.promise;
    };
    const token = await open(w);
    if (!existing) w.layer.close(key);
    w.refusals.push(refuse, refuse);
    answer.resolve({ existing });
    await tick();
    assert.deepEqual(w.closes, [[key, token], [key, token]]);
    if (existing) assert.ok(w.entry().iframe && !w.entry().detached);
    else assert.equal(w.entry(), null);
    w.message('send');
    await tick();
    assert.deepEqual(w.closes, Array(3).fill([key, token]));
    assert.deepEqual(w.sends, []);
    assert.equal(w.host.size(), 0);
  });
}

for (const failMint of [false, true]) {
  const failure = failMint ? 'a failed replacement mint' : 'a refused replacement close';
  test(failure + ' restores the board and asks twice for the old token', async t => {
    const w = fixture(t);
    const token = await open(w);
    const mint = w.service.mint;
    if (failMint) w.service.mint = (...args) => { w.service.mint = mint; return Promise.reject(new Error('no address')); };
    w.refusals.push(refuse, refuse);
    w.arrive(2);
    await tick();
    assert.ok(w.entry().iframe && !w.entry().detached);
    assert.deepEqual(w.closes, [[key, token], [key, token]]);
    assert.equal(w.host.size(), 1);
    w.message('send');
    await tick();
    assert.deepEqual(w.closes, Array(3).fill([key, token]));
    assert.deepEqual(w.sends, []);
    assert.equal(w.host.size(), 0);
  });
}

test('an older open acknowledgement cannot clear the successor closing debt', async t => {
  const w = fixture(t);
  const answer = Promise.withResolvers();
  const detach = w.bridge.detach;
  w.bridge.detach = spec => {
    const opened = detach(spec);
    w.bridge.detach = detach;
    return answer.promise.then(() => opened);
  };
  await open(w);
  w.layer.close(key);
  const successor = await open(w, 2);
  w.refusals.push(refuse, refuse);
  w.layer.close(key);
  await tick();
  answer.resolve();
  await tick();
  assert.deepEqual(w.closes, [[key, successor], [key, successor]]);
  w.message('send');
  await tick();
  assert.deepEqual(w.closes, Array(3).fill([key, successor]));
  assert.equal(w.host.size(), 0);
});

test('a queued attach closes the replacement with its own token and accepts an absent answer', async t => {
  const w = fixture(t);
  const answer = Promise.withResolvers();
  const detach = w.bridge.detach;
  w.bridge.detach = spec => {
    const opened = detach(spec);
    return answer.promise.then(() => opened);
  };
  const old = await open(w);
  w.arrive(2);
  w.message('attach');
  assert.equal(w.entry().line.has('attach'), true);
  w.refusals.push(() => w.host.release(key, old), refuse, refuse);
  answer.resolve();
  await tick();
  const replacement = w.opens.at(-1).token;
  assert.notEqual(replacement, old);
  assert.deepEqual(w.closes, [[key, old], [key, replacement], [key, replacement]]);
  assert.ok(w.entry().iframe && !w.entry().detached);
  assert.equal(w.host.release(key, replacement), true);
  w.event('state', replacement);
  await tick();
  w.event('state', replacement);
  assert.deepEqual(w.closes, [[key, old], ...Array(3).fill([key, replacement])]);
  assert.equal(w.host.size(), 0);
});
