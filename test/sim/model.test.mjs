import './sandbox.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { schedule } from './schedule.mjs';
const { runSeed } = await import('./runs.mjs');

const start = Number(process.env.SIM_SEED ?? 1);
const count = process.env.SIM_SEED !== undefined ? 1 : Number(process.env.SIM_COUNT ?? 12);
assert.ok(Number.isSafeInteger(start) && start >= 0 && start <= 0xffffffff);
assert.ok(Number.isSafeInteger(count) && count > 0 && start + count <= 0x100000000);
for (let seed = start; seed < start + count; seed++) {
  test('schedule ' + seed, async t => {
    const s = schedule(seed);
    try { await runSeed(t, s); }
    catch (error) {
      t.diagnostic(JSON.stringify({ seed, failures: error.invariants ?? ['HARNESS'], schedule: s.trace }));
      throw error;
    }
    t.diagnostic(JSON.stringify({ seed, steps: s.trace.length }));
  });
}

