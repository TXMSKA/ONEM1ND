import { test } from 'node:test';
import { lockCrash } from './lock-world.mjs';
import { schedule } from './schedule.mjs';

export function registerCases() {
  for (const id of [198, 199]) {
    test(id + ' a sole surviving writer completes after the lock owner crashes', t => lockCrash(t, schedule(id), id));
  }
}

