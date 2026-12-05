import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetLayer, STORAGE_KEY } from '../gui/app/widget-windows.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import {
  checkDetachedWindow, checkShowAfterHide, checkStaleAfterDrain, checkVisible, deadline, isStaleShow, missingWindow,
} from './support/widget-invariants.mjs';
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

// H1 of round 3: the orderings of orders-2 with every boundary between the app renderer (A), the main process (H),
// the page of a detached window (P) and the service (S) made a step of its own. Added steps: a `held` notice delivered
// late and out of order, the spec answer held (taken at the ask), a reload before the spec answer, did-finish-load at any
// step after the spec ask, a grant changed between open and page ready, the layer disposed and created again over the
// same storage, bridge and host, a close by the person at any step (the renderer down included) and a refusal next to a
// renderer step. Added invariants: P9 to P12 (see the comments where each is checked).
// options.neverShow replaces the host's show by one that shows nothing; options.collect returns the violations.
async function ordering(seed, trace, clock, options = {}) {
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
  let liveToken, sawStaleShow = false;
  const held = [];
  const violations = new Set();
  let relayedSends = 0, acceptedSends = 0;
  let sequence = 0, lifetime = 1, current = null, expectedEntry = null, latestMint;
  let frameMint, loadingHolder, dialogRequest, dialogWrite, menuItems;
  let refusedWindow, refusalsLeft = 0, blockingGet, dialogGets = 0;
  let down = false, rendererSteps = 0;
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
    // A frame belongs to the layer that asked for it. A file outlives a renderer; its frames do not.
    frames.set(url, { file, entry: entry(), owner: lifetime, granted: sites(file, stored) });
    const call = hold('mint', lifetime, 'ok', {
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

  function addressNotice(message) {
    const e = entry();
    const grant = e?.accessAssetId === e?.assetId && e?.access ? e.access.granted : frames.get(message.frameUrl).granted;
    return { ...message, granted: [...grant] };
  }

  // Read the inputs independently of the host. The newest stamped facts win even if an older notice arrived last.
  function checkShow(window, spec) {
    const received = window.open.received;
    const newest = (list, field) => list.reduce((a, b) => a.at[field] > b.at[field] ? a : b);
    const file = newest(received.filter(message => 'assetId' in message), 'file');
    const address = newest(received.filter(message => message.frameUrl), 'address');
    check(window.loads > 0 && received.some(message => message.count === window.loads) &&
      spec.assetId === file.assetId && file.at.file === newest(received, 'file').at.file,
      'P5 show lacks a ready answer for this token or differs from the newest file received');
    const frame = frames.get(spec.frameUrl);
    check(frame?.file.id === file.assetId && spec.frameUrl === address.frameUrl && spec.addressAt === address.at.address &&
      address.at.address >= newest(received, 'grant').at.grant && equal(frame?.granted, address.granted),
      'P9 shown address or sites differ from the newest file and grant received');
    if (window.page?.page()) {
      check(window.assetId === file.assetId && window.frame === frame, 'P9 mounted page differs from the confirmed show');
    }
  }

  // Only these window lifecycle and renderer notifications change the observed desktop.
  // In particular, the bridge returning true does not establish what the window loaded.
  class WindowDouble extends EventEmitter {
    constructor() {
      super();
      this.open = opening;
      this.visible = false;
      this.deliveries = [];
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        send: (channel, message) => {
          if (channel === WIDGET_CHANNEL + 'drop') this.webContents.emit('drop', message);
          if (channel !== WIDGET_CHANNEL + 'frame') return;
          this.sentSpec = { ...this.sentSpec, ...message };
          this.webContents.emit('frame', message);
          if (this.page?.page()) this.checkFrame();
        },
      });
      windows.add(this);
      trace.push('window' + this.open?.file.n + '@' + this.open?.owner);
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    focus() {}
    hide() { this.visible = false; }
    isDestroyed() { return !windows.has(this); }
    destroy() {
      this.visible = false;
      this.page?.dispose();
      windows.delete(this);
      if (liveToken === this.open.token) liveToken = null;
      this.emit('closed');
    }
    get assetId() { return this.page?.page()?.spec.assetId; }
    get frame() { return frames.get(this.page?.page()?.entry.iframe?.getAttribute('src')); }
    showInactive() {
      if (options.neverShow) return;
      checkShowAfterHide(this, check);
      trace.push('SHOW' + this.open.file.n + '@' + this.open.owner + '/' + lifetime + ' entry' + (entry()?.assetId ? files.get(entry().assetId).n : '-') +
        ' notices' + held.filter(call => call.kind === 'held').length);
      this.visible = true;
      checkShow(this, this.sentSpec);
      if (isStaleShow(this)) sawStaleShow = true;
      if (this.page?.page()) {
        this.mountChecked = true;
        this.checkFrame();
      }
    }
    checkFrame() {
      check(this.frame?.file === this.open.file && this.assetId === this.open.file.id,
        'P1 desktop showed a file different from the entry at open send');
    }
  }
  // The first mount of a page that was shown before its spec arrived.
  function observe() {
    for (const window of windows) {
      if (window.visible && !window.mountChecked && window.page?.page()?.entry.iframe) {
        window.mountChecked = true;
        window.checkFrame();
        check(window.frame === frames.get(window.sentSpec.frameUrl),
          'P9 first mount used an older address than the host sent to the page');
      }
    }
  }
  // QA 6's renderer mounts the spec current at page start and receives real host reloads. The spec ask and its answer are two
  // steps: the answer is the record's spec at the ask, delivered at once or held, and did-finish-load is a third.
  function ask(window) {
    trace.push('ask' + window.open.file.n);
    const { document } = dom();
    const root = document.createElement('div');
    document.body.append(root);
    document.ids.set('widget-root', root);
    const contents = window.webContents;
    window.asked = true;
    window.document = document;
    window.page = createWidgetPage(document, {
      spec: () => {
        const snapshot = host.specFor({ sender: contents });
        window.sentSpec = snapshot;
        if (pick(2) === 0) {
          window.deliveries.push(snapshot);
          return snapshot;
        }
        const call = hold('spec', window.open.owner, 'ok', snapshot);
        call.window = window;
        return call.gate.promise;
      },
      onFrame(fn) {
        const deliver = message => { window.deliveries.push(message); fn(message); };
        contents.on('frame', deliver);
        return () => contents.off('frame', deliver);
      },
      onDrop(fn) { contents.on('drop', fn); return () => contents.off('drop', fn); },
      mounted(mark) { host.message({ sender: contents, senderFrame: contents.mainFrame }, 'mounted', [mark]); },
      hit() {}, resize() {},
    }, { timeout: null });
    window.starting = window.page.start().catch(error => check(false, 'P1 fixture page failed to start: ' + error.message));
  }
  function load(window) {
    trace.push('load' + window.open.file.n);
    window.loaded = true;
    window.loads = (window.loads ?? 0) + 1;
    window.webContents.emit('did-finish-load');
  }
  const host = createWidgetHost({
    confirmMounts: true, enforceWithdrawal: true, BrowserWindow: WindowDouble, origin: () => origin,
    Menu: { buildFromTemplate(items) { menuItems = items; return { popup() {} }; } },
    mainWindow: () => ({
      isDestroyed: () => false,
      webContents: {
        send(_channel, event) {
          if (event.type === 'send') relayedSends++;
          // No layer listening: the act is lost (row 8 of the boundary table).
          receive?.(event);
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
    trace.push('send ' + kind + (sequence + 1) + (failed ? ' (refused)' : ''));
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
      const owner = frames.get(spec.frameUrl)?.owner;
      check(owner === lifetime && current?.id === entry()?.assetId, 'P2 stale open sent for successor');
      check(spec.assetId === current?.id, 'P1 open sent for wrong file');
      check(typeof spec.token === 'string' && spec.token.length > 0 && !tokens.has(spec.token), 'P2 reused or missing open token');
      tokens.set(spec.token, owner);
      opening = { file: current, owner, entry: entry(), token: spec.token, received: [addressNotice(spec)] };
      return desktopCall('open', owner, () => {
        const answer = host.detach(spec);
        if (!answer.existing) liveToken = spec.token;
        if (faults) pick(12); // Preserve the step draws for seeds recorded before duplicate delivery was removed.
        return answer;
      }).gate.promise;
    },
    close(address, token) {
      const window = native();
      const owner = token === undefined ? lifetime : tokens.get(token);
      const e = entry();
      const liveOwner = current && e && !e.removed && window?.open.owner === lifetime;
      const hits = window && address === key && (token === undefined || token === window.open.token);
      // After a renderer step a close by key reaches the window of the renderer before it, and can be refused as any other.
      const addressed = hits && (token !== undefined || liveOwner || rendererSteps > 0);
      const refuse = addressed && refusedWindow === window;
      if (refuse && --refusalsLeft <= 0) refusedWindow = null;
      const call = desktopCall('close', owner, () => {
        const released = host.release(address, token);
        if (released && (token === undefined || token === liveToken)) liveToken = null;
        return released;
      }, refuse);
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
      const owner = request.token == null ? frames.get(request.frameUrl).owner : tokens.get(request.token);
      return desktopCall('reload', owner, () => {
        if (window && window.open.token === request.token) window.open.received.push(addressNotice(request));
        return host.reload(request);
      }).gate.promise;
    },
    // The notice of the file the entry holds: delivered at once, or held and delivered later, in any order.
    held(notice) {
      if (pick(2) === 0) return Promise.resolve(deliverNotice(notice));
      return hold('held', lifetime, 'ok', notice).gate.promise;
    },
  };
  function deliverNotice(notice) {
    const window = native();
    if (window && notice.key === key && window.open.token === notice.token) window.open.received.push(notice);
    const accepted = host.held(notice);
    if (window) checkVisible(window, deadline, { frames, liveToken, windows, tokens }, check);
    return accepted;
  }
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
  function makeLayer() {
    layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge, api, mint,
      onSend: () => { acceptedSends++; },
      t: name => name, now: () => win.now, timeout: null });
    document.body.append(layer.element);
  }
  makeLayer();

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
    if (!expectedEntry) expectedEntry = entry();
  }

  function know() {
    trace.push('know' + current.n);
    current.known = true;
    layer.know('chat', [part(current)]);
  }

  // The renderer goes away and a new one starts over the same storage, bridge and host: two steps. Nothing is told to the host
  // and no saved record holds a token; whatever the dead layer asked of the host and has not been answered stays outstanding.
  function rendererDown() {
    trace.push('renderer down');
    rendererSteps++;
    layer.dispose();
    // The page of the dead renderer is gone with whatever waited on an answer: those answers are never delivered. What it
    // had already sent to the host stays applied there, and a `held` notice in flight still arrives; a service read is shared.
    let dropped = 0;
    for (const call of [...held]) {
      if (['mint', 'open', 'close', 'reload'].includes(call.kind)) { held.splice(held.indexOf(call), 1); dropped++; }
    }
    if (dropped) trace.push('(' + dropped + ' answers never delivered)');
    down = true;
    current = expectedEntry = frameMint = null;
  }
  function rendererUp() {
    rendererSteps++;
    lifetime++;
    down = false;
    makeLayer();
    const saved = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{"items":[]}').items.find(item => item.key === key);
    const file = saved ? files.get(saved.assetId) : null;
    trace.push('renderer up' + (file ? ' ' + (saved.detached ? 'desktop' : 'board') + file.n : ' empty'));
    current = file ?? null;
    frameMint = null;
    if (file) {
      file.known = false;
      file.observed = file.changed;
    }
    layer.restore();
    expectedEntry = entry();
  }
  // A restart is offered when the host window of the entry is one the layer has an answer for: no open in flight, no debt
  // of a refused close, no dialog on the screen. Those are the states the plan names as limits (rows 1, 6 and 18).
  const canGoDown = () => Boolean(current && entry() && !dialogRequest && !native()?.refusedClose &&
    !held.some(call => call.kind === 'open'));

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

  // The person changes the grant of the entry and the app reads it, between whatever the entry was doing.
  function grantChange() {
    storeDecision(decision(current) === 'granted' ? 'refused' : 'granted');
    return read(current.hash);
  }

  function refuse() {
    refusedWindow = native();
    refusalsLeft = 1 + pick(2);
    trace.push('refuse next ' + refusalsLeft + ' close' + refusedWindow.open.file.n);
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
  // The person closes or attaches the window, whatever the window and the renderer are doing.
  async function desktopEvent(type) {
    trace.push('desktop ' + type);
    const window = native();
    const refused = Boolean(window.refusedClose);
    const targetsCurrent = !down && !refused && window.open.owner === lifetime && window.open.token === entry()?.token;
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
      // A notice reaches the host when it is delivered, not when the layer sent it.
      if (call.kind === 'held') deliverNotice(call.answer);
      if (call.kind === 'spec' && !call.window.isDestroyed()) call.window.deliveries.push(call.answer);
      call.gate.resolve(call.answer);
    }
    await tick();
    observe();
    if (stale) checkSuccessor(before, 'P2 dead answer changed successor');
  }
  // Everything held is released and every window asked for its spec and loaded, in any order.
  async function drain() {
    let released = 0;
    while (held.length || (native() && !native().loaded)) {
      assert.ok(++released <= 160, 'queue did not drain');
      const window = native();
      if (window && !window.loaded && (!held.length || pick(2) === 0)) {
        if (!window.asked) ask(window); else load(window);
        await tick();
        observe();
      } else await release(choose(held));
    }
  }
  // P8 and P10: a window is either owned, by a live entry under its token, or it goes after one event from it. A window
  // whose close was refused is the closing debt of P8; after a renderer step the same holds for any window (P10).
  async function checkClosingDebt() {
    const window = native();
    if (!window) return;
    const e = entry();
    const owned = current && e?.detached && window.open.owner === lifetime && window.open.token === e.token;
    const rule = rendererSteps ? 'P10' : 'P8';
    const debt = Boolean(window.refusedClose);
    if (!owned && !debt && !rendererSteps) check(false, 'P8 host window has neither live owner nor closing debt');
    if ((owned && !debt) || window.probed) return;
    if (debt) {
      check(window.refusals > 1, rule + ' one refused close was never retried');
      check(e?.token !== window.open.token, 'P1 app still owns a refused window');
    }
    window.probed = true;
    refusedWindow = null; // The recovery event gets a working bridge.
    refusalsLeft = 0;
    trace.push('probe' + window.open.file.n);
    const before = relayedSends;
    host.message({ sender: window.webContents }, 'send', ['refused window probe']);
    await tick();
    check(relayedSends === before + 1, 'fixture did not deliver the refused window event');
    check(acceptedSends === 0, 'P1 app accepted a message from a refused window');
    await drain();
    check(!windows.has(window), debt
      ? rule + ' refused window survived its closing-debt event'
      : 'P10 window with no live entry under its token survived one event');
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
    observe();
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
        if (entry()?.hash && !blockingGet) actions.push(grantChange);
        if (canGoDown()) actions.push(rendererDown, rendererDown);
      }
      if (down) actions.push(rendererUp, rendererUp);
      const window = native();
      if (window) {
        if (!window.asked) actions.push(() => ask(window), () => ask(window));
        else if (!window.loaded) actions.push(() => load(window), () => load(window));
        actions.push(() => desktopEvent('attach'), () => desktopEvent('close'), refuse);
        if (window.visible && current && !dialogRequest && entry()?.token === window.open.token)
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
    if (down) {
      await step(rendererUp);
    }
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
    checkStaleAfterDrain(native(), entry(), sawStaleShow, check);
    if (dialogRequest?.node?.open) {
      await dismiss(choose(['change', 'done', 'escape']));
      await drain();
    }
    await read();
    await tick();
    await drain();
    await checkClosingDebt();
    checkStaleAfterDrain(native(), entry(), sawStaleShow, check);
    const e = entry(), window = native();
    check(e === expectedEntry && e?.assetId === current?.id, 'P2 final entry or file changed');
    check(windows.size === host.size() && windows.size === Number(Boolean(e?.detached)),
      'P1 missing or orphan desktop window');
    if (e?.detached && current) {
      check(window?.open.token === e.token && window?.frame?.file === current && window?.assetId === current.id,
        'P1 detached window has wrong token or file');
      check(JSON.stringify(window?.frame?.granted) === JSON.stringify(sites(current, decision(current))) &&
        JSON.stringify(window?.frame?.granted) === JSON.stringify(e.minted), 'P1 detached window has wrong sites');
      checkDetachedWindow(window, e, current, sites(current, decision(current)), host, check);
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
    if (options.collect) return [...violations];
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

test('seeded widget queue orderings across the renderer, host, page and service boundaries', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const base = integer('QUEUE_BASE', 740006, 0, 0xffffffff);
  const orders = integer('QUEUE_ORDERS', 2000, 1, 0x7fffffff); // Per cohort.
  const replay = integer('QUEUE_SEED', undefined, 0, 0xffffffff);
  const total = replay === undefined ? orders * 2 : 1;
  let failed = 0;
  const invariants = new Map();
  for (let i = 0; i < total; i++) {
    const seed = replay ?? ((base + i) >>> 0);
    const trace = [];
    try { await ordering(seed, trace, t.mock.timers); }
    catch (error) {
      failed++;
      for (const point of new Set(error.message.match(/\bP\d+\b/g) ?? ['other'])) invariants.set(point, (invariants.get(point) ?? 0) + 1);
      t.diagnostic('QUEUE_SEED=' + seed + ' | ' + trace.join(' > ') + ' | ' + error.message);
    }
  }
  t.diagnostic('base ' + base + ', passed ' + (total - failed) + '/' + total +
    (failed ? ', failing invariants ' + [...invariants].map(([point, n]) => point + ' x' + n).join(', ') : ''));
  assert.equal(failed, 0, 'failing orderings');
});

// P11 can fail. Seed 1 runs twice, once on the real host and once on a double of the host's show that shows nothing (a
// rule that is safe because it never shows). Seed 1 ends with a live detached entry and passes every invariant on the real
// host; with the double it fails P11, and only P11.
const P11_NEGATIVE_SEED = 1;
test('P11 fails when the host shows nothing', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  const honest = await ordering(P11_NEGATIVE_SEED, [], t.mock.timers, { collect: true });
  const silent = await ordering(P11_NEGATIVE_SEED, [], t.mock.timers, { collect: true, neverShow: true });
  assert.deepEqual(honest, [], 'seed ' + P11_NEGATIVE_SEED + ' failed on the real host: ' + honest.join(' / '));
  assert.ok(silent.length > 0 && silent.every(point => point.startsWith('P11')) &&
    silent.includes(missingWindow),
  'P11 did not fail alone on a host that shows nothing: ' + silent.join(' / '));
});

/*
 * H1 witnesses on the tree before any round 3 piece (base 740006), each replayed alone with QUEUE_SEED. "sendN" marks the
 * moment the host applies a command, "windowN@L" a host window of file N opened by lifetime L, and "SHOWN@L/M entryK noticesJ"
 * a show of the window of file N (opened by lifetime L, shown while lifetime M runs) while the entry holds file K and J
 * notices are in flight.
 *
 * QA7:142, 741360. P9, the window was shown on the address minted before the grant the app had already accepted.
 *   version1 > store1 refused > detach > mint2 ok > send open3 > window1@1 > open3 ok > store1 granted > read 1 > ask1
 *   > get 0 > load1 > SHOW1@1/1 entry1 notices0 > version2 > desktop close > drain > mint1 ok > mint4 ok > mint5 ok
 *   > read all
 *
 * QA7:157, 742590. P7 and the final sites check (P1 detached window has wrong sites, P11 not current), and P9 at the first
 * mount: the reload was applied after the spec ask and before its held answer, so the page mounted the older answer.
 *   restore1 > store1 granted > detach > mint2 ok > send open3 > window1@1 > open3 ok > store1 refused > read 1 > mint1 ok
 *   > ask1 > mint4 ok > send reload6 > store1 granted > read 1 > store1 refused > read 1 > drain > load1
 *   > SHOW1@1/1 entry1 notices0 > reload6 ok > spec5 ok > read all
 *
 * QA7:174, 740264. P5, the notice of file 3 was in flight at the load, the host still told file 2 and showed its window.
 *   version1 > store1 none > mint1 fail > detach > version2 > get 0 > mint2 ok > detach > detach > mint3 ok > send open4
 *   > window2@1 > ask2 > version3 > open4 ok > load2 > SHOW2@1/1 entry3 notices1 > desktop close > get 0 > drain
 *   > held6 ok > spec5 ok > mint7 ok > read all
 *
 * QA7:200, 743090. P10 (and P1 for the orphan window it leaves), a renderer step with two refusals: the new layer closed by
 * key, its debt had no token, and the one event of the window did not retire it.
 *   restore1 > store1 none > detach > mint2 ok > send open3 > window1@1 > ask1 > detach > read all > spec4 ok > mint1 ok
 *   > load1 > SHOW1@1/1 entry1 notices0 > open3 ok > refuse next 2 close1 > renderer down > renderer up desktop1
 *   > mint5 ok > send close6 (refused) > desktop refused close6 by live key > drain > close6 fail
 *   > send close7 (refused) > desktop refused close7 by live key > close7 fail > mint8 ok > ready > probe1 > read all > ready
 *
 * Pre-plan-4 archive control, with the same production fixture and restated invariants:
 *   742590 and 1 fail P12 on the mount and grant at notice delivery.
 *   48252090 fails P12 on the visible file at notice delivery.
 *   741360, 740264 and 743090 pass their seeded replays on this archive.
 *
 * P11 negative check, seed 1 on a host that shows nothing: see the last test above.
 */
