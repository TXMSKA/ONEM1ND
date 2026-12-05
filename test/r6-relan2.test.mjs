import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { createRelanKey, keyOf, loadRelanKey, mergeKeyrings, saveRelanKey } from '../engine/relan/keys.mjs';
import { headAuthorized, loadRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { packFileName } from '../engine/sync/pack.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

test('both merge paths persist an archive larger than the legacy file limit', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  const first = await createRelanKey(options);
  const keys = Array.from({ length: 800 }, (_, rotation) => ({ rotation, keyId: randomUUID(), key: randomBytes(32) }));
  const branch = { ...first, rotation: keys.length, previous: keys };
  const next = { ...first, keyId: randomUUID(), key: randomBytes(32), rotation: keys.length + 1 };
  for (const preferIncoming of [true, false]) {
    await saveRelanKey(options, mergeKeyrings(branch, next, { preferIncoming }));
    const loaded = await loadRelanKey(options);
    assert.equal(loaded.previous.length, keys.length + 1);
    for (const key of [...keys, first, next]) assert.deepEqual(keyOf(loaded, key.keyId), key.key);
  }
});

test('exclusive acquisition and rename share the three replacement retries', { skip: process.platform !== 'win32' }, async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  const old = await createRelanKey(options);
  const file = path.join(options.localDirectory, 'relan-key.json');
  const { open, rename } = fs;
  const busy = Object.assign(new Error('Fixture reader is busy'), { code: 'EBUSY' });
  let acquisitions = 0, renames = 0;
  t.mock.method(fs, 'open', (target, flags, ...args) => {
    if (target === file && flags === 0x10000000 && ++acquisitions <= 2) throw busy;
    return open(target, flags, ...args);
  });
  t.mock.method(fs, 'rename', (source, target) => {
    if (target === file) { renames++; throw busy; }
    return rename(source, target);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(saveRelanKey(options, { ...old, keyId: randomUUID() }), error => error === busy);
    assert.equal(acquisitions, 4);
    assert.equal(renames, 2);
    assert.equal((await loadRelanKey(options)).keyId, old.keyId);
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

for (const [originKind, entry, interrupted] of [
  ['folder', 'auto'], ['onedrive', 'auto'], ['relan', 'auto'], ['folder', 'create'], ['folder', 'auto', true],
]) {
  test(`${originKind} ${entry} first key freezes only eligible heads${interrupted ? ' across an interrupted roster write' : ''}`, async t => {
    const fixture = await makeCoreFixture();
    const { store, machine } = fixture;
    const paths = { ...fixture.paths, origin: path.join(fixture.root, 'mirror') };
    const options = { origin: { paths, store, machine }, originKind, entry: { get: () => entry },
      addresses: () => [], tailscale: false, autoKey: false };
    let runtime;
    t.after(async () => { try { await runtime?.close(); } finally { await dispose(fixture); } });
    async function publish(author) {
      const directory = path.join(paths.origin, 'machines', author);
      const head = { format: 'hivem1nd-head-v1', machine: author, sequence: 1, updatedAt: '2026-11-01T00:00:00.000Z',
        packs: [{ sequence: 1, file: packFileName(1), bytes: 128, hash: 'a'.repeat(64) }] };
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, 'head.json'), JSON.stringify(head));
      return head;
    }
    const early = await publish('SCOUT');
    runtime = await createRelan(options);
    if (interrupted) {
      const { link } = fs;
      const blocked = Object.assign(new Error('Fixture roster unavailable'), { code: 'EBUSY' });
      const stop = t.mock.method(fs, 'link', (source, target) => {
        if (target === path.join(paths.localDirectory, 'relan-roster.json')) throw blocked;
        return link(source, target);
      });
      syncBuiltinESMExports();
      try { await assert.rejects(runtime.ensureKey(), error => error === blocked); }
      finally { stop.mock.restore(); syncBuiltinESMExports(); }
      await runtime.close();
    } else await runtime.ensureKey();
    const late = await publish('LATER');
    if (interrupted) runtime = await createRelan(options);
    for (let i = 0; i < 2; i++) {
      if (i) { await runtime.close(); runtime = await createRelan(options); }
      const roster = await loadRoster({ localDirectory: paths.localDirectory, store }, runtime.status().relanId);
      assert.equal(headAuthorized(early, roster), originKind !== 'relan' && entry === 'auto');
      assert.equal(headAuthorized(late, roster), false);
      assert.equal(headAuthorized({ ...early, updatedAt: '2026-11-02T00:00:00.000Z' }, roster), false);
      assert.deepEqual(roster.members.map(item => item.machine), [machine]);
      assert.equal(roster.legacy, false);
    }
  });
}
