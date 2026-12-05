import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withLock } from '../engine/relay-plus/cosmic-keys/files.mjs';
import { createRelayPlusKeys } from '../engine/relay-plus/keys.mjs';
import { openRelayPlusTransport } from '../engine/relay-plus/transport.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';

// Every secret used by these tests is dummy material held only in memory.
const dummy = () => Buffer.alloc(32, 7);
function keyManager(options = {}) {
  return createRelayPlusKeys({
    accountId: 'fixture-user', deviceId: 'second', mindId: 'fixture',
    loadState: async () => null, saveState: async () => {},
    accountKeyStore: { readAccountKey: async () => dummy() }, ...options,
  });
}

test('323 a suspended store update preserves the other writer’s change', async t => {
  const parent = path.resolve('.tmp/qa-candidate/sweep-tests');
  await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'writer-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'changes.json');
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  let elapsed = 0;
  const clock = { now: () => Date.now() + elapsed, staleMs: 10000, waitMs: 5000, pollMs: 25 };
  let entries = [];
  const first = withLock(file, 'first', async () => {
    const previous = [...entries];
    entered.resolve();
    await resume.promise;
    entries = [...previous, 'first'];
  }, clock);
  // Surface fixture setup failures even if the callback never starts.
  await Promise.race([entered.promise, first]);
  elapsed = 12000;
  const second = withLock(file, 'second', async () => { entries = [...entries, 'second']; }, clock);
  try {
    // An implementation that keeps the lock can make progress when the first process resumes.
    await Promise.race([second, delay(750)]);
  } finally {
    resume.resolve();
    await Promise.all([first, second]);
  }
  assert.deepEqual(entries.sort(), ['first', 'second']);
});

test('331 a head replaced during download does not establish an empty dataset', async () => {
  const objects = new Map(), packs = [];
  const prefix = '/v1/datasets/hivem1nd';
  let afterNextListing;
  const client = {
    async request(route, options = {}) {
      if (route === prefix && options.method === 'PUT') return {};
      if (route === prefix + '/objects?limit=1000') {
        const page = [...objects].map(([name, bytes]) => ({ path: name, size: bytes.length, sha256: hashBytes(bytes) }));
        const publish = afterNextListing;
        afterNextListing = null;
        if (publish) await publish();
        return { objects: page, after: null };
      }
      assert.ok(route.startsWith(prefix + '/objects/'));
      const name = route.slice((prefix + '/objects/').length);
      if (options.method === 'PUT') { objects.set(name, Buffer.from(options.body)); return {}; }
      if (options.method === 'DELETE') { objects.delete(name); return {}; }
      if (!objects.has(name)) throw Object.assign(new Error('Missing object'), { status: 404 });
      return objects.get(name);
    },
  };
  const transport = machine => openRelayPlusTransport({
    client, computerId: machine, machine, accountId: 'fixture-user', keyId: 'fixture-key', keyProvider: dummy,
  });
  const writer = transport('FIRST'), reader = transport('SECOND');
  async function publish() {
    const sequence = packs.length + 1;
    const bytes = encodePack({ machine: 'FIRST', sequence, changes: [],
      encryption: { algorithm: 'aes-256-gcm', keyId: 'fixture-key' }, keyProvider: dummy });
    await writer.writePack('FIRST', sequence, bytes);
    packs.push({ sequence, file: packFileName(sequence), hash: hashBytes(bytes), bytes: bytes.length });
    await writer.writeHead({ format: 'hivem1nd-head-v1', machine: 'FIRST', sequence, packs,
      updatedAt: '2026-11-01T00:00:00.000Z' });
  }
  await publish();
  assert.equal((await reader.listHeads())[0].sequence, 1);
  afterNextListing = publish;
  const discovery = await reader.listHeads().then(heads => ({ heads }), error => ({ error }));
  assert.equal((await reader.listHeads())[0].sequence, 2);
  assert.ok(discovery.error || discovery.heads.length > 0, 'Bootstrap was told the established dataset was empty');
});

test('333 a restarted manager can unlock after an ordinary repeat save', async () => {
  let stored = dummy();
  const accountKeyStore = {
    readAccountKey: async () => stored && Buffer.from(stored),
    writeAccountKey: async (_id, value) => { stored = Buffer.from(value); },
  };
  const manager = keyManager({ accountKeyStore });
  assert.equal(await manager.unlock(), true);
  const result = await manager.saveAccount(dummy());
  assert.equal(result.state, 'account-key-ready');
  manager.lock();
  assert.equal(await keyManager({ accountKeyStore }).unlock(), true);
});
