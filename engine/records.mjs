import {
  readDurableFile, writeDurableFile, lstatDurableFile, retryDurableOperation, listDurableDirectory,
  withDurableFileLock, linkDurableFile, removeDurableFile,
} from './relan/durable-files.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readlink, realpath, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const FENCE = '```json';
const machineSnapshots = new WeakMap();

export function parseFrontmatter(text) {
  const normalized = String(text).replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return { attributes: {}, body: normalized, rawLines: [] };
  }

  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) {
    return { attributes: {}, body: normalized, rawLines: [] };
  }

  const rawLines = normalized.slice(4, end).split('\n');
  const attributes = {};
  for (const line of rawLines) {
    const separator = line.indexOf(':');
    if (separator <= 0 || /^\s/.test(line)) continue;
    attributes[line.slice(0, separator).trim()] = line.slice(separator + 1).trim();
  }

  return {
    attributes,
    rawLines,
    body: normalized.slice(end + 5),
  };
}

export function serializeFrontmatter(parsed, { allowedKeys, additions = {} } = {}) {
  const permitted = allowedKeys ? new Set(allowedKeys) : null;
  const attributes = { ...parsed.attributes, ...additions };
  const emitted = new Set();
  const lines = [];

  for (const line of parsed.rawLines ?? []) {
    const separator = line.indexOf(':');
    if (separator <= 0 || /^\s/.test(line)) continue;
    const key = line.slice(0, separator).trim();
    if (permitted && !permitted.has(key)) continue;
    if (!(key in attributes) || emitted.has(key)) continue;
    lines.push(`${key}: ${attributes[key]}`);
    emitted.add(key);
  }

  for (const [key, value] of Object.entries(attributes)) {
    if (permitted && !permitted.has(key)) continue;
    if (emitted.has(key) || value === undefined || value === null) continue;
    lines.push(`${key}: ${value}`);
    emitted.add(key);
  }

  if (lines.length === 0) return parsed.body;
  return `---\n${lines.join('\n')}\n---\n${parsed.body}`;
}

export function hashContent(content) {
  return createHash('sha256').update(content).digest('hex');
}

// Machines that share one mind check the kit out with different line endings, so a text file
// is the same file under either one. Binary content has no such forms and keeps its bytes.
export function hashLineEndingForms(content) {
  const text = decodeText(content);
  if (text === null) return null;
  const lf = text.replace(/\r\n/g, '\n');
  return { lf: hashContent(lf), crlf: hashContent(lf.replaceAll('\n', '\r\n')) };
}

function decodeText(content) {
  if (typeof content === 'string') return content;
  if (content.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return null;
  }
}

export function parseMachineRecord(text) {
  const normalized = String(text).replace(/\r\n/g, '\n');
  const [header = ''] = normalized.split(/\n\n/, 1);
  const record = {
    machine: '',
    mind: '',
    language: 'en',
    updateCheck: 'off',
    lastCheck: '',
    keepExistingPreferences: true,
    setup: 1,
    agents: [],
    paths: [],
    excluded: [],
    draft: {},
    managedFiles: {},
  };

  for (const line of header.split('\n')) {
    const separator = line.indexOf(':');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (key === 'machine') record.machine = value;
    if (key === 'mind') record.mind = value;
    if (key === 'language') record.language = value === 'es' ? 'es' : 'en';
    if (key === 'update-check') record.updateCheck = value;
    if (key === 'last-check') record.lastCheck = value;
    if (key === 'preferences-first') record.keepExistingPreferences = value !== 'no';
    if (key === 'setup') record.setup = value === 'done' ? 'done' : Number(value) || 1;
  }

  record.agents = parseListSection(normalized, 'Agents').map((line) => {
    const separator = line.indexOf(':');
    return {
      name: separator === -1 ? line : line.slice(0, separator).trim(),
      mode: separator === -1 ? 'on-demand' : line.slice(separator + 1).trim(),
    };
  });
  record.paths = parseListSection(normalized, 'Paths').map((line) => {
    const separator = line.indexOf(':');
    return {
      name: separator === -1 ? line : line.slice(0, separator).trim(),
      path: separator === -1 ? '' : line.slice(separator + 1).trim(),
    };
  });
  record.excluded = parseListSection(normalized, 'Excluded');
  record.draft = parseJsonSection(normalized, 'Setup Draft', {});
  record.managedFiles = parseJsonSection(normalized, 'Managed Files', {});
  return record;
}

export function serializeMachineRecord(record) {
  const lines = [
    `machine: ${record.machine}`,
    `mind: ${record.mind}`,
    `language: ${record.language === 'es' ? 'es' : 'en'}`,
    `update-check: ${record.updateCheck || 'off'}`,
    `last-check: ${record.lastCheck || ''}`,
    `preferences-first: ${record.keepExistingPreferences === false ? 'no' : 'yes'}`,
    `setup: ${record.setup === 'done' ? 'done' : Number(record.setup) || 1}`,
    '',
    '## Agents',
    ...sortByName(record.agents ?? []).map((agent) => `- ${agent.name}: ${agent.mode}`),
    '',
    '## Paths',
    ...(record.paths ?? []).map((entry) => `- ${entry.name}: ${entry.path}`),
    '',
    '## Excluded',
    ...(record.excluded ?? []).map((item) => `- ${item}`),
  ];

  if (record.setup !== 'done' && Object.keys(record.draft ?? {}).length > 0) {
    lines.push('', '## Setup Draft', FENCE, JSON.stringify(record.draft, null, 2), '```');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

// The managed map lives beside the machine file. A machine file written before that split
// still carries it in a `## Managed Files` section, which is read until the next write moves it.
export async function readManagedFiles(machineFilePath, fallback = {}) {
  const jsonPath = machineFilePath.replace(/\.md$/i, '') + '.managed.json';
  const text = await readTextIfPresent(jsonPath);
  return parseManagedFiles(text, fallback);
}

function parseManagedFiles(text, fallback) {
  if (text === null) return fallback;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export async function readMachineRecord(mindPath, hostname) {
  const filePath = machineRecordPath(mindPath, hostname);
  const text = await readTextIfPresent(filePath);
  if (text === null) return { filePath, record: null };
  const record = parseMachineRecord(text);
  record.managedFiles = await readManagedFiles(filePath, record.managedFiles);
  machineSnapshots.set(record, { filePath, record: structuredClone(record) });
  return { filePath, record };
}

// The other machines of a mind record the kit copies they installed into it, so a file that
// matches one of those records was written by an install and is not the user's own.
export async function readPeerManagedFiles(mindPath, hostname) {
  const directory = path.dirname(machineManagedPath(mindPath, hostname));
  const entries = await listDurableDirectory(directory, { withFileTypes: true });
  const own = hostname.toLowerCase();
  const peers = entries
    .filter((entry) => entry.isFile())
    .map((entry) => /^(.+)\.managed\.json$/.exec(entry.name)?.[1])
    .filter((name) => name && name.toLowerCase() !== own);
  return Promise.all(peers.map((name) => readManagedFiles(path.join(directory, `${name}.md`))));
}

export function withMachineRecordLock(filePath, operation) {
  return withDurableFileLock(`${filePath}.record-group`, operation);
}

function mergeChanges(previous, proposed, current, filePath) {
  const merged = { ...current };
  for (const key of new Set([...Object.keys(previous), ...Object.keys(proposed)])) {
    if (isDeepStrictEqual(previous[key], proposed[key])) continue;
    if (!isDeepStrictEqual(current[key], previous[key]) && !isDeepStrictEqual(current[key], proposed[key])) {
      throw new Error(`Machine record changed during this operation: ${filePath} (${key})`);
    }
    if (Object.hasOwn(proposed, key)) merged[key] = proposed[key];
    else delete merged[key];
  }
  return merged;
}

export async function writeMachineRecord(mindPath, hostname, record, { previous, writeManaged = true } = {}) {
  const filePath = machineRecordPath(mindPath, hostname);
  const snapshot = machineSnapshots.get(record);
  if (previous === undefined && snapshot && path.relative(filePath, snapshot.filePath) === '') previous = snapshot.record;
  return withMachineRecordLock(filePath, async () => {
    const existing = await readTextIfPresent(filePath);
    const current = existing === null ? null : parseMachineRecord(existing);
    if (current && current.machine !== hostname) {
      throw new Error(`Refusing to replace an unrecognized machine record: ${filePath}`);
    }
    if (previous !== undefined && Boolean(previous) !== Boolean(current)) {
      throw new Error(`Machine record changed during this operation: ${filePath}`);
    }
    const fields = parseMachineRecord(serializeMachineRecord(record));
    const merged = previous
      ? mergeChanges(parseMachineRecord(serializeMachineRecord(previous)), fields, current, filePath)
      : fields;

    // Move an inline ownership map before removing it from the machine file.
    if (writeManaged) {
      const managedPath = machineManagedPath(mindPath, hostname);
      const text = await readTextIfPresent(managedPath);
      const currentMap = parseManagedFiles(text, current?.managedFiles ?? {});
      const managed = previous
        ? mergeChanges(previous.managedFiles ?? {}, record.managedFiles ?? {}, currentMap, managedPath)
        : record.managedFiles ?? {};
      const json = `${JSON.stringify(managed, null, 2)}\n`;
      if (text !== json && (text !== null || Object.keys(managed).length > 0)) {
        await writeTextRevision(managedPath, text, json, mindPath);
      }
    }
    const content = serializeMachineRecord(merged);
    if (content !== existing) {
      await writeTextRevision(filePath, existing, content, mindPath);
    }
    machineSnapshots.set(record, { filePath, record: { ...fields, managedFiles: { ...record.managedFiles } } });
    return filePath;
  });
}

export function writeTextRevision(filePath, previous, content, root) {
  const options = previous === null ? { overwrite: false } : { expectedHash: hashContent(previous) };
  return atomicWriteFile(filePath, content, { root, ...options });
}

export function machineRecordPath(mindPath, hostname) {
  return path.join(path.resolve(mindPath), 'user', 'machines', `${safeSegment(hostname, 'hostname')}.md`);
}

export function machineManagedPath(mindPath, hostname) {
  return path.join(path.resolve(mindPath), 'user', 'machines', `${safeSegment(hostname, 'hostname')}.managed.json`);
}

export function machineReportPath(mindPath, hostname) {
  return path.join(path.resolve(mindPath), 'user', 'machines', `${safeSegment(hostname, 'hostname')}.report.md`);
}

export function machineSettingsPath(mindPath, hostname) {
  return path.join(path.resolve(mindPath), 'user', 'machines', safeSegment(hostname, 'hostname'), 'settings.json');
}

// Removes the link itself, never what it points at, so a junction left by an older setup
// can be replaced without touching the folder behind it.
export async function removeSymbolicLink(root, target, expectedTarget) {
  const destination = path.resolve(target);
  assertWithin(path.resolve(root), destination);
  const state = await lstatDurableFile(destination);
  if (!state && expectedTarget === undefined) return null;
  if (!state) throw staleFile(destination);
  if (!state.isSymbolicLink()) throw new Error(`Refusing to remove a path that is not a symbolic link: ${destination}`);
  const linkTarget = await readlink(destination);
  if (expectedTarget !== undefined && linkTarget !== expectedTarget) throw staleFile(destination);
  const retired = await detachEntry(destination);
  if (!retired) throw staleFile(destination);
  try {
    if (await readlink(retired) !== linkTarget) throw staleFile(destination);
    await unlinkLink(retired);
  } catch (error) {
    await restoreDetached(retired, destination);
    throw error;
  }
  return { path: destination, target: linkTarget };
}

export async function restoreSymbolicLink(link) {
  if (!link?.target) throw new Error(`Cannot restore a link with no recorded target: ${link?.path}`);
  await symlink(link.target, link.path, process.platform === 'win32' ? 'junction' : undefined);
}

function staleFile(file) {
  return Object.assign(new Error(`File changed after preview: ${file}`), { code: 'ESTALE' });
}

async function matchesFileHash(file, expectedHash) {
  let opened;
  const bytes = await readDurableFile(file, {
    regularOnly: true, validate(info) { opened = info; }, stableRead: () => staleFile(file),
  });
  if (!bytes || hashContent(bytes) !== expectedHash) return false;
  const current = await lstatDurableFile(file);
  return current?.isFile() && current.dev === opened.dev && current.ino === opened.ino &&
    current.size === opened.size && current.mtimeMs === opened.mtimeMs && current.ctimeMs === opened.ctimeMs;
}

async function detachEntry(file) {
  const retired = `${file}.${randomUUID()}.retired`;
  return retryDurableOperation(async () => {
    // A previous rename may have committed before its acknowledgement failed.
    if (await lstatDurableFile(retired)) return retired;
    try { await rename(file, retired); }
    catch (error) {
      if (error.code === 'ENOENT' && !await lstatDurableFile(retired) && !await lstatDurableFile(file)) return null;
      throw error;
    }
    return retired;
  });
}

async function unlinkLink(file) {
  try { await unlink(file); }
  catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EISDIR') throw error;
    await rmdir(file);
  }
}

async function restoreDetached(retired, file) {
  try {
    const state = await lstatDurableFile(retired);
    if (state?.isSymbolicLink()) {
      await restoreSymbolicLink({ path: file, target: await readlink(retired) });
      await unlinkLink(retired);
    } else {
      await linkDurableFile(retired, file);
      await removeDurableFile(retired);
    }
  } catch (cause) {
    throw new Error(`Could not restore ${file}. Check the captured entry at ${retired}.`, { cause });
  }
}

export async function removeFileIfHash(file, expectedHash) {
  return withDurableFileLock(file, async () => {
    if (!await matchesFileHash(file, expectedHash)) return false;
    // Retire the exact directory entry captured by rename. A later save at
    // the original name is independent, even if a removal has to be retried.
    const retired = await detachEntry(file);
    if (!retired) return false;
    try {
      if (await matchesFileHash(retired, expectedHash)) {
        await removeDurableFile(retired);
        return true;
      }
    } catch (error) {
      await restoreDetached(retired, file);
      throw error;
    }
    await restoreDetached(retired, file);
    return false;
  });
}

export async function atomicWriteFile(filePath, content, { root, overwrite = true, prepare, expectedHash } = {}) {
  const destination = path.resolve(filePath);
  const selectedRoot = path.resolve(root ?? path.dirname(destination));
  assertWithin(selectedRoot, destination);
  await retryDurableOperation(() => ensureSafeDirectory(selectedRoot, path.dirname(destination)));

  const current = await lstatDurableFile(destination);
  if (current?.isSymbolicLink()) throw new Error(`Refusing to write through a symbolic link: ${destination}`);
  if (current && !current.isFile()) throw new Error(`Refusing to replace a non-file path: ${destination}`);
  if (current && !overwrite) throw Object.assign(new Error(`File already exists: ${destination}`), { code: 'EEXIST' });

  const options = { exclusive: !overwrite, prepare };
  if (expectedHash !== undefined) {
    if (process.platform === 'win32' && overwrite) {
      options.matchesReplacement = bytes => hashContent(bytes) === expectedHash;
    } else {
      options.beforeRename = async () => {
        if (!await matchesFileHash(destination, expectedHash)) throw staleFile(destination);
      };
    }
  }
  return withDurableFileLock(destination, () => writeDurableFile(destination, content, options));
}

export async function readTextIfPresent(filePath) {
  const bytes = await readDurableFile(filePath);
  return bytes?.toString('utf8') ?? null;
}

export function assertWithin(root, target) {
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))) return;
  throw new Error(`Path escapes the selected destination: ${target}`);
}

export async function assertSafePath(root, target, { allowMissing = true } = {}) {
  const selectedRoot = path.resolve(root);
  const destination = path.resolve(target);
  assertWithin(selectedRoot, destination);

  const rootState = await lstatDurableFile(selectedRoot);
  if (!rootState) {
    if (allowMissing) return destination;
    throw new Error(`Path does not exist: ${selectedRoot}`);
  }
  if (rootState.isSymbolicLink()) throw new Error(`Refusing to use a symbolic destination: ${selectedRoot}`);
  if (!rootState.isDirectory()) throw new Error(`Destination root is not a directory: ${selectedRoot}`);

  const canonicalRoot = await realpath(selectedRoot);
  const segments = path.relative(selectedRoot, destination).split(path.sep).filter(Boolean);
  let cursor = selectedRoot;
  for (const [index, segment] of segments.entries()) {
    cursor = path.join(cursor, segment);
    const state = await lstatDurableFile(cursor);
    if (!state) {
      if (allowMissing) return destination;
      throw new Error(`Path does not exist: ${cursor}`);
    }
    if (state.isSymbolicLink()) throw new Error(`Refusing to use a symbolic destination: ${cursor}`);
    const isTarget = index === segments.length - 1;
    if (!state.isDirectory() && !(isTarget && state.isFile())) {
      throw new Error(`Destination component is not a directory or regular file: ${cursor}`);
    }
    assertWithin(canonicalRoot, await realpath(cursor));
  }
  return destination;
}

export async function unsafeDestinationReason(root, target) {
  const selectedRoot = path.resolve(root);
  const destination = path.resolve(target);
  try {
    assertWithin(selectedRoot, destination);
  } catch (error) {
    return error.message;
  }

  const rootState = await lstatDurableFile(selectedRoot);
  if (rootState?.isSymbolicLink()) return `Destination root is a symbolic link: ${selectedRoot}`;
  if (rootState && !rootState.isDirectory()) return `Destination root is not a directory: ${selectedRoot}`;
  if (!rootState) return null;

  const relativeParent = path.relative(selectedRoot, path.dirname(destination));
  let cursor = selectedRoot;
  for (const segment of relativeParent.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const state = await lstatDurableFile(cursor);
    if (!state) return null;
    if (state.isSymbolicLink()) return `Destination component is a symbolic link: ${cursor}`;
    if (!state.isDirectory()) return `Destination component is not a directory: ${cursor}`;
  }
  return null;
}

export async function ensureSafeDirectory(root, directory) {
  const selectedRoot = path.resolve(root);
  const destination = path.resolve(directory);
  assertWithin(selectedRoot, destination);

  const rootState = await lstatDurableFile(selectedRoot);
  if (rootState?.isSymbolicLink()) throw new Error(`Refusing to use a symbolic destination: ${selectedRoot}`);
  if (rootState && !rootState.isDirectory()) throw new Error(`Destination is not a directory: ${selectedRoot}`);
  if (!rootState) await mkdir(selectedRoot, { recursive: true });
  const canonicalRoot = await realpath(selectedRoot);

  const relative = path.relative(selectedRoot, destination);
  let cursor = selectedRoot;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, segment);
    const state = await lstatDurableFile(cursor);
    if (state?.isSymbolicLink()) throw new Error(`Refusing to use a symbolic destination: ${cursor}`);
    if (state && !state.isDirectory()) throw new Error(`Destination component is not a directory: ${cursor}`);
    if (!state) await mkdir(cursor);
    assertWithin(canonicalRoot, await realpath(cursor));
  }
}

function parseListSection(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp(`(?:^|\\n)## ${escaped}\\n([\\s\\S]*?)(?=\\n## |$)`));
  if (!match) return [];
  return match[1].split('\n').map((line) => line.match(/^-\s+(.+)$/)?.[1]?.trim()).filter(Boolean);
}

function parseJsonSection(text, name, fallback) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = '(?:^|\\n)## ' + escaped + '\\n```json\\n([\\s\\S]*?)\\n```(?=\\n|$)';
  const match = text.match(new RegExp(pattern));
  if (!match) return fallback;
  try {
    return JSON.parse(match[1]);
  } catch {
    return fallback;
  }
}

function safeSegment(value, label) {
  const segment = String(value ?? '').trim();
  if (!segment || segment === '.' || segment === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(segment)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return segment;
}

function sortByName(values) {
  return [...values].sort((left, right) => left.name.localeCompare(right.name));
}
