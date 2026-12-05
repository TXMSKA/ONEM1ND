import assert from 'node:assert/strict';
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { ZIP_NAME_MAX, ZipError, readZipEntry, readZipIndex, readZipSpan, writeZip } from '../engine/zip.mjs';

const text = (value) => Buffer.from(value, 'utf8');

// One entry as stored in an archive built by hand: `stored` is what the archive holds, `data` what it unpacks to.
function item(name, data, { method = 0, ...over } = {}) {
  const bytes = Buffer.isBuffer(data) ? data : text(data);
  return { name, data: bytes, stored: method === 8 ? deflateRawSync(bytes) : bytes, method, ...over };
}

// An archive written by hand so that each field can be made wrong. Every field has an override.
function archive(list, { comment = Buffer.alloc(0), end = {} } = {}) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of list) {
    const name = text(entry.name);
    const crc = entry.crc ?? (crc32(entry.data) >>> 0);
    const size = entry.size ?? entry.data.length;
    const compressed = entry.csize ?? entry.stored.length;
    const flags = entry.flags ?? 0x0800;
    const extra = entry.extra ?? Buffer.alloc(0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(entry.method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, entry.stored);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(entry.madeBy ?? 0x0314, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(entry.method, 10);
    record.writeUInt32LE(crc, 16);
    record.writeUInt32LE(compressed, 20);
    record.writeUInt32LE(size, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt16LE(extra.length, 30);
    record.writeUInt32LE(entry.external ?? ((0o100644 << 16) >>> 0), 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, name, extra);
    offset += 30 + name.length + entry.stored.length;
  }
  const directory = Buffer.concat(central);
  const record = Buffer.alloc(22);
  record.writeUInt32LE(0x06054b50, 0);
  record.writeUInt16LE(end.disk ?? 0, 4);
  record.writeUInt16LE(end.directoryDisk ?? 0, 6);
  record.writeUInt16LE(end.diskEntries ?? list.length, 8);
  record.writeUInt16LE(end.entries ?? list.length, 10);
  record.writeUInt32LE(end.size ?? directory.length, 12);
  record.writeUInt32LE(end.offset ?? offset, 16);
  record.writeUInt16LE(comment.length, 20);
  return Buffer.concat([...chunks, directory, record, comment]);
}

const refused = (bytes, code, limits) => assert.throws(() => readZipIndex(bytes, limits), (error) => error instanceof ZipError && error.code === code, code);

test('a written archive reads back: names, methods, sizes and the data of every entry', async (context) => {
  const html = text('<p>hello</p>'.repeat(40));
  const sound = Buffer.from(Array.from({ length: 300 }, (_, index) => (index * 7) % 256));
  const bytes = writeZip([
    { name: 'index.html', bytes: html },
    { name: 'sounds/click.mp3', bytes: sound, store: true },
    { name: 'empty.txt', bytes: Buffer.alloc(0) },
    { name: 'naïve/ü.txt', bytes: text('unicode') },
  ]);
  const { entries, total } = readZipIndex(bytes);
  assert.deepEqual(entries.map((entry) => [entry.name, entry.method, entry.size, entry.folder]), [
    ['index.html', 8, html.length, false],
    ['sounds/click.mp3', 0, sound.length, false],
    ['empty.txt', 8, 0, false],
    ['naïve/ü.txt', 8, 7, false],
  ]);
  assert.equal(total, html.length + sound.length + 7);
  assert.ok(entries[0].compressedSize < html.length, 'text is deflated');
  assert.equal(entries[1].compressedSize, sound.length, 'a stored entry is not compressed');
  assert.deepEqual(await readZipEntry(bytes, entries[0]), html);
  assert.deepEqual(await readZipEntry(bytes, entries[1]), sound);
  assert.deepEqual(await readZipEntry(bytes, entries[2]), Buffer.alloc(0));
  assert.equal((await readZipEntry(bytes, entries[3])).toString('utf8'), 'unicode');

  const dir = await mkdtemp(path.join(os.tmpdir(), 'onem1nd-zip-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'a.zip');
  await writeFile(file, bytes);
  const handle = await open(file, 'r');
  context.after(() => handle.close());
  assert.deepEqual(await readZipEntry(handle, entries[0]), html, 'a deflated entry is read from a file handle');
  assert.deepEqual(await readZipEntry(handle, entries[1]), sound, 'a stored entry is read from a file handle');
  assert.deepEqual(await readZipSpan(handle, entries[1], 10, 20), sound.subarray(10, 30), 'a span of a stored entry is read by offset');
  assert.deepEqual(await readZipSpan(bytes, entries[1], 0, 0), Buffer.alloc(0));
  await assert.rejects(readZipSpan(bytes, entries[0], 0, 4), { code: 'zip_method' }, 'a deflated entry has no span');
  await assert.rejects(readZipSpan(bytes, entries[1], 290, 20), { code: 'zip_damaged' }, 'a span past the entry');
});

test('the same files give the same bytes, with the UTF-8 name flag and a fixed date and mode', () => {
  const files = [{ name: 'index.html', bytes: text('<p>a</p>') }, { name: 'a/b.png', bytes: Buffer.from([1, 2, 3]), store: true }];
  const first = writeZip(files);
  const second = writeZip(files.map((file) => ({ ...file })));
  assert.deepEqual(first, second);
  assert.notDeepEqual(first, writeZip([...files].reverse()), 'the order is the caller\'s');
  assert.equal(first.readUInt16LE(6), 0x0800, 'the local header says UTF-8');
  assert.equal(first.readUInt16LE(10), 0, 'the time is fixed');
  assert.equal(first.readUInt16LE(12), (1 << 5) | 1, 'the date is fixed');
  const centralAt = first.readUInt32LE(first.length - 6);
  assert.equal(first.readUInt16LE(centralAt + 8), 0x0800);
  assert.equal(first.readUInt32LE(centralAt + 38) >>> 16, 0o100644, 'the mode is fixed');
});

test('writeZip refuses the names the reader refuses, and a repeated name', () => {
  for (const name of ['../a', '/a', 'a\\b', 'C:a', 'a\u0007b', 'a/../b', 'a//b', './a', '', 'x'.repeat(ZIP_NAME_MAX + 1), 'dir/']) {
    assert.throws(() => writeZip([{ name, bytes: text('x') }]), (error) => error instanceof ZipError && error.code === 'zip_name', JSON.stringify(name));
  }
  assert.doesNotThrow(() => writeZip([{ name: 'x'.repeat(ZIP_NAME_MAX), bytes: text('x') }]));
  assert.throws(() => writeZip([{ name: 'A.txt', bytes: text('x') }, { name: 'a.TXT', bytes: text('y') }]), { code: 'zip_duplicate' });
});

test('an archive with ZIP64 in any of its three places is refused', () => {
  const base = archive([item('a.txt', 'x')]);
  refused(archive([item('a.txt', 'x')], { end: { entries: 0xffff, diskEntries: 0xffff } }), 'zip_zip64');
  refused(archive([item('a.txt', 'x')], { end: { offset: 0xffffffff } }), 'zip_zip64');
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  refused(Buffer.concat([base.subarray(0, base.length - 22), locator, base.subarray(base.length - 22)]), 'zip_zip64');
  const extra = Buffer.alloc(12);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(8, 2);
  refused(archive([item('a.txt', 'x', { extra })]), 'zip_zip64');
});

test('an archive in several parts, or with an encrypted entry, or a method other than stored and deflated is refused', () => {
  refused(archive([item('a.txt', 'x')], { end: { disk: 1 } }), 'zip_multi_disk');
  refused(archive([item('a.txt', 'x')], { end: { directoryDisk: 2 } }), 'zip_multi_disk');
  refused(archive([item('a.txt', 'x'), item('b.txt', 'y')], { end: { diskEntries: 1 } }), 'zip_multi_disk');
  refused(archive([item('a.txt', 'x', { flags: 0x0801 })]), 'zip_encrypted');
  refused(archive([item('a.txt', 'x', { flags: 0x0840 })]), 'zip_encrypted');
  refused(archive([item('a.txt', 'x', { method: 9 })]), 'zip_method');
  refused(archive([item('a.txt', 'x', { method: 12 })]), 'zip_method');
  refused(archive([item('a.txt', 'x', { method: 1 })]), 'zip_method');
});

test('every name the plan refuses is refused by the reader', () => {
  for (const name of ['../a.txt', 'a/../b.txt', '/a.txt', 'a\\b.txt', 'C:a.txt', 'c:/a.txt', 'a\u0001b.txt', 'a\u007fb.txt', 'a//b.txt', './a.txt', 'a/./b.txt', `${'x'.repeat(ZIP_NAME_MAX - 3)}.txt1`]) {
    refused(archive([item(name, 'x')]), 'zip_name');
  }
  readZipIndex(archive([item(`${'x'.repeat(ZIP_NAME_MAX - 4)}.txt`, 'x')]));
  refused(archive([item('a.txt', 'x'), item('A.TXT', 'y')]), 'zip_duplicate');
  refused(archive([item('dir/', ''), item('DIR', 'y')]), 'zip_duplicate');
});

test('a name that is not UTF-8 is refused', () => {
  const bytes = archive([item('abc.txt', 'x')]);
  const at = bytes.indexOf(text('abc.txt'));
  const bad = Buffer.from(bytes);
  bad[at] = 0xff;
  bad[bytes.indexOf(text('abc.txt'), at + 1)] = 0xff;
  refused(bad, 'zip_name');
});

test('a folder is allowed only empty, and a link or a folder posing as a file is refused', () => {
  const folder = readZipIndex(archive([item('assets/', ''), item('assets/a.txt', 'x')])).entries;
  assert.deepEqual(folder.map((entry) => [entry.name, entry.folder]), [['assets/', true], ['assets/a.txt', false]]);
  refused(archive([item('assets/', 'content')]), 'zip_name');
  refused(archive([item('assets/', '', { size: 5 })]), 'zip_name');
  refused(archive([item('assets/', '', { crc: 1 })]), 'zip_name');
  refused(archive([item('assets/', '', { crc: 0xffffffff }), item('assets/a.txt', 'x')]), 'zip_name');
  refused(archive([item('link.txt', 'target', { external: (0o120777 << 16) >>> 0 })]), 'zip_link');
  refused(archive([item('link.txt', 'target', { madeBy: 0x0a00, external: 0x400 })]), 'zip_link');
  refused(archive([item('dir', '', { external: (0o040755 << 16) >>> 0 })]), 'zip_name');
  refused(archive([item('dir', '', { madeBy: 0x0a00, external: 0x10 })]), 'zip_name');
});

test('a wrong checksum and a declared size that is not the real one are caught when the entry is read', async () => {
  const wrongCrc = archive([item('a.txt', 'hello', { crc: 123 })]);
  const [entry] = readZipIndex(wrongCrc).entries;
  await assert.rejects(readZipEntry(wrongCrc, entry), { code: 'zip_crc' });
  const stored = archive([item('a.txt', 'hello', { method: 0, crc: 1 })]);
  await assert.rejects(readZipEntry(stored, readZipIndex(stored).entries[0]), { code: 'zip_crc' }, 'a stored entry has its checksum read too');

  const real = text('a'.repeat(1000));
  const smaller = archive([item('a.txt', real, { method: 8, size: 10, crc: crc32(real) >>> 0 })]);
  await assert.rejects(readZipEntry(smaller, readZipIndex(smaller).entries[0]), { code: 'zip_size' }, 'inflating stops at the declared size');
  const larger = archive([item('a.txt', real, { method: 8, size: 5000, crc: crc32(real) >>> 0 })]);
  await assert.rejects(readZipEntry(larger, readZipIndex(larger).entries[0]), { code: 'zip_size' });
  const lie = archive([item('a.txt', 'hello', { method: 0, size: 3 })]);
  await assert.rejects(readZipEntry(lie, readZipIndex(lie).entries[0]), (error) => error instanceof ZipError);
  const garbage = archive([{ name: 'a.txt', data: text('hello'), stored: Buffer.from([0xff, 0xff, 0xff, 0xff]), method: 8 }]);
  await assert.rejects(readZipEntry(garbage, readZipIndex(garbage).entries[0]), { code: 'zip_damaged' });
});

test('the limits of the caller: size of the file, number of entries, total once unpacked', () => {
  const bytes = writeZip([{ name: 'a.txt', bytes: text('x'.repeat(10)) }, { name: 'b.txt', bytes: text('y'.repeat(10)) }]);
  assert.equal(readZipIndex(bytes, { maxBytes: bytes.length, maxEntries: 2, maxTotal: 20 }).entries.length, 2);
  refused(bytes, 'zip_too_large', { maxBytes: bytes.length - 1 });
  refused(bytes, 'zip_too_many', { maxEntries: 1 });
  refused(bytes, 'zip_too_large', { maxTotal: 19 });
});

test('a second end record, in the comment or beside the first, is refused', () => {
  const base = archive([item('a.txt', 'x')]);
  const end = base.subarray(base.length - 22);
  const second = Buffer.from(end);
  const hidden = Buffer.from(base);
  hidden.writeUInt16LE(22, hidden.length - 2);
  refused(Buffer.concat([hidden, second]), 'zip_second_end');
  refused(archive([item('a.txt', 'x')], { comment: Buffer.concat([text('note '), Buffer.from([0x50, 0x4b, 0x05, 0x06]), text('xxxxxxxxxxxxxxxxxxxxxx')]) }), 'zip_second_end');
  assert.equal(readZipIndex(archive([item('a.txt', 'x')], { comment: text('an ordinary comment') })).entries.length, 1, 'a plain comment is fine');
});

test('a truncated or damaged archive is refused', () => {
  const bytes = writeZip([{ name: 'a.txt', bytes: text('x'.repeat(100)) }, { name: 'b.txt', bytes: text('y'.repeat(100)) }]);
  refused(bytes.subarray(0, bytes.length - 5), 'zip_not_zip');
  refused(bytes.subarray(0, 10), 'zip_not_zip');
  refused(Buffer.alloc(0), 'zip_not_zip');
  refused(text('This is not a ZIP archive at all, only some plain text of a fair length.'), 'zip_not_zip');
  refused(archive([item('a.txt', 'x')], { end: { offset: 5 } }), 'zip_damaged');
  refused(archive([item('a.txt', 'x')], { end: { entries: 2, diskEntries: 2 } }), 'zip_damaged');
  const cut = Buffer.from(bytes);
  cut.writeUInt32LE(0, cut.readUInt32LE(cut.length - 6));
  refused(cut, 'zip_damaged');
  const local = Buffer.from(bytes);
  local.writeUInt32LE(7, 18);
  refused(local, 'zip_damaged');
});
