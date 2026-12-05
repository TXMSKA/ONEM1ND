import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { disposeWidgets, inlineWidget } from '../gui/app/widgets.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetLayer, STORAGE_KEY } from '../gui/app/widget-windows.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import {
  checkDetachedWindow, checkShowAfterHide, checkStaleAfterDrain, checkVisible, deadline,
  isStaleShow, missingWindow, mountedAddress, repeatedShow, staleAddress,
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

function holdsWithdrawnFrame(document, frames, withdrawal) {
  return (document?.querySelectorAll('iframe') ?? []).some(node => {
    const frame = frames.get(node.getAttribute('src'));
    return frame?.entry === withdrawal.entry && frame.granted.includes(withdrawal.site);
  });
}

const visibility = 'P5/P9 visible window fails';
const withdrawalFailure = 'P13 withdrawn site still has a frame in the ';

function checkWithdrawal(removal, document, windows, frames, check) {
  if (removal.until === Infinity) {
    check(!holdsWithdrawnFrame(document, frames, removal), withdrawalFailure + 'app document');
  }
  for (const window of windows) {
    if (window.open.entry !== removal.entry) continue;
    const heard = Math.max(...window.open.received.map(message => message.at.grant));
    if (heard >= removal.at && heard < removal.until) {
      check(!holdsWithdrawnFrame(window.document, frames, removal), withdrawalFailure + 'detached document');
    }
  }
}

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
  let liveToken;
  const withdrawals = [];
  const appliedGrants = new Map();
  let scheduled, sawStaleShow = false;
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
    checkWithdrawals(); // The remint is still pending at this boundary.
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

  const checkVisibility = (window, point) => checkVisible(window, point, { frames, liveToken, windows, tokens }, check);

  // Remember an applied removal by entry and file. A later regrant takes effect in the
  // detached document only when its stamp has reached that token, including via a reload.
  function sampleGrant(owner) {
    const assetId = owner?.accessAssetId;
    if (!assetId || !owner.access || owner.assetId !== assetId) return;
    if (!appliedGrants.has(owner)) appliedGrants.set(owner, new Map());
    const history = appliedGrants.get(owner);
    const granted = owner.access.granted;
    const previous = history.get(assetId) ?? [];
    if (equal(previous, granted)) return;
    history.set(assetId, [...granted]);
    for (const site of previous.filter(site => !granted.includes(site))) {
      withdrawals.push({ entry: owner, assetId, site, at: owner.clock.at.grant, until: Infinity });
    }
    for (const removal of withdrawals) {
      if (removal.entry === owner && removal.assetId === assetId && removal.until === Infinity && granted.includes(removal.site)) {
        removal.until = owner.clock.at.grant;
      }
    }
  }
  function checkWithdrawals() {
    sampleGrant(entry());
    for (const removal of withdrawals) checkWithdrawal(removal, document, windows, frames, check);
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
          // The detached withdrawal deadline includes delivery of the drop to this document.
          if (channel === WIDGET_CHANNEL + 'drop') this.webContents.emit('drop', message);
          if (channel === WIDGET_CHANNEL + 'frame') {
            const call = hold('frame', this.open.owner, 'ok', message);
            call.window = this;
          }
        },
      });
      windows.add(this);
      trace.push('window' + this.open?.file.n + '@' + this.open?.owner);
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    focus() {}
    isDestroyed() { return !windows.has(this); }
    destroy() {
      this.visible = false;
      this.page?.dispose();
      windows.delete(this);
      if (liveToken === this.open.token) liveToken = null;
      this.emit('closed');
    }
    get assetId() { return this.page?.page()?.spec.assetId; }
    get frame() { return frames.get(mountedAddress(this.document, this.deliveries).url); }
    showInactive() {
      if (options.neverShow) return;
      checkShowAfterHide(this, check);
      this.visible = true;
      trace.push('show' + this.open.file.n);
      checkVisibility(this, visibility);
      if (isStaleShow(this)) sawStaleShow = true;
    }
    hide() { this.visible = false; trace.push('hide' + this.open.file.n); }
  }

  function observe() {
    checkWithdrawals();
    for (const window of windows) {
      checkVisibility(window, visibility);
      if (window.document?.querySelector('iframe')) {
        check(window.frame?.file === window.open.file && window.assetId === window.open.file.id,
          'P1 desktop showed a file different from the entry at open send');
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
        if (!scheduled && pick(2) === 0) {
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
      mounted(...values) { host.message({ sender: contents, senderFrame: contents.mainFrame }, 'mounted', values); },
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
    confirmMounts: true, BrowserWindow: WindowDouble, origin: () => origin,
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
      if (!scheduled && pick(2) === 0) return Promise.resolve(deliverNotice(notice));
      return hold('held', lifetime, 'ok', notice).gate.promise;
    },
  };
  function deliverNotice(notice) {
    const window = native();
    const addressed = window && notice.key === key && window.open.token === notice.token;
    if (addressed) window.open.received.push(notice);
    const accepted = host.held(notice);
    if (addressed) {
      trace.push('heard ' + (files.get(notice.assetId)?.n ?? 'gone') + ' grant' + notice.at.grant +
        (notice.count ? ' load' + notice.count : ''));
    }
    if (window) {
      const frame = options.staleAtNotice && notice.count && window.document?.querySelector('iframe');
      const parent = frame?.parentNode;
      if (frame) frame.remove();
      checkVisibility(window, deadline);
      if (frame) parent.append(frame);
      observe();
    }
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
      if (call.kind === 'spec' || call.kind === 'frame') {
        const window = call.window;
        if (!window.isDestroyed()) {
          if (call.kind === 'spec') window.deliveries.push(call.answer);
          else window.webContents.emit('frame', call.answer);
        }
      }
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
    observe();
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
    // Sample the idle debt before injecting an event that can destroy the evidence.
    observe();
    if (window.refusals >= 2 && window.open.received.some(m => m.assetId === null)) {
      check(!window.visible, 'P12 gone window visible after two refusals before probe');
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
  const finish = kind => step(() => release(last(kind)));
  const nextNotice = () => step(() => release(held.find(call => call.kind === 'held')));
  const finishNotices = async () => {
    while (last('held')) await nextNotice();
  };

  // Keep these crossings reachable without depending on a long run of lucky draws.
  // Only inputs and queue preconditions are scripted. A repaired host may hide or show at different steps.
  async function boundary(name) {
    trace.push(name);
    const first = newFile();
    storeDecision('granted', first);
    await step(() => arrive(false, first));
    await finish('mint');
    await step(detach);
    await finish('mint');
    const window = native();
    const owner = entry();
    const pendingOpen = name === 'overtaken' || name === 'requeued';
    if (!pendingOpen) await finish('open');
    await step(() => ask(window));
    if (name !== 'late spec') await finish('spec');

    if (name === 'same sites') {
      // Return to the original file while the other mint waits. Both addresses now
      // belong to the same token, file and sites. Start the load after the notices.
      await step(() => arrive());
      await step(() => arrive(false, first));
      await finish('mint');
      await finishNotices();
      await finish('reload');
      await step(() => load(window));
      await nextNotice();
      // The old address is still legitimate while this same-grant frame is in flight.
      await finish('frame');
      if (options.blankPage) {
        const frame = window.document.querySelector('iframe');
        const parent = frame.parentNode;
        frame.remove();
        await step(() => host.message({ sender: window.webContents }, 'mounted', [window.deliveries.at(-1).addressAt]));
        parent.append(frame);
      }
      if (options.repeatShow) window.showInactive();
      if (options.hideThenShow) { window.hide(); window.showInactive(); }
      return;
    }

    if (name === 'frame in flight' || name === 'withdraw while hidden') await step(grantChange);
    if (name === 'three files') await step(() => arrive());
    await step(() => load(window));
    if (name === 'late spec') {
      await nextNotice();
      await finish('spec');
      return;
    }
    if (name === 'frame in flight') {
      await finishNotices();
      await finish('mint');
      await finish('frame');
      return;
    }
    if (name === 'withdraw while hidden') {
      assert.deepEqual(owner.access.granted, []);
      await finishNotices();
      // Close before the remint answers, so a later show cannot account for this witness.
      await step(closeApp);
      return;
    }
    if (name === 'withdraw before count') {
      const counted = last('held');
      assert.equal(counted.answer.count, window.loads);
      await step(grantChange);
      assert.deepEqual(owner.access.granted, [], 'the withdrawal must be applied while its mint waits');
      assert.ok(held.some(call => call.kind === 'held' && call.answer.token === counted.answer.token &&
        call.answer.at.grant > counted.answer.at.grant), 'the withdrawal notice must be in flight');
      await step(() => release(counted));
      await finishNotices();
      return;
    }
    if (name === 'two refusals') {
      refusedWindow = window;
      refusalsLeft = 2;
      await step(closeApp);
      await finish('close');
      await finish('close');
      assert.equal(window.refusals, 2);
      await finishNotices();
      trace.push('sample before probe');
      observe();
      return;
    }
    if (name === 'three files') {
      assert.equal(last('held').answer.assetId, current.id);
      assert.equal(last('held').answer.count, window.loads);
      await finishNotices(); // The only counted answer names file 2.
      await step(() => arrive(false, first));
      await step(() => arrive());
      await finishNotices(); // Return to file 1, then receive file 3.
      return;
    }

    const started = [];
    const push = owner.line.push;
    owner.line.push = (kind, run) => push(kind, op => {
      started.push({ kind, op });
      return run(op);
    });
    if (name === 'requeued') await step(() => dialog(false));
    await step(() => arrive());
    await nextNotice(); // A may already hold file 2 when H learns it can show file 1.
    await nextNotice(); // File 1 must hide here even though the open answer is held.
    await finish('open');
    assert.ok(last('mint') && owner.line.has('version'));
    if (name === 'overtaken') {
      await step(() => arrive());
      const versions = started.filter(turn => turn.kind === 'version');
      assert.deepEqual(versions.map(turn => turn.op.live), [false, true]);
      trace.push('version mint overtaken');
    } else {
      assert.deepEqual(started.map(turn => turn.kind), ['dialog', 'version']);
      assert.ok(owner.line.has('dialog'));
      trace.push('dialog requeued behind version');
    }
    observe();
  }

  try {
    scheduled = !paired && pick(4) === 0 && choose([
      'frame in flight', 'withdraw before count', 'three files', 'overtaken',
      'requeued', 'two refusals', 'withdraw while hidden', 'late spec', 'same sites',
    ]);
    if (scheduled) {
      await boundary(scheduled);
    } else {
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
    if (options.staleAddress || options.wrongUrl || options.staleStamp) {
      const messages = window.deliveries;
      const newest = messages.at(-1);
      const old = messages.find(message => message.addressAt < newest.addressAt &&
        frames.get(message.frameUrl).file === frames.get(newest.frameUrl).file &&
        equal(frames.get(message.frameUrl).granted, frames.get(newest.frameUrl).granted));
      assert.ok(old, 'control requires an older delivered address for the same file and sites');
      if (options.staleStamp) {
        messages[messages.length - 1] = { ...newest, addressAt: old.addressAt };
      } else {
        window.document.querySelector('iframe').setAttribute('src', old.frameUrl);
        if (options.wrongUrl) messages.push({ ...newest, frameUrl: old.frameUrl });
      }
    }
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


const controlSeed = 740026;
const controlCases = [
  ['silent window', 'neverShow', missingWindow],
  ['stale same-grant address', 'staleAddress', staleAddress],
  ['stale address labeled with the newest stamp', 'wrongUrl', staleAddress],
  ['stale stamp on the newest address', 'staleStamp', staleAddress],
  ['second show without a hide', 'repeatShow', repeatedShow],
  ['empty document despite a mounted word', 'blankPage', visibility],
  ['empty document only at notice delivery', 'staleAtNotice', deadline],
];
for (const [name, mutation, expected] of controlCases) {
  test('negative control: ' + name, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
    const options = { collect: true };
    const honest = await ordering(controlSeed, [], t.mock.timers, { ...options, hideThenShow: mutation === 'repeatShow' });
    assert.deepEqual(honest, []);
    const changed = await ordering(controlSeed, [], t.mock.timers, { ...options, [mutation]: true });
    assert.equal(changed.length, 1, changed.join(' / '));
    assert.ok(changed[0].startsWith(expected), changed[0]);
  });
}

test('negative control: a hidden detached document retains a withdrawn frame at delivery', () => {
  const app = dom().document, page = dom().document;
  const entry = {}, assetId = 'clock', site = 'https://charts.example';
  const url = origin + '/widget-frame/' + hashOf(1) + '/index.html';
  const node = page.createElement('iframe');
  node.setAttribute('src', url);
  page.body.append(node);
  const removal = { entry, assetId, site, at: 2, until: Infinity };
  const frames = new Map([[url, { entry, file: { id: assetId }, granted: [site] }]]);
  const received = [{ at: { grant: 1 } }];
  const window = { visible: false, open: { entry, received }, document: page };
  function sample() {
    const failures = [];
    checkWithdrawal(removal, app, [window], frames, (ok, point) => { if (!ok) failures.push(point); });
    return failures;
  }
  assert.deepEqual(sample(), []); // The withdrawal is still in flight.
  received.push({ at: { grant: 2 } });
  assert.deepEqual(sample(), [withdrawalFailure + 'detached document']);
  node.remove();
  assert.deepEqual(sample(), []);
});

// Exercise both in-app documents with a real access answer and the replacement mint
// held. Putting the removed node back as a sibling also catches an oracle that reads
// only entry.iframe, the first iframe, or only the currently visible widget.
for (const display of ['inline', 'floating']) {
  test('withdrawal removes the ' + display + ' frame before remint, with retained-frame control', async () => {
    const { document, win } = dom();
    const site = 'https://charts.example';
    const item = { id: 'clock', assetId: '00000001-0000-4000-8000-000000000000.m1w',
      hash: hashOf(1), widget: { display } };
    const entries = new Map(), frames = new Map();
    const next = Promise.withResolvers();
    let owner, asks = 0;
    const host = {
      window: win, storage: () => null, entries, chatId: 'chat', t: name => name, timeout: null,
      mint() {
        const url = origin + '/widget-frame/' + hashOf(++asks) + '/index.html';
        const granted = asks === 1 ? [site] : [];
        const answer = { url, hash: item.hash, package: true, decided: true, granted, permissions: { network: [site] } };
        frames.set(url, { entry: layer ? layer.entry(key) : entries.get('message:clock'), granted });
        return asks === 1 ? answer : next.promise.then(() => answer);
      },
    };
    const layer = display === 'floating' ? createWidgetLayer(document, host) : null;
    try {
      if (layer) {
        document.body.append(layer.element);
        layer.arrive('chat', [item]);
        owner = layer.entry(key);
      } else {
        document.body.append(inlineWidget(document, host, { id: 'message' }, item));
        owner = entries.get('message:clock');
      }
      await tick();
      const old = document.querySelector('iframe');
      assert.ok(old);
      const removal = { entry: owner, assetId: item.assetId, site };
      assert.equal(holdsWithdrawnFrame(document, frames, removal), true);
      await reconcileAccess(() => ({ grants: [{ hash: item.hash, network: [] }] }), [item.hash]);
      assert.deepEqual(owner.access.granted, []);
      assert.equal(asks, 2);
      assert.equal(holdsWithdrawnFrame(document, frames, removal), false, withdrawalFailure + display + ' document');
      next.resolve();
      await tick();
      assert.ok(document.querySelector('iframe'));
      assert.equal(holdsWithdrawnFrame(document, frames, removal), false);
      document.body.append(old);
      assert.equal(holdsWithdrawnFrame(document, frames, removal), true, 'retained-frame control was missed');
    } finally {
      next.resolve();
      layer?.dispose();
      disposeWidgets([entries]);
    }
  });
}

for (const [seed, boundary, name] of [
  [740006, 'two refusals', 'Q8-05 hides the closed entry before the first debt probe'],
  [740074, 'overtaken', 'Q8-03 hides the old file before a later version overtakes the mint'],
  [740140, 'requeued', 'Q8-03 hides the old file before Permissions requeues behind the version'],
  [740206, 'three files', 'Q8-02 hides the returned file when the third file notice arrives'],
]) {
  test(name + ' (seed ' + seed + ')', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
    const trace = [];
    await ordering(seed, trace, t.mock.timers);
    assert.ok(trace.includes(boundary), 'seed must exercise ' + boundary);
  });
}

/*
 * The four K1 visibility witnesses above pass. The other three recorded witnesses
 * still fail P13 in the detached document; replay any of them with QUEUE_SEED.
 * 740010 (withdraw while hidden): the counted notice delivers the withdrawal before close.
 * 740054 (Q8-01): the window waits for the new frame while the withdrawn frame is mounted.
 * 740152 (Q8-02): the withdrawal notice hides the counted page while its old frame is mounted.
 *
 * K3b: all 211 P13 seeds at base 740006 (740009 in the app document, the rest in the detached document).
 * 740009 740010 740038 740054 740060 740072 740104 740130 740152 740178 740233 740300
 * 740312 740332 740338 740352 740368 740400 740416 740432 740440 740464 740466 740478
 * 740514 740550 740566 740574 740644 740654 740658 740662 740672 740674 740756 740770
 * 740782 740832 740876 740882 740890 740926 740954 740984 741052 741074 741116 741126
 * 741162 741170 741176 741186 741206 741214 741255 741268 741272 741274 741290 741294
 * 741300 741316 741334 741344 741376 741388 741404 741420 741422 741430 741456 741458
 * 741482 741590 741614 741622 741658 741672 741732 741791 741804 741810 741848 741868
 * 741895 741970 741982 742016 742040 742046 742070 742084 742098 742118 742132 742134
 * 742136 742152 742186 742188 742194 742212 742214 742220 742222 742236 742274 742300
 * 742324 742344 742346 742348 742356 742358 742368 742376 742384 742400 742402 742438
 * 742440 742490 742493 742496 742510 742516 742520 742522 742526 742550 742576 742592
 * 742610 742616 742634 742637 742644 742658 742660 742666 742670 742692 742708 742714
 * 742736 742754 742758 742769 742774 742784 742798 742814 742842 742852 742866 742886
 * 742894 742948 742968 742994 743015 743042 743044 743078 743098 743124 743144 743192
 * 743236 743254 743262 743266 743288 743324 743354 743422 743440 743464 743484 743496
 * 743504 743510 743538 743556 743557 743572 743585 743602 743610 743630 743636 743678
 * 743686 743692 743712 743720 743756 743760 743770 743782 743866 743902 743918 743924
 * 743946 743952 743978 743988 743996 743998 744002
 */
