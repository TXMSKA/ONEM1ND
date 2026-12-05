import path from 'node:path';
import { atomicWrite, noteProjectionChange, readBytes, withLocks } from './store.mjs';
import { publishDomainEvents } from './events.mjs';

// The asks the service itself raises about folders and Git (board row 8, frame 12-4 "Offer"): install Git, join copies that
// conflict, remove copies a crash left. They are asks of the contract of `asks.mjs`, kept in the same folder with the same
// format, so the waiting list, the card queue and the answer route are the ones every ask uses. An offer never expires.
const FORMAT = 'onem1nd-ask-v1';

const stamp = context => new Date(context.now?.() ?? Date.now()).toISOString();
export const askFile = (context, id) => path.join(context.paths.localDirectory, 'asks', `${id}.json`);

function changed(context, ask) {
  noteProjectionChange(context.store);
  try { publishDomainEvents(context, [{ name: 'ask.changed', unitId: ask.unitId, data: { askId: ask.id, unitId: ask.unitId, state: ask.state } }]); } catch { /* the view is rebuilt on the next read */ }
}

export async function readOffer(context, id) {
  const bytes = await readBytes(context.store, askFile(context, id));
  if (!bytes) return null;
  const ask = JSON.parse(bytes);
  return ask?.format === FORMAT ? ask : null;
}

// One offer, kept once: an offer that exists is returned as it is, answered or not.
export async function keepOffer(context, build) {
  return withLocks(context.store, [`ask:${build.id}`], async () => {
    const existing = await readOffer(context, build.id);
    if (existing) return { ask: existing, created: false };
    const ask = { format: FORMAT, requestId: null, sessionId: null, machine: context.paths.machine, state: 'pending', answer: null, createdAt: stamp(context), answeredAt: null,
      updatedAt: stamp(context), title: '', purpose: '', ...build };
    await atomicWrite(context.store, askFile(context, ask.id), Buffer.from(`${JSON.stringify(ask, null, 2)}\n`));
    changed(context, ask);
    return { ask, created: true };
  });
}

// A change to an offer under its lock: `edit(ask)` changes the record in place and returns it, or null to leave it as it is.
export async function updateOffer(context, id, edit) {
  return withLocks(context.store, [`ask:${id}`], async () => {
    const ask = await readOffer(context, id);
    if (!ask) return null;
    const next = await edit(ask);
    if (!next) return ask;
    next.updatedAt = stamp(context);
    await atomicWrite(context.store, askFile(context, id), Buffer.from(`${JSON.stringify(next, null, 2)}\n`));
    changed(context, next);
    return next;
  });
}
