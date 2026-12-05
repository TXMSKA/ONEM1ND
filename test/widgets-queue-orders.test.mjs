import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { reconcileAccess } from '../gui/app/widget-access.mjs';
import { createWidgetLayer, STORAGE_KEY } from '../gui/app/widget-windows.mjs';
import { createWidgetHost, WIDGET_CHANNEL } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

const key = 'chat:clock';
const origin = 'https://example.invalid';
const site = 'https://weather.example';
const sites = decision => decision === 'granted' ? [site] : [];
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

async function ordering(seed, trace) {
  const pick = generator(seed);
  const choose = items => items[pick(items.length)];
  const paired = Boolean(seed % 2);
  const length = 12 + pick(9);
  const { document, win, storage } = dom();
  const records = new Map();
  const files = new Map();
  const frames = new Map();
  const tokens = new Map();
  const windows = new Set();
  const held = [];
  const violations = new Set();
  let relayedSends = 0, acceptedSends = 0;
  let sequence = 0, lifetime = 1, current, expectedEntry, latestMint;
  let frameMint, loadingHolder;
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
    frames.set(url, { file, granted: sites(stored) });
    const call = hold('mint', file.owner, 'ok', {
      url, package: true, hash: file.hash, permissions: { network: [site] },
      decided: stored !== 'none', granted: sites(stored),
    });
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
        send: (channel, { frameUrl }) => {
          if (channel === WIDGET_CHANNEL + 'frame') this.loadFrame(frameUrl);
        },
      });
      windows.add(this);
    }
    loadURL(url) { this.webContents.mainFrame = { url }; }
    setIgnoreMouseEvents() {}
    focus() {}
    isDestroyed() { return !windows.has(this); }
    destroy() { windows.delete(this); this.emit('closed'); }
    showInactive() {
      const spec = host.specFor({ sender: this.webContents });
      this.assetId = spec.assetId;
      this.loadFrame(spec.frameUrl);
    }
    loadFrame(url) {
      this.frame = frames.get(url);
      check(this.frame?.file === this.open.file && this.assetId === this.open.file?.id,
        'P1 desktop showed a file different from the entry at open send');
    }
  }
  const host = createWidgetHost({
    BrowserWindow: WindowDouble, origin: () => origin,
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
  function desktopCall(kind, owner, apply) {
    const successor = owner !== lifetime && native()?.open.owner === lifetime ? native() : null;
    const previousFrame = successor?.frame;
    const failed = faults && pick(32) === 0;
    const answer = failed ? undefined : apply();
    if (successor) {
      check(native() === successor && successor.frame === previousFrame, 'P2 dead call changed successor window');
    }
    const outcome = failed ? 'fail' : answer?.existing ? 'existing' : answer === false ? 'absent' : 'ok';
    return hold(kind, owner, outcome, answer);
  }
  const bridge = {
    onEvent(fn) { receive = fn; return () => { receive = null; }; },
    detach(spec) {
      const owner = frames.get(spec.frameUrl)?.file.owner;
      check(owner === lifetime && current?.id === entry()?.assetId, 'P2 stale open sent for successor');
      check(spec.assetId === current?.id, 'P1 open sent for wrong file');
      check(typeof spec.token === 'string' && spec.token.length > 0 && !tokens.has(spec.token), 'P2 reused or missing open token');
      tokens.set(spec.token, owner);
      opening = { file: current, owner, token: spec.token };
      return desktopCall('open', owner, () => {
        const answer = host.detach(spec);
        if (!answer.existing) native().webContents.emit('did-finish-load');
        if (faults) pick(12); // Preserve the step draws for seeds recorded before duplicate delivery was removed.
        return answer;
      }).gate.promise;
    },
    close(address, token) {
      const window = native();
      const owner = token === undefined ? lifetime : tokens.get(token);
      const e = entry();
      const liveOwner = current && e && !e.removed && window?.open.owner === lifetime;
      const addressed = window && address === key && (token === undefined ? liveOwner : token === window.open.token);
      const call = desktopCall('close', owner, () => host.release(address, token));
      if (addressed && call.outcome === 'fail') {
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
      return desktopCall('reload', tokens.get(request.token), () => host.reload(request)).gate.promise;
    },
  };
  layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge, mint,
    onSend: () => { acceptedSends++; },
    t: name => name, now: () => win.now, timeout: null });
  document.body.append(layer.element);

  function arrive(restore = false) {
    const n = files.size + 1;
    const id = n.toString(16).padStart(8, '0') + '-0000-4000-8000-000000000000.m1w';
    const file = { id, hash: hashOf(n), owner: lifetime, known: !restore };
    files.set(id, file);
    current = file;
    frameMint = null;
    const part = { id: 'clock', label: 'Clock', assetId: id, hash: file.hash, widget: { detachable: true } };
    trace.push((restore ? 'restore' : 'version') + n);
    if (restore) {
      storage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, items: [{ ...part, hash: undefined, chatId: 'chat', x: 0, y: 0 }] }));
      layer.restore();
    } else {
      layer.arrive('chat', [part]);
    }
    expectedEntry ??= entry();
  }

  function storeDecision(value) {
    const file = current ?? [...files.values()].at(-1);
    trace.push('store ' + value);
    if (value !== 'none') records.set(file.hash, value);
    else assert.ok(!records.has(file.hash), 'model cannot erase a record');
  }

  async function read(scope) {
    trace.push(scope === undefined ? 'read all' : 'read ' + Number.parseInt(scope, 16));
    const unknown = current && !current.known && held.includes(latestMint);
    const concerned = current && (unknown || (current.known && (!scope || scope === current.hash)));
    let gets = 0;
    await reconcileAccess((method, path) => {
      gets++;
      check(method === 'GET' && path === '/widgets/grants', 'P4 unexpected grant request');
      return { grants: Array.from(records, ([hash, value]) => ({ hash, network: sites(value) })) };
    }, scope && [scope]);
    check(gets === Number(Boolean(concerned)), 'P4 unexpected GET count for ' + trace.at(-1));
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
    const targetsCurrent = !refused && window.open.owner === lifetime && window.open.token === entry()?.token;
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
    const stale = current && call.owner !== lifetime;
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
    while (held.length) {
      assert.ok(++released <= 80, 'queue did not drain');
      await release(choose(held));
    }
  }
  async function step(action) {
    count++;
    await action();
    await tick(); // All runnable promise continuations finish before the next external input.
    check(entry() === expectedEntry && entry()?.assetId === current?.id, 'P2 live entry or file changed');
    check(windows.size <= 1 && host.size() === windows.size, 'P1 host and desktop window counts differ');
  }
  const last = kind => held.findLast(call => call.kind === kind);
  try {
    arrive(pick(3) === 0);
    storeDecision(choose(['none', 'refused', 'granted']));
    // Reach waits deep in a move before shuffling the remaining inputs. The first
    // mint stays outstanding across every key handoff, even if its line was overtaken.
    const wait = choose(['mint', 'open', 'close', 'reload', 'alternating']);
    if (wait !== 'mint') {
      await step(detach);
      await step(() => release(last('mint')));
      if (wait === 'alternating') {
        await step(() => desktopEvent('attach'));
        await step(detach);
      } else if (wait === 'close' || wait === 'reload') {
        await step(() => release(last('open')));
        if (wait === 'close') await step(() => arrive());
        else {
          await step(() => storeDecision(decision(current) === 'granted' ? 'refused' : 'granted'));
          await step(() => read(current.hash));
        }
        await step(() => release(last('mint')));
      }
    }
    if (paired) {
      assert.ok(held.some(call => call.owner === lifetime), 'handoff needs an outstanding predecessor answer');
      await step(closeApp);
      lifetime++;
      await step(() => arrive());
    }
    faults = true;
    while (count < length) {
      const actions = [() => read(), () => read(choose([current?.hash ?? hashOf(1), hashOf(0)])),
        () => storeDecision(choose(records.has((current ?? [...files.values()].at(-1)).hash)
          ? ['refused', 'granted'] : ['none', 'refused', 'granted']))];
      if (current) {
        actions.push(() => arrive());
        if (entry()?.node) actions.push(detach, detach);
        if (entry()?.iframe) actions.push(ready);
        if (count >= length / 2) actions.push(closeApp);
      }
      if (native()) actions.push(() => desktopEvent('attach'), () => desktopEvent('close'));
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
    await read();
    await tick();
    await drain();
    const e = entry(), window = native();
    check(e === expectedEntry && e?.assetId === current?.id, 'P2 final entry or file changed');
    const refused = Boolean(window?.refusedClose);
    if (refused) {
      check(e?.token !== window.open.token, 'P1 app still owns a refused window');
      host.message({ sender: window.webContents }, 'send', ['refused window probe']);
      await tick();
      check(relayedSends === 1, 'fixture did not deliver the refused window event');
      check(acceptedSends === 0, 'P1 app accepted a message from a refused window');
    }
    check(windows.size === host.size() && windows.size === Number(Boolean(e?.detached)),
      'P1 missing or orphan desktop window');
    if (e?.detached && current) {
      check(window?.open.token === e.token && window?.frame?.file === current && window?.assetId === current.id,
        'P1 detached window has wrong token or file');
      check(JSON.stringify(window?.frame?.granted) === JSON.stringify(sites(decision(current))) &&
        JSON.stringify(window?.frame?.granted) === JSON.stringify(e.minted), 'P1 detached window has wrong sites');
    }
    if (current && !e?.detached && frameMint?.outcome === 'fail') {
      const message = e?.node?.querySelector('[data-widget-state="failed"]');
      check(e?.state === 'failed' && layer.element.contains(message) && message?.textContent === 'widgetFailed' &&
        byAction(e.node, 'close') && !e.iframe && !e.node.querySelector('iframe') && !e.node.querySelector('[data-widget-access]'),
        'P3 failed frame mint did not leave a closable failure without a frame or strip');
    } else if (current) {
      const stored = decision(current);
      check(e?.hash === current.hash && e?.access?.hash === current.hash && e?.access?.decided === (stored !== 'none') &&
        JSON.stringify(e?.access?.granted) === JSON.stringify(sites(stored)), 'P3 live package decision differs from store');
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
  }
}

function integer(name, fallback, min, max) {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  assert.ok(/^\d+$/.test(raw) && Number.isSafeInteger(n) && n >= min && n <= max, 'invalid ' + name);
  return n;
}

test('seeded widget queue orderings', async t => {
  const base = integer('QUEUE_BASE', 740006, 0, 0xffffffff);
  const orders = integer('QUEUE_ORDERS', 2000, 1, 0x7fffffff); // Per cohort.
  const replay = integer('QUEUE_SEED', undefined, 0, 0xffffffff);
  const total = replay === undefined ? orders * 2 : 1;
  let failed = 0;
  for (let i = 0; i < total; i++) {
    const seed = replay ?? ((base + i) >>> 0);
    const trace = [];
    try { await ordering(seed, trace); }
    catch (error) {
      failed++;
      t.diagnostic('QUEUE_SEED=' + seed + ' | ' + trace.join(' > ') + ' | ' + error.message);
    }
  }
  t.diagnostic('base ' + base + ', passed ' + (total - failed) + '/' + total);
  assert.equal(failed, 0, 'failing orderings');
});

/*
 * F6 first-run seeds, replayed individually and sorted by test-model error.
 *
 * P3 required a permission strip after the in-app frame mint failed. All 12 showed
 * a closable failure with no iframe. A new version or desktop attach needs its own mint.
 * 17040907, 17040939, 17042090, 17042546, 17043395, 20262321, 20263019, 20263258,
 * 20263511, 20264347, 20264871, 20264974.
 *
 * P1 counted a window whose correctly addressed close the desktop refused. All 13
 * closes used that window's own token. The host still relayed its message and the app ignored it.
 * 741234, 742018, 742398, 17042759, 20261440, 20261628, 20262114, 20262380,
 * 20262508, 20263082, 20264416, 20264723, 20264924.
 *
 * P1 saw an orphan after the bridge delivered one open twice. In all 16 seeds the
 * host opened a window on the first delivery and returned existing on the duplicate.
 * 740271, 740945, 741356, 741471, 742067, 742997, 743533, 17042244, 17042905,
 * 17043085, 17043591, 17043742, 20262739, 20264479, 20264759, 20264781.
 *
 * Remaining product failures, reproduced with QUEUE_SEED. P1 breaks when updateDesktop
 * asks to retire the old window but its token still authorizes events for the newer file
 * (gui/app/widget-windows.mjs:672, :718). All 12 closes addressed the old window by its
 * own token. "desktop refused" marks the send, "closeN fail" the later rejection delivery.
 * In 17043378 and 27186102 the newer asset makes the catch return at :686 before the event.
 *
 * A close at :720 deletes the live entry at :563. P2 and any later P3/P4 failures follow
 * that deletion. An attach at :723 queues work on the live entry. In 16180604 fallback
 * at :687 has already reattached it when that work reaches :724. In 16180824 the queued
 * work reattaches v5 at :726 and closes its newly opened window at :727.
 *
 * 740202 | P1, P2 | old v2 closed live v4.
 *   restore1 > store none > detach > mint1 ok > version2 > mint2 ok > store granted > detach > mint3 ok
 *   > version3 > open4 ok > mint5 ok > desktop refused close6 by own token > version4 > desktop close
 *   > close6 fail > version5 > version6 > mint7 ok > drain > mint8 ok > read all > ready
 *
 * 17042060 | P1, P2 | old v1 closed live v3.
 *   version1 > store none > mint1 ok > read 1 > store granted > store granted > store refused > store refused
 *   > detach > mint2 ok > read all > version2 > open3 ok > version3 > mint5 ok
 *   > desktop refused close6 by own token > read 0 > desktop close > close6 fail > version4 > drain > mint4 ok
 *   > mint7 ok > read all > ready
 *
 * 17043378 | P1, P2 | old v1 closed live v3 after the refusal answer.
 *   restore1 > store refused > detach > mint2 ok > open3 ok > mint1 ok > read 1 > store refused > version2
 *   > mint4 ok > desktop refused close5 by own token > read 0 > version3 > read all > close5 fail
 *   > desktop close > mint6 ok > version4 > drain > mint7 ok > read all > ready
 *
 * 17043760 | P1, P2, P4, P3 | old v1 closed live v5.
 *   version1 > store refused > detach > mint2 ok > open3 ok > store granted > read 1 > mint4 ok > reload5 ok
 *   > mint1 fail > version2 > version3 > version4 > version5 > mint9 ok > desktop refused close10 by own token
 *   > desktop close > read 0 > mint8 ok > read all > drain > mint7 ok > close10 fail > mint6 ok > read all
 *
 * 20262710 | P1, P2, P4 | old v1 closed live v2.
 *   version1 > store refused > detach > mint2 ok > open3 ok > mint1 ok > version2 > mint4 ok
 *   > desktop refused close5 by own token > desktop close > close5 fail > store refused > read 2 > app close
 *   > read 0 > read 0 > store granted > read 1 > drain > read all
 *
 * 31416467 | P1, P2, P4, P3 | old v2 closed live v3.
 *   restore1 > store refused > app close > version2 > detach > read 2 > detach > mint3 ok > mint1 ok > detach
 *   > read all > version3 > mint2 ok > open4 ok > read all > mint5 ok > desktop refused close6 by own token
 *   > read 3 > read all > desktop close > close6 fail > read 0 > drain > read all
 *
 * 27185748 | P1, P2 | old v2 closed live v3.
 *   version1 > store granted > store refused > detach > read all > version2 > mint1 ok > read all > mint2 ok
 *   > mint3 ok > open4 ok > read all > version3 > mint5 ok > desktop refused close6 by own token
 *   > desktop close > app close > store none > drain > close6 fail > read all
 *
 * 27186102 | P1, P2 | old v2 closed live v4 after the refusal answer.
 *   restore1 > store refused > detach > mint2 ok > open3 ok > version2 > mint4 ok > mint1 ok > store none
 *   > close5 ok > version3 > open6 ok > read 3 > mint7 ok > desktop refused close8 by own token > version4
 *   > close8 fail > desktop close > app close > drain > mint9 ok > read all
 *
 * 16180604 | P1 | old v1 queued an attach on v3, redundant after fallback.
 *   version1 > store refused > detach > mint2 ok > open3 ok > store granted > read 1 > mint4 ok > version2
 *   > version3 > store granted > reload5 ok > mint6 ok > desktop refused close7 by own token > desktop attach
 *   > close7 fail > close8 absent > version4 > mint1 ok > mint10 ok > app close > store refused > mint9 ok
 *   > drain > read all
 *
 * 16180824 | P1 | old v1 queued an attach on v5, then closed its replacement window.
 *   version1 > store granted > detach > mint2 ok > detach > read all > version2 > open3 ok > mint4 ok
 *   > desktop refused close5 by own token > read all > version3 > version4 > mint1 ok > version5
 *   > desktop attach > drain > close5 fail > mint6 ok > close7 absent > open8 ok > close9 ok > mint10 ok
 *   > read all > ready
 *
 * 16182600 | P1, P2, P4, P3 | old v2 closed live v3.
 *   version1 > store none > detach > mint2 ok > desktop attach > detach > store refused > read all > version2
 *   > read 0 > open3 ok > detach > mint1 ok > mint4 ok > open5 ok > version3 > read 0 > mint6 ok
 *   > desktop refused close7 by own token > desktop close > read 0 > drain > close7 fail > read all
 *
 * 16182864 | P1, P2, P4, P3 | old v2 closed live v3.
 *   version1 > store refused > detach > mint2 ok > open3 ok > version2 > mint4 ok > store granted > read 2
 *   > read 2 > read 0 > mint1 ok > close5 ok > read all > open6 ok > read 0 > mint7 ok > version3 > reload8 ok
 *   > mint9 ok > desktop refused close10 by own token > desktop close > drain > close10 fail > read all
 */
