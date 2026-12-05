import path from 'node:path';
import { CoreError, hashBytes, parseUnitId } from './identity.mjs';
import { atomicWrite, noteProjectionChange, readBytes, withLocks } from './store.mjs';
import { publishDomainEvents } from './events.mjs';
import { readUnitState } from './state.mjs';
import { foldTurn } from './turns.mjs';

// Stop all and resume all (task 070, B21c, board frames 13.13 to 13.15). Stop all ends every session that runs on this
// computer at once and notes, for each, what it was doing: at a safe point between turns, cut while a command ran (the command
// is named), or cut during a reply. Resume all starts each of those conversations again; a cut run is repeated first.
const FORMAT = 'onem1nd-stop-all-v1';
const fail = (status, code, message) => { throw new CoreError(status, code, message); };
const recordFile = context => path.join(context.paths.localDirectory, 'stop-all.json');
const stamp = context => new Date(context.now?.() ?? Date.now()).toISOString();

// What a session was doing when it was stopped, from the messages of the turn in progress.
export function cutOf(entries = []) {
  if (!entries.length) return { kind: 'safe' };
  const turn = foldTurn(entries);
  const running = turn.tools.find(tool => tool.ms === null);
  if (running) return { kind: 'command', what: running.command };
  return { kind: 'reply' };
}

// The words the next session starts with, so the cut work is done again before anything else.
export function resumePrompt(cut) {
  if (cut?.kind === 'command') return `The session was stopped while it ran \`${cut.what}\`. Run it again first, then go on where you stood.`;
  if (cut?.kind === 'reply') return 'The session was stopped during a reply. Give that reply again first, then go on where you stood.';
  return 'The session was stopped at a safe point. Go on where you stood.';
}

export async function readStopAll(context) {
  const bytes = await readBytes(context.store, recordFile(context));
  if (!bytes) return { stoppedAt: null, resumedAt: null, sessions: [] };
  try { const value = JSON.parse(bytes); if (value?.format === FORMAT) return value; } catch { /* an unreadable record is read as none */ }
  return { stoppedAt: null, resumedAt: null, sessions: [] };
}

function changed(context, unitIds) {
  noteProjectionChange(context.store);
  try { publishDomainEvents(context, unitIds.map(unitId => ({ name: 'unit.changed', unitId, data: { unitId } }))); } catch { /* the view is rebuilt on the next read */ }
}

function person(context) {
  if (context.principal?.audience && context.principal.audience !== 'desktop') fail(403, 'forbidden', 'Only the person stops or resumes every session.');
}

// The sessions the service found without a program when it started again, kept for Resume all (N7). Only the latest session
// of an agent is offered; what a Stop all left waiting stays.
export async function noteRestarted(context, stopped) {
  const { readSessions } = await import('./projection.mjs');
  const { conversationSessions } = await import('./sessions.mjs');
  return withLocks(context.store, ['stop-all'], async () => {
    const sessions = await readSessions(context);
    const latest = stopped.filter(item => conversationSessions(sessions, item.unitId).at(-1)?.id === item.sessionId);
    if (!latest.length) return null;
    const earlier = await readStopAll(context);
    const units = new Set(latest.map(item => item.unitId));
    const waiting = earlier.stoppedAt && !earlier.resumedAt ? earlier.sessions.filter(item => item.state === 'stopped' && !units.has(item.unitId)) : [];
    const record = { format: FORMAT, machine: context.paths.machine, stoppedAt: stamp(context), resumedAt: null, by: 'restart', sessions: [...waiting, ...latest] };
    await atomicWrite(context.store, recordFile(context), Buffer.from(`${JSON.stringify(record, null, 2)}
`));
    changed(context, latest.map(item => item.unitId));
    return record;
  });
}

export async function stopAllSessions(context, input = {}, { stop = null, sessions = null } = {}) {
  person(context);
  if (input && Object.keys(input).length) fail(422, 'invalid_body', 'Stop all takes no options.');
  return withLocks(context.store, ['stop-all'], async () => {
    await Promise.allSettled(context.store.sessionLaunches?.values() ?? []);
    const listed = sessions ?? await (await import('./adapters.mjs')).sessionsForStop(context);
    const running = listed.filter(session => session.state !== 'stopped' && session.launchKind !== 'plan' && (!session.machine || session.machine === context.paths.machine));
    const end = stop ?? (async id => (await import('./adapters.mjs')).stopSession(context, id, { confirmed: true }));
    const stopped = [];
    for (const session of running) {
      const cut = cutOf(context.store.turnCollector?.pending(session.id) ?? []);
      try { await end(session.id); stopped.push({ sessionId: session.id, unitId: session.unitId, cut, state: 'stopped' }); }
      catch (error) { stopped.push({ sessionId: session.id, unitId: session.unitId, cut, state: 'failed', error: { code: error?.code ?? 'stop_failed' } }); }
    }
    const record = { format: FORMAT, machine: context.paths.machine, stoppedAt: stamp(context), resumedAt: null, by: 'person', sessions: stopped };
    await atomicWrite(context.store, recordFile(context), Buffer.from(`${JSON.stringify(record, null, 2)}\n`));
    changed(context, stopped.map(item => item.unitId));
    return record;
  });
}

export async function resumeAllSessions(context, input = {}, { start = null } = {}) {
  person(context);
  if (input && Object.keys(input).length) fail(422, 'invalid_body', 'Resume all takes no options.');
  return withLocks(context.store, ['stop-all'], async () => {
    const record = await readStopAll(context);
    if (!record.stoppedAt || record.resumedAt) fail(409, 'nothing_stopped', 'No sessions wait to be resumed.');
    const begin = start ?? (async request => {
      const { enqueueStart, consumeStart } = await import('./adapters.mjs');
      const queued = await enqueueStart(context, { ...request, queueOnly: true });
      if (queued.request.targetMachine === context.paths.machine) consumeStart(context, queued.request.id).catch(() => {});
      return queued;
    });
    const resumed = [];
    for (const item of record.sessions.filter(entry => entry.state === 'stopped')) {
      const state = await readUnitState(context, parseUnitId(item.unitId));
      if (!state) { resumed.push({ ...item, state: 'gone' }); continue; }
      try {
        await begin({ unitId: item.unitId, stateRevision: hashBytes(state.bytes), runMode: 'chat', prompt: resumePrompt(item.cut) });
        resumed.push({ ...item, state: item.cut.kind === 'safe' ? 'resumed' : 'repeating' });
      } catch (error) { resumed.push({ ...item, state: 'failed', error: { code: error?.code ?? 'start_failed' } }); }
    }
    const next = { ...record, resumedAt: stamp(context), resumed };
    await atomicWrite(context.store, recordFile(context), Buffer.from(`${JSON.stringify(next, null, 2)}\n`));
    changed(context, resumed.map(item => item.unitId));
    return next;
  });
}
