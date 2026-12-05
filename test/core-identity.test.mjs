import assert from 'node:assert/strict';
import fsPromises, { lstat, mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {
  canonicalJson,
  hashBytes,
  parseTaskId,
  parseUnitId,
  recordHeaders,
  replaceHeader,
  resolvePerson,
  resolveUnit,
  uuidV8,
  validateName,
  validateRole,
} from '../engine/service/identity.mjs';
import {
  assertLocalStaging,
  assertNoLinks,
  defaultMind,
  localCosmic,
  mindKeyFor,
  resolveTarget,
  servicePaths,
} from '../engine/service/paths.mjs';
import {
  atomicWrite,
  checkRevision,
  commitTransaction,
  exclusiveRecord,
  readRecord,
  revisionOf,
  withReceipt,
} from '../engine/service/store.mjs';
import { advanceClock, assertContained, dispose, makeCoreFixture, readEvents } from './core-fixture.mjs';

const KEY = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const REQUEST = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('canonical JSON, ids, and person aliases keep scope and spelling', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: true, c: [1, { z: 1, y: 2 }] } }), '{"a":{"c":[1,{"y":2,"z":1}],"d":true},"b":1}');
  const proto = JSON.parse('{"__proto__":{"hidden":1},"a":1}');
  assert.equal(canonicalJson(proto), '{"__proto__":{"hidden":1},"a":1}');
  assert.notEqual(canonicalJson(proto), canonicalJson(JSON.parse('{"a":1}')));
  assert.throws(() => canonicalJson({ value: Infinity }), { code: 'invalid_json' });
  assert.throws(() => canonicalJson({ value: Number.NaN }), { code: 'invalid_json' });
  let nested = 0;
  for (let depth = 0; depth < 41; depth += 1) nested = { nested };
  assert.throws(() => canonicalJson(nested), { code: 'invalid_json' });
  assert.throws(() => canonicalJson(Array.from({ length: 10001 }, (_, index) => index)), { code: 'invalid_json' });

  const left = uuidV8(['editor', 'blueprint', 'shop', 'docs/flows/boards/cart.json']);
  assert.equal(left, uuidV8(['editor', 'blueprint', 'shop', 'docs/flows/boards/cart.json']));
  assert.notEqual(left, uuidV8(['editor', 'void', 'shop', 'docs/flows/boards/cart.json']));
  assert.match(left, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.throws(() => validateRole('codex'), { code: 'invalid_role' });
  assert.equal(validateRole('executor'), 'executor');
  assert.throws(() => validateName('con.txt'), { code: 'invalid_name' });
  assert.throws(() => validateName('NUL.md'), { code: 'invalid_name' });
  assert.equal(validateName('user-helper'), 'user-helper');

  const shop = parseUnitId('project:shop:Executor');
  const web = parseUnitId('env:web:Executor');
  assert.equal(shop.id, 'project:shop:Executor');
  assert.notEqual(shop.id, web.id);
  assert.equal(parseTaskId('project:shop:029').number, '029');
  assert.equal(resolvePerson('user@DESKTOP').unitId, 'root:master');
  assert.equal(resolvePerson('person:Alias.One'), null);
  assert.equal(resolvePerson('person:Alias.One', { aliases: ['Alias.One'] }).unitId, 'root:master');
  assert.equal(resolvePerson('user-helper'), null);

  const units = [
    { unit: 'Executor', scopeId: 'project:shop' },
    { unit: 'Executor', scopeId: 'env:web' },
    { unit: 'user-helper', scopeId: 'user' },
  ];
  assert.throws(() => resolveUnit('Executor', { units }), { code: 'ambiguous_unit' });
  assert.equal(resolveUnit('executor', { units, scope: { kind: 'project', name: 'shop', environment: 'web' } }).unitId, 'project:shop:Executor');
  assert.equal(resolveUnit('executor', { units, scope: { kind: 'project', name: 'other', environment: 'web' } }).unitId, 'env:web:Executor');
  assert.equal(resolveUnit('user', { units }).unitId, 'root:master');
  assert.equal(resolveUnit('USER', { units }).role, 'master');
  assert.equal(resolveUnit('user-helper', { units }).unitId, 'root:user-helper');
  assert.equal(resolveUnit('user-helper', { units }).legacyScopeId, 'user');
  assert.equal(resolveUnit('Alias.One', { units, aliases: ['Alias.One'] }).unitId, 'root:master');
  assert.equal(resolveUnit('project:shop:Executor', { units }).unit, 'Executor');
});

test('header replacement keeps the final duplicate and the original body bytes', () => {
  const raw = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('lead: old\r\nlead: keep-me\r\nnote: stay\r\n\r\nBody stays\r\n'),
  ]);
  const next = replaceHeader(raw, 'lead', 'new');
  assert.equal(next.subarray(0, 3).toString('hex'), 'efbbbf');
  assert.equal(next.subarray(3).toString('utf8'), 'lead: old\r\nlead: new\r\nnote: stay\r\n\r\nBody stays\r\n');
  assert.equal(recordHeaders(next).headers.get('lead'), 'new');
  assert.ok(next.subarray(next.indexOf('Body stays')).equals(raw.subarray(raw.indexOf('Body stays'))));
  assert.notEqual(hashBytes(Buffer.from('a\n')), hashBytes(Buffer.from('a\r\n')));
});

test('local Cosmic paths reject synced staging and Windows device junctions', async (t) => {
  assert.equal(
    localCosmic({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\example\\AppData\\Local' }, home: 'C:\\Users\\example' }),
    path.win32.resolve('C:\\Users\\example\\AppData\\Local\\Cosmic'),
  );
  assert.equal(
    defaultMind({ platform: 'linux', env: { XDG_DATA_HOME: 'relative' }, home: '/home/example' }),
    path.posix.join('/home/example', '.local', 'share', 'Cosmic', 'onem1nd'),
  );
  assert.equal(
    defaultMind({ platform: 'linux', env: { XDG_DATA_HOME: '/var/data' }, home: '/home/example' }),
    '/home/example/.local/share/Cosmic/onem1nd',
  );
  assert.equal(
    localCosmic({ platform: 'darwin', env: {}, home: '/Users/example' }),
    path.posix.join('/Users/example', 'Library', 'Application Support', 'Cosmic'),
  );
  assert.equal(mindKeyFor('C:\\Cosmic\\Onem1nd', 'win32'), mindKeyFor('c:\\cosmic\\onem1nd', 'win32'));
  assert.notEqual(mindKeyFor('/Cosmic/Onem1nd', 'linux'), mindKeyFor('/Cosmic/onem1nd', 'linux'));
  const legacy = servicePaths({
    platform: 'win32',
    env: { LOCALAPPDATA: 'C:\\Users\\example\\AppData\\Local' },
    home: 'C:\\Users\\example',
    machine: 'DESKTOP',
    mindPath: 'C:\\Users\\example\\OneDrive\\HIVEM1ND', // Compatibility: explicitly selected existing minds retain their location.
  });
  assert.equal(legacy.mind, 'C:\\Users\\example\\OneDrive\\HIVEM1ND'); // Compatibility: explicitly selected existing minds retain their location.
  assert.equal(legacy.staging.startsWith('C:\\Users\\example\\AppData\\Local\\Cosmic\\'), true);

  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const origin = path.join(fixture.root, 'origin');
  const oneDrive = path.join(fixture.root, 'onedrive');
  await mkdir(origin, { recursive: true });
  await mkdir(path.join(oneDrive, 'nested'), { recursive: true });
  await assertLocalStaging(fixture.paths.staging, { origin, oneDrive: [oneDrive] });
  await assert.rejects(assertLocalStaging(origin, { origin }), { code: 'unsafe_staging' });
  await assert.rejects(assertLocalStaging(path.join(oneDrive, 'nested'), { oneDrive: [oneDrive] }), { code: 'unsafe_staging' });
  const stageLink = path.join(fixture.root, 'stage-link');
  await symlink(path.join(oneDrive, 'nested'), stageLink, 'junction');
  await assert.rejects(assertLocalStaging(stageLink, { oneDrive: [oneDrive] }), { code: 'unsafe_staging' });

  const realDirectory = path.join(fixture.root, 'real');
  const linked = path.join(fixture.paths.mind, 'user', 'linked');
  await mkdir(realDirectory, { recursive: true });
  await symlink(realDirectory, linked, 'junction');
  await assert.rejects(assertNoLinks(path.join(linked, 'note.txt')), { code: 'unsafe_path' });
  const actual = path.join(fixture.root, 'actual');
  const linkedRoot = path.join(fixture.root, 'linked-root');
  await mkdir(path.join(actual, 'mind', 'user', 'gui'), { recursive: true });
  await writeFile(path.join(actual, 'mind', 'user', 'gui', 'settings.json'), '{}\n');
  await symlink(actual, linkedRoot, 'junction');
  await assert.rejects(resolveTarget(
    { ...fixture.paths, mind: path.join(linkedRoot, 'mind') },
    { kind: 'mind', path: 'user/gui/settings.json' },
  ), { code: 'unsafe_path' });
  await assert.rejects(atomicWrite(fixture.store, path.join(linked, 'note.txt'), Buffer.from('x')), { code: 'unsafe_path' });
  await assert.rejects(resolveTarget(fixture.paths, { kind: 'project', project: 'shop', path: 'C:/repo/file.txt' }, {
    projects: [{ name: 'shop', localPath: fixture.root, eligible: true }],
  }), { code: 'invalid_path' });
  await assert.rejects(resolveTarget(fixture.paths, { kind: 'project', project: 'missing', path: 'docs/a.txt' }, { projects: [] }), { code: 'project_unavailable' });
  assertContained(fixture);
});

test('absent and stale revisions write nothing, and a retry keeps one record', async (t) => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const missing = path.join(fixture.paths.mind, 'user', 'missing.txt');
  const absent = await readRecord(fixture.store, missing);
  assert.equal(absent.revision, null);
  assert.equal(revisionOf(null), null);
  assert.throws(() => checkRevision(null, 'abc'), (error) => error.code === 'revision_conflict' && error.details.currentRevision === null);

  const target = path.join(fixture.paths.mind, 'user', 'note.txt');
  const first = Buffer.from('one');
  await atomicWrite(fixture.store, target, first);
  const current = await readRecord(fixture.store, target);
  assert.equal(current.revision, hashBytes(first));
  await atomicWrite(fixture.store, target, Buffer.from('two'));
  await assert.rejects(commitTransaction(fixture.store, {
    id: REQUEST,
    entries: [{ resource: 'mind:user/note.txt', recordPath: target, beforeRevision: current.revision, afterBytes: Buffer.from('three'), record: { value: 3 } }],
    response: { status: 200, body: { ok: false } },
    events: [{ name: 'record.written', id: REQUEST }],
  }), { code: 'revision_conflict' });
  assert.equal((await readFile(target)).toString(), 'two');
  assert.equal(readEvents(fixture).length, 0);

  const created = path.join(fixture.paths.mind, 'user', 'created.txt');
  let runs = 0;
  const input = { principal: 'os:desktop', key: KEY, method: 'POST', path: '/notes', body: { value: 1 }, requestId: REQUEST, eventCursor: 'cursor-1' };
  const operation = async (receipt) => {
    runs += 1;
    return commitTransaction(fixture.store, {
      id: receipt.requestId,
      entries: [{ resource: 'mind:user/created.txt', recordPath: created, beforeRevision: null, afterBytes: Buffer.from('one'), record: { value: 1 } }],
      response: { status: 201, body: { id: receipt.requestId, value: 1 } },
      receipt,
      events: [{ name: 'record.written', id: receipt.requestId }],
    });
  };
  const [firstResult, secondResult] = await Promise.all([withReceipt(fixture.store, input, operation), withReceipt(fixture.store, input, operation)]);
  assert.equal(runs, 1);
  assert.equal(firstResult.body.id, REQUEST);
  assert.deepEqual(firstResult.body, secondResult.body);
  assert.equal(readEvents(fixture).length, 1);
  assert.equal((await readRecord(fixture.store, created)).bytes.toString(), 'one');
  await assert.rejects(withReceipt(fixture.store, { ...input, body: { value: 2 } }, operation), { code: 'idempotency_conflict' });
  assert.equal(runs, 1);
  assert.equal((await readFile(created)).toString(), 'one');
  advanceClock(fixture, 24 * 60 * 60 * 1000);
  assertContained(fixture);
});

test('a crash after the first file or before the receipt recovers once', async (t) => {
  const fixture = await makeCoreFixture({ autoRecover: false });
  t.after(() => dispose(fixture));
  const first = path.join(fixture.paths.mind, 'user', 'first.txt');
  const second = path.join(fixture.paths.mind, 'user', 'second.txt');
  const hiddenRequest = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  fixture.store.fault = { afterRenames: 1 };
  await assert.rejects(commitTransaction(fixture.store, {
    id: hiddenRequest,
    entries: [
      { resource: 'mind:user/first.txt', recordPath: first, beforeRevision: null, afterBytes: Buffer.from('A'), record: { part: 1 } },
      { resource: 'mind:user/second.txt', recordPath: second, beforeRevision: null, afterBytes: Buffer.from('B'), record: { part: 2 } },
    ],
    response: { status: 200, body: { id: hiddenRequest } },
    events: [{ name: 'record.written', id: hiddenRequest }],
  }), { code: 'injected_crash' });
  assert.equal((await readFile(first)).toString(), 'A');
  await assert.rejects(readFile(second), { code: 'ENOENT' });
  assert.equal((await readRecord(fixture.store, first)).bytes, null);
  assert.equal(readEvents(fixture).length, 0);
  fixture.store.autoRecover = true;
  const recovered = await readRecord(fixture.store, second);
  assert.equal(recovered.bytes.toString(), 'B');
  assert.equal((await readRecord(fixture.store, first)).bytes.toString(), 'A');
  assert.equal(readEvents(fixture).length, 1);
  await readRecord(fixture.store, first);
  assert.equal(readEvents(fixture).length, 1);

  const receiptTarget = path.join(fixture.paths.mind, 'user', 'receipted.txt');
  const retryRequest = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const retryKey = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  fixture.store.fault = { beforeReceipt: true };
  let runs = 0;
  const input = { principal: 'os:desktop', key: retryKey, method: 'POST', path: '/receipted', body: { value: 1 }, requestId: retryRequest, eventCursor: 'cursor-2' };
  await assert.rejects(withReceipt(fixture.store, input, async (receipt) => {
    runs += 1;
    return commitTransaction(fixture.store, {
      id: receipt.requestId,
      entries: [{ resource: 'mind:user/receipted.txt', recordPath: receiptTarget, beforeRevision: null, afterBytes: Buffer.from('saved'), record: { value: 1 } }],
      response: { status: 201, body: { id: receipt.requestId } },
      receipt,
      events: [{ name: 'record.written', id: receipt.requestId }],
    });
  }), { code: 'injected_crash' });
  assert.equal(runs, 1);
  assert.equal(readEvents(fixture).length, 1);
  const replay = await withReceipt(fixture.store, input, async () => {
    runs += 1;
    throw new Error('retry must not run the operation');
  });
  assert.equal(runs, 1);
  assert.equal(replay.id, retryRequest);
  assert.equal(replay.replayed, true);
  assert.equal(readEvents(fixture).length, 2);
  const conflictRequest = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  const conflictKey = 'abababab-abab-4aba-8aba-abababababab';
  const conflictFirst = path.join(fixture.paths.mind, 'user', 'conflict-first.txt');
  const conflictSecond = path.join(fixture.paths.mind, 'user', 'conflict-second.txt');
  const external = Buffer.from('external edit');
  fixture.store.autoRecover = false;
  fixture.store.fault = { afterRenames: 1 };
  const conflictInput = { principal: 'os:desktop', key: conflictKey, method: 'POST', path: '/pair', body: { both: true }, requestId: conflictRequest, eventCursor: null };
  await assert.rejects(withReceipt(fixture.store, conflictInput, async (receipt) => commitTransaction(fixture.store, {
    id: receipt.requestId,
    entries: [
      { resource: 'mind:user/conflict-first.txt', recordPath: conflictFirst, beforeRevision: null, afterBytes: Buffer.from('after'), record: { part: 1 } },
      { resource: 'mind:user/conflict-second.txt', recordPath: conflictSecond, beforeRevision: null, afterBytes: Buffer.from('after-2'), record: { part: 2 } },
    ],
    response: { status: 200, body: { bothFilesWritten: true } },
    receipt,
    events: [{ name: 'record.written', id: receipt.requestId }],
  })), { code: 'injected_crash' });
  await writeFile(conflictSecond, external);
  fixture.store.autoRecover = true;
  const eventsBefore = readEvents(fixture).length;
  const conflictReplay = await withReceipt(fixture.store, conflictInput, async () => {
    throw new Error('retry must not run the operation');
  });
  assert.equal(conflictReplay.status, 409);
  assert.equal(conflictReplay.replayed, true);
  assert.equal(conflictReplay.body.code, 'revision_conflict');
  assert.equal(conflictReplay.body.requestId, conflictRequest);
  assert.equal(conflictReplay.body.operationId, conflictRequest);
  assert.equal(conflictReplay.body.details.currentRevision, hashBytes(external));
  assert.equal(conflictReplay.body.bothFilesWritten, undefined);
  assert.equal((await readFile(conflictFirst)).toString(), 'after');
  assert.equal((await readFile(conflictSecond)).toString(), 'external edit');
  const conflictJournal = JSON.parse(await readFile(path.join(fixture.paths.localDirectory, 'transactions', `${conflictRequest}.json`), 'utf8'));
  assert.equal(conflictJournal.phase, 'conflict');
  assert.equal(conflictJournal.emitted, false);
  assert.equal(conflictJournal.staged, false);
  assert.equal(conflictJournal.entries[1].afterBytesBase64, Buffer.from('after-2').toString('base64'));
  assert.equal(readEvents(fixture).length, eventsBefore);
  await exclusiveRecord(fixture.store, path.join(fixture.paths.mind, 'user', 'exclusive.txt'), Buffer.from('only'));
  await assert.rejects(exclusiveRecord(fixture.store, path.join(fixture.paths.mind, 'user', 'exclusive.txt'), Buffer.from('again')));
  assert.equal((await readFile(path.join(fixture.paths.mind, 'user', 'exclusive.txt'))).toString(), 'only');
  assertContained(fixture);
});

test('a path check remembers ancestors it already verified', async () => {
  const root = await import('node:os').then(os => os.tmpdir());
  const base = path.join(root, `onem1nd-links-${process.pid}`);
  const shop = path.join(base, 'Web', 'shop');
  const blog = path.join(base, 'Web', 'blog');
  await mkdir(shop, { recursive: true });
  await mkdir(blog, { recursive: true });
  const seen = [];
  const cache = new Set();
  const stat = async item => { seen.push(item); return lstat(item); };
  await assertNoLinks(shop, { cache, stat });
  const drive = path.parse(shop).root;
  assert.ok(seen.includes(drive));
  seen.length = 0;
  await assertNoLinks(blog, { cache, stat });
  assert.equal(seen.includes(drive), false);
  assert.equal(seen.includes(path.join(base, 'Web')), false);
  assert.ok(seen.includes(blog));
});

// Package F6: the check answers for the ancestors with one realpath of the folder; a link made after a passing check is still refused.
test('a link made after a passing check is still refused, at the file and above it', async () => {
  const base = path.join(await realpath(await import('node:os').then(os => os.tmpdir())), `onem1nd-later-links-${process.pid}-${Date.now()}`);
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const folder = path.join(base, 'a', 'b');
  const file = path.join(folder, 'note.txt');
  await mkdir(folder, { recursive: true });
  await writeFile(file, 'x');
  const seen = [];
  await assertNoLinks(file, { stat: async item => { seen.push(item); return lstat(item); } });
  // The folder resolves to its own path, so only the file is looked at.
  assert.deepEqual(seen, [file]);
  // The folder becomes a link after the check.
  await rename(folder, path.join(base, 'a', 'b-real'));
  await symlink(path.join(base, 'a', 'b-real'), folder, kind);
  await assert.rejects(assertNoLinks(file), { code: 'unsafe_path' });
  // A link three folders above the file.
  const deep = path.join(base, 'x', 'y', 'z', 'n.txt');
  await mkdir(path.dirname(deep), { recursive: true });
  await writeFile(deep, 'x');
  await assertNoLinks(deep);
  await rename(path.join(base, 'x'), path.join(base, 'x-real'));
  await symlink(path.join(base, 'x-real'), path.join(base, 'x'), kind);
  await assert.rejects(assertNoLinks(deep), { code: 'unsafe_path' });
  // The last name itself, missing at the first check and a link at the second.
  const leaf = path.join(base, 'leaf');
  await mkdir(path.join(base, 'leaf-real'));
  await assertNoLinks(leaf);
  await symlink(path.join(base, 'leaf-real'), leaf, kind);
  await assert.rejects(assertNoLinks(leaf), { code: 'unsafe_path' });
});

// Package G13: a folder that appears between the first realpath and the lstat that follows is not an error.
async function withRealpath(replacement, run) {
  const original = fsPromises.realpath;
  fsPromises.realpath = replacement(original);
  syncBuiltinESMExports();
  try { return await run(); } finally { fsPromises.realpath = original; syncBuiltinESMExports(); }
}

test('a folder created while the link check runs is not reported as missing', async () => {
  const base = path.join(await realpath(await import('node:os').then(os => os.tmpdir())), `onem1nd-appears-${process.pid}-${Date.now()}`);
  const folder = path.join(base, 'user', 'relay');
  const file = path.join(folder, 'settings-requests');
  await mkdir(base, { recursive: true });
  // The first realpath of the folder finds nothing; the folder is created right after it, before the lstat that asks if it is there.
  let calls = 0;
  await withRealpath(original => async (name, ...args) => {
    if (name !== folder) return original(name, ...args);
    calls++;
    if (calls === 1) {
      const error = Object.assign(new Error('no such file or directory'), { code: 'ENOENT' });
      await mkdir(folder, { recursive: true });
      throw error;
    }
    return original(name, ...args);
  }, async () => assert.equal(await assertNoLinks(file), file));
  assert.equal(calls, 2);
  // A link in that folder's place is still refused when it appears in the same order (the retry sees the junction).
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  const other = path.join(base, 'other', 'relay');
  const real = path.join(base, 'real');
  await mkdir(real, { recursive: true });
  calls = 0;
  await withRealpath(original => async (name, ...args) => {
    if (name !== path.dirname(path.join(other, 'x'))) return original(name, ...args);
    calls++;
    if (calls === 1) {
      const error = Object.assign(new Error('no such file or directory'), { code: 'ENOENT' });
      await mkdir(path.dirname(other), { recursive: true });
      await symlink(real, other, kind);
      throw error;
    }
    return original(name, ...args);
  }, async () => assert.rejects(assertNoLinks(path.join(other, 'x')), { code: 'unsafe_path' }));
  // An ENOENT that realpath repeats while the folder is there is thrown after the whole retry budget of the lookup.
  const stuck = path.join(base, 'stuck');
  await mkdir(stuck);
  calls = 0;
  await withRealpath(original => async (name, ...args) => {
    if (name !== stuck) return original(name, ...args);
    calls++;
    throw Object.assign(new Error('no such file or directory'), { code: 'ENOENT' });
  }, async () => assert.rejects(assertNoLinks(path.join(stuck, 'x')), { code: 'ENOENT' }));
  assert.equal(calls, 4);
  // A transient EPERM from realpath on a folder that is there, on a bare call, is retried and the call passes.
  const busy = path.join(base, 'busy');
  await mkdir(busy);
  calls = 0;
  await withRealpath(original => async (name, ...args) => {
    if (name !== busy) return original(name, ...args);
    if (++calls === 1) throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    return original(name, ...args);
  }, async () => assert.equal(await assertNoLinks(path.join(busy, 'x')), path.join(busy, 'x')));
  assert.equal(calls, 2);
});
