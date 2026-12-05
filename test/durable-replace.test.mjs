import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { atomicWriteFile, hashContent } from '../engine/records.mjs';
import { createSetupSession } from '../engine/setup.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'durable-replace-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function setupOptions(root) {
  return { kitPath: path.resolve(import.meta.dirname, '..'), mindPath: path.join(root, 'mind'),
    homeDir: root, cosmicPath: path.join(root, 'local'), hostname: 'DESK', env: { PATH: '' },
    resume: false, serviceSetup: true, serviceDryRun: false, serviceProtect: false };
}

test('an ordinary reviewed replacement leaves only the complete public file', async t => {
  const root = await fixture(t);
  const file = path.join(root, 'record');
  await writeFile(file, 'reviewed');
  await atomicWriteFile(file, 'planned', { root, expectedHash: hashContent('reviewed') });
  assert.equal(await readFile(file, 'utf8'), 'planned');
  assert.deepEqual(await readdir(root), ['record']);
});

test('opening Location preserves unrelated local setup files and refuses to overwrite them', async t => {
  const options = setupOptions(await fixture(t));
  const directory = (await createSetupSession(options)).localDirectory();
  await mkdir(directory, { recursive: true });
  const draft = path.join(directory, 'setup-draft.json');
  const checkpoint = path.join(directory, 'setup.json');
  const before = Buffer.from('{"sentinel":"retain the existing setup"}\n');
  await writeFile(draft, before);
  await writeFile(checkpoint, before);

  const session = await createSetupSession(options);
  session.currentStep = 2;
  assert.equal((await session.getStep()).id, 'location');
  assert.deepEqual(await readFile(draft), before);
  assert.deepEqual(await readFile(checkpoint), before);
  await assert.rejects(createSetupSession({ ...options, resume: true }), { code: 'checkpoint_changed' });
  await assert.rejects(session.persistDraft(), { code: 'checkpoint_changed' });
  await assert.rejects(session.prepareSetup(), { code: 'checkpoint_changed' });
  assert.deepEqual(await readFile(draft), before);
  assert.deepEqual(await readFile(checkpoint), before);
});

test('a fresh session detects draft and checkpoint revisions written after opening', async t => {
  const options = setupOptions(await fixture(t));
  const first = await createSetupSession(options);
  const second = await createSetupSession(options);
  await second.persistDraft();
  await second.prepareSetup();
  const draft = path.join(second.localDirectory(), 'setup-draft.json');
  const checkpoint = path.join(second.localDirectory(), 'setup.json');
  const draftBytes = await readFile(draft);
  const checkpointBytes = await readFile(checkpoint);
  await assert.rejects(first.persistDraft(), { code: 'checkpoint_changed' });
  await assert.rejects(first.prepareSetup(), { code: 'checkpoint_changed' });
  assert.deepEqual(await readFile(draft), draftBytes);
  assert.deepEqual(await readFile(checkpoint), checkpointBytes);
});

const windowsOnly = { skip: process.platform !== 'win32' };
const UV_FS_O_EXLOCK = 0x10000000;

function outsideAccess(file, draft, operations) {
  const child = `
    const fs = require('node:fs');
    const [file, draft, ...operations] = process.argv.slice(1);
    const result = {};
    for (const operation of operations) {
      try {
        if (operation === 'write') fs.writeFileSync(file, 'outside');
        if (operation === 'read') fs.readFileSync(file);
        if (operation === 'rename') fs.renameSync(draft, file);
        result[operation] = 'accepted';
      } catch (error) { result[operation] = error.code; }
    }
    process.stdout.write(JSON.stringify(result));`;
  return JSON.parse(execFileSync(process.execPath, ['-e', child, file, draft, ...operations],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 }));
}

test(`Windows honours UV_FS_O_EXLOCK 0x10000000 on Node ${process.version}`, windowsOnly, async t => {
  const root = await fixture(t);
  const file = path.join(root, 'record');
  const draft = path.join(root, 'outside');
  await writeFile(file, 'reviewed');
  await writeFile(draft, 'external');
  const held = await fs.open(file, UV_FS_O_EXLOCK);
  try {
    const access = outsideAccess(file, draft, ['write', 'read', 'rename']);
    for (const [operation, code] of Object.entries(access)) {
      assert.ok(['EBUSY', 'EPERM', 'EACCES'].includes(code),
        `UV_FS_O_EXLOCK 0x10000000 on Node ${process.version}: outside ${operation} returned ${code}`);
    }
  } finally { await held.close(); }
  assert.equal(await readFile(file, 'utf8'), 'reviewed');
  assert.deepEqual(outsideAccess(file, draft, ['write', 'read', 'rename']),
    { write: 'accepted', read: 'accepted', rename: 'accepted' });
  assert.equal(await readFile(file, 'utf8'), 'external');
});

test('a second process cannot publish over the reviewed revision during the final check', windowsOnly, async t => {
  const root = await fixture(t);
  const file = path.join(root, 'record');
  const draft = path.join(root, 'outside');
  await writeFile(file, 'reviewed');
  await writeFile(draft, 'external');
  const { open, lstat } = fs;
  let readReviewed = false;
  let publication;
  fs.open = async (name, flags, ...args) => {
    const handle = await open(name, flags, ...args);
    if (name === file) {
      const read = handle.readFile.bind(handle);
      handle.readFile = async (...args) => {
        const bytes = await read(...args);
        readReviewed = bytes.toString() === 'reviewed';
        return bytes;
      };
    }
    return handle;
  };
  fs.lstat = async (name, ...args) => {
    const info = await lstat(name, ...args);
    // Both versions check the public entry after hashing the reviewed bytes.
    if (name === file && readReviewed) publication ??= outsideAccess(file, draft, ['rename']);
    return info;
  };
  syncBuiltinESMExports();
  try {
    await atomicWriteFile(file, 'planned', { root, expectedHash: hashContent('reviewed') });
  } finally {
    fs.open = open;
    fs.lstat = lstat;
    syncBuiltinESMExports();
  }
  assert.equal(await readFile(file, 'utf8'), 'planned');
  assert.ok(['EPERM', 'EBUSY', 'EACCES'].includes(publication?.rename),
    `outside publication returned ${publication?.rename}`);
  assert.equal(await readFile(draft, 'utf8'), 'external');
});

test('a writer already holding the file keeps its revision through a reviewed replace', windowsOnly, async t => {
  const root = await fixture(t);
  const file = path.join(root, 'record');
  await writeFile(file, 'reviewed');
  const script = `
    const fs = require('node:fs');
    const fd = fs.openSync(process.argv[1], 'r+');
    process.stdout.write('ready');
    process.stdin.resume().once('end', () => {
      fs.writeSync(fd, 'external', 0);
      fs.closeSync(fd);
    });`;
  const writer = spawn(process.execPath, ['-e', script, file],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const closed = once(writer, 'close');
  const save = () => atomicWriteFile(file, 'planned', { root, expectedHash: hashContent('reviewed') });
  try {
    const ready = await Promise.race([once(writer.stdout, 'data').then(([bytes]) => bytes.toString()),
      closed.then(([status]) => `closed (${status})`)]);
    assert.equal(ready, 'ready');
    await assert.rejects(save, error => ['EBUSY', 'EPERM', 'EACCES', 'ESTALE'].includes(error.code));
    assert.equal(await readFile(file, 'utf8'), 'reviewed');
  } finally {
    writer.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  }
  assert.equal(await readFile(file, 'utf8'), 'external');
  await assert.rejects(save, { code: 'ESTALE' });
  assert.equal(await readFile(file, 'utf8'), 'external');
  assert.deepEqual(await readdir(root), ['record']);
});

test('a rename retry checks a revision published between attempts', windowsOnly, async t => {
  const root = await fixture(t);
  const file = path.join(root, 'record');
  const draft = path.join(root, 'outside');
  await writeFile(file, 'reviewed');
  await writeFile(draft, 'external');
  const { rename } = fs;
  let attempts = 0;
  fs.rename = (source, target) => {
    if (target === file && ++attempts === 1) {
      assert.deepEqual(outsideAccess(file, draft, ['rename']), { rename: 'accepted' });
      throw Object.assign(new Error('retry the planned rename'), { code: 'EBUSY' });
    }
    return rename(source, target);
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(atomicWriteFile(file, 'planned', { root, expectedHash: hashContent('reviewed') }), { code: 'ESTALE' });
  } finally {
    fs.rename = rename;
    syncBuiltinESMExports();
  }
  assert.equal(attempts, 1);
  assert.equal(await readFile(file, 'utf8'), 'external');
  assert.deepEqual(await readdir(root), ['record']);
});
