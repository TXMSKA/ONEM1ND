import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashBytes, uuidV8 } from '../engine/service/identity.mjs';
import { bootstrapConfig } from '../engine/service/install.mjs';
import { runConfiguredService, stopService } from '../engine/service/service.mjs';
import { createRelanKey } from '../engine/relan/keys.mjs';
import { openOrigin, readHead } from '../engine/sync/origin.mjs';
import { encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport, replicate } from '../engine/sync/replicate.mjs';
import { listStaged, stageTransaction } from '../engine/sync/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

// F3b: a join's import never takes a head it cannot verify as complete. The pass fails, naming the head and its computer, and the
// import stops and is tried again only when the person asks (G5); plain replication still passes such a head over.

const AT = '2026-10-10T12:00:00.000Z';

function packed(machine, sequence) {
  const raw = Buffer.from(`${machine}:${sequence}`);
  const hash = hashBytes(raw);
  return encodePack({ machine, sequence, changes: [{ format: 'hivem1nd-change-v1', id: uuidV8(['refused', machine, sequence, hash]), machine, at: AT,
    target: { kind: 'mind', path: `user/${machine.toLowerCase()}.md` }, operation: 'put', hash, size: raw.length, baseHash: null, messageId: null,
    transactionId: null }], objects: [{ hash, raw }] });
}

// One pack and its head for `machine`, written into the folder at `directory`.
async function seed(directory, store, machine) {
  const transport = openFolderTransport({ directory, store });
  const bytes = packed(machine, 1);
  await transport.writePack(machine, 1, bytes);
  await transport.writeHead({ format: 'hivem1nd-head-v1', machine, sequence: 1, updatedAt: AT,
    packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(bytes), bytes: bytes.length }] });
}

test('F3b: replicate fails on a refused head when asked to, naming the head and its computer, and passes it over otherwise', async (t) => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const mirror = machine => openOrigin({ store: fixture.store, paths: { ...fixture.paths, origin: path.join(fixture.root, machine) }, machine });
  const local = mirror('JOINER');
  const remote = mirror('MEMBER');
  await seed(remote.paths.origin, remote.store, 'MEMBER');
  await seed(remote.paths.origin, remote.store, 'GHOST');
  const transport = openFolderTransport({ directory: remote.paths.origin, store: remote.store });
  const verifyHead = head => head.machine !== 'GHOST';
  await assert.rejects(replicate({ origin: local, transport, verifyHead, refuseUnverified: true }), (error) => {
    assert.equal(error.code, 'head_refused');
    assert.deepEqual(error.details, { machine: 'GHOST', sequence: 1 });
    assert.match(error.message, /GHOST at sequence 1/);
    return true;
  });
  assert.deepEqual(await openFolderTransport({ directory: local.paths.origin, store: local.store }).listHeads(), [], 'nothing was taken');
  assert.deepEqual(await replicate({ origin: local, transport, verifyHead }), { pushed: 0, pulled: 1, headsPushed: 0, headsPulled: 1 });
  assert.equal(await readHead(local, 'GHOST'), null);
  assert.equal((await readHead(local, 'MEMBER')).sequence, 1);
});

test('F3b: a join whose member serves a head it cannot verify stops with that error and imports once the person retries and the head is gone', async (t) => {
  const eventually = async (check, message) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail(message);
  };
  const fixtures = [await makeCoreFixture({ machine: 'REFUSE-A' }), await makeCoreFixture({ machine: 'REFUSE-B' })];
  const handles = [];
  t.after(async () => {
    await Promise.all(handles.filter(Boolean).map(handle => stopService(handle, { force: true })));
    for (const fixture of fixtures) await dispose(fixture);
  });
  await createRelanKey({ localDirectory: fixtures[0].paths.localDirectory, store: fixtures[0].store, aclRunner: fixtures[0].store.aclRunner });
  for (const fixture of fixtures) {
    await writeFile(fixture.paths.configFile, JSON.stringify(bootstrapConfig({ mindPath: fixture.paths.mind, machine: fixture.machine,
      stagingPath: fixture.paths.staging, origin: { kind: 'relan', path: path.join(fixture.root, 'mirror') } })));
  }
  await writeFile(path.join(fixtures[1].paths.localDirectory, 'network.json'), JSON.stringify({ format: 'onem1nd-network-v1', entry: 'undecided' }));
  for (const fixture of fixtures) {
    handles.push(await runConfiguredService({ platform: fixture.platform, mindPath: fixture.paths.mind, cosmicPath: fixture.paths.cosmic,
      hostname: fixture.machine, store: fixture.store, env: fixture.env, aclRunner: fixture.store.aclRunner, now: Date.now,
      userKey: randomUUID(), guardPort: 0, projects: [], clients: [], deferSync: false,
      relan: { addresses: () => ['127.0.0.1'], port: 0, allowLoopback: true, preferred: fixture.machine === 'REFUSE-A', discovery: { port: 0, targets: [] },
        timers: { initialMs: 200, announceMs: 50, hostLossMs: 3000, tickMs: 25, retryMs: 100, joinPollMs: 60 } } }));
  }
  const [member, joiner] = handles.map(handle => handle.runtime);
  await joiner.relan.addPeer(`127.0.0.1:${member.relan.status().discovery[0].port}`);
  // The member has history to hand over.
  const canonical = 'the canonical history of the network';
  const staged = await stageTransaction(member.sync, [{ target: { kind: 'mind', path: 'user/canonical.txt' }, bytes: Buffer.from(canonical) }]);
  await member.pulse.changed(staged.map(change => change.id));
  const ids = new Set(staged.map(change => change.id));
  await eventually(async () => { await member.pulse.flush(); return (await listStaged(member.sync)).every(change => !ids.has(change.id)); },
    'The member did not publish its history.');
  // And a head of a computer its roster does not name: the joining computer cannot verify it.
  await seed(member.origin.paths.origin, fixtures[0].store, 'GHOST');
  const listener = member.relan.status().listeners[0];
  await joiner.relan.requestJoin({ host: `${listener.address}:${listener.port}` });
  await eventually(() => member.relan.status().enrollments.length === 1, 'The member did not show the request.');
  const [pending] = member.relan.status().enrollments;
  await member.relan.approveEnrollment({ id: pending.id, binding: pending.binding });
  await eventually(() => joiner.relan.status().lastError?.code === 'head_refused', 'The import did not report the refused head.');
  assert.match(joiner.relan.status().lastError.message, /GHOST at sequence 1/);
  // G5: the import stops at once and records the refusal on the join, for the screen's failed state; nothing is published.
  await eventually(() => joiner.relan.status().join?.error?.code === 'head_refused', 'The join did not record the refused head.');
  const held = joiner.relan.status();
  assert.equal(held.join.phase, 'importing');
  assert.equal(held.publishing, false);
  assert.equal(held.lastError?.code, 'head_refused');
  assert.equal(await readHead(joiner.origin, 'GHOST'), null);
  assert.equal(await readHead(member.origin, 'REFUSE-B'), null);
  assert.equal(await readFile(path.join(fixtures[1].paths.mind, 'user', 'canonical.txt'), 'utf8').catch(() => null), null);
  // The member stops serving that head (it is moved aside, nothing is deleted). The import does not try again by itself.
  const ghostHead = path.join(member.origin.paths.origin, 'machines', 'GHOST', 'head.json');
  await rename(ghostHead, `${ghostHead}.set-aside`);
  await new Promise(resolve => setTimeout(resolve, 1000));
  assert.equal(joiner.relan.status().join.phase, 'importing');
  assert.equal(joiner.relan.status().join.error?.code, 'head_refused');
  assert.equal(await readFile(path.join(fixtures[1].paths.mind, 'user', 'canonical.txt'), 'utf8').catch(() => null), null);
  // Retry: the same import starts again with no new request, brings the history and completes.
  await joiner.relan.requestJoin({});
  await eventually(() => joiner.relan.status().join?.phase === 'complete', 'The import did not complete after the retry.');
  assert.equal(await readFile(path.join(fixtures[1].paths.mind, 'user', 'canonical.txt'), 'utf8'), canonical);
  assert.equal(joiner.relan.status().lastError, null);
});
