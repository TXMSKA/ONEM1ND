import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { beginEnrollment, newDestinationId } from '../engine/relan/enrollment.mjs';
import { openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, writePrivateJson } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, nextRoster, saveRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { request } from '../engine/service/client.mjs';
import { composeCore } from '../engine/service/service.mjs';
import { openOrigin } from '../engine/sync/origin.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const network = { allowLoopback: true, addresses: ['127.0.0.1'], port: 0,
  discovery: { port: 0, targets: [], broadcast: false } };

async function hostFixture(t, desktop = false) {
  const fixture = await makeCoreFixture({ machine: 'HOST' });
  const { store, paths } = fixture;
  const options = { localDirectory: paths.localDirectory, store };
  const material = await createRelanKey(options);
  const identities = {};
  const members = [];
  let runtime, core, caller;
  t.after(async () => { await core?.http.close(); await runtime?.close(); await dispose(fixture); });
  for (const name of ['HOST', 'A', 'B', 'ONE', 'TWO']) {
    const id = await openMemberIdentity({ store, localDirectory: name === 'HOST' ? paths.localDirectory : path.join(fixture.root, name) });
    identities[name] = id;
    members.push({ machine: name, key: id.public, sign: id.signPublic });
  }
  const signer = name => ({ public: identities[name].signPublic, sign: identities[name].sign });
  const first = createRoster({ relanId: material.relanId, machine: 'HOST', identity: identities.HOST, legacy: false });
  const base = nextRoster(first, { members }, signer('HOST'));
  await saveRoster(options, base);
  const origin = openOrigin({ store, paths: { ...paths, origin: path.join(fixture.root, 'mirror') }, machine: 'HOST' });
  async function restart() {
    await runtime?.close();
    runtime = await createRelan({ ...network, origin, machine: 'HOST' });
    await runtime.host();
  }
  if (desktop) {
    core = await composeCore({ store, paths: origin.paths, originKind: 'relan', projects: [], clients: [], relan: network });
    runtime = core.runtime.relan;
    await runtime.host();
    caller = { origin: new URL(`http://127.0.0.1:${core.http.port}`), token: core.bootstrap.secret };
    const login = await request(caller, { path: '/api/v1/auth/local', body: { embedded: false, hostOrigin: null, look: null, language: null } });
    assert.equal(login.status, 201);
    caller.token = login.json.data.token;
  } else await restart();
  return { options, identities, restart, get runtime() { return runtime; },
    act: body => request(caller, { path: '/api/v1/relan', body, headers: { 'idempotency-key': randomUUID() } }),
    offer(name, target) {
      const taken = nextRoster(base, { host: name, hostKey: identities[name].signPublic,
        takeover: { from: 'HOST', base: base.version } }, signer(name));
      return nextRoster(taken, { members: members.filter(item => item.machine !== target),
        removed: [{ ...members.find(item => item.machine === target), sequence: 0, rotation: 1, at: new Date().toISOString() }] }, signer(name));
    },
    async post(offer) {
      const transport = openRelanTransport({ ...runtime.status().listeners[0], key: (await loadRelanKey(options)).key });
      try { return (await transport.offerRoster(offer)).outcome; } finally { transport.close(); }
    },
    read: name => fs.readFile(path.join(paths.localDirectory, name), 'utf8'),
  };
}

// Restrict the injected failure to the final rename of this fixture's one destination.
async function intercept(file, operation, run) {
  const rename = fs.rename;
  let attempts = 0;
  fs.rename = (source, dest) => dest === file ? operation(() => rename(source, dest), ++attempts) : rename(source, dest);
  syncBuiltinESMExports();
  try { await run(); } finally { fs.rename = rename; syncBuiltinESMExports(); }
  return attempts;
}

function block(h, file, run, code = 'EPERM') {
  return intercept(path.join(h.options.localDirectory, file), () => { throw Object.assign(new Error('reader busy'), { code }); }, run);
}

test('a failed sighting keeps the previous sighting and saves the replay', async t => {
  const h = await hostFixture(t);
  const file = 'relan-sighting.json';
  const first = h.offer('A', 'ONE'), second = h.offer('B', 'TWO');
  assert.equal(await h.post(first), 'offer');
  const disk = await h.read(file);
  const changes = h.runtime.status().hostChanges;
  const attempts = await block(h, file, () => assert.rejects(h.post(second)));
  assert.deepEqual(h.runtime.status().hostChanges, changes);
  assert.equal(await h.read(file), disk);
  assert.equal(await h.post(second), 'offer');
  assert.deepEqual(JSON.parse(await h.read(file)).offers.map(item => item.offer.signature), [first.signature, second.signature]);
  assert.equal(attempts, 4);
});

test('a failed rejection leaves the offer pending and the repeated rejection is saved', async t => {
  const h = await hostFixture(t);
  const file = 'relan-rejected.json';
  const first = h.offer('A', 'ONE'), second = h.offer('B', 'TWO');
  await h.post(first);
  await h.runtime.rejectHost('A');
  await h.post(second);
  const disk = await h.read(file);
  const attempts = await block(h, file, () => assert.rejects(h.runtime.rejectHost('B'), { code: 'EPERM' }));
  assert.equal(await h.read(file), disk);
  assert.equal(await h.post(second), 'offer', 'the failed rejection is absent from memory');
  await h.runtime.rejectHost('B');
  assert.deepEqual(JSON.parse(await h.read(file)).entries.map(item => item.signature), [first.signature, second.signature]);
  assert.equal(attempts, 4);
});

test('restart reconciles a committed rejection with a pending sighting', async t => {
  const h = await hostFixture(t);
  const file = 'relan-sighting.json';
  const offer = h.offer('A', 'ONE');
  assert.equal(await h.post(offer), 'offer');
  const [pending] = h.runtime.status().hostChanges;
  const attempts = await block(h, file, () => assert.rejects(h.runtime.rejectHost('A'), { code: 'EPERM' }));
  assert.equal(attempts, 4);
  assert.deepEqual(JSON.parse(await h.read('relan-rejected.json')).entries.map(item => item.signature), [offer.signature]);
  assert.deepEqual(JSON.parse(await h.read(file)).offers.map(item => item.state), ['pending']);

  await h.restart();
  const { takeover, hostChanges } = h.runtime.status();
  assert.equal(takeover, null);
  assert.deepEqual(hostChanges, [{ ...pending, state: 'rejected' }]);

  assert.equal(await h.post(h.offer('B', 'TWO')), 'offer');
  assert.deepEqual(JSON.parse(await h.read(file)).offers.map(item => [item.offer.host, item.state]), [['A', 'rejected'], ['B', 'pending']]);
});

test('a failed pending late record leaves no put-out in memory and its replay waits for the key', async t => {
  const h = await hostFixture(t);
  const offer = h.offer('A', 'ONE');
  await h.runtime.putOut('A');
  const before = h.runtime.status();
  const disk = await h.read('relan-roster.json');
  const attempts = await block(h, 'relan-roster.json', async () => {
    assert.equal(await h.post(offer), 'keep');
  });
  assert.equal(attempts, 4);
  assert.equal(await h.read('relan-roster.json'), disk);
  assert.deepEqual(h.runtime.status().roster, before.roster);
  assert.deepEqual(h.runtime.status().hostChanges, before.hostChanges);
  assert.equal(h.runtime.status().rotation, before.rotation);

  await block(h, 'relan-key.json', async () => {
    assert.equal(await h.post(offer), 'late');
    const { localReceipt } = JSON.parse(await h.read('relan-roster.json'));
    assert.deepEqual(localReceipt.receipt.signatures, [offer.signature]);
    assert.deepEqual(h.runtime.status().hostChanges, before.hostChanges, 'the receipt is pending while the key is held');
    assert.equal(h.runtime.status().rotation, before.rotation);
  });
  await h.runtime.putOut('ONE');
  assert.equal(h.runtime.status().rotation, before.rotation + 1);
  assert.deepEqual(JSON.parse(await h.read('relan-late.json')).entries[0].signatures, [offer.signature]);
  assert.deepEqual(h.runtime.status().hostChanges[0].out, ['ONE']);
});

async function failedLate(t) {
  const h = await hostFixture(t);
  const first = h.offer('A', 'ONE'), second = h.offer('A', 'TWO');
  await h.runtime.putOut('A');
  assert.equal(await h.post(first), 'late');
  const file = 'relan-late.json';
  const disk = await h.read(file);
  const changes = h.runtime.status().hostChanges;
  const attempts = await block(h, file, () => h.post(second));
  assert.ok(attempts > 0);
  assert.equal(await h.read(file), disk);
  assert.ok(!h.runtime.status().roster.members.includes('TWO'));
  return { h, file, first, second, changes, attempts };
}

test('a failed late record leaves memory unchanged and the next delivery saves it', async t => {
  const { h, file, first, second, changes, attempts } = await failedLate(t);
  assert.deepEqual(h.runtime.status().hostChanges, changes);
  await h.post(second);
  assert.deepEqual(JSON.parse(await h.read(file)).entries[0].signatures, [first.signature, second.signature]);
  assert.equal(attempts, 4);
});

test('restart restores the prior guard and an approved rejoin survives the late replay', async t => {
  const { h, changes, first, second, file } = await failedLate(t);
  await h.restart();
  assert.deepEqual(h.runtime.status().hostChanges, changes);
  const id = h.identities.TWO;
  await beginEnrollment({ ...h.runtime.status().listeners[0], machine: 'TWO', destination: newDestinationId(),
    returning: true, identity: { key: id.public, sign: id.signPublic }, identityKey: id });
  const [ask] = h.runtime.enrollments();
  await h.runtime.approveEnrollment({ id: ask.id, binding: ask.binding });
  const before = h.runtime.status();
  assert.ok(before.roster.members.includes('TWO'));
  await h.post(second);
  assert.deepEqual(h.runtime.status().roster, before.roster);
  assert.equal(h.runtime.status().rotation, before.rotation);
  assert.deepEqual(JSON.parse(await h.read(file)).entries[0].signatures, [first.signature, second.signature]);
});

test('a private rename lands when a Windows reader releases the destination', { skip: process.platform !== 'win32' }, async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const options = { localDirectory: fixture.paths.localDirectory, store: fixture.store };
  const name = 'reader.json', file = path.join(options.localDirectory, name);
  await writePrivateJson(options, name, 1);
  const script = "$h = [IO.File]::Open($env:RELAN_READER_FILE, 'Open', 'Read', 'ReadWrite'); [Console]::WriteLine('ready'); [void][Console]::ReadLine(); $h.Dispose()";
  const reader = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, env: { ...process.env, RELAN_READER_FILE: file }, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const closed = once(reader, 'close');
  try {
    const ready = await Promise.race([once(reader.stdout, 'data').then(([chunk]) => chunk.toString().trim()), closed.then(() => 'closed')]);
    assert.equal(ready, 'ready');
    const open = fs.open;
    const exclusiveSharing = 0x10000000; // libuv's Windows UV_FS_O_EXLOCK.
    let attempts = 0;
    const acquisition = t.mock.method(fs, 'open', async (target, flags, ...args) => {
      if (target !== file || typeof flags !== 'number' || !(flags & exclusiveSharing)) return open(target, flags, ...args);
      attempts++;
      try { return await open(target, flags, ...args); } catch (error) {
        assert.equal(attempts, 1);
        assert.ok(['EPERM', 'EBUSY'].includes(error.code));
        reader.stdin.end('\n');
        await closed;
        throw error;
      }
    });
    syncBuiltinESMExports();
    try { await writePrivateJson(options, name, 2); }
    finally { acquisition.mock.restore(); syncBuiltinESMExports(); }
    assert.equal(attempts, 2);
    assert.equal(JSON.parse(await fs.readFile(file)), 2);
  } finally { if (!reader.stdin.writableEnded) reader.stdin.end(); await closed; }
});

for (const [action, file] of [['put-out', 'relan-roster.json'], ['peer-add', 'relan-peers.json'], ['peer-remove', 'relan-peers.json']]) {
  test(`manual ${action} returns an HTTP error when the rename stays busy`, async t => {
    const h = await hostFixture(t, true);
    const address = '127.0.0.1:43219';
    if (action === 'peer-remove') assert.equal((await h.act({ action: 'peer-add', address })).status, 200);
    const body = action === 'put-out' ? { action, machine: 'ONE' } : { action, address };
    const before = h.runtime.status();
    const attempts = await block(h, file, async () => {
      const response = await h.act(body);
      assert.equal(response.status, 500);
      assert.ok(response.json.error);
    }, 'EBUSY');
    assert.equal(attempts, 4);
    assert.ok(!(await fs.readdir(h.options.localDirectory)).some(name => name.startsWith(file + '.') && name.endsWith('.tmp')));
    assert.deepEqual(h.runtime.status().peers, before.peers);
    assert.deepEqual(h.runtime.status().roster, before.roster);
    assert.equal((await h.act(body)).status, 200);
  });
}

test('manual put-out reports failure to save a carried offer guard over HTTP', async t => {
  const h = await hostFixture(t, true);
  assert.equal(await h.post(h.offer('A', 'ONE')), 'offer');
  const body = { action: 'put-out', machine: 'A' };
  const attempts = await block(h, 'relan-late.json', async () => {
    assert.equal((await h.act(body)).status, 500);
    assert.equal((await h.act(body)).status, 500);
  });
  assert.equal(attempts, 8);
  assert.equal((await h.act(body)).status, 200);
  assert.deepEqual(JSON.parse(await h.read('relan-late.json')).entries[0].names, ['ONE']);
});
