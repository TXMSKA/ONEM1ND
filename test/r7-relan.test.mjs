import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { openRelanTransport } from '../engine/relan/http.mjs';
import { createRelanKey, loadRelanKey, saveRelanKey } from '../engine/relan/keys.mjs';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster, headAuthorized, loadRoster, nextRoster, saveRoster, validateRoster } from '../engine/relan/roster.mjs';
import { createRelan } from '../engine/relan/runtime.mjs';
import { sealRecord } from '../engine/relay/record-auth.mjs';
import { canonicalJson, hashBytes } from '../engine/service/identity.mjs';
import { openOrigin, publishPack, readHead, writeDurable } from '../engine/sync/origin.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

const exclusiveRead = 0x10000000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function machineFixture(t, machine) {
  const fixture = await makeCoreFixture({ machine });
  const paths = { ...fixture.paths, origin: path.join(fixture.root, 'mirror') };
  const origin = openOrigin({ paths, store: fixture.store, machine });
  const keyOptions = { localDirectory: paths.localDirectory, store: fixture.store };
  const runtimes = [];
  t.after(async () => {
    try { for (const runtime of runtimes) await runtime.close(); } finally { await dispose(fixture); }
  });
  return { origin, keyOptions, async start(options = {}) {
    const runtime = await createRelan({ origin, addresses: () => [], autoKey: false, tailscale: false, ...options });
    runtimes.push(runtime);
    origin.keyProvider = runtime.keyProvider;
    return runtime;
  } };
}

function intercept(t, method, handler) {
  const mock = t.mock.method(fs, method, handler);
  syncBuiltinESMExports();
  return () => { mock.mock.restore(); syncBuiltinESMExports(); };
}

test('the replacement key becomes visible after the resealed pack is readable', { skip: process.platform !== 'win32' }, async t => {
  const { origin, keyOptions, start } = await machineFixture(t, 'HOST');
  const material = await createRelanKey(keyOptions);
  const identity = await openMemberIdentity(keyOptions);
  const roster = createRoster({ relanId: material.relanId, machine: origin.machine, identity, legacy: false });
  const peer = { machine: 'OUT', key: randomBytes(32).toString('base64url'), sign: randomBytes(32).toString('base64url') };
  await saveRoster(keyOptions, nextRoster(roster, { members: [...roster.members, peer] }, { public: identity.signPublic, sign: identity.sign }));
  const runtime = await start({ timers: { tickMs: 60000 } });
  const rename = fs.rename;
  const releaseKey = intercept(t, 'rename', (source, target) => {
    if (target === path.join(keyOptions.localDirectory, 'relan-key.json')) throw Object.assign(new Error('rotation paused'), { code: 'EBUSY' });
    return rename(source, target);
  });
  try { await assert.rejects(runtime.putOut('OUT'), { code: 'EBUSY' }); } finally { releaseKey(); }
  const held = runtime.encryption();
  await publishPack(origin, encodePack({ machine: origin.machine, sequence: 1, changes: [], encryption: held, keyProvider: runtime.keyProvider }));
  const file = path.join(origin.paths.origin, 'machines', origin.machine, 'packs', packFileName(1));
  const open = fs.open;
  let seen, readError;
  const restore = intercept(t, 'open', async (target, flags, ...args) => {
    const handle = await open(target, flags, ...args);
    if (target === file && flags === exclusiveRead) {
      seen = runtime.encryption().keyId;
      try { await fs.readFile(file); } catch (error) { readError = error.code; }
    }
    return handle;
  });
  try { await runtime.putOut('OUT'); } finally { restore(); }
  assert.equal(readError, 'EBUSY');
  assert.equal(seen, held.keyId);
  const fresh = runtime.encryption().keyId;
  assert.notEqual(fresh, seen);
  assert.equal(decodePack(await fs.readFile(file), { keyProvider: runtime.keyProvider }).header.encryption.keyId, fresh);
});

test('a folder pack reader retries a local exclusive read within one budget', { skip: process.platform !== 'win32' }, async t => {
  const { origin } = await machineFixture(t, 'MEMBER');
  const { store, paths, machine } = origin;
  const file = path.join(paths.origin, 'machines', machine, 'packs', packFileName(1));
  const folder = openFolderTransport({ directory: paths.origin, store });
  const bytes = encodePack({ machine, sequence: 1, changes: [] });
  const replace = () => writeDurable(store, file, bytes, [paths.origin]);
  await replace();
  const open = fs.open;
  let attempts = 0;
  let releaseOnRefusal = false, pendingRead;
  const refused = Promise.withResolvers();
  const restore = intercept(t, 'open', async (target, flags, ...args) => {
    if (target === file && flags === 'r') attempts++;
    const handle = await open(target, flags, ...args).catch(error => {
      if (releaseOnRefusal && target === file && flags === 'r' && error.code === 'EBUSY') refused.resolve();
      throw error;
    });
    if (target === file && flags === exclusiveRead) {
      const stat = handle.stat.bind(handle);
      handle.stat = async () => {
        try {
          if (releaseOnRefusal) {
            pendingRead = folder.readPack(machine, 1);
            pendingRead.catch(() => {});
            await refused.promise;
          } else {
            await assert.rejects(folder.readPack(machine, 1), { code: 'EBUSY' });
            assert.equal(attempts, 4);
          }
        } finally { handle.stat = stat; }
        return stat();
      };
    }
    return handle;
  });
  try {
    await replace();
    attempts = 0;
    const outside = await open(file, exclusiveRead);
    try { await assert.rejects(folder.readPack(machine, 1), { code: 'EBUSY' }); } finally { await outside.close(); }
    assert.equal(attempts, 1);
    assert.deepEqual(await folder.readPack(machine, 1), bytes);
    attempts = 0;
    releaseOnRefusal = true;
    await replace();
    assert.deepEqual(await pendingRead, bytes);
    assert.ok(attempts >= 2 && attempts <= 4);
  } finally { restore(); }
});

test('the signed removal commits the folder policy key and digest before the snapshot is released', async t => {
  const host = await machineFixture(t, 'HOST'), writer = await machineFixture(t, 'WRITER');
  const ring = await createRelanKey(host.keyOptions);
  const identity = await openMemberIdentity(host.keyOptions), author = await openMemberIdentity(writer.keyOptions);
  const first = createRoster({ relanId: ring.relanId, machine: 'HOST', identity, legacy: false });
  const roster = nextRoster(first, { members: [...first.members, { machine: 'WRITER', key: author.public, sign: author.signPublic }] },
    { sign: identity.sign, public: identity.signPublic });
  await saveRoster(host.keyOptions, roster);
  await saveRoster(writer.keyOptions, roster);
  const key = hashBytes(Buffer.from('folder-only'));
  const policy = { kind: 'relay-wake-policy', version: 1, key, enabled: false };
  const wire = await sealRecord(writer.origin.paths, 'policies', key, policy, writer.origin.store.aclRunner);
  const dir = path.join(host.origin.paths.mind, 'user', 'relay', 'wake', 'policies');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, key + '.json');
  await fs.writeFile(file, JSON.stringify(wire));
  let atRelease;
  const runtime = await host.start({ async withRemovalRecords(commit) {
    await commit([[key, JSON.parse(await fs.readFile(file))], ['1'.repeat(64), wire]]);
    atRelease = await loadRoster(host.keyOptions, ring.relanId);
  } });
  await runtime.putOut('WRITER');
  assert.equal(atRelease?.removed[0].sequence, 0);
  const digest = hashBytes(Buffer.from(canonicalJson(policy)));
  assert.deepEqual(atRelease.removed[0].policies, { [key]: digest });
  for (const policies of [{ [key]: '0'.repeat(64) }, { ['1'.repeat(64)]: digest }]) {
    assert.throws(() => validateRoster({ ...atRelease, removed: [{ ...atRelease.removed[0], policies }] }), { code: 'invalid_relan_roster' });
  }
});

for (const scenario of ['present', 'changed prefix', 'late arrival']) test('approved return checks independent legacy packs at first-key creation: ' + scenario, async t => {
  const writer = await machineFixture(t, 'RETURNING');
  const host = await machineFixture(t, 'HOST');
  const { origin, keyOptions } = writer;
  for (const sequence of [1, 2]) await publishPack(origin, encodePack({ machine: origin.machine, sequence, changes: [] }));
  const file = path.join(keyOptions.localDirectory, 'outgoing', 'publication.json');
  const journal = JSON.parse(await fs.readFile(file));
  delete journal.headDigest;
  await fs.writeFile(file, JSON.stringify(journal));
  const directory = path.join(origin.paths.origin, 'machines', origin.machine);
  const offline = path.join(origin.paths.origin, 'offline');
  if (scenario === 'late arrival') await fs.rename(directory, offline);
  const options = { addresses: ['127.0.0.1'], allowLoopback: true, port: 0, discovery: { port: 0, targets: [], broadcast: false },
    timers: { initialMs: 60000, announceMs: 60, joinPollMs: 30, tickMs: 30 } };
  const member = await writer.start({ ...options, originKind: 'folder' });
  await member.ensureKey();
  const material = await loadRelanKey(keyOptions);
  const first = await loadRoster(keyOptions, material.relanId);
  if (scenario === 'late arrival') await fs.rename(offline, directory);
  const head = await readHead(origin, origin.machine);
  assert.equal(headAuthorized(head, first), scenario !== 'late arrival');
  if (scenario === 'changed prefix') {
    const bytes = encodePack({ machine: origin.machine, sequence: 1, changes: [], encryption: member.encryption(), keyProvider: member.keyProvider });
    await fs.writeFile(path.join(directory, 'packs', packFileName(1)), bytes);
    const changed = { ...head, packs: [{ ...head.packs[0], bytes: bytes.length, hash: hashBytes(bytes) }, head.packs[1]] };
    await fs.writeFile(path.join(directory, 'head.json'), JSON.stringify(changed));
    assert.equal(headAuthorized(changed, first), false);
  }
  await member.leave();
  await saveRelanKey(host.keyOptions, material);
  const identity = await openMemberIdentity(host.keyOptions);
  await saveRoster(host.keyOptions, createRoster({ relanId: material.relanId, machine: host.origin.machine, identity, legacy: false }));
  const authority = await host.start(options);
  await authority.host();
  await member.requestJoin({ host: '127.0.0.1:' + authority.status().listeners[0].port, relanId: material.relanId });
  const [ask] = authority.enrollments();
  await authority.approveEnrollment({ id: ask.id, binding: ask.binding });
  const deadline = Date.now() + 15000;
  while (member.status().lease?.state !== 'current' && Date.now() < deadline) await sleep(25);
  assert.equal(member.status().lease?.state, 'current');
  const approved = await loadRoster(keyOptions, material.relanId);
  assert.equal(approved.checkpoints.length, 0);
  assert.equal(headAuthorized(await readHead(origin, origin.machine), approved), scenario === 'present');
  const remote = openRelanTransport({ address: '127.0.0.1', port: member.status().listeners[0].port, key: material.key });
  t.after(() => remote.close());
  const shared = (await remote.listHeads()).find(item => item.machine === origin.machine);
  if (scenario === 'present') assert.equal(headAuthorized(shared, approved), true);
  else assert.equal(shared, undefined);
});
