import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRelay } from '../engine/relay/store.mjs';
import { validateToolArguments } from '../engine/relay/mcp.mjs';
import { PART_KINDS, WIDGET_ICONS, WIDGET_MAX_BYTES, WIDGET_NAME, WIDGET_PACKAGE_EXT, messagePart, widgetOptions } from '../engine/service/message-parts.mjs';
import { WIDGET_PACKAGE_MAX_BYTES, checkPackage, packSimple } from '../engine/service/widget-package.mjs';
import { writeZip } from '../engine/zip.mjs';

const NAME = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.html';

function fail(reason) {
  throw Object.assign(new Error(reason), { code: 'invalid' });
}

const part = (widget, extra = {}) => messagePart({ kind: 'widget', path: NAME, label: 'Chooser', widget, ...extra }, fail);
const refused = (item, pattern) => assert.throws(() => messagePart(item, fail), pattern === undefined ? { code: 'invalid' } : { code: 'invalid', message: pattern }, JSON.stringify(item));

test('the widget kinds and names are part of the message parts', () => {
  assert.ok(PART_KINDS.includes('widget') && PART_KINDS.includes('widget-answer') && PART_KINDS.includes('widget-file'));
  assert.equal(WIDGET_MAX_BYTES, 2_000_000);
  assert.equal(WIDGET_ICONS.length, 20);
  assert.equal(new Set(WIDGET_ICONS).size, 20);
  assert.ok(WIDGET_NAME.test(NAME));
  for (const name of [NAME.replace('.html', '.png'), `../${NAME}`, 'chooser.html', NAME.toUpperCase()]) assert.equal(WIDGET_NAME.test(name), false, name);
});

test('an inline widget takes its defaults and a floating one its own', () => {
  assert.deepEqual(part({ id: 'chooser' }), {
    path: NAME,
    kind: 'widget',
    label: 'Chooser',
    widget: { id: 'chooser', display: 'inline', width: null, height: 160, detachable: false, chrome: 'default' },
  });
  assert.equal(part({ id: 'a', height: 60 }).widget.height, 60);
  assert.equal(part({ id: 'a', height: 800 }).widget.height, 800);
  assert.equal(part({ id: 'a', width: 5000 }).widget.width, null, 'an inline width is ignored');
  for (const width of [0, -3, 1.5, 'wide', null, NaN, {}, [], true]) assert.equal(part({ id: 'a', width }).widget.width, null, `an inline width of ${String(width)} is dropped`);
  assert.deepEqual(part({ id: 'player', display: 'floating' }).widget, {
    id: 'player', display: 'floating', width: 420, height: 300, detachable: false, chrome: 'default',
  });
  const own = part({ id: 'player', display: 'floating', chrome: 'own', detachable: true, width: 340, height: 330 }).widget;
  assert.deepEqual([own.width, own.height, own.detachable, own.chrome, own.barWidth, own.barHeight], [340, 330, true, 'own', 330, 48]);
  const bar = part({ id: 'player', display: 'floating', chrome: 'own', barWidth: 160, barHeight: 72 }).widget;
  assert.deepEqual([bar.barWidth, bar.barHeight], [160, 72]);
  assert.deepEqual([part({ id: 'a', display: 'floating', width: 200, height: 120 }).widget.width, part({ id: 'a', display: 'floating', width: 1600, height: 1200 }).widget.height], [200, 1200]);
});

test('widget controls are kept in full and an own chrome carries none', () => {
  const controls = [
    { id: 'play', kind: 'button', icon: 'play' },
    { id: 'repeat', kind: 'toggle', text: 'Repeat', selected: true },
    { id: 'speed', kind: 'select', text: 'Speed', icon: 'timer', options: ['0.5x', '1x', '2x'] },
  ];
  assert.deepEqual(part({ id: 'player', display: 'floating', controls }).widget.controls, controls);
  assert.equal(part({ id: 'player', display: 'floating', chrome: 'own', controls }).widget.controls, undefined, 'controls are ignored with an own chrome');
  assert.equal(part({ id: 'player', display: 'floating', chrome: 'own', controls: [{ id: 'bad id', kind: 'rocket' }, 'x', null] }).widget.controls, undefined, 'and dropped before they are checked, never a reason to refuse');
  assert.equal(Object.hasOwn(part({ id: 'player', display: 'floating', controls: [] }).widget, 'controls'), false, 'an empty list is no list');
  const six = Array.from({ length: 6 }, (_, index) => ({ id: `c${index}`, kind: 'button', icon: WIDGET_ICONS[index] }));
  assert.equal(part({ id: 'player', display: 'floating', controls: six }).widget.controls.length, 6);
  for (const icon of WIDGET_ICONS) assert.equal(part({ id: 'p', display: 'floating', controls: [{ id: 'c', kind: 'button', icon }] }).widget.controls[0].icon, icon);
  assert.equal(part({ id: 'p', display: 'floating', controls: [{ id: 'c', kind: 'button', text: 'x'.repeat(24) }] }).widget.controls.length, 1);
  assert.equal(part({ id: 'p', display: 'floating', controls: [{ id: 'c', kind: 'select', options: Array.from({ length: 8 }, (_, index) => `o${index}`) }] }).widget.controls[0].options.length, 8);
});

test('a widget part refuses everything outside its shape, with a reason', () => {
  const floating = (extra) => ({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', display: 'floating', ...extra } });
  const inline = (extra) => ({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', ...extra } });
  for (const bad of [
    { kind: 'widget', path: NAME, widget: { id: 'p' } },
    { kind: 'widget', path: NAME, label: '   ', widget: { id: 'p' } },
    { kind: 'widget', path: NAME, label: 'x'.repeat(61), widget: { id: 'p' } },
    { kind: 'widget', path: NAME, label: 'Chooser' },
    { kind: 'widget', path: NAME, label: 'Chooser', widget: 'p' },
    { kind: 'widget', path: NAME, label: 'Chooser', widget: [] },
    { kind: 'widget', path: 'chooser.html', label: 'Chooser', widget: { id: 'p' } },
    { kind: 'widget', path: NAME.replace('.html', '.png'), label: 'Chooser', widget: { id: 'p' } },
    { kind: 'widget-answer', path: 'chooser.html' },
    { kind: 'widget-answer', path: NAME, widget: { id: 'p' } },
    { kind: 'image', path: '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.png', widget: { id: 'p' } },
    inline({ id: undefined }), inline({ id: '' }), inline({ id: 'Upper' }), inline({ id: '-lead' }), inline({ id: 'a'.repeat(65) }), inline({ id: 7 }),
    inline({ display: 'window' }), inline({ unknown: 1 }), inline({ extra: true }),
    inline({ height: 59 }), inline({ height: 801 }), inline({ height: 100.5 }), inline({ height: '100' }),
    inline({ detachable: true }), inline({ chrome: 'own' }), inline({ controls: [{ id: 'a', kind: 'button', icon: 'play' }] }), inline({ barWidth: 300 }),
    floating({ width: 199 }), floating({ width: 1601 }), floating({ height: 119 }), floating({ height: 1201 }), floating({ width: 'x' }),
    floating({ detachable: 'yes' }), floating({ chrome: 'frame' }),
    floating({ barWidth: 300 }), floating({ barHeight: 40 }), floating({ chrome: 'own', barWidth: 159 }), floating({ chrome: 'own', barWidth: 601 }),
    floating({ chrome: 'own', barHeight: 31 }), floating({ chrome: 'own', barHeight: 73 }),
    floating({ controls: 'play' }), floating({ controls: Array.from({ length: 7 }, (_, index) => ({ id: `c${index}`, kind: 'button', icon: 'play' })) }),
    floating({ controls: ['play'] }), floating({ controls: [null] }),
    floating({ controls: [{ kind: 'button', icon: 'play' }] }),
    floating({ controls: [{ id: '', kind: 'button', icon: 'play' }] }),
    floating({ controls: [{ id: 'a\nb', kind: 'button', icon: 'play' }] }),
    floating({ controls: [{ id: 'x'.repeat(65), kind: 'button', icon: 'play' }] }),
    floating({ controls: [{ id: 'a', kind: 'button', icon: 'play' }, { id: 'a', kind: 'toggle', icon: 'check' }] }),
    floating({ controls: [{ id: 'a', kind: 'slider', icon: 'play' }] }),
    floating({ controls: [{ id: 'a', kind: 'button' }] }),
    floating({ controls: [{ id: 'a', kind: 'toggle' }] }),
    floating({ controls: [{ id: 'a', kind: 'button', icon: 'rocket' }] }),
    floating({ controls: [{ id: 'a', kind: 'button', text: 'x'.repeat(25) }] }),
    floating({ controls: [{ id: 'a', kind: 'button', text: 'two\nlines' }] }),
    floating({ controls: [{ id: 'a', kind: 'button', icon: 'play', selected: 'yes' }] }),
    floating({ controls: [{ id: 'a', kind: 'button', icon: 'play', options: ['x'] }] }),
    floating({ controls: [{ id: 'a', kind: 'select' }] }),
    floating({ controls: [{ id: 'a', kind: 'select', options: [] }] }),
    floating({ controls: [{ id: 'a', kind: 'select', options: Array.from({ length: 9 }, (_, index) => `o${index}`) }] }),
    floating({ controls: [{ id: 'a', kind: 'select', options: [4] }] }),
    floating({ controls: [{ id: 'a', kind: 'select', options: ['x'.repeat(41)] }] }),
    floating({ controls: [{ id: 'a', kind: 'button', icon: 'play', handler: 'x' }] }),
  ]) refused(bad);
  refused(inline({ unknown: 1 }), /"unknown" is not known/);
  refused({ kind: 'widget', path: NAME, widget: { id: 'p' } }, /label of 1 to 60/);
  refused(floating({ width: 10 }), /width must be a whole number from 200 to 1600/);
  refused(inline({ detachable: true }), /Only a floating widget/);
});

test('a select takes 1 to 8 options of 1 to 40 characters and no other control takes options', () => {
  const select = (options) => ({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', display: 'floating', controls: [{ id: 'a', kind: 'select', options }] } });
  const many = (count) => Array.from({ length: count }, (_, index) => `o${index}`);
  assert.deepEqual(messagePart(select(['x']), fail).widget.controls[0].options, ['x']);
  assert.equal(messagePart(select(['x'.repeat(40)]), fail).widget.controls[0].options[0].length, 40);
  assert.equal(messagePart(select(many(8)), fail).widget.controls[0].options.length, 8);
  refused(select([]), /from 1 to 8 options/);
  refused(select(many(9)), /from 1 to 8 options/);
  refused(select('abc'), /from 1 to 8 options/);
  refused(select(['x'.repeat(41)]), /1 to 40 characters/);
  refused(select(['']), /1 to 40 characters/);
  refused(select(['a\nb']), /1 to 40 characters/);
  refused(select([7]), /1 to 40 characters/);
  refused({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', display: 'floating', controls: [{ id: 'a', kind: 'toggle', text: 'T', options: ['x'] }] } }, /Only a select control takes options/);
});

test('a widget control id follows the widget id pattern', () => {
  const control = (id) => ({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', display: 'floating', controls: [{ id, kind: 'button', icon: 'play' }] } });
  for (const id of ['a', '0', 'play-pause', 'a'.repeat(64), '9-lives']) assert.equal(messagePart(control(id), fail).widget.controls[0].id, id);
  for (const id of ['', 'Play', '-play', 'play_pause', 'play pause', 'a'.repeat(65), 'caf\u00e9', 'a\nb', 7, null]) refused(control(id), /control id must be 1 to 64 characters/);
});

test('the largest valid options object stays under the 8192 characters a relay read keeps', () => {
  const controls = Array.from({ length: 6 }, (_, index) => ({
    id: `${index}${'a'.repeat(63)}`,
    kind: 'select',
    icon: WIDGET_ICONS[index],
    text: 'x'.repeat(24),
    selected: true,
    options: Array.from({ length: 8 }, (_, option) => `${option}${'o'.repeat(39)}`),
  }));
  const widget = messagePart({ kind: 'widget', path: NAME, label: 'x'.repeat(60), widget: { id: 'a'.repeat(64), display: 'floating', width: 1600, height: 1200, detachable: true, controls } }, fail).widget;
  assert.equal(widget.controls.length, 6);
  assert.equal(widget.controls[5].options.length, 8);
  assert.equal(widget.controls[5].options[7].length, 40);
  assert.ok(JSON.stringify(widget).length < 8192, String(JSON.stringify(widget).length));
});

test('every part kind that was there keeps its shape beside the widget kinds', () => {
  assert.deepEqual(messagePart({ kind: 'widget-answer', path: NAME, label: ' From the widget ' }, fail), { kind: 'widget-answer', path: NAME, label: 'From the widget' });
  assert.deepEqual(messagePart({ kind: 'widget-answer', path: NAME }, fail), { kind: 'widget-answer', path: NAME });
  assert.deepEqual(messagePart({ kind: 'link', path: 'https://example.com' }, fail), { kind: 'link', path: 'https://example.com' });
});

async function relayWorld(context) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-widgets-parts-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  const mind = path.join(root, 'mind');
  await mkdir(path.join(mind, 'user', 'projects', 'alpha', 'state'), { recursive: true });
  await mkdir(path.join(mind, 'user', 'projects', 'beta', 'state'), { recursive: true });
  await writeFile(path.join(mind, 'user', 'routes.md'), '## Projects\n- alpha\n- beta\n');
  await writeFile(path.join(mind, 'user', 'projects', 'alpha', 'state', 'executor-alpha.md'), 'unit: executor-alpha\nstate: in\nmachine: TESTBOX\n\nWorking.\n');
  await writeFile(path.join(mind, 'user', 'projects', 'beta', 'state', 'executor-beta.md'), 'unit: executor-beta\nstate: in\nmachine: TESTBOX\n\nWorking.\n');
  const bind = async (unit) => {
    const relay = await createRelay({ mindPath: mind, hostname: 'TESTBOX', sessionId: `${unit}-session`, client: 'codex' });
    await relay.register({ unit, nativeSessionId: `${unit}-native` });
    return relay;
  };
  return { root, mind, alice: await bind('executor-alpha'), bob: await bind('executor-beta') };
}

const PAGE = '<!doctype html><html><head><title>Chooser</title></head><body><p>Pick one</p><script>onem1nd.send("one")</script></body></html>\n';

test('a widget file is copied into the message assets and its options survive the message', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const file = path.join(root, 'chooser.html');
  await writeFile(file, PAGE);
  const options = { id: 'chooser', display: 'floating', width: 500, height: 320, controls: [{ id: 'go', kind: 'button', icon: 'play' }] };
  await alice.send({ to: 'executor-beta', subject: 'Widget', body: 'Pick one.', attachments: [{ kind: 'widget', path: file, label: ' Chooser ', widget: options }] });
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const [stored] = await readdir(assets);
  assert.match(stored, /^[0-9a-f-]{36}\.html$/);
  assert.ok(WIDGET_NAME.test(stored));
  assert.equal(await readFile(path.join(assets, stored), 'utf8'), PAGE);
  const [message] = (await bob.read({})).messages;
  assert.equal(message.attachments.length, 1);
  assert.deepEqual(message.attachments[0], {
    path: stored,
    kind: 'widget',
    label: 'Chooser',
    widget: { id: 'chooser', display: 'floating', width: 500, height: 320, detachable: false, chrome: 'default', controls: options.controls },
  });

  await alice.send({ to: 'executor-beta', subject: 'Again', body: 'The same widget.', attachments: [{ kind: 'widget', path: stored, label: 'Chooser', widget: { id: 'chooser' } }] });
  assert.equal((await readdir(assets)).length, 1, 'a stored widget is named, not copied again');
});

test('a widget file that is too large, not UTF-8, binary, relative or not html is refused and copies nothing', async (context) => {
  const { root, mind, alice } = await relayWorld(context);
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const widget = { id: 'chooser' };
  const make = async (name, bytes) => { const file = path.join(root, name); await writeFile(file, bytes); return file; };
  const big = await make('big.html', Buffer.alloc(WIDGET_MAX_BYTES + 1, 0x61));
  const edge = await make('edge.html', Buffer.alloc(WIDGET_MAX_BYTES, 0x61));
  const latin = await make('latin.html', Buffer.from([0x3c, 0x70, 0x3e, 0xff, 0xfe, 0x3c, 0x2f, 0x70, 0x3e]));
  const truncated = await make('truncated.html', Buffer.from([0x3c, 0x70, 0x3e, 0xe2, 0x82]));
  const nul = await make('nul.html', Buffer.from('<p>a\u0000b</p>'));
  const text = await make('notes.txt', '<p>ok</p>');
  await mkdir(path.join(root, 'folder.html'));
  const send = (attachments) => alice.send({ to: 'executor-beta', subject: 'Bad', body: '', attachments });
  for (const attachments of [
    [{ kind: 'widget', path: big, label: 'Big', widget }],
    [{ kind: 'widget', path: latin, label: 'Latin', widget }],
    [{ kind: 'widget', path: truncated, label: 'Cut', widget }],
    [{ kind: 'widget', path: nul, label: 'Nul', widget }],
    [{ kind: 'widget', path: text, label: 'Text', widget }],
    [{ kind: 'widget', path: path.join(root, 'folder.html'), label: 'Folder', widget }],
    [{ kind: 'widget', path: path.join(root, 'missing.html'), label: 'Missing', widget }],
    [{ kind: 'widget', path: 'chooser.html', label: 'Relative', widget }],
    [{ kind: 'widget', path: `..${path.sep}chooser.html`, label: 'Relative', widget }],
    [{ kind: 'widget', path: edge.replace('.html', '.html\n'), label: 'Newline', widget }],
    [{ kind: 'widget', path: edge, label: 'Bad id', widget: { id: 'Not Valid' } }],
    [{ kind: 'widget', path: edge, label: 'Unknown option', widget: { id: 'a', nope: 1 } }],
    [{ kind: 'widget', path: edge, widget }],
    [{ kind: 'widget', path: edge, label: 'Inline detach', widget: { id: 'a', detachable: true } }],
    [{ kind: 'widget', path: '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.html', label: 'Not stored', widget }],
    [{ kind: 'widget-answer', path: '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.html' }],
    [{ kind: 'widget-answer', path: edge }],
  ]) {
    await assert.rejects(send(attachments), { code: 'INVALID_ATTACHMENTS' }, JSON.stringify(attachments));
  }
  assert.deepEqual(await readdir(assets).catch(() => []), [], 'a refused message copies nothing');
  await send([{ kind: 'widget', path: edge, label: 'Edge', widget }]);
  assert.equal((await readdir(assets)).length, 1, 'a file of exactly 2,000,000 bytes is accepted');
});

test('a widget answer names a widget that is stored', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const file = path.join(root, 'chooser.html');
  await writeFile(file, PAGE);
  await alice.send({ to: 'executor-beta', subject: 'Widget', body: 'Pick one.', attachments: [{ kind: 'widget', path: file, label: 'Chooser', widget: { id: 'chooser' } }] });
  const [stored] = await readdir(path.join(mind, 'user', 'relay', 'assets'));
  await bob.send({ to: 'executor-alpha', subject: 'Answer', body: 'Layout: one', attachments: [{ kind: 'widget-answer', path: stored }] });
  const [answer] = (await alice.read({})).messages;
  assert.deepEqual(answer.attachments, [{ path: stored, kind: 'widget-answer' }]);
});

test('the send_message schema lets a widget part through', async () => {
  const call = (attachments) => validateToolArguments('send_message', { to: 'executor-beta', subject: 's', body: 'b', attachments });
  await call([{ kind: 'widget', path: 'C:\\work\\chooser.html', label: 'Chooser', widget: { id: 'chooser', display: 'inline' } }]);
});

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const PACKAGE_MANIFEST = { format: 'onem1nd-widget-1', name: ' Player ', id: 'player', display: 'floating', width: 340, height: 330, detachable: true, permissions: { network: ['https://API.example', 'https://*.cdn.example:8443'], networkReason: { es: ' Para las emisoras. ', en: ' For the stations. ' } } };
const packageBytes = (manifest = PACKAGE_MANIFEST, extra = []) => writeZip([
  { name: 'index.html', bytes: Buffer.from(PAGE) },
  { name: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) },
  { name: 'sounds/click.mp3', bytes: Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]), store: true },
  ...extra,
]);
const PLAYER = { id: 'player', display: 'floating', width: 340, height: 330, detachable: true, chrome: 'default' };

test('a package file is checked, copied under a name of its own and its fields survive the message', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const file = path.join(root, 'player.m1w');
  const bytes = packageBytes();
  await writeFile(file, bytes);
  await alice.send({ to: 'executor-beta', subject: 'Package', body: 'A player.', attachments: [{ kind: 'widget', path: file }] });
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const [stored] = await readdir(assets);
  assert.match(stored, /^[0-9a-f-]{36}\.m1w$/);
  assert.ok(WIDGET_NAME.test(stored));
  const copy = await readFile(path.join(assets, stored));
  assert.deepEqual(copy, bytes, 'the package is copied as it is');
  const [message] = (await bob.read({})).messages;
  assert.deepEqual(message.attachments, [{
    path: stored,
    kind: 'widget',
    label: 'Player',
    widget: PLAYER,
    package: true,
    permissions: { network: ['https://api.example', 'https://*.cdn.example:8443'], networkReason: { en: 'For the stations.', es: 'Para las emisoras.' } },
    hash: sha256(copy),
  }]);
  assert.equal((await checkPackage(copy)).hash, message.attachments[0].hash, 'the hash is the SHA-256 of the stored file');

  // The same file sent again is a new copy with the same hash.
  await alice.send({ to: 'executor-beta', subject: 'Again', body: 'Again.', attachments: [{ kind: 'widget', path: file }] });
  const names = await readdir(assets);
  assert.equal(names.length, 2);
  const hashes = (await bob.read({})).messages.flatMap((item) => item.attachments.map((part) => part.hash));
  assert.deepEqual([...new Set(hashes)], [sha256(bytes)]);

  // A stored package is named with the fields it was stored with.
  const named = { ...message.attachments[0], widget: { id: 'player', display: 'floating', width: 340, height: 330, detachable: true } };
  await alice.send({ to: 'executor-beta', subject: 'Named', body: 'Named.', attachments: [named] });
  assert.equal((await readdir(assets)).length, 2, 'a stored package is named, not copied again');
  const other = { ...named.permissions, networkReason: { en: 'For something else.', es: 'Para otra cosa.' } };
  const wrong = [{ ...named, hash: 'ab'.repeat(32) }, { ...named, permissions: { network: [] } }, { ...named, package: undefined }, { ...named, permissions: other }, { ...named, permissions: { ...named.permissions, networkReason: 'For the stations.' } }];
  for (const part of wrong) await assert.rejects(alice.send({ to: 'executor-beta', subject: 'Bad', body: '', attachments: [part] }), { code: 'INVALID_ATTACHMENTS' });
});

test('a folder with index.html and manifest.json is packed, checked and stored as a package', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const folder = path.join(root, 'player');
  await mkdir(path.join(folder, 'sounds'), { recursive: true });
  await writeFile(path.join(folder, 'index.html'), PAGE);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ ...PACKAGE_MANIFEST, name: 'Folder player' }));
  await writeFile(path.join(folder, 'sounds', 'click.mp3'), Buffer.from([9, 8, 7, 6]));
  await alice.send({ to: 'executor-beta', subject: 'Folder', body: 'A folder.', attachments: [{ kind: 'widget', path: folder }] });
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const [stored] = await readdir(assets);
  assert.match(stored, /^[0-9a-f-]{36}\.m1w$/);
  const copy = await readFile(path.join(assets, stored));
  const [part] = (await bob.read({})).messages[0].attachments;
  assert.equal(part.label, 'Folder player');
  assert.deepEqual(part.widget, PLAYER);
  assert.equal(part.package, true);
  assert.equal(part.hash, sha256(copy));
  assert.deepEqual((await checkPackage(copy)).index.map((entry) => entry.name), ['index.html', 'manifest.json', 'sounds/click.mp3']);
  await alice.send({ to: 'executor-beta', subject: 'Folder again', body: '', attachments: [{ kind: 'widget', path: folder }] });
  const hashes = (await bob.read({})).messages.map((item) => item.attachments[0].hash);
  assert.equal(new Set(hashes).size, 1, 'the same folder packs to the same hash');
});

test('a package or a folder that cannot be accepted is refused with its reason and copies nothing', async (context) => {
  const { root, mind, alice } = await relayWorld(context);
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const make = async (name, bytes) => { const file = path.join(root, name); await writeFile(file, bytes); return file; };
  const good = await make('good.m1w', packageBytes());
  const notZip = await make('notzip.m1w', 'this is not a ZIP archive but it is long enough to look like one');
  const noIndex = await make('noindex.m1w', writeZip([{ name: 'manifest.json', bytes: Buffer.from(JSON.stringify(PACKAGE_MANIFEST)) }]));
  const noManifest = await make('nomanifest.m1w', writeZip([{ name: 'index.html', bytes: Buffer.from(PAGE) }]));
  const badManifest = await make('badmanifest.m1w', packageBytes({ ...PACKAGE_MANIFEST, permissions: { network: ['http://a.example'] } }));
  const unknownField = await make('unknown.m1w', packageBytes({ ...PACKAGE_MANIFEST, nope: 1 }));
  const kind = await make('kind.m1w', packageBytes(PACKAGE_MANIFEST, [{ name: 'run.exe', bytes: Buffer.from('x') }]));
  const big = await make('big.m1w', Buffer.alloc(WIDGET_PACKAGE_MAX_BYTES + 1, 0x61));
  await mkdir(path.join(root, 'dir.m1w'));
  const loose = path.join(root, 'loose');
  await mkdir(loose);
  await writeFile(path.join(loose, 'index.html'), PAGE);
  const badFolder = path.join(root, 'badfolder');
  await mkdir(badFolder);
  await writeFile(path.join(badFolder, 'index.html'), PAGE);
  await writeFile(path.join(badFolder, 'manifest.json'), JSON.stringify(PACKAGE_MANIFEST));
  await writeFile(path.join(badFolder, 'tool.exe'), 'x');
  const text = await make('notes.txt', 'x');
  const send = (attachments) => alice.send({ to: 'executor-beta', subject: 'Bad', body: '', attachments });
  const cases = [
    [[{ kind: 'widget', path: notZip }], /not a ZIP archive/],
    [[{ kind: 'widget', path: noIndex }], /index\.html/],
    [[{ kind: 'widget', path: noManifest }], /manifest\.json/],
    [[{ kind: 'widget', path: badManifest }], /network site/],
    [[{ kind: 'widget', path: unknownField }], /"nope" is not known/],
    [[{ kind: 'widget', path: kind }], /run\.exe/],
    [[{ kind: 'widget', path: big }], /larger than 50 MB/],
    [[{ kind: 'widget', path: path.join(root, 'dir.m1w') }], /regular package file/],
    [[{ kind: 'widget', path: path.join(root, 'missing.m1w') }], /regular package file/],
    [[{ kind: 'widget', path: loose }], /manifest\.json/],
    [[{ kind: 'widget', path: badFolder }], /tool\.exe/],
    [[{ kind: 'widget', path: path.join(root, 'nofolder') }], /absolute path of an \.html file, a package file or a folder/],
    [[{ kind: 'widget', path: text }], /absolute path of an \.html file, a package file or a folder/],
    [[{ kind: 'widget', path: 'player.m1w' }], /absolute path/],
    [[{ kind: 'widget', path: `..${path.sep}player.m1w` }], /absolute path/],
    [[{ kind: 'widget', path: good.replace('.m1w', '.m1w\n') }], /absolute path/],
    [[{ kind: 'widget', path: good, label: 'Player' }], /"label"/],
    [[{ kind: 'widget', path: good, widget: { id: 'player' } }], /"widget"/],
    [[{ kind: 'widget', path: good, label: 'Player', widget: { id: 'player' } }], /"label", "widget"/],
    [[{ kind: 'widget', path: loose, widget: { id: 'player' } }], /"widget"/],
    [[{ kind: 'widget', path: good, package: true }], /"package"/],
    [[{ kind: 'widget', path: good, hash: 'ab'.repeat(32) }], /"hash"/],
    [[{ kind: 'widget', path: good, permissions: { network: [] } }], /"permissions"/],
    [[{ kind: 'widget', path: loose, label: 'x' }, { kind: 'widget', path: good }], /"label"/],
  ];
  for (const [attachments, pattern] of cases) {
    await assert.rejects(send(attachments), (error) => error.code === 'INVALID_ATTACHMENTS' && pattern.test(error.message), JSON.stringify(attachments));
  }
  assert.deepEqual(await readdir(assets).catch(() => []), [], 'a refused message copies nothing');
  await send([{ kind: 'widget', path: good }]);
  assert.equal((await readdir(assets)).length, 1);
});

test('a package part goes through the send_message schema with no label and no options', async () => {
  const call = (attachments) => validateToolArguments('send_message', { to: 'executor-beta', subject: 's', body: 'b', attachments });
  await call([{ kind: 'widget', path: 'C:\\work\\player.m1w' }]);
  await call([{ kind: 'widget', path: 'C:\\work\\player-folder' }]);
});

test('the package of a simple widget is accepted as a package file and keeps its label and options', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const file = path.join(root, 'exported.m1w');
  const widget = { id: 'chooser', display: 'inline', width: null, height: 220, detachable: false, chrome: 'default' };
  await writeFile(file, packSimple(Buffer.from(PAGE), 'Chooser', widget));
  await alice.send({ to: 'executor-beta', subject: 'Exported', body: '', attachments: [{ kind: 'widget', path: file }] });
  const [message] = (await bob.read({})).messages;
  assert.deepEqual([message.attachments[0].label, message.attachments[0].widget, message.attachments[0].permissions], ['Chooser', widget, { network: [] }]);
  assert.equal((await readdir(path.join(mind, 'user', 'relay', 'assets'))).length, 1);
});

test('the package ending is .m1w and no other', () => {
  const stem = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90';
  assert.ok(WIDGET_NAME.test(`${stem}.m1w`));
  assert.ok(WIDGET_NAME.test(`${stem}.html`));
  for (const ending of ['.widget', '.M1W', '.m1w.html', '.m1', '.zip']) assert.equal(WIDGET_NAME.test(`${stem}${ending}`), false, ending);
  assert.equal(WIDGET_PACKAGE_EXT, '.m1w');
  assert.deepEqual(messagePart({ kind: 'widget', path: `${stem}.m1w`, label: 'P', widget: { id: 'p' }, package: true, hash: 'ab'.repeat(32), permissions: { network: [] } }, fail).package, true);
  refused({ kind: 'widget', path: `${stem}.widget`, label: 'P', widget: { id: 'p' }, package: true, hash: 'ab'.repeat(32), permissions: { network: [] } });
});

test('a widget-file part is a widget part with the size of the file it gives, and no other part takes a size', () => {
  const file = (extra = {}) => messagePart({ kind: 'widget-file', path: NAME, label: ' Chooser ', widget: { id: 'chooser' }, size: 1234, ...extra }, fail);
  assert.deepEqual(file(), {
    path: NAME,
    kind: 'widget-file',
    label: 'Chooser',
    widget: { id: 'chooser', display: 'inline', width: null, height: 160, detachable: false, chrome: 'default' },
    size: 1234,
  });
  assert.equal(file({ size: 1 }).size, 1);
  assert.equal(file({ size: 50_000_000 }).size, 50_000_000);
  for (const size of [undefined, 0, -1, 50_000_001, 1.5, '1234', null, NaN, {}]) refused({ kind: 'widget-file', path: NAME, label: 'Chooser', widget: { id: 'chooser' }, size }, /size/);
  refused({ kind: 'widget-file', path: NAME, widget: { id: 'chooser' }, size: 5 }, /label/);
  refused({ kind: 'widget-file', path: NAME, label: 'Chooser', size: 5 }, /widget options/);
  refused({ kind: 'widget-file', path: 'chooser.html', label: 'Chooser', widget: { id: 'chooser' }, size: 5 }, /stored widget file/);
  const stored = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.m1w';
  const hash = 'ab'.repeat(32);
  const reasoned = { network: ['https://a.example'], networkReason: 'To reach a.' };
  assert.deepEqual(messagePart({ kind: 'widget-file', path: stored, label: 'P', widget: { id: 'p' }, package: true, permissions: reasoned, hash, size: 99 }, fail),
    { path: stored, kind: 'widget-file', label: 'P', widget: part({ id: 'p' }).widget, package: true, permissions: reasoned, hash, size: 99 });
  refused({ kind: 'widget-file', path: stored, label: 'P', widget: { id: 'p' }, permissions: reasoned, hash, size: 99 }, /package: true/);
  refused({ kind: 'widget-file', path: NAME, label: 'P', widget: { id: 'p' }, hash, size: 99 }, /Only a widget package/);
  // A size belongs to a widget-file part and to nothing else.
  refused({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'chooser' }, size: 1234 }, /Only a widget-file attachment takes size/);
  refused({ kind: 'widget-answer', path: NAME, size: 5 }, /Only a widget-file attachment takes size/);
  refused({ kind: 'link', path: 'https://example.com', size: 5 }, /Only a widget-file attachment takes size/);
  refused({ kind: 'image', path: NAME.replace('.html', '.png'), size: 5 }, /Only a widget-file attachment takes size/);
  refused({ path: 'notes.md', size: 5 }, /Only a widget-file attachment takes size/);
  assert.equal(Object.hasOwn(messagePart({ kind: 'widget-answer', path: NAME }, fail), 'size'), false);
});

const sizeOf = (stored, bytes) => (stored.path.endsWith('.m1w') ? bytes.length : packSimple(bytes, stored.label, stored.widget).length);

test('a widget-file part from an .html file, a package file, a folder and a stored name, with the size the service works out', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const send = (attachments) => alice.send({ to: 'executor-beta', subject: 'File', body: '', attachments });
  const lastParts = async () => (await bob.read({})).messages.flatMap((item) => item.attachments).filter((item) => item.kind === 'widget-file');

  const html = path.join(root, 'chooser.html');
  await writeFile(html, PAGE);
  await send([{ kind: 'widget-file', path: html, label: ' Chooser ', widget: { id: 'chooser', display: 'floating', width: 500, height: 320 } }]);
  const [htmlPart] = await lastParts();
  assert.match(htmlPart.path, /^[0-9a-f-]{36}\.html$/);
  assert.deepEqual([htmlPart.kind, htmlPart.label, htmlPart.widget.id, htmlPart.widget.width], ['widget-file', 'Chooser', 'chooser', 500]);
  assert.equal(htmlPart.size, sizeOf(htmlPart, await readFile(path.join(assets, htmlPart.path))), 'the size is the length of the package of the html widget');
  assert.equal(await readFile(path.join(assets, htmlPart.path), 'utf8'), PAGE, 'the html file is copied as it is');
  assert.equal(Object.hasOwn(htmlPart, 'package'), false);

  const file = path.join(root, 'player.m1w');
  const bytes = packageBytes();
  await writeFile(file, bytes);
  await send([{ kind: 'widget-file', path: file }]);
  const packagePart = (await lastParts()).find((item) => item.path.endsWith('.m1w'));
  assert.deepEqual([packagePart.label, packagePart.widget, packagePart.package, packagePart.hash, packagePart.size], ['Player', PLAYER, true, sha256(bytes), bytes.length]);
  assert.deepEqual(packagePart.permissions.networkReason, { en: 'For the stations.', es: 'Para las emisoras.' });

  const folder = path.join(root, 'player');
  await mkdir(path.join(folder, 'sounds'), { recursive: true });
  await writeFile(path.join(folder, 'index.html'), PAGE);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ ...PACKAGE_MANIFEST, name: 'Folder player' }));
  await writeFile(path.join(folder, 'sounds', 'click.mp3'), Buffer.from([9, 8, 7, 6]));
  await send([{ kind: 'widget-file', path: folder }]);
  const folderPart = (await lastParts()).find((item) => item.label === 'Folder player');
  assert.equal(folderPart.kind, 'widget-file');
  assert.equal(folderPart.size, (await readFile(path.join(assets, folderPart.path))).length);
  assert.equal(folderPart.hash, sha256(await readFile(path.join(assets, folderPart.path))));
  const copies = (await readdir(assets)).length;

  // A stored name, with the fields its widget part carries: it is named, never copied again.
  const htmlOptions = { id: 'chooser', display: 'floating', width: 500, height: 320 };
  await send([{ kind: 'widget-file', path: htmlPart.path, label: htmlPart.label, widget: htmlOptions }]);
  await send([{ kind: 'widget-file', path: packagePart.path, label: packagePart.label, widget: { id: 'player', display: 'floating', width: 340, height: 330, detachable: true }, package: true, permissions: packagePart.permissions, hash: packagePart.hash }]);
  assert.equal((await readdir(assets)).length, copies, 'a stored name is not copied again');
  const named = (await lastParts()).slice(-2);
  assert.deepEqual(named.map((item) => item.size), [htmlPart.size, packagePart.size]);
  assert.deepEqual(named.map((item) => item.kind), ['widget-file', 'widget-file']);

  // A widget part for the same stored name stays a widget part and has no size.
  await send([{ kind: 'widget', path: htmlPart.path, label: htmlPart.label, widget: htmlOptions }]);
  const widgets = (await bob.read({})).messages.flatMap((item) => item.attachments).filter((item) => item.kind === 'widget');
  assert.equal(widgets.length, 1);
  assert.equal(Object.hasOwn(widgets[0], 'size'), false);
});

test('a widget-file part that cannot be accepted is refused with its reason and copies nothing', async (context) => {
  const { root, mind, alice } = await relayWorld(context);
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const widget = { id: 'chooser' };
  const html = path.join(root, 'chooser.html');
  await writeFile(html, PAGE);
  const file = path.join(root, 'player.m1w');
  await writeFile(file, packageBytes());
  const nul = path.join(root, 'nul.html');
  await writeFile(nul, Buffer.from('<p>a\u0000b</p>'));
  const send = (attachments) => alice.send({ to: 'executor-beta', subject: 'Bad', body: '', attachments });
  const cases = [
    [[{ kind: 'widget-file', path: html, label: 'Chooser', widget, size: 100 }], /never gives its size/],
    [[{ kind: 'widget-file', path: file, size: 100 }], /never gives its size/],
    [[{ kind: 'widget-file', path: html, widget }], /label/],
    [[{ kind: 'widget-file', path: html, label: '   ', widget }], /label/],
    [[{ kind: 'widget-file', path: html, label: 'Chooser' }], /widget options/],
    [[{ kind: 'widget-file', path: html, label: 'Chooser', widget: { id: 'Not Valid' } }], /widget id/],
    [[{ kind: 'widget-file', path: nul, label: 'Nul', widget }], /NUL/],
    [[{ kind: 'widget-file', path: file, label: 'Player' }], /"label"/],
    [[{ kind: 'widget-file', path: file, widget }], /"widget"/],
    [[{ kind: 'widget-file', path: path.join(root, 'missing.html'), label: 'Missing', widget }], /regular \.html file/],
    [[{ kind: 'widget-file', path: path.join(root, 'nofolder') }], /absolute path of an \.html file, a package file or a folder/],
    [[{ kind: 'widget-file', path: 'chooser.html', label: 'Relative', widget }], /absolute path|stored widget file/],
    [[{ kind: 'widget-file', path: '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.html', label: 'Not stored', widget }], /not stored/],
    [[{ kind: 'widget-file', path: html, label: 'Chooser', widget }, { kind: 'widget-file', path: html, widget }], /label/],
  ];
  for (const [attachments, pattern] of cases) {
    await assert.rejects(send(attachments), (error) => error.code === 'INVALID_ATTACHMENTS' && pattern.test(error.message), JSON.stringify(attachments));
  }
  assert.deepEqual(await readdir(assets).catch(() => []), [], 'a refused message copies nothing');
  await send([{ kind: 'widget-file', path: html, label: 'Chooser', widget }]);
  assert.equal((await readdir(assets)).length, 1);
  // A size given with a widget part, or with a stored name, is refused too.
  const [stored] = await readdir(assets);
  await assert.rejects(send([{ kind: 'widget', path: html, label: 'Chooser', widget, size: 100 }]), { code: 'INVALID_ATTACHMENTS' });
  await assert.rejects(send([{ kind: 'widget-file', path: stored, label: 'Chooser', widget, size: 100 }]), (error) => /never gives its size/.test(error.message));
  assert.equal((await readdir(assets)).length, 1);
});

test('the send_message schema lists widget-file and describes it', async () => {
  const call = (attachments) => validateToolArguments('send_message', { to: 'executor-beta', subject: 's', body: 'b', attachments });
  await call([{ kind: 'widget-file', path: 'C:\\work\\chooser.html', label: 'Chooser', widget: { id: 'chooser' } }]);
  await call([{ kind: 'widget-file', path: 'C:\\work\\player.m1w' }]);
});

test('a package that names a site must say why, in the manifest of a file, and copies nothing otherwise', async (context) => {
  const { root, mind, alice } = await relayWorld(context);
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const send = (attachments) => alice.send({ to: 'executor-beta', subject: 'Bad', body: '', attachments });
  const noReason = path.join(root, 'noreason.m1w');
  await writeFile(noReason, packageBytes({ ...PACKAGE_MANIFEST, permissions: { network: ['https://a.example'] } }));
  const reasonNoSite = path.join(root, 'reasonnosite.m1w');
  await writeFile(reasonNoSite, packageBytes({ ...PACKAGE_MANIFEST, permissions: { network: [], networkReason: 'x' } }));
  const wide = path.join(root, 'wide.m1w');
  await writeFile(wide, packageBytes({ ...PACKAGE_MANIFEST, permissions: { network: ['https://*.com'], networkReason: 'x' } }));
  for (const [file, pattern] of [[noReason, /must say why/], [reasonNoSite, /only for a widget that names network sites/], [wide, /at least two labels/]]) {
    for (const kind of ['widget', 'widget-file']) {
      await assert.rejects(send([{ kind, path: file }]), (error) => error.code === 'INVALID_ATTACHMENTS' && pattern.test(error.message), `${kind} ${path.basename(file)}`);
    }
  }
  assert.deepEqual(await readdir(assets).catch(() => []), []);
});

test('a widget part with a key it does not have is refused with a reason; the other kinds are left as they were', async (context) => {
  const base = { kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'chooser' } };
  for (const extra of [{ colour: 'red' }, { widgets: [] }, { Label: 'x' }, { packaged: true }]) {
    refused({ ...base, ...extra }, /does not take "(colour|widgets|Label|packaged)"/);
    refused({ ...base, kind: 'widget-file', size: 5, ...extra }, /does not take/);
  }
  refused({ kind: 'widget-answer', path: NAME, colour: 'red' }, /does not take "colour"/);
  refused({ kind: 'widget-answer', path: NAME, widget: { id: 'p' } }, /does not take "widget"/);
  assert.deepEqual(messagePart({ kind: 'widget-answer', path: NAME, label: 'From the widget' }, fail), { kind: 'widget-answer', path: NAME, label: 'From the widget' });
  // Any other kind keeps what it always did: a key it does not know is let go.
  assert.deepEqual(messagePart({ kind: 'link', path: 'https://example.com', colour: 'red' }, fail), { kind: 'link', path: 'https://example.com' });
  assert.deepEqual(messagePart({ path: 'notes.md', colour: 'red' }, fail), { path: 'notes.md', kind: null });

  // The relay says the same before anything is stored.
  const { root, alice } = await relayWorld(context);
  const file = path.join(root, 'chooser.html');
  await writeFile(file, PAGE);
  const refusal = (attachments) => assert.rejects(alice.send({ to: 'executor-beta', subject: 'Widget', body: 'x', attachments }), /does not take "colour"/);
  await refusal([{ kind: 'widget', path: file, label: 'Chooser', widget: { id: 'chooser' }, colour: 'red' }]);
  await refusal([{ kind: 'widget-file', path: file, label: 'Chooser', widget: { id: 'chooser' }, colour: 'red' }]);
  await refusal([{ kind: 'widget', path: root, colour: 'red' }]);
  await refusal([{ kind: 'widget-answer', path: NAME, colour: 'red' }]);
});

test('controls of a widget with its own chrome are dropped before they are checked, never a reason to refuse', () => {
  for (const controls of [[{ id: 'Bad Id', kind: 'rocket' }], 'play', 7, [null], Array.from({ length: 9 }, () => ({ id: 'a', kind: 'button' }))]) {
    const widget = part({ id: 'player', display: 'floating', chrome: 'own', controls }).widget;
    assert.equal(Object.hasOwn(widget, 'controls'), false, JSON.stringify(controls));
  }
  refused({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', display: 'floating', controls: [{ id: 'Bad Id', kind: 'rocket' }] } });
  refused({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', controls: [{ id: 'a', kind: 'button', icon: 'play' }] } }, /Only a floating widget/);
});

test('what the service stores for a widget passes the same check again, unchanged', async (context) => {
  const options = [
    { id: 'chooser' },
    { id: 'chooser', height: 400 },
    { id: 'player', display: 'floating' },
    { id: 'player', display: 'floating', detachable: true, controls: [{ id: 'go', kind: 'button', icon: 'play' }, { id: 'speed', kind: 'select', options: ['1x', '2x'] }] },
    { id: 'player', display: 'floating', chrome: 'own' },
    { id: 'player', display: 'floating', chrome: 'own', barWidth: 160, barHeight: 72, controls: [{ id: 'go', kind: 'button', icon: 'play' }] },
    { id: 'player', display: 'floating', width: 500, height: 320, controls: [] },
  ];
  const widgetOf = (widget) => widgetOptions(widget, fail);
  for (const given of options) {
    const stored = widgetOf(given);
    assert.deepEqual(widgetOf(stored), stored, JSON.stringify(given));
    assert.deepEqual(widgetOf(widgetOf(stored)), stored);
    assert.equal(Object.hasOwn(stored, 'controls'), Boolean(stored.controls?.length), 'controls are left out when there are none');
    assert.equal(Object.hasOwn(stored, 'barWidth'), stored.chrome === 'own', 'a bar size is left out when none was given');
  }
  // The old stored shape, with an empty list and null bar sizes, is read as the same options.
  assert.deepEqual(widgetOf({ id: 'chooser', display: 'inline', width: null, height: 160, detachable: false, chrome: 'default', controls: [], barWidth: null, barHeight: null }), widgetOf({ id: 'chooser' }));
  refused({ kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'p', barWidth: 300 } });

  // A widget stored by name is given back as a file with the options its part carries.
  const { root, mind, alice, bob } = await relayWorld(context);
  const file = path.join(root, 'chooser.html');
  await writeFile(file, PAGE);
  await alice.send({ to: 'executor-beta', subject: 'Widget', body: 'x', attachments: [{ kind: 'widget', path: file, label: 'Chooser', widget: { id: 'chooser' } }] });
  const [first] = (await bob.read({})).messages[0].attachments;
  await alice.send({ to: 'executor-beta', subject: 'Again', body: 'y', attachments: [{ kind: 'widget-file', path: first.path, label: first.label, widget: first.widget }] });
  const given = (await bob.read({})).messages.flatMap((item) => item.attachments).find((item) => item.kind === 'widget-file');
  assert.deepEqual(given.widget, first.widget);
  assert.equal(given.size, packSimple(await readFile(path.join(mind, 'user', 'relay', 'assets', first.path)), first.label, first.widget).length, 'the size is the length of the package the export route gives');
});

test('a package file with a wrong checksum in a file that is not the manifest, the document or the icon is refused when it is attached, and nothing is stored', async (context) => {
  const { root, mind, alice, bob } = await relayWorld(context);
  const sound = Buffer.from('a sound that is stored as it is, long enough to be found in the archive');
  const good = packageBytes(PACKAGE_MANIFEST, [{ name: 'sounds/other.mp3', bytes: sound, store: true }]);
  const bad = Buffer.from(good);
  bad[bad.indexOf(sound) + 3] ^= 0xff;
  const assets = path.join(mind, 'user', 'relay', 'assets');
  const brokenFile = path.join(root, 'broken.m1w');
  await writeFile(brokenFile, bad);
  await assert.rejects(alice.send({ to: 'executor-beta', subject: 'Package', body: 'x', attachments: [{ kind: 'widget', path: brokenFile }] }), /checksum/);
  assert.deepEqual(await readdir(assets).catch(() => []), [], 'nothing was stored');
  assert.deepEqual((await bob.read({})).messages, []);

  const goodFile = path.join(root, 'good.m1w');
  await writeFile(goodFile, good);
  await alice.send({ to: 'executor-beta', subject: 'Package', body: 'x', attachments: [{ kind: 'widget', path: goodFile }] });
  assert.equal((await readdir(assets)).length, 1);
});

test('an agent gives no size with a widget part on any path, and a kind that is the name of an inherited property is an ordinary kind', async (context) => {
  for (const kind of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
    assert.deepEqual(messagePart({ kind, path: 'note.txt' }, fail), { kind, path: 'note.txt' }, kind);
    assert.deepEqual(messagePart({ kind, path: 'note.txt', label: ' A note ' }, fail), { kind, path: 'note.txt', label: 'A note' }, kind);
  }
  const { root, alice } = await relayWorld(context);
  const page = path.join(root, 'chooser.html');
  await writeFile(page, PAGE);
  const folder = path.join(root, 'player');
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'index.html'), PAGE);
  await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ ...PACKAGE_MANIFEST, permissions: undefined }));
  const archive = path.join(root, 'player.m1w');
  await writeFile(archive, packageBytes({ ...PACKAGE_MANIFEST, permissions: undefined }));
  const attempts = [
    { kind: 'widget', path: page, label: 'Chooser', widget: { id: 'chooser' }, size: 5 },
    { kind: 'widget', path: folder, size: 5 },
    { kind: 'widget', path: archive, size: 5 },
    { kind: 'widget', path: NAME, label: 'Chooser', widget: { id: 'chooser' }, size: 5 },
  ];
  for (const attachment of attempts) {
    await assert.rejects(alice.send({ to: 'executor-beta', subject: 'Widget', body: 'x', attachments: [attachment] }), (error) => error.code === 'INVALID_ATTACHMENTS' && /size/.test(error.message), attachment.path);
  }
  // The folder and the package go through when no size comes with them.
  await alice.send({ to: 'executor-beta', subject: 'Folder', body: 'x', attachments: [{ kind: 'widget', path: folder }, { kind: 'widget', path: archive }] });
});
