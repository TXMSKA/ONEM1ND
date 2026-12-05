import { lstatDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { removeSyncRevision } from '../sync/store.mjs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { CoreError, hashBytes, uuidV8 } from './identity.mjs';
import { atomicWrite, checkRevision, commitChange, noteProjectionChange, readBytes, revisionOf, withLocalChanges, withLocks } from './store.mjs';
import { publishDomainEvents } from './events.mjs';

// One conflict card, as an ask (task 070, B21c, board frames 13.10 to 13.12). Three situations leave two versions of the same
// thing and only the person can say which one stays: a file of this M1ND changed on two computers while they were apart (sync
// keeps the other version as a conflict copy beside it), the canvas arranged on two computers (the same, for the layout), and a
// text whose draft could not be saved here because a newer version was saved elsewhere. Each becomes one ask in the Overseer's
// conversation with the versions as its options; Keep applies the choice. Not now leaves both versions where they are.
const FORMAT = 'onem1nd-ask-v1';
const OVERSEER = 'root:overseer';
const COPY = /^(.*)\.conflict-(.+)-(\d{8}T\d{9}Z)(?:-[0-9a-f]{8})?$/;
const DRAFT_LIMIT = 1024 * 1024;
const SNIPPET = 160;

const fail = (status, code, message) => { throw new CoreError(status, code, message); };
const stamp = context => new Date(context.now?.() ?? Date.now()).toISOString();
const askFile = (context, id) => path.join(context.paths.localDirectory, 'asks', `${id}.json`);
const slash = value => String(value ?? '').replaceAll('\\', '/');

// "20261112T100400000Z" back to an ISO time.
function copyTime(value) {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/.exec(value ?? '');
  return match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7]}Z` : null;
}

export function parseConflictCopy(relative) {
  const name = path.posix.basename(slash(relative));
  const match = COPY.exec(name);
  if (!match) return null;
  const directory = path.posix.dirname(slash(relative));
  return { target: directory === '.' ? match[1] : `${directory}/${match[1]}`, machine: match[2], at: copyTime(match[3]) };
}

// What kind of thing the versions are of, so the card can name it.
export function subjectKind(relative) {
  const file = slash(relative);
  if (file === 'user/gui/layout.json') return 'layout';
  if (/^user\/gui\/canvas\/cards\/[0-9a-f-]{36}\.json$/.test(file)) return 'note';
  return 'file';
}

function textOf(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
}

function snippet(kind, bytes) {
  const text = textOf(bytes);
  if (text === null) return '';
  if (kind === 'note') { try { return String(JSON.parse(text).text ?? '').replace(/\s+/g, ' ').trim().slice(0, SNIPPET); } catch { return ''; } }
  const line = text.split(/\r?\n/).map(item => item.replace(/^#+\s*/, '').trim()).find(Boolean) ?? '';
  return line.slice(0, SNIPPET);
}

// How two layouts differ: the places one of them sets that the other does not, counted per version.
export function layoutDifference(mine, theirs) {
  const parse = bytes => { try { return JSON.parse(textOf(bytes) ?? 'null') ?? {}; } catch { return {}; } };
  const left = parse(mine), right = parse(theirs);
  const count = (one, other) => {
    let moved = 0, added = 0;
    for (const key of ['nodes', 'cards', 'groups', 'frames']) {
      for (const [id, at] of Object.entries(one[key] ?? {})) {
        const there = other[key]?.[id];
        if (!there) added++;
        else if (there.x !== at?.x || there.y !== at?.y) moved++;
      }
    }
    return { moved, added };
  };
  return { mine: count(left, right), theirs: count(right, left) };
}

function changed(context, ask) {
  noteProjectionChange(context.store);
  try { publishDomainEvents(context, [{ name: 'ask.changed', unitId: ask.unitId, data: { askId: ask.id, unitId: ask.unitId, state: ask.state } }]); } catch { /* the view is rebuilt on the next read */ }
}

async function keepAsk(context, build) {
  const ask = { format: FORMAT, unitId: OVERSEER, sessionId: null, machine: context.paths.machine, state: 'pending', answer: null,
    createdAt: stamp(context), answeredAt: null, updatedAt: stamp(context), shape: 'conflict', ...build };
  return withLocks(context.store, [`ask:${ask.id}`], async () => {
    const existing = await readBytes(context.store, askFile(context, ask.id));
    if (existing) return JSON.parse(existing);
    await atomicWrite(context.store, askFile(context, ask.id), Buffer.from(`${JSON.stringify(ask, null, 2)}\n`));
    changed(context, ask);
    return ask;
  });
}

// A conflict copy that sync left beside a file of this M1ND. `relative` is the copy's path inside the M1ND.
export async function recordSyncConflict(context, relative) {
  const copy = parseConflictCopy(relative);
  if (!copy) return null;
  const mind = context.paths.mind;
  const copyFile = path.join(mind, ...slash(relative).split('/')), targetFile = path.join(mind, ...copy.target.split('/'));
  const copyBytes = await readBytes(context.store, copyFile);
  if (!copyBytes) return null;
  const current = await readBytes(context.store, targetFile);
  const kind = subjectKind(copy.target);
  const currentAt = current ? (await lstatDurableFile(targetFile))?.mtime?.toISOString?.() ?? null : null;
  const options = [
    { id: 'current', kind: 'version', machine: context.paths.machine, at: currentAt, text: current ? snippet(kind, current) : '', missing: !current },
    { id: 'copy', kind: 'version', machine: copy.machine, at: copy.at, text: snippet(kind, copyBytes) },
  ];
  if (kind === 'layout') {
    const difference = layoutDifference(current ?? Buffer.from('{}'), copyBytes);
    options[0].layout = difference.mine; options[1].layout = difference.theirs;
  } else options.push({ id: 'both', kind: 'both', machine: copy.machine });
  const name = kind === 'file' ? path.posix.basename(copy.target).replace(/\.md$/i, '') : '';
  return keepAsk(context, { id: uuidV8(['conflict', 'sync', slash(relative)]), requestId: null, source: 'sync', subjectKind: kind,
    subject: { name, target: copy.target, copy: slash(relative), otherMachine: copy.machine,
      targetRevision: revisionOf(current), copyRevision: revisionOf(copyBytes) },
    title: name, purpose: '', options, recommended: 'current' });
}

// The sync conflict events applying a pack left on the store, each turned into an ask once.
export async function recordSyncConflicts(context, events = context.store.events ?? []) {
  context.store.conflictsSeen ??= new Set();
  const made = [];
  for (const event of events) {
    if (event?.type !== 'sync.conflict' || typeof event.path !== 'string' || context.store.conflictsSeen.has(event.path)) continue;
    context.store.conflictsSeen.add(event.path);
    try { const ask = await recordSyncConflict(context, event.path); if (ask) made.push(ask); } catch { /* the copy stays beside its file */ }
  }
  return made;
}

// A text whose draft could not be saved here because a newer version was saved in the meantime (the editor's save answered
// "conflict"). The draft is kept with the ask so nothing is lost whichever version stays.
export async function recordDraftConflict(context, { file, title = null, draft, savedRevision = null, savedBy = null }) {
  if (!Buffer.isBuffer(draft) || draft.length > DRAFT_LIMIT) return null;
  const saved = await readBytes(context.store, file);
  const savedAt = saved ? (await lstatDurableFile(file))?.mtime?.toISOString?.() ?? null : null;
  const name = title ?? path.basename(file).replace(/\.(md|txt|json)$/i, '');
  const words = bytes => (textOf(bytes) ?? '').split(/\s+/).filter(Boolean).length;
  return keepAsk(context, { id: uuidV8(['conflict', 'draft', path.resolve(file), hashBytes(draft)]), requestId: null, source: 'draft', subjectKind: 'text',
    subject: { name, file: path.resolve(file), savedRevision: saved ? hashBytes(saved) : savedRevision, savedBy }, draft: draft.toString('base64'),
    title: name, purpose: '',
    options: [
      { id: 'mine', kind: 'draft', machine: context.paths.machine, at: stamp(context), text: snippet('file', draft), words: words(draft) },
      { id: 'saved', kind: 'saved', machine: savedBy, at: savedAt, text: saved ? snippet('file', saved) : '', words: saved ? words(saved) : 0 },
      { id: 'both', kind: 'both', copyName: `${name}, draft` },
    ], recommended: 'saved' });
}

async function writeMind(context, relative, before, after, events = []) {
  const file = path.join(context.paths.mind, ...relative.split('/'));
  if (relative.startsWith('user/gui/')) {
    const { validateCanvasBundle } = await import('./canvas.mjs');
    await validateCanvasBundle(context, [{ target: { kind: 'mind', path: relative }, bytes: after }]);
  }
  await commitChange(context, { id: randomUUID(), entries: [{ resource: relative, recordPath: file, beforeRevision: before ? revisionOf(before) : null, beforeBytes: before, afterBytes: after }],
    events: [...events, { name: 'view.changed', data: { revision: hashBytes(after), collections: ['units', 'canvas'] } }], response: { status: 200, body: null } });
}

// A text of a project is written as the editor bridge writes it: beside, then renamed over, never through a link.
async function writeProjectFile(file, bytes) {
  await writeDurableFile(file, bytes, { mode: 0o666, directoryMode: 0o777 });
}

function besideName(relative, label) {
  const ext = path.posix.extname(relative), stem = relative.slice(0, relative.length - ext.length);
  return `${stem} (${label.replace(/[^A-Za-z0-9 ._-]/g, '')})${ext}`;
}

async function applySyncConflict(context, ask, optionId) {
  const { target, copy, otherMachine, targetRevision, copyRevision } = ask.subject;
  const copyFile = path.join(context.paths.mind, ...copy.split('/'));
  const targetFile = path.join(context.paths.mind, ...target.split('/'));
  const incoming = await readBytes(context.store, copyFile);
  if (!incoming) fail(409, 'conflict_gone', 'The other version is no longer there.');
  const current = await readBytes(context.store, targetFile);
  checkRevision(current, targetRevision);
  checkRevision(incoming, copyRevision);
  if (optionId === 'copy') {
    const events = ask.subjectKind === 'layout' ? [{ name: 'layout.changed', data: { layout: JSON.parse(incoming), revision: hashBytes(incoming) } }] : [];
    await writeMind(context, target, current, incoming, events);
  } else if (optionId === 'both') {
    if (ask.subjectKind === 'note') {
      // The other note becomes a second note on the canvas, with its own id.
      const record = JSON.parse(incoming), id = randomUUID();
      await writeMind(context, `user/gui/canvas/cards/${id}.json`, null, Buffer.from(`${JSON.stringify({ ...record, id })}\n`));
    } else {
      const beside = besideName(target, otherMachine);
      if (await readBytes(context.store, path.join(context.paths.mind, ...beside.split('/')))) fail(409, 'conflict_exists', 'A copy with that name is already there.');
      await writeMind(context, beside, null, incoming);
    }
  } else if (optionId !== 'current') {
    fail(422, 'invalid_body', 'Keep one of the versions.');
  }
  if (!await removeSyncRevision(context, copyFile, copyRevision)) fail(409, 'ask_stale', 'The other version changed after review.');
}

// Applies the person's choice. Called from answerAsk under the ask's lock.
export async function applyConflict(context, ask, optionId) {
  if (ask.source === 'sync') return withLocalChanges(context.store, () => applySyncConflict(context, ask, optionId));
  if (ask.source === 'draft') {
    const draft = Buffer.from(ask.draft ?? '', 'base64');
    const { file } = ask.subject;
    if (optionId === 'saved') return;
    if (optionId === 'mine') {
      const now = await readBytes(context.store, file);
      if ((now ? hashBytes(now) : null) !== ask.subject.savedRevision) fail(409, 'ask_stale', 'The text changed again since the conflict; open it to compare.');
      return writeProjectFile(file, draft);
    }
    if (optionId === 'both') {
      const ext = path.extname(file), copy = `${file.slice(0, file.length - ext.length)}, draft${ext}`;
      if (await readBytes(context.store, copy)) fail(409, 'conflict_exists', 'A copy with that name is already there.');
      return writeProjectFile(copy, draft);
    }
  }
  fail(422, 'invalid_body', 'Keep one of the versions.');
}

// The fields of a conflict a reader sees; the draft bytes stay with the service.
export function publicConflict(ask) {
  return { source: ask.source, subjectKind: ask.subjectKind, subject: { name: ask.subject?.name ?? '', otherMachine: ask.subject?.otherMachine ?? ask.subject?.savedBy ?? null },
    options: ask.options, recommended: ask.recommended ?? null };
}
