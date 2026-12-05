import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { startElectronApp } from '../gui/electron.mjs';
import { APP_TARGETS } from '../gui/app-bridge.mjs';
import { renderBar } from '../gui/app/main.mjs';
import { renderEmbeddedApp, startEmbeddedApps, syncEmbeddedApp } from '../gui/app/embedded-apps.mjs';
import { text } from '../gui/app/i18n.mjs';
import { callAppBridge } from '../engine/service/app-bridge.mjs';
import { createHttpServer } from '../engine/service/http.mjs';
import { createDom } from './canvas-dom-fixture.mjs';
import { makeCoreFixture, dispose as disposeFixture } from './core-fixture.mjs';
import { dom as widgetDom } from './widgets-dom.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));

test('both editors receive the initial Spanish language and subsequent changes without reopening', async t => {
  const f = await desktop(t);
  for (const [index, name] of ['blueprint', 'void'].entries()) {
    f.update(name, 'es');
    const view = f.views[index];
    const hello = await f.call(view, 'hello', { app: name, appVersion: '1', protocol: 1 });
    assert.equal(hello.result.locale, 'es');
    view.finish('Editor');
    await settle();
  }
  for (const locale of ['en', 'es']) {
    f.update('void', locale);
    for (const view of f.views) {
      assert.deepEqual(view.events.findLast(event => event.name === 'host.locale').params, { locale });
      assert.equal(view.loads.length, 1);
    }
  }
});

test('detaching all three widgets before and after a Settings change can load every shell module', async t => {
  const assets = new URL('../gui/app/', import.meta.url);
  const fixture = await makeCoreFixture();
  const server = await createHttpServer({ store: fixture.store, paths: fixture.paths,
    assetDir: fileURLToPath(assets), now: () => fixture.clock.now });
  t.after(async () => { await server.close(); await disposeFixture(fixture); });
  const fresh = new Set();
  // Each window has a new module map. Packaged resources may also be fresh in the shared HTTP cache.
  async function open(entry, reload = false) {
    const files = new Set([entry, 'styles.css', 'atkinson-400.woff2', 'atkinson-700.woff2']);
    if (entry === 'index.html') files.add('favicon.svg');
    for (const file of files) {
      if (!fresh.has(file) || reload) {
        const response = await fetch(`http://127.0.0.1:${server.port}/app/${file}`);
        await response.arrayBuffer();
        if (!response.ok) return file + ' HTTP ' + response.status;
        const cache = response.headers.get('cache-control');
        if (file === entry) assert.equal(cache, 'no-store');
        if (/\bmax-age=[1-9]\d*\b/.test(cache) && !cache.includes('no-store')) fresh.add(file);
      }
      if (file.endsWith('.html') || file.endsWith('.mjs')) {
        const source = readFileSync(new URL(file, assets), 'utf8');
        for (const match of source.matchAll(/(?:from\s*["']\.\/|src="\/app\/)([\w-]+\.mjs)["']/g)) files.add(match[1]);
      }
    }
    return 'ready';
  }
  assert.equal(await open('index.html'), 'ready');
  const failures = [];
  for (const language of ['en', 'es']) {
    assert.equal(await open('index.html', true), 'ready');
    for (const kind of ['default', 'custom', 'fallback']) {
      const result = await open('widget-window.html');
      if (result !== 'ready') failures.push(`${kind}-${language}: ${result}`);
    }
  }
  assert.deepEqual(failures, []);
});

async function desktop(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const statuses = [], views = [];
  const service = { store: {}, principal: { audience: 'desktop' }, projects: [], aliases: [] };
  const permissions = () => Object.assign(new EventEmitter(), { setPermissionCheckHandler() {}, setPermissionRequestHandler() {} });
  const contents = () => Object.assign(new EventEmitter(), {
    mainFrame: { url: '' }, setWindowOpenHandler() {}, isDestroyed: () => false, close() {},
  });
  class Window extends EventEmitter {
    webContents = Object.assign(contents(), { send: (_channel, status) => statuses.push(status) });
    contentView = { addChildView() {}, removeChildView() {} };
    isVisible() { return true; }
    isDestroyed() { return false; }
    isMinimized() { return false; }
    getContentSize() { return [800, 600]; }
    async loadURL(url) { this.webContents.mainFrame.url = url; }
  }
  class View {
    document = { body: { innerText: '', childElementCount: 3 } };
    events = [];
    loads = [];
    webContents = Object.assign(contents(), {
      send: (_channel, event) => this.events.push(event),
      loadURL: url => {
        this.webContents.mainFrame.url = url;
        this.webContents.emit('did-start-navigation', {}, url, false, true);
        const load = Promise.withResolvers();
        this.loads.push(load);
        return load.promise;
      },
      stop() {},
    });
    constructor() {
      views.push(this);
      this.webContents.mainFrame.executeJavaScript = async code => runInNewContext(code, { document: this.document });
    }
    finish(label) {
      this.document.body.innerText = label;
      this.webContents.emit('did-finish-load');
      this.loads.at(-1).resolve();
    }
    setVisible(value) { this.visible = value; }
    setBounds() {}
  }
  const app = Object.assign(new EventEmitter(), { getPath: () => '.', getAppPath: () => '.', setPath() {}, getVersion: () => '1',
    requestSingleInstanceLock: () => true, async whenReady() {} });
  const runtime = await startElectronApp({ app, BrowserWindow: Window, WebContentsView: View, ipcMain: { handle() {}, on() {} },
    session: { defaultSession: permissions(), fromPartition: permissions }, dialog: {}, shell: {} }, ['--user-data-dir', '.'], {
    async createWizardServer({ sessionOptions }) {
      await sessionOptions.serviceStart({});
      return { origin: 'http://127.0.0.1:1', url: 'http://127.0.0.1:1/' };
    },
    async startConfiguredViewer() { return { viewerUrl: 'http://127.0.0.1:2/gui/viewer/' }; },
    async fetchImpl(url, init) {
      if (url.endsWith('/activity')) return { body: null };
      try {
        const data = await callAppBridge(service, JSON.parse(init.body));
        return { ok: true, json: async () => ({ data }) };
      } catch (error) { return { ok: false, json: async () => ({ error: { code: error.code } }) }; }
    },
  });
  const host = runtime.embeddedApps();
  t.after(() => host.dispose());
  return { statuses, views, host,
    update: (app, locale = 'en') => host.update({ app, locale, bounds: { x: 0, y: 40, width: 800, height: 560 }, token: 'fixture' }),
    call: (view, method, params) => host.call({ sender: view.webContents, senderFrame: view.webContents.mainFrame }, method, params),
  };
}

test('Blueprint keeps a loaded blank shell behind the placeholder and exposes Retry by 15 seconds', async t => {
  const f = await desktop(t);
  f.update('blueprint');
  const [view] = f.views;
  assert.equal(view.webContents.mainFrame.url, APP_TARGETS.blueprint.url);
  view.finish('');
  await settle();
  assert.equal(view.visible, false);
  t.mock.timers.tick(15_000);
  await settle();
  assert.deepEqual(f.statuses.at(-1), { app: 'blueprint', state: 'unavailable' });
  f.update('blueprint');
  view.finish('Your files');
  await settle();
  assert.equal(view.visible, true);
  assert.equal(f.statuses.at(-1).state, 'ready');
});

test('a stalled navigation expires and its late rejection cannot cancel a successful retry', async t => {
  const f = await desktop(t);
  f.update('blueprint');
  const [view] = f.views;
  t.mock.timers.tick(15_000);
  assert.equal(f.statuses.at(-1).state, 'unavailable');
  view.finish('Late editor');
  await settle();
  assert.equal(view.visible, false);
  f.update('blueprint');
  const abandoned = view.loads.at(-1);
  f.host.event({ name: 'app.bridge', envelope: { data: { app: 'blueprint', name: 'app.open', params: { location: 'shop', id: 'home' } } } });
  view.finish('Board');
  abandoned.reject(new Error('Replaced navigation'));
  await settle();
  assert.equal(f.statuses.at(-1).state, 'ready');
  assert.equal(view.visible, true);
});

test('a delayed editor can render before the deadline and an HTTP error page stays behind Retry', async t => {
  const f = await desktop(t);
  f.update('blueprint');
  const [view] = f.views;
  view.finish(' ');
  await settle();
  assert.equal(view.visible, false);
  view.document.body.innerText = 'Your files';
  t.mock.timers.tick(1000);
  await settle();
  assert.equal(view.visible, true);
  t.mock.timers.tick(15_000);
  assert.equal(f.statuses.at(-1).state, 'ready');
  f.host.event({ name: 'app.bridge', envelope: { data: { app: 'blueprint', name: 'app.open', params: { location: 'shop', id: 'home' } } } });
  view.webContents.emit('did-navigate', {}, view.webContents.mainFrame.url, 503);
  view.finish('Service unavailable');
  await settle();
  assert.equal(f.statuses.at(-1).state, 'unavailable');
  assert.equal(view.visible, false);
});

test('a rejected desktop update shows Retry and only clicking it repeats the request', async () => {
  const { document, host } = createDom();
  const stage = document.createElement('div');
  stage.setAttribute('data-embedded-stage', 'blueprint');
  stage.box = { left: 0, top: 0, width: 700, height: 500 };
  host.append(stage);
  document.querySelector = () => null;
  document.defaultView.getComputedStyle = () => ({ getPropertyValue: () => '' });
  let requests = 0;
  const app = { root: host, mode: 'blueprint', layout: 'desktop', language: 'es', api: { token: 'test' }, store: {},
    embeddedHost: { embeddedUpdate() { requests++; return Promise.reject(new Error('Viewer unavailable')); } } };
  let message;
  startEmbeddedApps(app, () => {
    message = renderEmbeddedApp(app, (key, params) => text('es', key, params));
    syncEmbeddedApp(app);
  });
  syncEmbeddedApp(app);
  await settle();
  assert.equal(message?.dataset.embeddedState, 'unavailable');
  assert.equal(requests, 1);
  message.querySelector('[data-action="retry-embedded-app"]').fire('click');
  await settle();
  assert.equal(requests, 2);
});

for (const name of ['blueprint', 'void']) {
  test(name + ' returns the retained child status and Spanish locale to a fresh viewer', async t => {
    const f = await desktop(t);
    f.update(name);
    const [view] = f.views;
    view.finish('Editor');
    await settle();
    f.host.update({ app: null });
    f.statuses.length = 0;
    f.update(name, 'es');
    assert.deepEqual(f.statuses.at(-1), { app: name, state: 'ready' });
    assert.equal(view.loads.length, 1);
    assert.deepEqual(view.events.findLast(event => event.name === 'host.locale').params, { locale: 'es' });
  });
}

test('Void can read first-use settings with no project through the desktop bridge', async t => {
  const f = await desktop(t);
  f.update('void', 'es');
  const [view] = f.views;
  const hello = await f.call(view, 'hello', { app: 'void', appVersion: '1', protocol: 1 });
  assert.equal(hello.result.locale, 'es');
  assert.deepEqual(await f.call(view, 'void.project', {}), { result: null });
  for (const key of ['settings', 'position:undefined', 'recents', 'tours', 'languages:undefined']) {
    assert.deepEqual(await f.call(view, 'void.storage.load', { key }), { result: null }, key);
  }
  assert.deepEqual(await f.call(view, 'void.storage.load', { key: 'settings', location: 'missing' }), { error: { code: 'denied' } });
});

test('only the selected desktop mode gets a filled background, including while hovering its neighbour', () => {
  const { host } = createDom();
  const css = readFileSync(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  for (const mode of ['map', 'blueprint', 'document']) {
    const app = { mode, layout: 'desktop', root: host, language: 'en', store: { capabilities: [] } };
    const bar = renderBar(app, key => text('en', key), { waiting: 0 });
    const selected = bar.querySelectorAll('.mode[aria-pressed="true"]');
    assert.equal(selected.length, 1);
    assert.equal(selected[0].getAttribute('data-action'), 'mode-' + mode);
  }
  const hoverRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').some(selector => selector.trim().startsWith('.mode:hover')));
  for (const [, , declarations] of hoverRules) {
    assert.doesNotMatch(declarations, /background(?:-color)?\s*:\s*(?!transparent\b)\S/);
  }
});

test('the detached authored Close destroys the English and then the Spanish widget on the same host', async () => {
  const origin = 'http://127.0.0.1:2', events = [];
  let native;
  class Window extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {}, send() {} });
    constructor() { super(); native = this; }
    loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
    isDestroyed() { return this.destroyed === true; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    setIgnoreMouseEvents() {}
    setBounds() {}
  }
  const host = createWidgetHost({ BrowserWindow: Window, origin: () => origin, hidden: true,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel, event) => events.push(event) } }) });
  for (const language of ['en', 'es']) {
    const id = 'custom-' + language;
    host.detach({ chatId: 'chat', id, language, chrome: 'own', width: 320, height: 148, x: 0, y: 0,
      assetId: '00000000-0000-4000-8000-000000000001.html', frameUrl: origin + '/widget-frame/' + 'a'.repeat(64) });
    const event = { sender: native.webContents, senderFrame: native.webContents.mainFrame };
    const { document, win } = widgetDom();
    document.ids.set('widget-root', document.createElement('main'));
    const bridge = { spec: () => host.specFor(event) };
    for (const name of ['minimize', 'resize', 'close']) bridge[name] = (...args) => host.message(event, name, args);
    const child = createWidgetPage(document, bridge, { window: win });
    const page = await child.start();
    const send = (type, fields = {}) => win.emit(page.entry.iframe.contentWindow, { onem1nd: 1, type, ...fields });
    send('ready');
    assert.equal(page.entry.iframe.posted.find(message => message.type === 'init').language, language);
    send('controls', { minimize: true, detach: true, close: true });
    send('minimize');
    assert.equal(document.documentElement.lang, language);
    assert.equal(page.node.getAttribute('data-state'), 'minimized');
    assert.equal(page.node.getAttribute('data-chrome'), 'own');
    send('close');
    assert.equal(native.isDestroyed(), true);
    assert.equal(events.at(-1).type, 'close');
    assert.equal(events.at(-1).id, id);
    child.dispose();
  }
});

test('a detached widget with missing authored buttons keeps Spanish when its default frame appears', async () => {
  const { document, win } = widgetDom();
  document.ids.set('widget-root', document.createElement('main'));
  const spec = { chatId: 'chat', id: 'fallback-es', label: 'Notas', language: 'es', chrome: 'own',
    width: 320, height: 148, frameUrl: 'http://127.0.0.1:2/widget-frame/' + 'a'.repeat(64) };
  const child = createWidgetPage(document, { spec: () => spec }, { window: win, controlsWait: 100 });
  try {
    const page = await child.start();
    win.emit(page.entry.iframe.contentWindow, { onem1nd: 1, type: 'ready' });
    assert.equal(page.node.getAttribute('data-chrome'), 'own');
    win.advance(100);
    assert.equal(page.node.getAttribute('data-chrome'), 'default');
    assert.equal(document.documentElement.lang, 'es');
    assert.equal(page.entry.iframe.posted.find(message => message.type === 'init').language, 'es');
    assert.equal(page.node.querySelector('[data-widget-action="close"]').getAttribute('aria-label'), text('es', 'widgetClose'));
  } finally { child.dispose(); }
});
