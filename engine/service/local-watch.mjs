import { listDurableDirectory, lstatDurableFile, readDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { watch } from 'node:fs';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { hashBytes } from './identity.mjs';
import { assertNoLinks, resolveTarget } from './paths.mjs';
import { noteProjectionChange, readBytes, withLocalChanges, withoutLocalChanges } from './store.mjs';
import { observeExternal, readComments, readEditor } from './editors.mjs';
import { appAgentsChanged, observeAppFiles, setAppObservationScheduler, stopAppObservation } from './app-bridge.mjs';
import { eligibleTargets, observationSnapshot, observeLocalChange, ownStagedFolder, ownStagedWrite, settleAppliedMarker, targetKey, withVersionBatch } from '../sync/store.mjs';

const SLICE_MS = 60;
const SLICE_TARGETS = 400;
// The size, time and file id of every M1ND file at the end of the last pass, kept on this machine. The first pass after a
// start reads only the files that differ from it, instead of reading and hashing the whole M1ND again (minutes on a large
// one, during which every other change waited between slices).
const SIGNATURES_FILE = 'local-watch-signatures.json';
const SIGNATURES_FORMAT = 'hivem1nd-local-signatures-v1'; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.

// The first pass reads every eligible file of the M1ND against what was staged before, which takes tens of seconds on a large
// one. A caller that wants the service to answer first passes deferBaseline and starts that pass with close.baseline().
export async function watchLocalChanges(runtime, onChanges, { deferBaseline = false } = {}) {
  const context = {
    store: runtime.sync.store, paths: runtime.paths, projects: runtime.sync.projects,
    sync: runtime.sync, pulse: runtime.pulse, ledger: runtime.ledger,
    bus: runtime.bus, now: runtime.now, principal: { audience: 'desktop', unitId: 'root:master' },
  };
  const known = new Map();
  const completedImports = new Set();
  const seen = new Map();
  let remembered = new Map();
  let saveTimer = null;
  const validatedHashes = new Map();
  let catalogHash = null;
  const handles = new Map();
  let closed = false;
  let timer = null;
  let running = null;
  let dirty = false;
  let localError = null;
  let baselineDone = false;
  let baselineRun = null;
  let appTimer = null;
  let appRunning = null;
  // Events under the M1ND's user folder that may be the service's own writes, held until the next drain decides (package F6b).
  const ownEvents = [];
  const userRoot = path.join(runtime.paths.mind, 'user');
  context.store.localChangesWatched = true;
  setAppObservationScheduler(context, () => schedule());
  // An import applied to an editor's document is what the editor shows from that moment (package G11). It becomes the editor's
  // baseline at once, without outside history: an outside edit that lands before a pass has read the imported bytes records them
  // as its "before", not the document from before the import.
  const appliedWriteObservers = context.store.appliedWriteObservers ??= new Set();
  async function adoptAppliedWrite(target, bytes) {
    if (closed || target?.kind !== 'project') return;
    const entry = (await resources()).find(item => item.project === target.project && item.path === target.path);
    if (!entry || entry.readOnly || entry.kind !== 'void') return;
    await observeExternal(context, entry.id, { baseline: true, bytes });
  }
  appliedWriteObservers.add(adoptAppliedWrite);

  // `own` is an event under the user folder with its name. It is held for the drain, which passes over the whole M1ND unless
  // every held event is one of the service's own staged writes. Anything else marks the M1ND dirty, as every event did before.
  function schedule(own = null) {
    if (closed) return;
    // Whatever moved on disk, the next read of the M1ND builds it again.
    noteProjectionChange(context.store);
    if (own && baselineDone) ownEvents.push(own);
    else dirty = true;
    arm();
  }

  function arm() {
    if (closed || !baselineDone || timer || running) return;
    timer = setTimeout(() => {
      timer = null;
      // A drain scheduled during the startup reconcile must wait for it, not run beside it under its lease.
      running = withoutLocalChanges(async () => {
        const events = ownEvents.splice(0);
        if (!dirty && events.length > 0 && await ownOnly(events)) return;
        if (events.length > 0) dirty = true;
        await drain();
      }).catch(report).finally(() => {
        running = null;
        if ((dirty || ownEvents.length > 0) && !closed) arm();
      });
    }, 75);
    timer.unref?.();
  }

  // Whether every event names what the service itself staged, read under the same lock a pass takes, so a write of the service
  // that is still on its way has finished and is staged. A file passes when it still holds the bytes staged here and the staged
  // version is what a pass would find (no import marker on it): the pass would only note it. The temporary file of such a write
  // and a change of the folder holding one pass with it. Anything else, or any error, answers false and the pass runs.
  async function ownOnly(events) {
    try {
      return await withLocalChanges(context.store, async () => {
        const snapshot = await observationSnapshot(runtime.sync);
        const noted = new Map();
        for (const { event, name } of events) {
          const file = path.join(userRoot, name);
          const own = ownStagedWrite(context.store, file);
          if (own) {
            if (snapshot.markers.has(own.key)) return false;
            const bytes = await readBytes(context.store, file);
            if ((bytes ? hashBytes(bytes) : null) !== own.hash || !await snapshot.unchanged(own.target, bytes, bytes === null)) return false;
            noted.set(own.key, { target: own.target, present: bytes !== null });
            continue;
          }
          const temporary = /^(.+)\.(\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/i.exec(file);
          if (temporary && Number(temporary[2]) === process.pid && ownStagedWrite(context.store, temporary[1])) continue;
          if (event === 'change' && ownStagedFolder(context.store, file)) {
            const stats = await lstatDurableFile(file).catch(() => null);
            if (stats?.isDirectory() && !stats.isSymbolicLink()) continue;
          }
          return false;
        }
        for (const [key, { target, present }] of noted) {
          if (present) known.set(key, target);
          else known.delete(key);
        }
        return true;
      });
    } catch {
      return false;
    }
  }

  function report(error) {
    localError = error;
    runtime.lastError = error;
    runtime.bus?.emit({ name: 'issue.changed', data: { issue: 'local_change_failed', code: error?.code ?? 'sync_failed' } });
  }

  function closeBinding(key) {
    handles.get(key)?.watcher.close();
    handles.delete(key);
  }

  function bindDirectory(key, directory, stats, filename = null) {
    if (closed) return;
    const identity = `${stats.dev}:${stats.ino}:${stats.birthtimeMs}`;
    const previous = handles.get(key);
    if (previous?.identity === identity && previous.directory === directory) return;
    closeBinding(key);
    const watcher = watch(directory, { persistent: false, recursive: filename === null }, (event, name) => {
      // An event of the user folder that names its file may be the service's own write; the drain decides (package F6b).
      if (filename === null && directory === userRoot && name !== null && name !== undefined) schedule({ event, name: String(name) });
      else if (filename === null || name === null || String(name).split(/[\\/]/)[0] === filename) schedule();
    });
    watcher.on('error', error => {
      closeBinding(key);
      report(error);
      schedule();
    });
    watcher.unref?.();
    handles.set(key, { watcher, directory, identity });
  }

  async function directoryStats(directory) {
    await assertNoLinks(directory);
    return lstat(directory).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
  }

  async function bindRoots() {
    const roots = [path.join(runtime.paths.mind, 'user'), ...runtime.sync.projects.filter(item => item.eligible !== false).map(item => item.localPath)].filter(Boolean);
    const expected = new Set();
    for (const root of roots) {
      const rootKey = `root:${root}`;
      const parentKey = `parent:${root}`;
      expected.add(rootKey);
      expected.add(parentKey);
      const stats = await directoryStats(root);
      if (stats?.isDirectory()) bindDirectory(rootKey, root, stats);
      else closeBinding(rootKey);
      let parent = path.dirname(root);
      let parentStats = await directoryStats(parent);
      while (!parentStats?.isDirectory() && path.dirname(parent) !== parent) {
        parent = path.dirname(parent);
        parentStats = await directoryStats(parent);
      }
      if (parentStats?.isDirectory()) bindDirectory(parentKey, parent, parentStats, path.relative(parent, root).split(path.sep)[0]);
    }
    for (const key of handles.keys()) if (!expected.has(key)) closeBinding(key);
  }

  async function resources() {
    const bytes = await readBytes(context.store, path.join(runtime.paths.mind, 'user', 'gui', 'resources.json'));
    const revision = bytes ? hashBytes(bytes) : null;
    if (revision !== catalogHash) { validatedHashes.clear(); catalogHash = revision; }
    if (!bytes) return [];
    const catalog = JSON.parse(bytes.toString('utf8'));
    return catalog.format === 'hivem1nd-resources-v1' && Array.isArray(catalog.resources) ? catalog.resources : []; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
  }

  async function importedTargets() {
    const held = new Set();
    const received = path.join(runtime.paths.localDirectory, 'received');
    const directory = path.join(received, 'groups');
    const names = await listDurableDirectory(directory);
    await readImported(directory, names.filter(item => /^[a-f0-9-]+\.json$/.test(item)), (file, bytes) => {
      const group = JSON.parse(bytes.toString('utf8'));
      if (!Array.isArray(group.ops)) return;
      for (const op of group.ops) {
        if (op.conflict || !['write', 'remove'].includes(op.kind)) continue;
        let target = op.target;
        if (!target && typeof op.file === 'string') {
          const relative = path.relative(runtime.paths.mind, op.file).split(path.sep).join('/');
          if (relative.startsWith('user/')) target = { kind: 'mind', path: relative };
        }
        if (!target) continue;
        const key = targetKey(target);
        known.set(key, target);
        if (group.done !== group.ops.length || group.emitted !== true) held.add(key);
      }
      if (group.done === group.ops.length && group.emitted === true) completedImports.add(file);
    });
    if (closed) return held;
    const machines = await listDurableDirectory(received, { withFileTypes: true });
    for (const machine of machines) {
      if (closed) return held;
      if (!machine.isDirectory() || machine.isSymbolicLink() || ['groups', 'pending'].includes(machine.name)) continue;
      const directory = path.join(received, machine.name);
      const names = await listDurableDirectory(directory);
      await readImported(directory, names.filter(item => /^\d+\.applied\.json$/.test(item)), (file, bytes) => {
        const record = JSON.parse(bytes.toString('utf8'));
        for (const target of record.targets ?? []) known.set(targetKey(target), target);
        completedImports.add(file);
      });
    }
    return held;
  }

  async function readImported(directory, names, visit) {
    // Terminal import journals never change; active journals are reread so their targets stay held until completion.
    const files = names.map(name => path.join(directory, name)).filter(file => !completedImports.has(file));
    for (let index = 0; index < files.length && !closed; index += 32) {
      const batch = files.slice(index, index + 32);
      const records = await Promise.all(batch.map(file => readBytes(context.store, file)));
      for (let offset = 0; offset < batch.length && !closed; offset += 1) {
        if (records[offset]) visit(batch[offset], records[offset]);
      }
    }
  }

  async function reconcile(baseline = false) {
    return reconcileLocal(baseline);
  }

  // A pass over a large M1ND takes seconds. It holds the local-observation lock that every read of the M1ND and every write
  // waits on, so it takes the lock for a slice of the targets at a time and lets what is waiting through in between.
  async function reconcileLocal(baseline) {
    // How many passes this store has made, for a test or a diagnosis that asks whether a write started one.
    context.store.localPasses = (context.store.localPasses ?? 0) + 1;
    const previousError = localError;
    localError = null;
    await bindRoots();
    await importedTargets();
    if (closed) return;
    const targets = await eligibleTargets(runtime.sync);
    const candidates = new Map(targets.map(target => [targetKey(target), target]));
    for (const [key, target] of known) if (!candidates.has(key)) candidates.set(key, target);
    const entries = [...candidates];
    const changes = [];
    for (let index = 0; index < entries.length && !closed;) {
      index = await withLocalChanges(context.store, () => withVersionBatch(runtime.sync, () => reconcileSlice(entries, index, baseline, changes)));
      await new Promise(resolve => setImmediate(resolve));
    }
    if (changes.length > 0 && !closed) {
      const unique = [...new Map(changes.map(change => [change.id, change])).values()];
      await runtime.pulse.changed(unique.map(change => change.id));
      await onChanges?.(unique);
    }
    if (!closed) {
      await observeApps(baseline, true);
      if (!baseline) {
        const changed = changes.filter(change => change.target?.kind === 'mind' && /(?:\/state\/|\/wake\/|\/units\/|\/sessions\/|\/editors\/)/.test(change.target.path));
        const projects = changed.map(change => /^user\/projects\/([^/]+)\//.exec(change.target.path)?.[1]);
        if (projects.some(project => !project)) appAgentsChanged(context);
        else for (const project of new Set(projects)) appAgentsChanged(context, project);
      }
    }
    if (!baseline) scheduleSave();
    if (previousError && !localError && runtime.lastError === previousError) {
      runtime.lastError = null;
      runtime.bus?.emit({ name: 'issue.changed', data: { issue: 'local_change_recovered' } });
    }
  }

  async function observeApps(baseline = false, rescan = false) {
    const previous = appRunning;
    const observation = Promise.resolve(previous).then(async () => {
      if (closed) return;
      const result = await observeAppFiles(context, { baseline, rescan });
      if (result.pending && !closed && !appTimer) {
        appTimer = setTimeout(() => {
          appTimer = null;
          if (closed) return;
          withoutLocalChanges(() => observeApps()).catch(() => {}).finally(scheduleSave);
        }, 25);
        appTimer.unref?.();
      }
    }).catch(() => {}); // Optional app observation must not prevent sync or startup.
    appRunning = observation;
    await observation;
    if (appRunning === observation) appRunning = null;
  }

  async function reconcileSlice(entries, from, baseline, changes) {
    const held = await importedTargets();
    const catalog = await resources();
    let snapshot = await observationSnapshot(runtime.sync);
    const started = performance.now();
    let index = from;
    for (; index < entries.length; index += 1) {
      if (closed) break;
      if (index > from && (index - from >= SLICE_TARGETS || performance.now() - started >= SLICE_MS)) break;
      const [key, target] = entries[index];
      if (held.has(key)) continue;
      try {
        const { absolute } = await resolveTarget(runtime.paths, target, { projects: runtime.sync.projects });
        // A file whose size and time are those of the last pass is not read again: a pass reads every file of the M1ND.
        const stats = await lstatDurableFile(absolute);
        const signature = stats?.isFile() ? `${stats.size}:${stats.mtimeMs}:${stats.ino}` : null;
        if (!baseline && signature !== null && seen.get(key) === signature && known.has(key) && !snapshot.markers.has(key)) continue;
        // On the first pass a M1ND file unchanged since the last run is not read again.
        if (baseline && target.kind === 'mind' && signature !== null && remembered.get(key) === signature && known.has(key) && !snapshot.markers.has(key)) {
          seen.set(key, signature);
          continue;
        }
        if (snapshot.markers.has(key)) {
          const settled = await settleAppliedMarker(runtime.sync, target);
          if (settled.change) changes.push(settled.change);
          if (settled.settled) snapshot = await observationSnapshot(runtime.sync);
        }
        let bytes = await readBytes(context.store, absolute);
        if (bytes === null && !known.has(key)) continue;
        const entry = target.kind === 'project' ? catalog.find(item => item.project === target.project && item.path === target.path) : null;
        let unchanged = await snapshot.unchanged(target, bytes, bytes === null);
        const revision = bytes ? hashBytes(bytes) : null;
        if (unchanged && (target.kind === 'mind' || validatedHashes.get(key) === revision)) {
          if (bytes) known.set(key, target);
          else known.delete(key);
          if (bytes && signature !== null) seen.set(key, signature);
          continue;
        }
        if (bytes && entry && !entry.readOnly) {
          const validated = await readEditor(context, entry.id);
          if (entry.kind === 'void') {
            // Baseline the bytes just classified. A write that lands before the next read is its own observation.
            const adopt = baseline || unchanged;
            const outside = await observeExternal(context, entry.id, adopt ? { baseline: true, bytes } : {});
            if (outside.issue) continue;
            changes.push(...(outside.changes ?? []));
            if (outside.changed) {
              snapshot.note(outside.changes ?? []);
              validatedHashes.set(key, context.externalHashes.get(entry.id));
              known.set(key, target);
              continue;
            }
          }
          bytes = await readBytes(context.store, absolute);
          const revision = entry.kind === 'void' ? context.externalHashes.get(entry.id) : validated.revision;
          if (!bytes || hashBytes(bytes) !== revision) {
            schedule();
            continue;
          }
          unchanged = await snapshot.unchanged(target, bytes, false);
        }
        if (bytes && target.kind === 'project') {
          const comments = catalog.find(item => item.project === target.project && (item.kind === 'void'
            ? target.path === item.path.replace(/\.json$/, '.comments.json')
            : target.path === `docs/flows/comments/${item.legacyId}.json`));
          if (comments) await readComments(context, comments.id);
        }
        if (!unchanged) {
          const result = await observeLocalChange(runtime.sync, target, { bytes, deleted: bytes === null });
          if (result.staged) { changes.push(result.change); snapshot.note([result.change]); }
        }
        validatedHashes.set(key, bytes ? hashBytes(bytes) : null);
        if (bytes) known.set(key, target);
        else known.delete(key);
        if (bytes && signature !== null) seen.set(key, signature);
      } catch (error) {
        if (error?.code === 'project_unavailable' || error?.code === 'invalid_pack') known.delete(key);
        report(error);
      }
    }
    return index;
  }

  async function drain() {
    while (dirty && !closed) {
      dirty = false;
      await reconcile();
    }
  }

  async function close() {
    closed = true;
    appliedWriteObservers.delete(adoptAppliedWrite);
    dirty = false;
    if (timer) clearTimeout(timer);
    clearTimeout(appTimer);
    appTimer = null;
    timer = null;
    for (const { watcher } of handles.values()) watcher.close();
    handles.clear();
    await running;
    await baselineRun?.catch(() => {});
    await appRunning;
    await stopAppObservation(context);
    clearTimeout(saveTimer);
    if (baselineDone) await saveSignatures();
    for (const { watcher } of handles.values()) watcher.close();
    handles.clear();
    context.store.localChangesWatched = false;
  }

  // A service that is stopped without closing still leaves signatures no older than this.
  function scheduleSave() {
    if (saveTimer || closed || !baselineDone) return;
    saveTimer = setTimeout(() => { saveTimer = null; saveSignatures().catch(report); }, 30000);
    saveTimer.unref?.();
  }

  async function loadSignatures() {
    const bytes = await readDurableFile(path.join(runtime.paths.localDirectory, SIGNATURES_FILE));
    try {
      const record = JSON.parse(bytes);
      if (record?.format === SIGNATURES_FORMAT && record.entries && typeof record.entries === 'object') remembered = new Map(Object.entries(record.entries));
    } catch { remembered = new Map(); }
  }

  async function saveSignatures() {
    const file = path.join(runtime.paths.localDirectory, SIGNATURES_FILE);
    await writeDurableFile(file, JSON.stringify({ format: SIGNATURES_FORMAT, entries: Object.fromEntries(seen) }));
  }

  async function baseline() {
    await loadSignatures();
    for (const folder of ['acked', 'changes']) {
      const directory = path.join(runtime.paths.localDirectory, 'staging', folder);
      const names = await listDurableDirectory(directory);
      for (const name of names.filter(item => /^[a-f0-9-]+\.json$/.test(item))) {
        const bytes = await readBytes(context.store, path.join(directory, name));
        if (!bytes) continue;
        const change = JSON.parse(bytes.toString('utf8'));
        if (change.target && change.operation !== 'delete') known.set(targetKey(change.target), change.target);
      }
    }
    await reconcile(true);
    remembered = new Map();
    if (!closed) await saveSignatures();
  }

  function startBaseline() {
    if (closed || baselineRun) return baselineRun;
    clearTimeout(timer);
    timer = null;
    baselineRun = (async () => {
      try {
        await baseline();
        baselineDone = true;
      } catch (error) {
        if (!deferBaseline) throw error;
        baselineRun = null;
        if (!closed) {
          timer = setTimeout(startBaseline, 1000);
          timer.unref?.();
        }
        report(error);
      }
      if (dirty) schedule();
    })();
    return baselineRun;
  }

  close.baseline = startBaseline;
  try {
    // Roots are watched from the start, so a change made while the first pass waits is seen and drops what the service has built.
    await bindRoots();
    if (!deferBaseline) await startBaseline();
  } catch (error) {
    await close();
    throw error;
  }
  return close;
}
