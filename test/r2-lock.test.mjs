import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRelayWakePersistence } from '../engine/relay/store.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const runNode = promisify(execFile);
const holderScript = fileURLToPath(new URL('./sim/policy-lock-holder.mjs', import.meta.url));
const store = new URL('../engine/relay/store.mjs', import.meta.url).href;
const policy = createHash('sha256').update('policy-owner-window').digest('hex');

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'relay-owner-window-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mindPath = await makeRelayMind(root);
  const options = { mindPath, hostname: 'RELAYTEST', client: 'claude' };
  const persistence = await createRelayWakePersistence(options);
  await persistence.write('policies', policy, { revision: 0 });

  function hold(mode) {
    return runNode(process.execPath, [holderScript, store, JSON.stringify(options), policy, path.join(mindPath, 'user', 'relay', '.record-locks'), mode], {
      env: { ...process.env, RELAY_LOCAL_STATE_DIR: path.join(root, 'child-local') },
      timeout: 30000, windowsHide: true,
    });
  }
  return { persistence, hold };
}

test('a child that dies after opening the shared policy lock leaves the survivor free', async t => {
  const { persistence, hold } = await fixture(t);
  await assert.rejects(hold('crash'), { code: 42 });
  assert.deepEqual(await persistence.read('policies', policy), { revision: 0 });
  await persistence.write('policies', policy, { revision: 2 });
  assert.deepEqual(await persistence.read('policies', policy), { revision: 2 });
});

test('a child paused before writing the policy lock owner excludes a competing process', async t => {
  const { persistence, hold } = await fixture(t);
  const holder = hold('pause');
  try {
    const [message] = await Promise.race([
      once(holder.child.stdout, 'data'),
      holder.then(() => assert.fail('holder completed without reaching the empty lock')),
    ]);
    assert.equal(message.toString(), 'opened\n');
    await assert.rejects(persistence.write('policies', policy, { revision: 2 }), { code: 'WAKE_STORE_BUSY' });
    assert.deepEqual(await persistence.read('policies', policy), { revision: 0 });
  } finally {
    holder.child.stdin.end();
    await holder;
  }
  assert.deepEqual(await persistence.read('policies', policy), { revision: 1 });
  await persistence.write('policies', policy, { revision: 2 });
  assert.deepEqual(await persistence.read('policies', policy), { revision: 2 });
});
