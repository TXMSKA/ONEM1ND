import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetLayer, STORAGE_KEY } from '../gui/app/widget-windows.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const key = 'chat:clock';
const origin = 'https://example.invalid';
const sites = (file, decision) => decision === 'granted' ? [file.site] : [];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hashOf = n => n.toString(16).padStart(64, '0');

// Mulberry32. Seed parity identifies the cohort even when replaying without its base.
function generator(seed) {
  let state = seed;
  return limit => {
    state = (state + 0x6d2b79f5) >>> 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return Math.floor((((x ^ (x >>> 14)) >>> 0) / 2 ** 32) * limit);
  };
}

async function ordering(seed, trace, clock) {
  const pick = generator(seed);
  const choose = items => items[pick(items.length)];
  const paired = Boolean(seed % 2);
  const length = 12 + pick(9);
  const { document, win, storage, Node } = dom();
  const records = new Map();
  const files = new Map();
  const frames = new Map();
  const tokens = new Map();
  const windows = new Set();
  const held = [];
  const violations = new Set();
  let relayedSends = 0, acceptedSends = 0;
  let sequence = 0, lifetime = 1, current = null, expectedEntry = null, latestMint;
  let frameMint, loadingHolder, dialogRequest, dialogWrite, menuItems;
  let refusedWindow, blockingGet, dialogGets = 0;
  const dialogAnswers = new Map();
  const writes = [];
  let opening, receive, layer, faults = false, count = 0;
  const entry = () => layer.entry(key);
  const decision = file => records.get(file.hash) ?? 'none';
  const check = (ok, point) => { if (!ok) violations.add(point); };

  function hold(kind, owner, outcome, answer) {
    const gate = Promise.withResolvers();
    const call = { id: ++sequence, kind, owner, outcome, gate, answer };
    held.push(call);
    return call;
  }

  function mint(_api, _chat, assetId) {
    const file = files.get(assetId);
    const stored = decision(file);
    const url = origin + '/widget-frame/' + hashOf(frames.size + 1) + '/index.html';
    const reason = 'answer ' + (frames.size + 1);
    frames.set(url, { file, granted: sites(file, stored) });
    const call = hold('mint', file.owner, 'ok', {
      url, package: true, hash: file.hash, permissions: { network: [file.site], networkReason: reason },
      decided: stored !== 'none', granted: sites(file, stored),
    });
    frames.get(url).call = call;
    dialogAnswers.set(reason, { file, call });
    latestMint = call;
    // An in-app start paints a fresh loading status before asking for its URL.
    // A detach can ask for a second URL while that same status is on screen.
    const e = entry();
    const holder = e?.node?.querySelector('[data-widget-state="loading"]');
    if (current === file && !e?.iframe && holder && holder !== loadingHolder) {
      frameMint = call;
      loadingHolder = holder;
    }
    return call.gate.promise;
  }

  // Only these window lifecycle and renderer notifications change the observed desktop.
  // In particular, the bridge returning true does not establish what the window loaded.
  class WindowDouble extends EventEmitter {
    constructor() {
      super();
      this.open = opening;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        send: (channel, message) => {
          if (channel !== WIDGET_CHANNEL + 'frame') return;
          this.webContents.emit('frame', message);
          if (this.page) this.checkFrame();
        },
      });
      windows.add(this);
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    focus() {}
    isDestroyed() { return !windows.has(this); }
    destroy() { this.page?.dispose(); windows.delete(this); this.emit('closed'); }
    get assetId() { return this.page?.page()?.spec.assetId; }
    get frame() { return frames.get(this.page?.page()?.entry.iframe?.getAttribute('src')); }
    showInactive() {
      const spec = this.page.page().spec;
      this.shown = true;
      check(this.open.owner === lifetime && current?.id === spec.assetId && entry()?.assetId === spec.assetId &&
        entry() === expectedEntry && entry()?.token === this.open.token,
        'P5 host showed a page for a different live file or token');
      this.checkFrame();
    }
    checkFrame() {
      check(this.frame?.file === this.open.file && this.assetId === this.open.file.id,
        'P1 desktop showed a file different from the entry at open send');
    }
  }
  // QA 6's renderer mounts the spec current at page start and receives real host reloads.
  async function page(window) {
    trace.push('page' + window.open.file.n);
    const { document } = dom();
    const root = document.createElement('div');
    document.body.append(root);
    document.ids.set('widget-root', root);
    const contents = window.webContents;
    window.page = createWidgetPage(document, {
      spec: () => host.specFor({ sender: contents }),
      onFrame(fn) { contents.on('frame', fn); return () => contents.off('frame', fn); },
      hit() {}, resize() {},
    }, { timeout: null });
    await window.page.start();
    contents.emit('did-finish-load');
  }
  const host = createWidgetHost({
    BrowserWindow: WindowDouble, origin: () => origin,
    Menu: { buildFromTemplate(items) { menuItems = items; return { popup() {} }; } },
    mainWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        send(_channel, event) {
          if (event.type === 'send') relayedSends++;
          receive(event);
        },
      },
    }),
  });
  const native = () => [...windows][0];

  // Host commands run in send order. Their acknowledgements can outlive their entry.
  function desktopCall(kind, owner, apply, refuse = false) {
    const successor = owner !== lifetime && native()?.open.owner === lifetime ? native() : null;
    const previousFrame = successor?.frame;
    const failed = (faults && pick(32) === 0) || refuse;
    const answer = failed ? undefined : apply();
    if (successor) {
      check(native() === successor && successor.frame === previousFrame, 'P2 dead call changed successor window');
    }
    const outcome = failed ? 'fail' : answer?.existing ? 'existing' : answer === false ? 'absent' : 'ok';
    return hold(kind, owner, outcome, answer);
  }
  const bridge = {
    ...host,
    onEvent(fn) { receive = fn; return () => { receive = null; }; },
    detach(spec) {
      const owner = frames.get(spec.frameUrl)?.file.owner;
      check(owner === lifetime && current?.id === entry()?.assetId, 'P2 stale open sent for successor');
      check(spec.assetId === current?.id, 'P1 open sent for wrong file');
      check(typeof spec.token === 'string' && spec.token.length > 0 && !tokens.has(spec.token), 'P2 reused or missing open token');
      tokens.set(spec.token, owner);
      const previousWindow = native();
      opening = { file: current, owner, token: spec.token };
      const call = desktopCall('open', owner, () => {
        const answer = host.detach(spec);
        if (faults) pick(12); // Preserve the step draws for seeds recorded before duplicate delivery was removed.
        return answer;
      });
      call.previousWindow = previousWindow;
      return call.gate.promise;
    },
    close(address, token) {
      const window = native();
      const owner = token === undefined ? lifetime : tokens.get(token);
      const e = entry();
      const liveOwner = current && e && !e.removed && window?.open.owner === lifetime;
      const addressed = window && address === key && (token === undefined ? liveOwner : token === window.open.token);
      const refuse = addressed && refusedWindow === window;
      if (refuse) refusedWindow = null;
      const call = desktopCall('close', owner, () => host.release(address, token), refuse);
      if (addressed && call.outcome === 'fail') {
        window.refusals = (window.refusals ?? 0) + 1;
        window.refusedClose = call;
        trace.push('desktop refused close' + call.id + (token === undefined ? ' by live key' : ' by own token'));
      }
      return call.gate.promise;
    },
    reload(request) {
      const window = native();
      if (window?.refusedClose && request.key === key) {
        check(request.token !== undefined && request.token !== window.open.token, 'P1 reload targeted a refused window');
      }
      // A live recovery can send a null token after a refused replacement close.
      const owner = request.token == null ? frames.get(request.frameUrl).file.owner : tokens.get(request.token);
      return desktopCall('reload', owner, () => host.reload(request)).gate.promise;
    },
  };
  // Reconcile accepts a request function. Done's PUT goes through the real API client
  // into this in-memory transport, including its subsequent targeted reconciliation.
  const api = Object.assign((method, path) => {
    dialogGets++;
    if (concernedBy(writes.at(-1)?.hash)) current.observed = current.changed;
    check(method === 'GET' && path === '/widgets/grants', 'P4 unexpected dialog request');
    return snapshot();
  }, {
    location: { origin }, token: 'fixture', now: () => win.now,
    controllers: new Set(), uncertain: new Map(),
    fetch(url, request) {
      const path = new URL(url).pathname;
      const hash = path.split('/').at(-1);
      const network = JSON.parse(request.body).network;
      const file = [...files.values()].find(f => f.hash === hash);
      const valid = Boolean(file && network.every(item => item === file.site));
      writes.push({ hash, valid });
      check(request.method === 'PUT' && path === '/api/v1/widgets/grants/' + dialogWrite?.hash &&
        equal(network, dialogWrite?.network), 'P6 Done stored for a different hash or sites');
      if (!valid) return { status: 422, ok: false, headers: new Headers(), text: async () => '{}' };
      put(file, network.length ? 'granted' : 'refused');
      return { status: 204 };
    },
  });
  layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge, api, mint,
    onSend: () => { acceptedSends++; },
    t: name => name, now: () => win.now, timeout: null });
  document.body.append(layer.element);

  const part = file => ({ id: 'clock', label: 'Revision ' + file.n, assetId: file.id,
    hash: file.hash, widget: { detachable: true } });

  function newFile() {
    const n = files.size + 1;
    const id = n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
    const file = { n, id, hash: hashOf(n), owner: lifetime,
      site: 'https://site' + n + '.example', changed: 0 };
    files.set(file.id, file);
    return file;
  }

  function arrive(restore = false, previous = null, detached = false) {
    const file = previous ?? newFile();
    current = file;
    file.known = !restore;
    file.observed = file.changed;
    // A return can legitimately keep a still-mounted frame for this exact asset.
    const mounted = frames.get(entry()?.iframe?.getAttribute('src'));
    frameMint = mounted?.file === file ? mounted.call : null;
    trace.push((restore ? (detached ? 'restore desktop' : 'restore') : previous ? 'back' : 'version') + file.n);
    if (restore) {
      storage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, items: [
        { ...part(file), hash: undefined, detached, chatId: 'chat', x: 0, y: 0 },
      ] }));
      layer.restore();
    } else {
      layer.arrive('chat', [part(file)]);
    }
    expectedEntry ??= entry();
  }

  function know() {
    trace.push('know' + current.n);
    current.known = true;
    layer.know('chat', [part(current)]);
  }

  function put(file, value) {
    if (decision(file) !== value) file.changed++;
    if (value !== 'none') records.set(file.hash, value);
    else assert.ok(!records.has(file.hash), 'model cannot erase a record');
  }

  function storeDecision(value, file = current ?? [...files.values()].at(-1)) {
    trace.push('store' + file.n + ' ' + value);
    put(file, value);
  }

  function snapshot() {
    return { grants: [...files.values()].filter(f => records.has(f.hash))
      .map(f => ({ hash: f.hash, network: sites(f, decision(f)) })) };
  }

  function concernedBy(scope) {
    return Boolean(current && (current.known ? (!scope || scope === current.hash) : held.includes(latestMint)));
  }

  // Keep the answer separate from its send-time recipient, record and GET count.
  // While this GET is out, either the entry or its subscription can change.
  function read(scope, delayed = false) {
    const label = (delayed ? 'get ' : 'read ') + (scope === undefined ? 'all' : Number.parseInt(scope, 16));
    trace.push(label);
    const concerned = concernedBy(scope);
    if (concerned) current.observed = current.changed;
    let gets = 0;
    const done = reconcileAccess((method, path) => {
      gets++;
      check(method === 'GET' && path === '/widgets/grants', 'P4 unexpected grant request');
      const answer = snapshot();
      if (!delayed) return answer;
      blockingGet = hold('get', lifetime, 'ok', answer);
      return blockingGet.gate.promise;
    }, scope && [scope]);
    check(gets === Number(Boolean(concerned)), 'P4 unexpected GET count for ' + label);
    if (!blockingGet) return done;
  }

  function refuse() {
    refusedWindow = native();
    trace.push('refuse next close' + refusedWindow.open.file.n);
  }

  // Observe the instant showModal runs, even if the widget changes again before Done.
  const showModal = Node.prototype.showModal;
  Node.prototype.showModal = function () {
    showModal.call(this);
    if (!this.getAttribute('data-widget-permissions')) return;
    const reason = this.querySelector('p')?.textContent.match(/answer \d+$/)?.[0];
    const source = dialogAnswers.get(reason);
    const file = source?.file;
    const switches = this.querySelectorAll('[role="switch"]');
    check(Boolean(current && dialogRequest?.owner === lifetime && expectedEntry === entry()),
      'P6 dialog opened for a dead entry');
    check(Boolean(file && source.call.outcome === 'ok' && !held.includes(source.call) && file === current &&
      this.querySelector('h2')?.textContent === part(file).label + ' permissions' &&
      equal(switches.map(node => node.getAttribute('data-site')), [file.site]) &&
      equal(switches.filter(node => node.getAttribute('aria-checked') === 'true').map(node => node.getAttribute('data-site')),
        source.call.answer.granted)), 'P6 dialog name, sites or granted differ from the current file and answer');
    if (dialogRequest) Object.assign(dialogRequest, { node: this, file });
  };

  async function dialog(desktop) {
    trace.push(desktop ? 'dialog desktop' : 'dialog board');
    dialogRequest = { owner: lifetime };
    if (desktop) {
      menuItems = null;
      const result = host.menu({ sender: native().webContents }, { labels: { permissions: 'Permissions', export: 'Export' } });
      const item = menuItems?.find(item => item.label === 'Permissions');
      assert.ok(item, 'fixture expected the desktop Permissions item');
      item.click();
      await result;
    } else {
      const iframe = entry().iframe;
      iframe.rect = { left: 10, top: 10, width: 300, height: 300 };
      iframe.focus();
      win.emit(iframe.contentWindow, { onem1nd: 1, type: 'menu', x: 5, y: 5, items: [] });
      const item = document.querySelector('[data-context-menu]')?.children.find(node => node.textContent === 'Permissions');
      assert.ok(item, 'fixture expected the board Permissions item');
      item.click();
    }
  }

  async function dismiss(mode) {
    trace.push('dialog ' + mode);
    const { node, file } = dialogRequest;
    const toggle = node.querySelector('[role="switch"]');
    const before = writes.length;
    const previousGets = dialogGets;
    if (mode === 'change') {
      toggle.click();
      dialogWrite = { hash: file?.hash, network: toggle.getAttribute('aria-checked') === 'true' ? [toggle.getAttribute('data-site')] : [] };
    }
    if (mode === 'escape') node.fire('keydown', { key: 'Escape' });
    else node.querySelector('[data-action="widget-done"]').click();
    await tick();
    check(!node.open && writes.length === before + Number(mode === 'change'), 'P6 incorrect dialog dismissal or PUT count');
    const written = writes[before];
    check(dialogGets - previousGets === Number(Boolean(written?.valid && concernedBy(written.hash))),
      'P4 unexpected GET count after Done');
    dialogRequest = dialogWrite = null;
  }

  function detach() {
    trace.push('detach');
    byAction(entry().node, 'detach').click();
  }
  function ready() {
    trace.push('ready');
    win.emit(entry().iframe.contentWindow, { onem1nd: 1, type: 'ready' });
  }
  function closeApp() {
    trace.push('app close');
    layer.close(key);
    current = expectedEntry = null;
  }
  async function desktopEvent(type) {
    trace.push('desktop ' + type);
    const window = native();
    const refused = Boolean(window.refusedClose);
    // Rule 25 keeps the old window's close or attach authoritative until the new open answers.
    const targetsCurrent = !refused && window.open.owner === lifetime && (
      window.open.token === entry()?.token ||
      held.some(call => call.kind === 'open' && call.owner === lifetime && call.previousWindow === window)
    );
    const before = refused || (current && window.open.owner !== lifetime) ? successorState(window) : null;
    if (type === 'attach' && targetsCurrent) frameMint = null;
    host.message({ sender: window.webContents }, type, []);
    if (type === 'close' && targetsCurrent) current = expectedEntry = null;
    await tick();
    if (before) {
      const point = refused ? 'P1 app acted on ' + type + ' from a refused window' : 'P2 dead desktop event changed successor';
      checkSuccessor(before, point, window);
    }
  }

  function successorState(ignoredWindow = null) {
    const e = entry();
    const window = native();
    const ownedWindow = window?.open.owner === lifetime && window !== ignoredWindow ? window : null;
    // An accepted attach can wait here until a replacement window has opened.
    return [e === expectedEntry, e?.assetId, e?.detached, e?.token, e?.iframe, e?.line.has('attach'),
      JSON.stringify([e?.access, e?.minted, e?.strip?.state(), e?.state]), ownedWindow, ownedWindow?.frame];
  }
  function checkSuccessor(before, point, ignoredWindow) {
    const after = successorState(ignoredWindow);
    check(before.every((v, i) => v === after[i]), point);
  }
  async function release(call, failMint = false) {
    assert.ok(call && held.includes(call), 'model expected a held answer');
    held.splice(held.indexOf(call), 1);
    if (failMint) call.outcome = 'fail';
    const outcome = call.outcome;
    trace.push(call.kind + call.id + ' ' + outcome);
    const stale = current && call.owner !== lifetime && call.kind !== 'get';
    if (call === blockingGet) blockingGet = null;
    const before = stale && successorState();
    if (outcome === 'fail') call.gate.reject(new Error('fixture ' + call.kind + ' failure'));
    else {
      if (call === latestMint && current && current.id === frames.get(call.answer.url)?.file.id) current.known = true;
      call.gate.resolve(call.answer);
    }
    await tick();
    if (stale) checkSuccessor(before, 'P2 dead answer changed successor');
  }
  async function drain() {
    let released = 0;
    while (held.length || (native() && !native().page)) {
      assert.ok(++released <= 80, 'queue did not drain');
      if (native() && !native().page && (!held.length || pick(2) === 0)) await page(native());
      else await release(choose(held));
    }
  }
  async function checkClosingDebt() {
    const window = native();
    if (!window) return;
    const e = entry();
    const owned = current && e?.detached && window.open.owner === lifetime && window.open.token === e.token;
    check(owned || window.refusedClose, 'P8 host window has neither live owner nor closing debt');
    if (!window.refusedClose || window.probed) return;
    check(window.refusals > 1, 'P8 one refused close was never retried');
    check(e?.token !== window.open.token, 'P1 app still owns a refused window');
    window.probed = true;
    refusedWindow = null; // The recovery event gets a working bridge.
    trace.push('probe' + window.open.file.n);
    const before = relayedSends;
    host.message({ sender: window.webContents }, 'send', ['refused window probe']);
    await tick();
    check(relayedSends === before + 1, 'fixture did not deliver the refused window event');
    check(acceptedSends === 0, 'P1 app accepted a message from a refused window');
    await drain();
    check(!windows.has(window), 'P8 refused window survived its closing-debt event');
  }

  function checkFailedFrame(e) {
    const message = e?.node?.querySelector('[data-widget-state="failed"]');
    check(e?.state === 'failed' && layer.element.contains(message) && message?.textContent === 'widgetFailed' &&
      byAction(e.node, 'close') && !e.iframe && !e.node.querySelector('iframe') && !e.node.querySelector('[data-widget-access]'),
      'P3 failed frame mint did not leave a closable failure without a frame or strip');
  }
  async function step(action) {
    count++;
    clock.tick(1100);
    win.advance(1100);
    await action();
    await tick(); // All runnable promise continuations finish before the next external input.
    check(entry() === expectedEntry && entry()?.assetId === current?.id, 'P2 live entry or file changed');
    check(windows.size <= 1 && host.size() === windows.size, 'P1 host and desktop window counts differ');
  }
  const last = kind => held.findLast(call => call.kind === kind);
  try {
    // Reach waits deep in a move before shuffling the remaining inputs. The first
    // mint stays outstanding across every key handoff, even if its line was overtaken.
    const wait = choose(['mint', 'open', 'close', 'reload', 'alternating', 'refresh', 'get']);
    if (wait === 'get') {
      // A saved entry may first appear late. Earlier reads have no recipient.
      const saved = newFile();
      const beforeRestore = pick(length - (paired ? 5 : 3));
      while (count < beforeRestore) {
        await step(choose([() => read(saved.hash), () => read(), () => storeDecision(choose(['refused', 'granted']), saved)]));
      }
      await step(() => arrive(true, saved, pick(2) === 0));
    } else {
      await step(() => arrive(pick(3) === 0));
    }
    await step(() => storeDecision(choose(records.has(current.hash) ? ['refused', 'granted'] : ['none', 'refused', 'granted'])));
    if (wait === 'get') {
      await step(() => read(choose([undefined, current.hash]), true));
    } else if (wait !== 'mint') {
      await step(detach);
      await step(() => release(last('mint')));
      if (wait === 'alternating') {
        await step(() => desktopEvent('attach'));
        await step(detach);
      } else if (['close', 'reload', 'refresh'].includes(wait)) {
        await step(() => release(last('open')));
        if (wait === 'close') await step(() => arrive());
        else {
          await step(() => storeDecision(decision(current) === 'granted' ? 'refused' : 'granted'));
          await step(() => read(current.hash));
        }
        if (wait !== 'refresh') await step(() => release(last('mint')));
      }
    }
    if (paired) {
      assert.ok(held.some(call => call.owner === lifetime), 'handoff needs an outstanding predecessor answer');
      await step(closeApp);
      lifetime++;
      await step(() => arrive(pick(3) === 0));
    }
    faults = true;
    while (count < length) {
      const actions = [() => {
        const file = choose([...files.values()]);
        storeDecision(choose(records.has(file.hash) ? ['refused', 'granted'] : ['none', 'refused', 'granted']), file);
      }];
      if (!blockingGet) {
        const scope = () => choose([undefined, current?.hash ?? hashOf(1), hashOf(0)]);
        actions.push(() => read(scope()), () => read(scope(), true));
      }
      if (current) {
        actions.push(() => arrive());
        const prior = [...files.values()].filter(f => f !== current && f.owner === lifetime);
        if (prior.length) actions.push(() => arrive(false, choose(prior)));
        if (!current.known) actions.push(know);
        if (entry()?.node) actions.push(detach, detach);
        if (entry()?.iframe) actions.push(ready);
        if (count >= length / 2) actions.push(closeApp);
        if (!dialogRequest && entry()?.iframe && entry()?.access && entry()?.hash) actions.push(() => dialog(false));
      }
      const window = native();
      if (window) {
        if (!window.page) actions.push(() => page(window));
        actions.push(() => desktopEvent('attach'), () => desktopEvent('close'), refuse);
        if (window.shown && current && !dialogRequest && entry()?.token === window.open.token)
          actions.push(() => dialog(true));
      }
      if (dialogRequest?.node?.open) {
        const modes = blockingGet ? ['done', 'escape'] : ['change', 'done', 'escape'];
        actions.push(() => dismiss(choose(modes)));
      }
      if (held.length) {
        const one = () => {
          const call = choose(held);
          return release(call, call.kind === 'mint' && pick(24) === 0);
        };
        actions.push(one, one, one, one);
      }
      await step(choose(actions));
    }
    faults = false;
    trace.push('drain');
    await drain();
    if (current && dialogRequest?.owner === lifetime) {
      check(dialogRequest.node?.open, 'P6 requested dialog missing after drain');
    }
    if (current && !entry()?.detached && frameMint?.outcome === 'fail') {
      checkFailedFrame(entry());
    } else if (current && current.observed === current.changed) {
      const e = entry();
      const stored = decision(current);
      const network = sites(current, stored);
      check(equal(e?.minted, network), 'P7 minted sites differ from store before final read');
      check(e?.access?.hash === current.hash && e?.access?.decided === (stored !== 'none') && equal(e?.access?.granted, network),
        'P7 package decision differs from store before final read');
      if (e?.detached) {
        check(equal(native()?.frame?.granted, network), 'P7 mounted desktop sites differ from store before final read');
      } else {
        if (e?.iframe) ready();
        check(equal(frames.get(e?.iframe?.getAttribute('src'))?.granted, network),
          'P7 mounted board sites differ from store before final read');
        const strip = e?.node?.querySelector('[data-widget-access]')?.getAttribute('data-widget-access') ?? null;
        check(e?.state === 'ready' && strip === { none: 'ask', refused: 'refused', granted: null }[stored],
          'P7 strip differs from store before final read');
      }
    }
    await checkClosingDebt();
    if (dialogRequest?.node?.open) {
      await dismiss(choose(['change', 'done', 'escape']));
      await drain();
    }
    await read();
    await tick();
    await drain();
    await checkClosingDebt();
    const e = entry(), window = native();
    check(e === expectedEntry && e?.assetId === current?.id, 'P2 final entry or file changed');
    check(windows.size === host.size() && windows.size === Number(Boolean(e?.detached)),
      'P1 missing or orphan desktop window');
    if (e?.detached && current) {
      check(window?.open.token === e.token && window?.frame?.file === current && window?.assetId === current.id,
        'P1 detached window has wrong token or file');
      check(JSON.stringify(window?.frame?.granted) === JSON.stringify(sites(current, decision(current))) &&
        JSON.stringify(window?.frame?.granted) === JSON.stringify(e.minted), 'P1 detached window has wrong sites');
    }
    if (current && !e?.detached && frameMint?.outcome === 'fail') {
      checkFailedFrame(e);
    } else if (current) {
      const stored = decision(current);
      check(e?.hash === current.hash && e?.access?.hash === current.hash && e?.access?.decided === (stored !== 'none') &&
        JSON.stringify(e?.access?.granted) === JSON.stringify(sites(current, stored)), 'P3 live package decision differs from store');
      if (!e?.detached) {
        const iframe = e?.node?.querySelector('iframe');
        const url = iframe?.getAttribute('src');
        check(iframe && iframe === e.iframe && url === frameMint?.answer.url && frames.get(url)?.file === current,
          'P3 current version or attach did not mount its frame');
        if (e?.iframe) ready();
        const strip = e?.node?.querySelector('[data-widget-access]')?.getAttribute('data-widget-access') ?? null;
        const expected = { none: 'ask', refused: 'refused', granted: null }[stored];
        check(e?.state === 'ready' && strip === expected, 'P3 permission strip does not show stored decision');
      }
    }
    assert.equal(violations.size, 0, [...violations].join(' / '));
  } finally {
    layer.dispose();
    host.closeAll();
    if (blockingGet) {
      blockingGet.gate.resolve(blockingGet.answer);
      await tick(); // Release the shared reader even if a fixture assertion aborted the ordering.
    }
  }
}

function integer(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  assert.ok(/^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= min && n <= max, 'invalid ' + name);
  return n;
}

test('seeded widget queue orderings with delayed grants, dialogs and page loads', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const base = integer('QUEUE_BASE', 740006, 0, 0xffffffff);
  const orders = integer('QUEUE_ORDERS', 2000, 1, 0x7fffffff); // Per cohort.
  const replay = integer('QUEUE_SEED', undefined, 0, 0xffffffff);
  const total = replay === undefined ? orders * 2 : 1;
  let failed = 0;
  for (let i = 0; i < total; i++) {
    const seed = replay ?? ((base + i) >>> 0);
    const trace = [];
    try { await ordering(seed, trace, t.mock.timers); }
    catch (error) {
      failed++;
      t.diagnostic('QUEUE_SEED=' + seed + ' | ' + trace.join(' > ') + ' | ' + error.message);
    }
  }
  t.diagnostic('base ' + base + ', passed ' + (total - failed) + '/' + total);
  assert.equal(failed, 0, 'failing orderings');
});

/*
 * G1 witnesses on the pre-fix tree, each replayed alone with QUEUE_SEED.
 *
 * Q6-01, 17040876. P7, the mounted desktop frame kept the old sites after the return.
 *   version1 > store1 none > detach > mint2 ok > open3 ok > store1 granted > read 1 > page1 > get 1
 *   > version2 > back1 > get5 ok > store2 granted > drain > mint6 ok > mint4 ok > mint1 ok > read all
 *   > mint7 ok > reload8 ok
 *
 * Q6-02, 17043992. P7, the first grant read did not update the strip or mounted frame.
 *   read all > read all > read all > read 1 > read all > restore1 > store1 granted > get all > know1
 *   > get2 ok > mint1 ok > get 0 > drain > ready > read all > mint3 ok > ready
 *
 * Q6-03, 740868. P5, the host showed file 1 while the live entry held file 2.
 *   version1 > store1 none > mint1 ok > detach > mint2 ok > detach > open3 ok > get 0 > version2 > page1
 *   > read all > mint4 ok > drain > close5 ok > page2 > open6 ok > read all
 *
 * Q6-04, 16183698. P6, the held Permissions answer opened a dialog after the entry closed.
 *   version1 > store1 refused > detach > mint2 ok > open3 ok > page1 > dialog desktop > app close > mint1 ok
 *   > close5 ok > store1 granted > mint4 ok > dialog escape > get 0 > drain > read all
 *
 * Q6-05, 17043916. P8 and P1, the once-refused window survived the recovery event.
 *   version1 > store1 none > detach > mint2 ok > page1 > mint1 ok > detach > get 0 > store1 granted
 *   > open3 ok > refuse next close1 > app close > desktop refused close4 by own token > read 0 > get 0
 *   > drain > close4 fail > probe1 > read all
 */
