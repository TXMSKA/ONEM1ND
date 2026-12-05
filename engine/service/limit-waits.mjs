import { listDurableDirectory, removeDurableFile } from '../relan/durable-files.mjs';
import path from 'node:path';
import { CoreError, hashBytes, hashText, parseUnitId } from './identity.mjs';
import { atomicWrite, noteProjectionChange, readBytes, withLocks } from './store.mjs';
import { publishDomainEvents } from './events.mjs';
import { readUnitState } from './state.mjs';

// The wait for a usage limit to reset (task 070, B21c, left from B21b). The person chooses Wait on a session that reached its
// provider's limit; the service keeps the wait on this computer and starts the session again at the reset hour, even when the
// app was closed or the service restarted in between. One wait per conversation; Go on with another provider cancels it.
const FORMAT = 'onem1nd-limit-wait-v1';
const LONGEST = 2 ** 31 - 1;

const fail = (status, code, message) => { throw new CoreError(status, code, message); };
const directory = context => path.join(context.paths.localDirectory, 'limit-waits');
const fileOf = (context, unitId) => path.join(directory(context), `${hashText(unitId).slice(0, 32)}.json`);
const stamp = context => new Date(context.now?.() ?? Date.now()).toISOString();

function changed(context, unitId) {
  noteProjectionChange(context.store);
  try { publishDomainEvents(context, [{ name: 'unit.changed', unitId, data: { unitId } }]); } catch { /* the view is rebuilt on the next read */ }
}

export async function readLimitWait(context, unitId) {
  const bytes = await readBytes(context.store, fileOf(context, unitId));
  if (!bytes) return null;
  try { const value = JSON.parse(bytes); return value?.format === FORMAT && value.unitId === unitId ? value : null; } catch { return null; }
}

export async function listLimitWaits(context) {
  const names = (await listDurableDirectory(directory(context))).filter(name => name.endsWith('.json'));
  const items = [];
  for (const name of names) {
    const bytes = await readBytes(context.store, path.join(directory(context), name));
    try { const value = JSON.parse(bytes); if (value?.format === FORMAT) items.push(value); } catch { /* Invalid records are skipped. */ }
  }
  return items.sort((left, right) => String(left.resetAt).localeCompare(String(right.resetAt)));
}

// Wait: the reset hour comes from the provider's own report; a wait for an hour already past starts at once on arming.
export async function waitForReset(context, unitId, input = {}) {
  parseUnitId(unitId);
  if (!input || typeof input !== 'object' || Object.keys(input).some(key => key !== 'resetAt')) fail(422, 'invalid_body', 'A wait names only the reset hour.');
  const resetAt = Date.parse(input.resetAt ?? '');
  if (!Number.isFinite(resetAt)) fail(422, 'invalid_body', 'The reset hour is not valid.');
  if (!(await readUnitState(context, parseUnitId(unitId)))) fail(404, 'unit_not_found', 'The unit does not exist.');
  const record = { format: FORMAT, unitId, machine: context.paths.machine, resetAt: new Date(resetAt).toISOString(), createdAt: stamp(context) };
  await withLocks(context.store, [`limit-wait:${unitId}`], () => atomicWrite(context.store, fileOf(context, unitId), Buffer.from(`${JSON.stringify(record, null, 2)}\n`)));
  changed(context, unitId);
  context.store.limitWaits?.arm(record);
  return record;
}

export async function cancelLimitWait(context, unitId) {
  parseUnitId(unitId);
  await withLocks(context.store, [`limit-wait:${unitId}`], () => removeDurableFile(fileOf(context, unitId), { store: context.store }));
  context.store.limitWaits?.disarm(unitId);
  changed(context, unitId);
  return { unitId, waiting: false };
}

// The session starts again as the person's own Resume would: the unit's stored Runs in, a chat run, the state as it is now.
export async function resumeAfterReset(context, record, start = null) {
  const unit = parseUnitId(record.unitId);
  const state = await readUnitState(context, unit);
  await withLocks(context.store, [`limit-wait:${record.unitId}`], () => removeDurableFile(fileOf(context, record.unitId), { store: context.store }));
  changed(context, record.unitId);
  if (!state) return { unitId: record.unitId, state: 'gone' };
  const begin = start ?? (async input => {
    const { enqueueStart, consumeStart } = await import('./adapters.mjs');
    const queued = await enqueueStart(context, { ...input, queueOnly: true });
    if (queued.request.targetMachine === context.paths.machine) await consumeStart(context, queued.request.id);
    return queued;
  });
  await begin({ unitId: record.unitId, stateRevision: hashBytes(state.bytes), runMode: 'chat' });
  return { unitId: record.unitId, state: 'resumed' };
}

// Arms every kept wait of this computer: at service start, and again for each new wait. `schedule` is injectable so a test
// can move the clock; `start` replaces the launch in tests.
export function armLimitWaits(context, { schedule = setTimeout, cancel = clearTimeout, start = null, onError = () => {} } = {}) {
  const timers = new Map();
  const fire = record => {
    timers.delete(record.unitId);
    return resumeAfterReset(context, record, start).catch(onError);
  };
  const arm = record => {
    if (record.machine && record.machine !== context.paths.machine) return;
    if (timers.has(record.unitId)) cancel(timers.get(record.unitId).timer);
    const due = Date.parse(record.resetAt) - (context.now?.() ?? Date.now());
    const entry = { record };
    // A wait longer than a timer can hold is armed again when that timer ends.
    entry.timer = schedule(() => (due > LONGEST ? arm(record) : fire(record)), Math.max(0, Math.min(due, LONGEST)));
    entry.timer?.unref?.();
    timers.set(record.unitId, entry);
  };
  const handle = {
    arm, timers,
    disarm(unitId) { const entry = timers.get(unitId); if (entry) cancel(entry.timer); timers.delete(unitId); },
    close() { for (const entry of timers.values()) cancel(entry.timer); timers.clear(); },
    ready: listLimitWaits(context).then(items => { for (const record of items) arm(record); }).catch(onError),
  };
  context.store.limitWaits = handle;
  return handle;
}
