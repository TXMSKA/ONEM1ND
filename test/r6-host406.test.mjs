import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import { access, readFile } from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { setImmediate as drain } from 'node:timers/promises';
import { openRelanListener } from '../engine/relan/http.mjs';
import { createRelanKey, writePrivateJson } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, nextRoster, saveRoster, signerOf } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { createApi } from '../gui/app/api.mjs';
import { pickBanner, renderBanner } from '../gui/app/notices.mjs';
import { document, nodes } from './add-dom-fixture.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const address = '127.0.0.1', port = 43121;

// Exercise the listener and transport in memory. The retired listener fixture also supplies the legacy role header.
async function memberFixture(t, { checkpoint = true, role = 'no', roster = false } = {}) {
  const listeners = new Map();
  let socket, elapsed = 0, confirmed = false;
  const answered = Promise.withResolvers();
  const servers = [], fixture = await makeCoreFixture({ machine: 'MEMBER' });
  t.after(async () => {
    try { for (const server of servers.reverse()) await server.close(); }
    finally { t.mock.restoreAll(); syncBuiltinESMExports(); await dispose(fixture); }
  });
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(dgram, 'createSocket', () => socket = Object.assign(new EventEmitter(), {
    bind(port, address, ready) { this.bound = { port, address }; ready(); },
    address() { return this.bound; }, unref() {}, send() {}, close(done) { done(); },
  }));
  t.mock.method(http, 'createServer', serve => Object.assign(new EventEmitter(), {
    listen(port, address, ready) { this.bound = { port, address }; listeners.set(port, serve); ready(); },
    address() { return this.bound; }, unref() {}, close(done) { listeners.delete(this.bound.port); done(); },
  }));
  t.mock.method(http, 'request', (options, receive) => Object.assign(new EventEmitter(), {
    end(body) {
      const headers = Object.fromEntries(Object.entries(options.headers).map(([name, value]) => [name, String(value)]));
      listeners.get(options.port)(Object.assign(Readable.from(body.length ? [body] : []), {
        headers, url: options.path, method: options.method, socket: { remoteAddress: address },
      }), {
        writeHead(statusCode, headers) { Object.assign(this, { statusCode, headers }); },
        end(bytes) {
          if (this.statusCode === 401) this.headers['x-onem1nd-hosting'] = [headers['x-onem1nd-host-check'], headers['x-hivem1nd-nonce'], role].join('.');
          receive(Object.assign(Readable.from([bytes]), { statusCode: this.statusCode, headers: this.headers }));
          answered.resolve();
        },
      });
    },
  }));
  syncBuiltinESMExports();
  const { store, paths } = fixture, keyOptions = { store, localDirectory: paths.localDirectory };
  const ring = await createRelanKey(keyOptions), other = randomBytes(32);
  if (roster) {
    const memberId = await openMemberIdentity(keyOptions), signer = signerOf(randomBytes(32));
    const first = createRoster({ relanId: ring.relanId, machine: 'HOST', legacy: false,
      identity: { public: randomBytes(32).toString('base64url'), signPublic: signer.public, sign: signer.sign } });
    await saveRoster(keyOptions, nextRoster(first, { members: [...first.members,
      { machine: 'MEMBER', key: memberId.public, sign: memberId.signPublic }] }, signer));
  }
  const endpoint = { relanId: ring.relanId, address, port, machine: 'HOST' };
  if (checkpoint) await writePrivateJson(keyOptions, 'relan-last-host.json', endpoint);
  servers.push(await openRelanListener({ addresses: [address], port, allowLoopback: true,
    getKey: () => confirmed ? ring.key : other,
    getState: () => ({ relanId: ring.relanId, machine: 'HOST', hosting: true }), hostingNetwork: () => role === 'yes' ? ring.relanId : null }));
  const origin = openOrigin({ store, paths: { ...paths, origin: path.join(fixture.root, 'mirror') }, machine: 'MEMBER' });
  const member = await createRelan({ origin, addresses: [address], allowLoopback: true, port: port + 1,
    discovery: { port: 43221, targets: [], broadcast: false }, timers: { announceMs: 1 },
    monotonic: () => elapsed, now: () => fixture.clock.now + elapsed });
  servers.push(member);
  return { member, file: path.join(paths.localDirectory, 'relan-last-host.json'), confirm() { confirmed = true; },
    async check() { elapsed += 10001; t.mock.timers.tick(250); await drain(); },
    async discover() {
      socket.emit('message', Buffer.from(JSON.stringify({ format: 'hivem1nd-relan-v1', relanId: ring.relanId, host: 'HOST', epoch: 1, port })), { address, port: 43220 });
      await answered.promise;
      await drain();
      await member.close();
    } };
}

test('an unsigned no inhibits election and preserves when the host became unconfirmed', async t => {
  const f = await memberFixture(t);
  await f.check();
  assert.equal(f.member.status().hosting, false);
  const first = f.member.status().entry.unconfirmedHost;
  assert.equal(first.host, 'HOST');
  assert.ok(Number.isFinite(Date.parse(first.since)));
  await f.check();
  assert.deepEqual(f.member.status().entry.unconfirmedHost, first);
  await assert.rejects(f.member.host(), { code: 'host_handoff_required' });
});

test('an unsigned yes during discovery never checkpoints the peer as the host', async t => {
  const f = await memberFixture(t, { checkpoint: false, role: 'yes' });
  await f.discover();
  await assert.rejects(access(f.file), { code: 'ENOENT' });
});

test('the explicit takeover needs an unconfirmed host and fences the previous key before claiming its roster', async t => {
  const f = await memberFixture(t, { roster: true });
  const previous = f.member.encryption().keyId;
  await assert.rejects(f.member.host({ takeover: true }), { code: 'host_handoff_required' });
  await f.check();
  assert.ok(f.member.status().entry.unconfirmedHost);
  const status = await f.member.host({ takeover: true });
  assert.equal(status.hosting, true);
  assert.equal(status.host, 'MEMBER');
  assert.equal(status.roster.host, 'MEMBER');
  assert.notEqual(f.member.encryption().keyId, previous);
  assert.equal(status.entry.unconfirmedHost, undefined);
});

test('a freshly authenticated host refuses even a previously available takeover', async t => {
  const f = await memberFixture(t);
  await f.check();
  assert.ok(f.member.status().entry.unconfirmedHost);
  f.confirm();
  await assert.rejects(f.member.host({ takeover: true }), { code: 'host_handoff_required' });
  assert.equal(f.member.status().hosting, false);
  assert.equal(f.member.status().entry.unconfirmedHost, undefined);
});

test('the unconfirmed host banner has one primary action and a yellow warning triangle in both languages', async t => {
  const { bannerConditions } = await import('../gui/app/main.mjs');
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const [language, title, label] of [['en', 'No host detected', 'Host here'], ['es', 'No se detecta la anfitriona', 'Alojar aquí']]) {
    const app = { language, store: {}, asks: { network: { away: { host: 'HOST' } }, entry: { entry: { unconfirmedHost: { host: 'HOST' } } } } };
    const banner = pickBanner(bannerConditions(app));
    assert.deepEqual([banner.kind, banner.title, banner.icon, banner.tone, banner.detail], ['host', title, 'alert', 'warning', undefined]);
    const rendered = renderBanner(document, banner);
    assert.match(rendered.className, /\bwarning\b/);
    assert.match(css, /\.nb-banner\.warning\s*\{[^}]*#e6c06f/i);
    const buttons = nodes(rendered).filter(node => node.tagName === 'BUTTON');
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].textContent, label);
    assert.match(buttons[0].className, /\bprimary\b/);
    const calls = [];
    let host = 'MEMBER';
    app.api = createApi({ location: { origin: 'http://fixture.invalid' }, fetch(url, options) {
      calls.push([options.method, new URL(url).pathname, options.body && JSON.parse(options.body)]);
      if (options.method === 'POST') return new Response(null, { status: 204 });
      return Response.json({ contract: 'hivem1nd-gui-v3', meta: { requestId: 'fixture', readAt: new Date(0).toISOString(), eventCursor: '1', sync: 'local' },
        data: { network: { self: 'MEMBER', host, away: null }, entry: { paired: true, machine: 'MEMBER', entry: {} } } });
    } });
    app.api.token = 'fixture';
    app.layout = 'unknown';
    await banner.actions[0].run();
    assert.deepEqual(calls, [['POST', '/api/v1/relan', { action: 'host', choice: 'takeover' }], ['GET', '/api/v1/asks', undefined]]);
    assert.equal(pickBanner(bannerConditions(app)), null);
    app.asks = { network: { away: { host: 'HOST' } } };
    assert.equal(pickBanner(bannerConditions(app)).icon, 'computer');
    app.layout = 'desktop';
    app.asks.entry = { paired: true, machine: 'MEMBER', entry: { unconfirmedHost: { host: 'HOST' } } };
    assert.equal(pickBanner(bannerConditions(app)).tone, 'warning');
    host = 'HOST';
    t.mock.timers.tick(5000);
    app.layout = 'unknown';
    await drain();
    assert.deepEqual(calls.slice(2), [['GET', '/api/v1/asks', undefined]], 'the idle member refreshed without a click');
    assert.equal(pickBanner(bannerConditions(app)), null);
    t.mock.timers.tick(5000);
  }
});
