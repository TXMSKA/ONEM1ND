import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { createWidgetHost } from '../gui/widget-windows-host.mjs';
import { byAction, dom, tick } from './widgets-dom.mjs';

test('an opening entry answers each load immediately and only its latest stamped reply permits the first show', async t => {
  const { document, win, storage } = dom();
  const origin = 'https://example.invalid';
  const assetId = '00000001-0000-4000-8000-000000000000.html';
  const key = 'chat:clock';
  const open = Promise.withResolvers();
  const replies = [];
  const contents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
  let receive, spec, shows = 0;
  class Window extends EventEmitter {
    webContents = contents;
    loadURL() {}
    setIgnoreMouseEvents() {}
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
    showInactive() { shows++; }
  }
  const host = createWidgetHost({ BrowserWindow: Window, origin: () => origin,
    mainWindow: () => ({ isDestroyed: () => false, webContents: { send: (_channel, event) => receive(event) } }),
  });
  const bridge = {
    onEvent(listener) { receive = listener; return () => {}; },
    detach(request) { spec = request; host.detach(request); return open.promise; },
    held(notice) { replies.push(notice); },
  };
  const layer = createWidgetLayer(document, { window: win, storage: () => storage, desktop: () => bridge,
    mint: () => origin + '/widget-frame/' + 'a'.repeat(64), t: name => name, timeout: null,
  });
  t.after(() => { layer.dispose(); host.closeAll(); });
  layer.arrive('chat', [{ id: 'clock', assetId, widget: { detachable: true } }]);
  await tick();
  byAction(layer.entry(key).node, 'detach').click();
  await tick();

  contents.emit('did-finish-load');
  contents.emit('did-finish-load');
  const held = { key, token: spec.token, assetId, at: spec.at };
  assert.deepEqual(replies, [{ ...held, count: 1 }, { ...held, count: 2 }]);
  host.held(replies[0]);
  host.held(held);
  host.held({ ...replies[1], at: null });
  host.held({ ...replies[1], token: 'old_window' });
  assert.equal(shows, 0);
  host.held(replies[1]);
  host.held(replies[1]);
  assert.equal(shows, 1);
  open.resolve({ ok: true, existing: false });
  await tick();
  assert.equal(layer.entry(key).detached, true);
});
