import assert from 'node:assert/strict';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { request } from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';
import test from 'node:test';
import { composeCore } from '../engine/service/service.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { applyLookTokens } from '../gui/app/looks.mjs';

const SATIVA = 'C:/Users/ttasc/OneDrive/M1ND/ONEM1ND - Boards/ONEM1ND/review/themes/sativa.zip';

test('shared controls retain imported color and shape tokens and clear them on a built-in look', () => {
  const values = new Map();
  const root = { dataset: {}, style: { setProperty(name, value) { values.set(name, value); }, removeProperty(name) { values.delete(name); } } };
  applyLookTokens(root, { ...COLORS, 'control-radius': '18px', 'radius-card': '22px' });
  assert.equal(root.dataset.imported, 'true');
  assert.equal(values.get('--accent'), COLORS.accent);
  assert.equal(values.get('--accent-ink'), COLORS['accent-ink']);
  assert.equal(values.get('--imported-control-radius'), '18px');
  assert.equal(values.get('--radius-card'), '22px');
  applyLookTokens(root, null);
  assert.equal(values.size, 0);
  assert.equal(root.dataset.imported, undefined);
});

const COLORS = {
  bg: '#121512', panel: '#121512', card: '#121512', card2: '#121512', 'zone-label': '#121512',
  text: '#f5f7f4', body: '#f5f7f4', mute: '#c5ccc4',
  accent: '#d5e0c8', 'accent-ink': '#121512',
  me: '#121512', 'me-text': '#f5f7f4',
  error: '#f0b8c2', 'error-ink': '#121512',
};

function theme(id, extra = {}) {
  return {
    id,
    name: extra.name ?? { en: 'Sativa', es: 'Sativa' },
    onem1nd: {
      tokens: { ...COLORS, ...(extra.tokens ?? {}) },
      rules: extra.rules,
    },
  };
}

function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = entry.data ?? Buffer.alloc(0);
    const method = entry.method ?? 0;
    const flags = entry.flags ?? 0;
    const extra = entry.extra ?? Buffer.alloc(0);
    const compressed = entry.compressed ?? data;
    const uncompressed = entry.uncompressed ?? data.length;
    const sum = entry.crc ?? (crc32(data) >>> 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(entry.localCrc ?? sum, 14);
    local.writeUInt32LE(entry.localCompressed ?? compressed.length, 18);
    local.writeUInt32LE(entry.localUncompressed ?? uncompressed, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    const localBytes = Buffer.concat([local, name, extra, compressed]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(entry.madeBy ?? 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(entry.diskStart ?? 0, 34);
    central.writeUInt32LE((entry.attr ?? 0) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, name, extra]));
    locals.push(localBytes);
    offset += localBytes.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

function themeZip(id, extra) {
  const data = Buffer.from(JSON.stringify(theme(id, extra)));
  return zip([{ name: `${id}.theme.json`, data }]);
}

function call(port, method, target, { token = null, body = undefined, headers = {} } = {}) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request({
      host: '127.0.0.1', port, method, path: target,
      headers: {
        host: `127.0.0.1:${port}`,
        origin: `http://127.0.0.1:${port}`,
        ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        if (raw && String(res.headers['content-type'] ?? '').includes('json')) json = JSON.parse(raw);
        resolve({ status: res.statusCode, json });
      });
    });
    req.on('error', reject);
    req.end(payload ?? undefined);
  });
}

async function boot(t) {
  const fixture = await makeCoreFixture();
  const origin = path.join(fixture.root, 'origin');
  await mkdir(origin, { recursive: true });
  const paths = { ...fixture.paths, origin };
  let core = await composeCore({ store: fixture.store, paths, now: () => fixture.clock.now, projects: [] });
  t.after(async () => {
    await core.http.close();
    await dispose(fixture);
  });
  const local = await call(core.http.port, 'POST', '/api/v1/auth/local', {
    token: core.bootstrap.secret,
    body: { embedded: false, hostOrigin: null, look: null, language: null },
  });
  assert.equal(local.status, 201);
  return {
    fixture, paths,
    get core() { return core; },
    set core(value) { core = value; },
    token: local.json.data.token,
  };
}

function postLook(session, archive, extra = {}) {
  return call(session.core.http.port, 'POST', '/api/v1/settings/looks', {
    token: session.token,
    body: { archiveBase64: archive.toString('base64'), ...extra },
    headers: { 'idempotency-key': randomUUID() },
  });
}

test('a bad theme archive adds nothing', async (t) => {
  const session = await boot(t);
  const huge = Buffer.alloc(64 * 1024 + 1, 0x20);
  const bomb = Buffer.alloc(80 * 1024, 0);
  const cases = [
    [{}, 'look_empty'],
    [{ archiveBase64: '' }, 'look_empty'],
    [{ archiveBase64: Buffer.from('hello').toString('base64') }, 'look_not_zip'],
    [{ archiveBase64: zip([]).toString('base64') }, 'look_theme_count'],
    [{ archiveBase64: zip([{ name: '../sativa.theme.json', data: Buffer.from('{}') }]).toString('base64') }, 'look_traversal'],
    [{ archiveBase64: zip([{ name: '/tmp/sativa.theme.json', data: Buffer.from('{}') }]).toString('base64') }, 'look_traversal'],
    [{ archiveBase64: zip([{ name: 'nested/', data: Buffer.alloc(0) }]).toString('base64') }, 'look_folder'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from('{}'), madeBy: 3 << 8, attr: (0o120000 << 16) >>> 0 }]).toString('base64') }, 'look_link'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from('{}'), flags: 1 }]).toString('base64') }, 'look_encrypted'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from('{}'), extra: Buffer.from([1, 0, 0, 0]) }]).toString('base64') }, 'look_zip64'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from('{}'), method: 12 }]).toString('base64') }, 'look_method'],
    [{ archiveBase64: zip(Array.from({ length: 33 }, (_, index) => ({ name: `n${index}.txt`, data: Buffer.from('x') }))).toString('base64') }, 'look_too_many'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: huge }]).toString('base64') }, 'look_theme_size'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: bomb, method: 8, compressed: deflateRawSync(bomb), uncompressed: 100 }]).toString('base64') }, 'look_theme_size'],
    [{ archiveBase64: themeZip('sativa', { tokens: { focus: 'url(https://evil.test/a.png)' } }).toString('base64') }, 'look_unsafe'],
    [{ archiveBase64: themeZip('sativa', { tokens: { text: '#ffffff', bg: '#ffffff' } }).toString('base64') }, 'look_contrast'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'control-primary-active': '#151815' } }).toString('base64') }, 'look_pressed'],
    [{ archiveBase64: themeZip('modern').toString('base64') }, 'look_builtin'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'control-bg': 'image-set("/probe.png" 1x)' } }).toString('base64') }, 'look_unsafe'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'control-bg': '-webkit-image-set("/probe.png" 1x)' } }).toString('base64') }, 'look_unsafe'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'control-bg': 'cross-fade(red, blue)' } }).toString('base64') }, 'look_unsafe'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'radius-card': 'red' } }).toString('base64') }, 'look_unsafe'],
    [{ archiveBase64: themeZip('sativa', { tokens: { font: 'image("/a.png")' } }).toString('base64') }, 'look_unsafe'],
    [{ archiveBase64: themeZip('sativa', { tokens: { mute: '#2a2e2a' } }).toString('base64') }, 'look_hint'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'accent-press': '#121512', 'control-primary-active': '#d5e0c8' } }).toString('base64') }, 'look_pressed'],
    [{ archiveBase64: themeZip('sativa', { tokens: { 'accent-press': '#121512' } }).toString('base64') }, 'look_pressed'],
    [{ archiveBase64: themeZip('sativa', { rules: JSON.parse(`${'['.repeat(8000)}${']'.repeat(8000)}`) }).toString('base64') }, 'look_rules'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from(JSON.stringify(theme('sativa'))), localUncompressed: 42 }]).toString('base64') }, 'look_damaged'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from(JSON.stringify(theme('sativa'))), localCrc: 1 }]).toString('base64') }, 'look_damaged'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from(JSON.stringify(theme('sativa'))), localCompressed: 0xffffffff, localUncompressed: 0xffffffff }]).toString('base64') }, 'look_zip64'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from(JSON.stringify(theme('sativa'))), diskStart: 1 }]).toString('base64') }, 'look_damaged'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from(JSON.stringify(theme('sativa'))), diskStart: 0xffff }]).toString('base64') }, 'look_zip64'],
    [{ archiveBase64: zip([{ name: 'sativa.theme.json', data: Buffer.from(JSON.stringify(theme('sativa'))), extra: Buffer.from([9, 0]) }]).toString('base64') }, 'look_damaged'],
    [{ archiveBase64: zip([
      { name: 'one.theme.json', data: Buffer.from('{}') },
      { name: 'two.theme.json', data: Buffer.from('{}') },
    ]).toString('base64') }, 'look_theme_count'],
  ];
  for (const [body, code] of cases) {
    const response = await call(session.core.http.port, 'POST', '/api/v1/settings/looks', {
      token: session.token,
      body,
      headers: { 'idempotency-key': randomUUID() },
    });
    assert.equal(response.status, 422, code);
    assert.equal(response.json.error.code, code, response.json.error.message);
  }
  // Translucent colours are painted over their backdrop, so a nearly opaque text colour passes.
  const translucent = await postLook(session, themeZip('soft', { name: 'Soft', tokens: { text: 'rgba(245, 247, 244, 0.99)', 'accent-soft': 'rgba(213, 224, 200, 0.14)', 'panel-shadow': '0 12px 32px rgba(0, 0, 0, 0.26), 0 2px 6px rgba(0, 0, 0, 0.16)', 'radius-circle': '50%', font: '"Atkinson Hyperlegible", sans-serif', motion: 'background-color 200ms ease, transform 160ms cubic-bezier(0.2, 0, 0, 1)' } }));
  assert.equal(translucent.status, 201, translucent.json?.error?.message);
  const removedSoft = await call(session.core.http.port, 'DELETE', '/api/v1/settings/looks/soft', {
    token: session.token, body: { confirmed: true }, headers: { 'idempotency-key': randomUUID() },
  });
  assert.equal(removedSoft.status, 200);
  const settings = await call(session.core.http.port, 'GET', '/api/v1/settings', { token: session.token });
  assert.equal(settings.status, 200);
  assert.deepEqual(settings.json.data.looks, []);
  assert.equal(settings.json.data.settings.look, 'modern');
});

test('an imported theme is stored, replaced, kept across a restart, and removed back to Salvia', async (t) => {
  const session = await boot(t);
  const archive = themeZip('sativa', { tokens: { 'mark-node': '#688c3e' }, rules: {
    radius: ['.card { border-radius: 18px; }', '.map-cluster-frame { rx: 24px; }', '.map-cluster-frame.is-folder { rx: 26px; }', '.map-cluster-frame.is-mini { rx: 20px; }', '.map-personal-zone { rx: 28px; }', '.map-group-caption { border-radius: 999px; }', '.btn { border-radius: 999px; }'],
    blur: ['.dialog { backdrop-filter: blur(14px); background: rgba(42, 49, 45, 0.86); }'],
    transition: ['.btn { transition: background-color 200ms ease, color 200ms ease; }'],
  } });
  const created = await postLook(session, archive);
  assert.equal(created.status, 201, created.json?.error?.message);
  assert.equal(created.json.data.settings.look, 'sativa');
  assert.equal(created.json.data.looks[0].id, 'sativa');
  assert.equal(created.json.data.looks[0].name.en, 'Sativa');
  assert.equal(created.json.data.looks[0].tokens['mark-node'], '#688c3e');
  assert.equal(created.json.data.looks[0].tokens['radius-card'], '18px');
  assert.equal(created.json.data.looks[0].tokens['radius-cluster'], '24px');
  assert.equal(created.json.data.looks[0].tokens['radius-folder'], '26px');
  assert.equal(created.json.data.looks[0].tokens['radius-mini'], '20px');
  assert.equal(created.json.data.looks[0].tokens['radius-zone'], '28px');
  assert.equal(created.json.data.looks[0].tokens['radius-caption'], '999px');
  assert.equal(created.json.data.looks[0].tokens['control-radius'], '999px');
  assert.equal(created.json.data.looks[0].tokens['overlay-blur'], '14px');
  assert.equal(created.json.data.looks[0].tokens['overlay-fill'], 'rgba(42, 49, 45, 0.86)');
  assert.match(created.json.data.looks[0].tokens.motion, /background-color 200ms ease/);

  const duplicate = await postLook(session, archive);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.json.error.code, 'look_exists');
  const unchanged = await call(session.core.http.port, 'GET', '/api/v1/settings', { token: session.token });
  assert.equal(unchanged.json.data.looks[0].tokens['mark-node'], '#688c3e');

  const replaced = await postLook(session, themeZip('sativa', { tokens: { 'mark-node': '#224422' } }), { replace: true });
  assert.equal(replaced.status, 200, replaced.json?.error?.message);
  assert.equal(replaced.json.data.settings.look, 'sativa');
  assert.equal(replaced.json.data.looks[0].tokens['mark-node'], '#224422');

  const again = themeZip('parsley', { name: 'Parsley' });
  const [first, second] = await Promise.all([postLook(session, again), postLook(session, again)]);
  const statuses = [first.status, second.status].sort((left, right) => left - right);
  assert.deepEqual(statuses, [201, 409]);

  await session.core.http.close();
  session.core = await composeCore({ store: session.fixture.store, paths: session.paths, now: () => session.fixture.clock.now, projects: [] });
  const signed = await call(session.core.http.port, 'POST', '/api/v1/auth/local', {
    token: session.core.bootstrap.secret,
    body: { embedded: false, hostOrigin: null, look: null, language: null },
  });
  assert.equal(signed.status, 201);
  session.token = signed.json.data.token;
  const kept = await call(session.core.http.port, 'GET', '/api/v1/settings', { token: session.token });
  assert.equal(kept.status, 200);
  // The concurrent Parsley import that won made Parsley the look in use; both themes survive the restart.
  assert.equal(kept.json.data.settings.look, 'parsley');
  assert.equal(kept.json.data.looks.some((item) => item.id === 'sativa' && item.tokens['mark-node'] === '#224422'), true);
  assert.equal(kept.json.data.looks.some((item) => item.id === 'parsley'), true);
  const reselected = await postLook(session, themeZip('sativa', { tokens: { 'mark-node': '#224422' } }), { replace: true });
  assert.equal(reselected.status, 200, reselected.json?.error?.message);
  assert.equal(reselected.json.data.settings.look, 'sativa');

  const removed = await call(session.core.http.port, 'DELETE', '/api/v1/settings/looks/sativa', {
    token: session.token,
    body: { confirmed: true },
    headers: { 'idempotency-key': randomUUID() },
  });
  assert.equal(removed.status, 200, removed.json?.error?.message);
  assert.equal(removed.json.data.fellBack, true);
  assert.equal(removed.json.data.settings.look, 'modern');
  assert.equal(removed.json.data.looks.some((item) => item.id === 'sativa'), false);

  const sativa = await readFile(SATIVA);
  const imported = await postLook(session, sativa);
  assert.equal(imported.status, 201, imported.json?.error?.message);
  assert.equal(imported.json.data.settings.look, 'sativa');
  assert.equal(typeof imported.json.data.looks.find((item) => item.id === 'sativa')?.tokens.bg, 'string');

  await unlink(path.join(session.paths.mind, 'user', 'gui', 'looks.json'));
  const fallback = await call(session.core.http.port, 'GET', '/api/v1/settings', { token: session.token });
  assert.equal(fallback.status, 200);
  assert.equal(fallback.json.error, undefined);
  assert.equal(fallback.json.data.settings.look, 'modern');
});
