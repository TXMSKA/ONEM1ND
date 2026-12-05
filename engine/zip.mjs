// A bounded ZIP reader and a deterministic ZIP writer, on node:zlib and node:crypto alone. Written after the reader of
// engine/service/looks.mjs and the writer of scripts/build-installer.mjs, which stay as they are.
//
// The reader works on an index first: readZipIndex checks the whole central directory and every local header against the
// limits the caller gives, and returns where each entry's data starts. readZipEntry then takes one entry out of a buffer or
// a file handle. Nothing here writes to disk or follows a path.
import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

export const ZIP_NAME_MAX = 200;
const ZIP32 = 0xffffffff;
const END_SIGNATURE = 0x06054b50;
const DOS_TIME = 0;
const DOS_DATE = (1 << 5) | 1;
const SYMLINK = 0o120000;
const FILE_MODE = 0o100644;
const TYPE_MASK = 0o170000;

export class ZipError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new ZipError(code, message); };
const damaged = () => fail('zip_damaged', 'The archive is damaged.');

function u16(bytes, offset) {
  if (offset < 0 || offset + 2 > bytes.length) damaged();
  return bytes.readUInt16LE(offset);
}

function u32(bytes, offset) {
  if (offset < 0 || offset + 4 > bytes.length) damaged();
  return bytes.readUInt32LE(offset);
}

// The name rules of a widget package: UTF-8 with `/`, no `..` or empty segment, no leading `/`, no `\`, no drive letter, no
// control character, at most 200 characters. A trailing `/` marks a folder and is not part of the checked name.
export function checkZipName(name) {
  if (typeof name !== 'string' || name.length < 1) fail('zip_name', 'An entry has no name.');
  if (name.length > ZIP_NAME_MAX) fail('zip_name', `An entry name is longer than ${ZIP_NAME_MAX} characters.`);
  const shown = name.length > 40 ? `${name.slice(0, 40)}...` : name;
  if (/[\u0000-\u001f\u007f-\u009f]/.test(name)) fail('zip_name', 'An entry name has a control character.');
  if (name.includes('\\')) fail('zip_name', `The entry name "${shown}" has a backslash.`);
  if (name.startsWith('/')) fail('zip_name', `The entry name "${shown}" starts with a slash.`);
  if (/^[A-Za-z]:/.test(name)) fail('zip_name', `The entry name "${shown}" starts with a drive letter.`);
  const text = name.endsWith('/') ? name.slice(0, -1) : name;
  if (text === '') fail('zip_name', 'An entry has no name.');
  for (const part of text.split('/')) {
    if (part === '' || part === '.' || part === '..') fail('zip_name', `The entry name "${shown}" leaves the archive.`);
  }
  return name;
}

function decodeName(raw) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return fail('zip_name', 'An entry name is not valid UTF-8.');
  }
}

function rejectZip64Extra(extra) {
  let offset = 0;
  while (offset < extra.length) {
    if (offset + 4 > extra.length) damaged();
    const id = extra.readUInt16LE(offset);
    const size = extra.readUInt16LE(offset + 2);
    if (id === 1) fail('zip_zip64', 'The archive uses ZIP64.');
    offset += 4 + size;
    if (offset > extra.length) damaged();
  }
}

// The end record. Exactly one signature may sit where an end record can be, so a comment that hides a second one is refused.
function endRecord(bytes) {
  if (bytes.length < 22) fail('zip_not_zip', 'The file is not a ZIP archive.');
  const first = Math.max(0, bytes.length - (22 + 65535));
  const valid = [];
  const seen = [];
  for (let offset = bytes.length - 22; offset >= first; offset -= 1) {
    if (bytes.readUInt32LE(offset) !== END_SIGNATURE) continue;
    seen.push(offset);
    if (offset + 22 + bytes.readUInt16LE(offset + 20) === bytes.length) valid.push(offset);
  }
  if (valid.length === 0) fail('zip_not_zip', 'The file is not a ZIP archive.');
  if (valid.length > 1) fail('zip_second_end', 'The archive hides a second end record.');
  const [end] = valid;
  if (seen.some((offset) => offset > end)) fail('zip_second_end', 'The archive hides a second end record in its comment.');
  return end;
}

// Reads the whole index of an archive. `limits`: { maxBytes, maxEntries, maxTotal } (each optional, none by default).
export function readZipIndex(bytes, limits = {}) {
  const zip = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (limits.maxBytes !== undefined && zip.length > limits.maxBytes) fail('zip_too_large', 'The archive is larger than it may be.');
  const end = endRecord(zip);
  if (end >= 20 && zip.readUInt32LE(end - 20) === 0x07064b50) fail('zip_zip64', 'The archive uses ZIP64.');
  const disk = u16(zip, end + 4);
  const directoryDisk = u16(zip, end + 6);
  const diskEntries = u16(zip, end + 8);
  const count = u16(zip, end + 10);
  const directorySize = u32(zip, end + 12);
  const directoryOffset = u32(zip, end + 16);
  if ([disk, directoryDisk, diskEntries, count].includes(0xffff) || directorySize === ZIP32 || directoryOffset === ZIP32) fail('zip_zip64', 'The archive uses ZIP64.');
  if (disk !== 0 || directoryDisk !== 0 || diskEntries !== count) fail('zip_multi_disk', 'An archive in several parts is not accepted.');
  if (limits.maxEntries !== undefined && count > limits.maxEntries) fail('zip_too_many', `The archive has more than ${limits.maxEntries} entries.`);
  if (directoryOffset + directorySize !== end) damaged();
  const entries = [];
  const names = new Set();
  const ranges = [];
  let total = 0;
  let cursor = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (u32(zip, cursor) !== 0x02014b50) damaged();
    const madeBy = u16(zip, cursor + 4);
    const flags = u16(zip, cursor + 8);
    const method = u16(zip, cursor + 10);
    const crc = u32(zip, cursor + 16);
    const compressedSize = u32(zip, cursor + 20);
    const size = u32(zip, cursor + 24);
    const nameLength = u16(zip, cursor + 28);
    const extraLength = u16(zip, cursor + 30);
    const commentLength = u16(zip, cursor + 32);
    const diskStart = u16(zip, cursor + 34);
    const external = u32(zip, cursor + 38);
    const localOffset = u32(zip, cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end) damaged();
    if (flags & 0x1 || flags & 0x40 || flags & 0x2000) fail('zip_encrypted', 'The archive has an encrypted entry.');
    if (method !== 0 && method !== 8) fail('zip_method', 'The archive uses a compression that is not allowed.');
    if (compressedSize === ZIP32 || size === ZIP32 || localOffset === ZIP32 || diskStart === 0xffff) fail('zip_zip64', 'The archive uses ZIP64.');
    if (diskStart !== 0) fail('zip_multi_disk', 'An archive in several parts is not accepted.');
    rejectZip64Extra(zip.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength));
    const name = checkZipName(decodeName(zip.subarray(cursor + 46, cursor + 46 + nameLength)));
    const folder = name.endsWith('/');
    const unixType = (madeBy >>> 8) === 3 ? (external >>> 16) & TYPE_MASK : 0;
    if (unixType === SYMLINK || (external & 0x400) !== 0) fail('zip_link', `The entry "${name.slice(0, 40)}" is a link.`);
    if (!folder && (external & 0x10 || unixType === 0o040000)) fail('zip_name', `The entry "${name.slice(0, 40)}" is a folder without a closing slash.`);
    if (folder && (size !== 0 || compressedSize > 2 || crc !== 0)) fail('zip_name', `The folder "${name.slice(0, 40)}" has content of its own.`);
    const key = (folder ? name.slice(0, -1) : name).toLowerCase();
    if (names.has(key)) fail('zip_duplicate', `The name "${name.slice(0, 40)}" is repeated, with or without capital letters.`);
    names.add(key);
    total += size;
    if (limits.maxTotal !== undefined && total > limits.maxTotal) fail('zip_too_large', 'The entries are larger than they may be once unpacked.');
    if (zip.readUInt32LE(localOffset) !== 0x04034b50 || localOffset >= directoryOffset) damaged();
    const localFlags = u16(zip, localOffset + 6);
    if (localFlags & 0x1 || localFlags & 0x40 || localFlags & 0x2000) fail('zip_encrypted', 'The archive has an encrypted entry.');
    if (u16(zip, localOffset + 8) !== method || localFlags !== flags) damaged();
    const localCrc = u32(zip, localOffset + 14);
    const localCompressed = u32(zip, localOffset + 18);
    const localSize = u32(zip, localOffset + 22);
    if (localCompressed === ZIP32 || localSize === ZIP32) fail('zip_zip64', 'The archive uses ZIP64.');
    // With a data descriptor (bit 3) the local fields may be zero; otherwise they must match the central directory.
    const deferred = (flags & 0x8) !== 0 && localCrc === 0 && localCompressed === 0 && localSize === 0;
    if (!deferred && (localCrc !== crc || localCompressed !== compressedSize || localSize !== size)) damaged();
    const localNameLength = u16(zip, localOffset + 26);
    const localExtraLength = u16(zip, localOffset + 28);
    const localName = zip.subarray(localOffset + 30, localOffset + 30 + localNameLength);
    if (localNameLength !== nameLength || localName.length !== nameLength || !localName.equals(zip.subarray(cursor + 46, cursor + 46 + nameLength))) damaged();
    rejectZip64Extra(zip.subarray(localOffset + 30 + localNameLength, localOffset + 30 + localNameLength + localExtraLength));
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + compressedSize;
    if (dataEnd > directoryOffset) damaged();
    for (const range of ranges) if (localOffset < range.end && dataEnd > range.start) damaged();
    ranges.push({ start: localOffset, end: dataEnd });
    entries.push({ name, folder, method, compressedSize, size, crc, offset: dataOffset });
    cursor = next;
  }
  if (cursor !== directoryOffset + directorySize) damaged();
  return { entries, total };
}

async function bytesOf(source, offset, length) {
  if (Buffer.isBuffer(source)) {
    if (offset < 0 || offset + length > source.length) damaged();
    return source.subarray(offset, offset + length);
  }
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await source.read(out, done, length - done, offset + done);
    if (bytesRead === 0) damaged();
    done += bytesRead;
  }
  return out;
}

// The bytes of one stored entry from `start` for `length` bytes, read from the buffer or the file by offset alone.
export async function readZipSpan(source, entry, start, length) {
  if (entry.method !== 0) fail('zip_method', 'Only a stored entry can be read by range.');
  if (start < 0 || length < 0 || start + length > entry.size) damaged();
  return bytesOf(source, entry.offset + start, length);
}

// One entry whole: a stored one is sliced, a deflated one is inflated with its declared size as the ceiling, and the CRC is checked.
export async function readZipEntry(source, entry) {
  if (entry.folder) return Buffer.alloc(0);
  const raw = await bytesOf(source, entry.offset, entry.compressedSize);
  let output;
  if (entry.method === 0) {
    if (raw.length !== entry.size) damaged();
    output = Buffer.from(raw);
  } else {
    try {
      output = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.size) });
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') fail('zip_size', 'An entry is larger than it says.');
      return damaged();
    }
  }
  if (output.length !== entry.size) fail('zip_size', 'An entry is not the size it says.');
  if ((crc32(output) >>> 0) !== entry.crc) fail('zip_crc', 'An entry does not match its checksum.');
  return output;
}

export function zipCrc(bytes) {
  return crc32(bytes) >>> 0;
}

// Writes the archive of `files`, a list of { name, bytes, store }. A file is deflated unless `store`. The date and the
// attributes are fixed, so the same files in the same order give the same bytes.
export function writeZip(files) {
  if (!Array.isArray(files)) throw new ZipError('zip_name', 'The archive needs a list of files.');
  const seen = new Set();
  const entries = files.map((file) => {
    const name = checkZipName(file.name);
    if (name.endsWith('/')) fail('zip_name', 'A folder is not written; only files are.');
    const key = name.toLowerCase();
    if (seen.has(key)) fail('zip_duplicate', `The name "${name.slice(0, 40)}" is repeated, with or without capital letters.`);
    seen.add(key);
    const data = Buffer.isBuffer(file.bytes) ? file.bytes : Buffer.from(file.bytes ?? []);
    const method = file.store === true ? 0 : 8;
    const stored = method === 8 ? deflateRawSync(data) : data;
    if (stored.length > ZIP32 || data.length > ZIP32) fail('zip_too_large', 'An entry is too large for a ZIP archive.');
    return { name: Buffer.from(name, 'utf8'), data, stored, method, crc: crc32(data) >>> 0 };
  });
  if (entries.length > 65534) fail('zip_too_many', 'The archive has too many entries.');
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0x0800, 6);
    header.writeUInt16LE(entry.method, 8);
    header.writeUInt16LE(DOS_TIME, 10);
    header.writeUInt16LE(DOS_DATE, 12);
    header.writeUInt32LE(entry.crc, 14);
    header.writeUInt32LE(entry.stored.length, 18);
    header.writeUInt32LE(entry.data.length, 22);
    header.writeUInt16LE(entry.name.length, 26);
    header.writeUInt16LE(0, 28);
    chunks.push(header, entry.name, entry.stored);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(0x0314, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0x0800, 8);
    record.writeUInt16LE(entry.method, 10);
    record.writeUInt16LE(DOS_TIME, 12);
    record.writeUInt16LE(DOS_DATE, 14);
    record.writeUInt32LE(entry.crc, 16);
    record.writeUInt32LE(entry.stored.length, 20);
    record.writeUInt32LE(entry.data.length, 24);
    record.writeUInt16LE(entry.name.length, 28);
    record.writeUInt32LE((FILE_MODE << 16) >>> 0, 38);
    record.writeUInt32LE(offset, 42);
    central.push(record, entry.name);
    offset += 30 + entry.name.length + entry.stored.length;
    if (offset > ZIP32) fail('zip_too_large', 'The archive is too large for a ZIP archive.');
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIGNATURE, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, directory, end]);
}
