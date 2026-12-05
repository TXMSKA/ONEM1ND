import { test } from 'node:test';
import { schedule } from './schedule.mjs';
import { electionWorld } from './election-world.mjs';

export function registerCases() {
  for (const id of [211, 212]) {
    test(id + ' a live veto survives restart after ' + (id === 211 ? 'clock rollback' : 'a storage failure'), async t => {
      const s = schedule(id);
      const world = await electionWorld(t, s);
      try {
        await world.startHost();
        await world.tick(3000);
        await world.startMember();
        await world.refuse(id === 212);
        await world.stop();
        if (id === 211) await world.jump(-6000);
        await world.startMember();
        await world.tick(3000);
      } finally { await world.close(); }
    });
  }

  test('HOST the original live host remains unique when the discovery outage outlasts the veto', async t => {
    const world = await electionWorld(t, schedule(0));
    try {
      await world.startHost();
      await world.tick(3000);
      await world.startMember();
      await world.refuse(false);
      await world.tick(10001);
    } finally { await world.close(); }
  });
}

