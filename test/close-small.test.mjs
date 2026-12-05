import assert from 'node:assert/strict';
import fs, { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { compileFunction } from 'node:vm';
import { clientConfigPaths, configureRelayClient, relayEntryPointsAt, unconfigureRelayClient } from '../engine/relay/config.mjs';
import { assertLegacyWakeClosure } from '../engine/relay/local-wake.mjs';

async function fixtureDirectory(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'close-small-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function configureOpenCode(t) {
  const homeDir = await fixtureDirectory(t);
  const options = { client: 'opencode', homeDir, mindPath: path.join(homeDir, 'mind'),
    kitPath: path.join(homeDir, 'kit'), protectFile: async () => {} };
  await configureRelayClient(options);
  assert.equal(await relayEntryPointsAt(options), true);
  return { options, file: clientConfigPaths(options).mcp };
}

test('173 a required closure with an invalid machine blocks startup', async t => {
  const mindPath = await fixtureDirectory(t);
  const directory = path.join(mindPath, '.migration');
  const file = path.join(directory, 'legacy-closure.json');
  await mkdir(directory);
  const setMachine = machine => writeFile(file, JSON.stringify({ format: 'hivem1nd-legacy-closure-v1',
    sessions: [{ binding: { machine }, status: 'required' }] }));
  const check = () => assertLegacyWakeClosure(mindPath, 'LOCAL');
  await setMachine('REMOTE');
  assert.doesNotThrow(check);
  for (const machine of ['LOCAL', { name: 'LOCAL' }, 'REMOTE\n', 'R'.repeat(181)]) {
    await setMachine(machine);
    assert.throws(check, { code: 'legacy_closure_required' });
  }
});

test('174 removal refuses to expose a fallback OpenCode entry for the same mind', async t => {
  const { options, file } = await configureOpenCode(t);
  const fallback = path.join(path.dirname(file), 'opencode.json');
  await copyFile(file, fallback);
  const before = await readFile(file);

  await assert.rejects(unconfigureRelayClient(options), { code: 'configuration_changed' });
  assert.deepEqual(await readFile(file), before);
  assert.deepEqual(await readFile(fallback), before);
  await rm(fallback);
  assert.deepEqual((await unconfigureRelayClient(options)).changed, [file]);
  assert.equal(await relayEntryPointsAt(options), false);
});

test('180 a resumed import stays held until received history is applied', async () => {
  const service = new URL('../engine/service/service.mjs', import.meta.url);
  const source = await readFile(service, 'utf8');
  const start = source.indexOf('async function openServiceSync(');
  const end = source.indexOf('\nasync function controlRelan(', start);
  assert.ok(start >= 0 && end > start);

  const events = [];
  const applying = Promise.withResolvers();
  let holding = true;
  let member;
  const deps = {
    path, mkdir: async () => {}, ORIGIN_KINDS: ['relan'], quietTimer: () => {},
    openSync: () => ({}), openOrigin: () => ({}), openLedger: () => ({}),
    createPulse: () => ({ resume: async () => {} }), createSettingsOwner: () => ({}),
    watchHeldLocks: () => {}, recoverTransactions: async () => {}, refreshAdditionProjects: async () => {},
    refreshClusterProjects: async () => {}, recoverIncomingGroups: async () => {},
    watchLocalChanges: async () => ({ baseline: async () => { events.push('baseline'); } }),
    watchOrigin: () => {}, publishMachineSettings: async () => {},
    createRelan: async options => {
      member = options;
      return { status: () => ({ holding, join: { phase: holding ? 'importing' : 'complete' } }), wake() {} };
    },
    createRelayPlus: async () => ({ wake() {} }),
    reconcileOrigin: async () => {
      await applying.promise;
      events.push('applied');
    },
    closeServiceSync: async () => {},
  };
  // Run the startup coordinator with fake dependencies and no listeners or bootstrap files.
  const openServiceSync = compileFunction(`${source.slice(start, end)}\nreturn openServiceSync;`,
    Object.keys(deps), { filename: service.pathname })(...Object.values(deps));
  const { runtime, connectRelayPlus } = await openServiceSync({ store: {}, originKind: 'relan' }, { origin: 'fixture' }, { migrate: false });
  const importDone = Promise.resolve(member.onReplicated({ pulled: 1 })).then(() => {
    holding = false;
    events.push('complete');
    member.onKey();
  });
  await setImmediate();
  assert.deepEqual(events, [], 'The import completed while bootstrap was pending.');
  await connectRelayPlus();
  await setImmediate();
  assert.deepEqual(events, [], 'The import or baseline finished before reconciliation.');
  applying.resolve();
  await importDone;
  await runtime.startSync();
  assert.deepEqual(events, ['applied', 'complete', 'baseline']);
});

test('182 removal rejects an absent stat after finding the OpenCode file', async t => {
  const { options, file } = await configureOpenCode(t);
  const lstat = fs.lstat;
  let lookups = 0;
  const replacement = t.mock.method(fs, 'lstat', async (target, ...args) => {
    if (target === file && ++lookups === 2) throw Object.assign(new Error('Transient absence'), { code: 'ENOENT' });
    return lstat(target, ...args);
  });
  syncBuiltinESMExports();
  try {
    await assert.rejects(unconfigureRelayClient(options), { code: 'configuration_changed' });
  } finally {
    replacement.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(lookups, 2);
  assert.equal(await relayEntryPointsAt(options), true);
  assert.deepEqual((await unconfigureRelayClient(options)).changed, [file]);
  assert.equal(await relayEntryPointsAt(options), false);
});
