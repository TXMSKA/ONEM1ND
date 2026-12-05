import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { Server } from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { createBoard, createText, readComments } from '../engine/service/editors.mjs';
import { createHttpServer } from '../engine/service/http.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { addScreen, newSketch } from '../features/blueprint/review/sketch-format.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

function cartBoard() {
  const board = newSketch('cart', 'Cart');
  board.formatVersion = 4;
  const cart = addScreen(board, { id: 'cart-screen', title: 'Cart', x: 0, y: 0 });
  cart.root.id = 'cart-root';
  cart.root.kids.push({ id: 'cart-screen-heading', name: 'Heading', t: 'text', place: { x: 0, y: 0 }, w: 40, h: 20 });
  const checkout = addScreen(board, { id: 'checkout', title: 'Checkout', x: 500, y: 0 });
  checkout.root.id = 'checkout-root';
  return board;
}

async function setup(t, kind = 'blueprint') {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const localPath = path.join(fixture.root, 'shop');
  const state = path.join(fixture.paths.mind, 'user/state');
  await mkdir(localPath);
  await mkdir(state, { recursive: true });
  await writeFile(path.join(state, 'worker.md'), 'unit: worker\nunit-id: root:worker\nrole: executor\nscope: root\nmachine: DESKTOP\n');
  const context = { store: fixture.store, paths: fixture.paths, projects: [{ name: 'shop', localPath }], now: () => fixture.clock.now };
  const options = { project: 'shop', attached: ['root:worker'] };
  const editor = kind === 'blueprint' ? await createBoard(context, { ...options, document: cartBoard() })
    : await createText(context, { ...options, path: 'docs/cart.json', document: { title: 'Cart', pages: [{ k: 'cart', en: 'Heading' }] } });
  const listener = t.mock.method(Server.prototype, 'listen', function (port, address, ready) {
    this.address = () => ({ address, port });
    ready();
    return this;
  });
  const http = await createHttpServer({ ...context, port: 12345,
    ledger: openLedger({ ...context, machine: fixture.paths.machine }),
    credentials: { verify: () => ({ audience: 'desktop', unitId: 'root:master', capabilities: ['comment.write'] }) } });
  listener.mock.restore();
  t.after(() => http.close());

  function post(anchor) {
    const body = { text: 'Review heading', sendToAgent: true, anchor,
      expectedRevision: editor.revision, expectedCommentsRevision: editor.commentsRevision };
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    const host = `127.0.0.1:${http.port}`;
    Object.assign(req, { method: 'POST', url: `/api/v1/editors/${editor.id}/comments`, socket: { remoteAddress: '127.0.0.1' },
      headers: { host, origin: `http://${host}`, authorization: 'Bearer fixture', 'content-type': 'application/json', 'idempotency-key': randomUUID() } });
    return new Promise((resolve, reject) => {
      const res = new EventEmitter();
      res.writeHead = status => { res.statusCode = status; res.headersSent = true; };
      res.end = payload => {
        res.writableEnded = true;
        res.emit('finish');
        resolve({ status: res.statusCode, ...JSON.parse(payload) });
      };
      res.destroy = () => reject(new Error('The response closed.'));
      http.server.emit('request', req, res);
    });
  }
  async function snapshot() {
    const notices = path.join(context.paths.mind, 'user/relay/fanout');
    return { bytes: await readFile(path.join(localPath, editor.path)), revision: (await readComments(context, editor.id)).commentsRevision,
      events: http.bus.captureCursor(), notices: await readdir(notices).catch(error => { if (error.code === 'ENOENT') return []; throw error; }) };
  }
  return { editor, post, snapshot };
}

test('a screen comment resolves label breadcrumbs to the full node ID path', async t => {
  const { post, snapshot } = await setup(t);
  const before = await snapshot();
  const result = await post({ screen: 'cart-screen', element: 'cart-screen-heading', path: ['Cart', 'Heading'] });
  assert.equal(result.status, 201, JSON.stringify(result.error));
  assert.deepEqual(result.data.thread.path, ['cart-screen', 'cart-root', 'cart-screen-heading']);
  const saved = await snapshot();
  assert.deepEqual(JSON.parse(saved.bytes).threads, [result.data.thread]);
  assert.notEqual(saved.events, before.events);
  assert.equal(saved.notices.length, 1);
});

test('a page comment keeps the marker and discards the label path', async t => {
  const { editor, post, snapshot } = await setup(t);
  const page = editor.document.pages[0].id, marker = { x: 17, y: 23 };
  const result = await post({ page, marker, path: ['Cart'] });
  assert.equal(result.status, 201, JSON.stringify(result.error));
  assert.equal(result.data.thread.page, page);
  assert.deepEqual(result.data.thread.marker, marker);
  assert.deepEqual(result.data.thread.path, []);
  assert.deepEqual(JSON.parse((await snapshot()).bytes).threads, [result.data.thread]);
});

for (const [name, anchor, target, kind, code = 'anchor_changed'] of [
  ['unknown screen', { screen: 'missing-screen', element: 'cart-screen-heading' }, 'missing-screen'],
  ['unknown element', { screen: 'cart-screen', element: 'missing-element' }, 'missing-element'],
  ['element from another screen', { screen: 'cart-screen', element: 'checkout-root' }, 'checkout-root'],
  ['element without a screen', { element: 'cart-screen-heading' }, 'cart-screen-heading'],
  ['unknown page', { page: 'missing-page', marker: { x: 1, y: 2 } }, 'missing-page'],
  ['unknown Void page', { k: 'missing-text', lang: 'en', start: 0, end: 7, quote: 'Heading' }, 'missing-text', 'void'],
  ['invalid screen marker', { screen: 'cart-screen', marker: { x: 1, y: 100001 } }, 'cart-screen', 'blueprint', 'invalid_anchor'],
]) {
  test(`${name}: the refusal names the anchor and writes nothing`, async t => {
    const { post, snapshot } = await setup(t, kind);
    const before = await snapshot();
    const result = await post(anchor);
    assert.deepEqual(await snapshot(), before);
    assert.equal(result.status, code === 'invalid_anchor' ? 422 : 409, JSON.stringify(result.error));
    assert.equal(result.error.code, code);
    assert.ok(result.error.message.includes(target), result.error.message);
  });
}
