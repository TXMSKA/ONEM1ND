import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs, { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createRelay, createRelayWakePersistence, relayLocalStatePath } from '../engine/relay/store.mjs';
import { registerNative } from '../engine/service/adapters.mjs';
import { createStore } from '../engine/service/store.mjs';
import { makeRelayMind } from './relay-test-fixture.mjs';

const machine = 'RELAYTEST';
const client = 'claude';
const storeUrl = new URL('../engine/relay/store.mjs', import.meta.url).href;
const hash = value => createHash('sha256').update(value).digest('hex');
const busy = () => Object.assign(new Error('Injected sharing violation'), { code: 'EBUSY' });
const runNode = promisify(execFile);

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-close3-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const mind = await makeRelayMind(directory);
  const options = { mindPath: mind, hostname: machine, client };
  const shared = path.join(mind, 'user', 'relay');
  return { directory, mind, options, shared, persistence: await createRelayWakePersistence(options) };
}

async function patchFs(method, replacement, operation) {
  const original = fs[method];
  fs[method] = (...args) => replacement(original, ...args);
  syncBuiltinESMExports();
  try { return await operation(); }
  finally { fs[method] = original; syncBuiltinESMExports(); }
}

function registrationLock(shared, nativeSessionId) {
  return path.join(shared, '.record-locks', `${hash(`registration:${JSON.stringify([machine, client, nativeSessionId])}`)}.json`);
}

function child(script, { directory, options }, args = [], separateLocal = false) {
  return runNode(process.execPath, ['--input-type=module', '-e', script, storeUrl, JSON.stringify(options), ...args], {
    env: separateLocal ? { ...process.env, RELAY_LOCAL_STATE_DIR: path.join(directory, 'child-local') } : process.env,
  });
}

test('197 native service publication waits for the final orphan-policy unlink', { todo: 'The native service writer needs the shared registration lock.' }, async t => {
  const { directory, mind, shared, persistence } = await fixture(t);
  const nativeSessionId = 'native-at-unlink';
  const binding = { unit: 'overseer', unitId: 'root:overseer', machine, client, nativeSessionId };
  const key = hash(JSON.stringify([binding.unitId, nativeSessionId, client, machine]));
  const policies = path.join(shared, 'wake', 'policies');
  const target = path.join(policies, `${key}.json`);
  const policy = { kind: 'relay-wake-policy', version: 1, binding, key, generation: randomUUID(), enabled: false,
    unlimited: false, extended: false, manualConsent: false, startedAt: null, deadlineAt: null, durationHours: null,
    wakeCount: 0, maxHandoffs: 20, deliveries: {}, pausedReason: null, activity: { value: null, observedAt: null },
    lastError: null, consecutiveErrors: 0 };
  await mkdir(policies, { recursive: true });
  for (let i = 0; i < 256; i++) await writeFile(path.join(policies, `${hash(String(i))}.json`), '{}');
  await writeFile(target, JSON.stringify(policy));

  const context = { paths: { mind, machine }, now: Date.now,
    store: createStore({ root: directory, mindPath: mind, localDirectory: path.join(directory, 'service-local') }) };
  const contended = Promise.withResolvers();
  const lock = registrationLock(shared, nativeSessionId);
  let publication, publishedBeforeUnlink;
  await patchFs('lstat', async (stat, file, ...args) => {
    const state = await stat(file, ...args);
    if (publication && file === lock) contended.resolve(false);
    return state;
  }, () => patchFs('unlink', async (unlink, file, ...args) => {
    if (file === target && !publication) {
      publication = registerNative(context, { client, nativeSessionId, unitId: binding.unitId });
      publishedBeforeUnlink = await Promise.race([publication.then(() => true), contended.promise]);
    }
    return unlink(file, ...args);
  }, async () => {
    try { await persistence.list('policies'); }
    finally { await publication; }
  }));

  const registration = await publication;
  assert.equal(registration?.nativeSessionId, nativeSessionId, 'the unlink reached native registration');
  assert.equal(publishedBeforeUnlink, false);
});

test('198 a crash during registration lock creation leaves the next registration free to publish', { todo: 'Case 187 observes the exclusive open that staged publication replaces.' }, async t => {
  const world = await fixture(t);
  const nativeSessionId = 'crash-before-owner';
  const directory = path.dirname(registrationLock(world.shared, nativeSessionId));
  await assert.rejects(child(`
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import path from 'node:path';
    const [url, options, nativeSessionId, directory] = process.argv.slice(1);
    const open = fs.open;
    fs.open = async (file, flags, ...args) => {
      const handle = await open(file, flags, ...args);
      if (flags === 'wx' && path.dirname(file) === directory) process.exit(42);
      return handle;
    };
    syncBuiltinESMExports();
    const { createRelay } = await import(url);
    await (await createRelay(JSON.parse(options))).register({ unit: 'overseer', nativeSessionId });
  `, world, [nativeSessionId, directory]), { code: 42 });

  const relay = await createRelay(world.options);
  assert.ok((await relay.register({ unit: 'overseer', nativeSessionId })).registrationId);
});

test('199 a surviving host can acquire an unfinished policy lock after the foreign holder exits', { todo: 'The shared lock has no proof that a foreign owner exited.' }, async t => {
  const world = await fixture(t);
  const key = hash('foreign-policy');
  const lock = path.join(world.shared, '.record-locks', `${hash(`record-policies-${key}`)}.json`);
  const policy = path.join(world.shared, 'wake', 'policies', `${key}.json`);
  await assert.rejects(child(`
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import os from 'node:os';
    const [url, options, key, lock] = process.argv.slice(1);
    os.hostname = () => 'FOREIGN-RELAYTEST';
    const open = fs.open;
    fs.open = async (file, flags, ...args) => {
      const handle = await open(file, flags, ...args);
      if (file === lock && flags === 'wx') {
        const close = handle.close.bind(handle);
        handle.close = async () => { await close(); process.exit(42); };
      }
      return handle;
    };
    const link = fs.link;
    fs.link = async (source, destination) => {
      await link(source, destination);
      if (destination === lock) process.exit(42);
    };
    syncBuiltinESMExports();
    const { createRelayWakePersistence } = await import(url);
    await (await createRelayWakePersistence(JSON.parse(options))).write('policies', key, { writer: 'foreign' });
  `, world, [key, lock], true), { code: 42 });
  await assert.rejects(readFile(policy), { code: 'ENOENT' });
  await world.persistence.write('policies', key, { writer: 'survivor' });
  assert.deepEqual(await world.persistence.read('policies', key), { writer: 'survivor' });
});

test('200 another process recovers a finished lock after unlink and replacement were blocked', async t => {
  const world = await fixture(t);
  const key = 'blocked-completion';
  const lock = path.join(relayLocalStatePath(await realpath(world.mind)), 'wake', 'locks', `${hash(key)}.json`);
  let unlinks = 0, renames = 0;
  const result = await patchFs('unlink', async (unlink, file, ...args) => {
    if (file === lock) { unlinks++; throw busy(); }
    return unlink(file, ...args);
  }, () => patchFs('rename', async (rename, source, destination, ...args) => {
    if (destination === lock) { renames++; throw busy(); }
    return rename(source, destination, ...args);
  }, () => world.persistence.withLock(key, () => 'first')));
  assert.equal(result, 'first');
  assert.equal(unlinks, 4);
  assert.equal(renames, 5);

  const { stdout } = await child(`
    const [url, options, key] = process.argv.slice(1);
    const { createRelayWakePersistence } = await import(url);
    const persistence = await createRelayWakePersistence(JSON.parse(options));
    try { console.log(await persistence.withLock(key, () => 'second')); }
    catch (error) { console.log(error.code); }
  `, world, [key]);
  assert.equal(stdout.trim(), 'second');
  await assert.rejects(readFile(lock), { code: 'ENOENT' });
  assert.deepEqual(await readdir(path.dirname(lock)), []);
});

test('206 the guard cites durable completion as evidence for reclaiming a live owner', async () => {
  const source = await readFile(new URL('./durable-files-guard.test.mjs', import.meta.url), 'utf8');
  const evidence = source.split(/\r?\n/).find((_, index, lines) => lines[index - 1]?.includes('removeWakeRecord: unlink(target)'));
  assert.match(evidence, /durable completion/);
  assert.match(evidence, /test\/close2-store\.test\.mjs:\d+/);
});

test('400 a synced active lock protects a live policy writer and permits recovery after its crash', async t => {
  const owner = await fixture(t);
  const survivor = await fixture(t);
  const key = hash('activated-foreign-writer');
  const policy = path.join(owner.shared, 'wake', 'policies', `${key}.json`);
  const writer = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import os from 'node:os';
    const [url, options, key, policy] = process.argv.slice(1);
    os.hostname = () => 'FOREIGN-RELAYTEST';
    // On separate computers the owner's PID can also belong to a live process on the survivor.
    Object.defineProperty(process, 'pid', { value: process.ppid });
    const rename = fs.rename;
    fs.rename = async (source, destination) => {
      if (destination === policy) {
        process.send('activated');
        await new Promise(resolve => process.stdin.once('data', resolve));
      }
      return rename(source, destination);
    };
    syncBuiltinESMExports();
    const { createRelayWakePersistence } = await import(url);
    await (await createRelayWakePersistence(JSON.parse(options))).write('policies', key, { writer: 'foreign' });
  `, storeUrl, JSON.stringify(owner.options), key, policy], {
    env: { ...process.env, RELAY_LOCAL_STATE_DIR: path.join(owner.directory, 'foreign-local') },
    windowsHide: true, stdio: ['pipe', 'ignore', 'inherit', 'ipc'],
  });
  const exited = once(writer, 'exit');
  async function syncOwnerSnapshot() {
    await rm(survivor.shared, { recursive: true, force: true });
    await fs.cp(owner.shared, survivor.shared, { recursive: true });
  }
  try {
    const [signal] = await Promise.race([once(writer, 'message'), exited]);
    assert.equal(signal, 'activated');
    await syncOwnerSnapshot();
    const write = () => survivor.persistence.write('policies', key, { writer: 'survivor' });
    await assert.rejects(write(), { code: 'WAKE_STORE_BUSY' });
    writer.kill('SIGKILL');
    assert.deepEqual(await exited, [null, 'SIGKILL']);
    await assert.rejects(readFile(policy), { code: 'ENOENT' });
    await syncOwnerSnapshot();
    // Tom: "Con Sacar de esta M1ND". Case 405 covers recovery after removal.
    await assert.rejects(write(), { code: 'WAKE_STORE_BUSY' });
    await assert.rejects(readFile(path.join(survivor.shared, 'wake', 'policies', `${key}.json`)), { code: 'ENOENT' });
  } finally {
    if (writer.exitCode === null && writer.signalCode === null) writer.kill();
    await exited;
  }
});

test('405 a put-out releases the active policy lock and fences the paused folder writer on return', async t => {
  const { openMemberIdentity } = await import('../engine/relan/rekey.mjs');
  const { createRoster, nextRoster, saveRoster, signHead } = await import('../engine/relan/roster.mjs');
  const { servicePaths } = await import('../engine/service/paths.mjs');
  const owner = await fixture(t), host = await fixture(t);
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = host.directory;
  t.mock.method(os, 'homedir', () => host.directory);
  t.after(() => { if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous; });
  async function member(world, machine) {
    const paths = servicePaths({ mindPath: world.mind, machine, platform: process.platform, env: process.env, home: host.directory });
    const identity = await openMemberIdentity(paths);
    const open = () => createRelayWakePersistence({ mindPath: world.mind, hostname: machine });
    return { machine, paths, identity, open, relay: await open() };
  }
  const a = await member(owner, 'WRITER'), b = await member(host, 'SURVIVOR');
  const signer = { public: b.identity.signPublic, sign: b.identity.sign };
  const first = createRoster({ relanId: randomUUID(), machine: b.machine, identity: b.identity, legacy: false });
  const entry = { machine: a.machine, key: a.identity.public, sign: a.identity.signPublic };
  const active = nextRoster(first, { members: [...first.members, entry] }, signer);
  await saveRoster(a.paths, active);
  await saveRoster(b.paths, active);
  const key = hash('paused-roster-owner');
  const relative = path.join('wake', 'policies', key + '.json');
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  let copyLateLock = false;
  await patchFs('rename', async (rename, source, destination) => {
    if (destination === path.join(owner.shared, relative)) {
      paused.resolve();
      await resume.promise;
      if (copyLateLock) await fs.cp(path.join(owner.shared, '.record-locks'), path.join(host.shared, '.record-locks'), { recursive: true });
    }
    return rename(source, destination);
  }, async () => {
    const writer = a.relay.write('policies', key, { revision: 'offline' });
    try {
      await Promise.race([paused.promise, writer.then(() => assert.fail('writer did not pause'))]);
      await fs.cp(path.join(owner.shared, '.record-locks'), path.join(host.shared, '.record-locks'), { recursive: true });
      const publish = () => b.relay.write('policies', key, { revision: 'survivor' });
      await assert.rejects(publish(), { code: 'WAKE_STORE_BUSY' });
      await saveRoster(b.paths, nextRoster(active, { members: first.members, removed: [{ ...entry, sequence: 0, rotation: 1, at: new Date().toISOString() }] }, signer));
      await publish();
    } finally { resume.resolve(); await writer; }
    await fs.copyFile(path.join(owner.shared, relative), path.join(host.shared, relative));
    assert.deepEqual(await (await b.open()).read('policies', key), { revision: 'survivor' });
    copyLateLock = true;
    await a.relay.write('policies', key, { revision: 'after-removal' });
    await fs.copyFile(path.join(owner.shared, relative), path.join(host.shared, relative));
    assert.deepEqual(await b.relay.read('policies', key), { revision: 'survivor' });
    await b.relay.write('policies', key, { revision: 'survivor-again' });

    const { applyPack } = await import('../engine/sync/apply.mjs');
    const { encodePack, packFileName } = await import('../engine/sync/pack.mjs');
    const { openSync } = await import('../engine/sync/store.mjs');
    const raw = await readFile(path.join(owner.shared, relative)), at = new Date().toISOString();
    const change = { format: 'hivem1nd-change-v1', id: randomUUID(), machine: a.machine, operation: 'put', at,
      target: { kind: 'mind', path: 'user/relay/' + relative.split(path.sep).join('/') },
      hash: hash(raw), size: raw.length, baseHash: null, messageId: null, transactionId: null };
    const pack = encodePack({ machine: a.machine, sequence: 1, changes: [change], objects: [{ hash: change.hash, raw }] });
    const head = signHead({ format: 'hivem1nd-head-v1', machine: a.machine, sequence: 1, updatedAt: at,
      packs: [{ sequence: 1, file: packFileName(1), bytes: pack.length, hash: hash(pack) }] }, { relanId: active.relanId, identity: a.identity });
    const store = createStore({ root: host.directory, mindPath: host.mind, localDirectory: b.paths.localDirectory });
    const sync = openSync({ paths: b.paths, store });
    const imported = await applyPack(sync, pack, { provider: { readHead: async () => head } });
    assert.equal(imported.status, 'refused');
    assert.deepEqual(await (await b.open()).read('policies', key), { revision: 'survivor-again' });
  });
});
