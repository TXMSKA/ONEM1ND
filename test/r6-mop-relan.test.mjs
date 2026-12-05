import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { openKnownPeers } from '../engine/relan/peers.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const UV_FS_O_EXLOCK = 0x10000000;

test('Windows peer replacement validates the saved record once before its exclusive check', {
  skip: process.platform !== 'win32',
}, async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  const peers = await openKnownPeers(options);
  await peers.add({ address: '192.168.1.2' });
  const file = path.join(options.localDirectory, 'relan-peers.json');
  const { open } = fs;
  const flags = [];
  const mock = t.mock.method(fs, 'open', (name, mode, ...args) => {
    if (name === file) flags.push(mode);
    return open(name, mode, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await peers.add({ address: '192.168.1.3' }), true);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual(flags, ['r', 'r', UV_FS_O_EXLOCK]);
  assert.deepEqual((await openKnownPeers(options)).list(), peers.list());
});

test('Windows peer replacement refuses a different file at exclusive acquisition', {
  skip: process.platform !== 'win32',
}, async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  const peers = await openKnownPeers(options);
  await peers.add({ address: '192.168.1.2' });
  const file = path.join(options.localDirectory, 'relan-peers.json');
  const other = path.join(options.localDirectory, 'other-peers.json');
  await fs.copyFile(file, other);
  const { open } = fs;
  const mock = t.mock.method(fs, 'open', async (name, mode, ...args) => {
    if (name === file && mode === UV_FS_O_EXLOCK) await fs.rename(other, file);
    return open(name, mode, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(peers.add({ address: '192.168.1.3' }), { code: 'ESTALE' });
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.deepEqual((await openKnownPeers(options)).list(), [{ address: '192.168.1.2', port: 43119 }]);
});
