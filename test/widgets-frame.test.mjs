import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRelay } from '../engine/relay/store.mjs';
import { WIDGET_CSP, widgetFrameMemory } from '../engine/service/chats.mjs';
import { canonicalJson } from '../engine/service/identity.mjs';
import { checkPackage, cspFor, packSimple } from '../engine/service/widget-package.mjs';
import { messagePart } from '../engine/service/message-parts.mjs';
import { composeCore } from '../engine/service/service.mjs';
import { writeZip } from '../engine/zip.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const UNIT = 'project:shop:executor-shop';
const OTHER = 'project:shop:executor-two';
const CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'";
const KIT = path.join(import.meta.dirname, '..', 'features', 'widgets');

const FRAGMENT = '<div id="w">Pick one</div>\n<script>document.getElementById("w").dataset.ready = "yes";</script>\n';
const WITH_HEAD = '<!doctype html>\n<html lang="en">\n<head>\n<title>Player</title>\n</head>\n<body class="x">\n<p>Player</p>\n</body>\n</html>\n';
const WITHOUT_HEAD = '<!doctype html>\n<html lang="en">\n<body class="x"><p>Bare</p></body>\n</html>\n';

async function world(t) {
  const fixture = await makeCoreFixture();
  const mind = fixture.paths.mind;
  await mkdir(path.join(mind, 'user', 'state'), { recursive: true });
  await mkdir(path.join(mind, 'user', 'relay', 'assets'), { recursive: true });
  for (const [file, id] of [['executor-shop', UNIT], ['executor-two', OTHER]]) {
    await writeFile(path.join(mind, 'user', 'state', `${file}.md`), `unit: ${file}\nunit-id: ${id}\nrole: executor\nstate: in\nmachine: DESKTOP\n\nReady.\n`);
  }
  const core = await composeCore({ store: fixture.store, paths: fixture.paths, now: () => fixture.clock.now, projects: [], clients: [], chatAutoStart: false });
  t.after(async () => { await core.http.close(); await dispose(fixture); });
  const origin = `http://127.0.0.1:${core.http.port}`;
  const token = core.credentials.issue({ audience: 'desktop', unitId: 'root:master', expiresAt: '2027-01-01T00:00:00.000Z' }).token;
  const api = (method, target, body, credential = token) => fetch(`${origin}${target}`, {
    method,
    headers: { Origin: origin, Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10000),
  });
  const anonymous = (method, target) => fetch(`${origin}${target}`, { method, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  const chat = async (members = [UNIT]) => (await (await api('POST', '/api/v1/chats', { members })).json()).data.id;
  const store = async (text, ext = 'html') => {
    const name = `${randomUUID()}.${ext}`;
    await writeFile(path.join(mind, 'user', 'relay', 'assets', name), text);
    return name;
  };
  const post = async (chatId, name, widget = { id: 'chooser' }, label = 'Chooser') => {
    const response = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'Here it is.', attachments: [{ kind: 'widget', path: name, label, widget }] });
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).data.message;
  };
  const mint = (chatId, name, credential) => api('POST', `/api/v1/chats/${chatId}/widgets/${name}/frame`, {}, credential);
  const frame = async (chatId, name) => {
    const response = await mint(chatId, name);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).data.url;
  };
  return { fixture, core, origin, token, api, anonymous, chat, store, post, mint, frame };
}

test('a widget frame is minted for a chat that shows the widget and served once with the kit first', async (t) => {
  const { anonymous, chat, store, post, mint, frame } = await world(t);
  const chatId = await chat();
  const name = await store(FRAGMENT);
  const message = await post(chatId, name, { id: 'chooser', height: 200 });
  assert.deepEqual(message.attachments[0].widget, { id: 'chooser', display: 'inline', width: null, height: 200, detachable: false, chrome: 'default' });

  const minted = await mint(chatId, name);
  assert.equal(minted.status, 200);
  const { url } = (await minted.json()).data;
  assert.match(url, /^\/widget-frame\/[0-9a-f]{64}$/);

  const served = await anonymous('GET', url);
  assert.equal(served.status, 200);
  assert.deepEqual(Object.fromEntries(served.headers), {
    'cache-control': 'no-store',
    connection: served.headers.get('connection'),
    'content-security-policy': CSP,
    'content-type': 'text/html; charset=utf-8',
    date: served.headers.get('date'),
    'keep-alive': served.headers.get('keep-alive'),
    'referrer-policy': 'no-referrer',
    'transfer-encoding': served.headers.get('transfer-encoding'),
    'x-content-type-options': 'nosniff',
    ...(served.headers.get('content-length') ? { 'content-length': served.headers.get('content-length') } : {}),
  });
  const html = await served.text();
  const css = await readFile(path.join(KIT, 'widget.css'), 'utf8');
  const script = await readFile(path.join(KIT, 'widget.js'), 'utf8');
  assert.equal(html, `<!doctype html><meta charset="utf-8"><style>${css}</style><script>${script}</script>${FRAGMENT}`);
  assert.ok(html.indexOf('<style>') < html.indexOf('<script>') && html.indexOf('</script>') < html.indexOf(FRAGMENT), 'the kit comes before the widget markup');

  const again = await anonymous('GET', url);
  assert.equal(again.status, 404);
  assert.equal((await again.json()).error.code, 'not_found');

  const second = await frame(chatId, name);
  assert.notEqual(second, url, 'every frame address is new');
});

test('a widget with its own html is served as a doctype, the kit and then its text exactly as written', async (t) => {
  const { anonymous, chat, store, post, frame } = await world(t);
  const chatId = await chat();
  const css = await readFile(path.join(KIT, 'widget.css'), 'utf8');
  const script = await readFile(path.join(KIT, 'widget.js'), 'utf8');
  const kit = `<style>${css}</style><script>${script}</script>`;
  const prefix = `<!doctype html><meta charset="utf-8">${kit}`;
  const served = async (source, id) => {
    const name = await store(source);
    await post(chatId, name, { id }, id);
    return (await anonymous('GET', await frame(chatId, name))).text();
  };

  assert.equal(await served(WITH_HEAD, 'player'), `${prefix}${WITH_HEAD}`);
  assert.equal(await served(WITHOUT_HEAD, 'bare'), `${prefix}${WITHOUT_HEAD}`);
  const upper = '<HTML><HEAD><TITLE>x</TITLE></HEAD><BODY>Upper</BODY></HTML>';
  assert.equal(await served(upper, 'upper'), `${prefix}${upper}`);
  const header = '<header>Not a head</header><p>Fragment with a header tag</p>';
  assert.equal(await served(header, 'header'), `${prefix}${header}`);
  // A leading byte order mark is the only thing taken away.
  assert.equal(await served(`\uFEFF${WITH_HEAD}`, 'marked'), `${prefix}${WITH_HEAD}`);
});

test('a frame address expires after 60 seconds and an unknown one is not found', async (t) => {
  const { fixture, anonymous, chat, store, post, frame } = await world(t);
  const chatId = await chat();
  const name = await store(FRAGMENT);
  await post(chatId, name);

  const late = await frame(chatId, name);
  const early = await frame(chatId, name);
  fixture.clock.now += 59_000;
  assert.equal((await anonymous('GET', early)).status, 200, 'still good 59 seconds on');
  fixture.clock.now += 1_000;
  const expired = await anonymous('GET', late);
  assert.equal(expired.status, 404);
  assert.equal((await expired.json()).error.code, 'not_found');
  assert.equal((await anonymous('GET', late)).status, 404, 'an expired address stays spent');

  for (const unknown of [`/widget-frame/${randomBytes(32).toString('hex')}`, '/widget-frame/abc', '/widget-frame/', `/widget-frame/${'A'.repeat(64)}`, `/widget-frame/${randomBytes(32).toString('hex')}/x`]) {
    const response = await anonymous('GET', unknown);
    assert.equal(response.status, 404, unknown);
    assert.equal((await response.json()).error.code, 'not_found', unknown);
  }
});

test('a frame is refused for an asset that no message of the chat shows, and for anything that is not a widget', async (t) => {
  const { chat, store, post, mint, api } = await world(t);
  const chatId = await chat();
  const other = await chat([OTHER]);
  const shown = await store(FRAGMENT);
  const unshown = await store(FRAGMENT);
  await post(chatId, shown);

  assert.equal((await mint(chatId, shown)).status, 200);
  assert.equal((await mint(chatId, unshown)).status, 404, 'a widget file no message shows');
  assert.equal((await mint(chatId, `${randomUUID()}.html`)).status, 404, 'a widget that is not stored');
  assert.equal((await mint(randomUUID(), shown)).status, 404, 'a chat that does not exist');
  assert.equal((await mint(chatId, 'chooser.html')).status, 404, 'not a stored name');
  assert.equal((await mint(chatId, '..%2Fchooser.html')).status, 422, 'a path is not an id');

  const image = await api('POST', `/api/v1/chats/${chatId}/assets`, { contentType: 'image/png', bytesBase64: PNG.toString('base64') });
  const imageName = (await image.json()).data.id;
  const sent = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: '', attachments: [{ kind: 'image', path: imageName }] });
  assert.equal(sent.status, 201);
  assert.equal((await mint(chatId, imageName)).status, 404, 'an image asset shown in the chat');

  // A widget answer names a widget but does not show it: only a widget part does.
  const answered = await store(FRAGMENT);
  const reply = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'Layout: one', attachments: [{ kind: 'widget-answer', path: answered }] });
  assert.equal(reply.status, 201);
  assert.deepEqual((await reply.json()).data.message.attachments, [{ path: answered, kind: 'widget-answer' }]);
  assert.equal((await mint(chatId, answered)).status, 404, 'a widget answer does not show the widget');

  assert.equal((await mint(other, shown)).status, 404, 'the widget of another chat');
});

test('a message names only widgets that are stored, and the phone may ask for a frame', async (t) => {
  const { core, chat, store, post, mint, api } = await world(t);
  const chatId = await chat();
  const missing = `${randomUUID()}.html`;
  for (const part of [{ kind: 'widget', path: missing, label: 'Gone', widget: { id: 'gone' } }, { kind: 'widget-answer', path: missing }]) {
    const response = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'x', attachments: [part] });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.code, 'unknown_asset');
  }
  const name = await store(FRAGMENT);
  for (const part of [{ kind: 'widget', path: name, widget: { id: 'a' } }, { kind: 'widget', path: name, label: 'A', widget: { id: 'A' } }, { kind: 'widget', path: 'a.html', label: 'A', widget: { id: 'a' } }]) {
    const response = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'x', attachments: [part] });
    assert.equal(response.status, 422);
    assert.equal((await response.json()).error.code, 'invalid_body');
  }
  await post(chatId, name);
  const phone = core.credentials.issue({ audience: 'phone', unitId: 'root:master', expiresAt: '2027-01-01T00:00:00.000Z' }).token;
  assert.equal((await mint(chatId, name, phone)).status, 200);
  const bare = await fetch(`http://127.0.0.1:${core.http.port}/api/v1/chats/${chatId}/widgets/${name}/frame`, { method: 'POST', headers: { Origin: `http://127.0.0.1:${core.http.port}` } });
  assert.equal(bare.status, 401, 'minting needs a credential');
});

test('at most 200 frame addresses are live at once: a new one drops the one used longest ago, and expired ones go first', async (t) => {
  const { fixture, anonymous, chat, store, post, mint, frame } = await world(t);
  const chatId = await chat();
  const name = await store(FRAGMENT);
  await post(chatId, name);
  const oldest = await frame(chatId, name);
  // Earlier tests of this process may hold addresses in the same memory, so mint well past the limit.
  for (let count = 0; count < 250; count += 1) {
    const response = await mint(chatId, name);
    assert.equal(response.status, 200, 'a new address is never refused: it makes room');
  }
  assert.equal(widgetFrameMemory().tokens, 200);
  assert.equal((await anonymous('GET', oldest)).status, 404, 'the address used longest ago was dropped');
  fixture.clock.now += 61_000;
  assert.match(await frame(chatId, name), /^\/widget-frame\//, 'expired addresses are dropped on the next call');
  assert.ok(widgetFrameMemory().tokens < 200, 'the expired ones made room');
});

test('the frame route answers GET and HEAD only, and the app policy allows its own frames', async (t) => {
  const { origin, anonymous, chat, store, post, frame } = await world(t);
  const chatId = await chat();
  const name = await store(FRAGMENT);
  await post(chatId, name);
  const head = await anonymous('HEAD', await frame(chatId, name));
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-security-policy'), CSP);
  const wrong = await fetch(`${origin}${await frame(chatId, name)}`, { method: 'DELETE', headers: { Origin: origin }, signal: AbortSignal.timeout(10000) });
  assert.equal(wrong.status, 405);
  const shell = await anonymous('GET', '/');
  assert.match(shell.headers.get('content-security-policy'), /; frame-src blob: 'self'; /);
});

test('a HEAD request does not spend the frame address and the GET after it works once', async (t) => {
  const { anonymous, chat, store, post, frame } = await world(t);
  const chatId = await chat();
  const name = await store(FRAGMENT);
  await post(chatId, name);
  const url = await frame(chatId, name);
  const first = await anonymous('HEAD', url);
  const second = await anonymous('HEAD', url);
  assert.deepEqual([first.status, second.status], [200, 200]);
  for (const head of [first, second]) {
    assert.equal(head.headers.get('content-security-policy'), CSP);
    assert.equal(head.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(head.headers.get('cache-control'), 'no-store');
    assert.equal(head.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(head.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(await head.text(), '', 'a HEAD answer has no body');
  }
  const served = await anonymous('GET', url);
  assert.equal(served.status, 200);
  assert.match(await served.text(), /Pick one/);
  assert.equal((await anonymous('GET', url)).status, 404, 'the GET spent the address');
  assert.equal((await anonymous('HEAD', url)).status, 404, 'a spent address answers HEAD with not found too');
});

// ---- packages, permissions and export ----

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const SOUND = Buffer.from(Array.from({ length: 1000 }, (_, index) => (index * 7 + 3) % 256));
const NOTES = 'one line of notes\n'.repeat(60);
const PKG_HTML = '<!doctype html>\n<html lang="en">\n<head>\n<title>Player</title>\n</head>\n<body><audio src="sounds/click.mp3"></audio><p>Package player</p></body>\n</html>\n';
const SITES = ['https://api.example', 'https://*.cdn.example'];
const REASON = { en: 'To play the stations you pick.', es: 'Para reproducir las emisoras elegidas.' };
const MANIFEST = { format: 'onem1nd-widget-1', name: 'Player', id: 'player', display: 'floating', permissions: { network: SITES, networkReason: REASON } };
const FILES = () => [
  { name: 'index.html', bytes: Buffer.from(PKG_HTML) },
  { name: 'manifest.json', bytes: Buffer.from(JSON.stringify(MANIFEST)) },
  { name: 'sounds/click.mp3', bytes: SOUND, store: true },
  { name: 'data/notes.txt', bytes: Buffer.from(NOTES) },
  { name: 'style.css', bytes: Buffer.from('p { color: red }') },
  { name: 'app.js', bytes: Buffer.from('window.ready = true;') },
  { name: 'data.json', bytes: Buffer.from('{"a":1}') },
  { name: 'logo.svg', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') },
  { name: 'icon.png', bytes: PNG, store: true },
  { name: 'fonts/a.woff2', bytes: Buffer.from([1, 2, 3, 4]), store: true },
  { name: 'sons/é ü.txt', bytes: Buffer.from('unicode name') },
];

async function packageWorld(t, extra = {}) {
  const w = await world(t);
  const mind = w.fixture.paths.mind;
  const storePackage = async ({ files = FILES(), manifest = null } = {}) => {
    const list = manifest ? [...files.filter((file) => file.name !== 'manifest.json'), { name: 'manifest.json', bytes: Buffer.from(JSON.stringify(manifest)) }] : files;
    const bytes = writeZip(list);
    const name = `${randomUUID()}.m1w`;
    await writeFile(path.join(mind, 'user', 'relay', 'assets', name), bytes);
    const checked = await checkPackage(bytes);
    return { name, bytes, hash: checked.hash, manifest: checked.manifest };
  };
  const postPackage = async (chatId, pkg, options = { id: 'player', display: 'floating' }) => {
    const response = await w.api('POST', `/api/v1/chats/${chatId}/messages`, {
      body: 'A package.',
      attachments: [{ kind: 'widget', path: pkg.name, label: pkg.manifest.name, widget: options, package: true, permissions: pkg.manifest.permissions, hash: pkg.hash }],
    });
    assert.equal(response.status, 201, await response.clone().text());
    return (await response.json()).data.message;
  };
  const shown = async () => {
    const chatId = await w.chat();
    const pkg = await storePackage();
    await postPackage(chatId, pkg);
    return { chatId, pkg };
  };
  const minted = async (chatId, pkg) => {
    const response = await w.mint(chatId, pkg.name);
    assert.equal(response.status, 200, await response.clone().text());
    const answer = (await response.json()).data;
    const token = answer.url.split('/')[2];
    return { ...answer, token, prefix: `${w.origin}/widget-frame/${token}/`, get: (name = '', init = {}) => fetch(`${w.origin}/widget-frame/${token}/${name}`, { redirect: 'manual', signal: AbortSignal.timeout(10000), ...init }) };
  };
  const agent = w.core.credentials.issue({ audience: 'agent', unitId: UNIT, capabilities: ['read'] }).token;
  const phone = w.core.credentials.issue({ audience: 'phone', unitId: 'root:master', expiresAt: '2027-01-01T00:00:00.000Z' }).token;
  return { ...w, mind, storePackage, postPackage, shown, minted, agent, phone, ...extra };
}

async function shownWorld(t) {
  const w = await packageWorld(t);
  return { ...w, ...(await w.shown()) };
}

// A request exactly as written: the URL parser of fetch would fold dot segments away before the service saw them.
function rawGet(port, target, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: target, method: 'GET', headers }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end();
  });
}

const policy = (frame, network = []) => cspFor({ prefix: frame.prefix, network });

test('a package frame answers its address with the package, the document once and the files until the address ends', async (t) => {
  const { chatId, pkg, minted, origin, core } = await shownWorld(t);
  const frame = await minted(chatId, pkg);
  assert.match(frame.url, /^\/widget-frame\/[0-9a-f]{64}\/index\.html$/);
  assert.deepEqual({ package: frame.package, permissions: frame.permissions, granted: frame.granted, decided: frame.decided }, { package: true, permissions: { network: SITES, networkReason: REASON }, granted: [], decided: false });
  assert.deepEqual(Object.keys(frame).slice(0, 6), ['url', 'package', 'hash', 'permissions', 'granted', 'decided']);
  assert.equal(frame.hash, pkg.hash, 'the mint answer names the package file by its hash');
  assert.equal(frame.prefix.startsWith(`${origin}/widget-frame/`), true);

  const head = await frame.get('index.html', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-security-policy'), policy(frame));
  assert.equal(await head.text(), '', 'a HEAD answer has no body and does not spend the document');

  const document = await frame.get('index.html');
  assert.equal(document.status, 200);
  assert.equal(document.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(document.headers.get('cache-control'), 'no-store');
  assert.equal(document.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(document.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(document.headers.get('content-security-policy'), policy(frame));
  const html = await document.text();
  const css = await readFile(path.join(KIT, 'widget.css'), 'utf8');
  const script = await readFile(path.join(KIT, 'widget.js'), 'utf8');
  assert.equal(html, `<!doctype html><meta charset="utf-8"><style>${css}</style><script>${script}</script>${PKG_HTML}`, 'the package document is a doctype, the kit, then the file as written');

  const again = await frame.get('index.html');
  assert.equal(again.status, 404, 'the document is served once');
  assert.equal(again.headers.get('content-security-policy'), WIDGET_CSP, 'an error under /widget-frame/ carries the sandbox too');
  assert.equal((await frame.get('index.html', { method: 'HEAD' })).status, 404);

  for (let count = 0; count < 3; count += 1) {
    const file = await frame.get('style.css');
    assert.equal(file.status, 200);
    assert.equal(await file.text(), 'p { color: red }', 'a file answers as often as it is asked for');
  }
  const sound = await frame.get('sounds/click.mp3');
  assert.deepEqual(Buffer.from(await sound.arrayBuffer()), SOUND);
  assert.deepEqual(Object.fromEntries(['content-type', 'accept-ranges', 'access-control-allow-origin', 'cache-control', 'x-content-type-options', 'referrer-policy', 'content-length', 'content-security-policy'].map((name) => [name, sound.headers.get(name)])), {
    'content-type': 'audio/mpeg',
    'accept-ranges': 'bytes',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-length': '1000',
    'content-security-policy': policy(frame),
  });

  assert.equal((await frame.get('missing.css')).status, 404);
  assert.equal((await frame.get('')).status, 404);
  assert.equal((await frame.get('sounds')).status, 404, 'a folder is not a file');
  for (const raw of ['%2e%2e/index.html', 'sounds/../style.css', '../style.css', 'sounds/%2e%2e/style.css', '%2fstyle.css']) {
    const response = await rawGet(core.http.port, `/widget-frame/${frame.token}/${raw}`);
    assert.equal(response.status, 404, raw);
    assert.equal(response.headers['content-security-policy'], WIDGET_CSP, raw);
  }
  assert.equal((await frame.get('STYLE.CSS')).status, 404, 'names match exactly');
  assert.equal((await frame.get('%ff')).status, 404, 'a name that is not UTF-8 escaped');
  const notFound = await frame.get('missing.css');
  assert.equal((await notFound.json()).error.code, 'not_found');
  assert.equal(notFound.headers.get('content-security-policy'), WIDGET_CSP);
  assert.equal((await frame.get('manifest.json')).status, 200, 'the manifest is a file of the package');
  assert.equal(await (await frame.get('sons/%C3%A9%20%C3%BC.txt')).text(), 'unicode name', 'a name with spaces and accents is asked for escaped');

  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const response = await frame.get('style.css', { method, headers: { Origin: origin } });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get('allow'), 'GET, HEAD');
  }
  assert.equal((await frame.get('style.css')).status, 200, 'a refused method does not spend anything');
});

test('every file answers with the content type of its ending, and a HEAD gives the same headers with no body', async (t) => {
  const { chatId, pkg, minted } = await shownWorld(t);
  const frame = await minted(chatId, pkg);
  const types = {
    'style.css': 'text/css; charset=utf-8',
    'app.js': 'text/javascript; charset=utf-8',
    'data.json': 'application/json; charset=utf-8',
    'data/notes.txt': 'text/plain; charset=utf-8',
    'logo.svg': 'image/svg+xml',
    'icon.png': 'image/png',
    'sounds/click.mp3': 'audio/mpeg',
    'fonts/a.woff2': 'font/woff2',
    'manifest.json': 'application/json; charset=utf-8',
  };
  for (const [name, type] of Object.entries(types)) {
    const get = await frame.get(name);
    const head = await frame.get(name, { method: 'HEAD' });
    assert.equal(get.status, 200, name);
    assert.equal(get.headers.get('content-type'), type, name);
    assert.equal(head.headers.get('content-type'), type, name);
    assert.equal(head.headers.get('content-length'), String((await get.arrayBuffer()).byteLength), name);
    assert.equal(await head.text(), '', name);
    assert.equal(head.headers.get('content-security-policy'), policy(frame));
  }
});

test('single byte ranges are answered with 206, an unmet one with 416 and anything else with the whole file', async (t) => {
  const { chatId, pkg, minted } = await shownWorld(t);
  const frame = await minted(chatId, pkg);
  const ask = (name, range, init = {}) => frame.get(name, { headers: { Range: range }, ...init });
  const check = async (name, whole, range, status, expected, contentRange) => {
    const response = await ask(name, range);
    assert.equal(response.status, status, `${name} ${range}`);
    assert.equal(response.headers.get('content-range'), contentRange, `${name} ${range}`);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('content-security-policy'), policy(frame), `${name} ${range}`);
    assert.equal(response.headers.get('content-length'), String(expected.length), `${name} ${range}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected, `${name} ${range}`);
    return whole;
  };
  const text = Buffer.from(NOTES);
  for (const [name, whole] of [['sounds/click.mp3', SOUND], ['data/notes.txt', text]]) {
    const size = whole.length;
    await check(name, whole, 'bytes=0-9', 206, whole.subarray(0, 10), `bytes 0-9/${size}`);
    await check(name, whole, 'bytes=10-19', 206, whole.subarray(10, 20), `bytes 10-19/${size}`);
    await check(name, whole, `bytes=${size - 5}-`, 206, whole.subarray(size - 5), `bytes ${size - 5}-${size - 1}/${size}`);
    await check(name, whole, 'bytes=-7', 206, whole.subarray(size - 7), `bytes ${size - 7}-${size - 1}/${size}`);
    await check(name, whole, 'bytes=0-', 206, whole, `bytes 0-${size - 1}/${size}`);
    await check(name, whole, `bytes=5-${size + 500}`, 206, whole.subarray(5), `bytes 5-${size - 1}/${size}`);
    await check(name, whole, `bytes=-${size + 50}`, 206, whole, `bytes 0-${size - 1}/${size}`);
    await check(name, whole, 'bytes=3-3', 206, whole.subarray(3, 4), `bytes 3-3/${size}`);
    for (const range of [`bytes=${size}-`, `bytes=${size + 10}-${size + 20}`, 'bytes=-0']) {
      const response = await ask(name, range);
      assert.equal(response.status, 416, `${name} ${range}`);
      assert.equal(response.headers.get('content-range'), `bytes */${size}`);
      assert.equal(response.headers.get('content-security-policy'), policy(frame));
      assert.equal((await response.arrayBuffer()).byteLength, 0);
    }
    for (const range of ['bytes=0-1,5-6', 'bytes=0-1, 4-9', 'bytes=abc', 'bytes=', 'bytes=-', 'items=0-5', 'bytes=9-3', '0-5', 'bytes 0-5']) {
      const response = await ask(name, range);
      assert.equal(response.status, 200, `${name} ${range}: the whole file`);
      assert.equal(response.headers.get('content-range'), null);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), whole);
    }
    const head = await ask(name, 'bytes=2-4', { method: 'HEAD' });
    assert.equal(head.status, 206);
    assert.equal(head.headers.get('content-range'), `bytes 2-4/${size}`);
    assert.equal(head.headers.get('content-length'), '3');
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  }
  const empty = await packageWorld(t);
  const emptyPackage = await empty.storePackage({ files: [...FILES(), { name: 'empty.txt', bytes: Buffer.alloc(0) }, { name: 'empty.mp3', bytes: Buffer.alloc(0), store: true }] });
  const emptyChat = await empty.chat();
  await empty.postPackage(emptyChat, emptyPackage);
  const emptyFrame = await empty.minted(emptyChat, emptyPackage);
  for (const name of ['empty.txt', 'empty.mp3']) {
    assert.equal((await emptyFrame.get(name)).status, 200);
    assert.equal((await emptyFrame.get(name, { headers: { Range: 'bytes=0-' } })).status, 416);
  }
});

test('the policy of every answer under /widget-frame/ carries the sandbox, the prefix of its own address and no site until one is granted', async (t) => {
  const { chatId, pkg, minted, origin, anonymous } = await shownWorld(t);
  const first = await minted(chatId, pkg);
  const second = await minted(chatId, pkg);
  assert.notEqual(first.prefix, second.prefix);
  const expected = `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' ${first.prefix}; style-src 'unsafe-inline' ${first.prefix}; img-src data: blob: ${first.prefix}; font-src data: ${first.prefix}; media-src data: blob: ${first.prefix}; connect-src ${first.prefix}; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
  for (const [name, init] of [['index.html', {}], ['style.css', {}], ['sounds/click.mp3', {}], ['sounds/click.mp3', { headers: { Range: 'bytes=1-2' } }], ['sounds/click.mp3', { headers: { Range: 'bytes=5000-' } }], ['style.css', { method: 'HEAD' }], ['nope.css', {}], ['style.css', { method: 'POST' }]]) {
    const response = await first.get(name, init);
    const value = response.headers.get('content-security-policy');
    assert.ok(value.startsWith('sandbox allow-scripts; '), `${name} ${init.method ?? ''}: ${value}`);
    if (response.status < 400) assert.equal(value, expected, name);
  }
  assert.equal(first.prefix, `${origin}/widget-frame/${first.token}/`);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);

  // An address that does not exist and a method that is not allowed carry the sandbox too.
  const unknown = await anonymous('GET', `/widget-frame/${randomBytes(32).toString('hex')}/x`);
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get('content-security-policy'), WIDGET_CSP);
  const refusedMethod = await fetch(`${origin}/widget-frame/${first.token}/style.css`, { method: 'DELETE', headers: { Origin: origin } });
  assert.equal(refusedMethod.status, 405);
  assert.equal(refusedMethod.headers.get('content-security-policy'), WIDGET_CSP);
});

test('the origin in the policy is the one the service trusts, never a Host header that was not checked', async (t) => {
  const { chatId, pkg, minted, core } = await shownWorld(t);
  const frame = await minted(chatId, pkg);
  const raw = (headers, target) => rawGet(core.http.port, target, headers);
  const target = `/widget-frame/${frame.token}/style.css`;
  for (const host of ['evil.example', 'evil.example:80', `127.0.0.1:${core.http.port + 1}`, `localhost:${core.http.port}`, `127.0.0.1:${core.http.port}, evil.example`]) {
    const response = await raw({ Host: host }, target);
    assert.equal(response.status, 400, host);
    assert.equal(response.headers['content-security-policy'], WIDGET_CSP, host);
    assert.ok(!response.body.includes('evil.example') || response.body.includes('does not match'), host);
  }
  const good = await raw({ Host: `127.0.0.1:${core.http.port}` }, target);
  assert.equal(good.status, 200);
  assert.ok(good.headers['content-security-policy'].includes(`http://127.0.0.1:${core.http.port}/widget-frame/${frame.token}/`));
  assert.ok(!good.headers['content-security-policy'].includes('evil'));

  // A sandboxed widget reads its own files with `Origin: null`; any other origin is still refused.
  assert.equal((await raw({ Host: `127.0.0.1:${core.http.port}`, Origin: 'null' }, target)).status, 200);
  assert.equal((await raw({ Host: `127.0.0.1:${core.http.port}`, Origin: `http://127.0.0.1:${core.http.port}` }, target)).status, 200);
  assert.equal((await raw({ Host: `127.0.0.1:${core.http.port}`, Origin: 'http://evil.example' }, target)).status, 403);
});

test('the sites a package declares are in its policy only once the person granted them, and an old address ends with the grant', async (t) => {
  const { chatId, pkg, minted, api, mind, storePackage, postPackage } = await shownWorld(t);
  const before = await minted(chatId, pkg);
  assert.deepEqual(before.granted, []);
  const put = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://api.example'] });
  assert.equal(put.status, 200, await put.clone().text());
  const after = await minted(chatId, pkg);
  assert.deepEqual(after.granted, ['https://api.example']);
  assert.deepEqual(after.permissions, { network: SITES, networkReason: REASON });
  for (const name of ['index.html', 'style.css', 'sounds/click.mp3']) {
    const response = await after.get(name);
    assert.equal(response.headers.get('content-security-policy'), policy(after, ['https://api.example']), name);
  }
  const policyOf = after.prefix;
  const css = (await after.get('style.css')).headers.get('content-security-policy');
  assert.ok(css.includes(`img-src data: blob: ${policyOf} https://api.example;`));
  assert.ok(css.includes(`font-src data: ${policyOf} https://api.example;`));
  assert.ok(css.includes(`media-src data: blob: ${policyOf} https://api.example;`));
  assert.ok(css.includes(`connect-src ${policyOf} https://api.example;`));
  assert.ok(css.includes(`script-src 'unsafe-inline' ${policyOf};`) && !css.match(/script-src[^;]*api\.example/), 'scripts and styles never load from the network');
  assert.ok(!/(?:style-src|default-src)[^;]*api\.example/.test(css));
  const old = await before.get('style.css');
  assert.equal(old.status, 404, 'an address minted before the grant ended with it: its files stop answering');
  assert.equal(old.headers.get('content-security-policy'), WIDGET_CSP);

  await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: SITES });
  const both = await minted(chatId, pkg);
  assert.deepEqual(both.granted, SITES);
  assert.equal((await both.get('style.css')).headers.get('content-security-policy'), policy(both, SITES));

  // What is on disk may hold more than the manifest declares; the address takes only the sites both declare and grant.
  const file = path.join(mind, 'user', 'gui', 'widget-grants.json');
  const record = JSON.parse(await readFile(file, 'utf8'));
  record.grants[0].network = [...SITES, 'https://other.example'];
  await writeFile(file, JSON.stringify(record));
  const filtered = await minted(chatId, pkg);
  assert.deepEqual(filtered.granted, SITES);
  assert.equal((await filtered.get('style.css')).headers.get('content-security-policy'), policy(filtered, SITES));

  assert.equal((await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`)).status, 200);
  assert.deepEqual((await minted(chatId, pkg)).granted, []);

  // A package whose bytes change has another hash and starts with nothing granted.
  await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: SITES });
  const edited = await storePackage({ files: [...FILES().filter((item) => item.name !== 'style.css'), { name: 'style.css', bytes: Buffer.from('p { color: blue }') }] });
  assert.notEqual(edited.hash, pkg.hash);
  await postPackage(chatId, edited);
  assert.deepEqual((await minted(chatId, edited)).granted, [], 'the changed package asks again');
  assert.deepEqual((await minted(chatId, pkg)).granted, SITES, 'the grant is still there for the package it was given to');
});

test('a package address lives 8 hours after its last use, and a simple widget address keeps its 60 seconds', async (t) => {
  const { chatId, pkg, minted, fixture, store, post, frame, anonymous } = await shownWorld(t);
  const HOUR = 3_600_000;
  const used = await minted(chatId, pkg);
  const idle = await minted(chatId, pkg);
  fixture.clock.now += 61_000;
  assert.equal((await used.get('index.html')).status, 200, 'the package address outlives a minute');
  fixture.clock.now += 7 * HOUR + 58 * 60_000;
  assert.equal((await used.get('style.css')).status, 200, 'still good almost 8 hours after the mint, and used again');
  fixture.clock.now += 7 * HOUR + 58 * 60_000;
  assert.equal((await used.get('style.css')).status, 200, 'a use renews the 8 hours, so 16 hours after the mint it still answers');
  assert.equal((await idle.get('style.css')).status, 404, 'an address nobody used ends 8 hours after its mint');
  fixture.clock.now += 8 * HOUR;
  const ended = await used.get('style.css');
  assert.equal(ended.status, 404);
  assert.equal((await ended.json()).error.code, 'not_found');
  assert.equal((await used.get('sounds/click.mp3')).status, 404, 'an ended address stays ended');
  assert.equal((await minted(chatId, pkg)).package, true, 'a new address is minted when the person comes back');

  const name = await store(FRAGMENT);
  await post(chatId, name);
  const late = await frame(chatId, name);
  fixture.clock.now += 61_000;
  assert.equal((await anonymous('GET', late)).status, 404, 'a simple widget address is still good for a minute only');
});

test('at most 200 addresses of all kinds are live at once and the one used longest ago is dropped first', async (t) => {
  const { chatId, pkg, minted, store, post, frame, anonymous } = await shownWorld(t);
  const frames = [];
  for (let count = 0; count < 200; count += 1) frames.push(await minted(chatId, pkg));
  assert.equal(widgetFrameMemory().tokens, 200, 'the 200 newest are all that live');
  assert.equal((await frames[0].get('style.css')).status, 200, 'the oldest is used now, so it is the newest in use');
  const extra = await minted(chatId, pkg);
  assert.equal(widgetFrameMemory().tokens, 200);
  assert.equal((await frames[1].get('style.css')).status, 404, 'the one used longest ago was dropped');
  assert.equal((await frames[0].get('style.css')).status, 200, 'the one just used is kept');
  assert.equal((await frames[2].get('style.css')).status, 200);
  assert.equal((await extra.get('style.css')).status, 200);

  const name = await store(FRAGMENT);
  await post(chatId, name);
  const simple = await frame(chatId, name);
  assert.equal(widgetFrameMemory().tokens, 200, 'a simple address counts and drops the oldest used too');
  assert.equal((await frames[3].get('style.css')).status, 404);
  assert.equal((await anonymous('GET', simple)).status, 200);
});

test('two requests at once for one uncached deflated file read it once and the total the service holds stays exact', async (t) => {
  const w = await packageWorld(t);
  const size = 3_000_000;
  const pkg = await w.storePackage({ files: [...FILES(), { name: 'twin.txt', bytes: Buffer.alloc(size, 0x63) }] });
  const chatId = await w.chat();
  await w.postPackage(chatId, pkg);
  const frame = await w.minted(chatId, pkg);
  const before = widgetFrameMemory();
  const answers = await Promise.all([frame.get('twin.txt'), frame.get('twin.txt'), frame.get('twin.txt')]);
  for (const answer of answers) {
    assert.equal(answer.status, 200);
    assert.equal((await answer.arrayBuffer()).byteLength, size);
  }
  const after = widgetFrameMemory();
  assert.equal(after.inflatedEntries, before.inflatedEntries + 1, 'one entry is kept');
  assert.equal(after.inflatedBytes, before.inflatedBytes + size, 'and counted once');
  assert.equal((await (await frame.get('twin.txt')).arrayBuffer()).byteLength, size);
  assert.equal(widgetFrameMemory().inflatedBytes, after.inflatedBytes, 'a later request reads it from the cache');
});

test('the service holds at most 64 MB of inflated entries, the least recently used dropped first', async (t) => {
  const w = await packageWorld(t);
  const big = (name) => ({ name, bytes: Buffer.alloc(20_000_000, 0x61) });
  const pkg = await w.storePackage({ files: [...FILES(), big('big1.txt'), big('big2.txt'), big('big3.txt'), big('big4.txt')] });
  const chatId = await w.chat();
  await w.postPackage(chatId, pkg);
  const frame = await w.minted(chatId, pkg);
  const before = widgetFrameMemory().inflatedBytes;
  const peak = [];
  for (const name of ['big1.txt', 'big2.txt', 'big3.txt', 'big4.txt']) {
    const response = await frame.get(name);
    assert.equal(response.status, 200, name);
    assert.equal((await response.arrayBuffer()).byteLength, 20_000_000);
    peak.push(widgetFrameMemory().inflatedBytes);
  }
  assert.ok(peak.every((bytes) => bytes <= 64_000_000), `never above 64 MB: ${peak.join(', ')}`);
  assert.ok(peak[3] < before + 80_000_000, 'the fourth made room by dropping the least recently used');
  assert.ok(widgetFrameMemory().inflatedBytes <= 64_000_000);
  const ranged = await frame.get('big4.txt', { headers: { Range: 'bytes=19999990-' } });
  assert.equal(ranged.status, 206, 'a deflated entry in the cache answers ranges');
  assert.equal((await ranged.arrayBuffer()).byteLength, 10);
});

test('a package that is not a package is refused on the way in and a folder in the asset name is not a file', async (t) => {
  const { chatId, pkg, api, mind } = await shownWorld(t);
  // The hash and the permissions of a package part are what its file says.
  const lying = [{ ...pkg, hash: 'ab'.repeat(32) }, { ...pkg, manifest: { ...pkg.manifest, permissions: { network: ['https://evil.example'] } } }];
  for (const claim of lying) {
    const response = await api('POST', `/api/v1/chats/${chatId}/messages`, {
      body: 'x',
      attachments: [{ kind: 'widget', path: claim.name, label: 'Player', widget: { id: 'player' }, package: true, permissions: claim.manifest.permissions, hash: claim.hash }],
    });
    assert.equal(response.status, 422, await response.clone().text());
    assert.equal((await response.json()).error.code, 'invalid_body');
  }
  for (const part of [{ package: true }, { hash: pkg.hash }, { permissions: { network: [] } }]) {
    const response = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'x', attachments: [{ kind: 'widget', path: pkg.name, label: 'Player', widget: { id: 'player' }, ...part }] });
    assert.equal(response.status, 422);
  }
  const html = `${randomUUID()}.html`;
  await writeFile(path.join(mind, 'user', 'relay', 'assets', html), FRAGMENT);
  const response = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'x', attachments: [{ kind: 'widget', path: html, label: 'Html', widget: { id: 'html' }, package: true, permissions: { network: [] }, hash: pkg.hash }] });
  assert.equal(response.status, 422, 'only a package part carries package fields');

  const broken = `${randomUUID()}.m1w`;
  await writeFile(path.join(mind, 'user', 'relay', 'assets', broken), 'not a zip archive at all, only some text of a fair length');
  const message = await api('POST', `/api/v1/chats/${chatId}/messages`, { body: 'x', attachments: [{ kind: 'widget', path: broken, label: 'Broken', widget: { id: 'broken' }, package: true, permissions: { network: [] }, hash: 'ab'.repeat(32) }] });
  assert.equal(message.status, 422, 'a stored file that is not a package cannot be shown');
});

test('grants are read, set and taken back by the person, only for a package a chat shows and only for the sites it declares', async (t) => {
  const { pkg, api, anonymous, mind, fixture, agent, phone } = await shownWorld(t);
  const file = path.join(mind, 'user', 'gui', 'widget-grants.json');
  const read = async (response) => (await response.json()).data;

  const empty = await api('GET', '/api/v1/widgets/grants');
  assert.equal(empty.status, 200);
  assert.deepEqual(await read(empty), { grants: [] });

  const put = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://API.example'] });
  assert.equal(put.status, 200, await put.clone().text());
  const grant = { hash: pkg.hash, name: 'Player', network: ['https://api.example'], at: new Date(fixture.clock.now).toISOString(), by: 'desktop' };
  assert.deepEqual(await read(put), grant);
  assert.deepEqual(await read(await api('GET', '/api/v1/widgets/grants')), { grants: [grant] });
  const onDisk = await readFile(file, 'utf8');
  assert.deepEqual(JSON.parse(onDisk), { format: 'onem1nd-widget-grants-1', grants: [grant] });
  assert.equal(onDisk, `${canonicalJson({ format: 'onem1nd-widget-grants-1', grants: [grant] })}\n`, 'written as the other records of user/gui are');

  fixture.clock.now += 5000;
  const replaced = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: SITES });
  assert.equal(replaced.status, 200);
  assert.deepEqual((await read(await api('GET', '/api/v1/widgets/grants'))).grants.map((item) => [item.hash, item.network, item.at]), [[pkg.hash, SITES, new Date(fixture.clock.now).toISOString()]], 'a second answer replaces the first');
  const none = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] });
  assert.equal(none.status, 200);
  assert.deepEqual((await read(await api('GET', '/api/v1/widgets/grants'))).grants[0].network, [], 'no is an answer too');

  const refused = async (response, status, code) => {
    assert.equal(response.status, status, await response.clone().text());
    assert.equal((await response.json()).error.code, code);
  };
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://other.example'] }), 422, 'site_not_declared');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://api.example', 'https://other.example'] }), 422, 'site_not_declared');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://x.cdn.example'] }), 422, 'site_not_declared');
  await refused(await api('PUT', `/api/v1/widgets/grants/${'cd'.repeat(32)}`, { network: [] }), 422, 'widget_not_shown');
  await refused(await api('PUT', `/api/v1/widgets/grants/${'cd'.repeat(32)}`, { network: ['https://api.example'] }), 422, 'widget_not_shown');
  await refused(await api('PUT', '/api/v1/widgets/grants/not-a-hash', { network: [] }), 404, 'not_found');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: 'https://api.example' }), 422, 'invalid_body');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['http://api.example'] }), 422, 'invalid_body');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [5] }), 422, 'invalid_body');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [], extra: 1 }), 400, 'unknown_field');
  await refused(await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, {}), 422, 'invalid_body');
  assert.deepEqual((await read(await api('GET', '/api/v1/widgets/grants'))).grants[0].network, [], 'a refused answer changes nothing');

  // A hash is known only through a message of a chat: a stored package no message shows is not one.
  const strayName = `${randomUUID()}.m1w`;
  const stray = writeZip([...FILES(), { name: 'extra.txt', bytes: Buffer.from('not shown') }]);
  await writeFile(path.join(mind, 'user', 'relay', 'assets', strayName), stray);
  await refused(await api('PUT', `/api/v1/widgets/grants/${sha256(stray)}`, { network: [] }), 422, 'widget_not_shown');

  // Nobody but the person: an agent is refused on all three, and a phone may only read.
  for (const [method, target, body] of [['GET', '/api/v1/widgets/grants'], ['PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] }], ['DELETE', `/api/v1/widgets/grants/${pkg.hash}`]]) {
    const response = await api(method, target, body, agent);
    assert.equal(response.status, 403, `${method} by an agent`);
    assert.equal((await response.json()).error.code, 'forbidden');
  }
  assert.equal((await api('GET', '/api/v1/widgets/grants', undefined, phone)).status, 200);
  assert.equal((await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] }, phone)).status, 403);
  assert.equal((await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`, undefined, phone)).status, 403);
  assert.equal((await anonymous('GET', '/api/v1/widgets/grants')).status, 401);
  assert.deepEqual((await read(await api('GET', '/api/v1/widgets/grants'))).grants.length, 1, 'nothing was changed by the refused callers');

  const gone = await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`);
  assert.equal(gone.status, 200);
  assert.deepEqual(await read(gone), { hash: pkg.hash });
  assert.deepEqual(await read(await api('GET', '/api/v1/widgets/grants')), { grants: [] });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { format: 'onem1nd-widget-grants-1', grants: [] });
  await refused(await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`), 404, 'not_found');
  await refused(await api('DELETE', '/api/v1/widgets/grants/zz'), 404, 'not_found');
});

test('a grants file that cannot be read grants nothing and is never written over', async (t) => {
  const { chatId, pkg, api, minted, mind } = await shownWorld(t);
  await mkdir(path.join(mind, 'user', 'gui'), { recursive: true });
  const file = path.join(mind, 'user', 'gui', 'widget-grants.json');
  for (const content of ['not json', JSON.stringify({ format: 'other', grants: [] }), JSON.stringify({ format: 'onem1nd-widget-grants-1', grants: [{ hash: 'x' }] })]) {
    await writeFile(file, content);
    assert.deepEqual((await minted(chatId, pkg)).granted, []);
    const response = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).error.code, 'corrupt_resource');
    assert.equal(await readFile(file, 'utf8'), content);
  }
});

test('the person exports a widget as a package: a package gives its own bytes and a simple widget is packed on the spot', async (t) => {
  const { chatId, pkg, api, anonymous, agent, phone, mind, chat, store, post } = await shownWorld(t);
  const exported = await api('GET', `/api/v1/chats/${chatId}/widgets/${pkg.name}/package`);
  assert.equal(exported.status, 200);
  assert.deepEqual(Buffer.from(await exported.arrayBuffer()), pkg.bytes, 'a package answers its own bytes');
  assert.equal(exported.headers.get('content-type'), 'application/zip');
  assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="Player.m1w"');
  assert.equal(exported.headers.get('cache-control'), 'no-store');
  assert.equal(exported.headers.get('x-content-type-options'), 'nosniff');

  const name = await store(WITH_HEAD);
  await post(chatId, name, { id: 'player', display: 'floating', width: 500, height: 320, detachable: true, controls: [{ id: 'go', kind: 'button', icon: 'play' }] }, 'Simple player');
  const simple = await api('GET', `/api/v1/chats/${chatId}/widgets/${name}/package`);
  assert.equal(simple.status, 200);
  assert.equal(simple.headers.get('content-type'), 'application/zip');
  assert.equal(simple.headers.get('content-disposition'), 'attachment; filename="Simple player.m1w"');
  const bytes = Buffer.from(await simple.arrayBuffer());
  const checked = await checkPackage(bytes);
  assert.equal(checked.manifest.name, 'Simple player');
  assert.deepEqual(checked.manifest.widget, { id: 'player', display: 'floating', width: 500, height: 320, detachable: true, chrome: 'default', controls: [{ id: 'go', kind: 'button', icon: 'play' }] });
  assert.deepEqual(checked.manifest.permissions, { network: [] });
  assert.equal(checked.index.find((entry) => entry.name === 'index.html').size, Buffer.byteLength(WITH_HEAD));
  assert.deepEqual(Buffer.from(await (await api('GET', `/api/v1/chats/${chatId}/widgets/${name}/package`)).arrayBuffer()), bytes, 'the same widget exports to the same bytes');

  // The file name is the label with every character outside letters, digits, space, hyphen and underscore removed.
  for (const [label, expected] of [['Ünï/cøde: "x"', 'ncde x'], ['  spaced out  ', 'spaced out'], ['a-b_c 1', 'a-b_c 1'], ['★★★', 'widget'], ['..\\..\\evil', 'evil'], ['///', 'widget'], ['a;b"c\'d', 'abcd']]) {
    const asset = await store(FRAGMENT);
    await post(chatId, asset, { id: 'named' }, label);
    const response = await api('GET', `/api/v1/chats/${chatId}/widgets/${asset}/package`);
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="${expected}.m1w"`, label);
  }

  const other = await chat([OTHER]);
  const refused = async (response, status) => assert.equal(response.status, status, await response.clone().text());
  await refused(await api('GET', `/api/v1/chats/${other}/widgets/${pkg.name}/package`), 404);
  await refused(await api('GET', `/api/v1/chats/${chatId}/widgets/${randomUUID()}.m1w/package`), 404);
  await refused(await api('GET', `/api/v1/chats/${chatId}/widgets/${randomUUID()}.html/package`), 404);
  await refused(await api('GET', `/api/v1/chats/${randomUUID()}/widgets/${pkg.name}/package`), 404);
  await refused(await api('GET', `/api/v1/chats/${chatId}/widgets/chooser.html/package`), 404);
  const unshown = `${randomUUID()}.html`;
  await writeFile(path.join(mind, 'user', 'relay', 'assets', unshown), FRAGMENT);
  await refused(await api('GET', `/api/v1/chats/${chatId}/widgets/${unshown}/package`), 404);
  await refused(await api('GET', `/api/v1/chats/${chatId}/widgets/${pkg.name}/package`, undefined, agent), 403);
  await refused(await anonymous('GET', `/api/v1/chats/${chatId}/widgets/${pkg.name}/package`), 401);
  await refused(await api('GET', `/api/v1/chats/${chatId}/widgets/${pkg.name}/package`, undefined, phone), 200);
  await refused(await api('POST', `/api/v1/chats/${chatId}/widgets/${pkg.name}/package`, {}), 405);
});

test('an exported package attached again gives a widget with the same hash', async (t) => {
  const { chatId, pkg, api } = await shownWorld(t);
  const exported = Buffer.from(await (await api('GET', `/api/v1/chats/${chatId}/widgets/${pkg.name}/package`)).arrayBuffer());
  assert.equal(sha256(exported), pkg.hash);

  const root = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-widgets-export-'));
  t.after(() => rm(root, { recursive: true, force: true }));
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
  const alice = await bind('executor-alpha');
  const bob = await bind('executor-beta');
  const file = path.join(root, 'player.m1w');
  await writeFile(file, exported);
  await alice.send({ to: 'executor-beta', subject: 'Again', body: 'The exported package.', attachments: [{ kind: 'widget', path: file }] });
  const [part] = (await bob.read({})).messages[0].attachments;
  assert.equal(part.hash, pkg.hash);
  assert.equal(part.package, true);
  assert.deepEqual(part.permissions, pkg.manifest.permissions);
  assert.equal(part.label, 'Player');
});

// ---- the reason, the record of a refusal, the frame budget and the file an agent gives ----

test('the mint answer of a package carries the reason and says whether the person has answered, a refusal included', async (t) => {
  const { chatId, pkg, minted, api, mind } = await shownWorld(t);
  const file = path.join(mind, 'user', 'gui', 'widget-grants.json');
  const read = async (response) => (await response.json()).data;

  const none = await minted(chatId, pkg);
  assert.deepEqual(none.permissions, { network: SITES, networkReason: REASON });
  assert.equal(none.decided, false, 'no record: not answered yet');
  assert.deepEqual(none.granted, []);

  // A record with sites.
  assert.equal((await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://api.example'] })).status, 200);
  const yes = await minted(chatId, pkg);
  assert.equal(yes.decided, true);
  assert.deepEqual(yes.granted, ['https://api.example']);
  assert.deepEqual(yes.permissions, { network: SITES, networkReason: REASON }, 'the declared sites and the reason do not change with the answer');

  // A refusal is a record with no site: it is kept on disk and the widget runs with no site in its policy.
  const refusal = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] });
  assert.equal(refusal.status, 200, await refusal.clone().text());
  assert.deepEqual((await read(refusal)).network, []);
  const onDisk = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(onDisk.grants.map((grant) => [grant.hash, grant.network]), [[pkg.hash, []]], 'the empty record is kept on disk');
  assert.deepEqual((await read(await api('GET', '/api/v1/widgets/grants'))).grants.map((grant) => [grant.hash, grant.network]), [[pkg.hash, []]]);
  const no = await minted(chatId, pkg);
  assert.equal(no.decided, true, 'a record with no site is an answer too');
  assert.deepEqual(no.granted, []);
  assert.equal((await no.get('style.css')).headers.get('content-security-policy'), policy(no, []), 'no site in the policy');

  // Taking the record away asks again.
  assert.equal((await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`)).status, 200);
  const again = await minted(chatId, pkg);
  assert.equal(again.decided, false);
  assert.deepEqual(again.granted, []);
});

test('a simple widget mint answer stays the address alone', async (t) => {
  const { chat, store, post, mint } = await world(t);
  const chatId = await chat();
  const name = await store(FRAGMENT);
  await post(chatId, name);
  const answer = (await (await mint(chatId, name)).json()).data;
  assert.deepEqual(Object.keys(answer), ['url']);
});

test('a grant is set only for a package that a chat which exists shows', async (t) => {
  const { chatId, pkg, api, mind } = await shownWorld(t);
  assert.equal((await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] })).status, 200);
  assert.equal((await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`)).status, 200);
  await rm(path.join(mind, 'user', 'relay', 'chats', chatId, 'chat.md'));
  const response = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] });
  assert.equal(response.status, 422, 'a message of a chat that no longer exists shows nothing');
  assert.equal((await response.json()).error.code, 'widget_not_shown');
});

test('every request under /widget-frame/ counts against a budget of its own: 1200 a minute per peer, and the default of 240 is left to everything else', async (t) => {
  const { anonymous, fixture } = await world(t);
  const unknown = () => anonymous('GET', `/widget-frame/${randomBytes(32).toString('hex')}`);
  const statuses = new Set();
  for (let index = 0; index < 1200; index += 1) {
    const response = await unknown();
    statuses.add(response.status);
    await response.arrayBuffer();
    if (index === 241) assert.equal(response.status, 404, 'past 240 a frame request is still answered');
  }
  assert.deepEqual([...statuses], [404], 'the first 1200 are answered');
  const refused = await unknown();
  assert.equal(refused.status, 429, 'the 1201st in the minute is refused');
  assert.equal((await refused.json()).error.code, 'request_rate_limited');
  assert.equal(refused.headers.get('content-security-policy'), CSP, 'a refused frame request still carries the widget policy');

  // The default budget of the other anonymous paths is its own bucket and is still 240.
  for (let index = 0; index < 240; index += 1) {
    const response = await anonymous('GET', '/mark.svg');
    assert.notEqual(response.status, 429, `request ${index + 1}`);
    await response.arrayBuffer();
  }
  const other = await anonymous('GET', '/mark.svg');
  assert.equal(other.status, 429, 'the 241st request of an app file in the minute is refused');
  await other.arrayBuffer();

  // A minute later both are answered again.
  fixture.clock.now += 60_000;
  const later = await unknown();
  assert.equal(later.status, 404);
  await later.arrayBuffer();
  const laterApp = await anonymous('GET', '/mark.svg');
  assert.notEqual(laterApp.status, 429);
  await laterApp.arrayBuffer();
});

test('a widget-file part is stored with the size of the file it gives, which the export route answers, and it never runs', async (t) => {
  const { chatId, api, mint, store, storePackage, chat } = await shownWorld(t);
  const post = (attachments, id = chatId) => api('POST', `/api/v1/chats/${id}/messages`, { body: 'A file.', attachments });
  const fail = (reason) => { throw new Error(reason); };
  const exported = async (id, name) => Buffer.from(await (await api('GET', `/api/v1/chats/${id}/widgets/${name}/package`)).arrayBuffer());

  // A simple widget, given as a file: the size is the length of the package built on the spot.
  const options = { id: 'chooser', display: 'floating', width: 500, height: 320 };
  const html = await store(WITH_HEAD);
  const stored = messagePart({ kind: 'widget', path: html, label: 'Chooser', widget: options }, fail).widget;
  const size = packSimple(Buffer.from(WITH_HEAD), 'Chooser', stored).length;
  const part = { kind: 'widget-file', path: html, label: 'Chooser', widget: options };
  for (const wrong of [undefined, size + 1, size - 1, 0, '1', 1.5, 50_000_001]) {
    const refused = await post([{ ...part, ...(wrong === undefined ? {} : { size: wrong }) }]);
    assert.equal(refused.status, 422, `size ${String(wrong)}: ${await refused.clone().text()}`);
  }
  const sent = await post([{ ...part, size }]);
  assert.equal(sent.status, 201, await sent.clone().text());
  const [shown] = (await sent.json()).data.message.attachments;
  assert.deepEqual([shown.kind, shown.label, shown.path, shown.size], ['widget-file', 'Chooser', html, size]);
  const bytes = await exported(chatId, html);
  assert.equal(bytes.length, size, 'the size is the length of what the export route answers');
  assert.deepEqual(bytes, packSimple(Buffer.from(WITH_HEAD), 'Chooser', stored));
  assert.equal((await checkPackage(bytes)).manifest.name, 'Chooser');
  const response = await api('GET', `/api/v1/chats/${chatId}/widgets/${html}/package`);
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="Chooser.m1w"');
  assert.equal((await mint(chatId, html)).status, 404, 'a widget-file never runs: no frame is minted for an asset only a widget-file part names');
  assert.equal((await api('GET', `/api/v1/chats/${await chat([OTHER])}/widgets/${html}/package`)).status, 404, 'the export is for the chat that shows it');

  // A size on a widget part is refused.
  const widgetWithSize = await post([{ kind: 'widget', path: html, label: 'Chooser', widget: options, size }]);
  assert.equal(widgetWithSize.status, 422);

  // A package, given as a file: the size is the length of the package itself.
  const given = await storePackage({ manifest: { ...MANIFEST, name: 'Given player' } });
  const packagePart = { kind: 'widget-file', path: given.name, label: 'Given player', widget: { id: 'player', display: 'floating' }, package: true, permissions: given.manifest.permissions, hash: given.hash };
  for (const wrong of [given.bytes.length + 1, 5]) assert.equal((await post([{ ...packagePart, size: wrong }])).status, 422);
  assert.equal((await post([{ ...packagePart, size: given.bytes.length, hash: 'ab'.repeat(32) }])).status, 422, 'the hash is the one of the file');
  const otherReason = { ...given.manifest.permissions, networkReason: { en: 'For something else.' } };
  assert.equal((await post([{ ...packagePart, size: given.bytes.length, permissions: otherReason }])).status, 422, 'a reason that is not the manifest\'s is refused');
  assert.equal((await post([{ ...packagePart, size: given.bytes.length }])).status, 201);
  assert.deepEqual(await exported(chatId, given.name), given.bytes);
  assert.equal((await mint(chatId, given.name)).status, 404);

  // The same asset also shown as a widget runs as a widget.
  assert.equal((await post([{ kind: 'widget', path: given.name, label: 'Given player', widget: { id: 'player', display: 'floating' }, package: true, permissions: given.manifest.permissions, hash: given.hash }])).status, 201);
  assert.equal((await mint(chatId, given.name)).status, 200);

  // A widget part of one chat does not give the export of another chat's widget-file.
  const elsewhere = await chat([OTHER]);
  assert.equal((await api('GET', `/api/v1/chats/${elsewhere}/widgets/${given.name}/package`)).status, 404);
  assert.equal((await api('GET', `/api/v1/chats/${chatId}/widgets/${randomUUID()}.html/package`)).status, 404);
});

test('the kit is before every byte the author wrote, whatever the author wrote first', async (t) => {
  const { anonymous, chat, store, post, frame } = await world(t);
  const chatId = await chat();
  const css = await readFile(path.join(KIT, 'widget.css'), 'utf8');
  const script = await readFile(path.join(KIT, 'widget.js'), 'utf8');
  const kit = `<style>${css}</style><script>${script}</script>`;
  const prefix = `<!doctype html><meta charset="utf-8">${kit}`;
  const served = async (source, id) => {
    const name = await store(source);
    await post(chatId, name, { id }, id);
    return (await anonymous('GET', await frame(chatId, name))).text();
  };
  const cases = {
    'a full document': '<!doctype html><html lang="en"><head><title>x</title></head><body>b</body></html>',
    'a document with a leading comment': '<!-- a note: <head> goes here -->\n<!DOCTYPE html>\n<html><body>Commented</body></html>',
    'two comments that end in --> before the doctype': '<!-- one --> <p>x</p> <!-- two -->\n<!doctype html><html><body>Two</body></html>',
    'a fragment': '<p>A fragment</p><script>window.late = 1;</script>',
    'an authored script first': '<script>window.early = 1;</script><!doctype html><html><head></head><body>b</body></html>',
    'html with no doctype': '<html><script>window.early = 1;</script><head><title>x</title></head><body>b</body></html>',
  };
  for (const [name, source] of Object.entries(cases)) {
    const html = await served(source, `case-${Object.keys(cases).indexOf(name)}`);
    assert.equal(html, `${prefix}${source}`, name);
    assert.ok(html.indexOf('window.onem1nd') < html.indexOf(source), `${name}: the kit's script is before any authored byte`);
  }
});

test('taking access back ends every live address of the package and the stream says so with the hash alone, to the person only', async (t) => {
  const { chatId, pkg, minted, api, core, storePackage, postPackage } = await shownWorld(t);
  const bus = core.bus ?? core.http.bus;
  const heard = { desktop: [], phone: [], agent: [] };
  const listen = (kind, principal) => bus.subscribe({ stableId: `access-${kind}`, ...principal }, {}, (frame) => { if (frame.name === 'widget.access.changed') heard[kind].push(frame.data.data); });
  listen('desktop', { audience: 'desktop' });
  listen('phone', { audience: 'phone' });
  listen('agent', { audience: 'agent', unitId: UNIT });

  const one = await minted(chatId, pkg);
  const two = await minted(chatId, pkg);
  assert.equal(one.hash, pkg.hash);
  assert.equal((await one.get('style.css')).status, 200);
  assert.equal((await two.get('style.css')).status, 200);

  const put = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://api.example'] });
  assert.equal(put.status, 200, await put.clone().text());
  for (const frame of [one, two]) {
    assert.equal((await frame.get('style.css')).status, 404, 'every live address of the package ended when the grant was stored');
    assert.equal((await frame.get('sounds/click.mp3')).status, 404);
  }
  assert.deepEqual(heard.desktop, [{ hash: pkg.hash }], 'the event carries the hash and nothing else');
  assert.deepEqual(heard.phone, [{ hash: pkg.hash }], 'the phone may read grants, so it is told too');
  assert.deepEqual(heard.agent, [], 'an agent never is');

  const fresh = await minted(chatId, pkg);
  assert.deepEqual(fresh.granted, ['https://api.example']);
  assert.equal((await fresh.get('style.css')).status, 200);

  // A package with another hash keeps its addresses, and taking the grant back ends the live ones again.
  const edited = await storePackage({ files: [...FILES().filter((item) => item.name !== 'style.css'), { name: 'style.css', bytes: Buffer.from('p { color: blue }') }] });
  await postPackage(chatId, edited);
  const other = await minted(chatId, edited);
  const back = await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`);
  assert.equal(back.status, 200);
  assert.equal((await fresh.get('style.css')).status, 404);
  assert.equal((await other.get('style.css')).status, 200, 'a package with another hash keeps its addresses');
  assert.deepEqual(heard.desktop, [{ hash: pkg.hash }, { hash: pkg.hash }]);
});

test('a grant ends only the addresses whose list of granted sites differs from the new record, and one minted with the new list stays', async (t) => {
  const { chatId, pkg, minted, api, core } = await shownWorld(t);
  const bus = core.bus ?? core.http.bus;
  const late = [];
  // A page that hears the change mints at once, while the change is still being committed.
  bus.subscribe({ stableId: 'access-minter', audience: 'desktop' }, {}, (frame) => { if (frame.name === 'widget.access.changed') late.push(minted(chatId, pkg)); });

  // Nothing is granted and the person says no again: no address ends.
  const untouched = await minted(chatId, pkg);
  const none = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: [] });
  assert.equal(none.status, 200, await none.clone().text());
  assert.equal((await untouched.get('style.css')).status, 200, 'a refusal on a package with nothing granted ends no address');
  assert.equal((await (await late.at(-1)).get('style.css')).status, 200);

  // A grant that changes the list ends the old address; the one minted while it was being stored has the new list and stays.
  const old = await minted(chatId, pkg);
  const before = late.length;
  const put = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://api.example'] });
  assert.equal(put.status, 200, await put.clone().text());
  assert.equal((await old.get('style.css')).status, 404, 'the old address answers 404');
  assert.equal((await untouched.get('style.css')).status, 404);
  assert.equal(late.length, before + 1);
  const mid = await late.at(-1);
  assert.deepEqual(mid.granted, ['https://api.example']);
  assert.equal((await mid.get('style.css')).status, 200, 'an address minted with the new list still answers');
  assert.equal((await mid.get('index.html')).headers.get('content-security-policy'), policy(mid, ['https://api.example']));

  // The same list again changes nothing for an address that has it.
  const same = await api('PUT', `/api/v1/widgets/grants/${pkg.hash}`, { network: ['https://api.example'] });
  assert.equal(same.status, 200);
  assert.equal((await mid.get('style.css')).status, 200);

  // Taking the record back ends an address that held a site.
  const held = await minted(chatId, pkg);
  assert.deepEqual(held.granted, ['https://api.example']);
  const back = await api('DELETE', `/api/v1/widgets/grants/${pkg.hash}`);
  assert.equal(back.status, 200);
  assert.equal((await held.get('style.css')).status, 404, 'the address that held a site ends with the record');
  assert.equal((await mid.get('style.css')).status, 404);
});
