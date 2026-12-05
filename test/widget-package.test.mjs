import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { readZipIndex, writeZip } from '../engine/zip.mjs';
import { WIDGET_NAME, messagePart } from '../engine/service/message-parts.mjs';
import {
  WIDGET_PACKAGE_EXT, WIDGET_PACKAGE_MAX_BYTES, WIDGET_PACKAGE_MAX_DEFLATED, WIDGET_PACKAGE_MAX_DOCUMENT, WIDGET_PACKAGE_MAX_ENTRIES, WIDGET_PACKAGE_MAX_UNPACKED,
  WIDGET_PACKAGE_STORED, WIDGET_PACKAGE_TYPES,
  WidgetPackageError, checkPackage, contentTypeOf, cspFor, packFolder, packSimple, parseManifest,
} from '../engine/service/widget-package.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const text = (value) => Buffer.from(value, 'utf8');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const HTML = '<!doctype html><html><head><title>Player</title></head><body><p>Player</p></body></html>\n';
const manifest = (extra = {}) => ({ format: 'onem1nd-widget-1', name: 'Player', id: 'player', ...extra });
const json = (value) => JSON.stringify(value);
const pack = (files) => writeZip(files.map((file) => (typeof file.bytes === 'string' ? { ...file, bytes: text(file.bytes) } : file)));
const valid = (extra = {}, files = []) => pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: json(manifest(extra)) }, ...files]);
const refusedManifest = (value, pattern) => assert.throws(() => parseManifest(typeof value === 'string' ? value : json(value)), (error) => error instanceof WidgetPackageError && (pattern === undefined || pattern.test(error.message)), json(value));

test('the package constants and the file kinds are the ones of the plan', () => {
  assert.equal(WIDGET_PACKAGE_EXT, '.m1w');
  assert.equal(WIDGET_PACKAGE_MAX_BYTES, 50_000_000);
  assert.equal(WIDGET_PACKAGE_MAX_ENTRIES, 500);
  assert.equal(WIDGET_PACKAGE_MAX_UNPACKED, 200_000_000);
  assert.deepEqual(Object.keys(WIDGET_PACKAGE_TYPES), [
    'html', 'css', 'js', 'mjs', 'json', 'txt', 'svg', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'ico', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac',
    'mp4', 'm4v', 'webm', 'ogv', 'woff2', 'woff', 'ttf', 'otf',
  ]);
  assert.deepEqual(WIDGET_PACKAGE_STORED, ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'ico', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'mp4', 'm4v', 'webm', 'ogv', 'woff2', 'woff', 'ttf', 'otf']);
  assert.equal(contentTypeOf('sounds/click.MP3'), 'audio/mpeg');
  assert.equal(contentTypeOf('a/b/c.woff2'), 'font/woff2');
  assert.equal(contentTypeOf('x.html'), 'text/html; charset=utf-8');
  assert.ok(WIDGET_NAME.test(`0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90${WIDGET_PACKAGE_EXT}`), 'the message parts accept the package ending');
});

test('a manifest with every field is read into its stored shape', () => {
  const read = parseManifest(json(manifest({
    version: '1.2.0',
    author: 'Ana',
    icon: 'img/icon.png',
    display: 'floating',
    width: 340,
    height: 330,
    detachable: true,
    chrome: 'default',
    controls: [{ id: 'play', kind: 'button', icon: 'play' }],
    permissions: { network: ['https://API.Example', 'https://api.example', 'https://*.cdn.example:8443'], networkReason: '  To get the data.  ' },
  })));
  assert.deepEqual(read, {
    name: 'Player',
    id: 'player',
    version: '1.2.0',
    author: 'Ana',
    icon: 'img/icon.png',
    widget: { id: 'player', display: 'floating', width: 340, height: 330, detachable: true, chrome: 'default', controls: [{ id: 'play', kind: 'button', icon: 'play' }] },
    permissions: { network: ['https://api.example', 'https://*.cdn.example:8443'], networkReason: 'To get the data.' },
  });
  assert.deepEqual(parseManifest(json(manifest())), {
    name: 'Player', id: 'player', version: null, author: null, icon: null,
    widget: { id: 'player', display: 'inline', width: null, height: 160, detachable: false, chrome: 'default' },
    permissions: { network: [] },
  });
  const own = parseManifest(json(manifest({ display: 'floating', chrome: 'own', barWidth: 200 }))).widget;
  assert.deepEqual([own.chrome, own.barWidth, own.barHeight, own.width, own.height], ['own', 200, 48, 420, 300]);
  assert.deepEqual(parseManifest(json(manifest({ permissions: {} }))).permissions, { network: [] });
  assert.equal(parseManifest(Buffer.from(json(manifest()))).id, 'player', 'bytes are read as text');
});

test('the display options of a manifest are checked by the same rules as the widget part of a message', () => {
  const part = (widget) => messagePart({ kind: 'widget', path: '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90.html', label: 'Player', widget }, (reason) => { throw new Error(reason); });
  for (const options of [
    { id: 'p' }, { id: 'p', height: 800 }, { id: 'p', width: 9999 }, { id: 'p', display: 'floating' }, { id: 'p', display: 'floating', chrome: 'own', barHeight: 72 },
    { id: 'p', display: 'floating', controls: [{ id: 'a', kind: 'select', options: ['x', 'y'] }] },
  ]) {
    const { id, ...rest } = options;
    assert.deepEqual(parseManifest(json(manifest({ id, ...rest }))).widget, part(options).widget, json(options));
  }
  for (const options of [
    { height: 59 }, { height: 801 }, { display: 'popup' }, { display: 'floating', width: 100 }, { display: 'floating', height: 1201 }, { detachable: true },
    { display: 'floating', chrome: 'weird' }, { display: 'floating', barWidth: 300 }, { display: 'floating', chrome: 'own', barWidth: 100 },
    { controls: [{ id: 'a', kind: 'button', icon: 'play' }] }, { display: 'floating', controls: [{ id: 'a', kind: 'button' }] },
    { display: 'floating', controls: [{ id: 'A', kind: 'button', icon: 'play' }] }, { display: 'floating', controls: [{ id: 'a', kind: 'button', icon: 'nope' }] },
    { display: 'floating', controls: Array.from({ length: 7 }, (_, index) => ({ id: `c${index}`, kind: 'button', icon: 'play' })) },
  ]) {
    refusedManifest(manifest(options));
    assert.throws(() => part({ id: 'player', ...options }), undefined, json(options));
  }
});

test('a manifest refuses everything outside its shape, with a reason', () => {
  refusedManifest('not json', /not valid JSON/);
  refusedManifest('[]', /JSON object/);
  refusedManifest('null', /JSON object/);
  refusedManifest({ ...manifest(), format: 'onem1nd-widget-2' }, /format/);
  refusedManifest({ name: 'Player', id: 'player' }, /format/);
  refusedManifest({ format: 'onem1nd-widget-1', id: 'player' }, /name/);
  refusedManifest(manifest({ name: '' }), /name/);
  refusedManifest(manifest({ name: '   ' }), /name/);
  refusedManifest(manifest({ name: 'x'.repeat(61) }), /name/);
  refusedManifest(manifest({ name: 'two\nlines' }), /name/);
  refusedManifest(manifest({ name: 7 }), /name/);
  refusedManifest({ format: 'onem1nd-widget-1', name: 'Player' }, /id/);
  refusedManifest(manifest({ id: 'Player' }), /id/);
  refusedManifest(manifest({ id: '-player' }), /id/);
  refusedManifest(manifest({ id: 'a'.repeat(65) }), /id/);
  refusedManifest(manifest({ version: 'x'.repeat(21) }), /version/);
  refusedManifest(manifest({ version: 3 }), /version/);
  refusedManifest(manifest({ author: 'x'.repeat(61) }), /author/);
  refusedManifest(manifest({ author: '' }), /author/);
  refusedManifest(manifest({ icon: 5 }), /icon/);
  refusedManifest(manifest({ icon: '' }), /icon/);
  refusedManifest(manifest({ unknown: 1 }), /"unknown" is not known/);
  refusedManifest(manifest({ widget: {} }), /"widget" is not known/);
  refusedManifest(manifest({ permissions: [] }), /permissions/);
  refusedManifest(manifest({ permissions: 'network' }), /permissions/);
  refusedManifest(manifest({ permissions: { files: [] } }), /"files" is not known/);
  refusedManifest(manifest({ permissions: { network: 'https://a.example' } }), /list/);
  refusedManifest(manifest({ permissions: null }), /permissions/);
  assert.equal(parseManifest(json(manifest({ name: ' Player ' }))).name, 'Player', 'the name is trimmed');
  assert.equal(parseManifest(json(manifest({ name: 'x'.repeat(60) }))).name.length, 60);
});

test('the network sites of a manifest: https and a host name, a wildcard prefix and a port only', () => {
  const withReason = (sites) => (sites.length ? { network: sites, networkReason: 'To get the data.' } : { network: sites });
  const network = (...sites) => parseManifest(json(manifest({ permissions: withReason(sites) }))).permissions.network;
  for (const site of ['https://a.example', 'https://*.a.example', 'https://*.example.com', 'https://*.co.uk', 'https://a.example:8443', 'https://*.a.example:1', 'https://localhost', 'https://a-b.c-d.example', 'https://a.example:65535']) {
    assert.deepEqual(network(site), [site], site);
  }
  assert.deepEqual(network('HTTPS://A.Example', 'https://a.example', 'https://B.example'), ['https://a.example', 'https://b.example'], 'lower case and without repeats');
  assert.deepEqual(network(), []);
  for (const site of [
    'http://a.example', 'a.example', '//a.example', 'https://', 'https://*', '*', 'https://*.', 'https://*a.example', 'https://a.*.example',
    'https://a.example/', 'https://a.example/path', 'https://a.example?x=1', 'https://a.example#x', 'https://a.example:', 'https://a.example:0', 'https://a.example:65536', 'https://a.example:80808',
    'https://user@a.example', 'https://user:pass@a.example', 'https://a.example:8443/x', 'https://a b.example', 'https://-a.example', 'https://a-.example',
    'https://127.0.0.1', 'https://127.0.0.1:8443', 'https://[::1]', 'https://*.123', 'ftp://a.example', 'wss://a.example', 'https://a..example', 'https://.a.example',
    'https://*.com', 'https://*.localhost', 'https://*.com:8443', '', 5, null, {}, ['https://a.example'], `https://${'a'.repeat(64)}.example`, `https://${'a.'.repeat(130)}example`,
  ]) {
    refusedManifest(manifest({ permissions: { network: [site], networkReason: 'To get the data.' } }), /network site|list/);
  }
  const sixteen = Array.from({ length: 16 }, (_, index) => `https://s${index}.example`);
  assert.equal(network(...sixteen).length, 16);
  refusedManifest(manifest({ permissions: { network: [...sixteen, 'https://s16.example'], networkReason: 'To get the data.' } }), /at most 16/);
  assert.equal(network(...Array(16).fill('https://a.example')).length, 1, 'sixteen entries that repeat are within the limit');
});

test('a package must hold index.html and manifest.json, and nothing a package may not hold', async () => {
  const good = valid({}, [{ name: 'style.css', bytes: 'p { color: red }' }]);
  const checked = await checkPackage(good);
  assert.equal(checked.hash, sha256(good));
  assert.deepEqual(checked.manifest.widget.id, 'player');
  assert.deepEqual(checked.index.map((entry) => entry.name).sort(), ['index.html', 'manifest.json', 'style.css']);
  assert.equal(checked.index.find((entry) => entry.name === 'style.css').size, 16);
  assert.deepEqual((await checkPackage(Buffer.from(good))).hash, checked.hash);

  const refuses = (bytes, pattern) => assert.rejects(checkPackage(bytes), (error) => error instanceof WidgetPackageError && pattern.test(error.message));
  await refuses(pack([{ name: 'manifest.json', bytes: json(manifest()) }]), /index\.html/);
  await refuses(pack([{ name: 'index.html', bytes: HTML }]), /manifest\.json/);
  await refuses(pack([{ name: 'app/index.html', bytes: HTML }, { name: 'app/manifest.json', bytes: json(manifest()) }]), /index\.html at its root/);
  await refuses(pack([{ name: 'Index.html', bytes: HTML }, { name: 'manifest.json', bytes: json(manifest()) }]), /index\.html/);
  await refuses(valid({}, [{ name: 'run.exe', bytes: 'x' }]), /"run\.exe" is of a kind/);
  await refuses(valid({}, [{ name: 'noextension', bytes: 'x' }]), /noextension/);
  await refuses(valid({}, [{ name: 'page.php', bytes: 'x' }]), /page\.php/);
  await refuses(valid({}, [{ name: 'a.html.exe', bytes: 'x' }]), /kind/);
  await refuses(pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: 'not json' }]), /not valid JSON/);
  await refuses(pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: json(manifest({ nope: 1 })) }]), /not known/);
  await refuses(pack([{ name: 'index.html', bytes: Buffer.from([0x3c, 0xff, 0xfe, 0x3e]) }, { name: 'manifest.json', bytes: json(manifest()) }]), /index\.html is not valid UTF-8/);
  await refuses(pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: Buffer.from([0x7b, 0xff, 0x7d]) }]), /manifest is not valid UTF-8/);
  await refuses(pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: ' '.repeat(65_537) }]), /larger than 64 KB/);
  await refuses(text('not a zip archive, only a long enough line of plain text'), /not a ZIP archive/);
  await refuses(pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: json(manifest()) }, { name: 'a/../b.txt', bytes: 'x' }].slice(0, 2)).subarray(0, 40), /ZIP archive/);
  const many = Array.from({ length: WIDGET_PACKAGE_MAX_ENTRIES - 1 }, (_, index) => ({ name: `f${index}.txt`, bytes: 'x' }));
  assert.equal((await checkPackage(valid({}, many.slice(0, WIDGET_PACKAGE_MAX_ENTRIES - 2)))).index.length, WIDGET_PACKAGE_MAX_ENTRIES, 'exactly 500 entries are fine');
  await refuses(valid({}, [...many, { name: 'more.txt', bytes: 'x' }]), /more than 500 entries/);
  await refuses(Buffer.alloc(WIDGET_PACKAGE_MAX_BYTES + 1), /larger than it may be/);
});

test('an icon must be a real image of the package', async () => {
  const withIcon = (icon, bytes, name = icon) => valid({ icon }, bytes === null ? [] : [{ name, bytes }]);
  assert.equal((await checkPackage(withIcon('img/icon.png', PNG))).manifest.icon, 'img/icon.png');
  const refuses = (bytes, pattern) => assert.rejects(checkPackage(bytes), (error) => error instanceof WidgetPackageError && pattern.test(error.message));
  await refuses(withIcon('icon.png', null), /not in the package/);
  await refuses(withIcon('icon.png', text('this is text, not a PNG')), /not a whole PNG, JPEG or WebP image/);
  await refuses(withIcon('icon.png', PNG.subarray(0, 40)), /not a whole/);
  await refuses(withIcon('icon.svg', text('<svg xmlns="http://www.w3.org/2000/svg"/>')), /png, jpg or webp/);
  await refuses(withIcon('icon.gif', PNG), /png, jpg or webp/);
  await refuses(withIcon('Icon.png', PNG, 'icon.png'), /not in the package/);
  await refuses(withIcon('index.html', null), /png, jpg or webp/);
});

async function folder(context, files) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-widget-pack-'));
  context.after(() => rm(root, { recursive: true, force: true }));
  for (const [name, bytes] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await writeFile(path.join(root, name), bytes);
  }
  return root;
}

const SOUND = Buffer.from(Array.from({ length: 2000 }, (_, index) => (index * 31 + 7) % 251));

test('a folder is packed with media stored and text deflated, then checked', async (context) => {
  const root = await folder(context, {
    'index.html': HTML.repeat(20),
    'manifest.json': json(manifest({ icon: 'img/icon.png', permissions: { network: ['https://api.example'], networkReason: 'To get the data.' } })),
    'style.css': 'body { margin: 0 }\n'.repeat(50),
    'app.js': 'console.log(1);\n'.repeat(50),
    'img/icon.png': PNG,
    'sounds/click.mp3': SOUND,
    'sounds/long.wav': SOUND,
    'fonts/a.woff2': SOUND,
    'video/clip.mp4': SOUND,
    'data/notes.txt': 'notes\n'.repeat(80),
    'data/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg">'.repeat(30),
  });
  const packed = await packFolder(root);
  assert.equal(packed.hash, sha256(packed.bytes));
  assert.equal(packed.manifest.name, 'Player');
  assert.deepEqual(packed.manifest.permissions, { network: ['https://api.example'], networkReason: 'To get the data.' });
  const methods = Object.fromEntries(readZipIndex(packed.bytes).entries.map((entry) => [entry.name, entry.method]));
  assert.deepEqual(methods, {
    'app.js': 8, 'data/logo.svg': 8, 'data/notes.txt': 8, 'fonts/a.woff2': 0, 'img/icon.png': 0, 'index.html': 8, 'manifest.json': 8, 'sounds/click.mp3': 0, 'sounds/long.wav': 0, 'style.css': 8, 'video/clip.mp4': 0,
  });
  assert.deepEqual(Object.keys(methods), Object.keys(methods).sort(), 'the entries are in a fixed order');
  assert.equal((await packFolder(root)).hash, packed.hash, 'the same folder packs to the same bytes');
  assert.equal((await checkPackage(packed.bytes)).hash, packed.hash);
});

test('a folder that cannot be a package is refused with a reason and a link inside is never followed', async (context) => {
  const refuses = (root, pattern) => assert.rejects(packFolder(root), (error) => error instanceof WidgetPackageError && pattern.test(error.message), String(pattern));
  const base = { 'index.html': HTML, 'manifest.json': json(manifest()) };
  await refuses(await folder(context, { 'index.html': HTML }), /manifest\.json/);
  await refuses(await folder(context, { 'manifest.json': json(manifest()) }), /index\.html/);
  await refuses(await folder(context, { ...base, 'tool.exe': 'x' }), /"tool\.exe" is of a kind/);
  await refuses(await folder(context, { ...base, 'sub/.hidden': 'x' }), /kind/);
  await refuses(await folder(context, { ...base, 'a b/ünï.txt': 'ok' }).then(async (root) => { await writeFile(path.join(root, 'bad.sh'), 'x'); return root; }), /bad\.sh/);
  await refuses(path.join(os.tmpdir(), 'onem1nd-widget-pack-missing-folder'), /cannot be read/);

  const deep = await folder(context, base);
  let level = deep;
  for (let index = 0; index < 8; index += 1) level = path.join(level, `d${index}`);
  await mkdir(level, { recursive: true });
  await writeFile(path.join(level, 'a.txt'), 'eight levels down');
  assert.ok((await packFolder(deep)).bytes.length > 0, 'eight levels are allowed');
  await mkdir(path.join(level, 'd8'));
  await writeFile(path.join(level, 'd8', 'a.txt'), 'nine levels down');
  await refuses(deep, /deeper than 8 levels/);

  const crowded = await folder(context, base);
  await mkdir(path.join(crowded, 'many'));
  for (let index = 0; index < WIDGET_PACKAGE_MAX_ENTRIES - 1; index += 1) await writeFile(path.join(crowded, 'many', `f${index}.txt`), 'x');
  await refuses(crowded, /more than 500 files/);
  await rm(path.join(crowded, 'many', 'f0.txt'));
  assert.ok((await packFolder(crowded)).bytes.length > 0, 'exactly 500 files are allowed');

  const linked = await folder(context, { ...base, 'real.txt': 'target' });
  let made = true;
  try { await symlink(path.join(linked, 'real.txt'), path.join(linked, 'link.txt')); } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
    made = false;
  }
  if (made) await refuses(linked, /holds a link/);
  else context.diagnostic('symbolic links cannot be made here, the link case was not run');
  const linkedFolder = await folder(context, { ...base, 'inner/real.txt': 'target' });
  made = true;
  try { await symlink(path.join(linkedFolder, 'inner'), path.join(linkedFolder, 'alias'), 'junction'); } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EACCES') throw error;
    made = false;
  }
  if (made) await refuses(linkedFolder, /holds a link/);
});

test('a simple widget packs into a package without permissions, and its options come back the same', async () => {
  const html = text(HTML);
  const options = [
    ['Chooser', { id: 'chooser', display: 'inline', width: null, height: 160, detachable: false, chrome: 'default' }],
    ['Tall one', { id: 'tall', display: 'inline', width: null, height: 800, detachable: false, chrome: 'default' }],
    ['Player', { id: 'player', display: 'floating', width: 340, height: 330, detachable: true, chrome: 'default', controls: [{ id: 'play', kind: 'button', icon: 'play' }, { id: 'speed', kind: 'select', options: ['1x', '2x'] }] }],
    ['Own chrome', { id: 'own', display: 'floating', width: 300, height: 200, detachable: false, chrome: 'own', barWidth: 200, barHeight: 40 }],
  ];
  for (const [label, widget] of options) {
    const bytes = packSimple(html, label, widget);
    assert.deepEqual(bytes, packSimple(html, label, widget), 'the same widget packs to the same bytes');
    const checked = await checkPackage(bytes);
    assert.equal(checked.manifest.name, label);
    assert.deepEqual(checked.manifest.widget, widget, label);
    assert.deepEqual(checked.manifest.permissions, { network: [] });
    assert.deepEqual(checked.index.map((entry) => entry.name), ['index.html', 'manifest.json']);
  }
});

test('the policy of a package, character for character, with no site, one site and three sites', () => {
  const prefix = 'http://127.0.0.1:5000/widget-frame/abc/';
  assert.equal(cspFor({ prefix, network: [] }),
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' http://127.0.0.1:5000/widget-frame/abc/; style-src 'unsafe-inline' http://127.0.0.1:5000/widget-frame/abc/; img-src data: blob: http://127.0.0.1:5000/widget-frame/abc/; font-src data: http://127.0.0.1:5000/widget-frame/abc/; media-src data: blob: http://127.0.0.1:5000/widget-frame/abc/; connect-src http://127.0.0.1:5000/widget-frame/abc/; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
  assert.equal(cspFor({ prefix }), cspFor({ prefix, network: [] }));
  assert.equal(cspFor({ prefix, network: ['https://api.example'] }),
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' http://127.0.0.1:5000/widget-frame/abc/; style-src 'unsafe-inline' http://127.0.0.1:5000/widget-frame/abc/; img-src data: blob: http://127.0.0.1:5000/widget-frame/abc/ https://api.example; font-src data: http://127.0.0.1:5000/widget-frame/abc/ https://api.example; media-src data: blob: http://127.0.0.1:5000/widget-frame/abc/ https://api.example; connect-src http://127.0.0.1:5000/widget-frame/abc/ https://api.example; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
  assert.equal(cspFor({ prefix, network: ['https://a.example', 'https://*.b.example', 'https://c.example:8443'] }),
    "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' http://127.0.0.1:5000/widget-frame/abc/; style-src 'unsafe-inline' http://127.0.0.1:5000/widget-frame/abc/; img-src data: blob: http://127.0.0.1:5000/widget-frame/abc/ https://a.example https://*.b.example https://c.example:8443; font-src data: http://127.0.0.1:5000/widget-frame/abc/ https://a.example https://*.b.example https://c.example:8443; media-src data: blob: http://127.0.0.1:5000/widget-frame/abc/ https://a.example https://*.b.example https://c.example:8443; connect-src http://127.0.0.1:5000/widget-frame/abc/ https://a.example https://*.b.example https://c.example:8443; form-action 'none'; base-uri 'none'; frame-ancestors 'self'");
});

test('a package part is stored with its package, permissions and hash, and only a package may carry them', () => {
  const NAME = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90';
  const fail = (reason) => { throw Object.assign(new Error(reason), { code: 'invalid' }); };
  const hash = 'ab'.repeat(32);
  const widget = { id: 'player' };
  const stored = messagePart({ kind: 'widget', path: `${NAME}.m1w`, label: 'Player', widget, package: true, permissions: { network: ['HTTPS://A.example'], networkReason: { es: ' Para el dato. ', en: ' For the data. ' } }, hash }, fail);
  assert.deepEqual(stored, { path: `${NAME}.m1w`, kind: 'widget', label: 'Player', widget: messagePart({ kind: 'widget', path: `${NAME}.html`, label: 'Player', widget }, fail).widget, package: true, permissions: { network: ['https://a.example'], networkReason: { en: 'For the data.', es: 'Para el dato.' } }, hash });
  const bad = (item) => assert.throws(() => messagePart(item, fail), { code: 'invalid' }, JSON.stringify(item));
  const base = { kind: 'widget', path: `${NAME}.m1w`, label: 'Player', widget, package: true, permissions: { network: [] }, hash };
  bad({ ...base, package: undefined });
  bad({ ...base, package: false });
  bad({ ...base, hash: undefined });
  bad({ ...base, hash: 'AB'.repeat(32) });
  bad({ ...base, hash: 'ab'.repeat(31) });
  bad({ ...base, permissions: undefined });
  bad({ ...base, permissions: { network: ['http://a.example'] } });
  bad({ ...base, permissions: { files: [] } });
  bad({ ...base, permissions: [] });
  bad({ ...base, path: `${NAME}.html` });
  bad({ kind: 'widget', path: `${NAME}.html`, label: 'Player', widget, hash });
  bad({ kind: 'widget', path: `${NAME}.html`, label: 'Player', widget, permissions: { network: [] } });
  bad({ kind: 'image', path: `${NAME}.png`, package: true });
  bad({ kind: 'link', path: 'https://example.com', hash });
  bad({ kind: 'widget-answer', path: `${NAME}.html`, permissions: { network: [] } });
  assert.deepEqual(messagePart({ ...base, permissions: { network: [] } }, fail).permissions, { network: [] });
});

test('the reason for the network permission: a text, or one text per language, trimmed and in sorted order', () => {
  const site = ['https://api.example'];
  const read = (networkReason, network = site) => parseManifest(json(manifest({ permissions: { network, ...(networkReason === undefined ? {} : { networkReason }) } }))).permissions;
  assert.deepEqual(read('  To get the forecast.  '), { network: site, networkReason: 'To get the forecast.' });
  assert.deepEqual(read({ es: ' Para el pronóstico. ', en: ' For the forecast. ' }), { network: site, networkReason: { en: 'For the forecast.', es: 'Para el pronóstico.' } });
  assert.deepEqual(Object.keys(read({ pt: 'a', es: 'b', 'pt-BR': 'c', en: 'd' }).networkReason), ['en', 'es', 'pt', 'pt-BR']);
  assert.equal(JSON.stringify(read({ es: 'b', en: 'a' })), JSON.stringify(read({ en: 'a', es: 'b' })), 'two equal manifests give equal permissions, byte for byte');
  assert.equal(read('x'.repeat(120)).networkReason.length, 120);
  assert.equal(read('x').networkReason, 'x');
  assert.equal(Object.keys(read(Object.fromEntries(['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko'].map((key) => [key, 'x']))).networkReason).length, 8);
  assert.deepEqual(read(undefined, []), { network: [] }, 'no site, no reason, and none is made up');

  const refuses = (permissions, pattern) => refusedManifest(manifest({ permissions }), pattern);
  refuses({ network: site }, /must say why in networkReason/);
  refuses({ network: [], networkReason: 'x' }, /only for a widget that names network sites/);
  refuses({ networkReason: 'x' }, /only for a widget that names network sites/);
  refuses({ network: site, networkReason: '' }, /cannot be empty/);
  refuses({ network: site, networkReason: '   ' }, /cannot be empty/);
  refuses({ network: site, networkReason: 'x'.repeat(121) }, /at most 120 characters/);
  refuses({ network: site, networkReason: `${'x'.repeat(100)}${' '.repeat(40)}y` }, /at most 120 characters/);
  refuses({ network: site, networkReason: 'two\nlines' }, /line break/);
  refuses({ network: site, networkReason: 'two\r\nlines' }, /line break/);
  refuses({ network: site, networkReason: 'ends\n' }, /line break/);
  refuses({ network: site, networkReason: 'bell\u0007' }, /control character/);
  refuses({ network: site, networkReason: 'tab\there' }, /control character/);
  refuses({ network: site, networkReason: { es: 'Para el pronóstico.' } }, /needs an "en" sentence/);
  refuses({ network: site, networkReason: Object.fromEntries(['en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'zh'].map((key) => [key, 'x'])) }, /from 1 to 8 languages/);
  refuses({ network: site, networkReason: {} }, /from 1 to 8 languages/);
  refuses({ network: site, networkReason: { en: 'x', EN: 'x' } }, /language "EN"/);
  refuses({ network: site, networkReason: { en: 'x', english: 'x' } }, /language "english"/);
  refuses({ network: site, networkReason: { en: 'x', 'pt-br': 'x' } }, /language "pt-br"/);
  refuses({ network: site, networkReason: { en: 'x', 'pt-BRA': 'x' } }, /language "pt-BRA"/);
  refuses({ network: site, networkReason: { en: 7 } }, /must be text/);
  refuses({ network: site, networkReason: { en: 'x', es: null } }, /for "es" must be text/);
  refuses({ network: site, networkReason: { en: 'x', es: 'two\nlines' } }, /for "es" cannot contain a line break/);
  refuses({ network: site, networkReason: { en: ' ' } }, /cannot be empty/);
  refuses({ network: site, networkReason: 7 }, /sentence or an object/);
  refuses({ network: site, networkReason: null }, /sentence or an object/);
  refuses({ network: site, networkReason: ['x'] }, /sentence or an object/);
  refuses({ network: site, networkReason: 'x', reason: 'x' }, /"reason" is not known/);
});

test('a wildcard site needs two labels after the star, and a package part carries the reason', () => {
  const NAME = '0b1f6c1e-6f4e-4a4b-9a4c-2f1d3c5b7a90';
  const fail = (reason) => { throw Object.assign(new Error(reason), { code: 'invalid' }); };
  const permissions = (network, networkReason = 'x') => ({ network, networkReason });
  const part = (value) => messagePart({ kind: 'widget', path: `${NAME}.m1w`, label: 'P', widget: { id: 'p' }, package: true, hash: 'ab'.repeat(32), permissions: value }, fail);
  assert.deepEqual(part(permissions(['https://*.example.com'])).permissions.network, ['https://*.example.com']);
  assert.deepEqual(part(permissions(['https://*.co.uk'])).permissions.network, ['https://*.co.uk']);
  assert.throws(() => part(permissions(['https://*.com'])), /at least two labels/);
  assert.throws(() => part(permissions(['https://*.123.456'])), /network site/);
  assert.deepEqual(part(permissions(['https://com'])).permissions.network, ['https://com'], 'a host with no star is not a wildcard');
  assert.throws(() => part({ network: ['https://a.example'] }), /must say why/);
  assert.throws(() => part({ network: [], networkReason: 'x' }), /only for a widget/);
  assert.deepEqual(part(permissions(['https://a.example'], { es: ' b ', en: ' a ' })).permissions, { network: ['https://a.example'], networkReason: { en: 'a', es: 'b' } });
});

test('every entry is read whole when a package is accepted: a wrong checksum in a file that is not the manifest, the document or the icon refuses it', async () => {
  const refuses = (bytes) => assert.rejects(checkPackage(bytes), (error) => error instanceof WidgetPackageError && /checksum|damaged|size/.test(error.message));
  const sound = Buffer.from('0123456789 a sound that is stored as it is 0123456789');
  const stored = valid({}, [{ name: 'sounds/a.mp3', bytes: sound, store: true }]);
  assert.equal((await checkPackage(stored)).index.length, 3, 'the package is fine as it is');
  const flipped = Buffer.from(stored);
  const at = flipped.indexOf(sound);
  assert.ok(at > 0);
  flipped[at + 5] ^= 0xff;
  await refuses(flipped);

  const notes = Buffer.from('a text that is deflated, a text that is deflated, a text that is deflated, a text that is deflated');
  const deflated = valid({}, [{ name: 'data/notes.txt', bytes: notes }]);
  assert.equal((await checkPackage(deflated)).index.length, 3);
  const entry = readZipIndex(deflated).entries.find((item) => item.name === 'data/notes.txt');
  const wrong = Buffer.from(deflated);
  // The checksum of the entry in the central directory is what the data is held to.
  const central = wrong.indexOf(Buffer.from('data/notes.txt'), wrong.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))) - 46;
  assert.equal(wrong.readUInt32LE(central + 16), entry.crc);
  wrong.writeUInt32LE((entry.crc ^ 1) >>> 0, central + 16);
  await refuses(wrong);

  // A package already stored was proven when it was accepted: it is checked again against its hash and manifest only.
  assert.equal((await checkPackage(flipped, { stored: true })).hash, sha256(flipped));
});

test('the ceilings: the document 8,000,000 bytes, the manifest 64 KB, a deflated file 64,000,000 bytes', async () => {
  assert.equal(WIDGET_PACKAGE_MAX_DOCUMENT, 8_000_000);
  assert.equal(WIDGET_PACKAGE_MAX_DEFLATED, 64_000_000);
  const document = (size) => pack([{ name: 'index.html', bytes: Buffer.alloc(size, 0x20) }, { name: 'manifest.json', bytes: json(manifest()) }]);
  assert.equal((await checkPackage(document(WIDGET_PACKAGE_MAX_DOCUMENT))).index.length, 2, 'a document of exactly 8,000,000 bytes is accepted');
  await assert.rejects(checkPackage(document(WIDGET_PACKAGE_MAX_DOCUMENT + 1)), (error) => error instanceof WidgetPackageError && /index\.html is larger than 8 MB/.test(error.message));

  const body = json(manifest());
  const padded = (size) => pack([{ name: 'index.html', bytes: HTML }, { name: 'manifest.json', bytes: body + ' '.repeat(size - body.length) }]);
  assert.equal((await checkPackage(padded(65_536))).manifest.name, 'Player', 'a manifest of exactly 64 KB is accepted');
  await assert.rejects(checkPackage(padded(65_537)), (error) => error instanceof WidgetPackageError && /larger than 64 KB/.test(error.message));

  const file = (size) => valid({}, [{ name: 'data/big.txt', bytes: Buffer.alloc(size, 0x61) }]);
  assert.equal((await checkPackage(file(WIDGET_PACKAGE_MAX_DEFLATED))).index.length, 3, 'a deflated file of exactly 64,000,000 bytes is accepted');
  await assert.rejects(checkPackage(file(WIDGET_PACKAGE_MAX_DEFLATED + 1)), (error) => error instanceof WidgetPackageError && /must be stored, not deflated/.test(error.message));
});

test('a host the URL parser rewrites is refused: numeric spellings of an address are not host names', () => {
  const sites = (...list) => parseManifest(json(manifest({ permissions: { network: list, networkReason: 'To get the data.' } }))).permissions.network;
  for (const site of ['https://0x7f000001', 'https://2130706433', 'https://017700000001', 'https://0x7f.1', 'https://127.1', 'https://1.2.3.0x4', 'https://*.0x7f000001', 'https://0x7f000001:8443']) {
    assert.throws(() => sites(site), (error) => error instanceof WidgetPackageError, site);
  }
  for (const site of ['https://api.example', 'https://*.cdn.example:8443', 'https://xn--bcher-kva.example', 'https://a1.example', 'https://0x.example']) assert.deepEqual(sites(site), [site], site);
});
