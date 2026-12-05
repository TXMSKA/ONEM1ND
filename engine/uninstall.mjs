import { readDurableFile, readRequiredDurableFile, lstatDurableFile, listDurableDirectory, retryDurableOperation } from './relan/durable-files.mjs';
import { readdir, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadAdapters, resolveAdapterPaths } from './discovery.mjs';
import { OWNED_RULE_MODES, autoRuleLine } from './install.mjs';
import { atomicWriteFile, hashContent, machineManagedPath, machineRecordPath, machineReportPath, readMachineRecord, removeFileIfHash, withMachineRecordLock } from './records.mjs';
import { removeOwnedRegistration } from './service/install.mjs';
import { defaultMind, mindKeyFor } from './service/paths.mjs';

const MANAGED_FILE_MODIFIED_REASON = 'The ONEM1ND-managed file was modified after installation.';
const SYMLINK_REASON = 'The path is a symbolic link and is not managed by ONEM1ND.';
const REPLACED_REASON = 'The installation changed during uninstall.';
// Setup keeps its checkpoint, proof and draft for one M1ND in this machine's local service folder.
const SETUP_STATE_FILES = ['setup.json', 'setup-proof.json', 'setup-draft.json', 'additionals.json'];
// A migrated copy records the 2.x M1ND it came from; that M1ND is never written, so nothing inside it is removed.
const LEGACY_CLOSURE = path.join('.migration', 'legacy-closure.json');

export async function uninstall(options = {}) {
  const mindPath = path.resolve(requireValue(options.mindPath, 'mindPath'));
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const hostname = String(options.hostname ?? os.hostname()).trim();
  if (!hostname) throw new Error('hostname is required');
  const env = options.env ?? process.env;
  const dryRun = options.dryRun === true;
  const removeMindRequested = options.removeMind === true;

  const removed = [];
  const updated = [];
  const kept = [];
  const warnings = [];

  const machinePath = machineRecordPath(mindPath, hostname);
  const { record, machineFiles, setupFiles } = await withMachineRecordLock(machinePath, async () => {
    const machineFiles = await snapshotFiles([machineReportPath(mindPath, hostname), machineManagedPath(mindPath, hostname), machinePath]);
    const { record } = await readMachineRecord(mindPath, hostname);
    if (!record) return { record };
    const setupFiles = await snapshotFiles(setupStatePaths({ mindPath, hostname, env, homeDir, cosmicPath: options.cosmicPath }));
    return { record, machineFiles, setupFiles };
  });
  if (!record) {
    warnings.push(`No machine record exists for ${hostname} at ${mindPath}.`);
    return { action: 'uninstall', removed, kept, relay: [], warnings };
  }

  let serviceLocationKnown = true;
  try {
    const registration = await removeOwnedRegistration({
      mindPath, hostname, env, homeDir, cosmicPath: options.cosmicPath, platform: options.platform,
      dryRun, run: options.registrationRunner ?? options.serviceRunner ?? null,
      query: options.registrationQuery ?? options.serviceQuery,
      uid: options.uid,
    });
    if (registration.kept) kept.push(registration.kept);
    removed.push(...(registration.removedPaths ?? (registration.removedPath ? [registration.removedPath] : [])));
  } catch (error) {
    if (error?.code !== 'invalid_path') throw error;
    serviceLocationKnown = false;
  }
  if (!dryRun && serviceLocationKnown) {
    const stop = options.stopService ?? (await import('./service/service.mjs')).stopConfiguredService;
    await stop({ ...options, mindPath, hostname, env, homeDir });
  }
  return withMachineRecordLock(machinePath, async () => {
    if (!(await sameRevisions(machineFiles))) {
      kept.push({ path: machinePath, reason: REPLACED_REASON });
      return { action: 'uninstall', dryRun, removed, updated, kept, relay: [], warnings };
    }
    // A checkpoint left behind would reopen a later setup of this M1ND at Ready with nothing installed.
    await removeSnapshots(setupFiles, dryRun, removed, kept);

    const managedFiles = record.managedFiles ?? {};
    const cleanupDirectories = new Set();
    const startMenuRoots = new Set();
    const legacySource = await migrationSource(mindPath);
    let legacyKept = 0;

    for (const [filePath, expectedHash] of Object.entries(managedFiles)) {
      const resolved = path.resolve(filePath);
      if (isWithin(mindPath, resolved) || normalizePath(resolved) === normalizePath(machinePath)) continue;
      if (legacySource && isWithin(legacySource, resolved)) {
        legacyKept += 1;
        continue;
      }
      const folder = path.dirname(resolved), parent = path.dirname(folder);
      const startMenuShortcut = path.basename(resolved).toLowerCase() === 'onem1nd.lnk' && path.basename(folder).toLowerCase() === 'cosmic'
        && path.basename(parent).toLowerCase() === 'programs';
      if (startMenuShortcut) startMenuRoots.add(normalizePath(parent));
      const outcome = await removeManagedFile(resolved, expectedHash, dryRun);
      if (outcome === 'missing') {
        if (startMenuShortcut) cleanupDirectories.add(folder);
        continue;
      }
      if (outcome === 'symlink') {
        kept.push({ path: resolved, reason: SYMLINK_REASON });
        continue;
      }
      if (outcome === 'modified') {
        kept.push({ path: resolved, reason: MANAGED_FILE_MODIFIED_REASON });
        continue;
      }
      removed.push(resolved);
      cleanupDirectories.add(path.dirname(resolved));
    }

    const adapters = await loadAdapters({});
    const adaptersById = new Map(adapters.map((adapter) => [adapter.id, adapter]));
    const bases = new Set([normalizePath(homeDir), ...startMenuRoots]);
    for (const agent of record.agents ?? []) {
      const adapter = adaptersById.get(agent.name);
      if (!adapter) continue;
      const resolvedPaths = resolveAdapterPaths(adapter, { homeDir, env });
      bases.add(normalizePath(resolvedPaths.skillsBase));
      if (resolvedPaths.rulesBase) bases.add(normalizePath(resolvedPaths.rulesBase));
    }

    const ruleLine = autoRuleLine(mindPath);
    for (const agent of record.agents ?? []) {
      if (agent.mode !== 'auto') continue;
      const adapter = adaptersById.get(agent.name);
      if (!adapter?.rules || OWNED_RULE_MODES.has(adapter.rules.mode)) continue;
      const { rulesPath, rulesBase } = resolveAdapterPaths(adapter, { homeDir, env });
      const outcome = await removeRuleLine(rulesPath, rulesBase, ruleLine, dryRun);
      if (outcome === 'symlink') kept.push({ path: rulesPath, reason: SYMLINK_REASON });
      else if (outcome === 'modified') kept.push({ path: rulesPath, reason: MANAGED_FILE_MODIFIED_REASON });
      else if (outcome === 'removed') updated.push(rulesPath);
    }

    if (legacyKept > 0) warnings.push(`${legacyKept} files inside the previous M1ND at ${legacySource} were left untouched.`);
    const relay = await removeRelayEntries({ homeDir, env, mindPath, dryRun });
    if (!dryRun) await removeEmptyDirectories(cleanupDirectories, bases, startMenuRoots);

    const eligibility = removeMindRequested ? await checkMindRemovable(mindPath, hostname, record, machineFiles) : null;
    if (!(await sameRevisions(machineFiles))) {
      kept.push({ path: machinePath, reason: REPLACED_REASON });
      return { action: 'uninstall', dryRun, removed, updated, kept, relay, warnings };
    }
    if (eligibility?.removable) {
      if (dryRun || await removeMindFolder(eligibility, machineFiles)) removed.push(mindPath);
      else kept.push({ path: mindPath, reason: 'Files changed during uninstall.' });
    } else {
      await removeSnapshots(machineFiles, dryRun, removed, kept);
      if (eligibility) kept.push({ path: mindPath, reason: eligibility.reason });
    }

    return { action: 'uninstall', dryRun, removed, updated, kept, relay, warnings };
  });
}

async function migrationSource(mindPath) {
  const bytes = await readDurableFile(path.join(mindPath, LEGACY_CLOSURE));
  if (bytes === null) return null;
  const sourcePath = JSON.parse(bytes)?.sourcePath;
  return typeof sourcePath === 'string' && path.isAbsolute(sourcePath) ? path.resolve(sourcePath) : null;
}

// The folder is the one setup writes: an explicit Cosmic root, or the parent of the default M1ND.
function setupStatePaths({ mindPath, hostname, env, homeDir, cosmicPath }) {
  let cosmic;
  try {
    cosmic = cosmicPath ? path.resolve(cosmicPath) : path.dirname(defaultMind({ platform: process.platform, env, home: homeDir }));
  } catch (error) {
    if (error?.code === 'invalid_path') return [];
    throw error;
  }
  const directory = path.join(cosmic, 'onem1nd-service', mindKeyFor(mindPath, process.platform), hostname);
  return SETUP_STATE_FILES.map(name => path.join(directory, name));
}

async function snapshotFiles(paths) {
  const files = new Map();
  for (const file of paths) {
    const state = await lstatDurableFile(file);
    const unsafe = state && (!state.isFile() || await findSymlinkAncestor(file));
    const bytes = state && !unsafe ? await readDurableFile(file) : null;
    files.set(file, { state, unsafe, hash: bytes === null ? null : hashContent(bytes) });
  }
  return files;
}

async function sameRevisions(files) {
  for (const [file, { state }] of files) {
    const current = await lstatDurableFile(file);
    if (!sameRevision(current, state)) return false;
  }
  return true;
}

function sameRevision(current, expected) {
  return current?.dev === expected?.dev && current?.ino === expected?.ino &&
    current?.ctimeMs === expected?.ctimeMs && current?.mtimeMs === expected?.mtimeMs && current?.size === expected?.size;
}

async function removeSnapshots(files, dryRun, removed, kept) {
  for (const [file, { state, unsafe, hash }] of files) {
    if (unsafe) kept.push({ path: file, reason: SYMLINK_REASON });
    else if (hash !== null) {
      if (sameRevision(await lstatDurableFile(file), state) && (dryRun || await removeFileIfHash(file, hash))) removed.push(file);
      else kept.push({ path: file, reason: REPLACED_REASON });
    }
  }
}

// A stable kit or legacy mind copy is owned only when its explicit mind argument matches this mind.
async function removeRelayEntries({ homeDir, env, mindPath, dryRun }) {
  const { RELAY_CLIENTS, relayEntryPointsAt, relayEntryPresent, unconfigureRelayClient } = await import('./relay/config.mjs');
  const results = [];
  for (const client of RELAY_CLIENTS) {
    try {
      if (await relayEntryPointsAt({ client, homeDir, env, mindPath })) {
        if (!dryRun) await unconfigureRelayClient({ client, homeDir, env, mindPath });
        results.push({ client, status: 'removed' });
      } else {
        results.push({ client, status: await relayEntryPresent({ client, homeDir, env }) ? 'elsewhere' : 'none' });
      }
    } catch (error) {
      results.push({ client, status: 'failed', reason: error.message });
    }
  }
  return results;
}

async function removeManagedFile(filePath, expectedHash, dryRun) {
  if (await findSymlinkAncestor(filePath)) return 'symlink';
  const state = await lstatDurableFile(filePath);
  if (!state) return 'missing';
  if (state.isSymbolicLink() || !state.isFile()) return 'symlink';
  if (!dryRun) return await removeFileIfHash(filePath, expectedHash) ? 'clean' : 'modified';
  const content = await readDurableFile(filePath);
  return content !== null && hashContent(content) === expectedHash ? 'clean' : 'modified';
}

async function removeRuleLine(rulesPath, rulesBase, line, dryRun) {
  if (await findSymlinkAncestor(rulesPath)) return 'symlink';
  const state = await lstatDurableFile(rulesPath);
  if (!state) return 'missing';
  if (state.isSymbolicLink() || !state.isFile()) return 'symlink';
  const bytes = await readRequiredDurableFile(rulesPath);
  const content = bytes.toString('utf8');
  const withoutLine = removeExactLine(content, line);
  if (withoutLine === content) return 'absent';
  if (!dryRun) {
    try { await atomicWriteFile(rulesPath, withoutLine, { root: rulesBase, expectedHash: hashContent(bytes) }); }
    catch (error) { if (error?.code === 'ESTALE') return 'modified'; throw error; }
  }
  return 'removed';
}

function removeExactLine(content, line) {
  let output = '';
  for (const match of content.matchAll(/([^\r\n]*)(\r\n|\n|$)/g)) {
    if (match[0] === '') break;
    if (match[1] !== line) output += match[0];
  }
  return output;
}

async function removeEmptyDirectories(directories, bases, stopAt) {
  // Deepest first, so a folder is looked at after the folders inside it are gone.
  const queue = [...directories].sort((left, right) => path.resolve(right).length - path.resolve(left).length);
  const processed = new Set();
  while (queue.length > 0) {
    const directory = path.resolve(queue.shift());
    const key = normalizePath(directory);
    if (processed.has(key)) continue;
    processed.add(key);
    if (stopAt.has(key)) continue;
    const withinBase = [...bases].some((base) => key !== base && isWithin(base, directory));
    if (!withinBase) continue;
    const state = await lstatDurableFile(directory);
    if (!state || state.isSymbolicLink() || !state.isDirectory()) continue;
    const entries = await readdir(directory).catch(() => null);
    if (!entries || entries.length > 0) continue;
    await rmdir(directory).catch((error) => {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTEMPTY') throw error;
    });
    queue.push(path.dirname(directory));
  }
}

async function checkMindRemovable(mindPath, hostname, record, machineFiles) {
  const machinesDir = path.join(mindPath, 'user', 'machines');
  const machineEntries = await listDurableDirectory(machinesDir, { withFileTypes: true });
  const ownRecordName = normalizePath(`${hostname}.md`);
  const otherMachines = machineEntries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md') && !entry.name.toLowerCase().endsWith('.report.md'))
    .map((entry) => entry.name)
    .filter((name) => normalizePath(name) !== ownRecordName);
  if (otherMachines.length > 0) {
    return { removable: false, reason: `Other machine records exist: ${otherMachines.sort().join(', ')}.` };
  }

  const managedByNormalizedPath = new Map(Object.entries(record.managedFiles ?? {}).map(([entryPath, hash]) => [normalizePath(entryPath), hash]));
  const machineHashes = new Map([...machineFiles].map(([file, { hash }]) => [normalizePath(file), hash]));
  const migrationsPath = normalizePath(path.join(mindPath, 'user', 'MIGRATIONS'));
  const extras = [];
  const files = new Map();
  const directories = [];
  await walk(mindPath);
  if (extras.length > 0) {
    const shown = extras.slice(0, 5).join(', ');
    return { removable: false, reason: `User data exists beyond what the installer created: ${shown}${extras.length > 5 ? ', ...' : ''}.` };
  }
  return { removable: true, files, directories };

  async function walk(directory) {
    if (await findSymlinkAncestor(directory)) {
      extras.push(directory);
      return;
    }
    for (const entry of await listDurableDirectory(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        extras.push(entryPath);
        continue;
      }
      if (entry.isDirectory()) {
        await walk(entryPath);
        continue;
      }
      const key = normalizePath(entryPath);
      const managedHash = machineHashes.has(key) ? machineHashes.get(key) : managedByNormalizedPath.get(key);
      if (!entry.isFile() || (key !== migrationsPath && !managedHash)) {
        extras.push(entryPath);
        continue;
      }
      const bytes = await readDurableFile(entryPath, { regularOnly: true });
      if (bytes === null) continue;
      const hash = hashContent(bytes);
      if (key !== migrationsPath && hash !== managedHash) extras.push(entryPath);
      else if (!machineHashes.has(key)) files.set(entryPath, hash);
    }
    directories.push(directory);
  }
}

async function removeMindFolder({ files, directories }, machineFiles) {
  for (const [file, hash] of files) {
    if (!(await removeFileIfHash(file, hash)) && await lstatDurableFile(file)) return false;
  }
  // Keep the ownership record available for a retry until the inventoried files have been retired.
  if (!(await sameRevisions(machineFiles))) return false;
  for (const [file, { hash }] of machineFiles) {
    if (hash !== null && !(await removeFileIfHash(file, hash))) return false;
  }
  for (const directory of directories) {
    if (await findSymlinkAncestor(directory)) return false;
    try { await retryDurableOperation(() => rmdir(directory)); }
    catch (error) {
      if (error?.code === 'ENOENT') continue;
      if (error?.code === 'ENOTEMPTY' || error?.code === 'EEXIST' || error?.code === 'ENOTDIR') return false;
      throw error;
    }
  }
  return true;
}

async function findSymlinkAncestor(filePath) {
  let current = path.resolve(filePath);
  while (true) {
    const state = await lstatDurableFile(current);
    if (state?.isSymbolicLink()) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function isWithin(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function normalizePath(value) {
  const resolved = path.isAbsolute(value) ? path.resolve(value) : value;
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function requireValue(value, label) {
  if (value === undefined || value === null || String(value).trim() === '') throw new Error(`${label} is required`);
  return String(value);
}
