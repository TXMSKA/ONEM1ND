import assert from 'node:assert/strict';
import test from 'node:test';
import { trayIconBitmap } from '../gui/electron.mjs';
import { trayCounts, trayTooltip } from '../gui/app/notices.mjs';
import { hostFixture } from './host-fixture.mjs';

// The tray, board 11-1a..d (dev-r11.mjs:22-25): the icon with two counts, and the menu Open, Working N, Questions waiting N, Quit.
const rows = (count, status) => Array.from({ length: count }, () => ({ status }));
const alphaAt = (bitmap, x, y) => bitmap.data[(y * bitmap.width + x) * 4 + 3];
const colorAt = (bitmap, x, y) => { const at = (y * bitmap.width + x) * 4; return [bitmap.data[at + 2], bitmap.data[at + 1], bitmap.data[at]]; };

test('trayCounts: nothing, a few, many', () => {
  assert.deepEqual(trayCounts({}), { working: 0, waiting: 0 });
  assert.deepEqual(trayCounts({ sessions: rows(2, 'working'), asks: [{ state: 'pending' }] }), { working: 2, waiting: 1 });
  assert.deepEqual(trayCounts({ sessions: [...rows(14, 'working'), ...rows(3, 'idle')], asks: [...Array.from({ length: 12 }, () => ({})), { state: 'answered' }] }), { working: 14, waiting: 12 });
});

test('the words under the icon', () => {
  assert.equal(trayTooltip('en', { working: 0, waiting: 0 }), 'No agents working, no questions waiting');
  assert.equal(trayTooltip('en', { working: 2, waiting: 1 }), '2 agents working, 1 question waiting');
  assert.equal(trayTooltip('es', { working: 14, waiting: 12 }), '14 agentes trabajando, 12 preguntas en espera');
  assert.equal(trayTooltip('es', { working: 1, waiting: 0 }), '1 agente trabajando, ninguna pregunta en espera');
});

test('the icon draws the mark, and a count only when there is one', () => {
  const none = trayIconBitmap({ working: 0, waiting: 0 }), few = trayIconBitmap({ working: 2, waiting: 1 }), many = trayIconBitmap({ working: 14, waiting: 12 });
  assert.equal(none.data.length, 32 * 32 * 4);
  assert.equal(alphaAt(none, 10, 11) > 0 && alphaAt(none, 20, 21) > 0, true, 'the two nodes are drawn');
  assert.equal(alphaAt(none, 31, 0) + alphaAt(none, 31, 31), 0, 'no count, no badge');
  assert.deepEqual(colorAt(few, 31, 0), [0xb1, 0x8f, 0xb3], 'questions waiting on the top right');
  assert.deepEqual(colorAt(few, 31, 31), [0x05, 0xad, 0x93], 'agents working on the bottom right');
  assert.equal(alphaAt(few, 22, 0), 0, 'one digit, a narrow badge');
  assert.deepEqual(colorAt(many, 17, 0), [0xb1, 0x8f, 0xb3], 'two digits, a wider badge');
  assert.notDeepEqual(few.data, many.data);
});

const menuLabels = host => host.calls.menus.at(-1).filter(entry => entry.type !== 'separator').map(entry => entry.label);

for (const [working, waiting] of [[0, 0], [2, 1], [14, 12]]) {
  test(`the tray at ${working} working and ${waiting} waiting: icon, words and the four menu items`, async t => {
    const host = await hostFixture(t);
    assert.equal(host.calls.trays.length, 1, 'one tray');
    assert.deepEqual(menuLabels(host), ['Open', 'Working 0', 'Questions waiting 0', 'Quit'], 'before any count');
    assert.deepEqual(await host.invoke('hivem1nd:set-tray', host.viewer(), { working, waiting }), { working, waiting });
    const tray = host.calls.trays[0];
    assert.deepEqual(menuLabels(host), ['Open', `Working ${working}`, `Questions waiting ${waiting}`, 'Quit']);
    assert.equal(host.calls.menus.at(-1).filter(entry => entry.type === 'separator').length, 2, 'Open, the two counts, Quit');
    assert.equal(tray.tips.at(-1), `ONEM1ND\n${trayTooltip('en', { working, waiting })}`);
    const image = host.calls.images.at(-1);
    assert.equal(image.scaleFactor, 2);
    assert.deepEqual(image.data, trayIconBitmap({ working, waiting }).data, 'the counts are drawn into the image');
  });
}

test('the menu speaks the language the app sends, or else the computer\'s', async t => {
  const host = await hostFixture(t, { locale: 'es-AR' });
  assert.deepEqual(menuLabels(host), ['Abrir', 'Trabajando 0', 'Preguntas en espera 0', 'Salir']);
  await host.invoke('hivem1nd:set-tray', host.viewer(), { working: 2, waiting: 1, language: 'en' });
  assert.deepEqual(menuLabels(host), ['Open', 'Working 2', 'Questions waiting 1', 'Quit']);
  const forced = await hostFixture(t, { locale: 'en-US', language: 'es' });
  assert.equal(menuLabels(forced)[0], 'Abrir');
});

test('counts are clamped and a caller that is not the viewer changes nothing', async t => {
  const host = await hostFixture(t);
  assert.deepEqual(await host.invoke('hivem1nd:set-tray', host.viewer(), { working: -4, waiting: 'x' }), { working: 0, waiting: 0 });
  assert.deepEqual(await host.invoke('hivem1nd:set-tray', host.viewer(), { working: 5000, waiting: 3.9 }), { working: 999, waiting: 3 });
  const before = host.calls.menus.length;
  await assert.rejects(async () => host.invoke('hivem1nd:set-tray', host.stranger(), { working: 1, waiting: 1 }), /verified local Map/);
  assert.equal(host.calls.menus.length, before);
});

test('closing the window hides it: the page is not destroyed, the tray and the notices still arrive, Open shows the same page', async t => {
  const host = await hostFixture(t), window = host.window();
  let prevented = 0;
  window.emit('close', { preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1, 'the close is held back');
  assert.equal(window.hides, 1, 'and the window is hidden');
  assert.equal(window.isDestroyed(), false, 'the page is not destroyed');
  assert.equal(host.calls.quit, 0);
  assert.deepEqual(await host.invoke('hivem1nd:set-tray', host.viewer(), { working: 3, waiting: 2 }), { working: 3, waiting: 2 }, 'setTray still arrives');
  assert.deepEqual(menuLabels(host), ['Open', 'Working 3', 'Questions waiting 2', 'Quit']);
  assert.equal(await host.invoke('hivem1nd:notify', host.viewer(), { title: 'Builder finished', body: 'x', action: 'Open', target: 'session:a' }), true, 'notify still arrives');
  host.calls.notifications.at(-1).emit('action');
  assert.equal(window.shown >= 1, true, 'Open shows the window');
  assert.deepEqual(window.sent, [['hivem1nd:notice-open', 'session:a']], 'and the page gets the target');
  host.calls.menus.at(-1).find(entry => entry.label === 'Open').click();
  assert.equal(host.calls.windows.length, 1, 'the same page, no new window');
  assert.equal(window.isDestroyed(), false);
});

test('Quit really closes the window and then quits', async t => {
  const host = await hostFixture(t), window = host.window();
  host.calls.menus.at(-1).find(entry => entry.label === 'Quit').click();
  assert.equal(host.calls.quit, 1);
  host.app.emit('before-quit', { preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  let prevented = 0;
  window.emit('close', { preventDefault() { prevented += 1; } });
  assert.equal(prevented, 0, 'while quitting the close goes through');
  assert.equal(window.hides, 0);
});

test('a window destroyed by other means still stays in the tray', async t => {
  const host = await hostFixture(t);
  host.window().emit('closed');
  host.app.emit('window-all-closed');
  assert.equal(host.calls.quit, 0, 'the app stays in the tray');
});

test('without a tray, or in hidden mode, closing the window is not held back', async t => {
  for (const options of [{ withTray: false }, { argv: ['--hidden'] }]) {
    const host = await hostFixture(t, options);
    let prevented = 0;
    host.window().emit('close', { preventDefault() { prevented += 1; } });
    assert.equal(prevented, 0, JSON.stringify(options));
    assert.equal(host.window().hides, 0);
  }
});

test('Open and a click on the icon bring the window back, a new one when it was closed', async t => {
  const host = await hostFixture(t);
  const window = host.window();
  host.calls.menus.at(-1).find(entry => entry.label === 'Open').click();
  assert.equal(window.shown >= 1 && window.focused >= 1, true);
  window.gone = true; window.emit('closed');
  host.calls.trays[0].emit('click');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.calls.windows.length, 2, 'the window opens again');
});

test('without a tray, or in hidden mode, a closed window still ends the app', async t => {
  for (const options of [{ withTray: false }, { argv: ['--hidden'] }]) {
    const host = await hostFixture(t, options);
    host.app.emit('window-all-closed');
    assert.equal(host.calls.quit, 1, JSON.stringify(options));
  }
});

test('Quit runs the one close sequence: before-quit holds the quit until the wizard has closed', async t => {
  const host = await hostFixture(t);
  let prevented = 0;
  host.app.emit('before-quit', { preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(host.calls.quit >= 1, true, 'and then quits');
  host.app.emit('window-all-closed');
  assert.equal(host.calls.quit >= 2, true, 'a window that closes while quitting does not hold it');
});
