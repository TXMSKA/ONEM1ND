import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { createRelanKey, writePrivateJson } from '../engine/relan/keys.mjs';
import { openKnownPeers } from '../engine/relan/peers.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, nextRoster, signerOf } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { canonicalJson } from '../engine/service/identity.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const windows = { skip: process.platform !== 'win32' };
const filename = kind => `relan-${kind}.json`;

// Match the write-order tests' filesystem seam. Capture write attempts by name only.
async function withReadFault(file, { code, fails = () => true, duringRead = false }, run) {
  const { open, unlink, rename } = fs;
  let attempts = 0;
  const writes = [];
  const fail = () => { throw Object.assign(new Error('injected read failure'), { code }); };
  fs.open = async (name, flags, ...args) => {
    const reading = flags === 'r' || typeof flags === 'number';
    if (!reading) writes.push(path.basename(name));
    if (name === file && reading && fails(++attempts)) {
      if (!duringRead) fail();
      const handle = await open(name, flags, ...args);
      handle.readFile = fail;
      return handle;
    }
    return open(name, flags, ...args);
  };
  fs.rename = (a, b) => { writes.push(path.basename(b)); return rename(a, b); };
  fs.unlink = name => { writes.push(path.basename(name)); return unlink(name); };
  syncBuiltinESMExports();
  try { await run(); } finally { Object.assign(fs, { open, unlink, rename }); syncBuiltinESMExports(); }
  return { attempts, writes };
}

async function fixture(t, kind, contents = 'saved') {
  const f = await makeCoreFixture({ machine: 'HOST' });
  const { localDirectory } = f.paths;
  const options = { localDirectory, store: f.store };
  const origin = openOrigin({ ...options, paths: { ...f.paths, origin: path.join(f.root, 'mirror') }, machine: 'HOST' });
  let runtime;
  t.after(async () => { try { await runtime?.close(); } finally { await dispose(f); } });
  const { relanId } = await createRelanKey(options);
  const id = await openMemberIdentity(options);
  const first = createRoster({ relanId, machine: 'HOST', identity: id, legacy: false });
  const proposer = signerOf(randomBytes(32));
  const member = machine => ({ machine, key: randomBytes(32).toString('base64url'), sign: proposer.public });
  const out = { ...member('OUT'), sign: signerOf(randomBytes(32)).public };
  const base = nextRoster(first, { members: [...first.members, member('PEER'), out] }, { public: id.signPublic, sign: id.sign });
  const taken = nextRoster(base, { host: 'PEER', hostKey: proposer.public, takeover: { from: 'HOST', base: base.version } }, proposer);
  const at = f.clock.now;
  const removed = { ...out, sequence: 0, rotation: 1, at: new Date(at).toISOString() };
  const offer = nextRoster(taken, { members: taken.members.filter(m => m.machine !== 'OUT'), removed: [removed] }, proposer);
  const sign = fields => id.sign(Buffer.from(canonicalJson(fields)));
  const journal = (format, entry) => ({ format, entries: [entry], signature: sign([format, 'HOST', [entry]]) });
  const format = 'onem1nd-relan-sighting-v3';
  const names = [{ ...removed, base: base.version }];
  const sighting = { format, offers: [{ offer, state: 'expired', at, names }], heads: [], at,
    signature: sign([format, 'HOST', [[offer.signature, 'expired', at, names]], [], at]) };
  const heldKey = randomBytes(32);
  const records = {
    roster: base,
    sighting,
    rejected: journal('onem1nd-relan-rejected-v2', { genesis: base.genesis, host: 'PEER', version: offer.version, signature: offer.signature }),
    late: journal('onem1nd-relan-late-v1', { genesis: base.genesis, proposer: 'PEER', signatures: [offer.signature], version: offer.version,
      names: ['OUT'], late: true, firstAt: at, appliedAt: at }),
    hold: { format: 'onem1nd-relan-hold-v1', relanId, keyId: 'fixture-hold', key: heldKey.toString('base64url') },
  };
  const save = (k, value) => writePrivateJson(options, filename(k), value);
  if (kind !== 'roster') await save('roster', base);
  if (kind === 'hold') await save('sighting', sighting);
  // A legacy sighting gets its state from the signed rejection on restore.
  if (kind === 'rejected') await save('sighting', { offer });
  const file = path.join(localDirectory, filename(kind));
  if (contents === 'malformed') await fs.writeFile(file, '{', { mode: 0o600 });
  else if (contents !== 'absent') {
    let value = records[kind];
    if (contents === 'format') value = { format: 'unknown' };
    if (contents === 'signature') value = { ...value, signature: 'invalid' };
    if (contents === 'foreign') value = createRoster({ relanId: 'foreign', machine: 'HOST', identity: id, legacy: false });
    await save(kind, value);
  }
  async function start() {
    runtime = await createRelan({ origin, interfaces: [], now: () => at });
    return runtime;
  }
  function check(saved) {
    const { roster, hostChanges } = runtime.status();
    if (kind === 'roster') assert.deepEqual(roster?.members ?? [], saved ? ['HOST', 'PEER', 'OUT'] : []);
    if (kind === 'hold') {
      const active = runtime.encryption().keyId;
      assert.equal(active === 'fixture-hold', saved);
      assert.equal(runtime.keyProvider(active)?.equals(heldKey), saved);
    }
    if (kind === 'rejected') assert.deepEqual(hostChanges.map(c => [c.state, c.out]), [[saved ? 'rejected' : 'pending', ['OUT']]]);
    if (kind === 'sighting' || kind === 'late') {
      const state = kind === 'late' ? 'late' : 'expired';
      const expected = saved ? [[state, ['OUT']]] : kind === 'sighting' && contents === 'signature' ? [['pending', ['OUT']]] : [];
      assert.deepEqual(hostChanges.map(c => [c.state, c.out]), expected);
    }
  }
  return { file, start, check };
}

for (const kind of ['roster', 'hold', 'sighting', 'rejected', 'late']) {
  test(`${kind} restores saved state after one Windows read lock`, windows, async t => {
    const h = await fixture(t, kind);
    const result = await withReadFault(h.file, { code: 'EBUSY', fails: n => n === 1 }, () => h.start());
    h.check(true);
    assert.ok(result.attempts >= 2);
  });

  for (const code of ['EBUSY', 'EIO']) {
    test(`${kind} fails closed on ${code} and can start again`, async t => {
      const h = await fixture(t, kind);
      const result = await withReadFault(h.file, { code, duringRead: code === 'EIO' },
        () => assert.rejects(h.start(), { code }));
      assert.equal(result.attempts, 4);
      assert.deepEqual(result.writes, []);
      await h.start();
      h.check(true);
    });
  }

  const invalid = ['absent', 'malformed', 'format'];
  if (kind !== 'hold') invalid.push('signature');
  if (kind === 'roster') invalid.push('foreign');
  for (const contents of invalid) {
    test(`${kind} retains its startup behavior for ${contents} contents`, async t => {
      const h = await fixture(t, kind, contents);
      await h.start();
      h.check(false);
    });
  }
}

test('an unreadable journal prevents creation of a missing member identity', async t => {
  const h = await fixture(t, 'late');
  const memberFile = path.join(path.dirname(h.file), filename('member'));
  await fs.unlink(memberFile);
  const { writes } = await withReadFault(h.file, { code: 'EIO' }, () => assert.rejects(h.start(), { code: 'EIO' }));
  assert.deepEqual(writes, []);
  await assert.rejects(fs.stat(memberFile), { code: 'ENOENT' });
});

for (const code of ['EPERM', 'EACCES']) {
  test(`a Windows ${code} during the read can recover on the fourth attempt`, windows, async t => {
    const h = await fixture(t, 'late');
    const { attempts } = await withReadFault(h.file, { code, duringRead: true, fails: n => n <= 3 }, () => h.start());
    assert.equal(attempts, 4);
    h.check(true);
  });
}

for (const [phase, failedRead] of [['update', 1], ['replacement readability check', 2], ['peer validation before rename', 3]]) {
  test(`peer addition retries a brief lock during the ${phase}`, windows, async t => {
    const f = await makeCoreFixture();
    t.after(() => dispose(f));
    const options = { localDirectory: f.paths.localDirectory, store: f.store };
    const peers = await openKnownPeers(options);
    await peers.add({ address: '192.168.1.2' });
    const file = path.join(options.localDirectory, filename('peers'));
    const result = await withReadFault(file, { code: 'EBUSY', fails: n => n === failedRead },
      async () => assert.equal(await peers.add({ address: '192.168.1.3' }), true));
    assert.equal(result.attempts, 4);
    assert.deepEqual((await openKnownPeers(options)).list().map(p => p.address), ['192.168.1.2', '192.168.1.3']);
  });
}
