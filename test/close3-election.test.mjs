import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const ADDRESS = '127.0.0.1';
const BASE = Date.parse('2026-10-10T12:00:00Z');
const DISCOVERY_MS = 3000;
const VETO_MS = 10000;
const TICK_MS = 250;

async function eventually(check, message) {
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

test('205: a restarted rosterless member honors the remaining retirement veto', async t => {
  const listeners = new Map();
  const discovery = new Map();
  const fixtures = [];
  const runtimes = [];
  let wall = BASE;
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(dgram, 'createSocket', () => Object.assign(new EventEmitter(), {
    bind(port, address, ready) { this.bound = { port, address }; discovery.set(port, this); ready(); },
    address() { return this.bound; },
    unref() {},
    send() {},
    close(done) { discovery.delete(this.bound.port); done(); },
  }));
  t.mock.method(http, 'createServer', serve => Object.assign(new EventEmitter(), {
    listen(port, address, ready) { this.bound = { port, address }; listeners.set(port, serve); ready(); },
    address() { return this.bound; },
    unref() {},
    close(done) { listeners.delete(this.bound.port); done(); },
  }));
  t.mock.method(http, 'request', (options, receive) => Object.assign(new EventEmitter(), {
    end(body) {
      const serve = listeners.get(options.port);
      if (!serve) { queueMicrotask(() => this.emit('error', new Error('No fixture listener'))); return; }
      const headers = Object.fromEntries(Object.entries(options.headers).map(([name, value]) => [name, String(value)]));
      const request = Object.assign(Readable.from(body.length ? [body] : []), {
        method: options.method, url: options.path, headers, socket: { remoteAddress: ADDRESS },
      });
      const response = Object.assign(new EventEmitter(), {
        writeHead(statusCode, headers) { Object.assign(this, { statusCode, headers }); },
        end(bytes) {
          this.writableEnded = true;
          receive(Object.assign(Readable.from([bytes]), { statusCode: this.statusCode, headers: this.headers }));
        },
      });
      serve(request, response);
    },
  }));
  syncBuiltinESMExports();
  t.after(async () => {
    try {
      await Promise.all(runtimes.map(runtime => runtime.close()));
      for (const fixture of fixtures) await dispose(fixture);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  async function prepare(machine, legacyKey) {
    const fixture = await makeCoreFixture({ machine });
    fixtures.push(fixture);
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    if (legacyKey) await saveRelanKey(keyOptions, legacyKey);
    else legacyKey = await createRelanKey(keyOptions);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine });
    const port = 43120 + fixtures.length;
    const discoveryPort = 43220 + fixtures.length;
    return { origin, machine, port, discoveryPort, legacyKey };
  }

  async function start({ origin, machine, port, discoveryPort }) {
    const openedAt = wall;
    const runtime = await createRelan({ origin, machine, port, now: () => wall, monotonic: () => wall - openedAt,
      addresses: [ADDRESS], allowLoopback: true, discovery: { port: discoveryPort, targets: [], broadcast: false } });
    runtimes.push(runtime);
    return runtime;
  }

  function advance(ms) {
    wall += ms;
    t.mock.timers.tick(TICK_MS);
  }

  const hostPeer = await prepare('HOST');
  const memberPeer = await prepare('MEMBER', hostPeer.legacyKey);
  const host = await start(hostPeer);
  advance(DISCOVERY_MS);
  await eventually(() => host.status().rotation === 1 && host.status().roster?.host === 'HOST', 'The host did not retire the legacy key.');

  const member = await start(memberPeer);
  const { relanId, epoch } = host.status();
  const packet = { format: 'hivem1nd-relan-v1', relanId, host: 'HOST', epoch, port: hostPeer.port };
  discovery.get(memberPeer.discoveryPort).emit('message', Buffer.from(JSON.stringify(packet)), { address: ADDRESS, port: hostPeer.discoveryPort });
  await eventually(() => member.status().lastError?.code === 'rekey_unknown_member', 'The member did not observe the retirement refusal.');
  advance(DISCOVERY_MS);
  assert.equal(member.status().hosting, false, 'The retirement veto should apply before restart.');
  await member.close();

  const restarted = await start(memberPeer);
  advance(DISCOVERY_MS);
  if (restarted.status().hosting) {
    await eventually(() => restarted.status().roster?.host === 'MEMBER', 'The restarted member did not finish creating its roster.');
  }
  assert.deepEqual([host.status().roster?.host, restarted.status().roster?.host ?? null], ['HOST', null],
    'The restart must preserve a single roster authority within the veto window.');

  await host.close();
  advance(VETO_MS - 2 * DISCOVERY_MS + 1);
  await eventually(() => restarted.status().hosting, 'The member did not take over after the last host stopped.');
  advance(0);
  await eventually(() => restarted.status().roster?.host === 'MEMBER', 'The original veto should expire without a new refusal.');
});
