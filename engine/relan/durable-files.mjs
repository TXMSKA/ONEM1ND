import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { link, lstat, mkdir, open, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { assertNoLinks } from '../service/paths.mjs';
import { protectBootstrapFiles, protectLocalFile, verifyLocalPermissions } from '../service/security.mjs';

const failures = new WeakSet();
export function durableFileFailure(error) { return failures.has(error); }

// Win32 denies other opens while the replacement check holds its read handle.
const exclusiveReaders = new Map();
export function hasExclusiveReader(file) {
  return process.platform === 'win32' && exclusiveReaders.has(path.resolve(file).toLowerCase());
}

const updates = new Map();
export async function withDurableFileLock(file, operation) {
  const resolved = path.resolve(file);
  const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  const pending = (updates.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
  updates.set(key, pending);
  try { return await pending; }
  finally { if (updates.get(key) === pending) updates.delete(key); }
}

async function retry(operation, beforeAttempt, budget = { retries: 0 }) {
  for (;;) {
    await beforeAttempt?.();
    try { return await operation(); }
    catch (error) {
      if (budget.retries === 3 || durableFileFailure(error) || durableFileFailure(error?.cause)) {
        if (error instanceof Error) failures.add(error);
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 10 * 2 ** budget.retries++));
    }
  }
}

export { retry as retryDurableOperation };

function retrySync(operation) {
  for (let attempt = 0; ; attempt++) {
    try { return operation(); }
    catch (error) {
      if (attempt === 3) {
        if (error instanceof Error) failures.add(error);
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
    }
  }
}

// A positive lookup contradicts an ENOENT from open/unlink. In that case the
// caller cannot safely create a replacement or report a successful removal.
function absent(file) {
  return !fs.lstatSync(file, { throwIfNoEntry: false });
}

export function lstatDurableFileSync(file) {
  return retrySync(() => {
    try { return fs.lstatSync(file); }
    catch (error) {
      if (error.code === 'ENOENT' && absent(file)) return null;
      throw error;
    }
  });
}

export function lstatDurableFile(file) {
  return retry(async () => {
    try { return await lstat(file); }
    catch (error) {
      if (error.code === 'ENOENT' && absent(file)) return null;
      throw error;
    }
  });
}

export function listDurableDirectory(directory, options) {
  return retry(async () => {
    try { return await readdir(directory, options); }
    catch (error) {
      if (error.code === 'ENOENT' && absent(directory)) return [];
      throw error;
    }
  });
}

export function listDurableDirectorySync(directory, options) {
  return retrySync(() => {
    try { return fs.readdirSync(directory, options); }
    catch (error) {
      if (error.code === 'ENOENT' && absent(directory)) return [];
      throw error;
    }
  });
}

export function linkDurableFile(source, destination) {
  return retry(() => link(source, destination));
}

async function checkPath(file, options) {
  // assertNoLinks permits missing components for first-time creation. Preserve a
  // failed lookup on an existing component instead of letting it skip the check.
  let lookupFailure;
  await assertNoLinks(file, { root: options.store?.confineRoot, async stat(component) {
    try { return await lstat(component); }
    catch (error) {
      if (error.code === 'ENOENT' && !absent(component)) lookupFailure = error;
      throw error;
    }
  } });
  if (lookupFailure) throw lookupFailure;
}

async function readLimited(handle, limit, reportedSize) {
  const chunks = [];
  let size = 0;
  while (size < limit) {
    const capacity = Math.min(limit - size, 64 * 1024, size === 0 ? Math.max(1, reportedSize + 1) : Infinity);
    const chunk = Buffer.allocUnsafe(capacity);
    const { bytesRead } = await handle.read(chunk, 0, capacity, null);
    if (!bytesRead) break;
    chunks.push(chunk.subarray(0, bytesRead));
    size += bytesRead;
  }
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size);
}

export async function readDurableFile(file, options = {}, retryBudget) {
  let opened = false;
  return retry(async () => {
    if (options.regularOnly) {
      const entry = await lstat(file).catch(error => {
        if (error.code === 'ENOENT' && absent(file)) return null;
        throw error;
      });
      if (entry && !entry.isFile()) return null;
    }
    await checkPath(file, options);
    let handle;
    const flags = process.platform === 'win32' ? options.flags ?? 'r'
      : (options.flags ?? fs.constants.O_RDONLY) | fs.constants.O_NONBLOCK | fs.constants.O_NOFOLLOW;
    try { handle = await open(file, flags); }
    catch (error) {
      if (!opened && error.code === 'ENOENT' && absent(file)) return null;
      throw error;
    }
    opened = true;
    const exclusive = process.platform === 'win32' && (flags & UV_FS_O_EXLOCK) ? path.resolve(file).toLowerCase() : null;
    if (exclusive) exclusiveReaders.set(exclusive, handle);
    try {
      const info = await handle.stat();
      const accepted = options.validate?.(info);
      if (options.directoryAcl) await verifyLocalPermissions(path.dirname(file), options);
      if (options.privateFile) await verifyLocalPermissions(file, options);
      await options.check?.(file);
      if (accepted === false || options.regularOnly && !info.isFile()) return null;
      let bytes;
      if (options.prefixBytes !== undefined) {
        bytes = await readLimited(handle, options.prefixBytes, info.size);
      } else if (options.maxBytes !== undefined) {
        if (info.size > options.maxBytes) throw options.tooLarge();
        bytes = await readLimited(handle, options.maxBytes + 1, info.size);
        if (bytes.length > options.maxBytes) throw options.tooLarge();
      } else if (options.pages && info.size > options.pages.headerBytes) {
        const { headerBytes, pageBytes, header, page, invalid } = options.pages;
        const frames = [];
        for (let offset = 0; offset < info.size;) {
          const length = offset ? pageBytes : headerBytes;
          const frame = await readLimited(handle, length, length);
          if (frame.length !== length) throw invalid();
          if (!offset) header(frame, info.size);
          else page(frame, offset + length === info.size);
          frames.push(frame);
          offset += length;
        }
        bytes = Buffer.concat(frames);
      } else bytes = options.read ? await options.read(handle) : await handle.readFile();
      if (options.stableRead) {
        const after = await handle.stat();
        if (after.size !== info.size || after.mtimeMs !== info.mtimeMs || bytes.length !== info.size) throw options.stableRead();
      }
      if (options.changed) {
        await checkPath(file, options);
        const current = await lstat(file);
        if (current.dev !== info.dev || current.ino !== info.ino) throw options.changed();
      }
      return bytes;
    } finally {
      try { await handle.close(); } finally {
        if (exclusive && exclusiveReaders.get(exclusive) === handle) exclusiveReaders.delete(exclusive);
      }
    }
  }, undefined, retryBudget);
}

export async function removeDurableFile(file, options = {}) {
  await retry(async () => {
    await checkPath(file, options);
    try { await unlink(file); }
    catch (error) { if (error.code !== 'ENOENT' || !absent(file)) throw error; }
  });
}

// Removes a folder that holds nothing. A folder that still holds anything, and a link, are refused (the error is thrown after the
// same retries as the other helpers); a folder that is not there is already removed.
export async function removeDurableDirectory(directory, options = {}) {
  await retry(async () => {
    await checkPath(directory, options);
    let state;
    try { state = await lstat(directory); }
    catch (error) { if (error.code === 'ENOENT' && absent(directory)) return; throw error; }
    if (state.isSymbolicLink() || !state.isDirectory()) throw Object.assign(new Error('The path is not a plain folder.'), { code: 'ENOTDIR', path: directory });
    try { await rmdir(directory); }
    catch (error) { if (error.code !== 'ENOENT' || !absent(directory)) throw error; }
  });
}

export async function readRequiredDurableFile(file, encoding) {
  const bytes = await readDurableFile(file);
  if (bytes === null) throw Object.assign(new Error('The file does not exist.'), { code: 'ENOENT', path: file });
  return encoding ? bytes.toString(encoding) : bytes;
}

// libuv's Windows exclusive-sharing flag is accepted by open but absent from fs.constants.
const UV_FS_O_EXLOCK = 0x10000000;

async function checkReplacement(file, options, lock = false, previous, retryBudget) {
  let opened;
  const checked = await readDurableFile(file, {
    store: options.store, privateFile: options.privateFile, aclRunner: options.aclRunner,
    flags: lock ? fs.constants.O_RDONLY | UV_FS_O_EXLOCK : undefined,
    changed: lock && options.matchesReplacement ? () => replacementChanged(file) : undefined,
    validate(info) { opened = info; },
    async read(handle) {
      // Path-based callbacks can reopen the destination. Verify their entry
      // is still current once the exclusive handle prevents further changes.
      if (previous !== undefined && (!previous ||
          ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].some(key => previous[key] !== opened[key]))) {
        return false;
      }
      if (lock && options.matchesReplacement) {
        return opened.isFile() && options.matchesReplacement(await handle.readFile());
      }
      // Verify readability without retaining another copy of a pack or a secret.
      const chunk = Buffer.allocUnsafe(64 * 1024);
      try { while ((await handle.read(chunk)).bytesRead) { /* drain */ } }
      finally { chunk.fill(0); }
      return true;
    },
  }, retryBudget);
  if (checked === false || checked === null && (previous || lock && options.matchesReplacement)) {
    throw replacementChanged(file);
  }
  return checked === null ? null : opened;
}

function replacementChanged(file) {
  return Object.assign(new Error(`File changed after preview: ${file}`), { code: 'ESTALE' });
}

export async function renameDurableFile(temporary, file, beforeRename, options = {}) {
  const budget = { retries: 0 };
  await retry(() => rename(temporary, file), async () => {
    const lock = process.platform === 'win32';
    let previous;
    // A caller that validates the complete record can supply the stat from that same read.
    if (options.inspectReplacement) previous = await options.inspectReplacement();
    else if (!lock || options.beforeRename) previous = await checkReplacement(file, options);
    await beforeRename?.();
    if (lock) await checkReplacement(file, options, true, previous, budget);
  }, budget);
}

export async function writeDurableFile(file, bytes, options = {}) {
  const directory = path.dirname(file);
  await retry(async () => {
    await checkPath(file, options);
    await mkdir(directory, { recursive: true, mode: options.directoryMode ?? 0o700 });
    if (options.privateFile) {
      await protectLocalFile(directory, options);
      await verifyLocalPermissions(directory, options);
    }
  });
  // Restart a partial write on a fresh inode. Rename retries keep the same
  // complete, checked inode, and successful rename consumes the temporary.
  const temporary = await retry(async () => {
    const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temp, 'wx', options.mode ?? 0o600);
    try {
      try {
        await handle.writeFile(bytes);
        await handle.sync();
      } finally { await handle.close(); }
      if (options.privateFile) await protectBootstrapFiles(directory, temp, options);
      await options.prepare?.(temp);
      return temp;
    } catch (error) {
      await removeDurableFile(temp, options);
      throw error;
    }
  });
  try {
    const beforeCommit = async () => {
      await retry(async () => {
        if (options.exclusive) await checkPath(file, options);
        await checkPath(temporary, options);
      });
      await options.beforeRename?.();
    };
    if (options.exclusive) {
      // Link publishes the complete inode only if the destination is still free.
      await retry(async () => {
        try { await link(temporary, file); }
        catch (error) {
          // A link can be visible even when its acknowledgement was lost on the last attempt.
          const destination = await lstat(file, { bigint: true }).catch(lookup => {
            if (lookup.code === 'ENOENT') throw error;
            throw lookup;
          });
          const stage = await lstat(temporary, { bigint: true });
          if (!stage.isFile() || stage.ino === 0n || destination.ino !== stage.ino || destination.dev !== stage.dev) throw error;
        }
      }, beforeCommit);
    } else await renameDurableFile(temporary, file, beforeCommit, options);
  } catch (error) {
    await removeDurableFile(temporary, options);
    throw error;
  }
  options.committed?.();
  // The link committed the destination. A leftover .tmp is another name for the same inode.
  if (options.exclusive) await removeDurableFile(temporary, options).catch(() => {});
}

// Vault discovers its installed app synchronously, including while preparing its native ACL helper.
export function readDurableFileSync(file, { limit, flags = 'r' } = {}) {
  let opened = false;
  const tooLarge = new RangeError('File exceeds the read limit');
  for (let attempt = 0; ; attempt++) {
    try {
      let fd;
      const entry = fs.lstatSync(file, { throwIfNoEntry: false });
      if (entry?.isSymbolicLink()) throw new Error('Expected a regular file');
      try { fd = fs.openSync(file, flags); }
      catch (error) {
        if (!opened && error.code === 'ENOENT' && absent(file)) return null;
        throw error;
      }
      opened = true;
      try {
        const info = fs.fstatSync(fd);
        if (!info.isFile() || info.size > limit) throw tooLarge;
        if (limit === undefined) return fs.readFileSync(fd);
        const bytes = Buffer.alloc(limit + 1);
        let count = 0;
        while (count <= limit) {
          const read = fs.readSync(fd, bytes, count, bytes.length - count, null);
          if (!read) break;
          count += read;
        }
        if (count > limit) throw tooLarge;
        return bytes.subarray(0, count);
      } finally { fs.closeSync(fd); }
    } catch (error) {
      if (error === tooLarge) throw error;
      if (attempt === 3) {
        if (error instanceof Error) failures.add(error);
        throw error;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** attempt);
    }
  }
}

// A stat alone cannot bound a growing file. For a backup header, stop at its first newline.
export async function readBoundedDurableText(file, { flags, check, limit, firstLine = false, invalidSize }) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw invalidSize();
  let tooLarge = false;
  const data = await readDurableFile(file, {
    flags, check,
    validate(info) {
      tooLarge = !info.isFile() || !firstLine && info.size > limit;
      return !tooLarge;
    },
    async read(handle) {
      const chunks = [];
      const buffer = Buffer.alloc(Math.min(limit + 1, 4096));
      let count = 0;
      try {
        while (count <= limit) {
          const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, limit + 1 - count), null);
          if (!bytesRead) break;
          const chunk = buffer.subarray(0, bytesRead);
          const end = firstLine ? chunk.indexOf(10) : -1;
          const size = end < 0 ? bytesRead : end;
          count += size;
          if (count > limit) {
            tooLarge = true;
            return null;
          }
          chunks.push(Buffer.from(chunk.subarray(0, size)));
          if (end >= 0) break;
        }
        return Buffer.concat(chunks, count);
      } finally {
        buffer.fill(0);
        for (const chunk of chunks) chunk.fill(0);
      }
    },
  });
  if (tooLarge) throw invalidSize();
  if (data === null) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(data); }
  finally { data.fill(0); }
}

// The native Windows ACL check addresses the path. Reject links before dispatching it.
export function verifyOwnerFileSync(file) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('Expected a regular file');
  if (process.platform !== 'win32') {
    fs.chmodSync(file, 0o600);
    if (info.uid !== process.getuid?.()) throw new Error('Unexpected file owner');
  }
}
