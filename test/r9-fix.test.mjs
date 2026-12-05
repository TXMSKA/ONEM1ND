import assert from 'node:assert/strict';
import test from 'node:test';
import { dispose, mount, renderShell } from '../gui/app/main.mjs';
import { connectWidget } from '../gui/app/widgets.mjs';
import { openWidgetMenu } from '../gui/app/widget-access.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

test('focus entering a widget keeps the pressed frame in place through its contextmenu', async t => {
  const { document, host } = createDom();
  document.documentElement.dataset = {};
  document.body = document.createElement('body');
  document.body.append(host);
  document.hasFocus = () => true;
  const view = document.defaultView;
  const events = new EventTarget();
  view.addEventListener = events.addEventListener.bind(events);
  view.removeEventListener = events.removeEventListener.bind(events);
  const app = await mount(host, { location: new URL('https://example.invalid/'), history: { replaceState() {} } });
  t.after(() => dispose(app));
  app.layout = 'desktop';
  app.api.token = 'fixture';
  app.store.view = { mind: { machine: 'Desk' }, units: [], settings: {}, counts: {} };
  renderShell(app);

  const frame = document.createElement('iframe');
  frame.contentWindow = {};
  host.querySelector('.shell').append(frame);
  const channel = connectWidget(view, frame, { timeout: null, menu: point => openWidgetMenu(document, { ...point, language: 'en' }) });
  t.after(() => channel.dispose());
  frame.addEventListener('contextmenu', event => events.dispatchEvent(Object.assign(new Event('message'), {
    source: frame.contentWindow, data: { onem1nd: 1, type: 'menu', x: event.clientX, y: event.clientY },
  })));
  frame.fire('pointerdown', { button: 2 });
  frame.fire('mousedown', { button: 2 });
  frame.focus();
  events.dispatchEvent(new Event('blur'));
  assert.ok(host.querySelector('iframe') === frame, 'the right-button release must reach the frame that received the press');
  frame.fire('pointerup', { button: 2 });
  frame.fire('mouseup', { button: 2 });
  frame.fire('contextmenu', { button: 2, clientX: 10, clientY: 20 });
  assert.ok(document.body.querySelector('[data-action="context-widget-export"]'));
});
