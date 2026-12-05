import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { makeRelayMind } from '../relay-test-fixture.mjs';
import { createRelay, createRelayWakePersistence } from '../../engine/relay/store.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

export async function lockCrash(t, s, id) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lock-'));
  const mindPath = await makeRelayMind(root);
  const options = { mindPath, hostname: 'RELAYTEST', client: 'claude' };
  const nativeSessionId = 'interrupted';
  const policy = hash('policy');
  const token = id === 198
    ? 'registration:' + JSON.stringify([options.hostname, options.client, nativeSessionId])
    : 'record-policies-' + policy;
  const file = path.join(mindPath, 'user', 'relay', '.record-locks', hash(token) + '.json');
  const registration = async () => (await createRelay(options)).register({ unit: 'overseer', nativeSessionId });
  const write = async value => (await createRelayWakePersistence(options)).write('policies', policy, value);
  const open = fs.open;
  let image;
  const origin = t.mock.method(os, 'hostname', () => 'SIM-FIRST');
  const observer = t.mock.method(fs, 'open', async (name, flags, ...rest) => {
    const handle = await open(name, flags, ...rest);
    if (name === file && flags === 'wx') {
      if (id === 198) image = await fs.readFile(file);
      else {
        const close = handle.close.bind(handle);
        handle.close = async () => { await close(); image = await fs.readFile(file); };
      }
    }
    return handle;
  });
  const link = fs.link;
  const linked = t.mock.method(fs, 'link', async (source, dest) => {
    await link(source, dest);
    if (dest === file && id === 199) image = await fs.readFile(file);
  });
  syncBuiltinESMExports();
  try {
    await s.step(id === 198 ? 'record exclusive open' : 'record foreign owner', async () => {
      if (id === 198) await registration();
      else await write({ revision: 1 });
    });
  } finally {
    linked.mock.restore();
    observer.mock.restore();
    origin.mock.restore();
    syncBuiltinESMExports();
  }
  // A crash cuts the history at exclusive creation (198) or durable owner publication (199).
  // Reinstall just those bytes in a fresh mind, before the protected operation happened.
  if (image) {
    if (id === 198) assert.equal(image.length, 0);
    else assert.equal(JSON.parse(image).machine, 'SIM-FIRST');
  }
  const fresh = await makeRelayMind(path.join(root, 'restart'));
  const lock = path.join(fresh, path.relative(mindPath, file));
  await fs.mkdir(path.dirname(lock), { recursive: true });
  await s.step('restore crash image', async () => { if (image) await fs.writeFile(lock, image); });
  const restarted = { ...options, mindPath: fresh };
  await s.step('survivor.retry', async () => {
    try {
      if (id === 198) {
        assert.ok((await (await createRelay(restarted)).register({ unit: 'overseer', nativeSessionId })).registrationId);
      } else {
        const survivor = await createRelayWakePersistence(restarted);
        await survivor.write('policies', policy, { revision: 2 });
        assert.deepEqual(await survivor.read('policies', policy), { revision: 2 });
      }
    } catch (error) {
      if (error.code !== 'WAKE_STORE_BUSY') throw error;
      s.equal('LOCK', error.code, 'acquired', 'sole surviving writer exhausted its lock retries');
    }
  });
}

