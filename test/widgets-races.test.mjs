import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { dom, tick } from './widgets-dom.mjs';
import { writeZip } from '../engine/zip.mjs';
import { checkPackage } from '../engine/service/widget-package.mjs';
import { listWidgetGrants, putGrant } from '../engine/service/widget-grants.mjs';
import { mintWidgetFrame, serveWidgetFrame } from '../engine/service/chats.mjs';
import { createApi } from '../gui/app/api.mjs';
import { text } from '../gui/app/i18n.mjs';
import { createWidgetLayer } from '../gui/app/widget-windows.mjs';
import { reconcileAccess } from '../gui/app/widget-access.mjs';

// ---- the service: what an address answers when grants are written in any order

const SITE = 'https://forecast.example';

// A chat that shows one package widget, with a local text file in the package. Domain functions only, no listener.
async function packageWorld(t) {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const context = { store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, principal: { audience: 'desktop', unitId: 'root:master' }, projects: [] };
  const chat = randomUUID();
  const message = randomUUID();
  const asset = `${randomUUID()}.m1w`;
  const dir = path.join(context.paths.mind, 'user', 'relay', 'chats', chat);
  const assets = path.join(context.paths.mind, 'user', 'relay', 'assets');
  await mkdir(dir, { recursive: true });
  await mkdir(assets, { recursive: true });
  const manifest = { format: 'onem1nd-widget-1', id: 'weather', name: 'Weather', permissions: { network: [SITE], networkReason: 'To read the forecast.' } };
  const bytes = writeZip([
    { name: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
    { name: 'index.html', bytes: Buffer.from('<p>Weather</p>') },
    { name: 'info.txt', bytes: Buffer.from('local') },
  ]);
  const { hash } = await checkPackage(bytes);
  await writeFile(path.join(assets, asset), bytes);
  await writeFile(path.join(dir, 'chat.md'), `id: ${chat}\ntitle: Weather\nkind: direct\nmembers: ["root:master"]\n\n`);
  const attachment = { kind: 'widget', path: asset, hash, package: true, label: 'Weather', widget: { id: 'weather' }, permissions: manifest.permissions };
  await writeFile(path.join(dir, `${message}.md`), [
    `id: ${message}`, 'from: master', 'from-id: root:master', `to-id: chat:${chat}`, 'machine: DESKTOP',
    'timestamp: 2026-10-10T12:00:00.000Z', 'subject: Weather', `thread-id: ${chat}`, 'kind: message', `attachments: ${JSON.stringify([attachment])}`, '', 'Weather',
  ].join('\n'));
  const readLocal = (url) => serveWidgetFrame(context, url.split('/')[2], { name: 'info.txt', origin: 'https://example.invalid' }).then((answer) => answer.status, (error) => error.status);
  return { context, hash, chat, asset, readLocal };
}

test('an address minted with the stored list keeps answering when an older grant write finishes after a newer one', async (t) => {
  const { context, hash, chat, asset, readLocal } = await packageWorld(t);
  const atPulse = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const first = putGrant({ ...context, pulse: { changed: () => { atPulse.resolve(); return resume.promise; } } }, hash, { network: [SITE] });
  await atPulse.promise;
  let current;
  try {
    await putGrant(context, hash, { network: [] });
    current = await mintWidgetFrame(context, chat, asset);
    assert.deepEqual(current.granted, []);
    assert.equal(await readLocal(current.url), 200);
  } finally {
    resume.resolve();
    await first;
  }
  assert.deepEqual((await listWidgetGrants(context)).grants[0].network, []);
  assert.equal(await readLocal(current.url), 200, 'the late write does not end the address minted with the stored list');
});

test('an address answers only while its list is the stored one: it stops when the grant changes and answers again when it comes back', async (t) => {
  const { context, hash, chat, asset, readLocal } = await packageWorld(t);
  const none = await mintWidgetFrame(context, chat, asset);
  assert.equal(await readLocal(none.url), 200);
  await putGrant(context, hash, { network: [SITE] });
  assert.equal(await readLocal(none.url), 404, 'an address with fewer sites than stored answers nothing');
  const one = await mintWidgetFrame(context, chat, asset);
  assert.equal(await readLocal(one.url), 200);
  await putGrant(context, hash, { network: [] });
  assert.equal(await readLocal(one.url), 404, 'an address with a site taken back answers nothing');
  assert.equal(await readLocal(none.url), 200, 'the address whose list is the stored one again answers again');
});

test('a page that missed a grant and its return keeps a live frame after the stream comes back', async (t) => {
  const { context, hash, chat, asset, readLocal } = await packageWorld(t);
  const { win, document, storage } = dom();
  let url;
  let minted = 0;
  const opened = Promise.withResolvers();
  const mint = async () => {
    const answer = await mintWidgetFrame(context, chat, asset);
    url = answer.url;
    minted += 1;
    opened.resolve();
    return answer;
  };
  const layer = createWidgetLayer(document, { window: win, storage: () => storage, mint, t: (key) => text('en', key) });
  t.after(() => layer.dispose());
  layer.arrive(chat, [{ id: 'weather', assetId: asset, hash, label: 'Weather', widget: { display: 'floating' } }]);
  await opened.promise;
  await tick();
  const entry = layer.entry(`${chat}:weather`);
  win.emit(entry.iframe.contentWindow, { onem1nd: 1, type: 'ready' });
  await putGrant(context, hash, { network: [SITE] });
  await putGrant(context, hash, { network: [] });
  await reconcileAccess(() => listWidgetGrants(context));
  await tick();
  assert.equal(entry.state, 'ready');
  assert.deepEqual({ minted, status: await readLocal(url) }, { minted: 1, status: 200 });
});

// ---- the window layer

const HASH = 'e'.repeat(64);
const assetOf = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000.m1w`;
const answerOf = (n, decided = false) => ({
  url: `https://example.invalid/widget-frame/${String(n).padStart(64, '0')}/index.html`, hash: HASH, package: true,
  permissions: { network: [SITE], networkReason: 'To show the forecast.' }, granted: [], decided,
});
const partOf = (n) => ({ id: 'forecast', label: `Forecast ${n}`, assetId: assetOf(n), hash: HASH, widget: { display: 'floating', detachable: true } });
const settle = async () => { for (let n = 0; n < 10; n += 1) await tick(); };

function layerWorld(t, { mint, bridge = null, api = null }) {
  const { win, document, storage } = dom();
  const layer = createWidgetLayer(document, { window: win, storage: () => storage, api, mint, desktop: () => bridge, t: (key) => text('en', key) });
  document.body.append(layer.element);
  t.after(() => layer.dispose());
  const entry = () => layer.entry('chat-1:forecast');
  return {
    layer, entry,
    arrive: (n) => layer.arrive('chat-1', [partOf(n)]),
    ready: () => win.emit(entry().iframe.contentWindow, { onem1nd: 1, type: 'ready' }),
    action: (key) => document.querySelector(`[data-action="widget-${key}"]`),
  };
}

test('a refusal heard while the first address is minted is what the window shows once the address arrives', async (t) => {
  const held = Promise.withResolvers();
  const world = layerWorld(t, { mint: () => held.promise });
  world.arrive(1);
  await reconcileAccess(async () => ({ grants: [{ hash: HASH, network: [] }] }), [HASH]);
  held.resolve(answerOf(1, false));
  await settle();
  world.ready();
  assert.ok(world.action('change'), 'the refusal line, not the old request');
  assert.equal(world.action('allow'), null);
});

test('Not now after Change closes the request even when the refusal is already on record', async (t) => {
  const methods = [];
  const api = createApi({
    location: { origin: 'https://example.invalid', pathname: '/', search: '', hash: '#session=fixture' },
    history: { replaceState() {} },
    fetch: async (_url, init) => {
      methods.push(init.method);
      return new Response(JSON.stringify({ contract: 'hivem1nd-gui-v3', data: { grants: [{ hash: HASH, network: [] }] }, meta: { requestId: 'r', readAt: new Date(0).toISOString(), eventCursor: 0, sync: 'local' } }), { headers: { 'content-type': 'application/json' } });
    },
  });
  const world = layerWorld(t, { mint: async () => answerOf(1, true), api });
  world.arrive(1);
  await settle();
  world.ready();
  world.action('change').click();
  assert.ok(world.action('not-now'), 'Change shows the request again');
  world.action('not-now').click();
  await settle();
  assert.deepEqual(methods, ['PUT', 'GET']);
  assert.ok(world.action('change'), 'the refusal line is back');
  assert.equal(world.action('not-now'), null);
});

test('a replacement whose old desktop window cannot be closed brings the widget back to the app instead of reporting the old window as the new one', async (t) => {
  let native = null;
  const world = layerWorld(t, {
    mint: async (_api, _chat, assetId) => answerOf(assetId === assetOf(1) ? 1 : 2),
    bridge: {
      async detach(spec) {
        if (native) return { ok: true, existing: true };
        native = spec;
        return { ok: true, existing: false };
      },
      async close() { throw new Error('close unavailable'); },
    },
  });
  world.arrive(1);
  await settle();
  world.ready();
  world.entry().node.querySelector('[data-widget-action="detach"]').click();
  await settle();
  assert.equal(world.entry().detached, true);
  world.arrive(2);
  await settle();
  assert.equal(world.entry().assetId, assetOf(2));
  assert.equal(world.entry().detached, false, 'the widget is in the app again, with the new version');
  assert.ok(world.entry().node);
});
