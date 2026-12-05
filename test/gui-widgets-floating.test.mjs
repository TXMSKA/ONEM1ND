import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { messageParts } from '../gui/app/chat-media.mjs';
import { WIDGET_ICON_NAMES, hasIcon } from '../gui/app/components.mjs';
import { text } from '../gui/app/i18n.mjs';
import {
  BAR_HEIGHT, BAR_WIDTH, CASCADE_STEP, CONTROLS_WAIT_MS, EDGE, STORAGE_KEY, createWidgetLayer, floatingOptions, floatingParts,
} from '../gui/app/widget-windows.mjs';
import { onAccessChange, reconcileAccess } from '../gui/app/widget-access.mjs';
import { dom as sharedDom } from './widgets-dom.mjs';

const ORIGIN = 'http://app.test';
const asset = (n) => `${String(n).padStart(8, '0')}-6f4e-4a4b-9a4c-2f1d3c5b7a90.html`;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const AREA = { left: 0, top: 56, right: 1440, bottom: 880 };

// A hand-written page: nodes that know their parent, a window with a clock the test moves, listeners of any type and a storage.
function dom({ storage = 'ok' } = {}) {
  const win = { innerWidth: 1440, innerHeight: 900, listeners: {}, timers: [], now: 0, next: 1, vars: { '--bg': '#191c19' }, store: new Map() };
  const document = { activeElement: null, defaultView: win, hasFocus: () => true };
  class Node {
    constructor(tag, value = '') {
      this.tagName = tag.toUpperCase(); this.attributes = {}; this.children = []; this.listeners = {}; this.style = {}; this.own = value; this.className = '';
      this.parentNode = null; this.ownerDocument = document; this.value = '';
      if (tag === 'iframe') { this.posted = []; this.contentWindow = { postMessage: (message) => this.posted.push(message) }; }
    }
    setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'value') this.value = String(value); }
    getAttribute(name) { return this.attributes[name] ?? null; }
    append(...kids) {
      for (const kid of kids) {
        const node = typeof kid === 'object' ? kid : new Node('#text', String(kid));
        node.remove?.(); node.parentNode = this; this.children.push(node);
      }
    }
    remove() { if (!this.parentNode) return; this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1); this.parentNode = null; }
    addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
    removeEventListener(type, handler) { this.listeners[type] = (this.listeners[type] ?? []).filter((item) => item !== handler); }
    fire(type, event = {}) { for (const handler of this.listeners[type] ?? []) handler({ target: this, type, preventDefault() {}, ...event }); }
    get textContent() { return this.own + this.children.map((child) => child.textContent).join(''); }
    set textContent(value) { for (const child of this.children) child.parentNode = null; this.children = []; this.own = String(value); }
  }
  Object.assign(document, {
    createElement: (tag) => new Node(tag), createElementNS: (_space, tag) => new Node(tag), createTextNode: (value) => new Node('#text', String(value)),
    body: new Node('body'), documentElement: new Node('html'),
  });
  Object.assign(win, {
    document,
    addEventListener: (type, handler) => (win.listeners[type] ??= []).push(handler),
    removeEventListener: (type, handler) => { win.listeners[type] = (win.listeners[type] ?? []).filter((item) => item !== handler); },
    setTimeout: (fn, ms) => { const id = win.next++; win.timers.push({ id, fn, at: win.now + ms }); return id; },
    clearTimeout: (id) => { win.timers = win.timers.filter((timer) => timer.id !== id); },
    advance: (ms) => { win.now += ms; const due = win.timers.filter((timer) => timer.at <= win.now); win.timers = win.timers.filter((timer) => timer.at > win.now); for (const timer of due) timer.fn(); },
    getComputedStyle: () => ({ getPropertyValue: (name) => win.vars[name] ?? '' }),
    MutationObserver: class { observe() {} disconnect() {} },
    emit: (source, data) => { for (const handler of [...(win.listeners.message ?? [])]) handler({ source, data }); },
    resizeTo: (width, height) => { win.innerWidth = width; win.innerHeight = height; for (const handler of [...(win.listeners.resize ?? [])]) handler({}); },
  });
  const storageObject = storage === 'throws'
    ? { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } }
    : { getItem: (key) => win.store.get(key) ?? null, setItem: (key, value) => win.store.set(key, String(value)) };
  return { win, document, storage: storage === 'getter' ? null : storageObject, Node };
}

const all = (root) => [root, ...root.children.flatMap(all)];
const find = (root, test) => all(root).find(test) ?? null;
const byAction = (root, name) => find(root, (node) => node.attributes['data-widget-action'] === name);
const byControl = (root, id) => find(root, (node) => node.attributes['data-widget-control'] === id);
const classes = (node) => String(node.className || node.attributes.class || '').split(/\s+/);
// A press on `node` inside the window of `entry`: the page hears it on the window, as it does in a browser.
const press = (entry, node, x, y) => entry.node.fire('pointerdown', { target: node, clientX: x, clientY: y, button: 0, pointerId: 1 });
const names = (nodes) => nodes.map((node) => node.className);

// A layer on a page, with a stubbed desktop when asked, and helpers for what a widget does.
function setup({ desktop = false, storage = 'ok', world = dom({ storage }), sent = [], detached = [], failMint = false, wait, api = null, mint = null, readOnly = false, bridgeExtra = {} } = {}) {
  const { win, document } = world;
  let minted = 0;
  const bridge = { detach: async (spec) => { detached.push(spec); return { ok: true }; }, attach() {}, close() {}, onEvent() { return () => {}; }, ...bridgeExtra };
  const layer = createWidgetLayer(document, {
    window: win, api, readOnly, t: (key) => text('en', key), language: () => 'en',
    onSend: (body, item) => sent.push({ body, item }),
    workArea: () => AREA,
    desktop: () => (desktop ? bridge : null),
    storage: () => world.storage,
    mint: mint ?? (async () => { if (failMint) throw new Error('no'); minted += 1; return `${ORIGIN}/widget-frame/${String(minted).padStart(64, '0')}`; }),
    controlsWait: wait,
  });
  document.body.append(layer.element);
  const win_ = (key) => layer.entry(key);
  return { world, win, document, layer, sent, detached, entry: win_, get minted() { return minted; } };
}

const part = (id, number, widget = {}) => ({ assetId: asset(number), label: `Widget ${id}`, id, height: widget.height ?? null, widget: { display: 'floating', ...widget } });

async function open(s, id, number, widget = {}, chat = 'chat-1') {
  s.layer.arrive(chat, [part(id, number, widget)]);
  await tick();
  const entry = s.layer.entry(`${chat}:${id}`);
  return entry;
}

// The widget says it is ready, as the kit does on load.
const say = (s, entry, data) => s.win.emit(entry.iframe.contentWindow, { onem1nd: 1, ...data });
const ready = (s, entry) => say(s, entry, { type: 'ready' });
const pointer = (node, type, x, y, extra = {}) => node.fire(type, { clientX: x, clientY: y, button: 0, pointerId: 1, ...extra });

// ---- opening

test('a floating widget opens when its message arrives and a message with none opens nothing', async () => {
  const s = setup();
  const parts = messageParts([{ kind: 'widget', path: asset(1), label: 'Player', widget: { id: 'player', display: 'floating', width: 420, height: 300 } },
    { kind: 'widget', path: asset(2), label: 'Chooser', widget: { id: 'chooser', display: 'inline', height: 160 } }]);
  assert.equal(floatingParts(parts).length, 1);
  assert.deepEqual(floatingParts(messageParts([])), []);
  assert.deepEqual(floatingParts(null), []);
  s.layer.arrive('chat-1', floatingParts(messageParts([])));
  assert.equal(s.layer.windows().length, 0);
  s.layer.arrive('chat-1', floatingParts(parts));
  await tick();
  assert.equal(s.layer.windows().length, 1);
  const entry = s.entry('chat-1:player');
  assert.equal(entry.iframe.attributes.sandbox, 'allow-scripts');
  assert.equal(entry.iframe.attributes.src, `${ORIGIN}/widget-frame/${'1'.padStart(64, '0')}`);
  assert.equal(entry.node.parentNode, s.layer.element);
});

test('only the stream gives the layer a message: history never reaches it', async () => {
  const source = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  const calls = [...source.matchAll(/widgetLayer\?\.arrive\(/g)];
  assert.equal(calls.length, 1);
  const at = calls[0].index;
  // The call sits in the handler of the stream's message.created, after the thread of the chat is found and before the history reload.
  const handler = source.lastIndexOf('event?.name === "message.created"', at);
  assert.ok(handler > 0 && at - handler < 900, 'the call is in the message.created handler');
  assert.equal(/loadMessages[^\n]*arrive|arrive[^\n]*loadMessages/.test(source), false);
  const chats = await readFile(new URL('../gui/app/chats.mjs', import.meta.url), 'utf8');
  assert.equal(/widgetLayer|arrive\(/.test(chats), false);
});

test('new windows cascade 32 px lower and to the left from the top right of the work area, and start again at the corner', async () => {
  const s = setup();
  const first = await open(s, 'one', 1);
  assert.deepEqual([first.x, first.y], [AREA.right - EDGE - 420, AREA.top + EDGE]);
  const second = await open(s, 'two', 2);
  assert.deepEqual([second.x, second.y], [first.x - CASCADE_STEP, first.y + CASCADE_STEP]);
  const third = await open(s, 'three', 3);
  assert.deepEqual([third.x, third.y], [first.x - 2 * CASCADE_STEP, first.y + 2 * CASCADE_STEP]);
  assert.equal(first.node.style.left, `${first.x}px`);
  assert.equal(first.node.style.width, '420px');
  assert.equal(first.node.style.height, '300px');
  // The size is the agent's, within the ranges of the plan.
  const big = await open(s, 'big', 4, { width: 5000, height: 10 });
  assert.equal(big.node.style.width, '1440px', 'declared 1600, held to the width of the layer');
  assert.equal(big.node.style.height, '120px');
  assert.equal(s.layer.records().find((item) => item.id === 'big').w, 1600, 'what is saved is the declared size');
  // After closing everything the cascade begins again at the corner.
  for (const key of ['chat-1:one', 'chat-1:two', 'chat-1:three', 'chat-1:big']) s.layer.close(key);
  const again = await open(s, 'again', 5);
  assert.deepEqual([again.x, again.y], [first.x, first.y]);
  // A cascade that would leave the work area starts at the corner again.
  for (let n = 0; n < 40; n += 1) s.layer.arrive('chat-2', [part(`w${n}`, 10 + n)]);
  const last = s.layer.windows().at(-1);
  assert.ok(last.x >= EDGE && last.y + 300 <= AREA.bottom, `the window ${last.x},${last.y} is inside the work area`);
});

test('a window opens in any conversation and stays when the person changes chat', async () => {
  const s = setup();
  await open(s, 'one', 1, {}, 'chat-1');
  await open(s, 'one', 2, {}, 'chat-2');
  assert.equal(s.layer.windows().length, 2);
  assert.ok(s.layer.has('chat-1:one') && s.layer.has('chat-2:one'));
});

// ---- the default container

test('the title bar has the icon, the name, a space, the widget controls, a separator and minimize and close', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1, { controls: [{ id: 'desktop', kind: 'toggle', icon: 'desktop', selected: true }, { id: 'reload', kind: 'button', icon: 'refresh' }] });
  const bar = entry.titleBar;
  assert.deepEqual(bar.children.map((node) => classes(node)[0]), ['icon', 'w-name', 'w-sp', 'w-ctl', 'w-wc']);
  assert.equal(bar.children[1].textContent, 'Widget cart');
  const ctl = bar.children[3];
  assert.deepEqual(ctl.children.map((node) => node.attributes['data-widget-control']), ['desktop', 'reload']);
  assert.ok(classes(ctl.children[0]).includes('sel'));
  assert.equal(ctl.children[0].attributes['aria-pressed'], 'true');
  const wc = bar.children[4];
  assert.deepEqual(wc.children.map((node) => [node.attributes['data-widget-action'], node.attributes['aria-label']]), [['minimize', 'Minimize'], ['close', 'Close']]);
  assert.equal(wc.children.every((node) => node.tagName === 'BUTTON'), true);
  assert.equal(entry.node.attributes['data-chrome'], 'default');
  assert.deepEqual(entry.node.children.map((node) => classes(node)[0]), ['w-headhost', 'w-body']);
});

test('Detach shows only on a detachable widget in the desktop app', async () => {
  const stubbed = setup({ desktop: true });
  const yes = await open(stubbed, 'yes', 1, { detachable: true });
  const no = await open(stubbed, 'no', 2, { detachable: false });
  assert.deepEqual(yes.titleBar.children[4].children.map((node) => node.attributes['data-widget-action']), ['minimize', 'detach', 'close']);
  assert.equal(byAction(yes.titleBar, 'detach').attributes['aria-label'], 'Detach');
  assert.equal(byAction(no.titleBar, 'detach'), null);
  byAction(yes.titleBar, 'detach').fire('click');
  await tick(); await tick();
  assert.equal(stubbed.detached.length, 1);
  assert.deepEqual([stubbed.detached[0].id, stubbed.detached[0].assetId, stubbed.detached[0].chatId, stubbed.detached[0].x, stubbed.detached[0].y], ['yes', asset(1), 'chat-1', yes.x, yes.y]);
  const browser = setup({ desktop: false });
  const plain = await open(browser, 'plain', 1, { detachable: true });
  assert.equal(byAction(plain.titleBar, 'detach'), null);
});

test('the controls post to the widget and the widget changes how they look', async () => {
  const s = setup();
  const entry = await open(s, 'log', 1, { controls: [
    { id: 'pause', kind: 'button', icon: 'pause', text: 'Pause' }, { id: 'mute', kind: 'toggle', icon: 'play', text: 'Sound' },
    { id: 'show', kind: 'select', icon: 'filter', text: 'All', options: ['All', 'Errors', 'Warnings'] },
  ] });
  ready(s, entry);
  entry.iframe.posted.length = 0;
  const bar = entry.titleBar;
  byControl(bar, 'pause').fire('click');
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'control', id: 'pause', value: true });
  byControl(entry.titleBar, 'mute').fire('click');
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'control', id: 'mute', value: true });
  assert.ok(classes(byControl(entry.titleBar, 'mute')).includes('sel'));
  byControl(entry.titleBar, 'mute').fire('click');
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'control', id: 'mute', value: false });
  const select = find(byControl(entry.titleBar, 'show'), (node) => node.tagName === 'SELECT');
  assert.deepEqual(select.children.map((node) => node.value), ['All', 'Errors', 'Warnings']);
  assert.equal(byControl(entry.titleBar, 'show').textContent.startsWith('All'), true);
  select.fire('change', { target: { value: 'Errors' } });
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'control', id: 'show', value: 'Errors' });
  assert.equal(find(byControl(entry.titleBar, 'show'), (node) => node.tagName === 'SPAN').textContent, 'Errors');
  select.fire('change', { target: { value: 'Not an option' } });
  assert.equal(entry.iframe.posted.at(-1).value, 'Errors');
  // The widget reports the new look of a control.
  say(s, entry, { type: 'control-state', id: 'pause', selected: false, text: 'Resume' });
  assert.equal(find(byControl(entry.titleBar, 'pause'), (node) => node.tagName === 'SPAN').textContent, 'Resume');
  say(s, entry, { type: 'control-state', id: 'mute', selected: true, text: '' });
  assert.ok(classes(byControl(entry.titleBar, 'mute')).includes('sel'));
  assert.equal(find(byControl(entry.titleBar, 'mute'), (node) => node.tagName === 'SPAN').textContent, 'Sound');
  say(s, entry, { type: 'control-state', id: 'show', selected: false, text: 'Warnings' });
  assert.equal(find(byControl(entry.titleBar, 'show'), (node) => node.tagName === 'SPAN').textContent, 'Warnings');
  say(s, entry, { type: 'control-state', id: 'nothing', selected: true, text: 'x' });
});

test('controls the service would not have stored are left out and every host icon name has a glyph', () => {
  assert.equal(WIDGET_ICON_NAMES.length, 20);
  for (const name of [...WIDGET_ICON_NAMES, 'minimize', 'restore', 'detach', 'attach', 'close', 'widget']) assert.ok(hasIcon(name), name);
  const options = floatingOptions({ controls: [
    { id: 'ok', kind: 'button', icon: 'play' }, { id: 'ok', kind: 'button', icon: 'play' }, { id: 'Bad Id', kind: 'button', icon: 'play' },
    { id: 'no-label', kind: 'button' }, { id: 'odd', kind: 'dial', icon: 'play' }, { id: 'no-options', kind: 'select' },
    { id: 'unknown-icon', kind: 'button', icon: 'rocket' }, { id: 'text-only', kind: 'button', text: 'Go' },
  ] });
  assert.deepEqual(options.controls.map((control) => control.id), ['ok', 'text-only']);
  assert.equal(options.width, 420);
  assert.equal(options.barWidth, 330);
  assert.equal(options.barHeight, 48);
  assert.deepEqual(floatingOptions({ chrome: 'own', controls: [{ id: 'a', kind: 'button', icon: 'play' }] }).controls, []);
});

// ---- moving, order, minimizing, closing

test('the title bar drags the window under a capture overlay, lifted while held, and the window stays where it is dropped', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  const bar = entry.titleBar;
  press(entry, bar, 100, 100);
  const shield = find(s.layer.element, (node) => node.className === 'w-capture');
  assert.ok(shield, 'the overlay is up');
  pointer(shield, 'pointermove', 102, 101);
  assert.equal(classes(entry.node).includes('lift'), false, 'a slip under four pixels is not a move');
  const start = [entry.x, entry.y];
  pointer(shield, 'pointermove', 60, 180);
  assert.deepEqual([entry.x, entry.y], [start[0] - 40, start[1] + 80]);
  assert.equal(entry.node.style.left, `${start[0] - 40}px`);
  assert.ok(classes(entry.node).includes('lift'));
  pointer(shield, 'pointerup', 60, 180);
  assert.equal(find(s.layer.element, (node) => node.className === 'w-capture'), null);
  assert.equal(classes(entry.node).includes('lift'), false);
  assert.deepEqual([entry.x, entry.y], [start[0] - 40, start[1] + 80]);
  assert.deepEqual(JSON.parse(s.world.win.store.get(STORAGE_KEY)).items[0].x, start[0] - 40);
});

test('a window is kept fully inside the app window, while it moves and when the window changes size', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  press(entry, entry.titleBar, 500, 100);
  const shield = find(s.layer.element, (node) => node.className === 'w-capture');
  pointer(shield, 'pointermove', -9000, -9000);
  assert.deepEqual([entry.x, entry.y], [0, 0]);
  pointer(shield, 'pointermove', 9000, 9000);
  assert.deepEqual([entry.x, entry.y], [1440 - 420, 900 - 300]);
  pointer(shield, 'pointerup', 9000, 9000);
  s.win.resizeTo(1000, 600);
  assert.deepEqual([entry.x, entry.y], [1000 - 420, 600 - 300]);
  s.win.resizeTo(300, 200);
  assert.deepEqual([entry.x, entry.y], [0, 0]);
});

test('a press on a button of the title bar does not start a move', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  press(entry, byAction(entry.titleBar, 'minimize'), 10, 10);
  assert.equal(find(s.layer.element, (node) => node.className === 'w-capture'), null);
});

test('the last window touched is on top', async () => {
  const s = setup();
  const one = await open(s, 'one', 1);
  const two = await open(s, 'two', 2);
  const order = () => [one, two].sort((a, b) => Number(a.node.style.zIndex) - Number(b.node.style.zIndex)).map((entry) => entry.id);
  assert.deepEqual(order(), ['one', 'two']);
  pointer(one.node, 'pointerdown', 5, 5);
  one.node.fire('pointerup');
  assert.deepEqual(order(), ['two', 'one']);
  s.layer.arrive('chat-1', [part('two', 2)]);
  assert.deepEqual(order(), ['one', 'two']);
  // Focus moving into a frame is the person using that widget.
  ready(s, one);
  s.document.activeElement = one.iframe;
  for (const handler of s.win.listeners.blur) handler({});
  assert.deepEqual(order(), ['two', 'one']);
  assert.deepEqual(s.layer.records().map((item) => item.id), ['two', 'one']);
});

test('minimize turns the window into a bar with the widget text, and restore, a click on the bar and close work', async () => {
  const s = setup({ desktop: true });
  const entry = await open(s, 'cart', 1, { detachable: true });
  ready(s, entry);
  say(s, entry, { type: 'bar', text: 'Total 48.00' });
  const place = [entry.x, entry.y];
  byAction(entry.titleBar, 'minimize').fire('click');
  assert.equal(entry.node.attributes['data-state'], 'minimized');
  assert.equal(entry.node.className, 'w-min');
  assert.equal(entry.node.style.width, `${BAR_WIDTH}px`);
  assert.equal(entry.node.style.height, `${BAR_HEIGHT}px`);
  assert.deepEqual([entry.x, entry.y], place);
  const head = entry.headHost.children;
  assert.deepEqual(head.map((node) => classes(node)[0]), ['icon', 'w-name', 'w-bar-t', 'w-sp', 'w-wc']);
  assert.equal(head[2].textContent, 'Total 48.00');
  assert.deepEqual(head[4].children.map((node) => node.attributes['data-widget-action']), ['restore', 'detach', 'close']);
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'state', state: 'minimized', detached: false });
  // The frame stays in the page, so the widget keeps its state.
  assert.equal(entry.iframe.parentNode, entry.body);
  byAction(entry.headHost, 'restore').fire('click');
  assert.equal(entry.node.attributes['data-state'], 'expanded');
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'state', state: 'expanded', detached: false });
  byAction(entry.titleBar, 'minimize').fire('click');
  // A press and a release on the bar, outside its buttons, restores.
  pointer(entry.node, 'pointerdown', 20, 20);
  const shield = find(s.layer.element, (node) => node.className === 'w-capture');
  pointer(shield, 'pointerup', 20, 20);
  assert.equal(entry.node.attributes['data-state'], 'expanded');
  // The bar drags like a window and a drag does not restore it.
  byAction(entry.titleBar, 'minimize').fire('click');
  pointer(entry.node, 'pointerdown', 20, 20);
  pointer(find(s.layer.element, (node) => node.className === 'w-capture'), 'pointermove', 80, 90);
  pointer(find(s.layer.element, (node) => node.className === 'w-capture'), 'pointerup', 80, 90);
  assert.equal(entry.node.attributes['data-state'], 'minimized');
  assert.deepEqual([entry.x, entry.y], [place[0] + 60, place[1] + 70]);
  byAction(entry.headHost, 'close').fire('click');
  assert.equal(s.layer.has('chat-1:cart'), false);
  assert.equal(s.layer.windows().length, 0);
  assert.equal(entry.node, null);
  assert.equal(entry.iframe, null);
  assert.equal(JSON.parse(s.world.win.store.get(STORAGE_KEY)).items.length, 0);
});

test('Escape on a window minimizes it and the buttons of a restored bar stay real buttons', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  let prevented = 0;
  entry.node.fire('keydown', { key: 'Enter' });
  assert.equal(entry.node.attributes['data-state'], 'expanded');
  entry.node.fire('keydown', { key: 'Escape', preventDefault: () => { prevented += 1; } });
  assert.equal(entry.node.attributes['data-state'], 'minimized');
  assert.equal(prevented, 1);
  assert.equal(all(entry.node).filter((node) => node.attributes['data-widget-action']).every((node) => node.tagName === 'BUTTON' && node.attributes.type === 'button'), true);
  assert.equal(entry.node.attributes.tabindex, '-1');
});

test('a widget can minimize, restore and close itself, and the text of its bar is cut at 60 characters', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  ready(s, entry);
  say(s, entry, { type: 'minimize' });
  assert.equal(entry.minimized, true);
  say(s, entry, { type: 'bar', text: 'x'.repeat(100) });
  assert.equal(entry.barText.length, 60);
  say(s, entry, { type: 'restore' });
  assert.equal(entry.minimized, false);
  s.win.emit({}, { onem1nd: 1, type: 'close' });
  assert.equal(s.layer.has('chat-1:cart'), true, 'a message from another window is dropped');
  say(s, entry, { type: 'close' });
  assert.equal(s.layer.has('chat-1:cart'), false);
});

test('what a widget sends reaches the app with the widget it came from', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  s.document.activeElement = entry.iframe;
  ready(s, entry);
  say(s, entry, { type: 'send', text: ' Option B ' });
  assert.deepEqual(s.sent, [{ body: 'Option B', item: { assetId: asset(1), id: 'cart', label: 'Widget cart', chatId: 'chat-1' } }]);
});

// ---- own chrome

test('a widget with its own chrome has no container, border or title bar, and the size it asked for', async () => {
  const s = setup({ desktop: true });
  const entry = await open(s, 'player', 1, { chrome: 'own', width: 340, height: 420, barWidth: 330, barHeight: 48, detachable: true });
  ready(s, entry);
  say(s, entry, { type: 'controls', minimize: true, close: true, detach: true });
  assert.equal(entry.node.className, 'w-win w-own');
  assert.equal(entry.node.attributes['data-chrome'], 'own');
  assert.equal(entry.headHost.children.length, 0);
  assert.equal(entry.body.className, 'w-body w-bare');
  assert.deepEqual([entry.node.style.width, entry.node.style.height], ['340px', '420px']);
  assert.deepEqual([entry.iframe.style.width, entry.iframe.style.height, entry.iframe.style.background], ['340px', '420px', 'transparent']);
  assert.equal(entry.iframe.attributes.sandbox.includes('allow-same-origin'), false);
  // Minimized, the host sizes the frame to the bar the widget asked for and tells it.
  say(s, entry, { type: 'minimize' });
  assert.deepEqual([entry.node.style.width, entry.node.style.height], ['330px', '48px']);
  assert.deepEqual([entry.iframe.style.width, entry.iframe.style.height], ['330px', '48px']);
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'state', state: 'minimized', detached: false });
  assert.equal(entry.headHost.children.length, 0);
  s.win.advance(CONTROLS_WAIT_MS + 1);
  assert.equal(entry.fallback, false);
  say(s, entry, { type: 'restore' });
  assert.deepEqual([entry.iframe.style.width, entry.iframe.style.height], ['340px', '420px']);
  // The widget asked to detach: the app does it only when it can.
  say(s, entry, { type: 'detach' });
  await tick(); await tick();
  assert.equal(s.detached.length, 1);
  assert.equal(s.detached[0].chrome, 'own');
});

test('the drag handle of an own-chrome widget moves the window through its drag messages, under the overlay', async () => {
  const s = setup();
  const entry = await open(s, 'player', 1, { chrome: 'own', width: 340, height: 420 });
  ready(s, entry);
  say(s, entry, { type: 'controls', minimize: true, close: true });
  const start = [entry.x, entry.y];
  say(s, entry, { type: 'drag', phase: 'start', screenX: 500, screenY: 300 });
  assert.ok(find(s.layer.element, (node) => node.className === 'w-capture'));
  say(s, entry, { type: 'drag', phase: 'move', screenX: 450, screenY: 340 });
  assert.deepEqual([entry.x, entry.y], [start[0] - 50, start[1] + 40]);
  assert.equal(classes(entry.node).includes('lift'), true);
  say(s, entry, { type: 'drag', phase: 'move', screenX: -9000, screenY: 9000 });
  assert.deepEqual([entry.x, entry.y], [0, 900 - 420]);
  say(s, entry, { type: 'drag', phase: 'end', screenX: -9000, screenY: 9000 });
  assert.equal(find(s.layer.element, (node) => node.className === 'w-capture'), null);
  assert.equal(JSON.parse(s.world.win.store.get(STORAGE_KEY)).items[0].y, 480);
  // A drag message with a phase the kit does not send, or no numbers, is dropped.
  say(s, entry, { type: 'drag', phase: 'wander', screenX: 1, screenY: 1 });
  say(s, entry, { type: 'drag', phase: 'start', screenX: 'a', screenY: 1 });
  assert.equal(find(s.layer.element, (node) => node.className === 'w-capture'), null);
});

test('an own-chrome widget that does not declare its buttons within 3 seconds of ready gets the default container', async () => {
  const s = setup();
  const entry = await open(s, 'player', 1, { chrome: 'own', width: 340, height: 420 });
  const before = [entry.node.style.width, entry.node.style.height];
  ready(s, entry);
  s.win.advance(2900);
  assert.equal(entry.fallback, false);
  assert.equal(entry.node.className, 'w-win w-own');
  // An incomplete declaration does not count.
  say(s, entry, { type: 'controls', minimize: true, close: false });
  s.win.advance(200);
  assert.equal(entry.fallback, true);
  assert.equal(entry.node.className, 'w-win');
  assert.equal(entry.node.attributes['data-chrome'], 'default');
  assert.deepEqual(entry.titleBar.children.map((node) => classes(node)[0]), ['icon', 'w-name', 'w-sp', 'w-ctl', 'w-wc']);
  assert.deepEqual(entry.titleBar.children[4].children.map((node) => node.attributes['data-widget-action']), ['minimize', 'close']);
  // The container wraps the frame, which keeps the size of the widget and stays in the same body.
  assert.deepEqual([entry.iframe.style.width, entry.iframe.style.height], ['340px', '420px']);
  assert.deepEqual([entry.node.style.width, entry.node.style.height], [`${340 + 26}px`, `${420 + 66}px`]);
  assert.notDeepEqual([entry.node.style.width, entry.node.style.height], before);
  assert.equal(entry.iframe.parentNode, entry.body);
  assert.ok(entry.x + 366 <= 1440 && entry.y + 486 <= 900);
});

test('an own-chrome widget that declares minimize and close in time keeps no container', async () => {
  const s = setup();
  const entry = await open(s, 'player', 1, { chrome: 'own', width: 340, height: 420 });
  ready(s, entry);
  say(s, entry, { type: 'controls', minimize: true, close: true });
  s.win.advance(10_000);
  assert.equal(entry.fallback, false);
  assert.equal(entry.node.className, 'w-win w-own');
});

// ---- the frame fails, loads and updates

test('a widget whose frame cannot be had shows the failed line in a container with a close button', async () => {
  const s = setup({ failMint: true });
  const entry = await open(s, 'cart', 1);
  assert.equal(entry.state, 'failed');
  assert.equal(entry.node.attributes['data-widget-load'], 'failed');
  assert.equal(entry.body.children.some((node) => classes(node).includes('w-fail')), true);
  assert.equal(entry.body.textContent, text('en', 'widgetFailed'));
  byAction(entry.titleBar, 'close').fire('click');
  assert.equal(s.layer.windows().length, 0);
  const own = setup({ failMint: true });
  const player = await open(own, 'player', 1, { chrome: 'own' });
  assert.equal(player.node.attributes['data-chrome'], 'default');
});

test('a window shows the loading placeholder until its widget is ready', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  assert.equal(entry.body.children.some((node) => classes(node).includes('w-load')), true);
  assert.equal(entry.iframe.style.visibility, 'hidden');
  ready(s, entry);
  assert.equal(entry.body.children.some((node) => classes(node).includes('w-load')), false);
  assert.equal(entry.iframe.style.visibility, '');
  assert.deepEqual(entry.iframe.posted[0].type, 'init');
  assert.equal(entry.iframe.posted[0].display, 'floating');
  assert.equal(entry.iframe.posted[0].chrome, 'default');
});

test('a newer part with the same widget id in the same chat reloads the open window and keeps its place and state', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1, { controls: [{ id: 'reload', kind: 'button', icon: 'refresh' }] });
  ready(s, entry);
  byAction(entry.titleBar, 'minimize').fire('click');
  pointer(entry.node, 'pointerdown', 10, 10);
  const shield = find(s.layer.element, (node) => node.className === 'w-capture');
  pointer(shield, 'pointermove', 60, 70);
  pointer(shield, 'pointerup', 60, 70);
  const place = [entry.x, entry.y];
  const oldFrame = entry.iframe;
  s.layer.arrive('chat-1', [part('cart', 2, { controls: [{ id: 'reload', kind: 'button', icon: 'refresh' }] })]);
  assert.equal(s.layer.windows().length, 1);
  assert.equal(oldFrame.parentNode, null, 'the old frame is gone');
  await tick();
  assert.equal(s.entry('chat-1:cart'), entry);
  assert.equal(entry.assetId, asset(2));
  assert.notEqual(entry.iframe, oldFrame);
  assert.equal(entry.iframe.attributes.src, `${ORIGIN}/widget-frame/${'2'.padStart(64, '0')}`);
  assert.equal(entry.minimized, true);
  assert.deepEqual([entry.x, entry.y], place);
  // The same file again changes nothing, and the same id in another chat is another window.
  s.layer.arrive('chat-1', [part('cart', 2)]);
  await tick();
  assert.equal(s.minted, 2);
  await open(s, 'cart', 3, {}, 'chat-2');
  assert.equal(s.layer.windows().length, 2);
  // A message of the old frame that comes late is not taken.
  s.win.emit(oldFrame.contentWindow, { onem1nd: 1, type: 'close' });
  assert.equal(s.layer.has('chat-1:cart'), true);
});

// ---- persistence

test('the open set, places, sizes, minimized state and bar text come back after a reload', async () => {
  const world = dom();
  const first = setup({ world });
  const one = await open(first, 'cart', 1, { width: 500, height: 320 });
  const two = await open(first, 'timer', 2, { chrome: 'own', width: 230, height: 150, barWidth: 300, barHeight: 40 });
  ready(first, one);
  say(first, one, { type: 'bar', text: 'Total 48.00' });
  byAction(one.titleBar, 'minimize').fire('click');
  pointer(two.node, 'pointerdown', 0, 0);
  first.layer.dispose();
  const saved = JSON.parse(world.win.store.get(STORAGE_KEY));
  assert.equal(saved.v, 1);
  assert.deepEqual(saved.items.map((item) => item.id), ['cart', 'timer']);
  const second = setup({ world: dom() });
  second.world.win.store.set(STORAGE_KEY, world.win.store.get(STORAGE_KEY));
  second.layer.restore();
  await tick();
  assert.equal(second.layer.windows().length, 2);
  const cart = second.entry('chat-1:cart');
  assert.deepEqual([cart.x, cart.y, cart.minimized, cart.barText], [one.x, one.y, true, 'Total 48.00']);
  assert.equal(cart.widget.width, 500);
  assert.equal(cart.iframe.attributes.sandbox, 'allow-scripts');
  const timer = second.entry('chat-1:timer');
  assert.deepEqual([timer.x, timer.y, timer.widget.chrome, timer.widget.barWidth], [two.x, two.y, 'own', 300]);
  assert.deepEqual(second.layer.records().map((item) => item.id), ['cart', 'timer']);
  // A widget that arrived while the app was closed is not reopened by its history, and a restored window is not opened twice.
  second.layer.restore();
  assert.equal(second.layer.windows().length, 2);
});

test('a widget saved as detached is remembered and not drawn in the window', async () => {
  const world = dom();
  world.win.store.set(STORAGE_KEY, JSON.stringify({ v: 1, items: [
    { chatId: 'chat-1', assetId: asset(1), id: 'timer', label: 'Timer', widget: { width: 230, height: 150 }, x: 40, y: 60, minimized: false, detached: true, barText: '' },
    { chatId: 'chat-1', assetId: asset(2), id: 'cart', label: 'Cart', widget: {}, x: 40, y: 60, minimized: false, detached: false, barText: '' },
  ] }));
  const s = setup({ world });
  s.layer.restore();
  await tick();
  assert.equal(s.layer.windows().length, 1);
  assert.deepEqual(s.layer.records().map((item) => [item.id, item.detached]), [['timer', true], ['cart', false]]);
  assert.equal(s.minted, 1);
});

test('storage that is empty, damaged, wrong or blocked leaves the app working', async () => {
  for (const raw of [null, '{', 'null', '[]', JSON.stringify({ v: 2, items: [] }), JSON.stringify({ v: 1, items: [{ chatId: 'c', assetId: 'nope.html', id: 'x', x: 1, y: 1 }, null, 7, { chatId: 'c', assetId: asset(1), id: 'Bad Id', x: 1, y: 1 }, { chatId: 'c', assetId: asset(1), id: 'ok', x: 'a', y: 1 }] })]) {
    const world = dom();
    if (raw !== null) world.win.store.set(STORAGE_KEY, raw);
    const s = setup({ world });
    s.layer.restore();
    assert.equal(s.layer.windows().length, 0, String(raw));
  }
  const blocked = setup({ storage: 'throws' });
  blocked.layer.restore();
  const entry = await open(blocked, 'cart', 1);
  byAction(entry.titleBar, 'minimize').fire('click');
  byAction(entry.headHost, 'close').fire('click');
  assert.equal(blocked.layer.windows().length, 0);
  const none = setup({ world: { ...dom(), storage: null } });
  none.layer.restore();
  await open(none, 'cart', 1);
  const noStorage = dom();
  Object.defineProperty(noStorage.win, 'localStorage', { get() { throw new Error('no storage here'); } });
  const lone = createWidgetLayer(noStorage.document, { window: noStorage.win, api: null, t: (key) => text('en', key), mint: async () => `${ORIGIN}/widget-frame/${'1'.repeat(64)}` });
  lone.restore();
  lone.arrive('chat-1', [part('cart', 1)]);
  assert.equal(lone.windows().length, 1);
});

test('the layer is disposed with the app and its frames go with it', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  const frame = entry.iframe;
  s.layer.dispose();
  assert.equal(frame.parentNode, null);
  assert.equal(s.layer.element.parentNode, null);
  s.layer.arrive('chat-1', [part('other', 2)]);
  assert.equal(s.layer.windows().length, 0);
  assert.equal(s.win.listeners.resize.length, 0);
});

test('the labels follow the language of the app', async () => {
  let language = 'en';
  const world = dom();
  const layer = createWidgetLayer(world.document, { window: world.win, api: null, t: (key) => text(language, key), language: () => language, storage: () => world.storage, mint: async () => `${ORIGIN}/widget-frame/${'1'.repeat(64)}` });
  layer.arrive('chat-1', [part('cart', 1)]);
  await tick();
  const entry = layer.entry('chat-1:cart');
  assert.equal(byAction(entry.titleBar, 'minimize').attributes['aria-label'], 'Minimize');
  language = 'es';
  layer.relabel();
  assert.equal(byAction(entry.titleBar, 'minimize').attributes['aria-label'], 'Minimizar');
  assert.equal(byAction(entry.titleBar, 'close').attributes['aria-label'], 'Cerrar');
});

// ---- the strip under a package widget, and the menu of a floating widget

const PKG = '00000009-6f4e-4a4b-9a4c-2f1d3c5b7a90.m1w';
let hashSeq = 0;
const nextHash = () => (++hashSeq).toString(16).padStart(64, 'c');
const SITES = ['https://stream.example.fm', 'https://cdn.example.fm'];
const REASON = 'To play the stations you pick.';
const ENVELOPE = { contract: 'hivem1nd-gui-v3', meta: { requestId: 'r1', readAt: '2026-11-18T10:00:00.000Z', eventCursor: 0, sync: 'local' }, data: {} };
const STRIP_HEIGHT = 118;

// A page whose strips have a height of their own, an api that stores the sites it is given and a mint that answers what the service would.
function packageSetup({ readOnly = false, answer = {}, desktop = false, world = sharedDom(), bridgeExtra = {} } = {}) {
  const hash = nextHash();
  const puts = [];
  const calls = [];
  let granted = [];
  let decided = false;
  let count = 0;
  let putFails = false;
  const api = createApi({
    location: { origin: ORIGIN, pathname: '/', search: '', hash: '#session=token-1' },
    history: { state: null, replaceState() {} },
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (init.method === 'PUT' && putFails) return new Response(JSON.stringify({ error: { code: 'unavailable', message: 'The service is busy.' } }), { status: 503, headers: { 'content-type': 'application/json' } });
      if (init.method === 'PUT') { const body = JSON.parse(init.body); puts.push(body); granted = body.network; decided = true; }
      if (init.method === 'GET' && String(url).endsWith('/widgets/grants')) {
        const grants = decided ? [{ hash, name: 'Radio', network: granted, at: '2026-11-18T10:00:00.000Z', by: 'desktop' }] : [];
        return new Response(JSON.stringify({ ...ENVELOPE, data: { grants } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify(ENVELOPE), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  world.Node.prototype.getBoundingClientRect = function box() {
    if (this.attributes['data-widget-strip']) return { left: 0, top: 0, width: 440, height: this.children.length ? STRIP_HEIGHT : 0 };
    if (this.tagName === 'IFRAME') return { left: 800, top: 200, width: 416, height: 200 };
    return this.rect;
  };
  const s = setup({
    world, api, readOnly, desktop, bridgeExtra,
    mint: async () => {
      count += 1;
      return { url: `${ORIGIN}/widget-frame/${String(count).padStart(64, '0')}/index.html`, package: true, permissions: { network: SITES, networkReason: REASON }, granted, decided, ...answer };
    },
  });
  // `serve` is what another page or the phone stored; `sync` is the page reading it, as it does on the stream's event.
  return {
    ...s, api, hash, puts, calls, mints: () => count,
    serve: (network) => { granted = network; decided = true; },
    sync: () => reconcileAccess(api, [hash]),
    failPut: () => { putFails = true; },
  };
}

const packagePart = (hash, id = 'radio', widget = {}) => ({ ...part(id, 9, { width: 440, height: 300, ...widget }), assetId: PKG, hash, package: true, permissions: { network: SITES, networkReason: REASON } });
const stripOf = (entry) => find(entry.node, (node) => node.attributes['data-widget-strip'] === 'true');
const askOf = (entry) => find(entry.node, (node) => node.attributes['data-widget-access'] === 'ask');
const lineOf = (entry) => find(entry.node, (node) => node.attributes['data-widget-access'] === 'refused');
const press_ = (entry, action) => find(entry.node, (node) => node.attributes['data-action'] === action).fire('click');
const settle = async () => { for (let n = 0; n < 8; n += 1) await tick(); };

async function openPackage(s, widget = {}, id = 'radio') {
  s.layer.arrive('chat-1', [packagePart(s.hash, id, widget)]);
  await tick();
  const entry = s.layer.entry(`chat-1:${id}`);
  ready(s, entry);
  return entry;
}

test('the request sits under the body inside the window, with the flat class, once the widget is shown', async () => {
  const s = packageSetup();
  s.layer.arrive('chat-1', [packagePart(s.hash)]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  assert.equal(stripOf(entry), null, 'not while it loads');
  assert.equal(entry.node.style.height, '300px');
  ready(s, entry);
  const strip = stripOf(entry);
  assert.ok(strip);
  assert.deepEqual(entry.node.children.map((node) => node.className), ['w-headhost', 'w-body', 'w-strip flat'], 'the head, the body, then the strip');
  assert.equal(strip.parentNode, entry.node);
  assert.ok(classes(askOf(entry)).includes('flat'));
  assert.equal(askOf(entry).children[0].textContent, 'Widget radio needs the internet to play the stations you pick.');
  assert.equal(entry.iframe.parentNode, entry.body, 'the frame stays in the body');
});

test('the window grows by the height of the strip and the frame keeps its size; the saved set does not change', async () => {
  const s = packageSetup();
  const entry = await openPackage(s, { width: 440, height: 300 });
  assert.equal(entry.node.style.width, '440px');
  assert.equal(entry.node.style.height, `${300 + STRIP_HEIGHT}px`);
  assert.equal(entry.iframe.style.width, 'calc(100% - 24px)', 'the frame is laid out the same inside a body that kept its size');
  assert.equal(entry.iframe.style.height, 'calc(100% - 24px)');
  assert.equal(s.layer.records()[0].h, 300, 'what is saved leaves the strip out');
  assert.equal(s.layer.records()[0].w, 440);
  assert.deepEqual(Object.keys(JSON.parse(s.world.storage.getItem(STORAGE_KEY)).items[0]).sort(), ['barText', 'chatId', 'assetId', 'h', 'id', 'key', 'label', 'minimized', 'detached', 'w', 'widget', 'x', 'y'].sort());
});

test('the window stays inside the layer when the strip makes it taller than the room under it', async () => {
  const s = packageSetup();
  s.layer.arrive('chat-1', [packagePart(s.hash, 'radio', { width: 440, height: 600 })]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  entry.y = 250;
  ready(s, entry);
  assert.equal(entry.node.style.height, `${600 + STRIP_HEIGHT}px`);
  assert.equal(entry.y, 900 - 600 - STRIP_HEIGHT, 'moved up by what it grew');
  assert.equal(entry.node.style.top, `${900 - 600 - STRIP_HEIGHT}px`);
});

test('a minimized window has no strip, and it is back when the window is restored', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  assert.ok(stripOf(entry));
  s.layer.minimize('chat-1:radio');
  assert.equal(stripOf(entry), null);
  assert.equal(entry.node.className, 'w-min');
  assert.equal(entry.node.style.height, `${BAR_HEIGHT}px`);
  assert.equal(entry.node.children.some((node) => node.attributes['data-widget-strip']), false);
  s.layer.restoreWindow('chat-1:radio');
  assert.ok(stripOf(entry));
  assert.equal(entry.node.style.height, `${300 + STRIP_HEIGHT}px`);
});

test('after the person answers the line or nothing takes the request\'s place, and the window gives the room back', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  press_(entry, 'widget-not-now');
  await settle();
  assert.deepEqual(s.puts, [{ network: [] }]);
  assert.equal(s.mints(), 1, 'nothing was granted before, so the frame stays');
  assert.ok(lineOf(entry));
  assert.ok(classes(lineOf(entry)).includes('flat'));
  assert.equal(lineOf(entry).textContent, 'Runs without the internetChange');
  press_(entry, 'widget-change');
  assert.ok(askOf(entry));
  assert.equal(s.puts.length, 1, 'Change stores nothing');
  press_(entry, 'widget-allow');
  press_(entry, 'widget-allow');
  await settle();
  assert.deepEqual(s.puts.at(-1), { network: SITES });
  assert.equal(s.puts.length, 2, 'the second press did nothing');
  assert.equal(s.mints(), 2, 'minted again with the sites');
  const next = s.layer.entry('chat-1:radio');
  assert.notEqual(next.iframe.attributes.src, `${ORIGIN}/widget-frame/${'1'.padStart(64, '0')}/index.html`);
  ready(s, next);
  assert.equal(stripOf(next), null, 'allowed: nothing under the widget');
  assert.equal(next.node.style.height, '300px');
  assert.equal(next.node.style.top, entry.node.style.top, 'the window kept its place');
});

test('a window that was minimized, moved or has a bar text keeps them when it starts again with the sites', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  say(s, entry, { type: 'bar', text: 'Morning jazz' });
  const place = { x: entry.x, y: entry.y };
  press_(entry, 'widget-allow');
  await settle();
  const again = s.layer.entry('chat-1:radio');
  assert.equal(again, entry, 'the same window');
  assert.equal(again.barText, 'Morning jazz');
  assert.deepEqual({ x: again.x, y: again.y }, place);
  assert.equal(s.mints(), 2);
});

test('a widget with its own design gets the same strip under its frame, and the frame keeps its size', async () => {
  const s = packageSetup();
  const entry = await openPackage(s, { chrome: 'own', width: 340, height: 280 });
  say(s, entry, { type: 'controls', minimize: true, close: true });
  assert.equal(entry.node.className, 'w-win w-own');
  const strip = stripOf(entry);
  assert.ok(strip, 'the strip sits under the frame');
  assert.equal(entry.node.style.height, `${280 + STRIP_HEIGHT}px`);
  assert.equal(entry.iframe.style.width, '340px');
  assert.equal(entry.iframe.style.height, '280px');
  assert.equal(entry.node.children.at(-1), strip);
  s.layer.minimize('chat-1:radio');
  assert.equal(stripOf(entry), null, 'its own bar has none');
  assert.equal(entry.node.style.height, '48px');
});

test('a widget that failed shows no strip, and one that is not a package never has one', async () => {
  const s = packageSetup();
  s.layer.arrive('chat-1', [packagePart(s.hash)]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  entry.iframe.fire('error');
  assert.equal(entry.state, 'failed');
  assert.equal(stripOf(entry), null);
  assert.equal(entry.node.style.height, '300px');
  s.layer.arrive('chat-1', [part('plain', 1, { width: 420, height: 300 })]);
  await tick();
  const plain = s.layer.entry('chat-1:plain');
  ready(s, plain);
  assert.equal(stripOf(plain), null);
  assert.equal(plain.node.style.height, '300px');
});

test('a credential that cannot change settings sees the request in the window with its buttons off', async () => {
  const s = packageSetup({ readOnly: true });
  const entry = await openPackage(s);
  const buttons = all(askOf(entry)).filter((node) => node.tagName === 'BUTTON');
  assert.deepEqual(buttons.map((node) => node.attributes.disabled), ['', '']);
  press_(entry, 'widget-allow');
  await settle();
  assert.deepEqual(s.puts, []);
});

test('a window kept from the last session learns the hash of its package from the message that is read, and then has its strip', async () => {
  const s = packageSetup();
  const { hash: _hash, ...bare } = packagePart(s.hash);
  s.layer.arrive('chat-1', [bare]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  ready(s, entry);
  assert.equal(stripOf(entry), null, 'with no hash there is no one to ask for');
  assert.equal(entry.hash, null);
  s.layer.know('chat-1', [{ assetId: PKG, id: 'other', hash: s.hash }, { assetId: asset(7), id: 'radio', hash: s.hash }, { assetId: PKG, id: 'radio', hash: 'short' }]);
  assert.equal(entry.hash, null, 'a part that is not this window\'s, or has no valid hash, teaches nothing');
  s.layer.know('chat-1', [{ assetId: PKG, id: 'radio', hash: s.hash }]);
  assert.equal(entry.hash, s.hash);
  assert.ok(askOf(entry));
  s.layer.know('chat-1', [{ assetId: PKG, id: 'radio', hash: s.hash }]);
  assert.equal(all(entry.node).filter((node) => node.attributes['data-widget-access'] === 'ask').length, 1);
});

test('a right-click in a floating widget opens the menu at the frame\'s place plus the point, and a choice of the widget goes back to the frame', async () => {
  const s = packageSetup();
  const entry = await openPackage(s, { height: 300 });
  const items = [{ id: 'favorite', text: 'Add to favorites', icon: 'check' }];
  say(s, entry, { type: 'menu', x: 40, y: 30, items });
  assert.equal(s.document.querySelectorAll('[data-context-menu]').length, 0, 'the frame is not the active element');
  // The frame takes the focus as its message arrives: the page looks again 50 ms later and opens the menu then.
  s.document.activeElement = entry.iframe;
  s.win.advance(49);
  assert.equal(s.document.querySelectorAll('[data-context-menu]').length, 0);
  s.win.advance(1);
  const menu = s.document.querySelector('[data-context-menu]');
  assert.ok(menu);
  assert.equal(menu.style.left, '840px');
  assert.equal(menu.style.top, '230px');
  assert.deepEqual(menu.children.map((node) => (classes(node).includes('context-rule') ? '--' : node.textContent)), ['Add to favorites', '--', 'Permissions', 'Export']);
  menu.children[0].fire('click');
  assert.deepEqual(entry.iframe.posted.at(-1), { onem1nd: 1, type: 'menu-select', id: 'favorite' });
  assert.equal(s.document.querySelector('[data-context-menu]'), null);
});

test('Permissions in the menu of a floating widget asks again, opens the dialog with what is granted and stores the change on Done', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  s.document.activeElement = entry.iframe;
  say(s, entry, { type: 'menu', x: 5, y: 5, items: [] });
  const menu = s.document.querySelector('[data-context-menu]');
  assert.deepEqual(menu.children.map((node) => node.textContent), ['Permissions', 'Export']);
  const before = s.mints();
  menu.children[0].fire('click');
  await settle();
  assert.equal(s.mints(), before + 1, 'the answer in hand may be old, so it is asked for again first');
  const dialog = s.document.querySelector('dialog');
  assert.ok(dialog.open);
  const toggles = all(dialog).filter((node) => node.attributes.role === 'switch');
  assert.deepEqual(toggles.map((node) => node.attributes['aria-checked']), ['false', 'false']);
  toggles[1].fire('click');
  find(dialog, (node) => node.attributes['data-action'] === 'widget-done').fire('click');
  await settle();
  assert.deepEqual(s.puts, [{ network: ['https://cdn.example.fm'] }]);
  assert.equal(s.mints(), before + 2, 'the frame starts again with the site');
});

test('Export in the menu of a floating widget reads the package of the widget in its chat', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  s.document.activeElement = entry.iframe;
  say(s, entry, { type: 'menu', x: 5, y: 5, items: [] });
  const menu = s.document.querySelector('[data-context-menu]');
  menu.children[1].fire('click');
  await settle();
  const read = s.calls.find((call) => String(call.url).endsWith('/package'));
  assert.equal(read.url, `${ORIGIN}/api/v1/chats/chat-1/widgets/${PKG}/package`);
});

test('the menu goes when the window closes or the frame is dropped', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  s.document.activeElement = entry.iframe;
  say(s, entry, { type: 'menu', x: 5, y: 5, items: [] });
  assert.ok(s.document.querySelector('[data-context-menu]'));
  s.layer.close('chat-1:radio');
  assert.equal(s.document.querySelector('[data-context-menu]'), null);
  const other = await openPackage(s, {}, 'other');
  s.document.activeElement = other.iframe;
  say(s, other, { type: 'menu', x: 5, y: 5, items: [] });
  assert.ok(s.document.querySelector('[data-context-menu]'));
  say(s, other, { type: 'close' });
  assert.equal(s.document.querySelector('[data-context-menu]'), null);
});

test('a hash the package part does not carry gives a window no Permissions in its menu, and Export is still there', async () => {
  const s = packageSetup();
  const { hash: _hash, ...bare } = packagePart(s.hash);
  s.layer.arrive('chat-1', [bare]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  ready(s, entry);
  s.document.activeElement = entry.iframe;
  say(s, entry, { type: 'menu', x: 5, y: 5, items: [{ id: 'a', text: 'A' }] });
  const menu = s.document.querySelector('[data-context-menu]');
  assert.deepEqual(menu.children.map((node) => (classes(node).includes('context-rule') ? '--' : node.textContent)), ['A', '--', 'Export']);
});

// ---- the corrections of the full QA

const HASH_OF_MINT = 'ab'.repeat(32);
const detachButton = (entry) => byAction(entry.titleBar, 'detach');

async function detachOne(s, id = 'cart', number = 1) {
  const entry = await open(s, id, number, { detachable: true });
  ready(s, entry);
  detachButton(entry).fire('click');
  await settle();
  assert.equal(entry.detached, true);
  assert.equal(entry.node, null);
  return entry;
}

const PKG_TWO = '0000000a-6f4e-4a4b-9a4c-2f1d3c5b7a90.m1w';

// A desktop that records what it is asked, in order, and lets the test play the events its windows send.
function recordingDesktop(over = {}) {
  const order = [];
  const specs = [];
  const reloads = [];
  const listeners = [];
  const bridgeExtra = {
    detach: async (spec) => { order.push('detach'); specs.push(spec); return { ok: true }; },
    close: async (key) => { order.push(`close:${key}`); },
    reload: async (request) => { order.push('reload'); reloads.push(request); return true; },
    onEvent: (listener) => { listeners.push(listener); return () => {}; },
    ...over,
  };
  return { order, specs, reloads, bridgeExtra, emit: (event) => { for (const listener of listeners) listener(event); } };
}

// A mint that answers a single-file widget at once and holds the answer for every other file until the test lets it go.
function heldMints() {
  const held = new Map();
  let count = 0;
  const mint = async (_api, _chat, assetId) => {
    count += 1;
    const url = `${ORIGIN}/widget-frame/${String(count).padStart(64, '0')}`;
    if (assetId === asset(1)) return url;
    return new Promise((resolve) => held.set(assetId, () => resolve(assetId === PKG_TWO
      ? { url: `${url}/index.html`, package: true, hash: HASH_OF_MINT, permissions: { network: SITES, networkReason: REASON }, granted: [], decided: false }
      : url)));
  };
  return { mint, held, release: (assetId) => held.get(assetId)?.() };
}

test('a detached widget replaced by a new version closes its desktop window and detaches again with the whole new description at the same place', async () => {
  const desk = recordingDesktop();
  const mints = heldMints();
  const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra, mint: mints.mint });
  const entry = await detachOne(s);
  assert.equal(desk.specs.length, 1);
  assert.equal(desk.specs[0].permissions, false);
  desk.emit({ type: 'state', chatId: 'chat-1', id: 'cart', minimized: false, barText: '', x: 310, y: 205 });
  desk.order.length = 0;

  const next = { ...part('cart', 2, { detachable: true, width: 520, height: 380, controls: [{ id: 'go', kind: 'button', icon: 'play' }] }), label: 'Cart two', hash: HASH_OF_MINT };
  s.layer.arrive('chat-1', [next]);
  await settle();
  assert.equal(entry.assetId, asset(2), 'the entry follows the new file at once');
  assert.deepEqual(desk.order, [], 'nothing is sent to the desktop until the new address is minted');
  mints.release(asset(2));
  await settle();
  assert.deepEqual(desk.order, ['close:chat-1:cart', 'detach'], 'the old window closes, then the new one opens');
  const [, spec] = desk.specs;
  assert.deepEqual([spec.id, spec.chatId, spec.assetId, spec.label, spec.width, spec.height], ['cart', 'chat-1', asset(2), 'Cart two', 520, 380]);
  assert.deepEqual(spec.controls.map((control) => control.id), ['go']);
  assert.deepEqual([spec.x, spec.y], [310, 205], 'at the place the old window had');
  assert.match(spec.frameUrl, /\/widget-frame\/0+3$/);
  assert.deepEqual(desk.reloads, [], 'a new version is not a reload of the address');
  assert.equal(entry.detached, true);
  assert.equal(s.layer.windows().length, 0);

  // The same file again changes nothing.
  s.layer.arrive('chat-1', [next]);
  await settle();
  assert.equal(desk.specs.length, 2);
  assert.deepEqual(desk.order, ['close:chat-1:cart', 'detach']);
});

test('two replacements whose mints answer in either order leave the latest version, with its title, controls, size and Permissions flag', async () => {
  for (const order of [[PKG_TWO, asset(2)], [asset(2), PKG_TWO]]) {
    const desk = recordingDesktop();
    const mints = heldMints();
    const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra, mint: mints.mint });
    const entry = await detachOne(s);
    desk.order.length = 0;
    s.layer.arrive('chat-1', [{ ...part('cart', 2, { detachable: true, width: 300, height: 200 }), label: 'Version two' }]);
    await settle();
    s.layer.arrive('chat-1', [{ ...part('cart', 9, { detachable: true, width: 640, height: 480, controls: [{ id: 'go', kind: 'button', icon: 'play' }] }), assetId: PKG_TWO, label: 'Version three', hash: HASH_OF_MINT }]);
    await settle();
    for (const asset_ of order) { mints.release(asset_); await settle(); }
    const name = JSON.stringify(order);
    assert.equal(entry.assetId, PKG_TWO, name);
    assert.deepEqual(desk.order, ['close:chat-1:cart', 'detach'], `${name}: one new window and no other`);
    const spec = desk.specs.at(-1);
    assert.deepEqual([spec.assetId, spec.label, spec.width, spec.height, spec.permissions], [PKG_TWO, 'Version three', 640, 480, true], name);
    assert.deepEqual(spec.controls.map((control) => control.id), ['go'], name);
    assert.equal(entry.detached, true, name);
  }
});

test('a replacement that cannot be delivered brings the widget back to the app', async () => {
  const closed = [];
  const desk = recordingDesktop({ close: async (key) => { closed.push(key); }, detach: async (spec) => { if (spec.assetId === asset(2)) throw new Error('the desktop refused'); return { ok: true }; } });
  const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra });
  const entry = await detachOne(s);
  closed.length = 0;
  s.layer.arrive('chat-1', [part('cart', 2, { detachable: true })]);
  await settle();
  assert.equal(entry.detached, false);
  assert.ok(entry.node && entry.iframe, 'a window in the layer with a frame of its own');
  assert.equal(entry.assetId, asset(2));
  assert.equal(closed.at(-1), 'chat-1:cart', 'the desktop window is closed');
  assert.equal(JSON.parse(s.world.storage.getItem(STORAGE_KEY)).items[0].detached, false);
});

test('an answer from a detached window names the file its frame was opened for, never the one the entry holds when it arrives', async () => {
  const desk = recordingDesktop();
  const mints = heldMints();
  const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra, mint: mints.mint });
  await detachOne(s);
  s.layer.arrive('chat-1', [part('cart', 2, { detachable: true })]);
  await settle();
  assert.equal(s.layer.entry('chat-1:cart').assetId, asset(2), 'the replacement is pending');
  desk.emit({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'from the old window', assetId: asset(1) });
  assert.deepEqual(s.sent, [{ body: 'from the old window', item: { assetId: asset(1), id: 'cart', label: 'Widget cart', chatId: 'chat-1' } }], 'the old window answers for the old file');
  desk.emit({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'no file named' });
  desk.emit({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'a file that is not one', assetId: '../x' });
  assert.equal(s.sent.length, 1, 'an answer that names no file is dropped');
  mints.release(asset(2));
  await settle();
  desk.emit({ type: 'send', chatId: 'chat-1', id: 'cart', text: 'from the new window', assetId: asset(2) });
  assert.equal(s.sent.at(-1).item.assetId, asset(2));

  // A frame in the layer answers for the file it was minted for as well.
  const here = setup();
  const floating = await open(here, 'cart', 1);
  ready(here, floating);
  here.document.activeElement = floating.iframe;
  floating.assetId = asset(2);
  say(here, floating, { type: 'send', text: 'hello' });
  assert.deepEqual(here.sent.map((entry) => entry.item.assetId), [asset(1)]);
});

test('a detached window whose address is replaced because the sites changed is reloaded, and a replacement still waiting stays a replacement', async () => {
  const desk = recordingDesktop();
  const s = packageSetup({ desktop: true, bridgeExtra: desk.bridgeExtra });
  s.layer.arrive('chat-1', [packagePart(s.hash, 'radio', { detachable: true })]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  ready(s, entry);
  detachButton(entry).fire('click');
  await settle();
  assert.equal(entry.detached, true);
  desk.order.length = 0;
  s.serve(['https://stream.example.fm']);
  await s.sync();
  await settle();
  assert.deepEqual(desk.order, ['reload'], 'the same version: the address alone');
  assert.equal(desk.reloads[0].key, 'chat-1:radio');
  s.sync();
  await settle();
  assert.deepEqual(desk.order, ['reload'], 'an equal list asks for nothing');
});

test('when the desktop cannot load a new address for the sites that changed, whatever the reason, its window is closed and the widget comes back to the app with a fresh frame', async () => {
  for (const failure of ['throws', 'false', 'no reload']) {
    const closed = [];
    const bridgeExtra = { close: (key) => { closed.push(key); } };
    if (failure === 'throws') bridgeExtra.reload = async () => { throw new Error('the window is gone'); };
    else if (failure === 'false') bridgeExtra.reload = async () => false;
    else bridgeExtra.reload = undefined;
    const s = packageSetup({ desktop: true, bridgeExtra });
    s.layer.arrive('chat-1', [packagePart(s.hash, 'radio', { detachable: true })]);
    await tick();
    const entry = s.layer.entry('chat-1:radio');
    ready(s, entry);
    detachButton(entry).fire('click');
    await settle();
    assert.equal(entry.detached, true, failure);
    const before = s.mints();
    s.serve(['https://stream.example.fm']);
    await s.sync();
    await settle();
    assert.equal(entry.detached, false, failure);
    assert.ok(entry.node && entry.iframe, `${failure}: a window in the layer again, with a frame of its own`);
    assert.deepEqual(closed, ['chat-1:radio'], `${failure}: the desktop window is closed`);
    assert.ok(s.mints() > before, `${failure}: minted after the change`);
    assert.equal(JSON.parse(s.world.storage.getItem(STORAGE_KEY)).items[0].detached, false);
  }
});

test('a detached package whose frame cannot be loaded again after the access changed comes back to the app instead of running on the old policy', async () => {
  const closed = [];
  const s = packageSetup({ desktop: true, bridgeExtra: { close: (key) => { closed.push(key); }, reload: async () => { throw new Error('the window is gone'); } } });
  s.layer.arrive('chat-1', [packagePart(s.hash, 'radio', { detachable: true })]);
  await tick();
  const entry = s.layer.entry('chat-1:radio');
  ready(s, entry);
  detachButton(entry).fire('click');
  await settle();
  assert.equal(entry.detached, true);
  const before = s.mints();
  s.serve(['https://stream.example.fm']);
  await s.sync();
  await settle();
  assert.equal(entry.detached, false);
  assert.ok(entry.iframe && entry.node);
  assert.deepEqual(closed, ['chat-1:radio']);
  assert.ok(s.mints() > before, 'a fresh frame was minted');
});

test('what is stored is told to every frame that shows the package: a changed list mints again, an equal one mints nothing and draws the strip again', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  const heard = [];
  const other = [];
  const stopOne = onAccessChange(s.hash, (change) => heard.push(change));
  const stopTwo = onAccessChange(s.hash, (change) => other.push(change));
  assert.ok(askOf(entry), 'nothing was answered yet');
  const first = entry.iframe;
  const before = s.mints();

  s.serve(['https://stream.example.fm']);
  await s.sync();
  await settle();
  assert.deepEqual(heard, [{ hash: s.hash, network: ['https://stream.example.fm'], decided: true }]);
  assert.deepEqual(other, heard, 'every subscriber of the hash hears it');
  assert.equal(s.mints(), before + 1, 'the sites differ from the ones the frame was minted with');
  assert.notEqual(entry.iframe, first);
  assert.notEqual(entry.iframe.attributes.src, first.attributes.src);
  ready(s, entry);
  assert.equal(askOf(entry), null, 'the person has answered');

  // The same list again: nothing is minted and the frame stays.
  const second = entry.iframe;
  await s.sync();
  await settle();
  assert.equal(s.mints(), before + 1);
  assert.equal(entry.iframe, second);
  assert.equal(heard.length, 2, 'it was told, and found nothing that differs');

  // A refusal that leaves nothing granted from a list that had a site is a change; from an empty list it is not, and still draws the line.
  s.serve([]);
  await s.sync();
  await settle();
  assert.equal(s.mints(), before + 2);
  ready(s, entry);
  assert.ok(lineOf(entry), 'a record with no site: the line that says it runs without');
  const third = entry.iframe;
  s.serve([]);
  await s.sync();
  await settle();
  assert.equal(entry.iframe, third, 'an equal list mints nothing');
  assert.ok(lineOf(entry), 'and the strip is drawn again from the state');
  stopOne();
  stopTwo();
});

test('two pages\' changes in a row both reach a frame, and a stream that comes back tells every frame what is stored', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  const before = s.mints();
  s.serve(['https://stream.example.fm']);
  await s.sync();
  await settle();
  ready(s, entry);
  s.serve(SITES);
  await s.sync();
  await settle();
  assert.equal(s.mints(), before + 2, 'each change minted again');
  assert.deepEqual(entry.minted, SITES, 'the frame was minted with the second list');
  ready(s, entry);
  assert.equal(askOf(entry), null);

  // The stream was cut and a change happened while it was away: it is read again for every hash that a frame shows.
  s.serve(['https://cdn.example.fm']);
  await reconcileAccess(s.api);
  await settle();
  assert.equal(s.mints(), before + 3);
  assert.deepEqual(entry.minted, ['https://cdn.example.fm']);
});

test('a change this page failed to store does not hide another page\'s change from the frame', async () => {
  const s = packageSetup();
  const entry = await openPackage(s);
  const before = s.mints();
  s.failPut();
  press_(entry, 'widget-allow');
  await settle();
  assert.equal(s.mints(), before, 'nothing was stored, nothing is told');
  assert.ok(askOf(entry));
  s.serve(['https://stream.example.fm']);
  await s.sync();
  await settle();
  assert.equal(s.mints(), before + 1, 'the event of the other page reaches the frame');
  ready(s, entry);
  assert.equal(askOf(entry), null);
});

test('a strip drawn while the page could not change settings is drawn again, enabled, once it can: on relabel and on know', async () => {
  const state = { readOnly: true };
  const s = packageSetup({ readOnly: () => state.readOnly, desktop: true, answer: { hash: HASH_OF_MINT } });
  s.world.storage.setItem(STORAGE_KEY, JSON.stringify({
    v: 1,
    items: [{
      key: 'chat-1:radio', chatId: 'chat-1', assetId: PKG, id: 'radio', label: 'Radio',
      widget: { chrome: 'default', width: 440, height: 300, detachable: true, controls: [], barWidth: 330, barHeight: 48 },
      x: 100, y: 100, w: 440, h: 300, minimized: false, detached: false, barText: '',
    }],
  }));
  s.layer.restore();
  await settle();
  const entry = s.layer.entry('chat-1:radio');
  ready(s, entry);
  const allow = () => find(entry.node, (node) => node.attributes['data-action'] === 'widget-allow');
  assert.equal(allow().attributes.disabled, '', 'drawn while the capability was not there yet');
  state.readOnly = false;
  s.layer.relabel();
  assert.equal(allow().attributes.disabled, undefined, 'relabel draws it again');
  state.readOnly = true;
  s.layer.know('chat-1', [{ assetId: PKG, id: 'radio', hash: HASH_OF_MINT }]);
  assert.equal(allow().attributes.disabled, '', 'know draws it again with what the page can do now');
  state.readOnly = false;
  s.layer.know('chat-1', [{ assetId: PKG, id: 'radio', hash: HASH_OF_MINT }]);
  assert.equal(allow().attributes.disabled, undefined);
  const ask = askOf(entry);
  s.layer.relabel();
  assert.equal(askOf(entry), ask, 'nothing changed: the strip is left as it is');
});

test('a package window restored from the saved set gets its request, its line and its Permissions item from the mint answer, with no chat drawn', async () => {
  const s = packageSetup({ desktop: true, answer: { hash: HASH_OF_MINT } });
  s.world.storage.setItem(STORAGE_KEY, JSON.stringify({
    v: 1,
    items: [{
      key: 'chat-1:radio', chatId: 'chat-1', assetId: PKG, id: 'radio', label: 'Radio',
      widget: { chrome: 'default', width: 440, height: 300, detachable: true, controls: [], barWidth: 330, barHeight: 48 },
      x: 100, y: 100, w: 440, h: 300, minimized: false, detached: false, barText: '',
    }],
  }));
  s.layer.restore();
  await settle();
  const entry = s.layer.entry('chat-1:radio');
  assert.equal(entry.hash, HASH_OF_MINT, 'the hash comes with the address');
  ready(s, entry);
  assert.ok(askOf(entry), 'the request is there');
  s.document.activeElement = entry.iframe;
  say(s, entry, { type: 'menu', x: 5, y: 5, items: [] });
  assert.deepEqual(s.document.querySelector('[data-context-menu]').children.map((node) => node.textContent), ['Permissions', 'Export']);
  detachButton(entry).fire('click');
  await settle();
  assert.equal(s.detached[0].permissions, true, 'the desktop is told Permissions applies');
  assert.equal(JSON.parse(s.world.storage.getItem(STORAGE_KEY)).items[0].hash, undefined, 'the saved set does not change');
});

test('a floating window is never larger than the layer: held on arrival, on restore and on every resize, with its body scrolling and the frame at the size it declared', async () => {
  const s = setup();
  s.win.innerWidth = 300;
  s.win.innerHeight = 200;
  const entry = await open(s, 'big', 1, { width: 420, height: 300 });
  ready(s, entry);
  assert.deepEqual([entry.node.style.width, entry.node.style.height], ['300px', '200px']);
  assert.equal(entry.body.style.overflow, 'auto', 'the body scrolls');
  assert.deepEqual([entry.iframe.style.width, entry.iframe.style.height], ['394px', '234px'], 'the frame keeps the size the widget declared');
  assert.deepEqual([entry.x, entry.y], [0, 0]);
  assert.deepEqual([s.layer.records()[0].w, s.layer.records()[0].h], [420, 300], 'what is saved is the declared size');

  s.win.resizeTo(250, 150);
  assert.deepEqual([entry.node.style.width, entry.node.style.height], ['250px', '150px'], 'a smaller app window holds it again');
  s.win.resizeTo(1440, 900);
  assert.deepEqual([entry.node.style.width, entry.node.style.height], ['420px', '300px'], 'a large one gives its size back');
  assert.equal(entry.body.style.overflow, '');
  assert.equal(entry.iframe.style.width, 'calc(100% - 24px)');

  // A widget that draws its own window is held the same way.
  const own = await open(s, 'own', 2, { chrome: 'own', width: 500, height: 400 });
  ready(s, own);
  s.win.resizeTo(300, 200);
  assert.deepEqual([own.node.style.width, own.node.style.height], ['300px', '200px']);
  assert.equal(own.body.style.overflow, 'auto');
  assert.deepEqual([own.iframe.style.width, own.iframe.style.height], ['500px', '400px']);

  // And a window kept by the last session, restored into a small layer.
  const world = dom();
  world.win.innerWidth = 300;
  world.win.innerHeight = 200;
  world.storage.setItem(STORAGE_KEY, JSON.stringify({
    v: 1, items: [{ key: 'chat-1:old', chatId: 'chat-1', assetId: asset(5), id: 'old', label: 'Old', widget: { chrome: 'default', width: 420, height: 300 }, x: 900, y: 700, minimized: false, detached: false, barText: '' }],
  }));
  const restored = setup({ world });
  restored.layer.restore();
  await tick();
  const back = restored.entry('chat-1:old');
  assert.deepEqual([back.node.style.width, back.node.style.height, back.x, back.y], ['300px', '200px', 0, 0]);
});

test('an own design that is detachable keeps it only when it declares minimize, close and detach; the wait of 3 seconds starts once', async () => {
  const own = { chrome: 'own', width: 340, height: 330 };
  // Minimize and close alone are enough for a widget that cannot be detached.
  const plain = setup();
  const one = await open(plain, 'plain', 1, own);
  ready(plain, one);
  say(plain, one, { type: 'controls', minimize: true, close: true });
  plain.win.advance(CONTROLS_WAIT_MS + 1);
  assert.equal(one.fallback, false);

  // A detachable one that leaves detach out is given the host's container after the wait.
  const s = setup({ desktop: true });
  const entry = await open(s, 'player', 2, { ...own, detachable: true });
  ready(s, entry);
  say(s, entry, { type: 'controls', minimize: true, close: true });
  s.win.advance(CONTROLS_WAIT_MS - 1);
  assert.equal(entry.fallback, false);
  s.win.advance(1);
  assert.equal(entry.fallback, true, 'detach was not declared');
  assert.equal(entry.node.className, 'w-win');

  // The complete declaration keeps the widget's own design.
  const full = await open(s, 'full', 3, { ...own, detachable: true });
  ready(s, full);
  say(s, full, { type: 'controls', minimize: true, close: true, detach: true });
  s.win.advance(CONTROLS_WAIT_MS + 1);
  assert.equal(full.fallback, false);
  assert.equal(full.node.className, 'w-win w-own');

  // Another ready does not move the deadline: the 3 seconds count from the first one.
  const late = await open(s, 'late', 4, { ...own, detachable: true });
  ready(s, late);
  s.win.advance(2000);
  ready(s, late);
  assert.equal(late.fallback, false);
  s.win.advance(999);
  assert.equal(late.fallback, false);
  s.win.advance(1);
  assert.equal(late.fallback, true, '3000 ms after the first ready, not after the second');
});

test('Escape pressed inside the frame is Escape on that window, under the condition a menu has, and not for a widget with its own design', async () => {
  const s = setup();
  const entry = await open(s, 'cart', 1);
  ready(s, entry);
  say(s, entry, { type: 'escape' });
  assert.equal(entry.minimized, false, 'the frame is not the active element');
  s.document.activeElement = entry.iframe;
  s.document.hasFocus = () => false;
  say(s, entry, { type: 'escape' });
  assert.equal(entry.minimized, false, 'the page has no focus');
  s.document.hasFocus = () => true;
  say(s, entry, { type: 'escape' });
  assert.equal(entry.minimized, true);
  say(s, entry, { type: 'escape' });
  assert.equal(entry.minimized, true, 'a minimized window stays as it is');
  s.layer.restoreWindow('chat-1:cart');

  // A widget with its own design is minimized the same way: Escape the widget did not cancel is Escape on the window, whatever its design.
  const own = await open(s, 'own', 2, { chrome: 'own', width: 300, height: 200 });
  ready(s, own);
  say(s, own, { type: 'controls', minimize: true, close: true });
  s.document.activeElement = own.iframe;
  say(s, own, { type: 'escape' });
  assert.equal(own.minimized, true, 'a focused window with its own design minimizes too');
  assert.deepEqual(own.iframe.posted.at(-1), { onem1nd: 1, type: 'state', state: 'minimized', detached: false }, 'the widget is told through the state message, as for any minimize');
  s.layer.restoreWindow('chat-1:own');
  own.node.fire('keydown', { key: 'Escape' });
  assert.equal(own.minimized, true, 'the key on the window itself does the same');

});

// ---- a new version that arrives while a window goes to the desktop

// A mint whose answers the test lets go one call at a time. Each address names the file it was minted for; a package answer carries
// its hash, its sites and what is granted.
function gatedMints(packages = {}) {
  const calls = [];
  const mint = async (_api, _chat, assetId) => {
    const call = { assetId, release: null };
    const url = `${ORIGIN}/widget-frame/${assetId.slice(0, 8).padStart(64, '0')}`;
    const answer = packages[assetId]
      ? { url: `${url}/index.html`, package: true, hash: packages[assetId], permissions: { network: SITES, networkReason: REASON }, granted: [], decided: false }
      : url;
    calls.push(call);
    return new Promise((resolve) => { call.release = () => resolve(answer); });
  };
  const release = async (assetId) => {
    const call = calls.find((item) => item.assetId === assetId && item.release);
    const go = call.release;
    call.release = null;
    go();
    await settle();
  };
  const pending = (assetId) => calls.filter((item) => item.assetId === assetId && item.release).length;
  return { mint, calls, release, pending };
}
const frameOf = (number) => `${ORIGIN}/widget-frame/${String(number).padStart(8, '0').padStart(64, '0')}`;

test('a new version that arrives during the first detach is the one the desktop opens, with its own address', async () => {
  const desk = recordingDesktop();
  const mints = gatedMints();
  const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra, mint: mints.mint });
  s.layer.arrive('chat-1', [part('cart', 1, { detachable: true })]);
  await settle();
  await mints.release(asset(1));
  const entry = s.entry('chat-1:cart');
  ready(s, entry);
  detachButton(entry).fire('click');
  await settle();
  s.layer.arrive('chat-1', [{ ...part('cart', 2, { detachable: true }), label: 'Cart two' }]);
  await settle();
  await mints.release(asset(1));
  assert.deepEqual(desk.order, [], 'the late answer for the old file is not sent to the desktop');
  assert.equal(entry.detached, false);
  await mints.release(asset(2));
  assert.deepEqual(desk.order, ['detach']);
  const [spec] = desk.specs;
  assert.deepEqual([spec.assetId, spec.label, spec.frameUrl], [asset(2), 'Cart two', frameOf(2)]);
  assert.equal(entry.detached, true);
  assert.equal(s.layer.windows().length, 0);
  s.layer.dispose();
});

test('a new version that arrives while the desktop opens the first window replaces that window once it is open', async () => {
  let opened;
  const opening = new Promise((resolve) => { opened = resolve; });
  let first = true;
  const desk = recordingDesktop({
    detach: async (spec) => {
      desk.order.push('detach');
      desk.specs.push(spec);
      if (first) { first = false; await opening; }
      return { ok: true };
    },
  });
  const mints = gatedMints();
  const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra, mint: mints.mint });
  s.layer.arrive('chat-1', [part('cart', 1, { detachable: true })]);
  await settle();
  await mints.release(asset(1));
  const entry = s.entry('chat-1:cart');
  ready(s, entry);
  detachButton(entry).fire('click');
  await settle();
  await mints.release(asset(1));
  assert.deepEqual(desk.order, ['detach']);
  s.layer.arrive('chat-1', [{ ...part('cart', 2, { detachable: true }), label: 'Cart two' }]);
  await settle();
  opened();
  await settle();
  assert.equal(entry.detached, true);
  assert.equal(entry.node, null, 'the frame the layer began for the new file is dropped with the layer window');
  await mints.release(asset(2));
  assert.deepEqual(desk.order, ['detach', 'close:chat-1:cart', 'detach'], 'the old window closes and the new version opens');
  const spec = desk.specs.at(-1);
  assert.deepEqual([spec.assetId, spec.label, spec.frameUrl], [asset(2), 'Cart two', frameOf(2)]);
  s.layer.dispose();
});

test('a window restored to the desktop whose new version arrives first keeps the new version and its package when the restore answers late', async () => {
  const NEW_HASH = 'cd'.repeat(32);
  const desk = recordingDesktop();
  const mints = gatedMints({ [PKG_TWO]: NEW_HASH });
  const s = setup({ desktop: true, bridgeExtra: desk.bridgeExtra, mint: mints.mint });
  s.world.storage.setItem(STORAGE_KEY, JSON.stringify({
    v: 1,
    items: [{
      key: 'chat-1:cart', chatId: 'chat-1', assetId: asset(1), id: 'cart', label: 'Cart',
      widget: { chrome: 'default', width: 440, height: 300, detachable: true, controls: [], barWidth: 330, barHeight: 48 },
      x: 100, y: 100, w: 440, h: 300, minimized: false, detached: true, barText: '',
    }],
  }));
  s.layer.restore();
  await settle();
  const entry = s.entry('chat-1:cart');
  s.layer.arrive('chat-1', [{ ...part('cart', 10, { detachable: true }), assetId: PKG_TWO, label: 'Cart two', hash: NEW_HASH }]);
  await settle();
  await mints.release(PKG_TWO);
  assert.deepEqual(desk.order, ['close:chat-1:cart', 'detach']);
  await mints.release(asset(1));
  assert.deepEqual(desk.order, ['close:chat-1:cart', 'detach'], 'the late restore sends nothing to the desktop');
  assert.equal(desk.specs.at(-1).assetId, PKG_TWO);
  assert.equal(entry.hash, NEW_HASH, 'the window still listens to the package it shows');
  await reconcileAccess(async () => ({ grants: [{ hash: NEW_HASH, network: [SITES[0]] }] }), [NEW_HASH]);
  await settle();
  await mints.release(PKG_TWO);
  assert.deepEqual(desk.order, ['close:chat-1:cart', 'detach', 'reload'], 'a change of its sites reaches the window on the desktop');
  assert.equal(desk.reloads.length, 1);
  s.layer.dispose();
});
