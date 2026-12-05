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
const TIMERS = { initialMs: 500, hostLossMs: 1000, tickMs: 25 };
const HOUR = 3600000;

function mockNetwork(t) {
  const listeners = new Map();
  const discovery = new Map();
  const fixtures = [];
  const runtimes = [];
  let material;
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
      if (!serve) queueMicrotask(() => this.emit('error', new Error('No fixture listener')));
      else {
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
      }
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
  return {
    async start(machine, { preferred = false, offset = 0 } = {}) {
      const fixture = await makeCoreFixture({ machine });
      fixtures.push(fixture);
      const keyOptions = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
      if (material) await saveRelanKey(keyOptions, material);
      else material = await createRelanKey(keyOptions);
      const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine });
      const port = 43120 + fixtures.length;
      const discoveryPort = 43220 + fixtures.length;
      const clock = { wall: BASE + offset, elapsed: 0 };
      const runtime = await createRelan({ origin, machine, preferred, port, now: () => clock.wall, monotonic: () => clock.elapsed,
        addresses: [ADDRESS], allowLoopback: true, discovery: { port: discoveryPort, targets: [], broadcast: false }, timers: TIMERS });
      runtimes.push(runtime);
      return { runtime, clock, port, discoveryPort, machine };
    },
    announce(sender, receiver) {
      const { relanId, epoch } = sender.runtime.status();
      const packet = { format: 'hivem1nd-relan-v1', relanId, host: sender.machine, epoch, port: sender.port };
      discovery.get(receiver.discoveryPort).emit('message', Buffer.from(JSON.stringify(packet)), { address: ADDRESS, port: sender.discoveryPort });
    },
    tick() { t.mock.timers.tick(TIMERS.tickMs); },
  };
}

async function eventually(check, message) {
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

test('175: wall steps leave the discovery window and retired-key veto on elapsed time', async t => {
  const network = mockNetwork(t);
  const forward = await network.start('FORWARD');
  const backward = await network.start('BACKWARD');
  forward.clock.wall += HOUR;
  backward.clock.wall -= HOUR;
  backward.clock.elapsed = TIMERS.initialMs;
  network.tick();
  const forwardDiscovery = forward.runtime.status().hosting;
  const backwardDiscovery = backward.runtime.status().hosting;

  const host = await network.start('HOST');
  host.clock.wall += TIMERS.initialMs;
  host.clock.elapsed += TIMERS.initialMs;
  network.tick();
  await eventually(() => host.runtime.status().rotation === 1 && host.runtime.status().roster, 'The legacy host did not retire its key.');
  const ahead = await network.start('AHEAD');
  const behind = await network.start('BEHIND');
  for (const receiver of [ahead, behind]) {
    network.announce(host, receiver);
    await eventually(() => receiver.runtime.status().lastError?.code === 'rekey_unknown_member', 'The retired key was not refused.');
  }
  await host.runtime.close();
  ahead.clock.wall += HOUR;
  ahead.clock.elapsed = TIMERS.initialMs;
  behind.clock.wall -= HOUR;
  behind.clock.elapsed = TIMERS.hostLossMs + 1;
  network.tick();
  await eventually(() => behind.runtime.status().hosting, 'The elapsed veto did not release the member after host loss.');
  assert.deepEqual({ forwardDiscovery, backwardDiscovery, forwardRefusal: ahead.runtime.status().hosting, backwardRefusal: behind.runtime.status().hosting },
    { forwardDiscovery: false, backwardDiscovery: true, forwardRefusal: false, backwardRefusal: true });
});

test('176: skewed legacy peers elect one host and a retired key still vetoes another', async t => {
  const network = mockNetwork(t);
  const first = await network.start('FIRST', { preferred: true });
  const second = await network.start('SECOND', { offset: HOUR });
  network.announce(first, second);
  network.announce(second, first);
  for (const [receiver, sender] of [[first, second], [second, first]]) {
    await eventually(() => receiver.runtime.status().members.some(member => member.machine === sender.machine)
      || receiver.runtime.status().lastError?.code === 'rekey_unknown_member', 'The clock-skewed probe did not finish.');
    receiver.clock.elapsed += TIMERS.initialMs;
    receiver.clock.wall += TIMERS.initialMs;
  }
  network.tick();
  assert.deepEqual([first, second].map(peer => peer.runtime.status().hosting), [true, false]);
  await eventually(() => first.runtime.status().rotation === 1 && first.runtime.status().roster, 'The elected host did not retire its key.');

  second.clock.elapsed += TIMERS.hostLossMs + 1;
  second.clock.wall += TIMERS.hostLossMs + 1;
  network.announce(first, second);
  await eventually(() => second.runtime.status().lastError?.code === 'rekey_unknown_member', 'The retired key was not refused.');
  network.tick();
  assert.equal(second.runtime.status().hosting, false);
});

test('177: an eligible legacy peer can host while the preferred peer waits for approval', async t => {
  const network = mockNetwork(t);
  const preferred = await network.start('PREFERRED', { preferred: true });
  const eligible = await network.start('ELIGIBLE');
  await preferred.runtime.requestJoin({ host: `${ADDRESS}:${eligible.port}`, relanId: eligible.runtime.status().relanId });
  assert.equal(preferred.runtime.status().join?.phase, 'waiting');
  network.announce(preferred, eligible);
  network.announce(eligible, preferred);
  for (const [receiver, sender] of [[eligible, preferred], [preferred, eligible]]) {
    await eventually(() => receiver.runtime.status().members.some(member => member.machine === sender.machine), 'The same-key peer was not discovered.');
    receiver.clock.elapsed += TIMERS.initialMs;
    receiver.clock.wall += TIMERS.initialMs;
  }
  network.tick();
  assert.equal(preferred.runtime.status().hosting, false);
  assert.equal(eligible.runtime.status().hosting, true);
});
