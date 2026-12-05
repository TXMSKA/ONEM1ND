import path from 'node:path';
import { parseUnitId } from './identity.mjs';
import { readUnitState, stateHeader } from './state.mjs';
import { pathKey } from './cluster-git.mjs';
import { noteProjectionChange } from './store.mjs';
import { publishDomainEvents } from './events.mjs';

// The write queue (board frame 8-1, E:9.1, D15): without a copy of its own, one agent writes in a folder at a time. A message
// that would start another agent's turn in a folder where an agent is writing waits, in the order it came; the end of the
// writer's turn or session lets it go on, and "Stop waiting" lets it go on at once. Everything here is the service's memory of
// this run: after a restart no session is alive, so there is no writer and nothing waits (R5).
//
// A writer is an agent that was handed a message for a folder (its claim) or whose open session shows a turn running there; a
// session that works in a copy of its own is never a writer of the folder.
const CLAIM_MS = 120000;
const LOOK_MS = 30000;

const fresh = () => ({ claims: new Map(), waits: new Map(), forced: new Set(), skipStart: new Map(), look: null });
// The queue lives with the store; a context with none (a projection read in a test) has a queue of its own that nothing else sees.
const loose = new WeakMap();
const memory = context => context?.store ? (context.store.writeQueue ??= fresh()) : loose.get(context) ?? (loose.set(context ?? loose, fresh()), loose.get(context ?? loose));
const FORCE_MS = 120000;
const now = context => (typeof context.now === 'function' ? context.now() : Date.now());

function foldersOf(raw) {
  try {
    const value = JSON.parse(raw ?? '[]');
    return Array.isArray(value) && value.every(folder => typeof folder === 'string' && folder) ? value : [];
  } catch { return []; }
}

// The folder this agent's next turn would write in: the first folder of its conversation, else the folder its group is linked to.
// Null for an agent with no folder: it works in a place of its own and has nobody to wait for.
export async function unitFolder(context, unitId) {
  try {
    const state = await readUnitState(context, parseUnitId(unitId));
    if (!state) return null;
    const own = foldersOf(stateHeader(state.bytes, 'folders'))[0];
    if (own) return path.resolve(own);
    const { clusterChoices, readCluster, resolveClusterLink } = await import('./clusters.mjs');
    const choice = await clusterChoices(context, unitId);
    if (choice.ambiguous || !choice.clusterId) return null;
    const cluster = await readCluster(context, choice.clusterId, { machine: context.paths.machine });
    if (cluster.link.kind === 'none') return null;
    return path.resolve((await resolveClusterLink(context, cluster.link, context.paths.machine)).localPath);
  } catch { return null; }
}

// Where an open session works: the folder, and whether that is a copy of its own.
export async function sessionPlace(context, sessionId) {
  const { readBoundScope } = await import('./file-access.mjs');
  const bound = await readBoundScope(context, sessionId).catch(() => null);
  if (!bound) return null;
  const { scope } = bound;
  if (scope.copyId) return { copy: true, copyId: scope.copyId, folder: scope.copyOf ?? null };
  const folder = scope.writeRoots?.[0]?.realPath ?? null;
  return folder ? { copy: false, folder } : null;
}

async function openSessions(context) {
  const { readSessions } = await import('./projection.mjs');
  return (await readSessions(context)).filter(session => session.state !== 'stopped' && (!session.machine || session.machine === context.paths.machine));
}

// The agent writing in this folder, other than `except`: { unitId, since } or null.
export async function writerIn(context, folder, except = null) {
  const key = pathKey(folder), queue = memory(context), sessions = await openSessions(context);
  const skip = new Set([except].flat().filter(Boolean));
  const busy = unitId => sessions.some(session => session.unitId === unitId && session.activity === 'busy');
  const claim = queue.claims.get(key);
  if (claim && !skip.has(claim.unitId)) {
    if (now(context) - claim.at < CLAIM_MS || busy(claim.unitId)) return { unitId: claim.unitId, since: new Date(claim.at).toISOString() };
    queue.claims.delete(key);
  }
  for (const session of sessions) {
    if (skip.has(session.unitId) || session.activity !== 'busy') continue;
    // A plan's agent has no scope file of its own: it works in the folder its unit works in.
    const place = await sessionPlace(context, session.id) ?? (session.launchKind === 'plan' && session.unitId ? { copy: false, folder: await unitFolder(context, session.unitId) } : null);
    if (place && !place.copy && place.folder && pathKey(place.folder) === key) return { unitId: session.unitId, since: session.activityAt ?? session.registeredAt ?? null };
  }
  return null;
}

// The agent is handed the folder to write in.
export function claimWrite(context, folder, unitId) {
  const queue = memory(context), key = pathKey(folder), held = queue.claims.get(key);
  if (!held || held.unitId === unitId) queue.claims.set(key, { unitId, at: now(context) });
}

async function changed(context, unitId) {
  noteProjectionChange(context.store);
  try {
    const { readDetail } = await import('./projection.mjs');
    publishDomainEvents(context, [{ name: 'unit.changed', unitId, data: { unit: await readDetail(context, 'units', unitId) } }]);
  } catch { /* the view is rebuilt on the next read */ }
}

// The open session of the agent, if it has one: a program of this run that is still there.
async function ownSession(context, unitId) {
  const sessions = await openSessions(context);
  return sessions.find(session => session.unitId === unitId && !(session.launchKind === 'cli' && Date.parse(session.registeredAt ?? '') < performance.timeOrigin)) ?? null;
}

// What happens to an agent that wants to write in its folder now: { hold: false } (the agent holds the folder, or works in a copy), or
// { hold: true, writer, folder, why }. Where another agent writes, an agent with Git and no session of its own gets a copy and writes there
// (D15); every other case waits its turn (E:9.1), and `why` says the cause (E:9.3). A missing Git is offered once (E:9.2).
// `starting`: the agent is being started, so it has no session to keep; `copy: false`: it may not have a copy (a plan's agent).
async function decide(context, unitId, { starting = false, copy = true } = {}) {
  const folder = await unitFolder(context, unitId);
  if (!folder) return { hold: false };
  const copies = await import('./work-copies.mjs');
  // A plan's agent writes in the linked folder, so a copy it once had is no way in: it waits like any agent while another holds the folder.
  if (copy && await copies.activeCopyFor(context, unitId, folder)) return { hold: false, folder, copy: true };
  const writer = await writerIn(context, folder, unitId);
  if (!writer) { claimWrite(context, folder, unitId); return { hold: false, folder }; }
  let why = 'one_writer';
  if (copy && !starting && await ownSession(context, unitId)) why = 'session_open';
  else if (copy) {
    try {
      await copies.createCopy(context, { unitId, folder, label: parseUnitId(unitId).unit });
      return { hold: false, folder, copy: true };
    } catch (error) { why = error?.code === 'copy_unavailable' ? error.message : error?.code === 'copy_too_big' ? 'copy_too_big' : 'git_failed'; }
  }
  if (why === 'git_missing') {
    const { offerGit } = await import('./git-setup.mjs');
    await offerGit(context, { unitId, folder }).catch(() => {});
  }
  return { hold: true, writer, folder, why };
}

function waitFor(context, unitId, decision) {
  const queue = memory(context), wait = queue.waits.get(unitId);
  if (wait) { wait.byUnitId = decision.writer.unitId; wait.why = decision.why; return wait; }
  const made = { unitId, folder: decision.folder, key: pathKey(decision.folder), byUnitId: decision.writer.unitId, since: new Date(now(context)).toISOString(), messageIds: [], resolvers: [], why: decision.why };
  queue.waits.set(unitId, made);
  return made;
}

// A message for `unitId` meets the queue: { hold: false } to deliver it, or { hold: true, writer }.
export async function admit(context, unitId, messageId) {
  const queue = memory(context);
  if (queue.forced.delete(messageId)) return { hold: false };
  const decision = await decide(context, unitId);
  if (!decision.hold) return decision;
  const wait = waitFor(context, unitId, decision);
  if (!wait.messageIds.includes(messageId)) wait.messageIds.push(messageId);
  await changed(context, unitId);
  return decision;
}

// A start (the Start button, a resume, a plan's run) meets the queue: it goes on when the agent may write, and waits as a message does while
// another agent writes. Resolves { hold: false } to go on, or { cancelled: true } when `cancelled()` says the start was called off.
export async function admitStart(context, unitId, { copy = true, cancelled = null } = {}) {
  const queue = memory(context);
  // A message the person let go on ("Stop waiting") starts its agent without waiting again.
  const forcedAt = queue.skipStart.get(unitId);
  if (forcedAt !== undefined) { queue.skipStart.delete(unitId); if (now(context) - forcedAt < FORCE_MS) return { hold: false, forced: true }; }
  for (;;) {
    const decision = await decide(context, unitId, { starting: true, copy });
    if (!decision.hold) return decision;
    const wait = waitFor(context, unitId, decision);
    // The start is listening before the state shows: a "Stop waiting" that comes at once must find it.
    const coming = new Promise(resolve => {
      let timer = null;
      const done = value => { clearInterval(timer); wait.resolvers = wait.resolvers.filter(item => item !== done); resolve(value); };
      wait.resolvers.push(done);
      if (cancelled) timer = setInterval(async () => { if (await cancelled().catch(() => false)) done('cancelled'); }, 1000);
      timer?.unref?.();
    });
    await changed(context, unitId);
    const outcome = await coming;
    if (queue.waits.get(unitId) === wait && !wait.messageIds.length && !wait.resolvers.length) { queue.waits.delete(unitId); await changed(context, unitId); }
    if (outcome === 'cancelled') return { cancelled: true };
    if (outcome === 'forced') return { hold: false, forced: true };
  }
}

// The start waiting in `wait` goes on (or is decided again).
const wake = (wait, outcome) => { for (const resolve of [...wait.resolvers ?? []]) resolve(outcome); };

// The agent's turn or session ended: the folder is free; the messages that waited on it are given back, first agent first.
export async function endWrite(context, unitId) {
  const queue = memory(context);
  for (const [key, claim] of queue.claims) if (claim.unitId === unitId) queue.claims.delete(key);
  return releasable(context, unitId);
}

// The waits that no longer have a writer in front of them, removed and returned as [{ unitId, messageIds }].
// `ended` is the agent whose turn just ended: its session may still read as busy for a moment.
export async function releasable(context, ended = null) {
  const queue = memory(context), released = [];
  for (const wait of [...queue.waits.values()].sort((left, right) => left.since.localeCompare(right.since))) {
    // A wait goes on once nobody else writes in its folder, counting the agents released before it in this pass.
    if (await writerIn(context, wait.folder, [wait.unitId, ended])) continue;
    // Checked again after the await: a wait called off ("Stop", 4-03h), let go on, or decided again meanwhile is no longer this pass's to release.
    if (queue.waits.get(wait.unitId) !== wait) continue;
    queue.waits.delete(wait.unitId);
    released.push({ unitId: wait.unitId, messageIds: wait.messageIds });
    claimWrite(context, wait.folder, wait.unitId);
    wake(wait, 'again');
    await changed(context, wait.unitId);
  }
  return released;
}

// Every wait goes back to be decided again (Git was installed: the agents waiting can have copies now). Returns [{ unitId, messageIds }].
export async function drainWaits(context) {
  const queue = memory(context), entries = [...queue.waits.values()].sort((left, right) => left.since.localeCompare(right.since));
  queue.waits.clear();
  for (const wait of entries) { wake(wait, 'again'); await changed(context, wait.unitId); }
  return entries.map(wait => ({ unitId: wait.unitId, messageIds: wait.messageIds }));
}

// "Stop waiting": the agent's held messages go on although the writer still writes. Returns their ids.
export async function stopWaiting(context, unitId) {
  const queue = memory(context), wait = queue.waits.get(unitId);
  if (!wait) return [];
  queue.waits.delete(unitId);
  for (const id of wait.messageIds) queue.forced.add(id);
  if (wait.messageIds.length) queue.skipStart.set(unitId, now(context));
  wake(wait, 'forced');
  await changed(context, unitId);
  return wait.messageIds;
}

// "Stop" in the field while the agent waits (board 4-03h): the wait is called off. Nothing goes on: the agent does not start when the folder frees, a start
// that waited is called off, and the held messages stay stored. Returns their ids.
export async function callOffWait(context, unitId) {
  const queue = memory(context), wait = queue.waits.get(unitId);
  if (!wait) return [];
  queue.waits.delete(unitId);
  wake(wait, 'cancelled');
  await changed(context, unitId);
  return wait.messageIds;
}

// What each waiting agent waits on, for its live state: Map(unitId -> { unitId: writer, folder, at }).
export function writerWaits(context) {
  // No store, no queue, no waits: a projection never fails for want of one.
  const queue = context?.store?.writeQueue;
  return new Map(queue ? [...queue.waits.values()].map(wait => [wait.unitId, { unitId: wait.byUnitId, folder: wait.folder, at: wait.since, why: wait.why ?? 'one_writer' }]) : []);
}

export const waitingFor = (context, unitId) => writerWaits(context).get(unitId) ?? null;

// A look now and then covers a turn whose end was never seen (a session that went quiet): `go` gives the released messages on.
export function scheduleLook(context, go) {
  const queue = memory(context);
  if (queue.look || !queue.waits.size) return;
  queue.look = setTimeout(async () => {
    queue.look = null;
    try { for (const entry of await releasable(context)) await go(entry); } catch { /* the next look tries again */ }
    scheduleLook(context, go);
  }, context.writerLookMs ?? LOOK_MS);
  queue.look.unref?.();
}
