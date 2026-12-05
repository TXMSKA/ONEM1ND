import assert from 'node:assert/strict';
import test from 'node:test';
import { createWidgetPage } from '../gui/app/widget-window.mjs';
import { dom } from './widgets-dom.mjs';

function fixture(t, initial, { hasMounted = true } = {}) {
  const { document } = dom();
  const root = document.createElement('main');
  document.body.append(root);
  document.ids.set('widget-root', root);
  const iframe = () => root.querySelector('iframe');
  const reports = [];
  let receive;
  const bridge = {
    spec: async () => ({ chatId: 'chat', id: 'clock', load: 1, ...initial }),
    onFrame(listener) { receive = listener; },
  };
  if (hasMounted) bridge.mounted = report => reports.push([report, iframe()?.getAttribute('src')]);
  const page = createWidgetPage(document, bridge);
  t.after(() => page.dispose());
  return { page, iframe, reports, deliver: frame => receive({ load: 1, ...frame }) };
}

test('the first mounted word carries the stamp of the frame already in the document', async t => {
  const { page, reports } = fixture(t, { frameUrl: '/first', addressAt: 0 });
  await page.start();
  assert.deepEqual(reports, [[{ load: 1, seq: 1, address: 0 }, '/first']]);
});

test('a newer frame is confirmed and a later lower stamp leaves that frame in place', async t => {
  const { page, deliver, reports, iframe } = fixture(t, { frameUrl: '/first', addressAt: 1 });
  await page.start();
  deliver({ frameUrl: '/newer', addressAt: 3 });
  const newer = iframe();
  deliver({ frameUrl: '/lower', addressAt: 2 });
  assert.equal(iframe(), newer);
  assert.deepEqual(reports, [[{ load: 1, seq: 1, address: 1 }, '/first'], [{ load: 1, seq: 2, address: 3 }, '/newer']]);
});

test('a newer frame received before the spec is confirmed only when it mounts', async t => {
  const { page, deliver, reports } = fixture(t, { frameUrl: '/first', addressAt: 1 });
  const starting = page.start();
  deliver({ frameUrl: '/early', addressAt: 2 });
  assert.deepEqual(reports, []);
  await starting;
  assert.deepEqual(reports, [[{ load: 1, seq: 1, address: 2 }, '/early']]);
});

test('an unstamped spec mounts silently', async t => {
  const { page, iframe, reports } = fixture(t, { frameUrl: '/unstamped' });
  await page.start();
  assert.equal(iframe().getAttribute('src'), '/unstamped');
  assert.deepEqual(reports, []);
});

test('a bridge without mounted can mount the spec and replace its frame', async t => {
  const { page, deliver, iframe } = fixture(t, { frameUrl: '/first', addressAt: 1 }, { hasMounted: false });
  await page.start();
  assert.equal(iframe().getAttribute('src'), '/first');
  deliver({ frameUrl: '/newer', addressAt: 2 });
  assert.equal(iframe().getAttribute('src'), '/newer');
});
