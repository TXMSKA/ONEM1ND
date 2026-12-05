// B16, the L10 crash (QA 4f .tmp/qa4f/lease-legacy.test.mjs:177, QA 4h C1): a wall clock that steps back while a stayer probes a
// member, with no host up, left the election with no candidate and threw inside the runtime's timer (engine/relan/runtime.mjs elect).
// The worker runs in a child process, so that throw would end it the way it ends the service.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import test from 'node:test';

function run() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [new URL('./relan-clock-step-worker.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=512' } });
    let out = '', err = '';
    child.stdout.on('data', value => { out += value; }); child.stderr.on('data', value => { err += value; });
    const timer = setTimeout(() => child.kill(), 60000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

test('a wall clock that steps back during a probe, with no host up, never ends the runtime in its election', { timeout: 90000 }, async () => {
  const { code, out, err } = await run();
  const lines = out.trim().split('\n').filter(line => line.startsWith('CLOCK'));
  const alive = lines.find(line => line.includes('ALIVE')) ?? '';
  assert.equal(code, 0, `the stayer's process ended: ${lines.join(' | ')} ${err.split('\n').filter(line => /Error|runtime\.mjs/.test(line)).slice(0, 3).join(' | ')}`);
  assert.match(alive, /steps=[1-9]/, 'the member answered while the clock stepped back');
  assert.match(alive, /offset_ms=-[1-9]/);
});
