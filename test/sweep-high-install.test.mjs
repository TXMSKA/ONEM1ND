import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { checkForUpdates } from '../engine/lifecycle.mjs';
import {
  hashContent, machineManagedPath, readMachineRecord, readTextIfPresent, writeMachineRecord,
} from '../engine/records.mjs';
import { createSetupSession } from '../engine/setup.mjs';
import { uninstall } from '../engine/uninstall.mjs';

const scratch = path.resolve(import.meta.dirname, '../.tmp/qa-candidate/sweep-tests');

async function fixture(t) {
  await fs.mkdir(scratch, { recursive: true });
  const root = await fs.mkdtemp(path.join(scratch, 'install-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const homeDir = path.join(root, 'home');
  const kitPath = path.join(root, 'kit');
  await fs.mkdir(homeDir);
  await fs.mkdir(kitPath);
  await fs.writeFile(path.join(kitPath, 'package.json'), '{"name":"onem1nd","version":"1.0.0"}\n');
  return {
    mindPath: path.join(root, 'mind'), homeDir, kitPath, hostname: 'DESK',
    cosmicPath: path.join(root, 'local'), env: { PATH: '' }, serviceProtect: false,
    stopService: async () => {},
  };
}

function machine(options, fields = {}) {
  return { machine: options.hostname, mind: options.mindPath, setup: 'done', language: 'en', ...fields };
}

// Schedule the other writer at a real asynchronous filesystem operation.
// Its reads and writes, and the operation under test, still use the filesystem.
function intercept(t, method, wrapper) {
  const original = fs[method];
  fs[method] = (...args) => wrapper(original, ...args);
  syncBuiltinESMExports();
  t.after(() => {
    fs[method] = original;
    syncBuiltinESMExports();
  });
}

test('268 uninstall preserves a note added during its inventory', async t => {
  const options = await fixture(t);
  const { mindPath, hostname } = options;
  await writeMachineRecord(mindPath, hostname, machine(options));
  const note = path.join(mindPath, 'meeting.md');
  let published = false;
  intercept(t, 'readdir', async (list, directory, ...args) => {
    const entries = await list(directory, ...args);
    if (directory === mindPath && !published) {
      published = true;
      await fs.writeFile(note, 'Meeting notes\n', { flag: 'wx' });
    }
    return entries;
  });
  await uninstall({ ...options, removeMind: true });
  assert.ok(published);
  assert.equal(await readTextIfPresent(note), 'Meeting notes\n');
});

test('269 uninstall preserves an agent rule edited after its ownership read', async t => {
  const options = await fixture(t);
  const { homeDir, mindPath, hostname } = options;
  const file = path.join(homeDir, '.cursor', 'rules', 'onem1nd.mdc');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'Original rule\n');
  await writeMachineRecord(mindPath, hostname, machine(options, {
    managedFiles: { [file]: hashContent('Original rule\n') },
  }));
  let edited = false;
  intercept(t, 'open', async (open, target, ...args) => {
    const handle = await open(target, ...args);
    if (target === file && !edited) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        edited = true;
        await fs.writeFile(file, 'Edited rule\n');
      };
    }
    return handle;
  });
  await uninstall(options);
  assert.ok(edited);
  assert.equal(await readTextIfPresent(file), 'Edited rule\n');
});

test('273 a resumed setup preserves phases completed by another session', async t => {
  const options = await fixture(t);
  const older = await createSetupSession(options);
  await older.prepareSetup();
  await older.phase('prepare', () => older.prepareDestination());
  const current = await createSetupSession(options);
  await older.phase('close-legacy', async () => {
    await older.closeLegacy();
    await current.phase('close-legacy', () => current.closeLegacy());
    await current.phase('copy', () => current.copyLegacy());
    assert.equal((await current.readLocal('setup.json')).phase, 'migrate');
  });
  const reopened = await createSetupSession(options);
  assert.equal(reopened.checkpoint.phase, 'migrate');
});

test('274 setup preserves the display settings published by a second setup session', async t => {
  const options = await fixture(t);
  const first = await createSetupSession({ ...options, language: 'en' });
  const second = await createSetupSession({ ...options, language: 'es' });
  const directory = path.join(options.mindPath, 'user', 'gui');
  const settings = path.join(directory, 'settings.json');
  let published = false;
  intercept(t, 'mkdir', async (mkdir, target, ...args) => {
    if (target === directory && !published) {
      published = true;
      await second.writeDisplaySettings();
      assert.equal(JSON.parse(await fs.readFile(settings, 'utf8')).language, 'es');
    }
    return mkdir(target, ...args);
  });
  await first.writeDisplaySettings();
  assert.ok(published);
  assert.equal(JSON.parse(await fs.readFile(settings, 'utf8')).language, 'es');
});

test('284 an offline update check preserves a concurrent machine language change', async t => {
  const options = await fixture(t);
  const { mindPath, kitPath, hostname } = options;
  const record = machine(options, { updateCheck: 'daily' });
  await writeMachineRecord(mindPath, hostname, record);
  await fs.writeFile(path.join(mindPath, 'user', 'VERSION'), '1.0.0\n');
  let updated = false;
  intercept(t, 'open', async (open, file, ...args) => {
    if (file === path.join(kitPath, 'package.json') && !updated) {
      updated = true;
      await writeMachineRecord(mindPath, hostname, { ...record, language: 'es' });
    }
    return open(file, ...args);
  });
  const result = await checkForUpdates({ ...options, fetch: false });
  assert.ok(result.checked && updated);
  assert.equal((await readMachineRecord(mindPath, hostname)).record.language, 'es');
});

test('287 old uninstall preserves the newly published machine record and map', async t => {
  const options = await fixture(t);
  const { mindPath, hostname } = options;
  await writeMachineRecord(mindPath, hostname, machine(options));
  const managedFiles = { [path.join(mindPath, 'rules.md')]: hashContent('New rules\n') };
  let published = false;
  await uninstall({ ...options, stopService: async () => {
    await fs.writeFile(path.join(mindPath, 'rules.md'), 'New rules\n');
    await writeMachineRecord(mindPath, hostname, machine(options, { language: 'es', managedFiles }));
    published = true;
  } });
  assert.ok(published);
  const { record } = await readMachineRecord(mindPath, hostname);
  assert.deepEqual([record?.language, record?.managedFiles], ['es', managedFiles]);
});

test('293 a process exit during map replacement preserves the prior managed files', async t => {
  const options = await fixture(t);
  const { mindPath, hostname } = options;
  const managedFiles = { [path.join(mindPath, 'rules.md')]: hashContent('Rules\n') };
  await writeMachineRecord(mindPath, hostname, machine(options, { managedFiles }));
  const recordsModule = new URL('../engine/records.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const [moduleUrl, mindPath, hostname, sidecar] = process.argv.slice(1);
    const { readMachineRecord, writeMachineRecord } = await import(moduleUrl);
    const { record } = await readMachineRecord(mindPath, hostname);
    const rename = fs.rename;
    fs.rename = (from, to) => {
      if (to === sidecar) process.exit(78);
      return rename(from, to);
    };
    syncBuiltinESMExports();
    await writeMachineRecord(mindPath, hostname, { ...record, managedFiles: {} });
  `, recordsModule, mindPath, hostname, machineManagedPath(mindPath, hostname)], { windowsHide: true, encoding: 'utf8', timeout: 30000 });
  assert.ifError(child.error);
  assert.equal(child.status, 78, child.stderr);
  assert.deepEqual((await readMachineRecord(mindPath, hostname)).record.managedFiles, managedFiles);
});
