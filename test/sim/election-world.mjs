import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import fs from 'node:fs/promises';
import { createRelanKey, saveRelanKey } from '../../engine/relan/keys.mjs';
import { createRelan } from '../../engine/relan/runtime.mjs';
import { openOrigin } from '../../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';


const ADDRESS = '127.0.0.1';
const BASE = Date.UTC(2026, 9, 10, 12);
const WINDOW = 3000, VETO = 10000;

async function eventually(check) {
  const until = performance.now() + 5000;
  while (!await check()) {
    assert.ok(performance.now() < until, 'scheduler did not reach the requested I/O boundary');
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

export async function electionWorld(t, s) {
  const listeners = new Map(), discovery = new Map(), fixtures = [], runtimes = [];
  let wall = BASE, elapsed = 0, expires = null, boot = null, member, host;
  let blocked = false, failedSave = false, memberPeer;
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
      listeners.get(options.port)(request, response);
    },
  }));
  syncBuiltinESMExports();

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


  const first = await prepare('HOST');
  memberPeer = await prepare('MEMBER', first.legacyKey);
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to, ...rest) => {
    if (blocked && to === path.join(memberPeer.origin.paths.localDirectory, 'relan-refusals.json')) {
      failedSave = true;
      throw Object.assign(Error('simulated refusal save failure'), { code: 'EIO' });
    }
    return rename(from, to, ...rest);
  });
  syncBuiltinESMExports();

  async function start(peer) {
    const startAt = elapsed;
    const runtime = await createRelan({ origin: peer.origin, machine: peer.machine, port: peer.port,
      now: () => wall, monotonic: () => elapsed - startAt, addresses: [ADDRESS], allowLoopback: true,
      discovery: { port: peer.discoveryPort, targets: [], broadcast: false } });
    runtimes.push(runtime);
    return runtime;
  }
  s.checks.push(async () => {
    for (const runtime of [host, member]) {
      if (runtime?.status().hosting)
        s.equal('ELECT', runtime.status().electionEligible, true, 'elected member eligibility');
    }
    if (host && elapsed < WINDOW) s.equal('ELECT', host.status().hosting, false, 'host discovery window');
    if (member && elapsed - boot < WINDOW) s.equal('ELECT', member.status().hosting, false, 'initial discovery window');
    if (member && expires !== null && elapsed < expires)
      s.equal('VETO', member.status().hosting, false, 'refused member elected during veto');
    if (host && member) {
      // Tom, 2026-11-25: "Sí, toma el lugar". This world's original host issues the network's current key.
      const keyId = host.encryption().keyId, currentKey = host.keyProvider(keyId);
      const claims = [host, member].filter(runtime => runtime.status().hosting && runtime.keyProvider(keyId)?.equals(currentKey));
      s.equal('HOST', claims.length <= 1, true, 'two current-key holders claim to host');
    }
  });
  function tick(ms) {
    return s.step('tick+' + ms, async () => {
      elapsed += ms; wall += ms;
      t.mock.timers.tick(250);
      if (host && !member && elapsed >= WINDOW)
        await eventually(() => host.status().rotation === 1 && host.status().roster?.host === 'HOST');
    });
  }
  return {
    startHost: () => s.step('host.start', async () => { host = await start(first); }),
    startMember: () => s.step('member.start', async () => { member = await start(memberPeer); boot = elapsed; }),
    stop: () => s.step('member.stop', async () => { await member.close(); member = null; blocked = false; }),
    jump: ms => s.step('wall' + (ms >= 0 ? '+' : '') + ms, async () => { wall += ms; }),
    refuse: fail => s.step('refusal' + (fail ? '/EIO' : ''), async () => {
      blocked = fail;
      const packet = { format: 'hivem1nd-relan-v1', relanId: host.status().relanId, host: 'HOST',
        epoch: host.status().epoch, port: first.port };
      discovery.get(memberPeer.discoveryPort).emit('message', Buffer.from(JSON.stringify(packet)),
        { address: ADDRESS, port: first.discoveryPort });
      await eventually(() => member.status().lastError?.code === 'rekey_unknown_member' || (failedSave && member.status().lastError?.code === 'EIO'));
      if (fail) await eventually(() => failedSave);
      expires = elapsed + VETO;
    }),
    tick,
    close: async () => {
      try {
        for (const runtime of runtimes) await runtime.close();
        for (const fixture of fixtures) await dispose(fixture);
      } finally { t.mock.timers.reset(); t.mock.restoreAll(); syncBuiltinESMExports(); }
    },
  };
}

