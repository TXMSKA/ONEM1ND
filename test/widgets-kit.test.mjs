import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const SOURCE = await readFile(path.join(import.meta.dirname, '..', 'features', 'widgets', 'widget.js'), 'utf8');

// The kit runs in a context of its own with a hand-made window, document and parent: nothing of the real page is touched.
function load({ readyState = 'complete', innerWidth = 400, innerHeight = 300 } = {}) {
  const posted = [];
  const order = [];
  const parent = { postMessage: (message, target) => { order.push(message.type); posted.push({ message: JSON.parse(JSON.stringify(message)), target }); } };
  const listeners = [];
  const root = { style: { setProperty() {} }, setAttribute() {}, getBoundingClientRect: () => ({ height: 100 }) };
  const document = {
    readyState,
    documentElement: root,
    body: null,
    querySelectorAll: () => [],
    addEventListener() {},
  };
  const window = {
    parent,
    innerWidth,
    innerHeight,
    document,
    requestAnimationFrame: () => 1,
    focus: () => order.push('focus'),
    addEventListener: (type, listener, capture) => listeners.push({ type, listener, capture }),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
  };
  const timers = [];
  vm.runInNewContext(SOURCE, { window, document }, { filename: 'widget.js' });
  const flush = () => { while (timers.length) timers.shift()(); };
  const fire = (type, event) => { listeners.filter((entry) => entry.type === type).forEach((entry) => entry.listener(event)); if (type === 'keydown') flush(); };
  const fromHost = (data, source = parent) => fire('message', { source, data });
  const menus = () => posted.map((entry) => entry.message).filter((message) => message.type === 'menu');
  const rightClick = (event = {}) => {
    const click = { type: 'contextmenu', clientX: 10, clientY: 20, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...event };
    fire('contextmenu', click);
    return click;
  };
  return { window, parent, listeners, posted, order, fire, fromHost, menus, rightClick, kit: window.onem1nd };
}

const item = (id, text = `Item ${id}`, extra = {}) => ({ id, text, ...extra });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the kit listens for contextmenu on the window in the capture phase as soon as it loads, before the widget runs', () => {
  const loading = load({ readyState: 'loading' });
  const entries = loading.listeners.filter((entry) => entry.type === 'contextmenu');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].capture, true, 'the capture phase');
  assert.deepEqual(loading.posted, [], 'the page has not finished loading and the listener is already there');
  assert.equal(typeof loading.kit.menu, 'function');
  assert.equal(typeof loading.kit.onMenu, 'function');
  const done = load();
  assert.equal(done.listeners.filter((entry) => entry.type === 'contextmenu').length, 1);
  assert.deepEqual(done.posted.map((entry) => entry.message.type), ['ready']);
});

test('a right-click is cancelled and posts the menu with whole coordinates inside the window and the declared items', () => {
  const { kit, rightClick, menus, posted } = load();
  const empty = rightClick({ clientX: 12.6, clientY: 33.2 });
  assert.equal(empty.defaultPrevented, true, 'the browser menu never opens');
  assert.deepEqual(menus(), [{ onem1nd: 1, type: 'menu', x: 13, y: 33, items: [] }], 'a widget with no items still posts the menu');
  assert.equal(posted.at(-1).target, '*');

  kit.menu([item('shuffle', 'Shuffle', { icon: 'refresh' }), item('sleep', '  Sleep timer  ')]);
  rightClick({ clientX: 5, clientY: 6 });
  assert.deepEqual(menus().at(-1), { onem1nd: 1, type: 'menu', x: 5, y: 6, items: [{ id: 'shuffle', text: 'Shuffle', icon: 'refresh' }, { id: 'sleep', text: 'Sleep timer' }] });

  rightClick({ clientX: 5000, clientY: 9000 });
  assert.deepEqual([menus().at(-1).x, menus().at(-1).y], [399, 299], 'kept inside the window');
  rightClick({ clientX: -40, clientY: -1 });
  assert.deepEqual([menus().at(-1).x, menus().at(-1).y], [0, 0]);
  rightClick({ clientX: undefined, clientY: NaN });
  assert.deepEqual([menus().at(-1).x, menus().at(-1).y], [0, 0]);
  assert.ok(menus().every((message) => Number.isInteger(message.x) && Number.isInteger(message.y)));
});

test('menu keeps at most 8 valid items and drops every entry outside the limits; menu([]) clears and a later call replaces', () => {
  const { kit, rightClick, menus } = load();
  const shown = () => { rightClick(); return menus().at(-1).items; };
  const valid = Array.from({ length: 12 }, (_, index) => item(`item-${index}`));
  kit.menu(valid);
  assert.deepEqual(plain(shown().map((entry) => entry.id)), valid.slice(0, 8).map((entry) => entry.id), 'entries past the eighth are dropped');

  kit.menu([
    item('ok-one'), item('Upper'), item('-dash'), item('has space'), item(''), item('x'.repeat(65)), item('a'.repeat(64), 'longest id'),
    item('empty-text', ''), item('blank-text', '   '), item('long-text', 'x'.repeat(41)), item('edge-text', 'x'.repeat(40)),
    item('icon-long', 'Icon', { icon: 'x'.repeat(25) }), item('icon-edge', 'Icon', { icon: 'x'.repeat(24) }), item('icon-number', 'Icon', { icon: 5 }),
    { id: 'no-text' }, { text: 'no id' }, { id: 5, text: 'number id' }, { id: 'number-text', text: 5 }, null, undefined, 'text', 7, [],
  ]);
  assert.deepEqual(plain(shown().map((entry) => entry.id)), ['ok-one', 'a'.repeat(64), 'edge-text', 'icon-edge']);
  assert.equal(shown().find((entry) => entry.id === 'edge-text').text.length, 40);

  // Invalid entries do not use up the eight places.
  kit.menu([...Array.from({ length: 5 }, (_, index) => item(`bad-${index}`, '')), ...valid]);
  assert.equal(shown().length, 8);
  assert.equal(shown()[0].id, 'item-0');

  kit.menu([item('only-one')]);
  assert.deepEqual(plain(shown()), [{ id: 'only-one', text: 'Item only-one' }], 'a later call replaces the earlier one');
  kit.menu([]);
  assert.deepEqual(plain(shown()), [], 'an empty list clears');
  kit.menu([item('again')]);
  kit.menu('not a list');
  assert.deepEqual(plain(shown()), [], 'a value that is not a list leaves no items');
  kit.menu(null);
  assert.deepEqual(plain(shown()), []);
});

test('the posted items are a copy: changing what was given or what was posted changes nothing', () => {
  const { kit, rightClick, menus } = load();
  const given = [item('copy', 'Copy')];
  kit.menu(given);
  given[0].text = 'Changed';
  given.push(item('late'));
  rightClick();
  assert.deepEqual(menus().at(-1).items, [{ id: 'copy', text: 'Copy' }]);
});

test('menu-select from the host calls onMenu for a declared id and for nothing else', () => {
  const { kit, fromHost, parent } = load();
  const picked = [];
  const stop = kit.onMenu((id) => picked.push(id));
  kit.menu([item('shuffle'), item('sleep')]);

  fromHost({ onem1nd: 1, type: 'menu-select', id: 'shuffle' });
  assert.deepEqual(picked, ['shuffle']);
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'sleep' });
  assert.deepEqual(picked, ['shuffle', 'sleep']);
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'export' });
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'permissions' });
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'Shuffle' });
  fromHost({ onem1nd: 1, type: 'menu-select', id: 7 });
  fromHost({ onem1nd: 1, type: 'menu-select' });
  assert.deepEqual(picked, ['shuffle', 'sleep'], 'an id that was not declared calls nothing');

  fromHost({ onem1nd: 1, type: 'menu-select', id: 'shuffle' }, { postMessage() {} });
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'shuffle' }, null);
  fromHost({ onem1nd: 2, type: 'menu-select', id: 'shuffle' });
  fromHost({ type: 'menu-select', id: 'shuffle' });
  assert.deepEqual(picked, ['shuffle', 'sleep'], 'a message from another source, or not in the kit shape, calls nothing');
  assert.ok(parent);

  kit.menu([item('sleep')]);
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'shuffle' });
  assert.deepEqual(picked, ['shuffle', 'sleep'], 'an item that a later call removed can no longer be picked');
  kit.menu([]);
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'sleep' });
  assert.deepEqual(picked, ['shuffle', 'sleep'], 'menu([]) leaves nothing to pick');

  kit.menu([item('shuffle')]);
  stop();
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'shuffle' });
  assert.deepEqual(picked, ['shuffle', 'sleep'], 'the unsubscribe works');
  assert.equal(typeof stop, 'function');
  assert.equal(typeof kit.onMenu('not a function'), 'function', 'a listener that is not a function is ignored and still gives an unsubscribe');
});

test('every listener of onMenu is called, one that throws does not stop the others, and each has its own unsubscribe', () => {
  const { kit, fromHost } = load();
  kit.menu([item('go')]);
  const calls = [];
  kit.onMenu(() => { throw new Error('a widget bug'); });
  const stopSecond = kit.onMenu((id) => calls.push(['second', id]));
  kit.onMenu((id) => calls.push(['third', id]));
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'go' });
  assert.deepEqual(calls, [['second', 'go'], ['third', 'go']]);
  stopSecond();
  stopSecond();
  fromHost({ onem1nd: 1, type: 'menu-select', id: 'go' });
  assert.deepEqual(calls.slice(2), [['third', 'go']]);
});

test('the rest of the kit is where it was, and its source names no network and no storage', () => {
  const { kit } = load();
  assert.deepEqual(Object.keys(kit).sort(), [
    'attach', 'bar', 'close', 'controlState', 'controls', 'detach', 'dragHandle', 'menu', 'minimize', 'onControl', 'onLook', 'onMenu', 'onState', 'restore', 'send', 'state',
  ].sort());
  assert.equal(Object.isFrozen(kit), true);
  for (const word of ['fetch', 'XMLHttpRequest', 'WebSocket', 'localStorage', 'sessionStorage', 'indexedDB', 'EventSource', 'sendBeacon', 'importScripts']) {
    assert.equal(new RegExp(`\\b${word}\\b`).test(SOURCE), false, `the kit names ${word}`);
  }
});

test('the kit relays Escape, in the bubble phase and only when the widget did not use it, and nothing else the person types', () => {
  const { listeners, fire, posted } = load();
  const keys = listeners.filter((entry) => entry.type === 'keydown');
  assert.equal(keys.length, 1);
  assert.equal(keys[0].capture, false, 'the bubble phase: the widget gets the key first');
  const escapes = () => posted.map((entry) => entry.message).filter((message) => message.type === 'escape');

  fire('keydown', { type: 'keydown', key: 'Escape', defaultPrevented: false });
  assert.deepEqual(escapes(), [{ onem1nd: 1, type: 'escape' }], 'nothing but the type travels');
  assert.equal(posted.at(-1).target, '*');

  fire('keydown', { type: 'keydown', key: 'Escape', defaultPrevented: true });
  assert.equal(escapes().length, 1, 'a widget that cancelled the event keeps it');

  // The widget's own handler runs after the kit's on the same window and consumes the key: the kit reads the event once it ended.
  listeners.push({ type: 'keydown', capture: false, listener: (event) => { if (event.key === 'Escape') event.defaultPrevented = true; } });
  fire('keydown', { type: 'keydown', key: 'Escape', defaultPrevented: false });
  assert.equal(escapes().length, 1, 'a handler of the widget registered after the kit keeps the key');

  for (const key of ['Enter', 'a', 'Esc', 'Tab', 'ArrowLeft', ' ', 'F1', 'escape']) fire('keydown', { type: 'keydown', key, defaultPrevented: false });
  assert.equal(escapes().length, 1, 'no other key is relayed');
  assert.deepEqual(posted.map((entry) => entry.message.type), ['ready', 'escape']);
});

test('a right-click takes the focus for the frame before it asks for the menu, and a window that cannot be focused still asks', () => {
  const { rightClick, order, menus } = load();
  rightClick();
  assert.deepEqual(order.slice(-2), ['focus', 'menu'], 'the focus first, then the request');
  rightClick({ clientX: 1, clientY: 2 });
  assert.deepEqual(order.slice(-2), ['focus', 'menu']);

  const stuck = load();
  stuck.window.focus = () => { throw new Error('no focus here'); };
  const click = stuck.rightClick();
  assert.equal(click.defaultPrevented, true);
  assert.equal(stuck.menus().length, 1, 'the menu is asked for anyway');
  assert.equal(menus().length, 2);
});

test('every fence of the guide labelled JSON is a complete JSON value, and the guide says Escape minimizes a window whatever its design', async () => {
  const guide = await readFile(path.join(import.meta.dirname, '..', 'features', 'widgets', 'widgets.md'), 'utf8');
  const fences = [...guide.matchAll(/^```json\r?\n([\s\S]*?)^```/gm)].map((match) => match[1]);
  assert.ok(fences.length >= 7);
  for (const fence of fences) assert.doesNotThrow(() => JSON.parse(fence), fence.slice(0, 80));
  assert.match(guide, /a focused floating window minimizes, one with its own design included/);
});
