// Package P1, the final bar (board .work/board/frames/dv-kit.mjs:84-88 and :207): the mark, the modes, "Pending N" only when something
// waits, the phone and the menu, the same in Map, Blueprint and Void; in Settings the phone, the pressed Settings icon and the menu.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import test from 'node:test';
import { text } from '../gui/app/i18n.mjs';
import { renderBar } from '../gui/app/main.mjs';
import { createDom } from './canvas-dom-fixture.mjs';
import { Browser } from './visual/chrome.mjs';

const GONE = ['toggle-inspector', 'open-notifications', 'add-to-mind'];
const kindOf = node => {
  const action = node.getAttribute('data-action');
  if (String(node.className).split(' ').includes('brand')) return 'brand';
  if (String(node.className).split(' ').includes('modes')) return 'modes';
  return { waiting: 'pending', 'open-phone': 'phone', 'open-settings': 'settings', 'bar-more': 'more' }[action] ?? `other:${action ?? node.className}`;
};

function draw(mode, waiting, language = 'en') {
  const { document, host } = createDom();
  document.body = host;
  const app = { root: host, layout: 'desktop', mode, language, waitingOpen: false, bootReading: false, bootFailed: false,
    store: { capabilities: ['settings.write', 'session.stop'] }, queue: { open: [{ id: 'job-1' }] } };
  const bar = renderBar(app, (key, values) => text(language, key, values), { waiting });
  const all = selector => bar.querySelectorAll(selector);
  return { bar, kinds: bar.children.map(kindOf), all, one: selector => bar.querySelector(selector) };
}

test('the bar has the same children in the same order in Map, Blueprint and Void', () => {
  for (const language of ['en', 'es']) for (const waiting of [0, 3]) {
    const expected = waiting ? ['brand', 'modes', 'pending', 'phone', 'more'] : ['brand', 'modes', 'phone', 'more'];
    const bars = ['map', 'blueprint', 'document'].map(mode => draw(mode, waiting, language));
    for (const { kinds } of bars) assert.deepEqual(kinds, expected, `${language} waiting ${waiting}`);
    const modes = bars.map(({ all }) => all('.mode').map(button => [button.getAttribute('data-action'), button.children.at(-1).textContent]));
    assert.deepEqual(modes[0], [['mode-map', language === 'es' ? 'Mapa' : 'Map'], ['mode-blueprint', 'Blueprint'], ['mode-document', 'Void']]);
    assert.deepEqual(modes[1], modes[0]); assert.deepEqual(modes[2], modes[0]);
    // Only the pressed mode differs.
    assert.deepEqual(bars.map(({ all }) => all('.mode').map(button => button.getAttribute('aria-pressed'))), [['true', 'false', 'false'], ['false', 'true', 'false'], ['false', 'false', 'true']]);
    for (const { one } of bars) for (const action of GONE) assert.equal(one(`[data-action="${action}"]`), null, `${action} is not in the bar`);
    for (const { one } of bars) assert.equal(one('[data-action="open-settings"]'), null, 'Settings is a menu entry outside Settings');
    assert.equal(bars[0].one('[data-action="open-phone"]').children.length, 1);
    assert.equal(bars[0].one('[data-action="bar-more"]').getAttribute('aria-haspopup'), 'menu');
  }
});

test('the Settings bar is the phone, the pressed Settings icon and the menu, as dv-kit.mjs:207 draws it', () => {
  for (const language of ['en', 'es']) for (const waiting of [0, 3]) {
    const { kinds, all, one } = draw('settings', waiting, language);
    assert.deepEqual(kinds, ['brand', 'modes', 'phone', 'settings', 'more'], `${language} waiting ${waiting}: no Pending in Settings`);
    assert.equal(one('[data-action="open-settings"]').getAttribute('aria-pressed'), 'true');
    assert.equal(one('[data-action="open-settings"]').getAttribute('aria-label'), text(language, 'settings'));
    assert.deepEqual(all('.mode').map(button => button.getAttribute('aria-pressed')), ['false', 'false', 'false'], 'no mode is pressed in Settings');
    for (const action of GONE) assert.equal(one(`[data-action="${action}"]`), null);
  }
});

test('Pending N is in the bar only when N is above zero, in the board words', () => {
  for (const [language, label] of [['en', 'Pending'], ['es', 'Pendientes']]) {
    for (const mode of ['map', 'blueprint', 'document']) {
      assert.equal(draw(mode, 0, language).one('[data-action="waiting"]'), null);
      assert.equal(draw(mode, undefined, language).one('[data-action="waiting"]'), null);
      const pending = draw(mode, 7, language).one('[data-action="waiting"]');
      assert.ok(pending);
      assert.equal(pending.children.at(-1).textContent, `${label} 7`);
      assert.equal(pending.getAttribute('aria-label'), `${label} 7`);
    }
  }
});

// The widths: the stylesheet changes the bar at 1180 px (the label becomes the count) and at 987 px (the name leaves, only the mark stays).
test('the bar keeps the phone and the menu at 1180 and 987 px, shortens Pending at 1180 and drops the name at 987', { timeout: 120000 }, async t => {
  const root = new URL('../', import.meta.url);
  const server = createServer(async (req, res) => {
    const target = new URL(req.url, 'http://127.0.0.1').pathname;
    if (target === '/') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><html lang="en" data-look="modern" data-mode="map"><head><link rel="stylesheet" href="/gui/app/settings-account.css"><link rel="stylesheet" href="/gui/app/styles.css"><link rel="stylesheet" href="/gui/app/final-shell.css"></head><body><main id="host"></main></body></html>');
      return;
    }
    if (!/^\/gui\/(?:app\/)?[a-z0-9.-]+$/.test(target)) { res.writeHead(404).end(); return; }
    try {
      res.setHeader('content-type', target.endsWith('.css') ? 'text/css' : target.endsWith('.mjs') ? 'text/javascript' : 'font/woff2');
      res.end(await readFile(new URL(target.slice(1), root)));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await Browser.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const measure = async (width, mode, waiting, language = 'en') => {
    await page.setViewport(width, 900, { language });
    await page.navigate(`http://127.0.0.1:${server.address().port}/`);
    return page.eval(async (mode, waiting, language) => {
      const main = await import('/gui/app/main.mjs'), copy = await import('/gui/app/i18n.mjs');
      document.documentElement.dataset.mode = mode;
      const host = document.getElementById('host');
      const shell = document.createElement('div'); shell.className = 'shell'; shell.setAttribute('data-layout', 'desktop'); shell.setAttribute('data-mode', mode);
      host.replaceChildren(shell);
      const app = { root: host, layout: 'desktop', mode, language, waitingOpen: false, bootReading: false, bootFailed: false, store: { capabilities: ['settings.write'] }, queue: { open: [] } };
      shell.append(main.renderBar(app, (key, values) => copy.text(language, key, values), { waiting }));
      await document.fonts.ready;
      const box = node => { const r = node.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1), shown: getComputedStyle(node).display !== 'none' && r.width > 0 }; };
      const bar = shell.querySelector('.bar');
      return { bar: box(bar), children: [...bar.children].map(node => ({ kind: node.className.split(' ')[0] || node.getAttribute('data-action'), action: node.getAttribute('data-action'), ...box(node) })),
        modes: box(bar.querySelector('.modes')), pills: [...bar.querySelectorAll('.mode')].map(box), name: box(bar.querySelector('.brand-name')), mark: box(bar.querySelector('.brand .mark')),
        label: bar.querySelector('.pill-label') ? box(bar.querySelector('.pill-label')) : null, count: bar.querySelector('.pill-count') ? box(bar.querySelector('.pill-count')) : null,
        pending: bar.querySelector('[data-action="waiting"]') ? box(bar.querySelector('[data-action="waiting"]')) : null };
    }, mode, waiting, language);
  };
  const shape = measured => measured.children.map(({ kind, x, y, w, h, shown }) => [kind, x, y, w, h, shown]);

  // 1440 px: the board's sizes, and the same bar in the three modes.
  const wide = {};
  for (const mode of ['map', 'blueprint', 'document']) wide[mode] = await measure(1440, mode, 5);
  assert.deepEqual(shape(wide.blueprint), shape(wide.map)); assert.deepEqual(shape(wide.document), shape(wide.map));
  assert.deepEqual([wide.map.bar.h, wide.map.modes.h], [52, 36], 'the bar is 52 px, the switch 36 px');
  assert.deepEqual(wide.map.pills.map(pill => pill.h), [28, 28, 28], 'the pills are 28 px');
  assert.equal(wide.map.modes.x, 591, 'the switch is where the board pins it');
  assert.equal(wide.map.pending.h, 36);
  assert.equal(wide.map.label.shown, true); assert.equal(wide.map.count.shown, false); assert.equal(wide.map.name.shown, true);
  assert.deepEqual(wide.map.children.map(child => child.shown), [true, true, true, true, true]);
  const settingsWide = await measure(1440, 'settings', 5);
  assert.deepEqual(settingsWide.children.map(child => child.action ?? child.kind), ['brand', 'modes', 'open-phone', 'open-settings', 'bar-more']);
  assert.deepEqual(settingsWide.children.map(child => child.shown), [true, true, true, true, true]);

  // 1181 px keeps the label and the name; 1180 px shortens Pending to its count; the phone and the menu stay.
  const at1181 = await measure(1181, 'blueprint', 5), at1180 = await measure(1180, 'blueprint', 5), at1180Map = await measure(1180, 'map', 5), at1180Void = await measure(1180, 'document', 5);
  assert.equal(at1181.label.shown, true); assert.equal(at1181.count.shown, false);
  assert.equal(at1180.label.shown, false, 'Pending drops its label at 1180 px'); assert.equal(at1180.count.shown, true, 'and keeps its count');
  assert.equal(at1180.name.shown, true, 'the name is still there at 1180 px');
  assert.deepEqual(shape(at1180Map), shape(at1180)); assert.deepEqual(shape(at1180Void), shape(at1180));
  assert.deepEqual(at1180.children.map(child => child.shown), [true, true, true, true, true]);
  const settings1180 = await measure(1180, 'settings', 0);
  assert.deepEqual(settings1180.children.map(child => [child.action ?? child.kind, child.shown]), [['brand', true], ['modes', true], ['open-phone', true], ['open-settings', true], ['bar-more', true]]);

  // 988 px keeps the name; 987 px keeps only the mark. Nothing overlaps: the switch sits between the mark and the right buttons.
  const at988 = await measure(988, 'document', 5), at987 = await measure(987, 'document', 5), at987Map = await measure(987, 'map', 5), at987Blueprint = await measure(987, 'blueprint', 5);
  assert.equal(at988.name.shown, true); assert.equal(at987.name.shown, false, 'the name leaves at 987 px'); assert.equal(at987.mark.shown, true);
  assert.deepEqual(shape(at987Map), shape(at987)); assert.deepEqual(shape(at987Blueprint), shape(at987));
  assert.deepEqual(at987.children.map(child => child.shown), [true, true, true, true, true]);
  for (const measured of [wide.map, at1180, at987]) {
    const [brand, modes, ...right] = measured.children;
    assert.ok(modes.x >= brand.x + brand.w, 'the switch starts after the mark');
    assert.ok(modes.x + modes.w <= right[0].x, 'the switch ends before the right buttons');
    for (let index = 1; index < right.length; index += 1) assert.ok(right[index].x >= right[index - 1].x + right[index - 1].w, 'the right buttons do not overlap');
    assert.ok(right.at(-1).x + right.at(-1).w <= measured.bar.w, 'the menu is inside the window');
  }
});
