// P21: the sketch (boards 4-07a to 4-07c), a test in the browser (4-08) and the page that went with its session (10-2).
import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createRelay } from '../engine/relay/store.mjs';
import { CONSOLE_LINES_MAX, messagePart } from '../engine/service/message-parts.mjs';
import { foldTurn, isBrowserTool } from '../engine/service/turns.mjs';
import { validateBoard } from '../engine/service/blueprint-format.mjs';
import { validateText } from '../engine/service/editors.mjs';
import { messageParts, renderActions, renderConsole, renderShots } from '../gui/app/chat-media.mjs';
import { openSketches, renderSketch, sketchBoard, sketchName, sketchReady, sketchText, strokePath } from '../gui/app/sketch.mjs';
import { isLoopbackUrl, loopbackUrls, markGone, pageLineIsLast, servedPages } from '../gui/app/served-pages.mjs';
import { renderPageLine, sessionTimeline, turnLine } from '../gui/app/session-chat.mjs';
import { text } from '../gui/app/i18n.mjs';

class Node {
  constructor(tag, value = '') {
    this.tagName = String(tag).toUpperCase(); this.attributes = {}; this.children = []; this.listeners = {}; this.style = {}; this.own = value; this.value = '';
    this.classes = new Set();
  }
  set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); this.attributes.class = String(value); }
  get className() { return [...this.classes].join(' '); }
  get classList() { return { add: (name) => this.classes.add(name) }; }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'class') this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  removeAttribute(name) { delete this.attributes[name]; }
  append(...kids) { for (const kid of kids) this.children.push(typeof kid === 'object' ? kid : new Node('#text', String(kid))); }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  fire(type, event = {}) { for (const handler of this.listeners[type] ?? []) handler({ preventDefault() {}, ...event }); }
  click() { this.fire('click'); }
  get textContent() { return this.own + this.children.map((child) => child.textContent).join(''); }
  set textContent(value) { this.own = String(value); this.children = []; }
}
const document = { createElement: (tag) => new Node(tag), createElementNS: (_space, tag) => new Node(tag), createTextNode: (value) => new Node('#text', String(value)) };
const all = (root) => [root, ...root.children.flatMap(all)];
const find = (root, name, value) => all(root).filter((node) => node.attributes[name] !== undefined && (value === undefined || node.attributes[name] === value));
const fail = (reason) => { throw new Error(reason); };
const ASSET = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a91.png';
const RESOURCE = '6b1d2c3e-4f5a-8b6c-9d7e-0f1a2b3c4d5e';

test('the engine accepts the parts of the sketch and of a browser test, and refuses a misuse of them', () => {
  assert.deepEqual(messagePart({ kind: 'sketch', path: 'sketch', label: 'Home screen' }, fail), { path: 'sketch', kind: 'sketch', label: 'Home screen' });
  assert.throws(() => messagePart({ kind: 'sketch', path: 'elsewhere' }, fail), /path "sketch"/);
  assert.deepEqual(messagePart({ kind: 'sketch-board', path: RESOURCE, label: 'Home screen' }, fail), { path: RESOURCE, kind: 'sketch-board', label: 'Home screen' });
  assert.deepEqual(messagePart({ kind: 'sketch-text', path: RESOURCE }, fail), { path: RESOURCE, kind: 'sketch-text' });
  assert.deepEqual(messagePart({ kind: 'sketch-board', path: RESOURCE, label: 'Home screen', offer: 'msg-01_a' }, fail), { path: RESOURCE, kind: 'sketch-board', label: 'Home screen', offer: 'msg-01_a' });
  assert.throws(() => messagePart({ kind: 'sketch-text', path: RESOURCE, offer: 'has space' }, fail), /takes offer/);
  assert.throws(() => messagePart({ kind: 'sketch', path: 'sketch', offer: 'msg-01' }, fail), /takes offer/);
  assert.throws(() => messagePart({ kind: 'image', path: ASSET, offer: 'msg-01' }, fail), /takes offer/);
  assert.throws(() => messagePart({ kind: 'sketch-board', path: 'not-an-id' }, fail), /id of a Blueprint board/);
  assert.deepEqual(messagePart({ kind: 'image', path: ASSET, label: 'Before', shot: true }, fail), { path: ASSET, kind: 'image', label: 'Before', shot: true });
  assert.deepEqual(messagePart({ kind: 'image', path: ASSET }, fail), { path: ASSET, kind: 'image' });
  assert.throws(() => messagePart({ kind: 'image', path: ASSET, shot: false }, fail), /takes shot/);
  assert.throws(() => messagePart({ kind: 'link', path: 'https://example.com', shot: true }, fail), /takes shot/);
  assert.deepEqual(messagePart({ kind: 'console', path: 'console', lines: ['GET /plants 200', 'warn: icon "mint" missing'] }, fail), { path: 'console', kind: 'console', lines: ['GET /plants 200', 'warn: icon "mint" missing'] });
  assert.throws(() => messagePart({ kind: 'console', path: 'console', lines: [] }, fail), /from 1 to/);
  assert.throws(() => messagePart({ kind: 'console', path: 'console', lines: Array(CONSOLE_LINES_MAX + 1).fill('x') }, fail), /from 1 to/);
  assert.throws(() => messagePart({ kind: 'console', path: 'console', lines: ['two\nlines'] }, fail), /single-line/);
  assert.throws(() => messagePart({ kind: 'console', path: 'console', lines: ['x'.repeat(301)] }, fail), /single-line/);
  assert.throws(() => messagePart({ kind: 'text', path: RESOURCE, lines: ['x'] }, fail), /takes lines/);
});

const entry = (value, at = '2026-12-03T09:20:00.000Z') => ({ at, value });
const claudeUse = (id, name, input = {}) => entry({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });

test('a turn counts the steps of the browser tool apart from its commands', () => {
  const turn = foldTurn([
    claudeUse('a', 'mcp__playwright__browser_navigate', { url: 'http://localhost:5173' }), claudeUse('b', 'mcp__playwright__browser_click'),
    claudeUse('c', 'mcp__playwright__browser_take_screenshot'), claudeUse('d', 'mcp__playwright__browser_console_messages'),
    claudeUse('e', 'Bash', { command: 'npm test' }), entry({ type: 'result', duration_ms: 60000 }, '2026-12-03T09:21:00.000Z'),
  ]);
  assert.equal(turn.browserSteps, 4);
  assert.deepEqual(turn.tools.map((tool) => tool.command), ['npm test']);
  assert.equal(turnLine({ ...turn, tools: [], files: [] }, 'en'), 'Opened the browser, 4 steps');
  assert.equal(turnLine({ browserSteps: 4, tools: [], files: [] }, 'es'), 'Abrió el navegador, 4 pasos');
  assert.equal(turnLine({ browserSteps: 1, tools: [], files: [] }, 'en'), 'Opened the browser, 1 step');
  assert.equal(turnLine({ browserSteps: 2, tools: [{ command: 'ls', ok: true }], files: [] }, 'en'), 'Ran 1 command, opened the browser, 2 steps');
  const codex = foldTurn([
    entry({ method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'm1', server: 'browser', tool: 'navigate' } } }),
    entry({ method: 'item/started', params: { item: { type: 'mcpToolCall', id: 'm2', server: 'github', tool: 'search' } } }),
  ]);
  assert.equal(codex.browserSteps, 1);
  const cursor = foldTurn([entry({ method: 'session/update', params: { update: { sessionUpdate: 'tool_call', toolCallId: 'k1', title: 'playwright: click' } } })]);
  assert.equal(cursor.browserSteps, 1);
  assert.equal(foldTurn([claudeUse('x', 'Bash', { command: 'ls' })]).browserSteps, 0);
  assert.equal(isBrowserTool('mcp__chrome-devtools__click'), true);
  assert.equal(isBrowserTool('Bash', 'Read', 'brownie'), false);
});

test('the chat sorts a message into its screenshots, its console, its sketch offer and its sketch answer', () => {
  const parts = messageParts([
    { kind: 'image', path: ASSET, label: 'Before', shot: true }, { kind: 'image', path: '1b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a91.png', label: 'After a tap', shot: true },
    { kind: 'image', path: '2b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a91.png' },
    { kind: 'console', path: 'console', lines: ['GET /plants 200', 5, 'warn'] }, { kind: 'console', path: 'console', lines: [] },
    { kind: 'sketch', path: 'sketch', label: 'Home screen' }, { kind: 'sketch', path: 'other' },
    { kind: 'sketch-board', path: RESOURCE, label: 'Home screen' }, { kind: 'sketch-text', path: 'nope' },
  ]);
  assert.deepEqual(parts.shots.map((shot) => shot.label), ['Before', 'After a tap']);
  assert.equal(parts.images.length, 1);
  assert.deepEqual(parts.consoles, [{ lines: ['GET /plants 200', 'warn'] }]);
  assert.deepEqual(parts.sketches, [{ label: 'Home screen' }]);
  assert.deepEqual(parts.sketched, [{ kind: 'board', id: RESOURCE, label: 'Home screen' }]);
});

test('screenshots are figures with their captions and the console is one block of its lines', () => {
  const t = (key, values) => text('en', key, values);
  const shots = renderShots(document, [{ id: ASSET, label: 'Before' }, { id: 'b', label: '' }], { t, imageFor: (id) => id === ASSET ? { url: 'blob:x' } : null });
  assert.equal(shots.getAttribute('data-chat-shots'), '2');
  assert.deepEqual(all(shots).filter((node) => node.tagName === 'FIGCAPTION').map((node) => node.textContent), ['Before']);
  assert.equal(find(shots, 'data-shot-image', ASSET)[0].tagName, 'IMG');
  assert.equal(find(shots, 'data-shot-image', 'b')[0].getAttribute('data-state'), 'loading');
  const block = renderConsole(document, { lines: ['GET /plants 200', 'warn: icon "mint" missing'] }, { t });
  assert.equal(block.tagName, 'PRE');
  assert.equal(block.textContent, 'GET /plants 200\nwarn: icon "mint" missing');
});

test('a drawn sketch becomes a valid board of pen vectors, a written one a valid Void text', () => {
  const strokes = [[[10, 10], [10.4, 10.4], [50, 60], [90, 20]], [[5, 5]], []];
  assert.equal(strokePath(strokes[0]), 'M20 20 L100 120 L180 40');
  assert.equal(strokePath(strokes[1]), 'M10 10 L11 10');
  assert.equal(strokePath(strokes[2]), '');
  const requestId = randomUUID();
  const board = validateBoard(sketchBoard({ name: 'Home screen', strokes, ids: randomUUID, requestId }));
  assert.equal(board.title, 'Home screen');
  assert.match(board.id, /^home-screen-[0-9a-f]{8}$/);
  const kids = board.screens[0].root.kids;
  assert.equal(kids.length, 2);
  assert.ok(kids.every((kid) => kid.t === 'vector' && kid.kind === 'pen' && kid.strokeWidth === 4));
  const written = sketchText({ name: 'Watering reminder', text: 'At 9:00 the app lists the plants.', language: 'es', requestId });
  assert.doesNotThrow(() => validateText(written));
  assert.deepEqual(written.pages, [{ k: 'Intro', es: 'At 9:00 the app lists the plants.' }]);
  assert.equal(sketchName('  ', 'Sketch'), 'Sketch');
  assert.equal(sketchName('x'.repeat(300)).length, 120);
});

test('an offer stays open until an answer closes it, and Send waits for something to send', () => {
  const offer = (id) => ({ id, attachments: [{ kind: 'sketch', path: 'sketch' }] });
  const answer = (id) => ({ id, attachments: [{ kind: 'sketch-board', path: RESOURCE }] });
  assert.deepEqual([...openSketches([offer('a'), { id: 'b', attachments: [] }])], ['a']);
  assert.deepEqual([...openSketches([offer('a'), answer('b')])], []);
  assert.deepEqual([...openSketches([offer('a'), answer('b'), offer('c')])], ['c']);
  assert.equal(sketchReady({ mode: 'screen', strokes: [], text: '', busy: false }), false);
  assert.equal(sketchReady({ mode: 'screen', strokes: [[[1, 1]]], text: '', busy: false }), true);
  assert.equal(sketchReady({ mode: 'screen', strokes: [[[1, 1]]], text: '', busy: true }), false);
  assert.equal(sketchReady({ mode: 'text', strokes: [], text: '  ', busy: false }), false);
  assert.equal(sketchReady({ mode: 'text', strokes: [], text: 'Water at nine', busy: false }), true);
});

test('the widget has the Screen and Text tools, Cancel and Send, and Send hands over the draft', () => {
  const sent = [], draft = { mode: 'screen', strokes: [[[1, 1], [20, 20]]], text: '', busy: false, error: '' };
  let changed = 0, cancelled = 0;
  const widget = renderSketch(document, { language: 'en', draft, onChange: () => { changed += 1; }, onSend: (value) => sent.push(value), onCancel: () => { cancelled += 1; } });
  assert.equal(widget.getAttribute('data-chat-sketch'), 'screen');
  assert.deepEqual(['sketch-screen', 'sketch-text'].map((action) => find(widget, 'data-action', action)[0].textContent), ['Screen', 'Text']);
  assert.equal(find(widget, 'data-action', 'sketch-screen')[0].classes.has('primary'), true);
  assert.equal(find(widget, 'data-sketch-canvas').length, 1);
  assert.equal(all(widget).filter((node) => node.classes.has('sketch-stroke')).length, 1);
  find(widget, 'data-action', 'sketch-text')[0].click();
  assert.equal(draft.mode, 'text'); assert.equal(changed, 1);
  find(widget, 'data-action', 'sketch-send')[0].click();
  assert.equal(sent.length, 0, 'a text sketch with no words is not sent');
  draft.text = 'Water at nine';
  const again = renderSketch(document, { language: 'es', draft, onChange() {}, onSend: (value) => sent.push(value), onCancel: () => { cancelled += 1; } });
  assert.deepEqual(['sketch-screen', 'sketch-text'].map((action) => find(again, 'data-action', action)[0].textContent), ['Pantalla', 'Texto']);
  find(again, 'data-action', 'sketch-send')[0].click();
  assert.equal(sent.length, 1); assert.equal(sent[0].text, 'Water at nine');
  find(again, 'data-action', 'sketch-cancel')[0].click();
  assert.equal(cancelled, 1);
  assert.equal(find(again, 'data-action', 'sketch-send')[0].textContent, 'Enviar');
});

test('the canvas takes a stroke from the pointer and keeps it in the draft', () => {
  const draft = { mode: 'screen', strokes: [], text: '', busy: false, error: '' };
  const widget = renderSketch(document, { language: 'en', draft, onChange() {}, onSend() {}, onCancel() {} });
  const canvas = find(widget, 'data-sketch-canvas')[0];
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 300 });
  canvas.fire('pointerdown', { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
  canvas.fire('pointermove', { clientX: 60, clientY: 40 });
  canvas.fire('pointerup', {});
  assert.deepEqual(draft.strokes, [[[10, 10], [60, 40]]]);
  assert.equal(find(widget, 'data-action', 'sketch-send')[0].getAttribute('disabled'), null);
  draft.busy = true;
  canvas.fire('pointerdown', { button: 0, clientX: 1, clientY: 1, pointerId: 1 });
  assert.equal(draft.strokes.length, 1, 'nothing is drawn while the sketch is being sent');
});

const NOW = '2026-12-03T09:50:00.000Z';
const run = (id, registeredAt, state, endedAt = null) => ({ id, unitId: 'plants:builder', registeredAt, state, endedAt });
const said = (id, timestamp, body, fromId = 'plants:builder', attachments = []) => ({ id, timestamp, body, fromId, attachments });

test('an address on this computer is the agent page, any other is a site', () => {
  assert.equal(isLoopbackUrl('http://localhost:5173'), true);
  assert.equal(isLoopbackUrl('http://127.0.0.1:8080/a'), true);
  assert.equal(isLoopbackUrl('http://[::1]:3000'), true);
  assert.equal(isLoopbackUrl('https://example.com'), false);
  assert.equal(isLoopbackUrl('http://localhost.evil.example'), false);
  assert.deepEqual(loopbackUrls(said('m', NOW, 'Running at http://localhost:5173.', 'plants:builder', [{ kind: 'link', path: 'http://127.0.0.1:8080/a' }, { kind: 'link', path: 'https://example.com' }])),
    ['http://localhost:5173', 'http://127.0.0.1:8080/a']);
  assert.deepEqual(loopbackUrls(said('m', NOW, 'See http://localhost.evil.example/x')), []);
});

test('a page goes with the run that served it, and only that run', () => {
  const runs = [{ ...run('r1', '2026-12-03T09:00:00.000Z', 'stopped', '2026-12-03T09:55:00.000Z'), servedPorts: [5173] }, run('r2', '2026-12-03T10:00:00.000Z', 'registered')];
  const messages = [
    said('m1', '2026-12-03T09:50:00.000Z', 'Running at http://localhost:5173'),
    said('m2', '2026-12-03T10:05:00.000Z', 'Running again at http://localhost:5174'),
    said('m3', '2026-12-03T09:51:00.000Z', 'Docs are at https://example.com/docs'),
    said('m4', '2026-12-03T09:52:00.000Z', 'Open http://localhost:3000', 'root:master'),
  ];
  const { gone, lines } = servedPages({ messages, runs, unitId: 'plants:builder' });
  assert.deepEqual([...gone], ['m1']);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].run.id, 'r1');
  assert.deepEqual(lines[0].urls, ['http://localhost:5173']);
  assert.equal(lines[0].at, '2026-12-03T09:55:00.000Z');
  // A run that is still open keeps its page.
  assert.deepEqual([...servedPages({ messages: [messages[0]], runs: [run('r1', '2026-12-03T09:00:00.000Z', 'registered')], unitId: 'plants:builder' }).gone], []);
  // A message from before any run belongs to none.
  assert.deepEqual([...servedPages({ messages: [said('x', '2026-12-03T08:00:00.000Z', 'http://localhost:5173')], runs, unitId: 'plants:builder' }).gone], []);
});

test('the links on this computer are marked gone and the others are left alone', () => {
  const link = (href) => { const node = new Node('a'); node.setAttribute('href', href); return node; };
  const links = [link('http://localhost:5173'), link('https://example.com')];
  const row = { querySelectorAll: () => links };
  assert.equal(markGone(row, 'The page closed with its session'), 1);
  assert.equal(links[0].classes.has('gone'), true);
  assert.equal(links[0].getAttribute('title'), 'The page closed with its session');
  assert.equal(links[1].classes.has('gone'), false);
  assert.equal(markGone(null), 0);
});

test('the stopped session says the page went with it, with Resume only where it can resume', () => {
  const line = renderPageLine(document, 'en');
  assert.equal(line.getAttribute('data-page-went'), 'true');
  assert.equal(line.textContent, 'Session stopped, the page went with it');
  assert.equal(find(line, 'data-action', 'session-resume').length, 0);
  let resumed = 0;
  const withResume = renderPageLine(document, 'es', { onResume: () => { resumed += 1; } });
  assert.equal(find(withResume, 'data-page-went', 'true')[0].textContent, 'Sesión detenida, la página se cerró');
  const button = find(withResume, 'data-action', 'session-resume')[0];
  assert.equal(button.textContent, 'Reanudar');
  button.click();
  assert.equal(resumed, 1);
  // In the timeline the line comes right after the end of the run, after the messages and turns before it.
  const timeline = sessionTimeline({ messages: [{ id: 'm', timestamp: '2026-12-03T09:50:00.000Z' }], turns: [{ id: 't', endedAt: '2026-12-03T09:51:00.000Z' }],
    pages: [{ run: { id: 'r1' }, at: '2026-12-03T09:55:00.000Z' }] });
  assert.deepEqual(timeline.map((item) => item.type), ['message', 'turn', 'page']);
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('what an agent sends through the relay keeps the screenshots, their captions, the console and the sketch offer', async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-p21-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const mind = path.join(root, 'mind');
  for (const [project, unit] of [['alpha', 'executor-alpha'], ['beta', 'executor-beta']]) {
    await mkdir(path.join(mind, 'user', 'projects', project, 'state'), { recursive: true });
    await writeFile(path.join(mind, 'user', 'projects', project, 'state', `${unit}.md`), `unit: ${unit}\nstate: in\nmachine: TESTBOX\n\nWorking.\n`);
  }
  await writeFile(path.join(mind, 'user', 'routes.md'), '## Projects\n- alpha\n- beta\n');
  const bind = async (unit) => {
    const relay = await createRelay({ mindPath: mind, hostname: 'TESTBOX', sessionId: `${unit}-session`, client: 'codex' });
    await relay.register({ unit, nativeSessionId: `${unit}-native` });
    return relay;
  };
  const alice = await bind('executor-alpha'), bob = await bind('executor-beta');
  const before = path.join(root, 'before.png'), after = path.join(root, 'after.png');
  await writeFile(before, PNG); await writeFile(after, PNG);
  await alice.send({ to: 'executor-beta', subject: 'Test', body: 'Marking a plant works.', attachments: [
    { kind: 'image', path: before, label: 'Before', shot: true }, { kind: 'image', path: after, label: 'After a tap', shot: true },
    { kind: 'console', path: 'console', lines: ['GET /plants 200', 'warn: icon "mint" missing'] },
    { kind: 'sketch', path: 'sketch', label: 'Home screen' },
  ] });
  const assets = await readdir(path.join(mind, 'user', 'relay', 'assets'));
  assert.equal(assets.length, 2);
  const [message] = (await bob.read({})).messages;
  assert.deepEqual(message.attachments.map((part) => [part.kind, part.label ?? null, part.shot ?? null]), [['image', 'Before', true], ['image', 'After a tap', true], ['console', null, null], ['sketch', 'Home screen', null]]);
  assert.deepEqual(message.attachments[2].lines, ['GET /plants 200', 'warn: icon "mint" missing']);
  assert.equal(message.attachments[2].path, 'console');
  await assert.rejects(() => alice.send({ to: 'executor-beta', subject: 'Bad', body: '', attachments: [{ kind: 'console', path: 'console', lines: [] }] }), /from 1 to/);
});

test('while the page line is the last line of a stopped agent, the stopped line above the field steps aside', () => {
  const runs = [{ id: 'r1', registeredAt: '2026-12-03T09:00:00.000Z' }, { id: 'r2', registeredAt: '2026-12-03T10:00:00.000Z' }];
  const stopped = { kind: 'stopped' };
  assert.equal(pageLineIsLast({ timeline: [{ type: 'message' }, { type: 'page', page: { run: { id: 'r2' } } }], runs, live: stopped }), true);
  assert.equal(pageLineIsLast({ timeline: [{ type: 'page', page: { run: { id: 'r2' } } }, { type: 'message' }], runs, live: stopped }), false, 'a message after the line');
  assert.equal(pageLineIsLast({ timeline: [{ type: 'page', page: { run: { id: 'r1' } } }], runs, live: stopped }), false, 'the page of an earlier run');
  assert.equal(pageLineIsLast({ timeline: [{ type: 'page', page: { run: { id: 'r2' } } }], runs, live: { kind: 'working' } }), false, 'the agent is working');
  assert.equal(pageLineIsLast({ timeline: [], runs, live: stopped }), false);
});

test('a board is a card of the file with its mark, its name and the word Blueprint, and the other buttons stay buttons', () => {
  const t = (key, values) => text('en', key, values);
  const row = renderActions(document, [{ kind: 'board', target: RESOURCE, label: 'Home screen' }, { kind: 'link', target: 'https://example.com', label: 'Docs' }], { t, titleOf: () => '', onOpen() {} });
  const [card, link] = all(row).filter((node) => node.attributes['data-chat-action'] !== undefined);
  assert.equal(card.getAttribute('data-chat-action'), 'board');
  assert.equal(card.classes.has('chat-file'), true);
  assert.deepEqual(card.children.filter((node) => node.tagName === 'B' || node.classes.has('chat-file-kind')).map((node) => node.textContent), ['Home screen', 'Blueprint']);
  assert.equal(link.classes.has('chat-file'), false);
});

test('the sketch canvas takes the size the window shows it in, and the board is twice that', () => {
  const draft = { mode: 'screen', strokes: [], text: '', busy: false, error: '' };
  const widget = renderSketch(document, { language: 'en', draft, onChange() {}, onSend() {}, onCancel() {} });
  const canvas = find(widget, 'data-sketch-canvas')[0];
  assert.equal(canvas.getAttribute('preserveAspectRatio'), 'none');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 372, height: 300 });
  canvas.fire('pointerdown', { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
  canvas.fire('pointermove', { clientX: 60, clientY: 40 });
  canvas.fire('pointerup', {});
  assert.deepEqual(draft.size, { width: 372, height: 300 });
  assert.equal(canvas.getAttribute('viewBox'), '0 0 372 300');
  const board = validateBoard(sketchBoard({ name: 'Home screen', strokes: draft.strokes, ids: randomUUID, requestId: randomUUID(), size: draft.size }));
  assert.deepEqual([board.screens[0].w, board.screens[0].h], [744, 600]);
});
