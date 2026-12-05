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

const FIRST_ADDRESS = '127.0.0.1';
const SECOND_ADDRESS = '127.0.0.2';
const BASE = Date.parse('2026-10-10T12:00:00Z');
const TIMERS = { initialMs: 500, hostLossMs: 1000, tickMs: 25 };

async function eventually(check, message) {
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

test('194: a delayed pre-retirement state reply cannot undo a newer refusal on another interface', async t => {
  const listeners = new Map();
  const discovery = new Map();
  const fixtures = [];
  const runtimes = [];
  const heldReply = Promise.withResolvers();
  const releaseReply = Promise.withResolvers();
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(dgram, 'createSocket', () => Object.assign(new EventEmitter(), {
    bind(port, address, ready) { this.bound = { port, address }; discovery.set(port, this); ready(); },
    address() { return this.bound; },
    unref() {},
    send() {},
    close(done) { discovery.delete(this.bound.port); done(); },
  }));
  t.mock.method(http, 'createServer', serve => Object.assign(new EventEmitter(), {
    listen(port, address, ready) { this.bound = { port, address }; listeners.set(`${address}:${port}`, serve); ready(); },
    address() { return this.bound; },
    unref() {},
    close(done) { listeners.delete(`${this.bound.address}:${this.bound.port}`); done(); },
  }));
  t.mock.method(http, 'request', (options, receive) => Object.assign(new EventEmitter(), {
    end(body) {
      const serve = listeners.get(`${options.hostname}:${options.port}`);
      const headers = Object.fromEntries(Object.entries(options.headers).map(([name, value]) => [name, String(value)]));
      const request = Object.assign(Readable.from(body.length ? [body] : []), {
        method: options.method, url: options.path, headers, socket: { remoteAddress: FIRST_ADDRESS },
      });
      const response = Object.assign(new EventEmitter(), {
        writeHead(statusCode, headers) { Object.assign(this, { statusCode, headers }); },
        end(bytes) {
          this.writableEnded = true;
          const deliver = () => receive(Object.assign(Readable.from([bytes]), { statusCode: this.statusCode, headers: this.headers }));
          if (options.path === '/state' && options.hostname === FIRST_ADDRESS) {
            heldReply.resolve(this.statusCode);
            void releaseReply.promise.then(deliver);
          } else deliver();
        },
      });
      serve(request, response);
    },
  }));
  syncBuiltinESMExports();
  t.after(async () => {
    releaseReply.resolve();
    try {
      await Promise.all(runtimes.map(runtime => runtime.close()));
      for (const fixture of fixtures) await dispose(fixture);
    } finally {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    }
  });

  async function start(machine, { addresses, preferred = false, legacyKey }) {
    const fixture = await makeCoreFixture({ machine });
    fixtures.push(fixture);
    const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
    if (legacyKey) await saveRelanKey(keyOptions, legacyKey);
    else legacyKey = await createRelanKey(keyOptions);
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine });
    const port = 43120 + fixtures.length;
    const discoveryPort = 43220 + fixtures.length;
    const clock = { elapsed: 0 };
    const runtime = await createRelan({ origin, machine, preferred, port, now: () => BASE, monotonic: () => clock.elapsed,
      addresses, allowLoopback: true, discovery: { port: discoveryPort, targets: [], broadcast: false }, timers: TIMERS });
    runtimes.push(runtime);
    return { runtime, clock, port, discoveryPort, legacyKey };
  }

  const host = await start('HOST', { addresses: [FIRST_ADDRESS, SECOND_ADDRESS] });
  const member = await start('MEMBER', { addresses: [FIRST_ADDRESS], preferred: true, legacyKey: host.legacyKey });
  function announce(address) {
    const { relanId, epoch } = host.runtime.status();
    const packet = { format: 'hivem1nd-relan-v1', relanId, host: 'HOST', epoch, port: host.port };
    discovery.get(member.discoveryPort).emit('message', Buffer.from(JSON.stringify(packet)), { address, port: host.discoveryPort });
  }

  announce(FIRST_ADDRESS);
  assert.equal(await heldReply.promise, 200);
  host.clock.elapsed = TIMERS.initialMs;
  t.mock.timers.tick(TIMERS.tickMs);
  await eventually(() => host.runtime.status().rotation === 1 && host.runtime.status().roster?.host === 'HOST', 'The host did not retire its legacy key.');

  announce(SECOND_ADDRESS);
  await eventually(() => member.runtime.status().lastError?.code === 'rekey_unknown_member', 'The later probe did not trigger key catch-up.');
  member.clock.elapsed = TIMERS.initialMs;
  t.mock.timers.tick(TIMERS.tickMs);
  assert.equal(member.runtime.status().hosting, false, 'The refusal should veto self-election before the delayed reply.');

  releaseReply.resolve();
  await eventually(() => member.runtime.status().members.some(peer => peer.machine === 'HOST' && !peer.hosting), 'The member did not process the delayed nonhosting state.');
  t.mock.timers.tick(TIMERS.tickMs);
  assert.equal(member.runtime.status().hosting, false, 'The delayed state must leave the retirement veto in effect.');
});
