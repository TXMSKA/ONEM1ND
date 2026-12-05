import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { listJournals, ownsSessionExecution, recoverStarts, writeJournal } from './adapters.mjs';
import { recoverMailboxReads } from './chats.mjs';
import { canonicalJson, uuidV8 } from './identity.mjs';
import { readSessions } from './projection.mjs';
import { noteRestarted } from './stop-all.mjs';
import { forgetRunning, readRunning } from './turn-now.mjs';
import { commitTransaction, noteProjectionChange } from './store.mjs';

// The recovery pass (N7): one pass as the service starts, before it launches anything. The agent programs are children of
// the service and end with it, so a start or a session an earlier run left open has no program behind it any more. A start
// whose program the service was given as its own is left alone.
const left = async context => (await listJournals(context)).filter(journal => !ownsSessionExecution(context, journal));

// A stage that fails says so and leaves the others to run: the service starts all the same.
async function stage(name, work) {
  try { return await work(); }
  catch (error) { process.stderr.write(`ONEM1ND: recovery could not ${name}: ${error?.code ?? 'error'}\n`); return null; }
}

async function keepStopped(context, sessionId) {
  const status = {
    format: 'hivem1nd-session-status-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    sessionId,
    state: 'stopped',
    machine: context.paths.machine,
    at: new Date(context.now()).toISOString(),
    reason: 'service-restarted',
  };
  const relative = `user/relay/session-status/${sessionId}/${randomUUID()}.json`;
  await commitTransaction(context.store, { id: randomUUID(), entries: [
    { resource: relative, recordPath: path.join(context.paths.mind, ...relative.split('/')), beforeRevision: null, afterBytes: Buffer.from(`${canonicalJson(status)}\n`) },
  ], events: [] });
}

// What each start left becomes stopped or failed, and its session, if one is still shown as open, stopped. Gives the
// sessions it stopped, with what each was doing.
async function settleSessions(context) {
  const open = (await left(context)).filter(journal => !['failed', 'stopped'].includes(journal.phase));
  if (!open.length) return [];
  const sessions = new Map((await readSessions(context)).map(session => [session.id, session]));
  const running = await readRunning(context);
  const stopped = [];
  for (const journal of open) {
    await stage(`settle the start ${journal.requestId}`, async () => {
      const sessionId = journal.sessionId ?? (journal.nativeSessionId
        ? uuidV8(['session', context.paths.machine, journal.client, journal.nativeSessionId, journal.unitId]) : null);
      const session = sessions.get(sessionId);
      const own = session?.machine === context.paths.machine && session.launchKind !== 'plan';
      if (own && session.state !== 'stopped') {
        await keepStopped(context, session.id);
        // A turn that was open was cut: during the command the local file names, or during a reply (board 11-4).
        const command = running[session.id]?.command;
        stopped.push({ sessionId: session.id, unitId: session.unitId, by: 'restart', cut: command ? { kind: 'command', what: command } : session.activity === 'busy' ? { kind: 'reply' } : { kind: 'safe' }, state: 'stopped' });
      }
      await writeJournal(context, { ...journal, phase: own ? 'stopped' : 'failed', at: new Date(context.now()).toISOString() });
    });
  }
  return stopped;
}

export async function recoverService(context) {
  await stage('settle the unfinished starts', async () => recoverStarts(context, await left(context)));
  await stage('finish the mailbox reads', () => recoverMailboxReads(context));
  // The copies an agent worked in, when the run before ended without a clean close (E:9.5): listed, with Remove and Keep offered.
  await stage('list the work copies a crash left', async () => {
    const copies = await import('./work-copies.mjs');
    if (await copies.crashedBefore(context)) await copies.offerLeftovers(context);
    await copies.markRunning(context);
  });
  const stopped = await stage('stop the sessions with no program', () => settleSessions(context)) ?? [];
  await stage('forget the commands that ran', () => forgetRunning(context));
  if (!stopped.length) return { stopped };
  noteProjectionChange(context.store);
  await stage('offer Resume all', () => noteRestarted(context, stopped));
  return { stopped };
}
