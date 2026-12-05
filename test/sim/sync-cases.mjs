import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { makeCoreFixture, dispose } from '../core-fixture.mjs';
import { observeLocalChange, openSync } from '../../engine/sync/store.mjs';
import { openOrigin, readOriginPack } from '../../engine/sync/origin.mjs';
import { createPulse } from '../../engine/sync/pulse.mjs';
import { openLedger } from '../../engine/sync/limits.mjs';
import { applyPack } from '../../engine/sync/apply.mjs';
import { decodePack } from '../../engine/sync/pack.mjs';
import { syncWorld } from './sync-world.mjs';
import { schedule } from './schedule.mjs';

export function registerCases() {
  test('207 a put and delete in one pulse leave the receiver file absent', async t => {
    const writer = await makeCoreFixture({ machine: 'WRITER' });
    const reader = await makeCoreFixture({ machine: 'READER' });
    t.after(async () => { await dispose(reader); await dispose(writer); });
    const open = f => openSync({ store: f.store, paths: f.paths, now: () => f.clock.now });
    const sync = open(writer);
    const origin = openOrigin({ ...sync, paths: { ...sync.paths, origin: path.join(writer.root, 'origin') } });
    const pulse = createPulse({ sync, origin, ledger: openLedger(sync), now: sync.now,
      setTimeout: () => null, clearTimeout() {} });
    try {
      const target = { kind: 'mind', path: 'user/note.txt' };
      const put = await observeLocalChange(sync, target, { bytes: Buffer.from('draft') });
      writer.clock.now += 1000;
      const del = await observeLocalChange(sync, target, { deleted: true });
      await pulse.changed([put.change.id, del.change.id]);
      assert.equal((await pulse.flush()).published, true);
      const pack = await readOriginPack(origin, sync.machine, 1);
      assert.deepEqual(decodePack(pack).changes.map(c => c.operation), ['put', 'delete']);
      assert.equal((await applyPack(open(reader), pack)).status, 'applied');
      await assert.rejects(readFile(path.join(reader.paths.mind, target.path)), { code: 'ENOENT' });
    } finally { await pulse.close().done; }
  });

  for (const [id, title] of [[214, 'restored staging row'], [215, 'save during delete retry']]) {
    test(id + ' preserves the final revision after ' + title, async () => {
      const s = schedule(id);
      const w = await syncWorld(s);
      try {
        if (id === 215) await w.restore('old');
        await w.edit(id === 215);
        await w.prepare();
        await w.publish(1);
        if (id === 214) await w.ack(1, true);
        else await w.receive(1, id === 215 ? 'busy' : '');
      } finally { await w.close(); }
    });
  }

  test('REC direct import can finish a receipt interrupted after the receive head', async () => {
    const w = await syncWorld(schedule(0));
    try {
      await w.edit();
      await w.prepare();
      await w.publish(1);
      await w.receive(1, 'receipt-cut');
      await w.restart('B');
      await w.recover();
      await w.receive(1);
    } finally { await w.close(); }
  });
}

