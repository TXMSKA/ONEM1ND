import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createRelayWakePersistence } from '../../engine/relay/store.mjs';
import { makeRelayMind } from '../relay-test-fixture.mjs';
import { schedule } from './schedule.mjs';

const holderScript = fileURLToPath(new URL('./policy-lock-holder.mjs', import.meta.url));
const store = new URL('../../engine/relay/store.mjs', import.meta.url).href;

async function policyOwnerWindow(s, root, options, competitor, dies) {
  const key = createHash('sha256').update(dies ? 'dead' : 'alive').digest('hex');
  await competitor.write('policies', key, { revision: 0 });
  const directory = path.join(options.mindPath, 'user', 'relay', '.record-locks');
  const holder = spawn(process.execPath, [holderScript, store, JSON.stringify(options), key, directory, 'pause'], {
    env: { ...process.env, RELAY_LOCAL_STATE_DIR: path.join(root, 'holder-local') },
    stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true,
  });
  const exited = once(holder, 'exit');
  const lines = createInterface({ input: holder.stdout });
  async function tryWrite() {
    try { await competitor.write('policies', key, { revision: 2 }); return 'acquired'; }
    catch (error) { if (error.code === 'WAKE_STORE_BUSY') return error.code; throw error; }
  }
  try {
    await s.step('holder.open before owner write', async () => {
      const result = await Promise.race([once(lines, 'line'), exited]);
      assert.equal(result[0], 'opened', 'holder must reach the exclusive open');
    });
    if (dies) {
      await s.step('holder.dies', async () => {
        holder.kill('SIGKILL');
        assert.deepEqual(await exited, [null, 'SIGKILL']);
      });
    } else {
      await s.step('competitor.attempt while holder paused', async () => {
        s.equal('LOCK', await tryWrite(), 'WAKE_STORE_BUSY', 'live holder must exclude its competitor');
        s.equal('LOCK', await competitor.read('policies', key), { revision: 0 }, 'policy must stay unchanged while paused');
      });
      await s.step('holder.resumes', async () => {
        holder.stdin.end();
        assert.deepEqual(await exited, [0, null]);
        s.equal('LOCK', await competitor.read('policies', key), { revision: 1 }, 'holder must publish its revision');
      });
    }
    await s.step('competitor.retry after holder exits', async () => {
      s.equal('LOCK', await tryWrite(), 'acquired', 'surviving policy writer must acquire');
    });
    await s.step('observe surviving revision', async () => {
      s.equal('LOCK', await competitor.read('policies', key), { revision: 2 }, 'survivor must publish its revision');
    });
  } finally {
    lines.close();
    if (holder.exitCode === null && holder.signalCode === null) holder.kill('SIGKILL');
    await exited;
  }
}

export function registerCases() {
  test('R2-LOCK policyOwnerWindow excludes a live holder\'s competitor and recovers after its death', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'policy-owner-window-'));
    try {
      const options = { mindPath: await makeRelayMind(root), hostname: 'RELAYTEST', client: 'claude' };
      const competitor = await createRelayWakePersistence(options);
      const s = schedule(0);
      for (const dies of [false, true]) await policyOwnerWindow(s, root, options, competitor, dies);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}
