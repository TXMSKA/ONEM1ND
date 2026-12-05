import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { text } from '../gui/app/i18n.mjs';
import { checkedMenuItems } from '../gui/app/widgets.mjs';
import {
  accessOf, createAccessStrip, exportName, onAccessChange, openPermissions, openWidgetActions, openWidgetMenu, reasonText, reconcileAccess, renderAsk,
  renderFileCard, renderRefused, saveWidgetFile, setAccess, showPermissions, showWidgetNotice, sizeText,
} from '../gui/app/widget-access.mjs';
import { all, classes, dom, find, tick } from './widgets-dom.mjs';

const ORIGIN = 'http://app.test';
const HASH = 'ab'.repeat(32);
const ASSET = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.m1w';
const REASON = 'To get the forecast for the days you ask for.';
const SITES = ['https://forecast.example.com', 'https://radar.example.org', 'https://*.tiles.example.net', 'https://alerts.example.org:8443', 'https://stations.example.com'];
const MORE = ['https://tides.example.com', 'https://uv.example.org', 'https://pollen.example.org'];
const ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
const t = (key, values) => text('en', key, values);
const settle = async () => { for (let n = 0; n < 30; n += 1) await tick(); };

const ENVELOPE = { contract: 'hivem1nd-gui-v3', meta: { requestId: 'r1', readAt: '2026-11-18T10:00:00.000Z', eventCursor: 0, sync: 'local' }, data: {} };

// The page, an api that answers the grants route (or fails it) and the package route, and what the browser was asked to hold.
function setup({ fail = false, bytes = ZIP, disposition = 'attachment; filename="Radio.m1w"' } = {}) {
  const world = dom();
  const calls = [];
  const made = [];
  const released = [];
  // What the service holds: a grant record per hash, set by a PUT and read by the grants route.
  const stored = new Map();
  const api = createApi({
    location: { origin: ORIGIN, pathname: '/', search: '', hash: '#session=token-1' },
    history: { state: null, replaceState() {} },
    createObjectURL: (blob) => { made.push(blob); return `blob:${made.length}`; },
    revokeObjectURL: (address) => released.push(address),
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (String(url).endsWith('/package')) {
        if (bytes === null) return new Response('missing', { status: 404 });
        return new Response(bytes, { status: 200, headers: { 'content-type': 'application/zip', 'content-disposition': disposition } });
      }
      if (fail) return new Response(JSON.stringify({ error: { code: 'unavailable', message: 'The service is busy.' } }), { status: 503, headers: { 'content-type': 'application/json' } });
      if (init.method === 'PUT') stored.set(String(url).split('/').pop(), JSON.parse(init.body).network);
      if (init.method === 'GET' && String(url).endsWith('/widgets/grants')) {
        const grants = [...stored].map(([hash, network]) => ({ hash, name: 'Radio', network, at: '2026-11-18T10:00:00.000Z', by: 'desktop' }));
        return new Response(JSON.stringify({ ...ENVELOPE, data: { grants } }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify(ENVELOPE), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { ...world, api, calls, made, released, stored, puts: () => calls.filter((call) => call.init.method === 'PUT'), reads: () => calls.filter((call) => String(call.url).endsWith('/widgets/grants') && call.init.method === 'GET') };
}

const minted = (over = {}) => ({
  url: `${ORIGIN}/widget-frame/${'cd'.repeat(32)}/index.html`, package: true, permissions: { network: SITES, networkReason: REASON }, granted: [], decided: false, ...over,
});

const buttons = (root) => all(root).filter((node) => node.tagName === 'BUTTON');
const byAction = (root, action) => find(root, (node) => node.attributes['data-action'] === action);
const texts = (root, tag) => all(root).filter((node) => node.tagName === tag.toUpperCase()).map((node) => node.textContent);
const chipsOf = (root) => all(root).filter((node) => classes(node).includes('w-chip') && !classes(node).includes('more'));

// ---- the state of the request

test('accessOf says none, ask, refused or allowed from what the service answered', () => {
  assert.equal(accessOf(minted()), 'ask');
  assert.equal(accessOf(minted({ decided: true, granted: [] })), 'refused');
  assert.equal(accessOf(minted({ decided: true, granted: ['https://radar.example.org'] })), 'allowed');
  assert.equal(accessOf(minted({ package: false })), 'none');
  assert.equal(accessOf(minted({ permissions: { network: [], networkReason: null } })), 'none');
  assert.equal(accessOf({ url: 'x' }), 'none');
  assert.equal(accessOf(null), 'none');
  assert.equal(accessOf(undefined), 'none');
});

// ---- the request

test('the sentence is built from elements: the name in bold, what it needs, and the reason with its first letter lowered', () => {
  const { document } = setup();
  const ask = renderAsk(document, { language: 'en', name: '<img src=x>Forecast', reason: REASON, sites: SITES });
  const sentence = find(ask, (node) => node.tagName === 'P');
  assert.equal(sentence.textContent, '<img src=x>Forecast needs the internet to get the forecast for the days you ask for.');
  const bold = sentence.children.filter((node) => node.tagName === 'B');
  assert.equal(bold.length, 1);
  assert.equal(bold[0].textContent, '<img src=x>Forecast', 'the name is text, never markup');
  assert.equal(all(ask).some((node) => node.tagName === 'IMG'), false);
  assert.equal(sentence.children.length, 2, 'a bold name and one piece of text');
  const spanish = renderAsk(document, { language: 'es', name: 'Pronóstico', reason: 'Para obtener el pronóstico.', sites: SITES });
  assert.equal(find(spanish, (node) => node.tagName === 'P').textContent, 'Pronóstico necesita internet para obtener el pronóstico.');
  assert.deepEqual(buttons(spanish).map((node) => node.textContent), ['Ahora no', 'Permitir']);
  assert.equal(find(renderAsk(document, { language: 'en', name: 'Forecast', reason: '', sites: SITES }), (node) => node.tagName === 'P').textContent, 'Forecast needs the internet');
});

test('the reason is the author\'s sentence, or the one of the app\'s language, else the English one', () => {
  assert.equal(reasonText('  To get it. ', 'es'), 'To get it.');
  const both = { en: 'To get the forecast.', es: 'Para obtener el pronóstico.' };
  assert.equal(reasonText(both, 'es'), 'Para obtener el pronóstico.');
  assert.equal(reasonText(both, 'en'), 'To get the forecast.');
  assert.equal(reasonText(both, 'fr'), 'To get the forecast.');
  assert.equal(reasonText({ es: 'Solo en español.' }, 'en'), '');
  assert.equal(reasonText(null, 'en'), '');
  assert.equal(reasonText(7, 'en'), '');
});

test('five sites at most show as chips, then +N with the rest, never above +99, and sites show without https://', () => {
  const { document } = setup();
  const sites = (count) => Array.from({ length: count }, (_, index) => `https://site${index + 1}.example.com`);
  for (const [count, shown, more] of [[1, 1, null], [5, 5, null], [6, 5, '+1'], [16, 5, '+11'], [120, 5, '+99']]) {
    const ask = renderAsk(document, { language: 'en', name: 'Forecast', reason: REASON, sites: sites(count) });
    assert.equal(chipsOf(ask).length, shown, `${count} sites`);
    const button = byAction(ask, 'widget-more-sites');
    assert.equal(button?.textContent ?? null, more, `${count} sites`);
    if (button) assert.equal(button.attributes['aria-label'], 'More sites');
  }
  const ask = renderAsk(document, { language: 'en', name: 'Forecast', reason: REASON, sites: SITES });
  assert.deepEqual(chipsOf(ask).map((node) => node.textContent), ['forecast.example.com', 'radar.example.org', '*.tiles.example.net', 'alerts.example.org:8443', 'stations.example.com']);
  assert.equal(all(ask).some((node) => node.textContent.includes('https://')), false);
});

test('the list of all the sites opens over the request and closes with Escape, a press outside or a second press of the button', () => {
  const { document } = setup();
  const sites = [...SITES, ...MORE];
  const ask = renderAsk(document, { language: 'en', name: 'Forecast', reason: REASON, sites });
  document.body.append(ask);
  const more = byAction(ask, 'widget-more-sites');
  const listOf = () => find(ask, (node) => classes(node).includes('w-sitelist'));
  assert.equal(listOf(), null);
  more.fire('click');
  assert.ok(listOf());
  assert.equal(more.attributes['aria-expanded'], 'true');
  assert.equal(listOf().attributes.role, 'dialog');
  assert.equal(find(listOf(), (node) => classes(node).includes('w-sitelist-t')).textContent, '8 sites');
  assert.deepEqual(texts(listOf(), 'li'), sites.map((site) => site.replace('https://', '')));
  document.fire('pointerdown', { target: find(listOf(), (node) => node.tagName === 'LI') });
  assert.ok(listOf(), 'a press inside the list keeps it');
  let stopped = false;
  document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() { stopped = true; } });
  assert.equal(listOf(), null, 'Escape closes it');
  assert.equal(stopped, true, 'and only it: Escape does not reach a window under it');
  assert.equal(more.attributes['aria-expanded'], 'false');
  more.fire('click');
  document.fire('pointerdown', { target: document.body });
  assert.equal(listOf(), null, 'a press outside closes it');
  more.fire('click');
  assert.ok(listOf());
  more.fire('click');
  assert.equal(listOf(), null, 'a second press of the button closes it');
  more.fire('click');
  document.fire('pointerdown', { target: more });
  assert.ok(listOf(), 'the press on the button itself is the toggle, not an outside press');
  document.fire('keydown', { key: 'a', preventDefault() {} });
  assert.ok(listOf(), 'another key leaves it');
  ask.closeList();
  assert.equal(listOf(), null);
  assert.equal((document.listeners.keydown ?? []).length, 0, 'no listener is left on the page');
  assert.equal((document.listeners.pointerdown ?? []).length, 0);
});

test('a list left open when the request is taken out of the page lets go of the page\'s listeners on the next press', () => {
  const { document } = setup();
  const ask = renderAsk(document, { language: 'en', name: 'Forecast', reason: REASON, sites: [...SITES, ...MORE] });
  Object.defineProperty(ask, 'isConnected', { get: () => false });
  byAction(ask, 'widget-more-sites').fire('click');
  document.fire('keydown', { key: 'x' });
  assert.equal((document.listeners.keydown ?? []).length, 0);
});

// ---- Allow, Not now, Change

function strip(world, over = {}) {
  const drawn = [];
  const made = createAccessStrip(world.document, {
    api: world.api, name: 'Forecast', hash: HASH, language: () => 'en', readOnly: () => false, onDraw: (shown) => drawn.push(shown), ...over,
  });
  world.document.body.append(made.node);
  return { strip: made, drawn };
}

test('Allow stores every declared site once, even when it is pressed twice', async () => {
  const world = setup();
  const { strip: made } = strip(world);
  made.update(minted());
  const heard = [];
  const stop = onAccessChange(HASH, (change) => heard.push(change));
  const allow = byAction(made.node, 'widget-allow');
  allow.fire('click');
  allow.fire('click');
  await settle();
  assert.equal(world.puts().length, 1);
  const [put] = world.puts();
  assert.equal(put.url, `${ORIGIN}/api/v1/widgets/grants/${HASH}`);
  assert.deepEqual(JSON.parse(put.init.body), { network: SITES });
  assert.equal(put.init.headers.Authorization, 'Bearer token-1');
  assert.deepEqual(heard, [{ hash: HASH, network: SITES, decided: true }]);
  stop();
  // Once the answer is in, a new press is a new store.
  byAction(made.node, 'widget-allow').fire('click');
  await settle();
  assert.equal(world.puts().length, 2);
});

test('Not now stores an empty list, and Change shows the request again and stores nothing', async () => {
  const world = setup();
  const { strip: made } = strip(world);
  made.update(minted());
  byAction(made.node, 'widget-not-now').fire('click');
  await settle();
  assert.deepEqual(world.puts().map((put) => JSON.parse(put.init.body)), [{ network: [] }]);
  made.update(minted({ decided: true, granted: [] }), { settled: true });
  assert.equal(made.state(), 'refused');
  assert.equal(find(made.node, (node) => classes(node).includes('w-off')).textContent, 'Runs without the internetChange');
  assert.equal(find(made.node, (node) => classes(node).includes('w-ask')), null);
  byAction(made.node, 'widget-change').fire('click');
  assert.ok(find(made.node, (node) => classes(node).includes('w-ask')), 'the request is back');
  assert.equal(find(made.node, (node) => classes(node).includes('w-off')), null);
  assert.equal(world.puts().length, 1, 'Change stores nothing');
  // A new answer from the service ends what the person was looking at.
  made.update(minted({ decided: true, granted: [] }), { settled: true });
  assert.ok(find(made.node, (node) => classes(node).includes('w-off')));
});

test('with something granted, or no site declared, nothing shows under the widget', () => {
  const world = setup();
  const { strip: made, drawn } = strip(world);
  made.update(minted({ decided: true, granted: ['https://radar.example.org'] }));
  assert.equal(made.shown(), false);
  assert.equal(made.node.children.length, 0);
  made.update(minted({ package: false }));
  assert.equal(made.shown(), false);
  made.update(null);
  assert.equal(made.state(), 'none');
  assert.deepEqual(drawn, [false, false, false]);
});

test('a PUT that fails leaves the request where it was and shows the notice', async () => {
  const world = setup({ fail: true });
  const { strip: made } = strip(world);
  made.update(minted());
  const heard = [];
  const stop = onAccessChange(HASH, (change) => heard.push(change));
  byAction(made.node, 'widget-allow').fire('click');
  await settle();
  stop();
  assert.equal(world.puts().length, 1);
  assert.deepEqual(heard, [], 'nobody is told of a change that was not stored');
  assert.equal(made.state(), 'ask');
  assert.ok(find(made.node, (node) => classes(node).includes('w-ask')));
  const notice = find(world.document.body, (node) => node.attributes['data-widget-notice'] === 'error');
  assert.equal(notice.textContent, t('widgetAccessFailed'));
  // The press can be repeated: the guard is let go.
  byAction(made.node, 'widget-allow').fire('click');
  await settle();
  assert.equal(world.puts().length, 2);
});

test('setAccess refuses a hash or a list that is not one and shows the notice in the language it is given', async () => {
  const world = setup({ fail: true });
  assert.equal(await setAccess(world.api, 'short', []), false);
  assert.equal(await setAccess(world.api, HASH, 'all'), false);
  assert.equal(world.puts().length, 0);
  assert.equal(await setAccess(world.api, HASH, ['https://a.example', 'https://a.example', 7], { document: world.document, language: 'es' }), false);
  assert.deepEqual(JSON.parse(world.puts()[0].init.body), { network: ['https://a.example'] });
  assert.equal(find(world.document.body, (node) => node.attributes['data-widget-notice'] === 'error').textContent, 'No se pudo guardar el permiso.');
});

test('every frame of a package hears the stored list once the write has succeeded, and one that unsubscribed hears nothing', async () => {
  const world = setup();
  const one = [];
  const two = [];
  const other = [];
  const stopOne = onAccessChange(HASH, (change) => one.push([change.network, change.decided]));
  const stopTwo = onAccessChange(HASH, (change) => two.push([change.network, change.decided]));
  const stopOther = onAccessChange('cd'.repeat(32), (change) => other.push(change.network));
  const stopBroken = onAccessChange(HASH, () => { throw new Error('a frame that fails'); });
  assert.equal(await setAccess(world.api, HASH, ['https://a.example']), true);
  assert.deepEqual(one, [[['https://a.example'], true]]);
  assert.deepEqual(two, [[['https://a.example'], true]]);
  assert.deepEqual(other, []);
  assert.equal(world.reads().length, 1, 'the grants are read once for the change');
  stopOne();
  assert.equal(await setAccess(world.api, HASH, []), true);
  assert.equal(one.length, 1);
  assert.deepEqual(two.at(-1), [[], true], 'a refusal is a record with no site');
  stopTwo();
  stopOther();
  stopBroken();
  assert.equal(typeof onAccessChange('x', null), 'function');
});

// ---- reconcileAccess: one function reads what is stored and tells every frame

const EVENT_HASH = 'ef'.repeat(32);
const OTHER_HASH = 'cd'.repeat(32);
const record = (hash, network) => ({ hash, name: 'Radio', network, at: '2026-11-18T10:00:00.000Z', by: 'desktop' });
// A request that answers the grants route from a list the test sets, and counts its reads.
function reader(grants = []) {
  const read = { grants, calls: 0, fail: false, hold: null };
  read.request = async (method, route) => {
    assert.deepEqual([method, route], ['GET', '/widgets/grants']);
    read.calls += 1;
    if (read.hold) await read.hold;
    if (read.fail) throw new Error('unreachable');
    return { data: { grants: read.grants } };
  };
  return read;
}

test('no marker is left in the access module, and the stream reaches reconcileAccess in the three places', async () => {
  const source = await readFile(new URL('../gui/app/widget-access.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /OWN_MS|noteAccessEvent|notifyAccess|Date\.now\(\)|\bown\.(set|get|delete)\(/, 'no five-second marker, no notice that skips a source');
  const main = await readFile(new URL('../gui/app/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /event\?\.name === "widget\.access\.changed"\) void reconcileAccess\(app\.api, \[dataOf\(event\)\.hash\]\)/, 'the stream event for a hash');
  assert.match(main, /async function recheckTracked\(app\) \{\r?\n[^\n]*\r?\n  void reconcileAccess\(app\.api\);/, 'every time the stream opens or resets, for every hash');
  assert.match(main, /event\?\.name === "stream\.ready"\) \{ await recheckTracked\(app\)/, 'the stream opened');
  // The reset branch also records a service restart (the stop-all notice) and reads the stop-all record; it still goes through recheckTracked.
  assert.match(main, /event\?\.name === "stream\.reset"\) \{[^{}]*\bawait recheckTracked\(app\)/, 'the stream was reset');
  assert.equal([...main.matchAll(/reconcileAccess\(/g)].length, 2, 'the event, and the opening and the reset through one function');
});

test('reconcileAccess reads the grants once and tells every subscriber of each hash with the sites of its record, or with none and decided false', async () => {
  const read = reader([record(EVENT_HASH, ['https://a.example', 'https://b.example'])]);
  const heard = { first: [], second: [], none: [] };
  const stops = [
    onAccessChange(EVENT_HASH, (change) => heard.first.push(change)),
    onAccessChange(EVENT_HASH, (change) => heard.second.push(change)),
    onAccessChange(OTHER_HASH, (change) => heard.none.push(change)),
    onAccessChange(EVENT_HASH, () => { throw new Error('a frame that fails'); }),
  ];
  await reconcileAccess(read.request);
  assert.equal(read.calls, 1, 'one read for every hash that has subscribers');
  assert.deepEqual(heard.first, [{ hash: EVENT_HASH, network: ['https://a.example', 'https://b.example'], decided: true }]);
  assert.deepEqual(heard.second, heard.first, 'one frame failing does not keep the others from hearing');
  assert.deepEqual(heard.none, [{ hash: OTHER_HASH, network: [], decided: false }], 'a hash with no record');

  await reconcileAccess(read.request, [EVENT_HASH]);
  assert.equal(read.calls, 2);
  assert.equal(heard.first.length, 2);
  assert.equal(heard.none.length, 1, 'only the hashes asked for');
  await reconcileAccess(read.request, [OTHER_HASH.toUpperCase(), 'abc', 5, null]);
  assert.equal(read.calls, 2, 'a value that is not a hash asks for nothing');
  stops[0]();
  await reconcileAccess(read.request, [EVENT_HASH]);
  assert.equal(heard.first.length, 2, 'a frame that went away hears nothing');
  assert.equal(heard.second.length, 3);
  for (const stop of stops) stop();
  const before = read.calls;
  await reconcileAccess(read.request, [EVENT_HASH]);
  assert.equal(read.calls, before, 'with no subscriber of the hash there is nothing to tell and nothing is read');
});

test('a read that fails changes nothing and the next call tries again', async () => {
  const read = reader([record(EVENT_HASH, ['https://a.example'])]);
  const heard = [];
  const stop = onAccessChange(EVENT_HASH, (change) => heard.push(change));
  read.fail = true;
  await reconcileAccess(read.request, [EVENT_HASH]);
  assert.deepEqual(heard, []);
  read.fail = false;
  read.grants = 'not a list';
  await reconcileAccess(read.request, [EVENT_HASH]);
  assert.deepEqual(heard, [], 'an answer that is not a list of grants is a failed read');
  read.grants = [record(EVENT_HASH, ['https://a.example'])];
  await reconcileAccess(read.request, [EVENT_HASH]);
  assert.equal(heard.length, 1);
  stop();
});

test('one call runs at a time: a call that arrives meanwhile is run once, after it, for everything asked meanwhile', async () => {
  const read = reader([record(EVENT_HASH, ['https://a.example']), record(OTHER_HASH, [])]);
  const heard = [];
  const stops = [onAccessChange(EVENT_HASH, (change) => heard.push('event')), onAccessChange(OTHER_HASH, (change) => heard.push('other'))];
  let release;
  read.hold = new Promise((resolve) => { release = resolve; });
  const first = reconcileAccess(read.request, [EVENT_HASH]);
  const second = reconcileAccess(read.request, [OTHER_HASH]);
  const third = reconcileAccess(read.request, [OTHER_HASH]);
  await settle();
  assert.equal(read.calls, 1, 'one in flight, the rest wait');
  assert.deepEqual(heard, []);
  read.hold = null;
  release();
  await Promise.all([first, second, third]);
  assert.equal(read.calls, 2, 'the calls that waited ran once, together');
  assert.deepEqual(heard, ['event', 'other'], 'the first run told the event hash, the queued run told the other hash once');
  for (const stop of stops) stop();

  // A call for every hash that waits widens the queued run to every hash.
  const again = reader([record(EVENT_HASH, ['https://a.example']), record(OTHER_HASH, [])]);
  const wide = [onAccessChange(EVENT_HASH, () => heard.push('event')), onAccessChange(OTHER_HASH, () => heard.push('other'))];
  heard.length = 0;
  again.hold = new Promise((resolve) => { release = resolve; });
  const running = reconcileAccess(again.request, [EVENT_HASH]);
  const queued = [reconcileAccess(again.request, [EVENT_HASH]), reconcileAccess(again.request)];
  again.hold = null;
  release();
  await Promise.all([running, ...queued]);
  assert.equal(again.calls, 2);
  assert.deepEqual(heard, ['event', 'event', 'other']);
  for (const stop of wide) stop();
});

test('a change this page stores is told to the frames after the write has succeeded and never when it fails', async () => {
  const bad = setup({ fail: true });
  const heard = [];
  const stop = onAccessChange(HASH, (change) => heard.push(change));
  assert.equal(await setAccess(bad.api, HASH, ['https://a.example']), false);
  assert.deepEqual(heard, [], 'a write that failed tells nobody');
  assert.equal(bad.reads().length, 0, 'and reads nothing');
  const good = setup();
  assert.equal(await setAccess(good.api, HASH, ['https://a.example']), true);
  assert.deepEqual(good.calls.map((call) => call.init.method), ['PUT', 'GET'], 'the write first, then the read');
  assert.equal(heard.length, 1);
  // A second page's change that arrives as an event is read the same way, and what did not change is told as it is.
  await reconcileAccess(good.api, [HASH]);
  assert.equal(heard.length, 2);
  assert.deepEqual(heard[1], heard[0]);
  stop();
});

// ---- the permissions dialog

function dialogOf(world, over = {}) {
  const done = [];
  const dialog = openPermissions(world.document, {
    language: 'en', name: 'Radio', reason: 'to play the stations you pick.', sites: ['https://stream.example.fm', 'https://cdn.example.fm', 'https://covers.example.org'],
    granted: ['https://stream.example.fm', 'https://cdn.example.fm'], onDone: (list) => done.push(list), ...over,
  });
  return { dialog, done };
}
const switches = (dialog) => all(dialog).filter((node) => node.attributes.role === 'switch');
const ON = (node) => node.attributes['aria-checked'] === 'true';

test('the dialog has the title, the sentence, one switch per declared site set from what is granted, and Done hands over the sites that are on', () => {
  const world = setup();
  const { dialog, done } = dialogOf(world);
  assert.equal(dialog.tagName, 'DIALOG');
  assert.equal(dialog.open, true);
  assert.equal(dialog.modal, true);
  assert.equal(find(dialog, (node) => node.tagName === 'H2').textContent, 'Radio permissions');
  assert.equal(find(dialog, (node) => classes(node).includes('w-dsub')).textContent, 'Radio needs the internet to play the stations you pick.');
  assert.deepEqual(texts(dialog, 'span').filter(Boolean), ['stream.example.fm', 'cdn.example.fm', 'covers.example.org']);
  assert.deepEqual(switches(dialog).map(ON), [true, true, false]);
  for (const toggle of switches(dialog)) {
    assert.equal(toggle.tagName, 'BUTTON');
    assert.equal(toggle.attributes.type, 'button');
    assert.notEqual(toggle.attributes.tabindex, '-1', 'reachable with the keyboard');
    assert.ok(toggle.attributes['aria-label']);
  }
  switches(dialog)[1].fire('click');
  switches(dialog)[2].fire('click');
  assert.deepEqual(switches(dialog).map(ON), [true, false, true]);
  assert.equal(classes(switches(dialog)[1]).includes('off'), true);
  assert.deepEqual(done, [], 'nothing is stored before Done');
  byAction(dialog, 'widget-done').fire('click');
  assert.deepEqual(done, [['https://stream.example.fm', 'https://covers.example.org']]);
  assert.equal(dialog.open, false);
  assert.equal(world.document.body.children.includes(dialog), false, 'the dialog leaves the page');
});

test('Take back all turns every switch off and stores nothing until Done', () => {
  const world = setup();
  const { dialog, done } = dialogOf(world);
  byAction(dialog, 'widget-take-back').fire('click');
  assert.deepEqual(switches(dialog).map(ON), [false, false, false]);
  assert.deepEqual(done, []);
  byAction(dialog, 'widget-done').fire('click');
  assert.deepEqual(done, [[]]);
});

test('Escape and a press on the backdrop close the dialog and store nothing; a press inside its own box does not close it', () => {
  const world = setup();
  const first = dialogOf(world);
  switches(first.dialog)[2].fire('click');
  let prevented = false;
  first.dialog.fire('keydown', { key: 'Escape', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(first.dialog.open, false);
  assert.deepEqual(first.done, []);
  const second = dialogOf(world);
  second.dialog.rect = { left: 100, top: 100, right: 580, bottom: 400 };
  second.dialog.fire('click', { target: second.dialog, clientX: 120, clientY: 150 });
  assert.equal(second.dialog.open, true, 'the padding of the dialog is not the backdrop');
  second.dialog.fire('click', { target: switches(second.dialog)[0], clientX: 20, clientY: 20 });
  assert.equal(second.dialog.open, true, 'a press on a control is not a press on the backdrop');
  second.dialog.fire('click', { target: second.dialog, clientX: 20, clientY: 20 });
  assert.equal(second.dialog.open, false);
  assert.deepEqual(second.done, []);
  const third = dialogOf(world);
  third.dialog.fire('click', { target: third.dialog });
  assert.equal(third.dialog.open, false, 'with no box to measure the dialog itself is the backdrop');
});

test('the keyboard stays inside the dialog and every control can be reached', () => {
  const world = setup();
  const { dialog } = dialogOf(world);
  const controls = dialog.querySelectorAll('button, [href], input, select, textarea, summary');
  assert.equal(controls.length, 5);
  const done = byAction(dialog, 'widget-done');
  done.focus();
  let kept = false;
  dialog.fire('keydown', { key: 'Tab', shiftKey: false, preventDefault() { kept = true; } });
  assert.equal(kept, true);
  assert.equal(world.document.activeElement, switches(dialog)[0], 'Tab from the last control goes to the first');
  kept = false;
  dialog.fire('keydown', { key: 'Tab', shiftKey: true, preventDefault() { kept = true; } });
  assert.equal(kept, true);
  assert.equal(world.document.activeElement, done, 'Shift+Tab from the first goes to the last');
  assert.equal(world.document.activeElement.textContent, 'Done');
});

test('the focus goes back to what had it when the dialog closes', () => {
  const world = setup();
  const opener = world.document.createElement('button');
  world.document.body.append(opener);
  opener.focus();
  const { dialog } = dialogOf(world);
  assert.notEqual(world.document.activeElement, opener);
  byAction(dialog, 'widget-done').fire('click');
  assert.equal(world.document.activeElement, opener);
});

test('a credential that cannot change settings sees the request, the line and the dialog with their controls off, and Done only closes', async () => {
  const world = setup();
  const { strip: made } = strip(world, { readOnly: () => true });
  made.update(minted());
  const asked = buttons(made.node);
  assert.deepEqual(asked.map((node) => node.attributes['data-action']), ['widget-not-now', 'widget-allow']);
  assert.deepEqual(asked.map((node) => node.disabled), [true, true]);
  for (const name of ['widget-not-now', 'widget-allow']) {
    assert.equal(byAction(made.node, name).disabled, true, name);
    byAction(made.node, name).fire('click');
  }
  made.update(minted({ decided: true, granted: [] }), { settled: true });
  assert.equal(byAction(made.node, 'widget-change').disabled, true);
  byAction(made.node, 'widget-change').fire('click');
  assert.equal(made.state(), 'refused');
  assert.equal(find(made.node, (node) => classes(node).includes('w-ask')), null, 'Change does nothing either');
  await settle();
  assert.equal(world.puts().length, 0);
  const { dialog, done } = dialogOf(world, { readOnly: true });
  for (const toggle of switches(dialog)) assert.equal(toggle.disabled, true);
  assert.equal(byAction(dialog, 'widget-take-back').disabled, true);
  assert.equal(byAction(dialog, 'widget-done').disabled, false);
  switches(dialog)[0].fire('click');
  byAction(dialog, 'widget-take-back').fire('click');
  assert.deepEqual(switches(dialog).map(ON), [true, true, false], 'a press changes nothing');
  byAction(dialog, 'widget-done').fire('click');
  assert.equal(dialog.open, false);
  assert.deepEqual(done, [], 'Done only closes');
  const refused = renderRefused(world.document, { language: 'en', readOnly: true, onChange() { done.push('changed'); } });
  byAction(refused, 'widget-change').fire('click');
  assert.deepEqual(done, []);
});

test('Permissions asks for a fresh answer first, shows what is granted now, and stores only when the set changed', async () => {
  const world = setup();
  const answers = [minted({ decided: true, granted: ['https://forecast.example.com'] }), minted({ decided: true, granted: ['https://forecast.example.com', 'https://radar.example.org'] })];
  const subject = {
    document: world.document, api: world.api, chatId: 'chat-1', assetId: ASSET, label: 'Forecast', name: 'Forecast', hash: HASH, language: () => 'en', readOnly: () => false,
    desktop: () => null, mint: async () => answers.shift(), access: () => minted({ decided: true, granted: [] }),
  };
  const first = await showPermissions(subject);
  assert.deepEqual(switches(first).map(ON), [true, false, false, false, false], 'the fresh answer, not the one in hand');
  byAction(first, 'widget-done').fire('click');
  await settle();
  assert.equal(world.puts().length, 0, 'nothing changed, nothing is stored');
  const second = await showPermissions(subject);
  assert.deepEqual(switches(second).map(ON), [true, true, false, false, false]);
  switches(second)[2].fire('click');
  byAction(second, 'widget-done').fire('click');
  await settle();
  assert.deepEqual(world.puts().map((put) => JSON.parse(put.init.body)), [{ network: ['https://forecast.example.com', 'https://radar.example.org', 'https://*.tiles.example.net'] }]);
  // A mint that fails leaves the answer in hand; a widget that no longer declares sites opens nothing.
  const third = await showPermissions({ ...subject, mint: async () => { throw new Error('gone'); } });
  assert.equal(third.tagName, 'DIALOG');
  third.close();
  assert.equal(await showPermissions({ ...subject, mint: async () => minted({ package: false }) }), null);
  assert.equal(await showPermissions({ ...subject, hash: null }), null);
});

// ---- the menu

test('checkedMenuItems keeps eight items, ids of the pattern, texts of 1 to 40 characters and host icons only', () => {
  const nine = Array.from({ length: 9 }, (_, index) => ({ id: `item-${index + 1}`, text: `Item ${index + 1}` }));
  assert.deepEqual(checkedMenuItems(nine).map((item) => item.id), nine.slice(0, 8).map((item) => item.id));
  assert.deepEqual(checkedMenuItems([{ id: 'ok', text: 'x'.repeat(40) }, { id: 'long', text: 'x'.repeat(41) }, { id: 'sp ace', text: 'No' }, { id: 'UP', text: 'No' }, { id: '', text: 'No' },
    { id: 'empty', text: '   ' }, { id: 'num', text: 7 }, { id: 'trim', text: '  Refresh  ' }, null, 'x', { text: 'no id' }]).map((item) => [item.id, item.text]),
  [['ok', 'x'.repeat(40)], ['trim', 'Refresh']]);
  assert.deepEqual(checkedMenuItems([{ id: 'a', text: 'A', icon: 'refresh' }, { id: 'b', text: 'B', icon: 'not-an-icon' }, { id: 'c', text: 'C', icon: 7 }, { id: 'd', text: 'D', icon: 'crown' }, { id: 'e', text: 'E', icon: 'globe' }]),
    [{ id: 'a', text: 'A', icon: 'refresh' }, { id: 'b', text: 'B' }, { id: 'c', text: 'C' }, { id: 'd', text: 'D' }, { id: 'e', text: 'E' }],
    'an icon that is not a host icon is left off, the item stays');
  assert.deepEqual(checkedMenuItems('menu'), []);
  assert.deepEqual(checkedMenuItems(undefined), []);
  assert.equal(checkedMenuItems([{ id: 'a', text: '<b>bold</b>' }])[0].text, '<b>bold</b>', 'markup stays text');
});

const entriesOf = (world) => {
  const menu = world.document.body.children.find((node) => node.attributes['data-context-menu']);
  return { menu, rows: menu.children.map((node) => (classes(node).includes('context-rule') ? '--' : node.textContent)) };
};

test('the menu lists the widget\'s items, a rule, Permissions for a package that declares sites, and Export last', () => {
  const world = setup();
  const own = [{ id: 'refresh', text: 'Refresh', icon: 'refresh' }, { id: 'city', text: 'Change city' }];
  openWidgetMenu(world.document, { x: 452, y: 640, language: 'en', items: own, permissions: true });
  let shown = entriesOf(world);
  assert.deepEqual(shown.rows, ['Refresh', 'Change city', '--', 'Permissions', 'Export']);
  assert.equal(shown.menu.attributes.role, 'menu');
  assert.equal(shown.menu.attributes['aria-label'], 'Widget menu');
  assert.equal(shown.menu.style.left, '452px');
  assert.equal(shown.menu.style.top, '640px');
  openWidgetMenu(world.document, { x: 10, y: 10, language: 'en', items: own, permissions: false });
  shown = entriesOf(world);
  assert.deepEqual(shown.rows, ['Refresh', 'Change city', '--', 'Export']);
  openWidgetMenu(world.document, { x: 10, y: 10, language: 'en', items: [], permissions: true });
  assert.deepEqual(entriesOf(world).rows, ['Permissions', 'Export'], 'a rule only when the widget added something');
  openWidgetMenu(world.document, { x: 10, y: 10, language: 'es', items: undefined });
  assert.deepEqual(entriesOf(world).rows, ['Exportar']);
  assert.equal(world.document.querySelectorAll('[data-context-menu]').length, 1, 'one menu at a time');
});

test('a widget\'s own text is plain text in the menu, an item calls back with its id, and Permissions and Export call their own handlers', () => {
  const world = setup();
  const log = [];
  const call = () => openWidgetMenu(world.document, {
    x: 1, y: 1, language: 'en', items: [{ id: 'evil', text: '<img src=x onerror=alert(1)>', icon: 'play' }, { id: 'long', text: 'y'.repeat(41) }], permissions: true,
    onItem: (id) => log.push(['item', id]), onPermissions: () => log.push('permissions'), onExport: () => log.push('export'),
  });
  call();
  let { menu } = entriesOf(world);
  const items = menu.children.filter((node) => node.tagName === 'BUTTON');
  assert.equal(items.length, 3, 'the item over the limit is not drawn');
  assert.equal(items[0].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(all(menu).some((node) => node.tagName === 'IMG'), false);
  assert.ok(all(items[0]).some((node) => node.tagName === 'SVG'), 'its host icon is drawn');
  items[0].fire('click');
  assert.equal(world.document.body.children.includes(menu), false, 'a choice closes the menu');
  call();
  ({ menu } = entriesOf(world));
  menu.children.filter((node) => node.tagName === 'BUTTON')[1].fire('click');
  call();
  ({ menu } = entriesOf(world));
  menu.children.filter((node) => node.tagName === 'BUTTON')[2].fire('click');
  assert.deepEqual(log, [['item', 'evil'], 'permissions', 'export']);
});

test('the menu of a widget with a frame opens at the point asked and offers Permissions only for a package with a hash that declares sites', () => {
  const world = setup();
  const subject = (over = {}) => ({
    document: world.document, api: world.api, chatId: 'chat-1', assetId: ASSET, label: 'Forecast', name: 'Forecast', hash: HASH, language: () => 'en', readOnly: () => false,
    desktop: () => null, mint: async () => minted(), access: () => minted(), select: () => {}, ...over,
  });
  openWidgetActions(subject(), { x: 300, y: 200, items: [] });
  assert.deepEqual(entriesOf(world).rows, ['Permissions', 'Export']);
  openWidgetActions(subject({ hash: null }), { x: 300, y: 200, items: [] });
  assert.deepEqual(entriesOf(world).rows, ['Export']);
  openWidgetActions(subject({ access: () => ({ url: 'x' }) }), { x: 300, y: 200, items: [] });
  assert.deepEqual(entriesOf(world).rows, ['Export']);
});

// ---- the file card

test('the card of a widget file says its name with the ending in bold, what it is and its size, and saves when pressed', () => {
  const { document } = setup();
  assert.equal(sizeText('en', 24_000), '24 KB');
  assert.equal(sizeText('en', 400), '1 KB');
  assert.equal(sizeText('en', 999_499), '999 KB');
  assert.equal(sizeText('en', 1_250_000), '1.3 MB');
  assert.equal(sizeText('es', 1_250_000), '1,3 MB');
  assert.equal(sizeText('en', 50_000_000), '50 MB');
  assert.equal(sizeText('en', 1_234_567), '1.2 MB');
  assert.equal(sizeText('en', 'x'), '');
  assert.equal(sizeText('en', -1), '');
  const saved = [];
  const card = renderFileCard(document, { language: 'en', label: 'Forecast', size: 24_000, onSave: () => saved.push('save') });
  assert.equal(card.tagName, 'BUTTON');
  assert.equal(card.attributes.type, 'button');
  assert.equal(find(card, (node) => node.tagName === 'B').textContent, 'Forecast.m1w');
  assert.equal(find(card, (node) => node.tagName === 'SMALL').textContent, 'Widget file, 24 KB');
  assert.ok(all(card).some((node) => node.tagName === 'SVG'));
  card.fire('click');
  assert.deepEqual(saved, ['save']);
  const spanish = renderFileCard(document, { language: 'es', label: '<b>Radio</b>', size: 3_100_000 });
  assert.equal(find(spanish, (node) => node.tagName === 'B').textContent, '<b>Radio</b>.m1w');
  assert.equal(find(spanish, (node) => node.tagName === 'SMALL').textContent, 'Archivo de widget, 3,1 MB');
  assert.equal(find(renderFileCard(document, { language: 'en', label: '  ', size: 5000 }), (node) => node.tagName === 'B').textContent, 'widget.m1w');
});

// ---- saving a file

const noticeOf = (world) => find(world.document.body, (node) => node.attributes['data-widget-notice'] !== undefined);

test('in the desktop shell the bytes go to the desktop with the widget\'s name, and the notice names the file it saved and offers Show in folder', async () => {
  const world = setup();
  const given = [];
  const revealed = [];
  const desktop = { save: async (request) => { given.push(request); return { saved: true, name: 'Radio (2).m1w', id: 'token-1' }; }, reveal: async (id) => { revealed.push(id); } };
  assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop }), true);
  assert.equal(world.calls[0].url, `${ORIGIN}/api/v1/chats/chat-1/widgets/${ASSET}/package`);
  assert.equal(world.calls[0].init.headers.Authorization, 'Bearer token-1');
  assert.equal(given.length, 1);
  assert.equal(given[0].name, 'Radio');
  assert.deepEqual([...given[0].bytes], [...ZIP]);
  const notice = noticeOf(world);
  assert.equal(notice.attributes['data-widget-notice'], 'result');
  assert.equal(find(notice, (node) => node.tagName === 'SPAN' && !node.children.length && node.textContent.includes('saved')).textContent, 'Radio (2).m1w was saved in Downloads.');
  assert.ok(all(notice).some((node) => node.tagName === 'SVG'), 'the check icon');
  const action = byAction(notice, 'widget-notice-action');
  assert.equal(action.textContent, 'Open folder');
  assert.equal(world.made.length, 0, 'no browser download in the desktop shell');
  action.fire('click');
  assert.deepEqual(revealed, ['token-1']);
  assert.equal(noticeOf(world), null, 'the notice goes with the action');
  const region = world.document.body.querySelector('[data-announce]');
  assert.equal(region.textContent, 'Radio (2).m1w was saved in Downloads.', 'announced to the screen reader');
});

test('in a browser the file goes through a blob address that is made, used for a download named by the service, and released', async () => {
  const world = setup();
  const clicks = [];
  world.Node.prototype.click = function click() { clicks.push({ ...this.attributes, connected: world.document.body.children.includes(this) }); };
  assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop: null }), true);
  assert.equal(world.made.length, 1);
  assert.equal(world.made[0].type, 'application/zip');
  assert.equal(world.made[0].size, ZIP.length);
  assert.deepEqual(clicks, [{ href: 'blob:1', download: 'Radio.m1w', rel: 'noopener', connected: true }]);
  assert.equal(world.document.body.children.some((node) => node.tagName === 'A'), false, 'the link does not stay in the page');
  assert.deepEqual(world.released, []);
  assert.equal(world.api.blobs.has('blob:1'), true);
  const notice = noticeOf(world);
  assert.equal(notice.textContent.includes('Radio.m1w was saved in Downloads.'), true);
  assert.equal(byAction(notice, 'widget-notice-action'), null, 'no Show in folder without the desktop');
  world.win.advance(9_999);
  assert.deepEqual(world.released, []);
  world.win.advance(1);
  assert.deepEqual(world.released, ['blob:1'], 'the address is let go afterwards');
  assert.equal(world.api.blobs.has('blob:1'), false);
});

test('without a name from the service the file is named after the widget, and a desktop without reveal still saves', async () => {
  const world = setup({ disposition: '' });
  world.Node.prototype.click = function click() { this.clicked = this.attributes.download; world.last = this.attributes.download; };
  await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: '../Mi radio!', language: 'es', desktop: null });
  assert.equal(world.last, 'Mi radio.m1w');
  assert.equal(noticeOf(world).textContent.includes('Mi radio.m1w se guardó en Descargas.'), true);
  assert.equal(exportName('attachment; filename="A b.m1w"', 'x'), 'A b.m1w');
  assert.equal(exportName(undefined, ''), 'widget.m1w');
  const bare = { save: async () => ({ saved: true, name: 'Radio.m1w', id: 'z' }) };
  assert.equal(await saveWidgetFile({ api: setup().api, document: world.document, chatId: 'c', assetId: ASSET, label: 'Radio', language: 'en', desktop: bare }), true);
  assert.equal(byAction(noticeOf(world), 'widget-notice-action'), null);
});

test('a file that could not be read, saved or held shows the notice that it could not be saved', async () => {
  const failed = (world) => noticeOf(world)?.textContent.includes('The file could not be saved.');
  let world = setup({ bytes: null });
  assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop: null }), false);
  assert.equal(failed(world), true);
  assert.equal(noticeOf(world).attributes['data-widget-notice'], 'error');
  assert.equal(world.made.length, 0);
  world = setup();
  for (const result of [{ saved: false }, null, { saved: true }, { saved: true, name: 7 }]) {
    assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop: { save: async () => result } }), false);
    assert.equal(failed(world), true, JSON.stringify(result));
  }
  assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'es', desktop: { save: async () => { throw new Error('denied'); } } }), false);
  assert.equal(noticeOf(world).textContent.includes('No se pudo guardar el archivo.'), true);
  world = setup({ bytes: new Uint8Array([1, 2]) });
  world.api.createObjectURL = undefined;
  const real = globalThis.URL.createObjectURL;
  globalThis.URL.createObjectURL = undefined;
  try {
    assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop: null }), false);
  } finally { globalThis.URL.createObjectURL = real; }
  assert.equal(failed(world), true);
  const answer = new Response(JSON.stringify({ x: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
  world = setup();
  world.api.fetch = async () => answer;
  assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop: null }), false, 'what is not a package is not saved');
  world.api.token = null;
  assert.equal(await saveWidgetFile({ api: world.api, document: world.document, chatId: 'chat-1', assetId: ASSET, label: 'Radio', language: 'en', desktop: null }), false, 'without the credential there is nothing to read with');
});

test('the notice is one at a time, goes after six seconds or on its own close, and says Close in the language of the app', () => {
  const world = setup();
  const first = showWidgetNotice(world.document, { language: 'en', message: 'One' });
  const second = showWidgetNotice(world.document, { language: 'es', message: 'Dos', tone: 'error' });
  assert.equal(world.document.body.children.includes(first), false, 'a new notice takes the place of the old one');
  assert.equal(world.document.body.children.filter((node) => node.attributes['data-widget-notice']).length, 1);
  assert.equal(second.attributes['data-widget-notice'], 'error');
  assert.equal(byAction(second, 'widget-notice-close').attributes['aria-label'], 'Cerrar');
  world.win.advance(5_999);
  assert.equal(world.document.body.children.includes(second), true);
  world.win.advance(1);
  assert.equal(world.document.body.children.includes(second), false, 'gone after six seconds');
  const third = showWidgetNotice(world.document, { language: 'en', message: 'Three' });
  byAction(third, 'widget-notice-close').fire('click');
  assert.equal(world.document.body.children.includes(third), false, 'gone on its own close');
  assert.equal(world.win.timers.length, 0, 'no timer is left running');
  // An older notice's timer does not take down a newer one.
  showWidgetNotice(world.document, { language: 'en', message: 'Four' });
  world.win.advance(3_000);
  const five = showWidgetNotice(world.document, { language: 'en', message: 'Five' });
  world.win.advance(3_500);
  assert.equal(world.document.body.children.includes(five), true);
  world.win.advance(2_500);
  assert.equal(world.document.body.children.includes(five), false);
});
