import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

// A spec request resets the mark. Read the private record without sending anything to the host or page.
const hostSource = readFileSync(new URL('../gui/widget-windows-host.mjs', import.meta.url), 'utf8');
const recordHook = '    has: key => records.has(key),';
assert.ok(hostSource.includes(recordHook), 'host record inspection hook is missing');
const observedHost = hostSource.replace(recordHook, `${recordHook}
    readRecord(key, window) {
      const rec = records.get(key);
      if (!rec || rec.win !== window) return null;
      const { address, mounted, dropBefore = 0 } = rec.nums;
      return { token: rec.spec.token, address, mounted, dropBefore };
    },`);
const { createWidgetHost, WIDGET_CHANNEL } = await import('data:text/javascript,' + encodeURIComponent(observedHost));

/*
 * The fifth orderings file (074 queue plan 5, piece L1). Tests only.
 *
 * What is new against orders-4:
 *  - Host delivery and page delivery are two steps. The host answers a call at once; what it sends to its page (`frame`, `drop`)
 *    waits in a queue and reaches the page at a later step. What the page reports to the host (`mounted`) waits in its own queue.
 *  - The window double owns its document. A document is created by the load of the window and by `newDocument`, which discards the
 *    previous one (a second document in a live window). The page that runs in it is the real page module.
 *  - A decision stored by the service can be deleted. The model follows the service's list, never `entry.access`, which the layer
 *    leaves stale on a deletion (`widget-windows.mjs:411`).
 *  - A frame can be removed by the page on error (the page's own ready timer, advanced by the double).
 *  - A return to a file whose mint narrows or widens the list is reachable (the open answer of a version can arrive late).
 *  - The host can learn a withdrawal while the page is not running (a window whose document has not asked for its spec).
 *
 * Environment, as in orders-4: QUEUE_BASE (first seed), QUEUE_ORDERS (orders per cohort; even seeds are the scripted cohort,
 * odd seeds the free one), QUEUE_SEED (replay one seed). Run this file alone: `node --test test/widgets-queue-orders-5.test.mjs`.
 */

const key = 'chat:clock';
const origin = 'https://example.invalid';
const sites = (file, decision) => decision === 'granted' ? [file.site] : [];
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hashOf = n => n.toString(16).padStart(64, '0');
const gap = (a, b) => a.some(site => !b.includes(site));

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

// ---- the points a violation is named by
const visibility = 'P5/P9 visible window fails';
const deadline = 'P12 visible at notice delivery';
const staleAddress = "P11 mounted address or stamp differs from the record's newest";
const missingWindow = 'P11 live detached entry has no visible window after drain';
const repeatedShow = 'P11 repeated show without an intervening hide';
const hostReturn = 'P13h host return: withdrawal left a record or window without a qualifying mount';
const pageDelivery = 'P13p page delivery: withdrawn frame still in the detached document';
const unannounced = 'P12 grant advance not told to the host in the same call';
const sentToPage = 'S2 the call that destroyed the window sent a message to its page';
const staleRemint = 'S3 the app shows the widget again from a mint older than the withdrawal';
const oldWindowIntent = 'P14 the old window close or attach lost to the pending open';

// ---- the oracle, as functions of plain state so that a control can build the state by hand

// A view is what the app told the host about one file: the service revision it knew, and the sites it held for the file then.
// A frame is withdrawn by a view when it is older than the view and holds a site the view does not.
const newerView = (a, b) => (!a ? b : !b ? a : b.rev > a.rev ? b : a);

function withdrawnIn(document, frames, view) {
  if (!view) return [];
  return (document?.querySelectorAll('iframe') ?? []).map(node => frames.get(node.getAttribute('src')))
    .filter(frame => frame && frame.file === view.file && frame.rev < view.rev && gap(frame.granted, view.list));
}

const currentMount = (mounted, cutoff) => Number.isSafeInteger(mounted) && mounted >= cutoff;

// S1 and P13h: the record and its window are both gone, or both survive with a mount that already covers the cutoff.
function checkHostReturn({ record, destroyed, mounted, cutoff }, check) {
  check(record ? !destroyed && currentMount(mounted, cutoff) && currentMount(record.mounted, cutoff) : destroyed, hostReturn);
}

// S2: a call that destroyed the window because of a withdrawal has sent nothing to the page of that window.
function checkNothingSent({ stale, destroyed, sentBefore, sentAfter }, check) {
  if (stale && destroyed) check(sentAfter === sentBefore, sentToPage);
}

// P13p: the page has received everything the host sent it, and every view the host was told holds for its document.
function checkPageDelivery({ window, pending }, frames, check) {
  if (pending || !window?.doc?.page?.page()) return;
  for (const message of window.open.received) {
    if (message.view) check(!withdrawnIn(window.doc.document, frames, message.view).length, pageDelivery);
  }
}

// S3: after the host took a window back for a withdrawal, the app holds the widget only in a frame minted at or after that
// withdrawal's revision.
function checkRemint({ owed, entry, frames }, check) {
  for (const item of owed) {
    if (entry?.() !== item.entry || item.entry.detached) continue;
    const frame = frames.get(item.entry.iframe?.getAttribute('src'));
    if (frame) check(frame.rev >= item.rev, staleRemint);
  }
}

// P12 (rule 22): a grant stamp the layer advanced is told to the host with its token.
function checkTold({ entry, told }, check) {
  if (entry?.detached && entry.token) check(entry.clock.at.grant <= (told.get(entry.token) ?? -1), unannounced);
}

function newest(messages, field) {
  return messages.reduce((a, b) => (a.at[field] > b.at[field] ? a : b));
}

// The address of the only iframe of a document, and the stamp of the message the page received it with.
function mountedAddress(doc) {
  const nodes = doc?.document.querySelectorAll('iframe') ?? [];
  if (nodes.length !== 1) return {};
  const url = nodes[0].getAttribute('src');
  const message = doc.deliveries.findLast(item => item.frameUrl === url);
  return { url, stamp: message?.addressAt };
}

// The six facts of the predicate, read from the double (the document, the host's received messages), never from the host:
// the page mounted an address of the record; it is at least as new as the newest grant told; the record address is at least as new;
// the told file is the window's and covers the newest file stamp; the owner and the live record; a counted answer for the
// load of this document. Two more read what the sites say: the frame holds no more (loss) and no fewer (gain) sites than the
// newest address the host was told.
function facts(window, { frames, windows, liveToken }) {
  const { received, file, token } = window.open;
  const doc = window.doc;
  const told = newest(received.filter(m => 'assetId' in m), 'file');
  const address = newest(received.filter(m => m.frameUrl), 'address');
  const grant = newest(received, 'grant').at.grant;
  const { url, stamp } = mountedAddress(doc);
  const mounted = frames.get(url);
  const recordAddress = received.find(m => m.frameUrl === url && m.at.address === stamp);
  const toldFrame = frames.get(address.frameUrl);
  const comparable = Boolean(mounted && toldFrame && mounted.file === toldFrame.file);
  return {
    mount: Boolean(recordAddress && Number.isSafeInteger(stamp) && stamp >= 0 && mounted?.entry === window.open.entry &&
      mounted.file === file && window.assetId === file.id),
    confirmedGrant: stamp >= grant,
    recordGrant: address.at.address >= grant,
    file: told.assetId === file.id && told.at.file === newest(received, 'file').at.file,
    token: token === liveToken() && windows.has(window),
    live: told.assetId != null && doc?.loadedAt != null && received.some(m => m.count === doc.loadedAt),
    loss: !comparable || !gap(mounted.granted, toldFrame.granted),
    gain: !comparable || !gap(toldFrame.granted, mounted.granted),
  };
}

const SCENARIOS = [
  'old window event', 'withdraw', 'second document', 'frame error', 'return narrow', 'return wide', 'early gain', 'reordered reports', 'page down',
];

async function ordering(seed, trace, clock, options = {}) {
  const pick = generator(seed);
  const choose = items => items[pick(items.length)];
  const scripted = seed % 2 === 0;
  const length = 12 + pick(9);
  const scenario = scripted && !options.script ? choose(SCENARIOS) : null;
  const { document, win, storage } = dom();
  const files = new Map(), filesById = new Map(), frames = new Map(), records = new Map(), learned = new Map();
  const windows = new Set(), held = [], violations = new Set(), usedTokens = new Set(), told = new Map(), owed = [];
  const legacy = [], legacySeen = new Map();
  let rev = 0, sequence = 0, windowSerial = 0, documentSerial = 0, count = 0, relaying = 0;
  let current = null, opening, receive, layer, liveToken = null, reorderReports = false;
  const entry = () => layer.entry(key);
  const decision = file => records.get(file.hash) ?? 'none';
  const check = (ok, point) => {
    if (ok) return;
    if (!violations.has(point)) trace.push('!! ' + point.slice(0, 48));
    violations.add(point);
  };
  const context = { frames, windows, liveToken: () => liveToken };
  const probe = options.probe;
  if (probe) Object.assign(probe, { scenario, violationsAtLegacy: null });

  function hold(kind, answer, extra = {}) {
    const gate = Promise.withResolvers();
    const call = { id: ++sequence, kind, answer, gate, ...extra };
    held.push(call);
    return call;
  }
  const last = kind => held.findLast(call => call.kind === kind);

  // ---- the service
  function put(file, value) {
    if (value === 'none') { if (!records.delete(file.hash)) return; } else {
      if (records.get(file.hash) === value) return;
      records.set(file.hash, value);
    }
    rev++;
  }
  function storeDecision(value, file = current ?? [...files.values()].at(-1)) {
    trace.push('store' + file.n + ' ' + value);
    put(file, value);
  }
  function snapshot() {
    return { grants: [...files.values()].filter(f => records.has(f.hash)).map(f => ({ hash: f.hash, network: sites(f, decision(f)) })) };
  }
  // What a read tells the layer. Taken when the answer is given, which is when the layer can learn it.
  function learn(scope) {
    for (const file of files.values()) {
      if (scope && !scope.includes(file.hash)) continue;
      learned.set(file.hash, { file, rev, list: sites(file, decision(file)) });
    }
  }
  function read(scope) {
    trace.push('read ' + (scope === undefined ? 'all' : Number.parseInt(scope, 16)));
    return reconcileAccess(() => { learn(scope && [scope]); return snapshot(); }, scope && [scope]);
  }
  function newFile() {
    const n = files.size + 1;
    const id = n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
    const file = { n, id, hash: hashOf(n), site: 'https://site' + n + '.example' };
    files.set(id, file);
    filesById.set(id, file);
    return file;
  }
  const part = file => ({ id: 'clock', label: 'Revision ' + file.n, assetId: file.id, hash: file.hash, widget: { detachable: true } });

  function mint(_api, _chat, assetId) {
    const file = filesById.get(assetId);
    const stored = decision(file);
    const url = origin + '/widget-frame/' + hashOf(frames.size + 1) + '/index.html';
    frames.set(url, { url, file, entry: entry(), granted: sites(file, stored), rev });
    const call = hold('mint', {
      url, package: true, hash: file.hash, permissions: { network: [file.site], networkReason: 'reason' },
      decided: stored !== 'none', granted: sites(file, stored),
    });
    return call.gate.promise;
  }

  // ---- what the app told the host
  const frameView = url => {
    const frame = frames.get(url);
    return frame ? { file: frame.file, rev: frame.rev, list: frame.granted } : null;
  };
  const told_ = (token, at) => { if (token && at) told.set(token, Math.max(told.get(token) ?? -1, at.grant)); };
  const windowFor = message => [...windows].find(w => w.open.token === message.token && !w.isDestroyed()) ?? null;

  function afterHost() { observe(); }

  // A finishing reload answers false, so sample a matching new cutoff regardless of the reply.
  function hostCall(window, view, run, message) {
    // In the model without an IPC envelope, the revision is the cutoff and destruction removes the record.
    const readRecord = message ? () => host.readRecord(message.key, window)
      : () => window.isDestroyed() ? null : { mounted: window.mounted };
    const before = window && readRecord();
    const cutoff = message ? message.dropBefore : view?.rev;
    const learnsCutoff = before && Number.isSafeInteger(cutoff) && (message
      ? before.address != null && before.token && message.token === before.token && message.at &&
        cutoff > before.dropBefore && cutoff <= Math.max(message.at.grant, message.at.address)
      : view);
    const sentBefore = window?.sent ?? 0;
    const result = run();
    if (learnsCutoff) {
      const record = readRecord();
      const destroyed = window.isDestroyed();
      const { mounted } = before;
      checkHostReturn({ record, destroyed, mounted, cutoff }, (ok, point) => {
        check(ok, point);
        if (!ok && probe && probe.violationsAtLegacy === null) probe.violationsAtLegacy = legacy.length;
      });
      const stale = !currentMount(mounted, cutoff);
      checkNothingSent({ stale, destroyed, sentBefore, sentAfter: window.sent }, check);
      if (stale && destroyed && view) owed.push({ entry: window.open.entry, rev: view.rev });
    }
    afterHost();
    return result;
  }

  // ---- the desktop: windows with a document of their own
  function newDocument(window) {
    window.doc?.page?.dispose();
    const { document: pageDocument, win: pageClock } = dom();
    const root = pageDocument.createElement('div');
    pageDocument.body.append(root);
    pageDocument.ids.set('widget-root', root);
    window.doc = { n: ++documentSerial, document: pageDocument, clock: pageClock, deliveries: [], page: null, asked: false, loadedAt: null };
    window.webContents.emit('did-start-navigation', { url: window.webContents.mainFrame.url, isSameDocument: false, isMainFrame: true },
      window.webContents.mainFrame.url, false, true, 0, 0);
  }

  class WindowDouble extends EventEmitter {
    constructor() {
      super();
      this.open = opening;
      this.visible = false;
      this.uid = ++windowSerial;
      this.loads = 0;
      this.sent = 0;
      this.doc = null;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler() {},
        send: (channel, message) => {
          this.sent++;
          const name = channel.slice(WIDGET_CHANNEL.length);
          if (name !== 'frame' && name !== 'drop') return;
          hold(name, message, { window: this });
        },
      });
      windows.add(this);
      trace.push('window' + this.open?.file.n);
    }
    loadURL(url) { this.webContents.mainFrame = { url }; newDocument(this); }
    setIgnoreMouseEvents() {}
    setBounds() {}
    focus() {}
    isDestroyed() { return !windows.has(this); }
    destroy() {
      trace.push('destroy' + this.open.file.n);
      this.visible = false;
      this.doc?.page?.dispose();
      windows.delete(this);
      if (liveToken === this.open.token) liveToken = null;
      this.emit('closed');
    }
    get assetId() { return this.doc?.page?.page()?.spec.assetId; }
    get frame() { return frames.get(mountedAddress(this.doc).url); }
    showInactive() {
      if (options.neverShow) return;
      check(!this.visible, repeatedShow);
      this.visible = true;
      trace.push('show' + this.open.file.n);
      checkVisible(this, visibility);
    }
    hide() { this.visible = false; trace.push('hide' + this.open.file.n); }
  }

  function checkVisible(window, point) {
    if (!window.visible) return;
    const missing = Object.entries(facts(window, context)).filter(([, valid]) => !valid).map(([name]) => name);
    check(!missing.length, point + ' (' + missing.join(', ') + ')');
    if (missing.length && process.env.QUEUE_DEBUG) {
      const { url, stamp } = mountedAddress(window.doc);
      trace.push('?? ' + JSON.stringify({ missing, iframes: window.doc.document.querySelectorAll('iframe').length, url: url?.slice(-20), stamp,
        state: window.doc.page?.page()?.entry.state, received: window.open.received.map(m => [m.frameUrl?.slice(-20), m.at, m.count, m.assetId?.slice(0, 2)]) }));
    }
  }

  function sampleLegacy() {
    // What orders-4 registered as a withdrawal: a site that left `entry.access.granted`.
    const owner = entry();
    if (!owner?.access || owner.accessAssetId !== owner.assetId) return;
    const previous = legacySeen.get(owner.assetId) ?? [];
    const granted = owner.access.granted;
    if (equal(previous, granted)) return;
    legacySeen.set(owner.assetId, [...granted]);
    for (const site of previous.filter(item => !granted.includes(item))) legacy.push({ site });
  }

  function observe() {
    if (relaying) return;
    sampleLegacy();
    for (const window of windows) {
      checkVisible(window, visibility);
      const pending = held.some(call => (call.kind === 'frame' || call.kind === 'drop') && call.window === window);
      checkPageDelivery({ window, pending }, frames, check);
    }
    checkRemint({ owed, entry, frames }, check);
  }
  function boundary() {
    observe();
    checkTold({ entry: entry(), told }, check);
  }

  // ---- the page of a document
  function hostMessage(window, name, values = []) {
    host.message({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, name, values);
    afterHost();
  }
  function ask(window) {
    const doc = window.doc;
    trace.push('ask' + window.open.file.n);
    doc.asked = true;
    const contents = window.webContents;
    doc.page = createWidgetPage(doc.document, {
      spec: () => {
        const snapshotOfSpec = host.specFor({ sender: contents });
        if (pick(2) === 0) {
          doc.deliveries.push(snapshotOfSpec);
          return snapshotOfSpec;
        }
        return hold('spec', snapshotOfSpec, { window, doc }).gate.promise;
      },
      onFrame(fn) {
        const deliver = message => { doc.deliveries.push(message); fn(message); };
        contents.on('frame', deliver);
        return () => contents.off('frame', deliver);
      },
      onDrop(fn) { contents.on('drop', fn); return () => contents.off('drop', fn); },
      mounted(...values) { hold('report', null, { window, values }); },
      attach() { hostMessage(window, 'attach'); },
      close() { hostMessage(window, 'close'); },
      minimize() {}, restore() {}, hit() {}, resize() {},
    });
    doc.starting = doc.page.start().catch(error => check(false, 'P1 fixture page failed to start: ' + error.message));
  }
  function load(window) {
    trace.push('load' + window.open.file.n);
    window.loads++;
    window.doc.loadedAt = window.loads;
    window.webContents.emit('did-finish-load');
  }
  const startOrLoad = window => (window.doc.asked ? load(window) : ask(window));
  function secondDocument(window) {
    trace.push('second document' + window.open.file.n);
    newDocument(window);
  }
  function frameError(window) {
    trace.push('frame error' + window.open.file.n);
    window.doc.clock.advance(8001);
  }
  const needsWork = (loading = true) => [...windows].find(w => !w.doc.asked || (loading && !w.doc.loadedAt));

  // ---- the host and the bridge the layer speaks through
  const host = createWidgetHost({
    confirmMounts: true, enforceWithdrawal: true, BrowserWindow: WindowDouble, origin: () => origin,
    // The relay runs the layer's handler inside the host call, before the host has finished with its own window: no sample here.
    mainWindow: () => ({
      isDestroyed: () => false,
      webContents: { send(_channel, event) { relaying++; try { receive?.(event); } finally { relaying--; } } },
    }),
  });
  const native = () => [...windows][0];

  const bridge = {
    ...host,
    onEvent(fn) { receive = fn; return () => { receive = null; }; },
    detach(spec) {
      check(typeof spec.token === 'string' && spec.token.length > 0 && !usedTokens.has(spec.token), 'P2 reused or missing open token');
      usedTokens.add(spec.token);
      told_(spec.token, spec.at);
      const view = frameView(spec.frameUrl);
      const request = { file: filesById.get(spec.assetId), entry: entry(), token: spec.token, received: [{ ...spec, view }] };
      trace.push('send open');
      function deliverOpen() {
        opening = request;
        const answer = hostCall(null, view, () => host.detach(spec));
        if (!answer.existing) liveToken = spec.token;
        return hold('open', answer).gate.promise;
      }
      if (scenario === 'old window event' && native()) return hold('deliver open').gate.promise.then(deliverOpen);
      return deliverOpen();
    },
    close(address, token) {
      trace.push('send close');
      return hold('close', host.release(address, token)).gate.promise;
    },
    reload(request) {
      told_(request.token, request.at);
      const view = frameView(request.frameUrl);
      const window = windowFor(request) ?? (request.token == null ? native() : null);
      trace.push('send reload');
      const answer = hostCall(window, view, () => {
        window?.open.received.push({ ...request, view });
        const result = options.reloadHost ? options.reloadHost(host, window, request) : host.reload(request);
        if (result === false && !window?.isDestroyed()) window?.open.received.pop();
        return result;
      }, request);
      return hold('reload', answer).gate.promise;
    },
    // The notice of the file the entry holds: delivered at once, or held and delivered later, in any order.
    held(notice) {
      told_(notice.token, notice.at);
      const learnedView = notice.dropBefore && notice.assetId ? learned.get(filesById.get(notice.assetId)?.hash) ?? null : null;
      const view = learnedView && { file: learnedView.file, rev: learnedView.rev, list: learnedView.list };
      if (pick(2) === 0) return Promise.resolve(deliverNotice(notice, view));
      return hold('held', notice, { view }).gate.promise;
    },
  };

  function deliverNotice(notice, view) {
    const window = windowFor(notice);
    const addressed = Boolean(window && notice.key === key);
    if (addressed) window.open.received.push({ ...notice, view });
    const accepted = hostCall(window, view, () => host.held(notice), notice);
    if (addressed) {
      if (!accepted) window.open.received.pop();
      trace.push('heard ' + (filesById.get(notice.assetId)?.n ?? 'gone') + ' grant' + notice.at.grant + (notice.count ? ' load' + notice.count : '') +
        (notice.dropBefore ? ' cut' + notice.dropBefore : ''));
    }
    if (window && !window.isDestroyed()) {
      const frame = options.staleAtNotice && notice.count && window.doc?.document.querySelector('iframe');
      const parent = frame?.parentNode;
      if (frame) frame.remove();
      checkVisible(window, deadline);
      if (frame) parent.append(frame);
    }
    return accepted;
  }

  const api = Object.assign(() => { throw new Error('unexpected api request'); }, {
    location: { origin }, token: 'fixture', now: () => win.now, controllers: new Set(), uncertain: new Map(),
    fetch() { throw new Error('unexpected api fetch'); },
  });
  layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge, api, mint,
    onSend: () => {}, t: name => name, now: () => win.now, timeout: null });
  document.body.append(layer.element);

  // ---- the person and the app
  function arrive(previous = null) {
    const file = previous ?? newFile();
    current = file;
    trace.push((previous ? 'back' : 'version') + file.n);
    layer.arrive('chat', [part(file)]);
  }
  function detach() { trace.push('detach'); byAction(entry().node, 'detach').click(); }
  function ready() { trace.push('ready'); win.emit(entry().iframe.contentWindow, { onem1nd: 1, type: 'ready' }); }
  function closeApp() { trace.push('app close'); layer.close(key); current = null; }
  async function desktopEvent(type) {
    trace.push('desktop ' + type);
    hostMessage(native(), type);
    await tick();
    if (!entry() || entry().removed) current = null;
  }

  // ---- the queues
  // Host to page is one FIFO lane per window. Page to host is a FIFO lane per window unless the scenario reorders it.
  function eligible() {
    const seen = new Set();
    return held.filter(call => {
      if (call.kind !== 'frame' && call.kind !== 'drop' && !(call.kind === 'report' && !reorderReports)) return true;
      const lane = (call.kind === 'report' ? 'report' : 'page') + call.window.uid;
      if (seen.has(lane)) return false;
      seen.add(lane);
      return true;
    });
  }
  async function release(call, failMint = false) {
    assert.ok(call && held.includes(call), 'model expected a held call');
    held.splice(held.indexOf(call), 1);
    trace.push(call.kind + call.id + (failMint ? ' fail' : ''));
    if (failMint) call.gate.reject(new Error('fixture mint failure'));
    else {
      if (call.kind === 'held') deliverNotice(call.answer, call.view);
      if ((call.kind === 'frame' || call.kind === 'drop') && !call.window.isDestroyed()) {
        call.window.webContents.emit(call.kind, call.answer);
      }
      if (call.kind === 'spec') call.doc.deliveries.push(call.answer);
      if (call.kind === 'report' && !call.window.isDestroyed()) hostMessage(call.window, 'mounted', call.values);
      call.gate.resolve(call.answer);
    }
    await tick();
    observe();
  }

  async function step(action) {
    count++;
    clock.tick(1100);
    win.advance(1100);
    await action();
    await tick(); // All runnable promise continuations finish before the next external input.
    boundary();
    check(windows.size <= 1 && host.size() === windows.size, 'P1 host and desktop window counts differ');
  }

  // Release everything except the named kinds, and ask or load each window, in arrival order.
  async function settle(skip = [], windowsDo = 'all') {
    for (let n = 0; ; n++) {
      assert.ok(n <= 400, 'settle did not finish');
      const window = windowsDo === 'none' ? null : needsWork(windowsDo === 'all');
      if (window) { await step(() => startOrLoad(window)); continue; }
      const call = eligible().find(item => !skip.includes(item.kind));
      if (!call) return;
      await step(() => release(call));
    }
  }
  // Everything held is released and every window asked for its spec and loaded, in any order.
  async function drain() {
    for (let released = 0; held.length || needsWork(); released++) {
      assert.ok(released <= 400, 'queue did not drain');
      const window = needsWork();
      if (window && (!held.length || pick(2) === 0)) {
        startOrLoad(window);
        await tick();
        observe();
      } else await release(choose(eligible()));
    }
    boundary();
  }
  async function reach(file) {
    await step(() => arrive(file));
    await settle();
    await step(detach);
    await settle();
  }
  const withdrawal = () => choose(['refused', 'none']);

  // ---- scripted scenarios: the states that are hard to reach by chance, one for each QA 9 case
  async function script(name) {
    trace.push('scenario ' + name);
    const A = newFile();
    storeDecision(name === 'return wide' || name === 'early gain' ? 'refused' : 'granted', A);
    if (name === 'old window event') {
      await reach(A);
      const old = native(), owner = entry();
      await step(() => arrive());
      await settle(['deliver open']);
      assert.ok(last('deliver open') && native() === old);
      const intent = choose(['close', 'attach']);
      await step(() => desktopEvent(intent));
      await drain();
      check(!native() && (intent === 'close' ? !entry() : entry() === owner && Boolean(owner.iframe)), oldWindowIntent);
    } else if (name === 'withdraw') {
      await reach(A);
      await step(() => storeDecision(withdrawal(), A));
      await step(() => read(A.hash));
    } else if (name === 'second document') {
      await reach(A);
      await step(() => secondDocument(native()));
    } else if (name === 'frame error') {
      await reach(A);
      await step(() => frameError(native()));
    } else if (name === 'return narrow') {
      // The open answer of B arrives while the entry holds C; the return to B then mints fewer sites than the frame B shows.
      const B = newFile();
      storeDecision('granted', B);
      await reach(A);
      await step(() => arrive(B));
      await settle(['open']);
      await step(() => arrive());
      await step(() => release(last('open')));
      await step(() => storeDecision(withdrawal(), B));
      await step(() => arrive(B));
      await step(() => release(last('mint')));
    } else if (name === 'return wide') {
      // A shows no sites. B takes the entry, the person allows A's site, and the return to A mints more sites.
      await reach(A);
      await step(() => arrive());
      await step(() => storeDecision('granted', A));
      await step(() => arrive(A));
      await step(() => release(last('mint')));
    } else if (name === 'early gain') {
      // The window is open and its page started, its load has not finished: no ready count was answered.
      await step(() => arrive(A));
      await settle();
      await step(detach);
      await settle([], 'ask');
      await step(() => storeDecision('granted', A));
      await step(() => read(A.hash));
    } else if (name === 'reordered reports') {
      await reach(A);
      await step(() => storeDecision(withdrawal(), A));
      await step(() => read(A.hash));
      await settle(['mint', 'report']);
      await step(() => release(last('mint')));
      await settle(['mint', 'report']);
      reorderReports = true;
      while (last('report')) await step(() => release(last('report'))); // The newest report first.
    } else if (name === 'page down') {
      // The host learns the withdrawal while the document of the window has not started its page.
      await step(() => arrive(A));
      await settle();
      await step(detach);
      await settle([], 'none');
      await step(() => storeDecision(withdrawal(), A));
      await step(() => read(A.hash));
    }
  }

  // ---- the free steps
  async function free() {
    while (count < length) {
      const actions = [() => {
        const file = choose([...files.values()]);
        storeDecision(choose(records.has(file.hash) ? ['refused', 'granted', 'none'] : ['refused', 'granted']), file);
      }, () => read(choose([undefined, current?.hash ?? hashOf(1)]))];
      if (current && entry()) {
        actions.push(() => arrive());
        const prior = [...files.values()].filter(f => f !== current);
        if (prior.length) actions.push(() => arrive(choose(prior)), () => arrive(choose(prior)));
        if (entry().node) actions.push(detach, detach);
        if (entry().iframe) actions.push(ready);
        if (count >= length / 2) actions.push(closeApp);
      } else actions.push(() => arrive());
      const window = native();
      if (window) {
        if (!window.doc.asked) actions.push(() => ask(window), () => ask(window));
        else if (!window.doc.loadedAt) actions.push(() => load(window), () => load(window));
        actions.push(() => desktopEvent('attach'), () => desktopEvent('close'));
        if (window.doc.asked) actions.push(() => secondDocument(window));
        if (window.doc.page?.page()?.entry.iframe) actions.push(() => frameError(window));
      }
      const choices = eligible();
      if (choices.length) {
        const one = () => { const call = choose(eligible()); return release(call, call.kind === 'mint' && pick(24) === 0); };
        actions.push(one, one, one, one);
      }
      await step(choose(actions));
    }
  }

  const api5 = {
    step, settle, drain, reach, release, read, storeDecision, arrive, newFile, secondDocument, frameError, native, held, eligible,
    last, windows, frames, entry, check, trace, newDocument, load, ask, withdrawn: () => withdrawnIn(native()?.doc?.document, frames, learned.get(current?.hash) ?? null),
    learned, needsWork, hostMessage, reload: bridge.reload, current: () => current, files, setReorder: value => { reorderReports = value; },
  };

  try {
    if (options.script) {
      await options.script(api5);
      return [...violations];
    }
    if (scripted) await script(scenario);
    else {
      await step(() => arrive());
      await step(() => storeDecision(choose(['none', 'refused', 'granted']), current));
    }
    while (count < length) await free();
    trace.push('drain');
    await drain();
    await read();
    await tick();
    await drain();
    const e = entry(), window = native();
    check(windows.size === host.size() && windows.size === Number(Boolean(e?.detached)), 'P1 missing or orphan desktop window');
    if (e?.detached && current && window) {
      const failed = window.doc.page?.page()?.entry.state === 'failed';
      check(window.open.token === e.token && (failed || window.frame?.file === current) && window.assetId === current.id,
        'P1 detached window has wrong token or file');
      if (!failed) check(window.visible, missingWindow);
      check(!window.frame || equal(window.frame.granted, sites(current, decision(current))),
        'P11 shown window is not current in grant');
    }
    const mutated = options.blankPage || options.repeatShow || options.staleSites;
    if (options.blankPage) {
      window?.doc.document.querySelector('iframe')?.remove();
      observe();
    }
    if (options.repeatShow) window?.showInactive();
    if (options.staleSites && window?.visible) {
      // The host is told an address with other sites than the frame the document holds.
      const top = newest(window.open.received.filter(m => m.frameUrl), 'address');
      const base = frames.get(top.frameUrl);
      const url = origin + '/widget-frame/' + hashOf(frames.size + 1) + '/index.html';
      const granted = base.granted.length ? [] : [window.open.file.site];
      frames.set(url, { ...base, url, granted, rev: rev + 1 });
      window.open.received.push({ frameUrl: url, at: { ...top.at, address: top.at.address + 1 }, view: null });
      checkVisible(window, visibility);
    }
    if (probe) Object.assign(probe, { endVisible: Boolean(window?.visible && !mutated), endWindows: windows.size });
    if (e?.detached && window && !mutated) {
      // The record is read last: a spec ask resets the mark.
      const newestAddress = newest(window.open.received.filter(m => m.frameUrl), 'address');
      const mounted = mountedAddress(window.doc);
      const record = host.specFor({ sender: window.webContents });
      if (window.doc.page?.page()?.entry.iframe) {
        check(mounted.url === record.frameUrl && mounted.stamp === record.addressAt &&
          record.frameUrl === newestAddress.frameUrl && record.addressAt === newestAddress.at.address, staleAddress);
      }
    }
    if (probe) probe.legacy = legacy.length;
    if (options.collect) return [...violations];
    assert.equal(violations.size, 0, [...violations].join(' / '));
  } finally {
    layer.dispose();
    host.closeAll();
    if (probe) Object.assign(probe, { trace });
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
    const trace = [], probe = {};
    try {
      await ordering(seed, trace, t.mock.timers, { probe });
      if (process.env.QUEUE_PASSING && probe.endVisible !== undefined) t.diagnostic('PASSING_SEED=' + seed + ' ' + (probe.scenario ?? 'free') + ' vis=' + probe.endVisible + ' win=' + probe.endWindows);
    } catch (error) {
      failed++;
      for (const point of new Set(error.message.match(/\b(?:P\d+[hp]?|S\d)\b/g) ?? ['other'])) invariants.set(point, (invariants.get(point) ?? 0) + 1);
      t.diagnostic('QUEUE_SEED=' + seed + ' | ' + (probe.scenario ?? 'free') + ' | ' + trace.join(' > ') + ' | ' + error.message);
    }
  }
  t.diagnostic('base ' + base + ', passed ' + (total - failed) + '/' + total +
    (failed ? ', failing invariants ' + [...invariants].map(([point, n]) => point + ' x' + n).join(', ') : ''));
  assert.equal(failed, 0, 'failing orderings');
});

// ---- the seeds that break an invariant on the tree as it stands, one for each QA 9 case
//
// Each named test runs its seed and asks for no violation, and is expected to fail now (`expectFailure`). When a piece lands (L2
// rule 22, L3 rule 24, L4 rule 23) the tests of its cases start passing, node reports them as unexpected passes, and their entries
// move out of this list. The list test below asserts what each seed breaks today, so a seed that fails for another reason is caught.
const recorded = [
  {
    id: 'Q10-01', seed: 740010, breaks: [], invariant: 'P14 (old window intent survives the late open)',
    why: 'the old window event arrives before the replacement open reaches the host',
  },
  {
    id: 'Q9-01', seed: 740006, breaks: [], invariant: 'S1 and P13h',
    why: 'the host hid the window on the withdrawal and the withdrawn frame stays in the document until the page runs its drop',
  },
  {
    id: 'Q9-02', seed: 740018, breaks: [], invariant: 'P5/P9 fact 1 (a mounted address)',
    why: 'the page removed its frame on error and reported nothing, so the window stays visible with no frame',
  },
  {
    id: 'Q9-03', seed: 743975, breaks: [], invariant: 'P5/P9 fact 6 (a counted answer for this document)',
    why: 'a second document mounted and showed on the ready count of the first one, before its own load',
  },
  {
    id: 'Q9-04', seed: 740170, breaks: [], invariant: 'P11 (frame sites equal the newest address told)',
    why: 'a mint that widens the list moves no grant stamp, so the old, narrower frame stays visible after the reload reached the host',
  },
  {
    id: 'Q9-05', seed: 740054, breaks: [], invariant: 'S1 and P13h, on a deleted decision', deletion: true,
    why: 'a deletion withdraws a site while entry.access keeps it, so orders-4 registered no withdrawal; this oracle follows the service list',
  },
  {
    id: 'Q9-06', seed: 740070, breaks: [], invariant: 'P12 (rule 22: every grant advance is told)',
    why: 'a grant gain read before the first ready answer sends no notice, the host learns the number only at a later message',
  },
  {
    id: 'Q9-07', seed: 740030, breaks: [], invariant: 'P11 (a live detached entry has a visible window after drain)',
    why: 'the empty report of a withdrawn frame arrives after the report of its replacement and clears the newer mark',
  },
  {
    id: 'Q9-09', seed: 740014, breaks: [], invariant: 'P13h (document removal at host delivery)',
    why: 'the cutoff hides the window, and the withdrawn frame is still in the detached document when the host returns',
  },
];

for (const item of recorded) {
  test(item.id + ' (seed ' + item.seed + '): ' + item.invariant, { expectFailure: item.breaks.join(' / ') || false }, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
    await ordering(item.seed, [], t.mock.timers);
  });
}

test('every recorded seed breaks the invariant recorded for it, and no other model gap is behind it', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  for (const item of recorded) {
    const probe = {};
    const trace = [];
    const violations = await ordering(item.seed, trace, t.mock.timers, { collect: true, probe });
    for (const point of item.breaks) {
      assert.ok(violations.includes(point), item.id + ' seed ' + item.seed + ' did not break ' + point + ': ' + violations.join(' / '));
    }
    if (item.deletion) {
      assert.ok(trace.some(step => /^store\d+ none$/.test(step)), item.id + ' needs a deleted decision');
      assert.equal(probe.violationsAtLegacy, null, item.id + ': deletion must have no host-return violation to sample');
    }
  }
});

// ---- QA 9 :116 and :133, as the plan's "The QA file" re-expresses them
//
// QA9 :116 cannot pass unedited: its page double's document is not owned by the window double, the double has no reload, and :122
// pins the sends as exactly ['drop'] before any delivery. QA9 :133 cannot pass unedited: :137 pins the reports as exactly [1] while
// :138 needs the host to learn the removal. Here the document belongs to the window, host delivery and page delivery are two steps,
// and the outcome is asked for, not the messages.
test('QA9 :116 re-expressed: when the host has received the withdrawal the frame is gone or the window destroyed', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  await ordering(2, [], t.mock.timers, {
    script: async w => {
      const file = w.newFile();
      w.storeDecision('granted', file);
      await w.reach(file);
      assert.ok(w.native()?.visible, 'the window must be showing the frame before the withdrawal');
      await w.step(() => w.storeDecision('refused', file));
      await w.step(() => w.read(file.hash));
      // Host delivery only: the notice reaches the host, the remint waits, nothing is delivered to the page.
      await w.settle(['mint', 'frame', 'drop', 'report'], 'none');
      const window = w.native();
      assert.equal(window?.visible ?? false, false, 'the window is visible after the host received the withdrawal');
      assert.deepEqual(window ? w.withdrawn().map(frame => frame.url) : [], [], 'withdrawn frame still mounted after the host notice');
    },
  });
});

test('QA9 :133 re-expressed: a first frame that fails cannot leave an empty visible window', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
  await ordering(2, [], t.mock.timers, {
    script: async w => {
      const file = w.newFile();
      w.storeDecision('granted', file);
      await w.reach(file);
      assert.ok(w.native()?.visible, 'the window must be showing the frame before it fails');
      await w.step(() => w.frameError(w.native()));
      await w.settle(['mint']); // The page may say what it wants: the host learns it here.
      const window = w.native();
      assert.equal(window?.doc.document.querySelectorAll('iframe').length ?? 0, 0, 'the page removed its frame');
      assert.equal(window?.visible ?? false, false, 'host kept the mount after the actual frame removal');
    },
  });
});

// ---- negative controls: each new check must be able to fail

function world() {
  const { document } = dom();
  const file = { id: 'clock' };
  const [a, b] = ['https://a.example', 'https://b.example'];
  const url = origin + '/widget-frame/' + hashOf(1) + '/index.html';
  const node = document.createElement('iframe');
  node.setAttribute('src', url);
  document.body.append(node);
  const frames = new Map([[url, { file, granted: [a, b], rev: 1, url }]]);
  const failures = [];
  return { document, file, a, b, url, node, frames, failures, check: (ok, point) => { if (!ok) failures.push(point); } };
}

test('negative control: S1 and P13h require a qualifying mount or both record removal and window destruction', () => {
  const run = (record, destroyed, mounted = record?.mounted) => {
    const failures = [];
    checkHostReturn({ record, destroyed, mounted, cutoff: 2 }, (ok, point) => { if (!ok) failures.push(point); });
    return failures;
  };
  assert.deepEqual(run({ mounted: null }, false), [hostReturn]);
  assert.deepEqual(run({ mounted: 1 }, false), [hostReturn]);
  assert.deepEqual(run({ mounted: 2 }, false), []);
  assert.deepEqual(run({ mounted: 3 }, false), []);
  assert.deepEqual(run({ mounted: 2 }, false, 1), [hostReturn]);
  assert.deepEqual(run({ mounted: null }, false, 2), [hostReturn]);
  assert.deepEqual(run({ mounted: null }, true), [hostReturn]);
  assert.deepEqual(run(null, false), [hostReturn]);
  assert.deepEqual(run(null, true), []);
});

const reloadControls = [
  ['keeps an unmarked record with an empty document', () => true, true, hostReturn],
  ['sends a page message after finishing its record', (host, window, request) => {
    const result = host.reload(request);
    window.webContents.send(WIDGET_CHANNEL + 'drop', request.dropBefore);
    return result;
  }, false, sentToPage],
];
for (const [name, reloadHost, brokenReply, violation] of reloadControls) {
  test('negative control: a withdrawal reload ' + name, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
    const run = (reloadHost, reply) => ordering(2, [], t.mock.timers, {
      reloadHost,
      script: async w => {
        const file = w.newFile();
        w.storeDecision('granted', file);
        await w.step(() => w.arrive(file));
        await w.settle();
        await w.step(() => byAction(w.entry().node, 'detach').click());
        await w.settle([], 'none');
        const window = w.native();
        assert.equal(window.doc.document.querySelectorAll('iframe').length, 0);
        const { token, at, frameUrl } = window.open.received[0];
        const cutoff = Math.max(at.grant, at.address) + 1;
        await w.step(() => { w.reload({ key, token, frameUrl, at: { ...at, grant: cutoff }, dropBefore: cutoff }); });
        assert.equal(w.last('reload').answer, reply);
      },
    });
    assert.deepEqual(await run(reloadHost, brokenReply), [violation]);
    assert.deepEqual(await run(undefined, false), []);
  });
}

test('negative control: S2 fails when the call that destroyed the window sent it a message', () => {
  const failures = [];
  const check = (ok, point) => { if (!ok) failures.push(point); };
  checkNothingSent({ stale: true, destroyed: true, sentBefore: 1, sentAfter: 2 }, check);
  assert.deepEqual(failures.splice(0), [sentToPage]);
  checkNothingSent({ stale: true, destroyed: true, sentBefore: 1, sentAfter: 1 }, check);
  checkNothingSent({ stale: true, destroyed: false, sentBefore: 1, sentAfter: 2 }, check);
  checkNothingSent({ stale: false, destroyed: true, sentBefore: 1, sentAfter: 2 }, check);
  assert.deepEqual(failures, []);
});

test('negative control: P13p fails once the page has everything and still holds a frame the host was told is withdrawn', () => {
  const w = world();
  const view = { file: w.file, rev: 2, list: [w.a] };
  const window = { doc: { document: w.document, page: { page: () => ({}) } }, open: { received: [{ view }] } };
  const run = pending => {
    w.failures.length = 0;
    checkPageDelivery({ window, pending }, w.frames, w.check);
    return [...w.failures];
  };
  assert.deepEqual(run(true), [], 'a message to the page is still in flight');
  assert.deepEqual(run(false), [pageDelivery]);
  window.doc.page = { page: () => null };
  assert.deepEqual(run(false), [], 'a page that has not built its document holds no frame');
  window.doc.page = { page: () => ({}) };
  w.node.remove();
  assert.deepEqual(run(false), []);
});

test('negative control: S3 fails when the app shows the widget again from a mint older than the withdrawal', () => {
  const w = world();
  const owner = { detached: false, iframe: w.node };
  const owed = [{ entry: owner, rev: 2 }];
  const run = (entry = owner) => {
    w.failures.length = 0;
    checkRemint({ owed, entry: () => entry, frames: w.frames }, w.check);
    return [...w.failures];
  };
  assert.deepEqual(run(), [staleRemint]);
  w.frames.get(w.url).rev = 2;
  assert.deepEqual(run(), [], 'a mint made at the withdrawal is current');
  w.frames.get(w.url).rev = 1;
  owner.detached = true;
  assert.deepEqual(run(), [], 'while the widget is on the desktop the app holds no frame');
  owner.detached = false;
  assert.deepEqual(run({}), [], 'another entry is not the one that was taken back');
});

test('negative control: P12 fails when the layer advanced the grant stamp and told the host nothing', () => {
  const failures = [];
  const check = (ok, point) => { if (!ok) failures.push(point); };
  const entry = { detached: true, token: 'token', clock: { at: { grant: 3 } } };
  const told = new Map([['token', 2]]);
  checkTold({ entry, told }, check);
  assert.deepEqual(failures.splice(0), [unannounced]);
  told.set('token', 3);
  checkTold({ entry, told }, check);
  checkTold({ entry: { ...entry, detached: false }, told: new Map() }, check);
  assert.deepEqual(failures, []);
});

test('negative control: the facts of a visible window fail for each of live, gain and loss', () => {
  const w = world();
  const entry = {};
  const url2 = origin + '/widget-frame/' + hashOf(2) + '/index.html';
  w.frames.get(w.url).entry = entry;
  const window = {
    open: {
      file: w.file, token: 'token', entry,
      received: [{ frameUrl: w.url, assetId: w.file.id, at: { file: 1, grant: 0, address: 3 }, count: 1 }],
    },
    doc: { document: w.document, deliveries: [{ frameUrl: w.url, addressAt: 3 }], loadedAt: 1, page: { page: () => ({}) } },
    assetId: w.file.id,
  };
  const context = { frames: w.frames, windows: new Set([window]), liveToken: () => 'token' };
  const failing = () => Object.entries(facts(window, context)).filter(([, ok]) => !ok).map(([name]) => name);
  assert.deepEqual(failing(), []);
  window.doc.loadedAt = null; // A document that has not finished its own load, whatever the count of the one before it.
  assert.deepEqual(failing(), ['live']);
  window.doc.loadedAt = 1;
  w.frames.set(url2, { file: w.file, granted: [w.a], rev: 2, entry, url: url2 });
  window.open.received.push({ frameUrl: url2, at: { file: 1, grant: 0, address: 4 } });
  assert.deepEqual(failing(), ['loss'], 'the frame holds a site the newest address does not');
  w.frames.get(url2).granted = [w.a, w.b, 'https://c.example'];
  assert.deepEqual(failing(), ['gain'], 'the newest address has a site the frame lacks');
  w.frames.get(url2).granted = [w.a, w.b];
  assert.deepEqual(failing(), []);
});

const controlSeed = 740022;
const controlCases = [
  ['silent window', 'neverShow', missingWindow],
  ['frame removed from a visible document', 'blankPage', visibility + ' (mount, confirmedGrant)'],
  ['second show without a hide', 'repeatShow', repeatedShow],
  ['an address with fewer sites than the frame', 'staleSites', visibility + ' (loss)'],
  ['empty document only at notice delivery', 'staleAtNotice', deadline],
];
for (const [name, mutation, expected] of controlCases) {
  test('negative control: ' + name, async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 });
    const honest = await ordering(controlSeed, [], t.mock.timers, { collect: true });
    assert.deepEqual(honest, []);
    const changed = await ordering(controlSeed, [], t.mock.timers, { collect: true, [mutation]: true });
    assert.equal(changed.length, 1, changed.join(' / '));
    assert.ok(changed[0].startsWith(expected), changed[0]);
  });
}
