import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeRelayMind } from '../relay-test-fixture.mjs';
import { createRelay } from '../../engine/relay/store.mjs';
import { createRelayWakeController } from '../../engine/relay/wake.mjs';

async function record(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function relayWorld(s) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-'));
  const mindPath = await makeRelayMind(root);
  const options = { mindPath, hostname: 'RELAYTEST', client: 'claude' };
  const relay = await createRelay(options);
  const registration = await relay.register({ unit: 'overseer', nativeSessionId: 'session' });
  const binding = { unit: 'overseer', unitId: registration.unitId, machine: options.hostname,
    nativeSessionId: 'session', client: options.client };
  const sessions = path.join(mindPath, 'user', 'relay', 'sessions');
  const filename = registration.registrationId + '.json';
  const live = path.join(sessions, filename);
  const retired = path.join(sessions, 'retired', filename);
  let expected = await record(live), retiredRevision = null;
  let consent = false, time = Date.UTC(2026, 9, 10, 12), writes = 0;
  const clock = { now: () => time, sleep: () => { throw Error('unexpected worker sleep'); } };
  async function controller(peer) {
    const prior = process.env.RELAY_LOCAL_STATE_DIR;
    try {
      process.env.RELAY_LOCAL_STATE_DIR = path.join(root, peer);
      return await createRelayWakeController({ mindPath, hostname: options.hostname, clock,
        sink: () => { throw Error('unexpected wake dispatch'); } });
    } finally { process.env.RELAY_LOCAL_STATE_DIR = prior; }
  }
  let first = await controller('first'), second = await controller('second');
  s.checks.push(async () => {
    s.equal('RET', await record(live), expected, 'active registration revision');
    s.equal('RET', await record(retired), retiredRevision, 'retired registration revision');
    s.equal('WAKE', (await second.status(binding)).enabled, consent, 'last explicit consent');
  });
  return {
    enable: () => s.step('enable', async () => { await first.enable(binding); consent = true; }),
    disable: () => s.step('disable', async () => { await second.disable(binding); consent = false; }),
    activity: () => s.step('activity', async () => {
      try { await first.observeActivity(binding, { activity: 'idle' }); }
      catch (error) { if (consent || error.code !== 'WAKE_NOT_ENABLED') throw error; }
    }),
    restart: () => s.step('controller.restart', async () => { first = await controller('first'); second = await controller('second'); }),
    clock: delta => s.step('wall' + delta, async () => { time += delta; }),
    retire: renewed => s.step('register newer session', async () => {
      const old = '2000-01-01T00:00:00.000Z';
      await s.step('restore old registration', async () => {
        expected = { ...expected, registeredAt: old, activityObservedAt: old };
        await fs.writeFile(live, JSON.stringify(expected));
      });
      let inspected = false;
      const newcomer = await createRelay({ ...options, sessionLive: async () => {
        inspected = true;
        if (renewed) await s.step('renew before retirement', async () => {
          expected = { ...expected, activityObservedAt: '2099-01-01T00:00:00.000Z' };
          await fs.writeFile(live, JSON.stringify(expected));
        });
        return false;
      } });
      await newcomer.register({ unit: 'overseer', nativeSessionId: 'new-' + ++writes });
      s.equal('RET', inspected, true, 'retirement inspected old registration');
      if (!renewed) { retiredRevision = expected; expected = null; }
    }),
    close: () => fs.rm(root, { recursive: true, force: true }),
  };
}

