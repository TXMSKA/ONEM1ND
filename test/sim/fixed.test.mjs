import './sandbox.mjs';
import assert from 'node:assert/strict';
import { registered, wanted } from './selected.mjs';

const suites = {
  'close-origin': [163], 'close-store': [170], 'close2-election': [194], 'close3-origin': [196, 250, 257],
  'close3-store': [197], 'close3-relay': [201], 'close3-election': [205],
  'sweep-sync-apply': [252, 253, 260],
};
const trees = { 'after-r4': [163], 'after-c': [194], 'after-d': [196,197,198,199,201,205] };
const baseline = trees[process.env.SIM_TREE];
for (const [file, ids] of Object.entries(suites)) {
  for (const id of ids) if (!baseline || baseline.includes(id)) wanted.add(id);
  if (ids.some(id => wanted.has(id))) await import('../' + file + '.test.mjs');
}
assert.deepEqual(registered, wanted, 'all selected historical tests were registered');
if (!baseline || baseline.includes(198)) (await import('./lock-cases.mjs')).registerCases();
if (!baseline) {
  (await import('./sync-cases.mjs')).registerCases();
  (await import('./election-cases.mjs')).registerCases();
  (await import('./policy-owner-window.mjs')).registerCases();
}

