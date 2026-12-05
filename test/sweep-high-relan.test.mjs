import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { readDurableFile, writeDurableFile } from '../engine/relan/durable-files.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { createRelayPlusKeys } from '../engine/relay-plus/keys.mjs';
import { hashBytes } from '../engine/service/identity.mjs';
import { decodePack, encodePack, packFileName } from '../engine/sync/pack.mjs';
import { openFolderTransport } from '../engine/sync/replicate.mjs';

// Keep membership persistence in RAM. Origin packs and the origin writer still use the filesystem.
const records = new Map();
let publicRosterFile;
let beforeRecordWrite;
export async function readRecord(file, options = {}) {
  if (file === publicRosterFile) return readDurableFile(file, options);
  const bytes = records.get(file);
  if (!bytes) return null;
  const info = { isFile: () => true, nlink: 1, uid: process.getuid?.(), size: bytes.length };
  return options.validate?.(info) === false ? null : Buffer.from(bytes);
}
export async function writeRecord(file, bytes, options = {}) {
  await beforeRecordWrite?.(file);
  if (file === publicRosterFile) return writeDurableFile(file, bytes, options);
  await options.beforeRename?.();
  records.set(file, Buffer.from(bytes));
}
export async function removeRecord(file) { records.delete(file); }

async function components(t) {
  const real = new URL('../engine/relan/durable-files.mjs', import.meta.url).href;
  const source = `export * from ${JSON.stringify(real)};
    export { readRecord as readDurableFile, writeRecord as writeDurableFile, removeRecord as removeDurableFile } from ${JSON.stringify(import.meta.url)};`;
  const memory = 'data:text/javascript,' + encodeURIComponent(source);
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (specifier === './durable-files.mjs' && context.parentURL?.startsWith(new URL('.', real).href)) {
      return { url: memory, shortCircuit: true };
    }
    return next(specifier, context);
  } });
  try {
    const [runtime, keys, rekey, roster] = await Promise.all([
      import('../engine/relan/runtime.mjs'), import('../engine/relan/keys.mjs'),
      import('../engine/relan/rekey.mjs'), import('../engine/relan/roster.mjs'),
    ]);
    t.after(() => { records.clear(); beforeRecordWrite = undefined; publicRosterFile = undefined; });
    return { ...runtime, ...keys, ...rekey, ...roster };
  } finally { hooks.deregister(); }
}

async function pair(t, { persistPublicRoster = false } = {}) {
  const api = await components(t);
  const parent = path.resolve('.tmp/qa-candidate/sweep-tests');
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, 'roster-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const localDirectory = path.join(root, 'host');
  const store = { confineRoot: root, aclRunner: stubAclRunner() };
  const origin = { machine: 'HOST', paths: { localDirectory, origin: path.join(root, 'origin') }, store };
  const options = { localDirectory, store, aclRunner: store.aclRunner };
  if (persistPublicRoster) publicRosterFile = path.join(localDirectory, 'relan-roster.json');
  const material = await api.createRelanKey(options);
  const host = await api.openMemberIdentity(options);
  const peer = await api.openMemberIdentity({ localDirectory: path.join(root, 'peer') });
  const first = api.createRoster({ relanId: material.relanId, machine: 'HOST', identity: host, legacy: false });
  const roster = api.nextRoster(first, { members: [...first.members, { machine: 'PEER', key: peer.public, sign: peer.signPublic }] },
    { public: host.signPublic, sign: host.sign });
  await api.saveRoster(options, roster);
  async function start() {
    return api.createRelan({ origin, addresses: () => [], interfaces: [], tailscale: false, autoKey: false,
      timers: { tickMs: 60000, announceMs: 60000 } });
  }
  return { api, origin, options, material, host, peer, roster, start };
}

test('319 restart restores the committed roster after its writer exits before rename', async t => {
  const { api, host, roster, start } = await pair(t, { persistPublicRoster: true });
  const next = api.nextRoster(roster, { members: roster.members.slice(0, 1) }, { public: host.signPublic, sign: host.sign });
  const durable = new URL('../engine/relan/durable-files.mjs', import.meta.url).href;
  const program = `import { writeDurableFile } from ${JSON.stringify(durable)};
    import { readFileSync } from 'node:fs';
    await writeDurableFile(process.argv[1], readFileSync(0), { prepare() { process.exit(73); } });`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', program, publicRosterFile],
    { input: JSON.stringify(next), windowsHide: true, encoding: 'utf8' });
  if (child.error) throw child.error;
  assert.equal(child.status, 73, child.stderr);
  const runtime = await start();
  try {
    assert.deepEqual(runtime.status().roster.members, ['HOST', 'PEER']);
    assert.equal(runtime.status().roster.version, roster.version);
  } finally { await runtime.close(); }
});

test('320 removal keeps a peer head committed before the roster change', async t => {
  const { api, origin, options, material, peer, start } = await pair(t);
  const runtime = await start();
  try {
    const currentRoster = () => JSON.parse(records.get(path.join(options.localDirectory, 'relan-roster.json')));
    const transport = openFolderTransport({ directory: origin.paths.origin, store: origin.store, keyProvider: runtime.keyProvider,
      isMember: name => Boolean(api.memberOf(currentRoster(), name)), verifyHead: value => api.headAuthorized(value, currentRoster()) });
    const bytes = encodePack({ machine: 'PEER', sequence: 1, changes: [],
      encryption: { algorithm: 'aes-256-gcm', keyId: material.keyId }, keyProvider: runtime.keyProvider });
    const head = api.signHead({ format: 'hivem1nd-head-v1', machine: 'PEER', sequence: 1,
      updatedAt: '2026-11-01T00:00:00.000Z', packs: [{ sequence: 1, file: packFileName(1), bytes: bytes.length, hash: hashBytes(bytes) }] },
    { relanId: material.relanId, identity: peer });
    await transport.writePack('PEER', 1, bytes, { proof: head, requireProof: true });
    // Replication finishes the prepared head while the host is persisting its removal window.
    let incoming;
    let committed = false, committedBeforeRemoval = false;
    beforeRecordWrite = async file => {
      if (path.basename(file) === 'relan-hold.json' && !incoming) {
        incoming = transport.writeHead(head).then(() => { committed = true; });
        await Promise.race([incoming, delay(500)]);
      }
      if (path.basename(file) === 'relan-roster.json') committedBeforeRemoval = committed;
    };
    await runtime.putOut('PEER');
    assert.ok(incoming, 'Replication must overlap the removal');
    await incoming;
    const saved = await api.loadRoster(options, material.relanId);
    const cutoff = saved.removed.find(entry => entry.machine === 'PEER');
    assert.ok(cutoff);
    assert.ok(!committedBeforeRemoval || cutoff.sequence === head.sequence && cutoff.digest === api.headDigest(head),
      'The host excluded a peer pack it had already accepted');
  } finally { await runtime.close(); }
});

test('321 a two-computer host can only remove the other computer', async t => {
  const { start } = await pair(t);
  const runtime = await start();
  try {
    assert.deepEqual(runtime.status().roster.members, ['HOST', 'PEER']);
    await assert.rejects(runtime.putOut('HOST'), { code: 'put_out_host' });
    assert.deepEqual(runtime.status().out, []);
  } finally { await runtime.close(); }
});

test('322 an archived pack remains readable after a full ring takes its next rotation', async t => {
  const { api, origin, options, material, start } = await pair(t);
  // One repeater suffices: admission removes PEER from the out list on each return.
  const previous = Array.from({ length: api.MAX_PREVIOUS_KEYS }, (_, rotation) => ({
    keyId: 'retained-' + rotation, key: Buffer.alloc(32, rotation + 1), rotation,
  }));
  const full = await api.saveRelanKey(options, { ...material, rotation: previous.length, previous });
  const pack = encodePack({ machine: 'HOST', sequence: 1, changes: [],
    encryption: { algorithm: 'aes-256-gcm', keyId: previous[0].keyId }, keyProvider: id => api.keyOf(full, id) });
  const runtime = await start();
  try {
    const mirror = openFolderTransport({ directory: origin.paths.origin, store: origin.store, keyProvider: runtime.keyProvider });
    await mirror.writePack('HOST', 1, pack);
    await mirror.writeHead({ format: 'hivem1nd-head-v1', machine: 'HOST', sequence: 1, updatedAt: '2026-11-01T00:00:00.000Z',
      packs: [{ sequence: 1, file: packFileName(1), hash: hashBytes(pack), bytes: pack.length }] });
    assert.equal(decodePack(await mirror.readPack('HOST', 1), { keyProvider: runtime.keyProvider }).header.sequence, 1);
    // Tom, 2026-11-25: "Sin límite".
    await runtime.putOut('PEER');
    assert.equal(runtime.status().rotation, full.rotation + 1);
    const retained = await mirror.readPack('HOST', 1);
    assert.doesNotThrow(() => decodePack(retained, { keyProvider: runtime.keyProvider }));
  } finally { await runtime.close(); }
});

test('324 first-time Relay+ creation preserves a concurrently published ReLAN identity', async t => {
  const api = await components(t);
  // These storage bindings are the same two operations used by the Relay+ runtime.
  const options = { localDirectory: path.resolve('.tmp/qa-candidate/sweep-tests/in-memory-identity') };
  const manager = createRelayPlusKeys({ accountId: 'fixture-user', deviceId: 'second', mindId: 'fixture',
    loadState: async () => null, saveState: async () => {},
    accountKeyStore: { readAccountKey: async () => Buffer.alloc(32, 7) },
    loadMindKey: () => api.loadRelanKey(options), saveMindKey: value => api.saveRelanKey(options, value),
  });
  assert.equal(await manager.unlock(), true);
  let firstPublication;
  beforeRecordWrite = async file => {
    if (path.basename(file) !== 'relan-key.json' || firstPublication) return;
    firstPublication = api.createRelanKey(options);
    await Promise.race([firstPublication, delay(500)]);
  };
  let plus;
  try { plus = await manager.createMindKey(); }
  catch (error) { if (error.code !== 'mind_key_conflict') throw error; }
  assert.ok(firstPublication, 'The ReLAN first creator must run');
  const lan = await firstPublication;
  const retained = await api.loadRelanKey(options);
  assert.ok(retained.keyId === lan.keyId && (!plus || plus.keyId === lan.keyId),
    'The two creators acknowledged different local identities');
});
