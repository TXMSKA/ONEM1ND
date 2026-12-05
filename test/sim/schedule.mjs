import assert from 'node:assert/strict';

export function random(seed) {
  let state = seed >>> 0;
  return n => {
    state = (state + 0x6D2B79F5) >>> 0;
    let v = Math.imul(state ^ (state >>> 15), 1 | state);
    v ^= v + Math.imul(v ^ (v >>> 7), 61 | v);
    return ((v ^ (v >>> 14)) >>> 0) % n;
  };
}

export function schedule(seed) {
  const trace = [];
  const checks = [];
  const violations = new Map();
  const pick = random(seed);
  function equal(id, actual, expected, message) {
    try { assert.deepEqual(actual, expected, message); }
    catch (error) { violations.set(id, error); }
  }
  async function step(label, run) {
    trace.push(label);
    await run();
    for (const check of checks) await check();
    if (violations.size) {
      const error = new Error([...violations].map(([id, cause]) => id + ' ' + cause.message).join('\n'));
      error.invariants = [...violations.keys()];
      throw error;
    }
  }
  return { trace, checks, equal, step, pick };
}

