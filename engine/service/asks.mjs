import { listDurableDirectory, durableFileFailure } from '../relan/durable-files.mjs';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';
import { CoreError, canonicalJson, hashText, isUuid, parseUnitId, uuidV8 } from './identity.mjs';
import { atomicWrite, noteProjectionChange, readBytes, withLocks } from './store.mjs';
import { publishDomainEvents } from './events.mjs';
import { SKIPPED_DIRECTORIES, credentialLike, excludedPath } from './intake.mjs';
import { applyConflict, publicConflict } from './conflicts.mjs';

// One ask (task 070, B21a): everything an agent or the system needs from the person has one contract. Who asks (agent and
// machine), a title, a one-line purpose, a shape, its items, then progress, result or stopped. The shapes the service keeps
// itself are choose, type and pick (reading folders and files); approve, review, plan and join keep their own engines and
// routes and are listed through the same contract. One ask at a time per conversation; the rest wait behind it.
export const SHAPES = Object.freeze(['approve', 'choose', 'pick', 'review', 'plan', 'join', 'type', 'conflict', 'offer']);
const FORMAT = 'onem1nd-ask-v1';
const RECORD_FORMAT = 'onem1nd-ask-record-v1';
const PATH_LIMIT = 32, ENTRY_LIMIT = 20000, DEPTH_LIMIT = 16, FILE_LIMIT = 8 * 1024 * 1024, TEXT_SLICE = 60000, RECORDS_KEPT = 2000, ASKS_LISTED = 500;
// conflict (B21c): two versions of one thing, kept by the service, answered with the version that stays.
// offer (board row 8, 12-4): what the service itself offers about folders and Git, kept by git-setup.mjs and work-copies.mjs.
const NATIVE = new Set(['choose', 'type', 'pick', 'conflict', 'offer']);
const OPEN_STATES = new Set(['pending']);

const fail = (status, code, message) => { throw new CoreError(status, code, message); };
const stamp = context => new Date(context.now?.() ?? Date.now()).toISOString();
const actorOf = context => context.principal ?? context.credential ?? {};
const asksDirectory = context => path.join(context.paths.localDirectory, 'asks');
const askFile = (context, id) => {
  if (!isUuid(id)) fail(404, 'ask_not_found', 'The ask does not exist.');
  return path.join(asksDirectory(context), `${id}.json`);
};
const recordsFile = (context, project) => path.join(asksDirectory(context), 'records', `${project ? `project-${hashText(project).slice(0, 24)}` : 'mind'}.jsonl`);
const json = value => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const inside = (parent, child) => { const rel = path.relative(path.resolve(parent), path.resolve(child)); return rel === '' || rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };
const samePath = (left, right) => process.platform === 'win32' ? path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase() : path.resolve(left) === path.resolve(right);

export function projectOf(unitId) {
  try { const scope = parseUnitId(unitId).scope; return scope.kind === 'project' ? scope.name : null; } catch { return null; }
}

function agentOf(context) {
  const actor = actorOf(context);
  if (actor.audience !== 'agent' || typeof actor.unitId !== 'string' || !actor.unitId) fail(403, 'forbidden', 'Only an agent asks through its tools.');
  return actor;
}

// The person answers on the desktop. The phone answers only what it answered before this contract (permissions it may
// answer and task reviews, through their own routes); a native ask is never answered, stopped or retried there.
function person(context) {
  const audience = actorOf(context).audience;
  if (audience === 'phone') fail(403, 'phone_read_only', 'This ask is answered on the computer.');
  if (audience !== 'desktop') fail(403, 'forbidden', 'Only the person answers an ask.');
}

function changed(context, ask) {
  noteProjectionChange(context.store);
  // A notice that cannot be delivered never undoes the change it tells about.
  try { publishDomainEvents(context, [{ name: 'ask.changed', unitId: ask.unitId, data: { askId: ask.id, unitId: ask.unitId, state: ask.state } }]); } catch { /* the view is rebuilt on the next read */ }
}

async function load(context, id) {
  const bytes = await readBytes(context.store, askFile(context, id));
  if (!bytes) fail(404, 'ask_not_found', 'The ask does not exist.');
  const ask = JSON.parse(bytes);
  if (ask.format !== FORMAT || ask.id !== id) fail(409, 'corrupt_resource', 'The ask record is not valid.');
  return ask;
}

async function save(context, ask) {
  ask.updatedAt = stamp(context);
  await atomicWrite(context.store, askFile(context, ask.id), json(ask));
  changed(context, ask);
  return ask;
}

const text = (value, max, label, required = true) => {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) fail(422, 'invalid_body', `The ${label} is not valid.`);
  return value.trim();
};

function exact(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) fail(422, 'invalid_body', 'The ask is not valid.');
}

async function created(context, actor, requestId, build) {
  if (!isUuid(requestId)) fail(422, 'invalid_body', 'The requestId must be a UUID.');
  const id = uuidV8(['ask', actor.unitId, requestId]);
  return withLocks(context.store, [`ask:${id}`], async () => {
    const existing = await readBytes(context.store, askFile(context, id));
    if (existing) return publicAsk(JSON.parse(existing), 'agent');
    const ask = { format: FORMAT, id, requestId, unitId: actor.unitId, sessionId: actor.sessionId ?? null, machine: context.paths.machine,
      state: 'pending', answer: null, createdAt: stamp(context), answeredAt: null, ...await build(id) };
    return publicAsk(await save(context, ask), 'agent');
  });
}

// choose: one of 2 to 8 options. type: a line of text.
export async function createAsk(context, input) {
  const actor = agentOf(context);
  exact(input, ['shape', 'title', 'purpose', 'options', 'placeholder', 'requestId']);
  if (!['choose', 'type'].includes(input.shape)) fail(422, 'invalid_body', 'The shape is choose or type; reading uses read_request.');
  const title = text(input.title, 160, 'title'), purpose = text(input.purpose, 400, 'purpose', false);
  return created(context, actor, input.requestId, async id => {
    if (input.shape === 'type') {
      if (input.options !== undefined) fail(422, 'invalid_body', 'A typed answer has no options.');
      return { shape: 'type', title, purpose, placeholder: text(input.placeholder, 120, 'placeholder', false) };
    }
    if (!Array.isArray(input.options) || input.options.length < 2 || input.options.length > 8) fail(422, 'invalid_body', 'Choose needs 2 to 8 options.');
    const options = input.options.map((option, index) => {
      exact(option, ['label', 'detail']);
      return { id: uuidV8(['ask-option', id, String(index)]), label: text(option.label, 120, 'option'), detail: text(option.detail, 200, 'option detail', false) };
    });
    return { shape: 'choose', title, purpose, options };
  });
}

// ---- reading: measured on the request, granted on the answer, read through the service

async function entryOf(file) {
  try { return await lstat(file); } catch (error) { if (['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'ENOTDIR'].includes(error.code)) return null; throw error; }
}

async function measure(target, budget) {
  const top = await entryOf(target);
  if (!top) return { missing: true };
  if (top.isSymbolicLink()) return { link: true };
  if (top.isFile()) return { kind: 'file', files: [{ path: target, bytes: top.size, mtimeMs: top.mtimeMs }] };
  if (!top.isDirectory()) return { missing: true };
  const files = [];
  let skipped = 0;
  const walk = async (directory, depth) => {
    if (depth > DEPTH_LIMIT) { skipped++; return; }
    let entries;
    try { entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name)); }
    catch (error) { if (['EACCES', 'EPERM', 'EBUSY', 'ENOENT'].includes(error.code)) { skipped++; return; } throw error; }
    for (const entry of entries) {
      if (++budget.entries > ENTRY_LIMIT) fail(413, 'ask_limit', 'The folders hold more than 20,000 entries; ask for fewer or smaller folders.');
      const file = path.join(directory, entry.name);
      // Links are never followed, and nothing under a secret, a token, an account or a credential folder is offered.
      if (entry.isSymbolicLink() || excludedPath(entry.name) || entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name.toLowerCase())) { skipped++; continue; }
      if (entry.isDirectory()) { if (!(budget.own ?? []).some(own => samePath(own, file))) await walk(file, depth + 1); else skipped++; }
      else if (entry.isFile()) {
        const stats = await entryOf(file);
        if (stats?.isFile()) files.push({ path: file, bytes: stats.size, mtimeMs: stats.mtimeMs });
      }
    }
  };
  await walk(target, 0);
  return { kind: 'folder', files, skipped };
}

const evidenceRevision = files => hashText(canonicalJson(files.map(file => [file.path, file.bytes, file.mtimeMs])));

export async function requestRead(context, input) {
  const actor = agentOf(context);
  exact(input, ['paths', 'purpose', 'requestId']);
  if (!Array.isArray(input.paths) || !input.paths.length || input.paths.length > PATH_LIMIT) fail(422, 'invalid_body', 'Ask to read 1 to 32 paths.');
  const purpose = text(input.purpose, 400, 'purpose');
  const targets = input.paths.map(value => {
    if (typeof value !== 'string' || !value || value.length > 4096 || !path.isAbsolute(value)) fail(422, 'invalid_body', 'Each path must be absolute.');
    const target = path.resolve(value);
    // The M1ND and the service's own folder are read through their own tools; a fixture is confined to its root.
    if (inside(context.paths.mind, target) || inside(context.paths.localDirectory, target)) fail(422, 'invalid_body', 'This M1ND and the service folder are not read through an ask.');
    if (context.store.confineRoot && !inside(context.store.confineRoot, target)) fail(422, 'invalid_body', 'The path is outside the confined root.');
    return target;
  });
  return created(context, actor, input.requestId, async id => {
    const items = [], omitted = [], evidence = {}, budget = { entries: 0, own: [context.paths.mind, context.paths.localDirectory] };
    for (const target of [...new Set(targets)]) {
      if (excludedPath(target)) { omitted.push({ path: target, reason: 'secret' }); continue; }
      const found = await measure(target, budget);
      if (found.missing || found.link) { omitted.push({ path: target, reason: found.link ? 'link' : 'missing' }); continue; }
      const itemId = uuidV8(['ask-item', id, target]);
      evidence[itemId] = found.files;
      items.push({ id: itemId, path: target, name: path.basename(target) || target, parent: path.dirname(target), kind: found.kind,
        files: found.files.length, bytes: found.files.reduce((sum, file) => sum + file.bytes, 0), skipped: found.skipped ?? 0 });
    }
    if (!items.length) fail(422, 'invalid_body', 'Nothing asked for can be offered.');
    return { shape: 'pick', title: '', purpose, own: budget.own, items, omitted, evidence, revision: evidenceRevision(Object.values(evidence).flat()),
      granted: [], read: {}, skippedFiles: [], progress: null, stoppedAt: null, doneAt: null };
  });
}

async function stale(ask, itemIds) {
  for (const id of itemIds) {
    const item = ask.items.find(entry => entry.id === id);
    const found = await measure(item.path, { entries: 0, own: ask.own ?? [] });
    if (found.missing || found.link || evidenceRevision(found.files) !== evidenceRevision(ask.evidence[id])) return true;
  }
  return false;
}

function grantedFiles(ask) {
  return ask.granted.flatMap(id => ask.evidence[id] ?? []);
}

function progressOf(ask) {
  const files = grantedFiles(ask);
  const done = files.filter(file => Object.hasOwn(ask.read, file.path));
  return { files: done.length, bytes: done.reduce((sum, file) => sum + file.bytes, 0), totalFiles: files.length, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0) };
}

// ---- answering

export async function answerAsk(context, id, input) {
  person(context);
  exact(input, ['decision', 'optionId', 'text', 'itemIds', 'expectedState', 'path', 'side']);
  let record = null;
  const result = await withLocks(context.store, [`ask:${id}`], async () => {
    const ask = await load(context, id);
    // A Git install that failed is answered again (Retry or Not now); every other ask answers once.
    if (ask.state !== 'pending' && !(ask.shape === 'offer' && ask.state === 'failed')) fail(409, 'ask_answered', 'The ask was already answered.');
    const answeredAt = stamp(context);
    if (ask.shape === 'choose') {
      if (input.decision === 'not-now') { ask.state = 'declined'; ask.answer = { decision: 'not-now' }; }
      else if (input.decision === 'choose') {
        const option = ask.options.find(item => item.id === input.optionId);
        if (!option) fail(422, 'invalid_body', 'Choose one of the options.');
        ask.state = 'answered'; ask.answer = { decision: 'choose', optionId: option.id, label: option.label };
      } else fail(422, 'invalid_body', 'Choose an option or Not now.');
    } else if (ask.shape === 'type') {
      if (input.decision === 'skip') { ask.state = 'declined'; ask.answer = { decision: 'skip' }; }
      else if (input.decision === 'send') { ask.state = 'answered'; ask.answer = { decision: 'send', text: text(input.text, 4000, 'answer') }; }
      else fail(422, 'invalid_body', 'Send an answer or Skip.');
    } else if (ask.shape === 'pick') {
      if (input.decision === 'not-now') { ask.state = 'declined'; ask.answer = { decision: 'not-now' }; }
      else if (input.decision === 'grant') {
        const ids = input.itemIds === 'all' ? ask.items.map(item => item.id) : input.itemIds;
        if (!Array.isArray(ids) || !ids.length || ids.some(item => !ask.items.some(entry => entry.id === item))) fail(422, 'invalid_body', 'Choose at least one of the places.');
        const chosen = ask.items.filter(item => ids.includes(item.id)).map(item => item.id);
        // A place that changed since it was measured is not what the person saw: the ask is refused and the agent asks again.
        if (await stale(ask, chosen)) {
          ask.state = 'stale'; ask.answeredAt = answeredAt;
          await save(context, ask);
          fail(409, 'ask_stale', 'The places changed since they were measured; the agent has to ask again.');
        }
        ask.state = 'reading'; ask.granted = chosen;
        ask.answer = { decision: 'grant', itemIds: chosen, paths: ask.items.filter(item => chosen.includes(item.id)).map(item => item.path) };
        ask.progress = progressOf(ask);
      } else fail(422, 'invalid_body', 'Read all, read the chosen places, or Not now.');
    } else if (ask.shape === 'conflict' && ask.source === 'copy') {
      // Per file (8-4): the ask stays until every file has its answer, then the copy is joined.
      const { answerCopyConflict } = await import('./work-copies.mjs');
      if (!await answerCopyConflict(context, ask, input)) { await save(context, ask); return publicAsk(ask, 'desktop'); }
    } else if (ask.shape === 'offer') {
      if (ask.offer === 'git') (await import('./git-setup.mjs')).answerGitOffer(context, ask, input);
      else if (ask.offer === 'copies') await (await import('./work-copies.mjs')).answerCopiesOffer(context, ask, input);
      else fail(409, 'ask_unsupported', 'This offer is answered through its own route.');
      // Install keeps the card as it was while the call runs: it is answered when the result comes.
      if (ask.state === 'installing') { await save(context, ask); return publicAsk(ask, 'desktop'); }
    } else if (ask.shape === 'conflict') {
      if (input.decision === 'not-now') { ask.state = 'declined'; ask.answer = { decision: 'not-now' }; }
      else if (input.decision === 'keep') {
        const option = ask.options.find(item => item.id === input.optionId);
        if (!option) fail(422, 'invalid_body', 'Keep one of the versions.');
        await applyConflict(context, ask, option.id);
        ask.state = 'answered'; ask.answer = { decision: 'keep', optionId: option.id, machine: option.machine ?? null, kind: option.kind };
      } else fail(422, 'invalid_body', 'Keep one of the versions, or Not now.');
    } else fail(409, 'ask_unsupported', 'This ask is answered through its own route.');
    ask.answeredAt = answeredAt;
    await save(context, ask);
    // The offers and the copy conflicts leave their own line in the chat (a join, a result), not an answer record.
    if (ask.shape !== 'offer' && ask.source !== 'copy') record = { ...answerRecord({ kind: 'ask', ask, decision: ask.answer.decision }), answeredAt };
    return publicAsk(ask, 'desktop');
  });
  if (record) await writeRecord(context, record);
  return result;
}

export async function stopAsk(context, id) {
  person(context);
  return withLocks(context.store, [`ask:${id}`], async () => {
    const ask = await load(context, id);
    if (ask.state !== 'reading') return publicAsk(ask, 'desktop');
    ask.state = 'stopped'; ask.stoppedAt = stamp(context);
    return publicAsk(await save(context, ask), 'desktop');
  });
}

export async function retryAsk(context, id) {
  person(context);
  return withLocks(context.store, [`ask:${id}`], async () => {
    const ask = await load(context, id);
    if (ask.state !== 'stopped') fail(409, 'ask_not_stopped', 'Only a stopped reading is retried.');
    const pending = ask.granted.filter(itemId => (ask.evidence[itemId] ?? []).some(file => !Object.hasOwn(ask.read, file.path)));
    if (await stale(ask, pending)) { ask.state = 'stale'; await save(context, ask); fail(409, 'ask_stale', 'The places changed since they were measured; the agent has to ask again.'); }
    ask.state = 'reading'; ask.stoppedAt = null; ask.progress = progressOf(ask);
    return publicAsk(await save(context, ask), 'desktop');
  });
}

// ---- the agent's side

export async function readAskStatus(context, id, page = {}) {
  const actor = actorOf(context);
  const ask = await load(context, id);
  if (actor.audience === 'agent' && actor.unitId !== ask.unitId) fail(403, 'forbidden', 'The ask belongs to another agent.');
  if (!['agent', 'desktop', 'phone'].includes(actor.audience)) fail(403, 'forbidden', 'The ask is not readable here.');
  return publicAsk(ask, actor.audience, page);
}

export async function readGrantedFile(context, input) {
  const actor = agentOf(context);
  exact(input, ['askId', 'path', 'start', 'end']);
  if (typeof input.path !== 'string' || !path.isAbsolute(input.path)) fail(422, 'invalid_body', 'The path must be absolute.');
  const start = input.start ?? 0;
  if (!Number.isInteger(start) || start < 0 || input.end !== undefined && (!Number.isInteger(input.end) || input.end < start)) fail(422, 'invalid_body', 'The range is not valid.');
  return withLocks(context.store, [`ask:${input.askId}`], async () => {
    const ask = await load(context, input.askId);
    if (actor.unitId !== ask.unitId) fail(403, 'forbidden', 'The grant belongs to another agent.');
    if (ask.state === 'stopped') fail(403, 'ask_withdrawn', 'The person stopped this reading.');
    if (!['reading', 'done'].includes(ask.state)) fail(403, 'ask_not_granted', 'Nothing was granted to read.');
    const file = grantedFiles(ask).find(entry => samePath(entry.path, input.path));
    if (!file || excludedPath(file.path)) fail(403, 'ask_not_granted', 'The file is outside what the person granted.');
    const stats = await entryOf(file.path);
    if (!stats?.isFile() || stats.isSymbolicLink() || stats.size !== file.bytes || stats.mtimeMs !== file.mtimeMs) fail(409, 'source_changed', 'The file changed after it was measured.');
    if (stats.size > FILE_LIMIT) fail(413, 'file_limit', 'The file exceeds 8 MB.');
    const handle = await open(file.path, 'r');
    let bytes;
    try { bytes = await handle.readFile(); } finally { await handle.close(); }
    let body = null, refused = null;
    try { body = new TextDecoder('utf-8', { fatal: true }).decode(bytes); if (body.includes('\0')) refused = 'non_text'; }
    catch { refused = 'non_text'; }
    if (!refused && credentialLike(body)) refused = 'sensitive_content';
    if (!Object.hasOwn(ask.read, file.path)) {
      ask.read[file.path] = refused ? 0 : file.bytes;
      if (refused) ask.skippedFiles.push({ path: file.path, reason: refused });
      ask.progress = progressOf(ask);
      if (ask.progress.files === ask.progress.totalFiles) { ask.state = 'done'; ask.doneAt = stamp(context); }
      await save(context, ask);
    }
    if (refused) fail(422, refused, refused === 'non_text' ? 'Only text files are read.' : 'Credential-like content is never read.');
    const end = Math.min(input.end ?? start + TEXT_SLICE, start + TEXT_SLICE, body.length);
    return { askId: ask.id, path: file.path, length: body.length, start, end, text: body.slice(start, end), progress: ask.progress, state: ask.state };
  });
}

// What a reader sees. The measured file list is the service's own; the agent gets it only for what was granted.
export function publicAsk(ask, audience = 'desktop', page = {}) {
  const view = { id: ask.id, shape: ask.shape, state: ask.state, unitId: ask.unitId, machine: ask.machine, title: ask.title, purpose: ask.purpose,
    createdAt: ask.createdAt, answeredAt: ask.answeredAt, answer: ask.answer };
  if (ask.shape === 'choose') view.options = ask.options;
  if (ask.shape === 'type') view.placeholder = ask.placeholder ?? '';
  if (ask.shape === 'conflict') Object.assign(view, publicConflict(ask), ask.source === 'copy' ? { rows: ask.rows ?? [], leadId: ask.leadId ?? null, copyName: ask.subject?.name ?? '', folder: ask.subject?.folder ?? '', joinId: ask.joinId ?? null } : {});
  if (ask.shape === 'offer') Object.assign(view, { offer: ask.offer, folder: ask.folder ?? null, result: ask.result ?? null, copies: ask.copies ?? [] });
  if (ask.shape === 'pick') {
    // `read` is how many files of a place were read through the service, so each place shows its own state.
    Object.assign(view, { items: ask.items.map(({ id, path: where, name, parent, kind, files, bytes }) => ({ id, path: where, name, parent, kind, files, bytes,
      read: (ask.evidence[id] ?? []).filter(file => Object.hasOwn(ask.read, file.path)).length })),
      omitted: ask.omitted, granted: ask.granted, progress: ask.granted.length ? progressOf(ask) : null, stoppedAt: ask.stoppedAt, doneAt: ask.doneAt,
      skipped: ask.skippedFiles.length });
    if (['reading', 'done', 'stopped'].includes(ask.state) && ['agent', 'desktop'].includes(audience)) {
      const offset = Number.isInteger(page.offset) && page.offset >= 0 ? page.offset : 0, limit = Math.min(Number.isInteger(page.limit) && page.limit > 0 ? page.limit : 500, 500);
      let seen = 0;
      view.granted = ask.granted.map(itemId => {
        const item = ask.items.find(entry => entry.id === itemId);
        const files = (ask.evidence[itemId] ?? []).filter(() => { seen++; return seen > offset && seen <= offset + limit; })
          .map(file => ({ path: file.path, bytes: file.bytes, read: Object.hasOwn(ask.read, file.path) }));
        return { id: itemId, path: item.path, files };
      });
      view.nextOffset = seen > offset + limit ? offset + limit : null;
    }
  }
  return view;
}

// ---- the unified list: every pending ask in one contract, one at a time per conversation

export function askShape(item) {
  if (item.kind === 'approval' || item.approvalId && item.kind !== 'plan') return 'approve';
  if (item.kind === 'ask') return item.shape;
  if (item.kind === 'offer') return item.shape ?? 'pick';
  return { review: 'review', plan: 'plan', join: 'join', message: 'type', question: 'type' }[item.kind] ?? 'approve';
}

// What the phone may answer today: a permission it may answer (never Always), a task review and a message. Everything else
// is answered on the computer.
function phoneAnswers(item) {
  if (item.kind === 'approval') return item.desktopOnly !== true && !['session.open', 'git.commit', 'git.push', 'plan.message.extend'].includes(item.action);
  return ['review', 'message', 'question'].includes(item.kind);
}

export function queueAsks(items) {
  const pending = items.filter(item => OPEN_STATES.has(item.state ?? 'pending'));
  const groups = new Map();
  for (const item of pending) {
    const key = item.unitId ?? `alone:${item.id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  const queued = [];
  const byUnit = {};
  for (const [key, group] of groups) {
    group.sort((left, right) => String(left.since ?? '').localeCompare(String(right.since ?? '')) || String(left.id).localeCompare(String(right.id)));
    if (!key.startsWith('alone:')) byUnit[key] = group.length;
    group.forEach((item, index) => queued.push({ ...item, shape: askShape(item), position: index + 1, count: group.length,
      behind: index === 0 ? group.length - 1 : 0, phone: phoneAnswers(item) }));
  }
  queued.sort((left, right) => left.position - right.position || String(left.since ?? '').localeCompare(String(right.since ?? '')) || String(left.id).localeCompare(String(right.id)));
  return { items: queued, total: queued.length, conversations: groups.size, byUnit };
}

// The asks the service keeps itself, as items of the waiting list (newest 500).
export async function loadAskItems(context) {
  const names = (await listDurableDirectory(asksDirectory(context))).filter(name => /^[0-9a-f-]{36}\.json$/.test(name));
  const items = [];
  for (const name of names) {
    let ask;
    const bytes = await readBytes(context.store, path.join(asksDirectory(context), name));
    try { ask = JSON.parse(bytes); } catch { continue; }
    if (ask?.format !== FORMAT || !NATIVE.has(ask.shape)) continue;
    const view = publicAsk(ask, 'list');
    items.push({ ...view, id: `ask:${ask.id}`, askId: ask.id, kind: 'ask', since: ask.createdAt, chatId: null, approvalId: null, taskId: null, messageId: null, blocking: true });
  }
  items.sort((left, right) => String(right.since).localeCompare(String(left.since)) || left.id.localeCompare(right.id));
  return items.slice(0, ASKS_LISTED).reverse();
}

// The join requests a member of this network waits on, as asks in the Overseer's conversation.
export function joinAsks(enrollments = []) {
  return enrollments.map(entry => ({ id: `join:${entry.id}`, kind: 'join', shape: 'join', state: 'pending', unitId: 'root:overseer', machine: entry.machine,
    title: entry.machine, since: entry.requestedAt, expiresAt: entry.expiresAt, enrollmentId: entry.id, verification: entry.verification, binding: entry.binding,
    chatId: null, approvalId: null, taskId: null, messageId: null, blocking: true }));
}

// ---- the record every answered ask writes: who asked, what, the answer in the person's words, when

export function answerRecord({ kind, ask, decision, text: words = null }) {
  if (kind === 'approval') return { kind, shape: 'approve', who: ask.unitId, machine: ask.machine ?? null, what: ask.display ?? ask.action, askedAt: ask.createdAt ?? ask.since ?? null,
    action: ask.action, answer: { decision } };
  if (kind === 'review') return { kind, shape: 'review', who: ask.toId ?? ask.unitId, machine: ask.machine ?? null, what: ask.title, number: ask.number ?? null, askedAt: ask.date ?? ask.since ?? null,
    answer: decision === 'open' ? { decision: 'send-back', text: words ?? '' } : { decision: 'accept' } };
  if (kind === 'plan') return { kind, shape: 'plan', who: ask.roles?.coordinator?.unitId ?? ask.unitId ?? null, machine: ask.machine ?? null, what: ask.title, askedAt: ask.createdAt ?? null,
    answer: { decision, tasks: ask.tasks?.length ?? 0 } };
  if (kind === 'join') return { kind, shape: 'join', who: 'root:overseer', machine: ask.machine, what: `${ask.machine} asks to join`, askedAt: ask.requestedAt ?? null, answer: { decision } };
  if (kind === 'phone') return { kind, shape: 'join', who: 'root:overseer', machine: null, phone: ask.name, what: `${ask.name} asks to connect`, askedAt: ask.requestedAt ?? null, answer: { decision } };
  if (kind === 'offer') return { kind, shape: ask.shape ?? 'pick', who: 'root:overseer', machine: ask.machine ?? null, what: ask.title, askedAt: ask.since ?? null, answer: { decision, ...(words ? { text: words } : {}) } };
  const answer = { ...ask.answer };
  if (ask.shape === 'choose' && answer.decision === 'choose') answer.text = answer.label;
  return { kind: 'ask', shape: ask.shape, who: ask.unitId, machine: ask.machine, what: ask.shape === 'pick' ? ask.purpose : ask.title,
    ...(ask.shape === 'conflict' ? { subjectKind: ask.subjectKind, source: ask.source } : {}),
    askedAt: ask.createdAt, askId: ask.id, answer };
}

export async function writeRecord(context, record) {
  const project = projectOf(record.who);
  const line = { format: RECORD_FORMAT, project, answeredAt: record.answeredAt ?? stamp(context), ...record };
  const file = recordsFile(context, project);
  await withLocks(context.store, [`ask-records:${project ?? ''}`], async () => {
    const lines = ((await readBytes(context.store, file))?.toString('utf8') ?? '').split('\n').filter(Boolean);
    lines.push(JSON.stringify(line));
    await atomicWrite(context.store, file, Buffer.from(`${lines.slice(-RECORDS_KEPT).join('\n')}\n`));
  });
  try { publishDomainEvents(context, [{ name: 'ask.recorded', unitId: record.who, data: { unitId: record.who, project } }]); } catch { /* the record is written */ }
  return line;
}

// A failure to write the record never undoes the answer it records.
export async function recordQuietly(context, record) {
  try { return await writeRecord(context, record); } catch (error) { if (durableFileFailure(error)) throw error; return null; }
}

export async function readAskRecords(context, query = {}) {
  const audience = actorOf(context).audience;
  if (!['desktop', 'phone'].includes(audience)) fail(403, 'forbidden', 'The records are the person\'s.');
  const project = query.project === undefined || query.project === '' ? null : text(query.project, 120, 'project');
  const bytes = await readBytes(context.store, recordsFile(context, project));
  let items = (bytes?.toString('utf8') ?? '').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } })
    .filter(item => item?.format === RECORD_FORMAT && item.project === project);
  if (typeof query.unitId === 'string') items = items.filter(item => item.who === query.unitId);
  const limit = Math.min(Math.max(Number(query.limit) || 200, 1), 500);
  return { items: items.slice(-limit), total: items.length };
}
