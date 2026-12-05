import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setImmediate as drain } from 'node:timers/promises';
import { test } from 'node:test';
import { openRelanListener } from '../engine/relan/http.mjs';
import { createRelanKey, writePrivateJson } from '../engine/relan/keys.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';
import { electionWorld } from './sim/election-world.mjs';
import { schedule } from './sim/schedule.mjs';

const address = '127.0.0.1';
const port = 43121;

test('HOST rechecks the refusing host after a failed veto save and restart', async t => {
  const steps = schedule(42);
  const world = await electionWorld(t, steps);
  try {
    await world.startHost();
    await world.tick(3000);
    await world.startMember();
    await world.refuse(true);
    await world.stop();
    await world.startMember();
    const dispatch = http.request;
    let replies = 0;
    t.mock.method(http, 'request', (options, receive) => dispatch(options, response => {
      if (options.path === '/state' && options.port === port) replies++;
      receive(response);
    }));
    syncBuiltinESMExports();
    for (let i = 1; i <= 2; i++) {
      await world.tick(10001);
      await steps.step('HTTP reply delivered', drain);
      assert.equal(replies, i, 'Each expired interval must recheck the saved host.');
    }
  } finally { await world.close(); }
});

for (const retired of [false, true]) {
  test('HOST waits for a reply at the saved HTTP endpoint with a ' + (retired ? 'retired' : 'current') + ' key', async t => {
    const listeners = new Map();
    const requests = [];
    let onRequest;
    let elapsed = 0;
    let staleReply = false;
    t.mock.timers.enable({ apis: ['setInterval'] });
    t.mock.method(dgram, 'createSocket', () => Object.assign(new EventEmitter(), {
      bind(port, address, ready) { this.bound = { port, address }; ready(); },
      address() { return this.bound; }, unref() {}, send() {}, close(done) { done(); },
    }));
    t.mock.method(http, 'createServer', serve => Object.assign(new EventEmitter(), {
      listen(port, address, ready) { this.bound = { port, address }; listeners.set(port, serve); ready(); },
      address() { return this.bound; }, unref() {}, close(done) { listeners.delete(this.bound.port); done(); },
    }));
    t.mock.method(http, 'request', (options, receive) => Object.assign(new EventEmitter(), {
      end() {
        assert.equal(options.hostname, address);
        assert.equal(options.port, port);
        assert.equal(options.path, '/state');
        const headers = Object.fromEntries(Object.entries(options.headers).map(([key, value]) => [key, String(value)]));
        requests.push(() => listeners.get(port)(Object.assign(Readable.from([]), {
          method: options.method, url: options.path, headers, socket: { remoteAddress: address },
        }), {
          writeHead(statusCode, headers) { Object.assign(this, { statusCode, headers }); },
          end(body) {
            if (staleReply) this.headers['x-onem1nd-hosting'] = 'earlier-request.no';
            receive(Object.assign(Readable.from([body]), { statusCode: this.statusCode, headers: this.headers }));
          },
        }));
        onRequest?.();
      },
    }));
    syncBuiltinESMExports();
    const fixture = await makeCoreFixture({ machine: 'MEMBER' });
    let peer, member;
    t.after(async () => {
      try {
        for (const deliver of requests.splice(0)) deliver();
        await member?.close();
        await peer?.close();
        await dispose(fixture);
      } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
    });
    const options = { store: fixture.store, localDirectory: fixture.paths.localDirectory };
    const key = await createRelanKey(options);
    await writePrivateJson(options, 'relan-last-host.json', { relanId: key.relanId, address, port });
    let relanId = key.relanId, hosting = true;
    const peerKey = retired ? randomBytes(32) : key.key;
    peer = await openRelanListener({ addresses: [address], allowLoopback: true, port,
      getKey: () => peerKey, getState: () => ({ relanId, hosting }),
      hostingNetwork: () => hosting ? relanId : null });
    const origin = openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, 'mirror') }, machine: 'MEMBER' });
    member = await createRelan({ origin, machine: 'MEMBER', addresses: [address], allowLoopback: true, port: port + 1,
      discovery: { port: 43221, targets: [], broadcast: false }, timers: { announceMs: 25 }, monotonic: () => elapsed });
    function tick(ms) { elapsed += ms; t.mock.timers.tick(250); }
    async function answer() {
      assert.equal(requests.length, 1);
      requests.shift()();
      await drain();
    }
    tick(3000);
    tick(10001);
    assert.equal(member.status().hosting, false, 'A pending check must inhibit every election tick.');
    await answer();
    assert.equal(member.status().hosting, false, 'The original host answered for this network.');
    tick(10001);
    await answer();
    assert.equal(member.status().hosting, false, 'Silence on discovery must not age out a positive HTTP reply.');
    const sent = new Promise(resolve => { onRequest = resolve; });
    const handoffRequired = assert.rejects(member.host(), { code: 'host_handoff_required' });
    await sent;
    await answer();
    await handoffRequired;
    assert.equal(member.status().hosting, false);
    if (retired) {
      relanId = 'another-network';
      staleReply = true;
      tick(10001);
      await answer();
      assert.equal(member.status().hosting, false, 'An unrelated refusal cannot release the election.');
      staleReply = false;
    } else hosting = false;
    tick(10001);
    await answer();
    if (retired) {
      // Tom: "Sí, banda superior". An unsigned reply keeps the host unconfirmed.
      assert.equal(member.status().hosting, false);
      assert.ok(member.status().entry.unconfirmedHost);
    } else assert.equal(member.status().hosting, true, 'An endpoint that no longer hosts this network releases the election.');
  });
}
