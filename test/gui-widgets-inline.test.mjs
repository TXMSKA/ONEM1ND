import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { createThread, postMessage } from '../gui/app/chats.mjs';
import { messageParts } from '../gui/app/chat-media.mjs';
import { text } from '../gui/app/i18n.mjs';
import {
  FROM_WIDGET, READY_TIMEOUT_MS, TO_WIDGET, connectWidget, createWidgetFrame, disposeWidgets, inlineWidget, mintFrame, parkWidgets, restoreWidgets, sentFromWidget,
} from '../gui/app/widgets.mjs';
import { reconcileAccess } from '../gui/app/widget-access.mjs';

const NAME = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.html';
const OTHER = '1c2f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a91.html';
const ORIGIN = 'http://app.test';
const ADDRESS = (n) => `${ORIGIN}/widget-frame/${String(n).padStart(64, '0')}`;
const t = (key, values) => text('en', key, values);
const tick = () => new Promise((resolve) => setImmediate(resolve));

// A hand-written page: nodes that know their parent (so a removed frame is really out of the page), a window that records its
// listeners and timers, and a document whose focus the test sets. `canMove` is whether the page has Node.moveBefore.
function dom({ canMove = true } = {}) {
  const win = { listeners: { message: [] }, timers: [], next: 1, vars: { '--bg': '#191c19', '--panel': '#222522', '--font': '"Atkinson Hyperlegible", sans-serif' }, observers: [] };
  const document = { focused: true, activeElement: null, defaultView: win, hasFocus() { return this.focused; } };
  class Node {
    constructor(tag, value = '') {
      this.tagName = tag.toUpperCase(); this.attributes = {}; this.children = []; this.listeners = {}; this.style = {}; this.own = value; this.className = ''; this.parentNode = null; this.ownerDocument = document;
      if (tag === 'iframe') { this.posted = []; this.contentWindow = { postMessage: (message, target) => this.posted.push({ message, target }) }; }
    }
    get isConnected() { let node = this; while (node.parentNode) node = node.parentNode; return node.isRoot === true; }
    get moveBefore() { return canMove ? (kid) => { this.moves = (this.moves ?? 0) + 1; this.append(kid); } : undefined; }
    setAttribute(name, value) { this.attributes[name] = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    append(...kids) {
      for (const kid of kids) {
        const node = typeof kid === 'object' ? kid : new Node('#text', String(kid));
        node.remove?.();
        node.parentNode = this;
        this.children.push(node);
      }
    }
    remove() { if (!this.parentNode) return; this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
    removeEventListener(type, handler) { this.listeners[type] = (this.listeners[type] ?? []).filter((item) => item !== handler); }
    fire(type, event = {}) { for (const handler of this.listeners[type] ?? []) handler(event); }
    get textContent() { return this.own + this.children.map((child) => child.textContent).join(''); }
    set textContent(value) { for (const child of this.children) child.parentNode = null; this.children = []; this.own = String(value); }
  }
  Object.assign(document, {
    createElement: (tag) => new Node(tag), createElementNS: (_space, tag) => new Node(tag), createTextNode: (value) => new Node('#text', String(value)),
    body: new Node('body'), documentElement: new Node('html'),
  });
  document.body.isRoot = true;
  Object.assign(win, {
    document,
    addEventListener: (type, handler) => win.listeners[type].push(handler),
    removeEventListener: (type, handler) => { win.listeners[type] = win.listeners[type].filter((item) => item !== handler); },
    setTimeout: (fn, ms) => { const id = win.next++; win.timers.push({ id, fn, ms }); return id; },
    clearTimeout: (id) => { win.timers = win.timers.filter((timer) => timer.id !== id); },
    getComputedStyle: () => ({ getPropertyValue: (name) => win.vars[name] ?? '' }),
    MutationObserver: class { constructor(callback) { this.callback = callback; win.observers.push(this); } observe() {} disconnect() { this.gone = true; } },
    // What a widget does: a message from `source` to the page.
    emit: (source, data) => { for (const handler of [...win.listeners.message]) handler({ source, data }); },
    runTimers: () => { const due = win.timers; win.timers = []; for (const timer of due) timer.fn(); },
  });
  return { win, document, Node };
}

const all = (root) => [root, ...root.children.flatMap(all)];
const has = (root, test) => all(root).some(test);

// ---- message parts

test('a message returns its inline widgets with their options, its floating ones apart, and the widget an answer came from', () => {
  const inline = { id: 'chooser', display: 'inline', width: null, height: 200, detachable: false, chrome: 'default', controls: [], barWidth: null, barHeight: null };
  const floating = { ...inline, id: 'player', display: 'floating', width: 420, height: 300 };
  const parts = messageParts([
    { kind: 'widget', path: NAME, label: ' Chooser ', widget: inline },
    { kind: 'widget', path: OTHER, label: 'Player', widget: floating },
    { kind: 'widget', path: NAME, label: 'Again', widget: inline },
    { kind: 'widget', path: 'chooser.html', label: 'No', widget: inline },
    { kind: 'widget', path: NAME.replace('.html', '.png'), label: 'No', widget: inline },
    { kind: 'widget', path: OTHER, label: 'No', widget: { ...inline, id: 'Bad Id' } },
    { kind: 'widget', path: OTHER, label: 'No' },
    { kind: 'widget-answer', path: NAME },
    { kind: 'widget-answer', path: 'x.html' },
  ]);
  assert.deepEqual(parts.widgets, [{ assetId: NAME, label: 'Chooser', id: 'chooser', height: 200, widget: inline }]);
  assert.deepEqual(parts.floating.map((item) => [item.assetId, item.id]), [[OTHER, 'player']]);
  assert.deepEqual(parts.answer, { assetId: NAME });
  assert.deepEqual(messageParts([{ kind: 'widget-answer', path: OTHER }, { kind: 'widget-answer', path: NAME }]).answer, { assetId: OTHER });
  assert.deepEqual(messageParts([]).widgets, []);
  assert.equal(messageParts(null).answer, null);
});

// ---- the frame address and the frame

function fakeApi(data, calls = []) {
  const api = createApi({
    location: { origin: ORIGIN, pathname: '/', search: '', hash: '#session=token-1' },
    history: { state: null, replaceState() {} },
    fetch: async (url, init) => {
      calls.push({ url, init });
      return { status: 200, ok: true, headers: { get: () => null }, text: async () => JSON.stringify({ contract: 'hivem1nd-gui-v3', meta: { requestId: 'r1', readAt: '2026-11-17T10:00:00.000Z', eventCursor: 0, sync: 'local' }, data }) };
    },
  });
  return api;
}

test('the frame address is minted through the chat and must be a frame address of this origin', async () => {
  const calls = [];
  const address = `/widget-frame/${'ab'.repeat(32)}`;
  const minted = await mintFrame(fakeApi({ url: address }, calls), 'chat-1', NAME);
  assert.deepEqual(minted, { url: `${ORIGIN}${address}`, package: false, hash: null, permissions: { network: [], networkReason: null }, granted: [], decided: false });
  const packageAddress = `/widget-frame/${'cd'.repeat(32)}/index.html`;
  assert.deepEqual(await mintFrame(fakeApi({ url: packageAddress, package: true, permissions: { network: ['https://a.example'] }, granted: [] }), 'chat-1', NAME), { url: `${ORIGIN}${packageAddress}`, package: true, hash: null, permissions: { network: ['https://a.example'], networkReason: null }, granted: [], decided: false });
  await assert.rejects(mintFrame(fakeApi({ url: packageAddress }), 'chat-1', NAME), { code: 'invalid_frame' }, 'a package address is a package answer');
  assert.equal(calls[0].url, `${ORIGIN}/api/v1/chats/chat-1/widgets/${NAME}/frame`);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer token-1');
  for (const bad of ['https://evil.example/widget-frame/' + 'ab'.repeat(32), '/widget-frame/short', '/api/v1/chats', `//evil.example${address}`, 7, null]) {
    await assert.rejects(mintFrame(fakeApi({ url: bad }), 'chat-1', NAME), { code: 'invalid_frame' }, String(bad));
  }
});

test('the frame has exactly the plan attributes, a transparent background and no border', () => {
  const { document } = dom();
  const frame = createWidgetFrame(document, { url: ADDRESS(1), title: 'Chooser' });
  assert.deepEqual(frame.attributes, { src: ADDRESS(1), sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', allow: '', title: 'Chooser' });
  assert.equal(frame.style.border, '0');
  assert.equal(frame.style.background, 'transparent');
  assert.equal(frame.attributes.sandbox.includes('allow-same-origin'), false);
});

// ---- the channel

function channel(options = {}) {
  const world = dom(options);
  const frame = createWidgetFrame(world.document, { url: ADDRESS(1), title: 'Chooser' });
  world.document.body.append(frame);
  const log = [];
  let clock = 0;
  const handlers = {
    now: () => clock,
    config: () => ({ display: 'inline', language: 'es' }),
    ...Object.fromEntries(['ready', 'size', 'send', 'bar', 'controls', 'minimize', 'restore', 'detach', 'attach', 'close', 'drag', 'controlState', 'failed'].map((name) => [name, (value) => log.push([name, value])])),
  };
  const connection = connectWidget(world.win, frame, handlers);
  const from = (data, source = frame.contentWindow) => world.win.emit(source, { onem1nd: 1, ...data });
  return { ...world, frame, log, connection, from, at: (ms) => { clock = ms; } };
}

test('the channel takes only messages from its own frame, shaped as the plan says and of a known type', () => {
  const { win, frame, log, from } = channel();
  from({ type: 'ready' }, { postMessage() {} });
  from({ type: 'ready' }, null);
  from({ type: 'evil' });
  from({ type: 'init' });
  from({ type: 'look' });
  from({ type: 7 });
  win.emit(frame.contentWindow, { type: 'ready' });
  win.emit(frame.contentWindow, { onem1nd: 2, type: 'ready' });
  win.emit(frame.contentWindow, 'ready');
  win.emit(frame.contentWindow, null);
  assert.deepEqual(log, []);
  from({ type: 'ready' });
  assert.deepEqual(log, [['ready', undefined]]);
  assert.equal(FROM_WIDGET.length, 14);
  assert.ok(FROM_WIDGET.includes('escape'));
});

test('a frame that was taken out of the page has no window and nothing it posts is taken', () => {
  const { frame, win, log } = channel();
  frame.contentWindow = null;
  win.emit(null, { onem1nd: 1, type: 'ready' });
  win.emit(undefined, { onem1nd: 1, type: 'close' });
  assert.deepEqual(log, []);
});

test('init goes after load with the look, the display, the state, detached and the language, and look follows a change', () => {
  const { win, frame, from, connection } = channel();
  assert.equal(frame.posted.length, 0);
  frame.fire('load');
  assert.deepEqual(frame.posted, [{ target: '*', message: { onem1nd: 1, type: 'init', look: { bg: '#191c19', panel: '#222522', font: '"Atkinson Hyperlegible", sans-serif' }, display: 'inline', state: 'expanded', detached: false, language: 'es' } }]);
  win.observers[0].callback();
  assert.equal(frame.posted.length, 1, 'an unchanged look is not sent again');
  win.vars['--bg'] = '#ffffff';
  win.vars['--accent-soft'] = 'rgba(1, 2, 3, 0.1)';
  win.observers[0].callback();
  assert.deepEqual(frame.posted[1], { target: '*', message: { onem1nd: 1, type: 'look', look: { bg: '#ffffff', panel: '#222522', 'accent-soft': 'rgba(1, 2, 3, 0.1)', font: '"Atkinson Hyperlegible", sans-serif' } } });
  assert.equal(connection.post({ type: 'state', state: 'minimized', detached: false }), true);
  assert.equal(frame.posted[2].message.type, 'state');
  from({ type: 'ready' });
  assert.equal(frame.posted.length, 3, 'init is not sent twice once load sent it');
});

test('a widget that says ready before load still gets its init', () => {
  const { frame, from } = channel();
  from({ type: 'ready' });
  assert.equal(frame.posted[0].message.type, 'init');
});

test('the size a widget reports is kept between 60 and 800 for an inline widget', () => {
  const { from, log } = channel();
  for (const height of [10, 59.2, 60, 300.4, 800, 5000, -5, '300', 'tall', NaN, Infinity, null, undefined]) from({ type: 'size', height });
  assert.deepEqual(log.map(([, value]) => value), [60, 60, 60, 301, 800, 800]);
});

test('the other messages a widget sends reach the handlers of the window, checked and cut to size', () => {
  const { from, log } = channel();
  from({ type: 'bar', text: 'x'.repeat(80) });
  from({ type: 'bar', text: 4 });
  from({ type: 'controls', minimize: true, close: true });
  from({ type: 'controls', minimize: 'yes', detach: true });
  for (const type of ['minimize', 'restore', 'detach', 'attach', 'close']) from({ type });
  from({ type: 'drag', phase: 'start', screenX: 10, screenY: 20 });
  from({ type: 'drag', phase: 'move', screenX: '10', screenY: 20 });
  from({ type: 'drag', phase: 'fly', screenX: 10, screenY: 20 });
  from({ type: 'control-state', id: 'play', selected: true, text: 'y'.repeat(40) });
  from({ type: 'control-state', id: 'Not Valid', selected: true });
  assert.deepEqual(log, [
    ['bar', 'x'.repeat(60)],
    ['controls', { minimize: true, close: true, detach: false }],
    ['controls', { minimize: false, close: false, detach: true }],
    ['minimize', undefined], ['restore', undefined], ['detach', undefined], ['attach', undefined], ['close', undefined],
    ['drag', { phase: 'start', screenX: 10, screenY: 20 }],
    ['controlState', { id: 'play', selected: true, text: 'y'.repeat(24) }],
  ]);
});

test('a send needs a page with focus and this frame as its active element', () => {
  const { document, frame, from, log } = channel();
  document.focused = false;
  document.activeElement = frame;
  from({ type: 'send', text: 'one' });
  document.focused = true;
  document.activeElement = null;
  from({ type: 'send', text: 'one' });
  document.activeElement = document.body;
  from({ type: 'send', text: 'one' });
  assert.deepEqual(log, []);
  document.activeElement = frame;
  from({ type: 'send', text: '  one  ' });
  assert.deepEqual(log, [['send', 'one']]);
});

test('a send is one to 2000 characters after trimming, and anything else is dropped', () => {
  const { document, frame, from, log, at } = channel();
  document.activeElement = frame;
  const tries = ['', '   ', '\n\t', 'x'.repeat(2001), `  ${'x'.repeat(2001)}  `, 12, null, undefined, {}, ['a']];
  for (const [index, value] of tries.entries()) { at(index * 5000); from({ type: 'send', text: value }); }
  assert.deepEqual(log, []);
  at(100_000);
  from({ type: 'send', text: 'x'.repeat(2000) });
  at(110_000);
  from({ type: 'send', text: `  ${'y'.repeat(2000)}  ` });
  at(120_000);
  from({ type: 'send', text: 'z' });
  assert.deepEqual(log.map(([, value]) => value.length), [2000, 2000, 1]);
});

test('a widget may send one answer a second and twenty a minute', () => {
  const { document, frame, from, log, at } = channel();
  document.activeElement = frame;
  at(0); from({ type: 'send', text: 'a' });
  at(500); from({ type: 'send', text: 'b' });
  at(999); from({ type: 'send', text: 'c' });
  assert.deepEqual(log.map(([, value]) => value), ['a']);
  at(1000); from({ type: 'send', text: 'd' });
  assert.deepEqual(log.map(([, value]) => value), ['a', 'd']);
  log.length = 0;
  for (let index = 2; index < 20; index += 1) { at(index * 1000); from({ type: 'send', text: `m${index}` }); }
  assert.equal(log.length, 18, 'twenty in all within the minute');
  at(20_000); from({ type: 'send', text: 'too many' });
  at(59_999); from({ type: 'send', text: 'still too many' });
  assert.equal(log.length, 18);
  at(60_000); from({ type: 'send', text: 'a minute later' });
  assert.equal(log.at(-1)[1], 'a minute later');
  assert.equal(log.length, 19);
});

test('the rate limit is kept for each widget', () => {
  const first = channel();
  const second = channel();
  first.document.activeElement = first.frame;
  second.document.activeElement = second.frame;
  first.from({ type: 'send', text: 'one' });
  second.from({ type: 'send', text: 'two' });
  assert.equal(first.log.length, 1);
  assert.equal(second.log.length, 1);
});

test('a widget that does not say ready in 8 seconds, or whose frame fails to load, has failed', () => {
  const late = channel();
  assert.equal(late.win.timers[0].ms, READY_TIMEOUT_MS);
  assert.equal(READY_TIMEOUT_MS, 8000);
  late.win.runTimers();
  assert.deepEqual(late.log, [['failed', 'timeout']]);
  const fine = channel();
  fine.from({ type: 'ready' });
  assert.equal(fine.win.timers.length, 0, 'ready stops the timer');
  fine.win.runTimers();
  assert.deepEqual(fine.log, [['ready', undefined]]);
  const broken = channel();
  broken.frame.fire('error');
  broken.frame.fire('error');
  assert.deepEqual(broken.log, [['failed', 'error']]);
});

test('a disposed channel listens to nothing, sends nothing and has stopped its timer and its look watch', () => {
  const { win, frame, connection, from, log } = channel();
  connection.dispose();
  from({ type: 'ready' });
  assert.deepEqual(log, []);
  assert.equal(win.listeners.message.length, 0);
  assert.equal(win.timers.length, 0);
  assert.equal(win.observers[0].gone, true);
  assert.equal(connection.post({ type: 'state' }), false);
  assert.equal(frame.listeners.load.length, 0);
});

// ---- the box a message shows

function inline({ canMove = true, mint = null, entries = new Map(), part = null, api = {}, readOnly = false } = {}) {
  const world = dom({ canMove });
  const sent = [];
  const minted = [];
  const host = {
    window: world.win, api, readOnly, chatId: 'chat-1', entries, pass: 1, t, language: 'en', onSend: (body, item) => sent.push([body, item.assetId]),
    mint: mint ?? (async (_api, chatId, assetId) => { minted.push([chatId, assetId]); return ADDRESS(minted.length); }),
  };
  const message = { id: 'm1', fromId: 'project:shop:designer', body: 'Three options.' };
  const item = messageParts([part ?? { kind: 'widget', path: NAME, label: 'Checkout options', widget: { id: 'options', display: 'inline', width: null, height: 200, detachable: false, chrome: 'default', controls: [], barWidth: null, barHeight: null } }]).widgets[0];
  const root = new world.Node('div');
  root.isRoot = true;
  // One draw of the chat, as renderShell does it: the box is built off the page, the frames are parked, the page is swapped and the frames are put back.
  const draw = (pass = host.pass, { show = true } = {}) => {
    host.pass = pass;
    const shell = new world.Node('div');
    const article = new world.Node('article');
    shell.append(article);
    const box = show ? inlineWidget(world.document, host, message, item) : null;
    if (box) article.append(box);
    parkWidgets(world.document, [host.entries]);
    for (const old of [...root.children]) old.remove();
    root.append(shell);
    restoreWidgets([host.entries], pass);
    return box;
  };
  return { ...world, host, sent, minted, message, item, root, draw };
}

const frameOf = (box) => all(box).find((node) => node.tagName === 'IFRAME') ?? null;
const placeholderOf = (box) => all(box).find((node) => node.className === 'w-load') ?? null;
const failureOf = (box) => all(box).find((node) => node.className === 'w-fail') ?? null;

test('an inline widget shows the loading placeholder, then the frame when the widget says ready', async () => {
  const { draw, minted, win, host } = inline();
  const box = draw();
  assert.equal(box.className, 'w-inline');
  assert.equal(box.getAttribute('data-widget-state'), 'loading');
  assert.match(placeholderOf(box).textContent, /Loading the widget/);
  assert.equal(placeholderOf(box).children.filter((node) => node.tagName === 'I').length, 3);
  assert.equal(frameOf(box), null, 'no frame before its address is minted');
  await tick();
  assert.deepEqual(minted, [['chat-1', NAME]]);
  const frame = frameOf(box);
  assert.ok(frame && frame.isConnected, 'the frame is mounted while it loads');
  assert.deepEqual(frame.attributes, { src: ADDRESS(1), sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', allow: '', title: 'Checkout options' });
  assert.equal(frame.style.height, '200px');
  assert.equal(frame.parentNode.style.visibility, 'hidden', 'hidden while it loads');
  assert.ok(placeholderOf(box), 'the placeholder stays until ready');
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'size', height: 340 });
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(box.getAttribute('data-widget-state'), 'ready');
  assert.equal(placeholderOf(box), null);
  assert.equal(frameOf(box), frame, 'the same frame');
  assert.equal(frame.parentNode.style.visibility, '');
  assert.equal(frame.style.height, '340px');
  assert.equal(host.entries.size, 1);
});

test('a widget that never says ready fails after 8 seconds with the one line and no frame', async () => {
  const { draw, win } = inline();
  const box = draw();
  await tick();
  assert.equal(win.timers[0].ms, 8000);
  const frame = frameOf(box);
  win.runTimers();
  assert.equal(box.getAttribute('data-widget-state'), 'failed');
  assert.equal(failureOf(box).textContent, 'This widget could not be shown.');
  assert.equal(placeholderOf(box), null);
  assert.equal(frameOf(box), null);
  assert.equal(frame.isConnected, false);
  assert.equal(win.listeners.message.length, 0);
  assert.equal(all(failureOf(box)).some((node) => node.tagName === 'SVG'), true, 'the alert icon');
});

test('a refused frame address, a failed mint and a frame that cannot load all end in the failed line', async () => {
  const refused = inline({ mint: async () => { throw Object.assign(new Error('refused'), { code: 'invalid_frame' }); } });
  const refusedBox = refused.draw();
  await tick();
  assert.equal(refusedBox.getAttribute('data-widget-state'), 'failed');
  assert.ok(failureOf(refusedBox));
  const missing = inline({ mint: async () => { throw Object.assign(new Error('gone'), { status: 404 }); } });
  const missingBox = missing.draw();
  await tick();
  assert.ok(failureOf(missingBox));
  const broken = inline();
  const brokenBox = broken.draw();
  await tick();
  frameOf(brokenBox).fire('error');
  assert.ok(failureOf(brokenBox));
  assert.equal(frameOf(brokenBox), null);
});

test('a widget answer goes to the chat as the text the widget sent, from the widget that sent it', async () => {
  const { draw, sent, document, win } = inline();
  const box = draw();
  await tick();
  const frame = frameOf(box);
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'ready' });
  document.activeElement = frame;
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'send', text: ' Option B, Two columns ' });
  assert.deepEqual(sent, [['Option B, Two columns', NAME]]);
});

test('the same frame survives a redraw of the chat, in place and with no new address', async () => {
  const { draw, minted, win, host, root } = inline();
  const first = draw();
  await tick();
  const frame = frameOf(first);
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'ready' });
  const second = draw(2);
  assert.notEqual(second, first, 'the box is drawn again');
  assert.equal(frameOf(second), frame, 'the frame is the same element');
  assert.equal(frame.isConnected, true);
  assert.equal(frame.parentNode.parentNode, second);
  assert.equal(second.getAttribute('data-widget-state'), 'ready');
  assert.equal(placeholderOf(second), null);
  assert.equal(minted.length, 1, 'no second address was minted');
  assert.equal(host.entries.size, 1);
  const third = draw(3);
  assert.equal(frameOf(third), frame);
  assert.equal(frame.isConnected, true);
  assert.equal(win.listeners.message.length, 1, 'one channel for the widget');
  assert.equal(root.children.length, 1);
});

test('a frame still loading survives a redraw too', async () => {
  const { draw, minted, win } = inline();
  draw();
  draw(2);
  await tick();
  const box = draw(3);
  assert.equal(minted.length, 1);
  const frame = frameOf(box);
  assert.ok(frame.isConnected);
  const again = draw(4);
  assert.equal(frameOf(again), frame);
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(again.getAttribute('data-widget-state'), 'ready');
});

test('where frames cannot be moved, a redraw loads the widget again from a new address', async () => {
  const { draw, minted, win } = inline({ canMove: false });
  const first = draw();
  await tick();
  const frame = frameOf(first);
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'ready' });
  const second = draw(2);
  assert.equal(second.getAttribute('data-widget-state'), 'loading');
  await tick();
  assert.equal(minted.length, 2);
  const next = frameOf(second);
  assert.notEqual(next, frame);
  assert.equal(next.attributes.src, ADDRESS(2));
  assert.ok(next.isConnected);
  assert.equal(win.listeners.message.length, 1, 'the old channel is gone');
  win.emit(next.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(second.getAttribute('data-widget-state'), 'ready');
});

test('a message that leaves the view lets its frame go', async () => {
  const { draw, win, host } = inline();
  const box = draw();
  await tick();
  const frame = frameOf(box);
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'ready' });
  draw(2, { show: false });
  assert.equal(host.entries.size, 0);
  assert.equal(frame.isConnected, false);
  assert.equal(win.listeners.message.length, 0);
  assert.equal(win.timers.length, 0);
});

test('a frame that was minted after the message left the view is not kept', async () => {
  const { draw, win, host } = inline();
  draw();
  draw(2, { show: false });
  await tick();
  assert.equal(host.entries.size, 0);
  assert.equal(win.listeners.message.length, 0);
});

// ---- what the person's message shows and what it posts

test('a message sent from a widget carries the line "Sent from the widget" with the reply icon', () => {
  const { document } = dom();
  const line = sentFromWidget(document, t);
  assert.equal(line.className, 'w-from');
  assert.equal(line.textContent, 'Sent from the widget');
  const icon = line.children.find((node) => node.tagName === 'SVG');
  assert.equal(icon.children[0].attributes.d, 'M10 8 5 12l5 4M5 12h10a4 4 0 0 1 4 4v2');
  assert.equal(text('es', 'widgetFromWidget'), 'Enviado desde el widget');
  assert.equal(messageParts([{ kind: 'widget-answer', path: NAME }]).answer.assetId, NAME);
});

test('the strings of the chat exist in English and Spanish', () => {
  const copy = {
    widgetLoading: ['Loading the widget', 'Cargando el widget'],
    widgetFailed: ['This widget could not be shown.', 'No se pudo mostrar este widget.'],
    widgetFromWidget: ['Sent from the widget', 'Enviado desde el widget'],
    widgetMinimize: ['Minimize', 'Minimizar'], widgetRestore: ['Restore', 'Restaurar'], widgetDetach: ['Detach', 'Desmontar'],
    widgetAttach: ['Attach', 'Montar'], widgetClose: ['Close', 'Cerrar'],
    widgetDetachDesktop: ['Detach to the desktop', 'Desmontar al escritorio'], widgetAttachApp: ['Attach to ONEM1ND', 'Montar en ONEM1ND'],
  };
  for (const [key, [english, spanish]] of Object.entries(copy)) {
    assert.equal(text('en', key), english);
    assert.equal(text('es', key), spanish);
  }
});

test('an answer posts the widget-answer part with the text, in the widget chat, unchanged', async () => {
  const calls = [];
  const api = createApi({
    location: { origin: ORIGIN, pathname: '/', search: '', hash: '#session=token-1' },
    history: { state: null, replaceState() {} },
    fetch: async (url, init) => {
      calls.push({ url, init });
      const body = JSON.parse(init.body);
      return { status: 201, ok: true, headers: { get: () => null }, text: async () => JSON.stringify({ contract: 'hivem1nd-gui-v3', meta: { requestId: 'r1', readAt: '2026-11-17T10:00:00.000Z', eventCursor: 0, sync: 'local' }, data: { message: { id: 'm2', channel: 'message', body: body.body, fromId: 'root:master', authorId: 'root:master', attachments: body.attachments }, notifications: [] } }) };
    },
  });
  const thread = createThread({ id: 'chat-1' });
  thread.composer = 'a draft';
  await postMessage(api, thread, { body: 'Option B, Two columns', attachments: [{ kind: 'widget-answer', path: NAME }] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${ORIGIN}/api/v1/chats/chat-1/messages`);
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.body, 'Option B, Two columns');
  assert.deepEqual(body.attachments, [{ kind: 'widget-answer', path: NAME }]);
  assert.deepEqual(thread.messages.map((message) => message.id), ['m2']);
  const parts = messageParts(thread.messages[0].attachments);
  assert.deepEqual(parts.answer, { assetId: NAME });
  assert.equal(parts.widgets.length, 0);
});

// ---- the menu a right-click opens, taken from a widget

// A frame with a box the page can measure, a channel that logs the menu a widget asks for, and a clock the test moves.
function menuChannel() {
  const world = dom();
  const frame = createWidgetFrame(world.document, { url: ADDRESS(1), title: 'Radio' });
  frame.getBoundingClientRect = () => ({ left: 100, top: 50, width: 300, height: 200 });
  world.document.body.append(frame);
  const log = [];
  let clock = 0;
  const connection = connectWidget(world.win, frame, {
    now: () => clock, menu: (point) => log.push(point), send: (body) => log.push(['send', body]), config: () => ({ display: 'floating', language: 'en' }),
  });
  const from = (data, source = frame.contentWindow) => world.win.emit(source, { onem1nd: 1, type: 'menu', ...data });
  return { ...world, frame, log, connection, from, at: (ms) => { clock = ms; } };
}

// The frame may be taking the focus as its message arrives: the page looks once more 50 ms later. Returns whether there was a look to run.
const lookAgain = (win) => {
  const timer = win.timers.find((item) => item.ms === 50);
  win.timers = win.timers.filter((item) => item !== timer);
  timer?.fn();
  return Boolean(timer);
};

test('a menu message is taken only when the page has focus and the frame is the active element, looked at once more 50 ms later', () => {
  const { win, document, frame, from, log, at } = menuChannel();
  from({ x: 10, y: 10, items: [] });
  assert.deepEqual(log, [], 'the frame is not the active element');
  assert.equal(lookAgain(win), true, 'one more look is waiting');
  assert.deepEqual(log, [], 'and the frame still is not the active element');
  at(1000);
  document.activeElement = frame;
  document.hasFocus = () => false;
  from({ x: 10, y: 10, items: [] });
  lookAgain(win);
  assert.deepEqual(log, [], 'the page has not the focus');
  document.hasFocus = () => true;
  at(2000);
  from({ x: 10, y: 10, items: [] });
  assert.deepEqual(log, [{ x: 10, y: 10, items: [] }]);
  assert.equal(lookAgain(win), false, 'a menu that opened asks for no second look');
  document.activeElement = null;
  at(3000);
  from({ x: 12, y: 12 }, { postMessage() {} });
  from({ x: 12, y: 12 }, null);
  lookAgain(win);
  assert.equal(log.length, 1, 'a message from another window is never taken');
  assert.equal(TO_WIDGET.includes('menu-select'), true);
  assert.equal(FROM_WIDGET.includes('menu'), true);

  // The frame takes the focus a moment after its message arrives: the menu opens at the second look, once.
  at(4000);
  from({ x: 20, y: 30, items: [] });
  assert.equal(log.length, 1);
  document.activeElement = frame;
  assert.equal(lookAgain(win), true);
  assert.deepEqual(log.at(-1), { x: 20, y: 30, items: [] });
  assert.equal(log.length, 2);
  // A frame that is not the active element at the second look opens nothing.
  at(5000);
  document.activeElement = null;
  from({ x: 21, y: 31, items: [] });
  lookAgain(win);
  assert.equal(log.length, 2);
});

test('a widget gets one menu a second, the message counted and not the second look, apart from its answers', () => {
  const world = menuChannel();
  const { win, document, frame, from, log, at } = world;
  document.activeElement = frame;
  at(0); from({ x: 1, y: 1, items: [] });
  at(500); from({ x: 2, y: 2, items: [] });
  at(999); from({ x: 3, y: 3, items: [] });
  assert.deepEqual(log.map((point) => point.x), [1]);
  at(1000); from({ x: 4, y: 4, items: [] });
  assert.deepEqual(log.map((point) => point.x), [1, 4]);
  // A message that finds the page without the focus uses up its second, and the look 50 ms later does not take another.
  document.hasFocus = () => false;
  at(2500); from({ x: 5, y: 5, items: [] });
  document.hasFocus = () => true;
  at(2501); from({ x: 6, y: 6, items: [] });
  lookAgain(win);
  assert.deepEqual(log.map((point) => point.x), [1, 4, 5], 'the look after the first message opens it: the page has the focus again by then; the second message was within the second');
  at(3499); from({ x: 7, y: 7, items: [] });
  assert.equal(log.length, 3, 'still within the second of the message that was counted');
  at(3500); from({ x: 8, y: 8, items: [] });
  assert.deepEqual(log.map((point) => point.x), [1, 4, 5, 8]);
  at(4600);
  win.emit(frame.contentWindow, { onem1nd: 1, type: 'send', text: 'an answer' });
  from({ x: 9, y: 9, items: [] });
  assert.deepEqual(log.slice(4).map((entry) => (Array.isArray(entry) ? entry : entry.x)), [['send', 'an answer'], 9], 'an answer does not use up the second of the menu');
});

test('the point of a menu is kept inside the frame and is dropped when it is not a number', () => {
  const { document, frame, from, log, at } = menuChannel();
  document.activeElement = frame;
  let clock = 0;
  const go = (data) => { clock += 1000; at(clock); from(data); };
  go({ x: -20, y: 9999, items: [] });
  go({ x: 400, y: -1, items: [] });
  go({ x: 150.5, y: 80.25, items: [] });
  go({ x: NaN, y: 10, items: [] });
  go({ x: 10, y: Infinity, items: [] });
  go({ x: '10', y: 10, items: [] });
  go({ x: 10, y: null, items: [] });
  go({ y: 10, items: [] });
  go({ x: 10, y: 10, items: [] });
  assert.deepEqual(log.map(({ x, y }) => [x, y]), [[0, 200], [300, 0], [150.5, 80.25], [10, 10]]);
});

test('the items of a menu are checked again: eight at most, ids and texts within their limits, plain text, host icons only', () => {
  const { document, frame, from, log } = menuChannel();
  document.activeElement = frame;
  const items = Array.from({ length: 9 }, (_, index) => ({ id: `item-${index}`, text: `Item ${index}` }));
  items[0].text = '<b onclick=alert(1)>Bold</b>';
  items[1].icon = 'refresh';
  items[2].icon = 'not-an-icon';
  from({ x: 1, y: 1, items });
  assert.equal(log[0].items.length, 8);
  assert.deepEqual(log[0].items.slice(0, 3), [{ id: 'item-0', text: '<b onclick=alert(1)>Bold</b>' }, { id: 'item-1', text: 'Item 1', icon: 'refresh' }, { id: 'item-2', text: 'Item 2' }]);
  log.length = 0;
  from({ x: 1, y: 1, items: 'menu' });
  assert.deepEqual(log, [], 'inside the one second');
});

test('selectMenu posts the choice to the frame, and only one that has the shape of an id', () => {
  const { frame, connection } = menuChannel();
  assert.equal(connection.selectMenu('refresh'), true);
  assert.deepEqual(frame.posted, [{ target: '*', message: { onem1nd: 1, type: 'menu-select', id: 'refresh' } }]);
  assert.equal(connection.selectMenu('Not Valid'), false);
  assert.equal(connection.selectMenu(7), false);
  assert.equal(connection.selectMenu(undefined), false);
  assert.equal(frame.posted.length, 1);
  connection.dispose();
  assert.equal(connection.selectMenu('refresh'), false);
});

// ---- the strip under a package widget

const PKG = '1c2f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a92.m1w';
const HASH = 'ab'.repeat(32);
const SITES = ['https://forecast.example.com', 'https://radar.example.org'];
const PACKAGE_PART = {
  kind: 'widget', path: PKG, label: 'Forecast', package: true, hash: HASH, permissions: { network: SITES, networkReason: 'To get the forecast for the days you ask for.' },
  widget: { id: 'forecast', display: 'inline', width: null, height: 200, detachable: false, chrome: 'default', controls: [], barWidth: null, barHeight: null },
};
const ENVELOPE = { contract: 'hivem1nd-gui-v3', meta: { requestId: 'r1', readAt: '2026-11-18T10:00:00.000Z', eventCursor: 0, sync: 'local' }, data: {} };

// An api that stores what the grants route is given, and a mint that answers what the service would: the sites granted so far.
function packageWorld({ readOnly = false, entries, answers = null } = {}) {
  const puts = [];
  let granted = [];
  let decided = false;
  const api = createApi({
    location: { origin: ORIGIN, pathname: '/', search: '', hash: '#session=token-1' },
    history: { state: null, replaceState() {} },
    fetch: async (url, init) => {
      if (init.method === 'PUT') { puts.push(JSON.parse(init.body)); granted = JSON.parse(init.body).network; decided = true; }
      if (init.method === 'GET' && String(url).endsWith('/widgets/grants')) {
        const grants = decided ? [{ hash: HASH, name: 'Forecast', network: granted, at: '2026-11-18T10:00:00.000Z', by: 'desktop' }] : [];
        return new Response(JSON.stringify({ ...ENVELOPE, data: { grants } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify(ENVELOPE), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  let count = 0;
  const world = inline({
    part: PACKAGE_PART, api, readOnly, entries,
    mint: async () => {
      count += 1;
      return answers?.[count - 1] ?? { url: ADDRESS(count), package: true, permissions: { network: SITES, networkReason: 'To get the forecast for the days you ask for.' }, granted, decided };
    },
  });
  return { ...world, puts, mints: () => count };
}

// What the service holds for the package now, told to every frame that shows it as the page does after a stream event.
const tell = (network) => reconcileAccess(async () => ({ data: { grants: network === null ? [] : [{ hash: HASH, name: 'Forecast', network, at: '2026-11-18T10:00:00.000Z', by: 'desktop' }] } }), [HASH]);
const stripOf = (box) => all(box).find((node) => node.attributes['data-widget-strip'] === 'true') ?? null;
const askOf = (box) => all(box).find((node) => node.attributes['data-widget-access'] === 'ask') ?? null;
const lineOf = (box) => all(box).find((node) => node.attributes['data-widget-access'] === 'refused') ?? null;
const pressed = (box, action) => all(box).find((node) => node.attributes['data-action'] === action).fire('click');
const settle = async () => { for (let n = 0; n < 8; n += 1) await tick(); };

test('a message gives a package widget its package, hash and permissions, and a stored mint says the reason and whether the person answered', async () => {
  const item = messageParts([PACKAGE_PART]).widgets[0];
  assert.equal(item.package, true);
  assert.equal(item.hash, HASH);
  assert.deepEqual(item.permissions, { network: SITES, networkReason: 'To get the forecast for the days you ask for.' });
  const reason = { en: 'To get it.', es: 'Para obtenerlo.' };
  const answer = await mintFrame(fakeApi({ url: `/widget-frame/${'cd'.repeat(32)}/index.html`, package: true, permissions: { network: SITES, networkReason: reason }, granted: [SITES[0]], decided: true }), 'chat-1', PKG);
  assert.deepEqual(answer.permissions, { network: SITES, networkReason: reason });
  assert.equal(answer.decided, true);
  assert.deepEqual(answer.granted, [SITES[0]]);
  const plain = await mintFrame(fakeApi({ url: `/widget-frame/${'cd'.repeat(32)}/index.html`, package: true, permissions: { network: SITES, networkReason: 'One sentence.' }, decided: 'yes' }), 'chat-1', PKG);
  assert.equal(plain.permissions.networkReason, 'One sentence.');
  assert.equal(plain.decided, false, 'only true is an answer');
  const odd = await mintFrame(fakeApi({ url: `/widget-frame/${'ab'.repeat(32)}`, permissions: { networkReason: [1] } }), 'chat-1', NAME);
  assert.equal(odd.permissions.networkReason, null);
});

test('the request sits under the slot once the widget is shown, and not while it loads', async () => {
  const world = packageWorld();
  const box = world.draw();
  assert.equal(stripOf(box), null, 'nothing while it loads');
  await tick();
  assert.equal(stripOf(box), null);
  world.win.emit(frameOf(box).contentWindow, { onem1nd: 1, type: 'ready' });
  const strip = stripOf(box);
  assert.ok(strip);
  const slot = box.children.find((node) => node.attributes['data-widget-slot']);
  assert.ok(slot);
  assert.deepEqual(box.children.map((node) => node), [slot, strip], 'the slot, then the strip');
  assert.ok(askOf(box));
  assert.equal(askOf(box).children[0].textContent, 'Forecast needs the internet to get the forecast for the days you ask for.');
  assert.deepEqual(all(askOf(box)).filter((node) => node.className === 'w-chip').map((node) => node.textContent), ['forecast.example.com', 'radar.example.org']);
  // A redraw of the chat builds a new box and the strip moves into it, below the slot, drawn once.
  const next = world.draw();
  assert.equal(stripOf(next), strip, 'the same strip');
  assert.equal(next.children.at(-1), strip);
  assert.equal(stripOf(box), null);
});

test('refused shows the line, allowed shows nothing, and a widget that is not a package or has no sites shows nothing', async () => {
  const refused = packageWorld({ answers: [{ url: ADDRESS(1), package: true, permissions: { network: SITES, networkReason: 'Why.' }, granted: [], decided: true }] });
  const refusedBox = refused.draw();
  await tick();
  refused.win.emit(frameOf(refusedBox).contentWindow, { onem1nd: 1, type: 'ready' });
  assert.ok(lineOf(refusedBox));
  assert.equal(lineOf(refusedBox).textContent, 'Runs without the internetChange');
  assert.equal(askOf(refusedBox), null);
  const allowed = packageWorld({ answers: [{ url: ADDRESS(1), package: true, permissions: { network: SITES, networkReason: 'Why.' }, granted: [SITES[0]], decided: true }] });
  const allowedBox = allowed.draw();
  await tick();
  allowed.win.emit(frameOf(allowedBox).contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(stripOf(allowedBox), null);
  const plain = inline();
  const plainBox = plain.draw();
  await tick();
  plain.win.emit(frameOf(plainBox).contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(stripOf(plainBox), null);
  const none = packageWorld({ answers: [{ url: ADDRESS(1), package: true, permissions: { network: [] }, granted: [], decided: false }] });
  const noneBox = none.draw();
  await tick();
  none.win.emit(frameOf(noneBox).contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(stripOf(noneBox), null);
});

test('Allow stores every declared site and the widget is minted again with them; the request goes once the new frame is shown', async () => {
  const world = packageWorld();
  const box = world.draw();
  await tick();
  const first = frameOf(box);
  world.win.emit(first.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(world.mints(), 1);
  pressed(box, 'widget-allow');
  pressed(box, 'widget-allow');
  await settle();
  assert.deepEqual(world.puts, [{ network: SITES }], 'once, with every declared site');
  assert.equal(world.mints(), 2, 'minted again');
  const second = frameOf(box);
  assert.notEqual(second, first, 'a new frame');
  assert.equal(second.attributes.src, ADDRESS(2));
  assert.equal(first.isConnected, false);
  assert.equal(box.getAttribute('data-widget-state'), 'loading');
  assert.equal(stripOf(box)?.parentNode ?? null, null, 'the strip waits for the new frame');
  world.win.emit(second.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(askOf(box), null, 'the person has answered');
  assert.equal(lineOf(box), null);
  assert.equal(stripOf(box)?.parentNode ?? null, null);
});

test('Not now stores a refusal without minting again, and Change shows the request again and stores nothing', async () => {
  const world = packageWorld();
  const box = world.draw();
  await tick();
  world.win.emit(frameOf(box).contentWindow, { onem1nd: 1, type: 'ready' });
  const frame = frameOf(box);
  pressed(box, 'widget-not-now');
  await settle();
  assert.deepEqual(world.puts, [{ network: [] }]);
  assert.equal(world.mints(), 1, 'nothing was granted that was not before: the frame stays');
  assert.equal(frameOf(box), frame);
  assert.ok(lineOf(box));
  assert.equal(askOf(box), null);
  pressed(box, 'widget-change');
  assert.ok(askOf(box));
  assert.equal(lineOf(box), null);
  assert.equal(world.puts.length, 1, 'Change stores nothing');
  assert.equal(world.mints(), 1);
});

test('a widget that has the internet and is taken back is minted again without it, and the line says it runs without', async () => {
  const world = packageWorld({ answers: [
    { url: ADDRESS(1), package: true, permissions: { network: SITES, networkReason: 'Why.' }, granted: SITES, decided: true },
    { url: ADDRESS(2), package: true, permissions: { network: SITES, networkReason: 'Why.' }, granted: [], decided: true },
  ] });
  const box = world.draw();
  await tick();
  const first = frameOf(box);
  world.win.emit(first.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(stripOf(box), null);
  await tell([]);
  await settle();
  assert.equal(world.mints(), 2);
  const second = frameOf(box);
  assert.notEqual(second, first);
  world.win.emit(second.contentWindow, { onem1nd: 1, type: 'ready' });
  assert.ok(lineOf(box), 'a package that was answered and has nothing granted');
  await tell(SITES);
  await settle();
  assert.equal(world.mints(), 3);
});

test('a credential that cannot change settings sees the request with its buttons off', async () => {
  const world = packageWorld({ readOnly: true });
  const box = world.draw();
  await tick();
  world.win.emit(frameOf(box).contentWindow, { onem1nd: 1, type: 'ready' });
  const buttons = all(askOf(box)).filter((node) => node.tagName === 'BUTTON');
  assert.deepEqual(buttons.map((node) => node.attributes.disabled), ['', '']);
  pressed(box, 'widget-allow');
  await settle();
  assert.deepEqual(world.puts, []);
});

test('every frame of the package is told of a change once, and a widget that left the chat hears nothing', async () => {
  const first = packageWorld();
  const second = packageWorld();
  const firstBox = first.draw();
  const secondBox = second.draw();
  await tick();
  first.win.emit(frameOf(firstBox).contentWindow, { onem1nd: 1, type: 'ready' });
  second.win.emit(frameOf(secondBox).contentWindow, { onem1nd: 1, type: 'ready' });
  pressed(firstBox, 'widget-allow');
  await settle();
  assert.equal(first.mints(), 2);
  assert.equal(second.mints(), 2, 'the other message of the same package also starts again with the sites');
  disposeWidgets([second.host.entries]);
  await tell([]);
  await settle();
  assert.equal(second.mints(), 2, 'a disposed widget is not asked again');
  assert.equal(first.mints(), 3);
});

// ---- the corrections of the full QA

test('the 8 seconds of the loading placeholder start with the loading, before the address is asked for', async () => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const { draw, win, host } = inline({ mint: async () => { await pending; return ADDRESS(1); } });
  const box = draw();
  assert.equal(win.timers.length, 1, 'the clock is running while the address has not come back');
  assert.equal(win.timers[0].ms, READY_TIMEOUT_MS);
  assert.equal(box.getAttribute('data-widget-state'), 'loading');
  win.runTimers();
  assert.equal(box.getAttribute('data-widget-state'), 'failed', 'a slow service ends in the one failed line');
  assert.ok(failureOf(box));
  release();
  await tick();
  assert.equal(frameOf(box), null, 'an address that comes back late builds no frame');
  assert.equal(win.listeners.message.length, 0);
  assert.equal(win.timers.length, 0);
  assert.equal([...host.entries.values()][0].state, 'failed');

  // With the address in time the clock is the same one: it does not start again once the frame is there, and ready stops it.
  const quick = inline();
  const shown = quick.draw();
  await tick();
  assert.equal(quick.win.timers.length, 1, 'one clock for the whole loading');
  quick.win.emit(frameOf(shown).contentWindow, { onem1nd: 1, type: 'ready' });
  assert.equal(quick.win.timers.length, 0, 'ready stops it');
  assert.equal(shown.getAttribute('data-widget-state'), 'ready');
});

test('the mint answer of a package carries its hash, and a single file has none', async () => {
  const hash = 'ef'.repeat(32);
  const address = `/widget-frame/${'cd'.repeat(32)}/index.html`;
  assert.equal((await mintFrame(fakeApi({ url: address, package: true, hash, permissions: { network: [] } }), 'chat-1', NAME)).hash, hash);
  assert.equal((await mintFrame(fakeApi({ url: address, package: true, hash: 'short', permissions: { network: [] } }), 'chat-1', NAME)).hash, null);
  assert.equal((await mintFrame(fakeApi({ url: address, package: true, permissions: { network: [] } }), 'chat-1', NAME)).hash, null);
  assert.equal((await mintFrame(fakeApi({ url: `/widget-frame/${'ab'.repeat(32)}`, hash }), 'chat-1', NAME)).hash, null);
});
