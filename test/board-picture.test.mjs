// The picture of a board in an agent's answer (decision 21, board 4-07c): the first screen drawn by the format's own renderer, turned into a PNG by the hidden Edge.
import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deflateSync, inflateSync } from 'node:zlib';
import { findEdge } from '../engine/service/agent-browser.mjs';
import { BROWSER_TOOLS, callBrowserTool } from '../engine/service/browser-tools.mjs';
import { firstScreen, pictureOfBoard, screenSvg } from '../engine/service/board-picture.mjs';
import { validateBoard } from '../engine/service/blueprint-format.mjs';
import { withBoardPictures, withBoardPicturesInFile } from '../engine/service/chats.mjs';
import { createBoard } from '../engine/service/editors.mjs';
import { createEventBus } from '../engine/service/events.mjs';
import { messageParts } from '../gui/app/chat-media.mjs';
import { penVector, sketchBoard } from '../gui/app/sketch.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// ---- a PNG, read and written without a package
function readPng(bytes) {
  assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20), depth = bytes[24], type = bytes[25];
  assert.equal(depth, 8); assert.ok(type === 6 || type === 2, `colour type ${type}`);
  const channels = type === 6 ? 4 : 3;
  const parts = [];
  for (let at = 8; at < bytes.length;) { const length = bytes.readUInt32BE(at), name = bytes.subarray(at + 4, at + 8).toString(); if (name === 'IDAT') parts.push(bytes.subarray(at + 8, at + 8 + length)); at += 12 + length; }
  const raw = inflateSync(Buffer.concat(parts)), stride = width * channels, rows = [];
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)], line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? line[x - channels] : 0, b = previous[x], c = x >= channels ? previous[x - channels] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      line[x] = (line[x] + (filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : (pa <= pb && pa <= pc ? a : pb <= pc ? b : c))) & 255;
    }
    rows.push(line); previous = line;
  }
  return { width, height, at: (x, y) => [...rows[y].subarray(x * channels, x * channels + 3)] };
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buffer => { let c = 0xffffffff; for (const byte of buffer) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), 8 + data.length); return out; };
function solidPng(width, height, [r, g, b]) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) { const o = y * (width * 3 + 1) + 1 + x * 3; rows[o] = r; rows[o + 1] = g; rows[o + 2] = b; }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const SLOW = { ms: 40000 }; // a cold start of Edge on a busy machine takes longer than the few seconds an answer waits
const near = (pixel, expected, within = 12) => pixel.every((value, index) => Math.abs(value - expected[index]) <= within);

// ---- a small board: a rectangle, a text and one pen stroke
const pen = penVector([[50, 30], [90, 30]]);
const PAGE = randomUUID(), SCREEN = randomUUID();
const small = (extra = []) => validateBoard({ formatVersion: 4, id: 'small', title: 'Small', note: '', pages: [{ id: PAGE, title: 'Page 1', objects: [], order: [SCREEN] }],
  screens: [{ id: SCREEN, title: 'Small', pageId: PAGE, x: 0, y: 0, w: 200, h: 100,
    root: { id: randomUUID(), name: 'Small', t: 'box', dir: 'stack', place: { x: 0, y: 0 }, w: 200, h: 100, fill: '#ffffff', kids: [
      { id: randomUUID(), name: 'Red', t: 'box', dir: 'stack', place: { x: 10, y: 10 }, w: 80, h: 40, fill: '#d33a2c', kids: [] },
      { id: randomUUID(), name: 'Words', t: 'text', place: { x: 100, y: 10 }, w: 90, h: 30, value: 'Hi', size: 20, weight: 700 },
      { id: randomUUID(), name: 'Pen stroke', t: 'vector', kind: 'pen', place: pen.place, w: pen.w, h: pen.h, d: pen.d, fill: 'none', stroke: '#1f2933', strokeWidth: 4, opacity: 1 },
      ...extra ] } }],
  links: [], components: [], fonts: [], threads: [] });

test('the first screen of a board is the first of its first page, and the SVG inlines the pictures it can read', async () => {
  const document = small();
  assert.equal(firstScreen(document).id, document.screens[0].id);
  assert.equal(firstScreen({ screens: [] }), null);
  const image = { id: randomUUID(), name: 'Photo', t: 'image', place: { x: 120, y: 50 }, w: 40, h: 40, src: 'assets/0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a91.png' };
  const withImage = small([image]);
  const found = await screenSvg(firstScreen(withImage), { readAsset: async () => solidPng(2, 2, [0, 160, 0]) });
  assert.equal(found.missing, 0);
  assert.match(found.svg, /<image href="data:image\/png;base64,/);
  assert.deepEqual([found.width, found.height], [200, 100]);
  const gone = await screenSvg(firstScreen(withImage), { readAsset: async () => null });
  assert.equal(gone.missing, 1);
  assert.equal(gone.svg.includes('<image'), false, 'a picture that cannot be read leaves its box empty');
  const big = await screenSvg({ ...firstScreen(document), w: 3200, h: 1600 });
  assert.deepEqual([big.width, big.height], [1600, 800], 'a screen larger than 1600 px is drawn smaller');
});

test('the picture of a known small board is a PNG of the size of its screen with the colours of its shapes', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-board-picture-'));
  context.after(() => rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }));
  const bytes = await pictureOfBoard(small(), { directory });
  assert.ok(bytes);
  const png = readPng(bytes);
  assert.deepEqual([png.width, png.height], [200, 100]);
  assert.ok(near(png.at(50, 30), [0xd3, 0x3a, 0x2c]), `the rectangle: ${png.at(50, 30)}`);
  assert.ok(near(png.at(150, 85), [255, 255, 255]), `the paper: ${png.at(150, 85)}`);
  assert.ok(near(png.at(140, 60), [0x1f, 0x29, 0x33], 40), `the pen stroke: ${png.at(140, 60)}`);
  // The same board with a picture read from its asset folder, and with that picture missing.
  const image = { id: randomUUID(), name: 'Photo', t: 'image', place: { x: 120, y: 50 }, w: 40, h: 40, src: 'assets/0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a91.png' };
  const shown = readPng(await pictureOfBoard(small([image]), { directory, readAsset: async () => solidPng(4, 4, [0, 160, 0]) }));
  assert.ok(near(shown.at(125, 80), [0, 160, 0]), `the picture: ${shown.at(125, 80)}`);
  const missing = readPng(await pictureOfBoard(small([image]), { directory, readAsset: async () => { throw new Error('no such file'); } }));
  assert.deepEqual([missing.width, missing.height], [200, 100], 'a missing picture does not fail the board');
  assert.ok(near(missing.at(125, 80), [255, 255, 255]), `the empty box: ${missing.at(125, 80)}`);
});

test('with no Edge the picture is nothing and the five browser tools answer browser_unavailable', async (context) => {
  const kept = process.env.ONEM1ND_EDGE;
  process.env.ONEM1ND_EDGE = path.join(os.tmpdir(), 'onem1nd-no-such-edge', 'msedge.exe');
  context.after(() => { if (kept === undefined) delete process.env.ONEM1ND_EDGE; else process.env.ONEM1ND_EDGE = kept; });
  assert.equal(findEdge(), null);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-board-picture-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  assert.equal(await pictureOfBoard(small(), { directory }), null);
  const world = { paths: { localDirectory: directory }, store: {} };
  const arguments_ = { browser_open: { address: 'http://127.0.0.1:1/' }, browser_click: { x: 1, y: 1 }, browser_type: { text: 'x' }, browser_console: {}, browser_screenshot: {} };
  for (const name of BROWSER_TOOLS) {
    await assert.rejects(() => callBrowserTool(world, { unitId: 'project:shop:executor', sessionId: 'no-edge' }, name, arguments_[name]), { code: 'browser_unavailable', status: 503 }, name);
  }
});

async function agentWorld(context) {
  const fixture = await makeCoreFixture();
  context.after(() => dispose(fixture));
  const localPath = path.join(fixture.paths.localDirectory, 'shop');
  await mkdir(localPath, { recursive: true });
  const world = { store: fixture.store, paths: fixture.paths, projects: [{ name: 'shop', localPath }], now: () => fixture.clock.now,
    ledger: openLedger({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, machine: fixture.paths.machine }),
    bus: createEventBus({ now: () => fixture.clock.now, machine: fixture.paths.machine }) };
  const agent = { ...world, credential: { audience: 'agent', unitId: 'project:shop:executor', attached: true, token: 'agent-token' }, principal: { audience: 'agent', unitId: 'project:shop:executor' } };
  const made = await createBoard(agent, { project: 'shop', document: sketchBoard({ name: 'Home screen', strokes: [[[20, 20], [200, 20], [200, 150], [20, 150], [20, 20]]], ids: randomUUID, requestId: randomUUID() }) });
  return { fixture, agent, board: made.id };
}

async function bind(fixture, resourceId, unitId) {
  const directory = path.join(fixture.paths.mind, 'user', 'relay', 'editors');
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, `${resourceId}.json`), `${JSON.stringify({ format: 'hivem1nd-editor-binding-v1', resourceId, attached: [unitId] })}\n`);
}

test('an answer with a board gets the picture of its screen before the card, only for a board the agent is attached to', async (context) => {
  if (!findEdge()) return context.skip('Microsoft Edge is not on this computer.');
  const { fixture, agent, board } = await agentWorld(context);
  const card = { kind: 'board', path: board, label: 'Home screen' };
  // Not attached: no picture, the card stands alone.
  assert.deepEqual(await withBoardPictures(agent, [card], SLOW), [card]);
  await bind(fixture, board, 'project:shop:executor');
  const parts = await withBoardPictures(agent, [{ kind: 'link', path: 'https://example.com', label: 'Docs' }, card], SLOW);
  assert.deepEqual(parts.map(part => part.kind), ['link', 'image', 'board']);
  assert.equal(parts[1].label, 'Home screen');
  assert.equal(parts[2], card);
  const png = readPng(await readFile(path.join(fixture.paths.mind, 'user', 'relay', 'assets', parts[1].path)));
  assert.deepEqual([png.width, png.height], [800, 600], 'the screen of a sketch: twice its 400 by 300 canvas');
  assert.ok(near(png.at(200, 40), [0x1f, 0x29, 0x33], 60), `the stroke of the sketch: ${png.at(200, 40)}`);
  assert.ok(near(png.at(600, 500), [255, 255, 255]), `the paper: ${png.at(600, 500)}`);
  // What the chat shows: the picture, then the card.
  const shown = messageParts(parts);
  assert.equal(shown.images.length, 1); assert.deepEqual(shown.actions.map(action => action.kind), ['link', 'board']);
  // A card that follows the agent's own image, and a message with no board, are left as they are.
  const own = [{ kind: 'image', path: parts[1].path }, card];
  assert.equal(await withBoardPictures(agent, own, SLOW).then(list => list.length), 2);
  const none = [{ kind: 'link', path: 'https://example.com' }];
  assert.equal(await withBoardPictures(agent, none, SLOW), none);
  // The message an agent's own tool wrote as a file in a chat.
  const file = Buffer.from(`id: m1\nfrom-id: project:shop:executor\nattachments: ${JSON.stringify([card])}\n\nHere it is.\n`);
  const written = (await withBoardPicturesInFile(agent, file, SLOW)).toString('utf8');
  const attachments = JSON.parse(/^attachments: (.*)$/m.exec(written)[1]);
  assert.deepEqual(attachments.map(part => part.kind), ['image', 'board']);
  assert.match(written, /Here it is\./);
  const person = Buffer.from(`id: m2\nfrom-id: root:master\nattachments: ${JSON.stringify([card])}\n\nLook.\n`);
  assert.equal(await withBoardPicturesInFile(agent, person, SLOW), person, 'the person\'s own message is never drawn');
});

test('with no Edge an answer with a board shows the card alone and nothing fails', async (context) => {
  const kept = process.env.ONEM1ND_EDGE;
  process.env.ONEM1ND_EDGE = path.join(os.tmpdir(), 'onem1nd-no-such-edge', 'msedge.exe');
  context.after(() => { if (kept === undefined) delete process.env.ONEM1ND_EDGE; else process.env.ONEM1ND_EDGE = kept; });
  const { fixture, agent, board } = await agentWorld(context);
  await bind(fixture, board, 'project:shop:executor');
  const card = { kind: 'board', path: board, label: 'Home screen' };
  assert.deepEqual(await withBoardPictures(agent, [card], SLOW), [card]);
});
