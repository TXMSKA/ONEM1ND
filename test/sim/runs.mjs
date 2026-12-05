import { syncWorld } from './sync-world.mjs';
import { electionWorld } from './election-world.mjs';
import { relayWorld } from './relay-world.mjs';
import { lockCrash } from './lock-world.mjs';

async function election(t, s) {
  const w = await electionWorld(t, s);
  try {
    await w.startHost();
    await w.tick(3000 + s.pick(500));
    await w.startMember();
    const loseWrite = s.pick(4) === 0;
    await w.refuse(loseWrite);
    for (let i = s.pick(4); i > 0; i--) await w.tick(1 + s.pick(300));
    await w.stop();
    if (s.pick(2)) await w.jump(-1000 - s.pick(5000));
    else if (s.pick(2)) await w.jump(s.pick(300));
    await w.startMember();
    if (s.pick(3) === 0) await w.refuse(false);
    await w.tick(3000);
    if (s.pick(3) === 0) await w.tick(10001);
  } finally { await w.close(); }
}

async function store(t, s) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 10, 23, 12) });
  const w = await relayWorld(s);
  try {
    // The two controller owners independently see the same shared policy.
    const steps = 5 + s.pick(5);
    for (let i = 0; i < steps; i++) {
      const action = [w.enable, w.disable, w.activity, w.restart,
        () => w.clock((s.pick(2) ? 1 : -1) * (1 + s.pick(1000)))][s.pick(5)];
      await action();
    }
    await w.disable();
    await w.retire(Boolean(s.pick(2)));
  } finally { await w.close(); }
}

// Choose among enabled operations. Preparation freezes the sent revisions. A delayed
// acknowledgement can race new edits, and an old message can arrive several times.
async function exchange(w, s) {
  let queued = 0, prepared = 0, sent = 0, applied = 0, serial = 0, deleted = false;
  const outstanding = [];
  async function put() { await w.edit(); queued++; serial++; deleted = false; }
  async function del() { await w.edit(true); queued++; deleted = true; }
  async function prepare() { await w.prepare(); queued = 0; prepared++; }
  async function publish() {
    const n = sent + 1;
    if (s.pick(3) === 0) {
      await w.publish(n, s.pick(2) ? 'before-head' : 'after-head');
      await w.restart('A');
    }
    await w.publish(n); sent++; outstanding.push(n);
  }
  async function receive(n) { await w.receive(n); if (n === applied + 1) applied++; }
  const steps = 10 + s.pick(14);
  for (let i = 0; i < steps; i++) {
    const actions = [put, () => w.restart(s.pick(2) ? 'A' : 'B'),
      () => w.jump((s.pick(2) ? 1 : -1) * (s.pick(300) + 1))];
    if (serial && !deleted) actions.push(del);
    if (queued) actions.push(prepare, prepare);
    if (prepared > sent) actions.push(publish, publish);
    if (sent) actions.push(() => receive(1 + s.pick(sent)));
    if (outstanding.length) actions.push(() => w.ack(outstanding.splice(s.pick(outstanding.length), 1)[0]));
    await actions[s.pick(actions.length)]();
  }
  if (!serial) await put();
  if (queued) await prepare();
  while (sent < prepared) await publish();
  if (sent > 1) await receive(sent);
  for (let n = applied + 1; n <= sent; n++) await receive(n);
  for (const n of outstanding.reverse()) await w.ack(n);
  await receive(sent);
}

export async function runSeed(t, s) {
  const kind = s.pick(12);
  if (kind === 0 || kind === 1) return election(t, s);
  if (kind === 2) {
    if (s.pick(4) === 0) return lockCrash(t, s, s.pick(2) ? 198 : 199);
    return store(t, s);
  }
  const w = await syncWorld(s);
  try {
    if (kind === 11) return await interleave(t, s, w);
    if (kind >= 6) return await exchange(w, s);
    // Bias a subset toward interrupted critical sections which random delivery alone rarely reaches.
    const isDelete = kind === 3;
    if (isDelete) await w.restore('base');
    await w.edit(isDelete);
    await w.prepare();
    if (s.pick(2)) {
      await w.publish(1, s.pick(2) ? 'before-head' : 'after-head');
      await w.restart('A');
    }
    await w.publish(1);
    if (s.pick(2)) await w.restart('B');
    if (isDelete && s.pick(2)) {
      await w.receive(1, 'crash');
      await w.restart('B');
      await w.restore('editor save after crash');
      await w.recover();
      await w.receive(1);
      await w.receive(1);
    } else if (isDelete) await w.receive(1, 'busy');
    else if (kind === 4) await w.ack(1, true);
    else if (s.pick(3) === 0) {
      await w.receive(1, 'receipt-cut');
      await w.restart('B');
      await w.receive(1);
    } else {
      await w.receive(1);
      await w.mark();
      if (s.pick(2)) await w.restart('B');
      await w.settle();
      await w.receive(1);
    }
  } finally { await w.close(); }
}

// A publication can be in flight while a member restarts and a controller updates
// consent. The common scheduler runs every active observer at each boundary.
async function interleave(t, s, sync) {
  const votes = await electionWorld(t, s);
  const wake = await relayWorld(s);
  try {
    const lanes = [
      [() => sync.edit(), () => sync.prepare(), () => sync.publish(1, 'before-head'),
        () => sync.restart('A'), () => sync.publish(1), () => sync.receive(1), () => sync.ack(1)],
      [votes.startHost, () => votes.tick(3000), votes.startMember, () => votes.refuse(false),
        votes.stop, () => votes.jump(s.pick(2) ? -4000 : 200), votes.startMember, () => votes.tick(3000)],
      [wake.enable, wake.activity, wake.disable, wake.restart, wake.activity],
    ];
    while (lanes.length) {
      const index = s.pick(lanes.length);
      await lanes[index].shift()();
      if (!lanes[index].length) lanes.splice(index, 1);
    }
  } finally { await votes.close(); await wake.close(); }
}

