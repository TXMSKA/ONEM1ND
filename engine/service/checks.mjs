import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { listDurableDirectory } from '../relan/durable-files.mjs';
import { CoreError, canonicalJson, hashBytes, isUuid, parseUnitId } from './identity.mjs';
import { commitChange, readBytes, revisionOf, withLocalChanges } from './store.mjs';
import { checkProtocolNames, readProtocols, stopsAtFail } from './protocols.mjs';
import { readUnitState } from './state.mjs';
import { appendReportLines, loadTask } from './tasks.mjs';

// Check on a conversation and the protocols of a task (board 9-1, 9-2; D9, A:Q19, A:Q20, E:11.1 to 11.4). Check never lists or runs every protocol:
// it asks the agent to look at what changed and say which protocols apply (A:Q20); the person ticks which run (D9) and the agent runs them one step
// at a time, telling the service each step's verdict (the table of `files.md`). One record per check keeps the offer, the progress and the verdicts.
export const CHECK_FORMAT = 'onem1nd-check-v1';
export const VERDICTS = Object.freeze(['pass', 'fail', 'not applicable', 'not run', 'not verifiable']);
export const OPEN_STATES = Object.freeze(['analysing', 'offered', 'running']);
const BUSY_STATES = Object.freeze(['analysing', 'running']); // while the agent works Check cannot start again; an offer nobody answered is replaced by the new one (board 9-1c to 9-1f keep Check on)
const KEPT = 20; // the checks of one conversation that are read back
const checkFile = (context, id) => path.join(context.paths.mind, 'user', 'gui', 'checks', `${id}.json`);
const stamp = context => new Date(context.now()).toISOString();
const fail = (status, code, message = 'The check could not be verified.') => { throw new CoreError(status, code, message); };

const bytesOf = record => Buffer.from(`${canonicalJson(record)}\n`);
function withRevision(record) { const { revision, ...fields } = record; return { ...fields, revision: hashBytes(bytesOf(fields)) }; }
export const publicCheck = record => { const { format, ...check } = record; return structuredClone(check); };

function requireDesktop(context, capability = 'read') {
  const actor = context.principal ?? context.credential;
  if (actor?.audience !== 'desktop' || actor.capabilities && !actor.capabilities.includes(capability)) fail(403, 'forbidden');
}
function requireAgent(context) {
  const actor = context.principal ?? context.credential;
  if (actor?.audience !== 'agent' || !actor.unitId) fail(403, 'forbidden');
  return actor;
}

async function readRecord(context, id) {
  if (!isUuid(id)) fail(404, 'check_not_found');
  const bytes = await readBytes(context.store, checkFile(context, id));
  if (!bytes) fail(404, 'check_not_found');
  const record = JSON.parse(bytes);
  if (record.format !== CHECK_FORMAT || record.id !== id || withRevision(record).revision !== record.revision) fail(409, 'corrupt_resource');
  return { record, bytes };
}
export async function readCheck(context, id) { requireDesktop(context); return publicCheck((await readRecord(context, id)).record); }

async function allRecords(context) {
  const ids = (await listDurableDirectory(path.dirname(checkFile(context, 'x')))).filter(name => name.endsWith('.json') && isUuid(name.slice(0, -5))).map(name => name.slice(0, -5));
  const records = [];
  for (const id of ids) { try { records.push((await readRecord(context, id)).record); } catch (error) { if (error.code !== 'check_not_found' && error.code !== 'corrupt_resource') throw error; } }
  return records.sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)) || right.id.localeCompare(left.id));
}
// E:11.4: a check whose agent has no session any more (stopped, failed, limit, signed out, or never started) is over: a protocol still running becomes "not finished" and can be run again;
// a check that was only analysing is withdrawn. A check younger than SETTLE_AFTER_MS is left alone: the message to the agent may still wake it.
export const SETTLE_AFTER_MS = 20000;
const GONE = Object.freeze(['stopped', 'failed', 'limit', 'signedout', 'new']);
export function settleRecord(record, live, now, stopping = new Set()) {
  if (!['analysing', 'running'].includes(record.state) || !GONE.includes(live?.kind)) return null;
  if (Number.isFinite(Date.parse(record.updatedAt)) && now - Date.parse(record.updatedAt) < SETTLE_AFTER_MS) return null;
  if (record.state === 'analysing') return { ...record, state: 'withdrawn' };
  return { ...record, state: 'stopped', runs: record.runs.map(run => endRun(run, stopping) ?? { ...run, state: 'not-finished' }) };
}
// A run its protocol's stop line ends at a fail (stopsAtFail) that has a fail and steps without a verdict, when the agent's turn is over, is a finding: its steps after the last failed one were not run
// because the protocol stopped there. Any other run that has not ended returns null.
export function endRun(run, stopping) {
  if (finalRun(run)) return run;
  const failed = (run.verdicts ?? []).filter(item => item?.verdict === 'fail').map(item => item.step);
  return stopping.has(run.name) && failed.length ? { ...run, state: 'findings', stoppedAt: Math.max(...failed) } : null;
}
async function stoppingNames(context) {
  try { return new Set((await readProtocols(context)).filter(stopsAtFail).map(protocol => protocol.name)); } catch { return new Set(); }
}
// The turn of an agent ended or its session stopped (chats.mjs, endWriterTurn): its runs of a protocol that stops at a fail, with a fail and no verdict on the steps after it, settle as findings.
export async function settleTurnEnd(context, unitId) {
  const open = (await allRecords(context)).filter(record => record.unitId === unitId && record.state === 'running' && record.runs.some(run => !finalRun(run) && run.verdicts.some(item => item?.verdict === 'fail')));
  if (!open.length) return;
  const stopping = await stoppingNames(context);
  for (const record of open) {
    if (!record.runs.some(run => endRun(run, stopping) !== null && !finalRun(run))) continue;
    await mutate(context, record.id, found => found.state !== 'running' ? found : settled({ ...found, runs: found.runs.map(run => endRun(run, stopping) ?? run) }));
  }
}
export async function settleChecks(context, unitId = null, { liveOf = null } = {}) {
  const read = liveOf ?? (async id => (await (await import('./projection.mjs')).readDetail(context, 'units', id)).live);
  const lives = new Map();
  let stopping = null;
  for (const record of await allRecords(context)) {
    if (!['analysing', 'running'].includes(record.state) || unitId && record.unitId !== unitId) continue;
    if (Number.isFinite(Date.parse(record.updatedAt)) && context.now() - Date.parse(record.updatedAt) < SETTLE_AFTER_MS) continue; // too young: the projection is not read for it
    if (!lives.has(record.unitId)) lives.set(record.unitId, await Promise.resolve(read(record.unitId)).catch(() => null));
    const live = lives.get(record.unitId);
    if (live && settleRecord(record, live, context.now())) { stopping ??= await stoppingNames(context); await mutate(context, record.id, found => settleRecord(found, live, context.now(), stopping) ?? found); }
  }
}
// The checks of one conversation, newest first. A check the person turned down or stopped before it offered anything is not kept in the list.
export async function readChecks(context, query = {}) {
  requireDesktop(context);
  if (query.unitId !== undefined) { try { parseUnitId(query.unitId); } catch { fail(422, 'invalid_body'); } }
  if (query.taskId !== undefined && typeof query.taskId !== 'string') fail(422, 'invalid_body');
  await settleChecks(context, query.unitId ?? null, { liveOf: context.checkLiveOf });
  const items = (await allRecords(context)).filter(record => (!query.unitId || record.unitId === query.unitId) && (!query.taskId || record.taskId === query.taskId)
    && !['declined', 'withdrawn'].includes(record.state)).slice(0, KEPT).map(publicCheck);
  return { items, total: items.length };
}

// The Report of the task a check is for gets the verdict of every step, and the protocols the person left out as declined (files.md, Protocols of a task).
// Each verdict is written once: a run that was written (`written`) and the declined protocols (`declinedWritten`) are not written again, so Run again appends only the protocol it reran.
export function reportLines(check, date) {
  const lines = [];
  if (!check.declinedWritten) for (const match of check.offer?.matches ?? []) if (!check.runs.some(run => run.name === match.name)) lines.push(`check ${date}: ${match.name}: declined`);
  for (const run of check.runs) {
    if (run.written || !['passed', 'findings', 'not-finished'].includes(run.state)) continue;
    const steps = Array.from({ length: run.steps }, (_, index) => { const item = run.verdicts[index]; return `${index + 1} ${item ? item.verdict : 'not run'}${item?.note ? ` (${item.note})` : !item && run.stoppedAt && index + 1 > run.stoppedAt ? ` (the protocol stopped at step ${run.stoppedAt})` : ''}`; });
    lines.push(`check ${date}: ${run.name}: ${{ passed: 'pass', findings: 'fail', 'not-finished': 'not finished' }[run.state] ?? run.state}. Steps: ${steps.join('; ')}.`);
  }
  return lines;
}
async function reportEntry(context, next) {
  if (!next.taskId) return null;
  const ended = next.state === 'stopped' || next.state === 'done' && next.runs.length > 0 || next.state === 'declined' && (next.offer?.matches?.length ?? 0) > 0;
  if (!ended) return null;
  let task;
  try { task = await loadTask(context, next.taskId); } catch (error) { if (error instanceof CoreError && error.status < 500) return null; throw error; }
  const lines = reportLines(next, stamp(context).slice(0, 10));
  if (!lines.length) return null;
  return { resource: task.relative, recordPath: path.join(context.paths.mind, ...task.relative.split('/')), beforeRevision: task.revision, afterBytes: appendReportLines(task.bytes, lines) };
}
async function save(context, record, before, response, { created = false } = {}) {
  const draft = { ...record, updatedAt: stamp(context) }, report = await reportEntry(context, draft);
  const next = withRevision(report ? { ...draft, reported: true, declinedWritten: true, runs: draft.runs.map(run => ['passed', 'findings', 'not-finished'].includes(run.state) ? { ...run, written: true } : run) } : draft);
  return commitChange(context, { id: randomUUID(), entries: [{ resource: `check:${next.id}`, recordPath: checkFile(context, next.id), beforeRevision: created ? null : revisionOf(before), afterBytes: bytesOf(next) }, ...(report ? [report] : [])],
    events: [{ name: 'check.changed', unitId: next.unitId, data: { checkId: next.id, unitId: next.unitId, revision: next.revision } }], response: { status: response, body: publicCheck(next) } });
}
async function mutate(context, id, change, status = 200) {
  return withLocalChanges(context.store, async () => {
    const { record, bytes } = await readRecord(context, id);
    return save(context, await change(structuredClone(record)), bytes, status);
  });
}
async function unitName(context, unitId) {
  const state = await readUnitState(context, parseUnitId(unitId));
  if (!state) fail(404, 'unit_not_found', 'The agent does not exist.');
  return state.bytes.toString('utf8').match(/^alias:\s*(.+)$/m)?.[1]?.trim() || parseUnitId(unitId).unit;
}
async function tell(context, unitId, subject, body) {
  const { postMailbox } = await import('./chats.mjs');
  await postMailbox({ ...context, principal: { audience: 'desktop', unitId: 'root:master' }, credential: null, receipt: undefined }, unitId, { subject, body, priority: 'normal', replyRequested: false });
}

export const checkMessage = id => `The person pressed Check on this conversation (check ${id}). Look at what actually changed in your work: the files and the commands. Do not run anything yet. Call protocol_list to read the protocols, choose the ones whose scope fits what changed, and call protocol_offer once with each one and one short reason (an empty list when none fits). Never offer every protocol: offer only the ones that match.`;
export const runMessage = (id, names) => `The person chose these protocols for check ${id}: ${names.join(', ')}. Run them one after the other. For each, read it with protocol_list (name), then for each step perform its Task within its Time and compare the outcome with its Result. After every step call protocol_report with the protocol, the step number, the number of steps, one verdict (pass, fail, not applicable, not run, not verifiable) and, for a fail, what you observed. A fail ends its step and the next step still runs unless the protocol's stop line says otherwise. When a fail is the very case the stop line names, so that you stop there, report it with stop set to true; set stop on no other fail, and after any other fail go on with the next step. Put the verdict of each step in your Report.`;

// Check: one record, the agent asked in its inbox (not in the chat: the board draws no message). One open check per conversation.
// What the unit rows and cards need of each conversation's newest check (boards 9-1b, 9-2b): its state and how many findings it kept; `seen` once the person opened them.
export async function checksForView(context) {
  const newest = new Map();
  for (const record of await allRecords(context)) {
    if (['declined', 'withdrawn'].includes(record.state) || newest.has(record.unitId)) continue;
    newest.set(record.unitId, { id: record.id, unitId: record.unitId, taskId: record.taskId, state: record.state, updatedAt: record.updatedAt, seen: record.seen === true,
      findings: record.runs.reduce((count, run) => count + (run.state === 'findings' ? run.findings.length : 0), 0) });
  }
  return [...newest.values()];
}
// The person opened the findings: the row and the card stop asking for them (the check keeps them).
export async function markSeen(context, id) {
  requireDesktop(context, 'chat.post');
  return mutate(context, id, record => ({ ...record, seen: true }));
}

export async function startCheck(context, unitId, input = {}) {
  requireDesktop(context, 'chat.post');
  try { parseUnitId(unitId); } catch { fail(422, 'invalid_body'); }
  if (input.taskId !== undefined && input.taskId !== null && typeof input.taskId !== 'string') fail(422, 'invalid_body');
  await unitName(context, unitId);
  await settleChecks(context, unitId, { liveOf: context.checkLiveOf });
  // An offer nobody answered is withdrawn (each in its own write); then the new check is made, unless the agent is busy with another.
  const waiting = (await allRecords(context)).filter(record => record.unitId === unitId && OPEN_STATES.includes(record.state));
  if (waiting.some(record => BUSY_STATES.includes(record.state))) fail(409, 'check_open', 'A check of this conversation is still open.');
  for (const record of waiting) await mutate(context, record.id, found => ({ ...found, state: 'withdrawn' }));
  const check = await withLocalChanges(context.store, async () => {
    if ((await allRecords(context)).some(record => record.unitId === unitId && BUSY_STATES.includes(record.state))) fail(409, 'check_open', 'A check of this conversation is still open.');
    const id = randomUUID(), now = stamp(context);
    const record = { format: CHECK_FORMAT, id, unitId, chatId: input.chatId ?? null, taskId: input.taskId ?? null, machine: context.paths.machine, state: 'analysing', createdAt: now, updatedAt: now, offer: null, runs: [] };
    return save(context, record, null, 201, { created: true });
  });
  // A message that could not be left in the inbox withdraws the check, so no card waits for an answer nobody was asked for.
  try { await tell(context, unitId, 'Check', checkMessage(check.id)); }
  catch (error) { await mutate(context, check.id, record => ({ ...record, state: 'withdrawn' })).catch(() => {}); throw error; }
  return check;
}

// The agent's answer to Check (tool protocol_offer): the protocols that match with one reason each, or none (9-1f).
export async function offerProtocols(context, input) {
  const actor = requireAgent(context);
  if (!input || typeof input !== 'object' || !Array.isArray(input.matches) || input.matches.length > 64) fail(422, 'invalid_body');
  for (const match of input.matches) if (!match || typeof match !== 'object' || typeof match.name !== 'string' || typeof (match.why ?? '') !== 'string' || (match.why ?? '').length > 240) fail(422, 'invalid_body');
  const found = (await allRecords(context)).find(record => record.unitId === actor.unitId && record.state === 'analysing');
  if (!found) fail(409, 'check_not_open', 'No check of this conversation is waiting for protocols.');
  const protocols = await checkProtocolNames(context, input.matches.map(match => match.name));
  const matches = protocols.map((protocol, index) => ({ name: protocol.name, why: String(input.matches[index].why ?? '').trim(), purpose: protocol.purpose, steps: protocol.steps.length, on: true }));
  // None matches (9-1f, E:11.2): the card says so, has no action and the check is over, so Check can be pressed again.
  return mutate(context, found.id, record => ({ ...record, state: matches.length ? 'offered' : 'done', offer: { at: stamp(context), matches } }));
}

const emptyRun = (name, steps) => ({ name, state: 'waiting', step: 0, steps, verdicts: [], findings: [] });
// The person's choice (D9: nothing runs without it): the ticked names run, the others are left out of the record's runs.
export async function runChecked(context, id, input) {
  requireDesktop(context, 'chat.post');
  if (!input || typeof input !== 'object' || !Array.isArray(input.names) || !input.names.length) fail(422, 'invalid_body');
  const result = await mutate(context, id, async record => {
    if (record.state !== 'offered' || !record.offer) fail(409, 'check_not_offered', 'The check has no offer to run.');
    if (input.expectedRevision !== undefined && input.expectedRevision !== record.revision) fail(409, 'check_changed');
    const catalogue = new Map((await readProtocols(context)).map(protocol => [protocol.name, protocol]));
    const chosen = input.names.map(name => record.offer.matches.find(match => match.name === name) ?? fail(422, 'invalid_protocol', 'The protocol is not in the offer.'));
    if (new Set(input.names).size !== input.names.length) fail(422, 'invalid_protocol', 'The protocols repeat.');
    return { ...record, state: 'running', offer: { ...record.offer, matches: record.offer.matches.map(match => ({ ...match, on: input.names.includes(match.name) })) },
      runs: chosen.map(match => emptyRun(match.name, catalogue.get(match.name)?.steps.length ?? match.steps)) };
  });
  try { await tell(context, result.unitId, 'Run protocols', runMessage(id, input.names)); }
  catch (error) { await mutate(context, id, record => ({ ...record, state: 'stopped', runs: record.runs.map(run => finalRun(run) ? run : { ...run, state: 'not-finished' }) })).catch(() => {}); throw error; }
  return result;
}
// "Not now": the offer is withdrawn and nothing runs (D9, E:11.3 never answered stays open with no expiry).
export async function declineOffer(context, id) {
  requireDesktop(context, 'chat.post');
  return mutate(context, id, record => { if (record.state !== 'offered') fail(409, 'check_not_offered'); return { ...record, state: 'declined' }; });
}

const finalRun = run => ['passed', 'findings', 'not-finished'].includes(run.state);
// The verdict of a run from the verdicts of its steps: a fail is a finding; a step not run or not verifiable never counts as a pass (`files.md`, Verdicts).
export function runOutcome(run) {
  const verdicts = run.verdicts.filter(Boolean);
  if (verdicts.some(item => item.verdict === 'fail')) return 'findings';
  if (verdicts.length < run.steps || verdicts.some(item => ['not run', 'not verifiable'].includes(item.verdict))) return 'not-finished';
  return 'passed';
}
const settled = record => ({ ...record, state: record.runs.every(finalRun) ? 'done' : 'running' });

// The agent's report of one step (tool protocol_report): the run row moves, the verdicts are kept, the last step settles the run (9-2a).
export async function reportStep(context, input) {
  const actor = requireAgent(context);
  if (!input || typeof input.protocol !== 'string' || !Number.isSafeInteger(input.step) || !Number.isSafeInteger(input.steps) || input.step < 1 || input.steps > 100
    || !VERDICTS.includes(input.verdict) || input.finding !== undefined && (typeof input.finding !== 'string' || input.finding.length > 1000)
    || input.stop !== undefined && (typeof input.stop !== 'boolean' || input.stop && input.verdict !== 'fail')) fail(422, 'invalid_body');
  const found = (await allRecords(context)).find(record => record.unitId === actor.unitId && record.state === 'running' && record.runs.some(run => run.name === input.protocol && !finalRun(run)));
  if (!found) fail(409, 'check_not_open', 'No running protocol of this conversation has this name.');
  return mutate(context, found.id, record => {
    // The steps of a protocol are the catalogue's, set when the person chose it: the agent's total never replaces them, and a step beyond them is refused (D9, files.md: Passed only when every step passed).
    const own = record.runs.find(run => run.name === input.protocol);
    if (input.step > own.steps) fail(422, 'invalid_body', 'The step is beyond the protocol.');
    // A fail the agent says is the case its protocol's stop line names settles the run at once: its finding counts and the steps after it were not run (files.md, Verdicts).
    // Without that word a fail settles nothing: the steps go on, and a turn that ends first settles the run (settleTurnEnd).
    const stops = input.stop === true;
    const runs = record.runs.map(run => {
      if (run.name !== input.protocol) return run;
      const verdicts = [...run.verdicts]; verdicts[input.step - 1] = { step: input.step, verdict: input.verdict, ...(input.finding ? { note: input.finding.trim() } : {}) };
      const next = { ...run, step: Math.max(run.step, input.step), verdicts: Array.from(verdicts, item => item ?? null),
        findings: verdicts.filter(item => item?.verdict === 'fail').map(item => item.note ?? `Step ${item.step}`) };
      if (next.verdicts.filter(Boolean).length >= next.steps) return { ...next, state: runOutcome(next) };
      return stops ? { ...next, state: 'findings', stoppedAt: input.step } : { ...next, state: 'running' };
    });
    return settled({ ...record, runs });
  });
}

// Stop: before the offer it withdraws the check; while protocols run, each one that has not ended is "not finished" and can be run again (E:11.4).
export async function stopCheck(context, id) {
  requireDesktop(context, 'session.stop');
  return mutate(context, id, async record => {
    if (!OPEN_STATES.includes(record.state)) fail(409, 'check_closed', 'The check has ended.');
    if (record.state !== 'running') return { ...record, state: 'withdrawn' };
    // A run of a protocol that stops at a fail, with a fail already recorded, is a finding; the others that did not end are "not finished".
    const stopping = await stoppingNames(context);
    return { ...record, state: 'stopped', runs: record.runs.map(run => endRun(run, stopping) ?? { ...run, state: 'not-finished' }) };
  });
}

// "Run again" on one protocol that did not finish (9-2b): its row starts over and the agent is told which one.
export async function rerunProtocol(context, id, input) {
  requireDesktop(context, 'chat.post');
  if (!input || typeof input.name !== 'string') fail(422, 'invalid_body');
  let unitId;
  await settleChecks(context, null, { liveOf: context.checkLiveOf });
  const result = await mutate(context, id, async record => {
    const run = record.runs.find(item => item.name === input.name);
    if (!run || run.state !== 'not-finished') fail(409, 'check_closed', 'Only a protocol that did not finish runs again.');
    if ((await allRecords(context)).some(other => other.id !== id && other.unitId === record.unitId && BUSY_STATES.includes(other.state))) fail(409, 'check_open', 'A check of this conversation is still open.');
    unitId = record.unitId;
    return { ...record, state: 'running', runs: record.runs.map(item => item.name === input.name ? emptyRun(item.name, item.steps) : item) };
  });
  try { await tell(context, unitId, 'Run protocols', runMessage(id, [input.name])); }
  catch (error) { await mutate(context, id, record => ({ ...record, state: 'stopped', runs: record.runs.map(run => run.name === input.name ? { ...run, state: 'not-finished' } : run) })).catch(() => {}); throw error; }
  return result;
}

// The three agent tools (mcp.mjs): the catalogue, the answer to Check and the report of a step.
export async function callProtocolTool(context, name, args) {
  requireAgent(context);
  if (name === 'protocol_offer') return offerProtocols(context, args);
  if (name === 'protocol_report') return reportStep(context, args);
  const protocols = await readProtocols(context);
  if (args?.name === undefined) { const { protocolIndex } = await import('./protocols.mjs'); return { protocols: protocolIndex(protocols) }; }
  const found = protocols.find(protocol => protocol.name === args.name);
  if (!found) fail(404, 'protocol_not_found', 'No protocol has this name.');
  const { text, ...protocol } = found;
  return { protocol, text };
}
