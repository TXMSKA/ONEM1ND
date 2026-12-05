import { CoreError } from './identity.mjs';

// The turn watchdog (N8, R6): a turn that has said nothing for a while says so in its conversation, which offers Stop and
// Keep waiting. A turn is open from the moment a message is handed to the agent, or from the first thing the agent does,
// until its program ends the turn.
export const QUIET_AFTER_MS = 5 * 60 * 1000;
const LOOK_EVERY_MS = 15000;

const turns = context => context.store.turnWatch ??= new Map();
const now = context => context.now?.() ?? Date.now();

async function note(context, sessionId, since) {
  const { noteQuiet } = await import('./adapters.mjs');
  await noteQuiet(context, sessionId, since)
    .catch(error => { process.stderr.write(`ONEM1ND: the quiet turn was not noted: ${error?.code ?? 'error'}\n`); });
}

export function turnAwaited(context, sessionId) {
  if (!turns(context).has(sessionId)) turns(context).set(sessionId, { at: now(context), quiet: false });
}

// What the program said. `opens` marks a message only a turn at work sends; anything else counts only inside a turn.
export async function turnHeard(context, sessionId, { opens = false } = {}) {
  const turn = turns(context).get(sessionId);
  if (!turn && !opens) return;
  turns(context).set(sessionId, { at: now(context), quiet: false });
  if (turn?.quiet) await note(context, sessionId, null);
}

export function turnOver(context, sessionId) {
  context.store?.turnWatch?.delete(sessionId);
}

export async function keepWaiting(context, sessionId) {
  if (context.principal?.audience && !['desktop', 'phone'].includes(context.principal.audience)) throw new CoreError(403, 'forbidden', 'Only the person keeps waiting.');
  const turn = turns(context).get(sessionId);
  if (!turn) throw new CoreError(409, 'turn_not_open', 'No turn of this session waits for output.');
  turns(context).set(sessionId, { at: now(context), quiet: false });
  await note(context, sessionId, null);
  return { sessionId, waiting: true };
}

export async function lookForQuietTurns(context, after = QUIET_AFTER_MS) {
  const found = [];
  for (const [sessionId, turn] of turns(context)) {
    if (turn.quiet || now(context) - turn.at < after) continue;
    turn.quiet = true;
    found.push(sessionId);
    await note(context, sessionId, new Date(turn.at).toISOString());
  }
  return found;
}

export function armTurnWatch(context, { after = QUIET_AFTER_MS, every = LOOK_EVERY_MS } = {}) {
  const timer = setInterval(() => { lookForQuietTurns(context, after).catch(() => {}); }, every);
  timer.unref?.();
  return { close: () => clearInterval(timer) };
}
