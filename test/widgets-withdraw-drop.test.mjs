import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { disposeWidgets, inlineWidget } from '../gui/app/widgets.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const origin = 'https://example.invalid';
const sites = ['https://clock.example', 'https://weather.example'];
const item = { id: 'clock', hash: 'a'.repeat(64), assetId: '00000001-0000-4000-8000-000000000000.m1w', widget: { detachable: true } };
const key = 'chat:clock';
const url = n => origin + '/widget-frame/' + String(n).padStart(64, '0') + '/index.html';
const stamps = (grant, address) => ({ file: 1, grant, address });
const frame = document => document.querySelector('iframe');

function desktop(t, enforceWithdrawal = false) {
  const windows = [], bridge = new EventEmitter();
  class Window extends EventEmitter {
    visible = false;
    destroyed = false;
    constructor() {
      super();
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        send: (channel, value) => this.webContents.emit(channel, value),
      });
      windows.push(this);
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    showInactive() { this.visible = true; }
    hide() { this.visible = false; }
  }
  const host = createWidgetHost({
    BrowserWindow: Window, confirmMounts: true, enforceWithdrawal, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_, event) => bridge.emit('event', event) } }),
  });
  t.after(() => host.closeAll());
  const api = { ...host, close: host.release, onEvent(fn) { bridge.on('event', fn); return () => bridge.off('event', fn); } };
  return { api, host, windows };
}

function pageFor(t, host, win, { holdMount, holdSpec, hasDrop = true } = {}) {
  const { document } = dom();
  const root = document.createElement('main');
  document.body.append(root);
  document.ids.set('widget-root', root);
  const sender = win.webContents, event = { sender, senderFrame: sender.mainFrame };
  const reports = [];
  const listen = (name, fn) => {
    const channel = WIDGET_CHANNEL + name;
    sender.on(channel, fn);
    return () => sender.off(channel, fn);
  };
  const page = createWidgetPage(document, {
    spec() {
      const spec = host.specFor(event);
      return holdSpec ? holdSpec.promise.then(() => spec) : spec;
    },
    onFrame: fn => listen('frame', fn),
    ...(hasDrop ? { onDrop: fn => listen('drop', fn) } : {}),
    mounted(...args) {
      reports.push({ args, url: frame(document)?.getAttribute('src') });
      if (!holdMount || !Object.hasOwn(args[0], 'address')) host.message(event, 'mounted', args);
    },
  }, { timeout: null });
  win.once('closed', () => { page.dispose(); root.remove(); });
  t.after(() => page.dispose());
  return { document, reports, event, start: () => page.start() };
}

async function widget(t, display, initial) {
  const { document, win } = dom();
  const entries = new Map();
  const desk = desktop(t, true);
  let granted = initial, mints = 0, pending;
  const options = {
    chatId: 'chat', entries, window: win, desktop: () => desk.api, t: name => name, timeout: null,
    mint() {
      const answer = { url: url(++mints), package: true, hash: item.hash, permissions: { network: sites }, granted, decided: true };
      return pending ? pending.promise.then(() => answer) : answer;
    },
  };
  let layer;
  if (display === 'inline') {
    document.body.append(inlineWidget(document, options, { id: 'message' }, item));
    t.after(() => disposeWidgets([entries]));
  } else {
    layer = createWidgetLayer(document, options);
    document.body.append(layer.element);
    layer.arrive('chat', [item]);
    t.after(() => layer.dispose());
  }
  await tick();
  const entry = layer ? layer.entry(key) : entries.get('message:clock');
  let page, window;
  if (display === 'detached') {
    byAction(entry.node, 'detach').click();
    await tick();
    window = desk.windows[0];
    page = pageFor(t, desk.host, window, { holdMount: true });
    await page.start();
    window.webContents.emit('did-finish-load');
    desk.host.message(page.event, 'mounted', page.reports.at(-1).args);
    assert.equal(window.visible, true);
  }
  return {
    document: page?.document ?? document, appDocument: document, page, window, entry, host: desk.host,
    async change(network) {
      pending = Promise.withResolvers();
      granted = network;
      await reconcileAccess(() => ({ grants: [{ hash: item.hash, network }] }), [item.hash]);
      assert.deepEqual(entry.access.granted, network);
      return pending;
    },
  };
}

for (const display of ['inline', 'floating', 'detached']) {
  test(display + ' removes the withdrawn frame in the access call, before the replacement mint answers', async t => {
    const w = await widget(t, display, sites);
    const old = frame(w.document);
    assert.ok(old);
    const initialReports = w.page?.reports.slice();
    // Observe the grant assignment inside applyAccess, before control returns to the access turn.
    let access = w.entry.access;
    const atApply = [];
    Object.defineProperty(w.entry, 'access', {
      get: () => access,
      set(value) { access = value; atApply.push(frame(w.document)); },
    });
    const mint = await w.change([sites[1]]);
    assert.deepEqual(atApply, [null]);
    assert.equal(frame(w.document), null);
    if (w.page) {
      assert.deepEqual(w.page.reports, initialReports);
      assert.equal(w.window.destroyed, true);
      assert.equal(w.host.size(), 0);
      assert.equal(frame(w.appDocument), null);
    }
    mint.resolve();
    await tick();
    const replacement = frame(w.appDocument);
    assert.ok(replacement);
    assert.notEqual(replacement.getAttribute('src'), old.getAttribute('src'));
    assert.deepEqual(w.entry.minted, [sites[1]]);
    if (w.page) {
      assert.equal(w.entry.detached, false);
      assert.equal(w.entry.iframe, replacement);
      assert.equal(frame(w.document), null);
      assert.deepEqual(w.page.reports, initialReports);
    }
  });

  test(display + ' keeps the existing document when a site is added until its replacement mounts', async t => {
    const w = await widget(t, display, [sites[0]]);
    const old = frame(w.document);
    assert.ok(old);
    const drops = [];
    w.window?.webContents.on(WIDGET_CHANNEL + 'drop', value => drops.push(value));
    const mint = await w.change(sites);
    assert.equal(frame(w.document), old);
    mint.resolve();
    await tick();
    assert.ok(frame(w.document));
    assert.notEqual(frame(w.document), old);
    assert.deepEqual(drops, []);
    assert.deepEqual(w.entry.minted, sites);
  });
}

const spec = { ...item, chatId: 'chat', token: 'window_1', x: 0, y: 0, width: 300, height: 200, frameUrl: url(1), at: stamps(1, 1) };
const notice = { key, token: spec.token, assetId: item.assetId, at: stamps(2, 1), dropBefore: 2 };

test('only the owning page can confirm an empty document, and only a live token receives a drop', async t => {
  const { host, windows } = desktop(t);
  host.detach(spec);
  const old = pageFor(t, host, windows[0]);
  await old.start();
  host.detach({ ...spec, token: 'window_2' });
  const win = windows[1], page = pageFor(t, host, win);
  await page.start();
  win.webContents.emit('did-finish-load');
  host.held({ key, token: 'window_2', assetId: item.assetId, at: spec.at, count: 1 });
  assert.equal(win.visible, true);
  assert.equal(host.held(notice), false);
  assert.equal(host.reload({ ...notice, frameUrl: url(3), at: stamps(2, 3) }), false);
  const wrongFrame = { ...page.event, senderFrame: { url: page.event.senderFrame.url } };
  for (const sender of [old.event, wrongFrame, { sender: page.event.sender }]) host.message(sender, 'mounted', [{ load: 1, seq: 2 }]);
  host.message(page.event, 'mounted', [undefined]);
  assert.equal(win.visible, true);
  assert.deepEqual(page.reports.map(report => report.args), [[{ load: 1, seq: 1, address: 1 }]]);
  host.message(page.event, 'mounted', [{ load: 1, seq: 2 }]);
  assert.equal(win.visible, false);
  host.message(page.event, 'mounted', [{ load: 1, seq: 3, address: 1 }]);
  assert.equal(win.visible, true);
  host.release(key, 'window_2');
  assert.equal(host.held({ ...notice, token: 'window_2' }), false);
  assert.equal(host.reload({ ...notice, token: 'window_2', frameUrl: url(3), at: stamps(2, 3) }), false);
  assert.deepEqual(page.reports.map(report => report.args), [[{ load: 1, seq: 1, address: 1 }]]);
});

test('without enforcement a reload that overtakes the withdrawal drops the old document before its frame is delivered', async t => {
  const { host, windows } = desktop(t);
  host.detach(spec);
  const win = windows[0], page = pageFor(t, host, win);
  await page.start();
  win.webContents.emit('did-finish-load');
  host.held({ ...notice, at: spec.at, dropBefore: undefined, count: 1 });
  assert.equal(win.visible, true);
  let replacement;
  const contents = win.webContents;
  contents.send = (channel, message) => {
    if (channel === WIDGET_CHANNEL + 'frame') replacement = message;
    else contents.emit(channel, message);
  };
  host.reload({ key, token: spec.token, frameUrl: url(3), at: stamps(2, 3), dropBefore: 2 });
  host.held(notice);
  host.message(page.event, 'mounted', [{ load: 1, seq: 1, address: 1 }]);
  assert.equal(win.visible, false);
  assert.equal(frame(page.document), null);
  assert.deepEqual(page.reports.map(report => report.args), [[{ load: 1, seq: 1, address: 1 }], [{ load: 1, seq: 2 }]]);
  contents.emit(WIDGET_CHANNEL + 'frame', replacement);
  assert.equal(frame(page.document).getAttribute('src'), url(3));
  assert.equal(win.visible, true);
});

for (const timing of ['before the spec request', 'while its answer is in flight']) {
  test('without enforcement a drop ' + timing + ' prevents an old spec or frame from restoring the withdrawn document', async t => {
    const { host, windows } = desktop(t);
    host.detach(spec);
    const win = windows[0], holdSpec = Promise.withResolvers();
    if (timing === 'before the spec request') host.held(notice);
    const page = pageFor(t, host, win, { holdSpec });
    const started = page.start();
    if (timing !== 'before the spec request') host.held(notice);
    holdSpec.resolve();
    await started;
    win.webContents.send(WIDGET_CHANNEL + 'frame', { frameUrl: url(1), addressAt: 1, load: 1 });
    assert.equal(frame(page.document), null);
    assert.deepEqual(page.reports, [{ args: [{ load: 1, seq: 1 }], url: undefined }]);
    host.reload({ key, token: spec.token, frameUrl: url(3), at: stamps(2, 3) });
    host.held(notice);
    assert.equal(frame(page.document).getAttribute('src'), url(3));
    assert.deepEqual(page.reports.at(-1).args, [{ load: 1, seq: 2, address: 3 }]);
  });
}

test('a bridge without onDrop can still mount its spec and receive replacement frames', async t => {
  const { host, windows } = desktop(t);
  host.detach(spec);
  const page = pageFor(t, host, windows[0], { hasDrop: false });
  await page.start();
  host.reload({ key, token: spec.token, frameUrl: url(2), at: stamps(1, 2) });
  assert.deepEqual(page.reports, [{ args: [{ load: 1, seq: 1, address: 1 }], url: url(1) }, { args: [{ load: 1, seq: 2, address: 2 }], url: url(2) }]);
});

// K1 owns the generator and its DOM oracle. Replay its recorded witnesses through its single-seed entry point.
const orderingFile = fileURLToPath(new URL('./widgets-queue-orders-4.test.mjs', import.meta.url));
const witnesses = [
  ['detach mint withdraws the app frame before the open acknowledgement', [740009]],
  ['already hidden page drops before close', [
    740010, 740072, 740130, 740178, 740300, 740338, 740368, 740654, 740756, 740770, 740890, 740954,
    740984, 741052, 741116, 741126, 741186, 741206, 741272, 741294, 741334, 741344, 741376, 741404,
    741420, 741430, 741590, 741804, 741848, 741970, 741982, 742046, 742070, 742152, 742186, 742188,
    742222, 742300, 742346, 742402, 742438, 742496, 742520, 742576, 742616, 742666, 742708, 742866,
    742948, 743078, 743124, 743144, 743192, 743266, 743440, 743484, 743496, 743510, 743556, 743572,
    743602, 743678, 743686, 743756, 743782, 743866,
  ]],
  ['page drops while the replacement frame is in flight', [
    740054, 740060, 740104, 740312, 740416, 740466, 740514, 740566, 740574, 740644, 740672, 740674,
    740876, 740882, 741176, 741422, 741482, 741732, 741868, 742016, 742118, 742132, 742220, 742274,
    742324, 742344, 742348, 742356, 742400, 742490, 742526, 742610, 742658, 742660, 742714, 742736,
    742754, 742758, 742774, 742784, 742842, 742894, 743236, 743288, 743354, 743422, 743538, 743692,
    743996, 743998,
  ]],
  ['withdrawal crosses a counted ready answer', [
    740152, 740352, 740440, 740478, 740550, 740658, 740782, 740832, 740926, 741162, 741214, 741274,
    741290, 741300, 741316, 741388, 741614, 741658, 741672, 741810, 742136, 742212, 742214, 742358,
    742368, 742376, 742440, 742510, 742522, 742550, 742634, 742644, 742692, 742798, 742814, 742852,
    742886, 742968, 742994, 743042, 743044, 743098, 743254, 743262, 743324, 743464, 743504, 743610,
    743630, 743760, 743770, 743902, 743918, 743924, 743946, 743978, 743988,
  ]],
  ['detached page drops during shuffled deliveries', [
    740038, 740233, 740332, 740400, 740432, 740464, 740662, 741074, 741170, 741255, 741268, 741456,
    741458, 741622, 741791, 741895, 742040, 742084, 742098, 742134, 742194, 742236, 742384, 742493,
    742516, 742592, 742637, 742670, 742769, 743015, 743557, 743585, 743636, 743712, 743720, 743952,
    744002,
  ]],
];
for (const [name, seeds] of witnesses) {
  for (const seed of seeds) {
    test('P13 ' + name + ' (seed ' + seed + ')', () => {
      const env = { ...process.env, QUEUE_BASE: '740006', QUEUE_SEED: String(seed) };
      delete env.NODE_TEST_CONTEXT;
      const replay = spawnSync(process.execPath, [
        '--test', '--test-reporter=tap', '--test-name-pattern=^seeded widget queue orderings', orderingFile,
      ], { env, encoding: 'utf8', windowsHide: true });
      if (replay.error) throw replay.error;
      assert.equal(replay.status, 0, replay.stdout + replay.stderr);
      assert.match(replay.stdout, /base 740006, passed 1\/1\b/);
    });
  }
}
