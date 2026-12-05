import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { listDurableDirectory, lstatDurableFile, readDurableFile, removeDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { CoreError, uuidV8 } from './identity.mjs';
import { assertNoLinks } from './paths.mjs';
import { atomicWrite, noteProjectionChange, readBytes, withLocks } from './store.mjs';
import { publishDomainEvents } from './events.mjs';
import { directoryIdentity, pathKey, readRepositoryIdentity } from './cluster-git.mjs';
import { detectGit } from './git-setup.mjs';
import { programOnPath } from '../program-path.mjs';
import { keepOffer, readOffer, updateOffer } from './offer-asks.mjs';

// Work copies and the join (board frames 8-3, 8-4a, 8-4b, 8-5; E:9.3 to 9.5; A:Q18; decisions.md item 15). With Git and a folder that
// is a Git repository, an agent that would write in a folder where another agent writes works in a copy of its own: a Git worktree
// under `<folder>\.onem1nd\<agent>-<n>`. The copy is joined into the folder, file by file, when the person accepts the delivery (a
// plan's task) or, for a chat that has no task, when the agent's turn ends. A file that only one side changed goes across; a file
// both sides changed, with different content, is never decided by the service: the person picks (8-4). Nothing is written outside
// the folder, and a version the person did not keep is kept in the service's own folder, never dropped.
const COPY_FORMAT = 'onem1nd-work-copy-v1';
const JOIN_FORMAT = 'onem1nd-work-join-v1';
const FILE_LIMIT = 20000, BYTES_LIMIT = 256 * 1024 * 1024, GIT_MS = 120000;
const HOME = '.onem1nd';

const stamp = context => new Date(context.now?.() ?? Date.now()).toISOString();
const fail = (status, code, message) => { throw new CoreError(status, code, message); };
const copiesDirectory = context => path.join(context.paths.localDirectory, 'copies');
const copyFile = (context, id) => path.join(copiesDirectory(context), `${id}.json`);
const joinFile = (context, id) => path.join(copiesDirectory(context), 'joins', `${id}.json`);
const keptDirectory = (context, id) => path.join(copiesDirectory(context), 'kept', id);
const slash = value => String(value).replaceAll('\\', '/');
const inside = (parent, child) => { const rel = path.relative(path.resolve(parent), path.resolve(child)); return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); };

// ---- Git, for what the copies need

// Hooks and attribute files never run; the person's own Git settings (line endings) apply, so a copy holds the bytes the folder holds.
function gitEnv() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return { ...env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1' };
}

async function git(context, directory, args, { allow = [0] } = {}) {
  const found = await detectGit(context);
  if (!found.installed) fail(409, 'git_unavailable', 'Git is not installed.');
  const nul = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const full = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${nul}`, '-c', 'credential.helper=', '-c', 'core.pager=cat', ...args];
  // The folder is the person's: Git is the one detection found, by its absolute path from PATH, never a `git.exe` the folder holds (program-path.mjs).
  const program = context.workCopies?.git ? found.command : programOnPath(found.command, process.env);
  if (!program) fail(409, 'git_unavailable', 'Git is not installed.');
  const answer = context.workCopies?.git
    ? await context.workCopies.git(found.command, full, { cwd: directory })
    : await new Promise(resolve => execFile(program, full, { cwd: directory, shell: false, windowsHide: true, timeout: GIT_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', env: gitEnv() },
      (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: stdout ?? '', stderr: stderr ?? '' })));
  if (!allow.includes(answer.code)) fail(409, 'git_failed', `Git did not finish: ${String(answer.stderr).trim().split(/\r?\n/)[0]?.slice(0, 200) ?? ''}`);
  return answer.stdout;
}

// ---- what a folder holds

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const hidden = relative => relative === HOME || relative.startsWith(`${HOME}/`) || relative === '.git' || relative.startsWith('.git/');

// Every file Git would carry (tracked, or new and not ignored) as { path: hash }, a file Git lists that is gone as null. Links and
// folders (submodules) are left out: they are not joined.
export async function snapshot(context, directory) {
  const listed = (await git(context, directory, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean).map(slash).filter(item => !hidden(item));
  if (listed.length > FILE_LIMIT) fail(413, 'copy_too_big', 'The folder holds too many files to copy.');
  const found = new Map();
  let bytes = 0;
  for (const relative of [...new Set(listed)]) {
    const file = path.join(directory, ...relative.split('/'));
    let stats;
    try { stats = await lstatDurableFile(file); } catch { stats = null; }
    if (!stats) { found.set(relative, null); continue; }
    if (stats.isSymbolicLink() || !stats.isFile()) continue;
    bytes += stats.size;
    if (bytes > BYTES_LIMIT) fail(413, 'copy_too_big', 'The folder is too big to copy.');
    found.set(relative, sha(await readDurableFile(file, { regularOnly: true }) ?? Buffer.alloc(0)));
  }
  return found;
}

const entries = map => Object.fromEntries(map);

// ---- the registry of copies

export async function readCopy(context, id) {
  const bytes = await readBytes(context.store, copyFile(context, id));
  if (!bytes) return null;
  const record = JSON.parse(bytes);
  return record?.format === COPY_FORMAT ? record : null;
}

async function saveCopy(context, record) {
  await atomicWrite(context.store, copyFile(context, record.id), Buffer.from(`${JSON.stringify(record, null, 2)}\n`));
  return record;
}

export async function listCopies(context) {
  let names = [];
  try { names = (await listDurableDirectory(copiesDirectory(context))).filter(name => /^[0-9a-f-]{36}\.json$/.test(name)); } catch { return []; }
  const records = [];
  for (const name of names) { const record = await readCopy(context, name.slice(0, -5)).catch(() => null); if (record) records.push(record); }
  return records.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

// A copy is taken by a start or taken away by Remove, never both: each side checks and marks in one step with no wait between (the memory is
// the store's, and JavaScript runs the two steps one after the other). A copy being removed is not selected; a copy a start selected
// is not removed for two minutes, and for as long as an open session works in it (`copyInUse`).
const USE_MS = 120000;
const guardOf = context => (context.store.copyGuard ??= { removing: new Set(), using: new Map() });

// A copy whose folder is gone (the person deleted `<folder>\.onem1nd\<agent>-<n>`, or a cleaning tool did) is no copy to work in: its agent
// goes through the queue like any writer of the folder (E:9.1), and the copy is offered with the leftovers and removed by its record only.
export async function activeCopyFor(context, unitId, folder) {
  const key = pathKey(folder), guard = guardOf(context);
  for (const record of await listCopies(context)) {
    if (record.state === 'active' && record.unitId === unitId && record.folderKey === key && !guard.removing.has(record.id) && await stillThere(record)) return record;
  }
  return null;
}

async function changed(context, unitId) {
  noteProjectionChange(context.store);
  try {
    const { readDetail } = await import('./projection.mjs');
    publishDomainEvents(context, [{ name: 'unit.changed', unitId, data: { unit: await readDetail(context, 'units', unitId) } }]);
  } catch { /* the view is rebuilt on the next read */ }
}

// ---- making a copy (E:9.3)

// Why a copy cannot be made here, or null: the one fallback for every cause is one writer at a time in that folder.
export async function copyBlocker(context, folder) {
  const found = await detectGit(context);
  if (!found.installed) return 'git_missing';
  let identity;
  // Only what the read needs: the person's own environment (the service's settings owner may carry a sparse one) is the process's.
  try { identity = await readRepositoryIdentity(folder, context.gitRunner ? { gitRunner: context.gitRunner } : {}); } catch { return 'not_repository'; }
  if (pathKey(identity.path) !== pathKey(folder) && !identity.worktrees.some(tree => pathKey(tree.path) === pathKey(folder))) return 'not_repository';
  try {
    // Only the repository's own settings count: a filter the person set for themselves (Git LFS) is theirs; one a folder brings is not.
    if ((await git(context, folder, ['config', '--local', '--get-regexp', '^filter\\.'], { allow: [0, 1] })).trim()) return 'filters';
    if ((await git(context, folder, ['status', '--porcelain=v1', '-z', '--untracked-files=normal'])).split('\0').filter(Boolean).some(line => !hidden(slash(line.slice(3))))) return 'uncommitted';
  } catch { return 'git_failed'; }
  return null;
}

// "builder-2": the agent's name and the number of the next copy it has in this folder.
async function nameFor(context, unitId, folderKey, label) {
  const slug = String(label || 'agent').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'agent';
  const used = (await listCopies(context)).filter(record => record.folderKey === folderKey && record.slug === slug).length;
  return { slug, name: `${slug}-${used + 1}` };
}

async function keepOutOfStatus(context, folder) {
  try {
    const common = (await git(context, folder, ['rev-parse', '--git-common-dir'])).trim();
    const exclude = path.join(path.resolve(folder, common), 'info', 'exclude');
    // Git's own file inside the repository, read and written through the durable helper (which makes `info` when it is missing).
    const current = (await readDurableFile(exclude))?.toString('utf8') ?? '';
    if (!current.split(/\r?\n/).includes(`/${HOME}/`)) await writeDurableFile(exclude, Buffer.from(`${current && !current.endsWith('\n') ? current + '\n' : current}/${HOME}/\n`), { mode: 0o666, directoryMode: 0o777 });
  } catch { /* the folder's own status then lists the copies: the clean check already skips them */ }
}

// A copy for this agent in this folder, made now. Throws CoreError('copy_unavailable') when it cannot be made.
export async function createCopy(context, { unitId, folder, label = '' }) {
  const why = await copyBlocker(context, folder);
  if (why) fail(409, 'copy_unavailable', why);
  return withLocks(context.store, [`copies:${pathKey(folder)}`], async () => {
    const folderKey = pathKey(folder), { slug, name } = await nameFor(context, unitId, folderKey, label);
    const place = path.join(folder, HOME, name), branch = `onem1nd/${name}`;
    if (place.length > 200) fail(409, 'copy_unavailable', 'path_too_long');
    await mkdir(path.join(folder, HOME), { recursive: true });
    await assertNoLinks(path.join(folder, HOME));
    if (await lstatDurableFile(place)) fail(409, 'copy_unavailable', 'name_taken');
    await keepOutOfStatus(context, folder);
    const commit = (await git(context, folder, ['rev-parse', 'HEAD'])).trim();
    try { await git(context, folder, ['worktree', 'add', '-q', '-b', branch, place, commit]); }
    catch { fail(409, 'copy_unavailable', 'git_failed'); }
    const real = await realpath(place);
    const record = { format: COPY_FORMAT, id: randomUUID(), unitId, folder: path.resolve(folder), folderKey, path: real, name, slug, branch, baseCommit: commit, createdAt: stamp(context),
      state: 'active', kept: false, copyBase: entries(await snapshot(context, real)), mainBase: entries(await snapshot(context, folder)) };
    await saveCopy(context, record);
    await changed(context, unitId);
    return record;
  });
}

// Whether `root` is the copy a session was launched in, of the folder its group is linked to: a folder under `<folder>\.onem1nd\`, never the
// folder itself and never anywhere else. file-access.mjs lets such a root stand for the linked folder when it checks a session's scope.
export function isCopyRoot(scope, linkedFolder, root) {
  if (!scope?.copyId || !scope.copyOf || pathKey(scope.copyOf) !== pathKey(linkedFolder)) return false;
  const home = pathKey(path.join(linkedFolder, HOME)) + path.sep;
  return pathKey(root.realPath).startsWith(home) && pathKey(root.realPath).length > home.length;
}

// What a launch changes when the agent has a copy in its folder: the session starts, and may write, in the copy only.
export async function placeInCopy(context, request, prepared) {
  const root = prepared.scope.writeRoots?.[0];
  if (!root || prepared.scope.copyId) return prepared;
  const copy = await activeCopyFor(context, request.unitId, root.realPath);
  if (!copy) return prepared;
  // Taken in one step: from here Remove refuses this copy, and a removal that began a moment ago has already hidden it.
  const guard = guardOf(context);
  if (guard.removing.has(copy.id)) return prepared;
  guard.using.set(copy.id, Date.now());
  const free = () => { guard.using.delete(copy.id); return prepared; };
  try { await assertNoLinks(copy.path); } catch { return free(); }
  const identity = await directoryIdentity(copy.path).catch(() => null);
  if (!identity) return free();
  return { ...prepared, cwd: copy.path, scope: Object.freeze({ ...prepared.scope, launchCwd: copy.path, launchCwdIdentity: identity, copyId: copy.id, copyOf: root.realPath,
    writeRoots: [{ realPath: copy.path, identity, gitCommonDir: root.gitCommonDir }] }) };
}

// ---- the join

const sideName = (record, side) => side === 'copy' ? record.unitId : null;

async function absent(file) { try { return !await lstatDurableFile(file); } catch { return true; } }

// Writes one file of the folder as the copy has it (null deletes it). Never through a link, never outside the folder.
async function putFile(folder, relative, bytes) {
  const file = path.join(folder, ...relative.split('/'));
  if (!inside(folder, file) || hidden(relative)) fail(409, 'join_refused', 'A file outside the folder is not joined.');
  await assertNoLinks(file);
  if (bytes === null) { await removeDurableFile(file); return; }
  await writeDurableFile(file, bytes, { mode: 0o666, directoryMode: 0o777 });
}

async function bytesOf(directory, relative) {
  const file = path.join(directory, ...relative.split('/'));
  try { const stats = await lstatDurableFile(file); return stats?.isFile() && !stats.isSymbolicLink() ? await readDurableFile(file, { regularOnly: true }) : null; } catch { return null; }
}

// What the join would do now, without doing it: files to carry to the folder, files to bring into the copy, files both changed.
async function plan(context, record) {
  const [copyNow, mainNow] = [await snapshot(context, record.path), await snapshot(context, record.folder)];
  const paths = new Set([...copyNow.keys(), ...mainNow.keys(), ...Object.keys(record.copyBase), ...Object.keys(record.mainBase)]);
  const toFolder = [], toCopy = [], conflicts = [], same = [];
  for (const relative of [...paths].sort()) {
    const c = copyNow.get(relative) ?? null, m = mainNow.get(relative) ?? null;
    const copyChanged = c !== (record.copyBase[relative] ?? null), mainChanged = m !== (record.mainBase[relative] ?? null);
    if (!copyChanged && !mainChanged) continue;
    if (copyChanged && !mainChanged) toFolder.push(relative);
    else if (!copyChanged) toCopy.push(relative);
    else if (c === m) same.push(relative);
    else conflicts.push({ path: relative, copy: c, folder: m });
  }
  return { toFolder, toCopy, conflicts, same, copyNow, mainNow };
}

const lastJoin = async (context, copyId) => (await listJoins(context)).filter(item => item.copyId === copyId).at(-1) ?? null;

// The agent whose join last put this file in the folder, or null when nobody joined it (the person changed it themselves).
async function changedBy(context, folder, relative) {
  const key = pathKey(folder);
  return (await listJoins(context)).reverse().find(item => item.state === 'joined' && pathKey(item.folder) === key && (item.paths ?? []).includes(relative))?.unitId ?? null;
}

export async function listJoins(context) {
  let names = [];
  try { names = (await listDurableDirectory(path.join(copiesDirectory(context), 'joins'))).filter(name => name.endsWith('.json')); } catch { return []; }
  const items = [];
  for (const name of names) { try { const item = JSON.parse(await readBytes(context.store, path.join(copiesDirectory(context), 'joins', name))); if (item?.format === JOIN_FORMAT) items.push(item); } catch { /* skipped */ } }
  return items.sort((left, right) => left.at.localeCompare(right.at));
}

async function saveJoin(context, join) {
  await atomicWrite(context.store, joinFile(context, join.id), Buffer.from(`${JSON.stringify(join, null, 2)}\n`));
  return join;
}

// The latest join of this copy that is a conflict whose card still waits, or null.
async function pendingConflict(context, copyId) {
  for (const join of (await listJoins(context)).reverse()) {
    if (join.copyId !== copyId) continue;
    if (join.state !== 'conflict' || !join.askId) return null;
    const ask = await readOffer(context, join.askId).catch(() => null);
    return ask?.state === 'pending' ? join : null;
  }
  return null;
}

// A version the person did not keep stays with the service, under its join.
async function keepVersion(context, joinId, side, relative, bytes) {
  if (bytes === null) return;
  const file = path.join(keptDirectory(context, joinId), side, ...relative.split('/'));
  await writeDurableFile(file, bytes, { mode: 0o600, directoryMode: 0o700 });
}

// Joins the copy into its folder. `choices` is { path: 'copy' | 'folder' } for the files the person decided. Answers
// { state: 'joined', files } when everything went across, or { state: 'conflict', askId, conflicts } and writes nothing at all (8-4: "Not joined").
// `expected` ({ path: { copy, folder } }, the hashes the card was built on) makes the join strict: a decided file whose sides are not those hashes
// any more, or a file asked about that is still open, is not written; the answer is { state: 'stale', conflicts } and nothing is written.
export async function joinCopy(context, copyId, { choices = {}, joinId = null, expected = null } = {}) {
  const record = await readCopy(context, copyId);
  if (!record || record.state !== 'active') fail(404, 'copy_not_found', 'The copy does not exist.');
  return withLocks(context.store, [`copies:${record.folderKey}`], async () => {
    const found = await plan(context, record);
    const open = found.conflicts.filter(item => !Object.hasOwn(choices, item.path));
    const id = joinId ?? randomUUID();
    const moved = expected ? found.conflicts.filter(item => Object.hasOwn(choices, item.path) && (expected[item.path]?.copy !== item.copy || expected[item.path]?.folder !== item.folder)) : [];
    if (expected && (open.length || moved.length)) return { state: 'stale', conflicts: found.conflicts };
    if (open.length) {
      // A conflict still waiting for the person is not asked again at the next turn's end: it is the same card.
      const waiting = joinId ? null : await pendingConflict(context, record.id);
      if (waiting) return { state: 'conflict', joinId: waiting.id, askId: waiting.askId, conflicts: waiting.conflicts.map(item => item.path) };
      const join = await saveJoin(context, { format: JOIN_FORMAT, id, copyId, unitId: record.unitId, folder: record.folder, at: stamp(context), state: 'conflict', files: 0,
        conflicts: await Promise.all(open.map(async item => ({ path: item.path, copyHash: item.copy, folderHash: item.folder, folderBy: await changedBy(context, record.folder, item.path), asked: false }))), askId: null, choices });
      const ask = await raiseConflict(context, record, join);
      join.askId = ask.id;
      await saveJoin(context, join);
      await changed(context, record.unitId);
      return { state: 'conflict', joinId: id, askId: ask.id, conflicts: join.conflicts.map(item => item.path) };
    }
    // The conflicts the person decided: the version not kept is put aside first, then the kept one is written where it must be.
    const decided = found.conflicts.filter(item => Object.hasOwn(choices, item.path));
    for (const item of decided) {
      const keep = choices[item.path];
      if (keep !== 'copy' && keep !== 'folder') fail(422, 'invalid_body', 'Keep the copy or the folder.');
      const mineBytes = await bytesOf(record.path, item.path), theirBytes = await bytesOf(record.folder, item.path);
      await keepVersion(context, id, keep === 'copy' ? 'folder' : 'copy', item.path, keep === 'copy' ? theirBytes : mineBytes);
      if (keep === 'copy') found.toFolder.push(item.path); else found.toCopy.push(item.path);
    }
    // Under the lock, right before the write: a file that is not what the comparison saw (someone edited it since) is left alone. A file the
    // person decided is asked about again; any other waits for the next join.
    const sees = async (directory, relative, hashes) => { const bytes = await bytesOf(directory, relative); return (bytes ? sha(bytes) : null) === (hashes.get(relative) ?? null); };
    const edited = [];
    for (const relative of found.toFolder) if (!await sees(record.folder, relative, found.mainNow)) edited.push(relative);
    for (const relative of found.toCopy) if (!await sees(record.path, relative, found.copyNow)) edited.push(relative);
    if (expected && decided.some(item => edited.includes(item.path))) return { state: 'stale', conflicts: (await plan(context, record)).conflicts };
    found.toFolder = found.toFolder.filter(relative => !edited.includes(relative));
    found.toCopy = found.toCopy.filter(relative => !edited.includes(relative));
    for (const relative of found.toFolder) await putFile(record.folder, relative, await bytesOf(record.path, relative));
    for (const relative of found.toCopy) await putFile(record.path, relative, await bytesOf(record.folder, relative));
    // Both sides now hold the same bytes everywhere that was touched; what each side holds becomes the next comparison.
    const copyAfter = await snapshot(context, record.path), mainAfter = await snapshot(context, record.folder);
    for (const relative of [...found.toFolder, ...found.toCopy, ...found.same, ...decided.map(item => item.path).filter(relative => !edited.includes(relative))]) {
      record.copyBase[relative] = copyAfter.get(relative) ?? null; record.mainBase[relative] = mainAfter.get(relative) ?? null;
    }
    await saveCopy(context, record);
    const join = await saveJoin(context, { format: JOIN_FORMAT, id, copyId, unitId: record.unitId, folder: record.folder, at: stamp(context), state: 'joined',
      files: found.toFolder.length, paths: found.toFolder.slice(0, 5000), conflicts: [], askId: null, choices });
    await changed(context, record.unitId);
    return { state: 'joined', joinId: join.id, files: join.files };
  });
}

// ---- the conflict ask (8-4a, 8-4b)

// The lead of the group these agents are in together: the lead its record names, else the derived one; null when they are not in one group
// or that group has none. A file the person changed themselves (no agent) leaves nobody out of the count.
export async function leadFor(context, unitIds) {
  const ids = [...new Set(unitIds.filter(Boolean))];
  try {
    const { readCollection } = await import('./projection.mjs');
    const { derivedLead } = await import('./groups.mjs');
    for (const group of (await readCollection(context, 'groups', { limit: 200 }))?.items ?? []) {
      if (group.deleted || !ids.every(id => group.members?.includes(id))) continue;
      const lead = group.leaderId && group.members.includes(group.leaderId) ? group.leaderId : await derivedLead(context, group.members);
      if (lead) return lead;
    }
  } catch { /* no group, no lead: only the two sides are offered */ }
  return null;
}

async function raiseConflict(context, record, join) {
  const leadId = await leadFor(context, [record.unitId, ...join.conflicts.map(item => item.folderBy)]);
  const { ask } = await keepOffer(context, { id: uuidV8(['conflict', 'copy', record.id, join.id]), unitId: record.unitId, shape: 'conflict', source: 'copy', subjectKind: 'copy',
    subject: { name: record.name, copyId: record.id, joinId: join.id, folder: record.folder }, title: record.name, purpose: '', options: [], recommended: null, leadId,
    rows: join.conflicts.map(item => ({ path: item.path, folderBy: item.folderBy, copyHash: item.copyHash, folderHash: item.folderHash, choice: null, chosenBy: null, asked: false })), joinId: join.id });
  return ask;
}

// "Ask lead" (E:9.4: the lead resolves, or the person picks): a message to the conflict's lead with the file, both versions and the tool
// that answers the row, `resolve_conflict`.
// The lead is read from the group record each time (`leaderId`, or the derived lead), never from what the ask stored: a lead changed since
// the conflict opened is the one asked and the one that answers.
async function currentLead(context, ask) {
  const record = await readCopy(context, ask.subject?.copyId).catch(() => null);
  return leadFor(context, [record?.unitId ?? ask.unitId, ...(ask.rows ?? []).map(item => item.folderBy)]);
}

async function askLead(context, ask, record, row) {
  const lead = await currentLead(context, ask);
  if (!lead) fail(409, 'no_lead', 'These agents have no lead to ask.');
  ask.leadId = lead; row.askedLead = lead;
  const { postMailbox } = await import('./chats.mjs');
  const where = path.join(record.path, ...row.path.split('/')), there = path.join(record.folder, ...row.path.split('/'));
  const body = [`Two sides changed ${row.path} with different content, so it was not joined.`, '',
    `Side "copy": the copy of ${record.unitId}, at ${where}.`,
    `Side "folder": the version in the folder${row.folderBy ? `, joined by ${row.folderBy}` : ''}, at ${there}.`, '',
    `Read both and decide which one stays with the tool resolve_conflict: askId ${ask.id}, path ${row.path}, side "copy" or "folder". One file at a time; the person may also pick on the card.`].join(String.fromCharCode(10));
  await postMailbox(context, lead, { subject: `Both changed ${row.path}`, body });
}

// One answer to the conflict card: a file kept as the copy has it or as the folder has it, or "Ask lead". The ask stays until every
// file is decided; then the join runs. Returns true when the ask is finished (ask is changed in place).
export async function answerCopyConflict(context, ask, input, { by = null } = {}) {
  if (input.decision === 'not-now') { ask.state = 'declined'; ask.answer = { decision: 'not-now' }; return true; }
  if (input.decision !== 'keep') fail(422, 'invalid_body', 'Keep a version for each file, or Not now.');
  const row = (ask.rows ?? []).find(item => item.path === input.path);
  if (!row || !['copy', 'folder', 'lead'].includes(input.side) || by && input.side === 'lead') fail(422, 'invalid_body', 'Choose a file and a side.');
  if (row.choice) fail(409, 'conflict_decided', 'This file was already decided.');
  const record = await readCopy(context, ask.subject.copyId);
  if (!record || record.state !== 'active') fail(409, 'copy_gone', 'The copy is no longer there.');
  if (input.side === 'lead') { await askLead(context, ask, record, row); row.asked = true; return false; }
  row.choice = input.side; row.chosenBy = by;
  if (ask.rows.some(item => !item.choice)) return false;
  // Every file has its answer: the join runs again with them. Files that changed since the card was drawn are asked about again.
  const choices = Object.fromEntries(ask.rows.map(item => [item.path, item.choice]));
  const found = await plan(context, record);
  const stale = found.conflicts.filter(item => { const known = ask.rows.find(row2 => row2.path === item.path); return !known || known.copyHash !== item.copy || known.folderHash !== item.folder; });
  if (stale.length || found.conflicts.some(item => !Object.hasOwn(choices, item.path))) {
    for (const item of ask.rows.filter(row2 => !found.conflicts.some(c => c.path === row2.path))) item.choice = item.choice ?? null;
    ask.rows = await Promise.all(found.conflicts.map(async item => ({ path: item.path, folderBy: await changedBy(context, record.folder, item.path), copyHash: item.copy, folderHash: item.folder, choice: null, chosenBy: null, asked: false })));
    return false;
  }
  // The join checks the sides again under its own lock against the hashes of the card: a file edited since is asked about again.
  const expected = Object.fromEntries(ask.rows.map(item => [item.path, { copy: item.copyHash, folder: item.folderHash }]));
  const result = await joinCopy(context, record.id, { choices, joinId: ask.joinId, expected });
  if (result.state === 'stale') {
    ask.rows = await Promise.all(result.conflicts.map(async item => ({ path: item.path, folderBy: await changedBy(context, record.folder, item.path), copyHash: item.copy, folderHash: item.folder, choice: null, chosenBy: null, asked: false })));
    return false;
  }
  ask.state = 'answered'; ask.answer = { decision: 'keep', files: result.files ?? 0 };
  const join = await readJoin(context, ask.joinId); if (join) await saveJoin(context, { ...join, state: 'joined', files: result.files ?? 0, conflicts: [], resolvedAt: stamp(context) });
  return true;
}

// The lead's answer to a row it was asked about (the tool `resolve_conflict`): the same two choices the person has. Only the lead of the
// conflict answers, only a row the person asked it about, and only while nobody has decided that file.
export async function resolveConflictAsLead(context, input) {
  const actor = context.principal ?? {};
  if (actor.audience !== 'agent' || !actor.unitId) fail(403, 'forbidden', 'Only an agent resolves through its tools.');
  if (!['copy', 'folder'].includes(input?.side) || typeof input?.path !== 'string') fail(422, 'invalid_body', 'Give the path and the side, copy or folder.');
  const ask = await readOffer(context, input.askId);
  if (!ask || ask.shape !== 'conflict' || ask.source !== 'copy') fail(404, 'ask_not_found', 'The conflict does not exist.');
  const lead = await currentLead(context, ask);
  if (lead !== actor.unitId) fail(403, 'forbidden', 'Only the lead of this conflict resolves it.');
  const row = (ask.rows ?? []).find(item => item.path === input.path);
  if (ask.state !== 'pending' || !row) fail(409, 'ask_answered', 'The conflict is already answered.');
  if (!row.asked) fail(409, 'not_asked', 'The person has not asked the lead about this file.');
  let finished = false;
  const kept = await updateOffer(context, ask.id, async current => {
    if (current.state !== 'pending') fail(409, 'ask_answered', 'The conflict is already answered.');
    current.leadId = lead;
    finished = await answerCopyConflict(context, current, { decision: 'keep', path: input.path, side: input.side }, { by: actor.unitId });
    if (finished) current.answeredAt = stamp(context);
    return current;
  });
  return { askId: ask.id, path: input.path, side: input.side, state: kept.state, open: (kept.rows ?? []).filter(item => !item.choice).length };
}

// The group's lead changed: every conflict still waiting takes the new lead, and a row already put to the former lead is put to the new one.
export async function refreshConflictLeads(context) {
  const { loadAskItems } = await import('./asks.mjs');
  const desktop = { ...context, principal: { audience: 'desktop', unitId: 'root:master' } };
  for (const item of await loadAskItems(context)) {
    if (item.shape !== 'conflict' || item.source !== 'copy' || item.state !== 'pending') continue;
    const ask = await readOffer(context, item.askId);
    if (!ask || ask.state !== 'pending') continue;
    const lead = await currentLead(context, ask);
    if (lead === (ask.leadId ?? null) && (ask.rows ?? []).every(row => !row.asked || row.choice || row.askedLead === lead)) continue;
    const record = await readCopy(context, ask.subject.copyId);
    await updateOffer(context, ask.id, async current => {
      current.leadId = lead;
      if (lead && record) for (const row of current.rows ?? []) if (row.asked && !row.choice && row.askedLead !== lead) await askLead(desktop, current, record, row).catch(() => {});
      return current;
    });
  }
}

export async function readJoin(context, id) {
  const bytes = await readBytes(context.store, joinFile(context, id));
  return bytes ? JSON.parse(bytes) : null;
}

// ---- when to join

// The unit's turn ended, or its delivery was accepted: its copy, if it has one, is joined. A chat's turn end joins only when the
// agent has no task waiting for its Accept (A:Q18: a delivery is joined when the person accepts it).
export async function joinForUnit(context, unitId, { accepted = false } = {}) {
  const copies = (await listCopies(context)).filter(record => record.state === 'active' && record.unitId === unitId);
  const results = [];
  for (const record of copies) {
    // A copy whose folder is gone has nothing to join.
    if (!await stillThere(record)) continue;
    if (!accepted && await hasDelivery(context, unitId)) continue;
    try { results.push(await joinCopy(context, record.id)); }
    catch (error) { results.push({ state: 'failed', code: error?.code ?? 'join_failed' }); }
  }
  return results;
}

// A task assigned to the unit that is open or in review: its delivery is joined at Accept, not at the turn's end.
async function hasDelivery(context, unitId) {
  try {
    const { readCollection } = await import('./projection.mjs');
    return ((await readCollection(context, 'tasks', { status: 'open,review', limit: 200 }))?.items ?? []).some(task => task.toId === unitId && ['open', 'review'].includes(task.status));
  } catch { return false; }
}

// ---- leftover copies after a crash (E:9.5)

const stillThere = async record => !(await absent(record.path));
// Nothing is at the copy's path: an error reading it is not "gone".
const folderGone = record => lstatDurableFile(record.path).then(stats => stats === null, () => false);

// A file kept while the service runs and removed by a clean close: its presence at the start says the run before ended in a crash.
const runMarker = context => path.join(copiesDirectory(context), 'running');
export async function crashedBefore(context) { return Boolean(await readBytes(context.store, runMarker(context))); }
export async function markRunning(context) { await atomicWrite(context.store, runMarker(context), Buffer.from(`${stamp(context)}
`)); }
export async function markCleanClose(context) { await removeDurableFile(runMarker(context)); }

// The copies no session works in. At the start of the service no session is alive, so every active copy not marked kept is one. A copy
// whose folder is gone is one too, marked `gone`: it is listed so Remove can clear its record (8-5).
export async function leftoverCopies(context, { live = [] } = {}) {
  const used = new Set(live);
  const found = [];
  for (const record of (await listCopies(context)).filter(item => item.state === 'active' && !item.kept && !used.has(item.id))) found.push(await folderGone(record) ? { ...record, gone: true } : record);
  return found;
}

// One offer per folder lists the copies a crash left (8-5).
export async function offerLeftovers(context, options = {}) {
  const left = await leftoverCopies(context, options), offers = [];
  const byFolder = new Map();
  for (const record of left) byFolder.set(record.folderKey, [...(byFolder.get(record.folderKey) ?? []), record]);
  for (const [key, records] of byFolder) {
    const id = uuidV8(['offer', 'copies', context.paths.machine, key, records.map(item => item.id).sort().join(',')]);
    const { ask } = await keepOffer(context, { id, unitId: records[0].unitId, shape: 'offer', offer: 'copies', title: '', purpose: '', folder: records[0].folder,
      copies: records.map(item => ({ id: item.id, unitId: item.unitId, name: item.name, path: item.path, ...(item.gone ? { gone: true } : {}) })) });
    offers.push(ask);
  }
  return offers;
}

// Whether an open session of the agent works in this copy.
async function copyInUse(context, record) {
  const { readSessions } = await import('./projection.mjs');
  const { sessionPlace } = await import('./write-queue.mjs');
  for (const session of (await readSessions(context)).filter(item => item.unitId === record.unitId && item.state !== 'stopped')) {
    const place = await sessionPlace(context, session.id);
    if (place?.copy && place.copyId === record.id) return true;
  }
  return false;
}

export async function removeCopy(context, id) {
  const record = await readCopy(context, id);
  if (!record || record.state === 'removed') return null;
  const guard = guardOf(context);
  // Marked in one step: a start that selected this copy a moment ago keeps it; one that comes after finds it gone.
  const using = guard.using.get(record.id);
  if (using !== undefined && Date.now() - using < USE_MS) fail(409, 'copy_in_use', 'An agent is about to work in this copy.');
  guard.removing.add(record.id);
  try {
    if (await copyInUse(context, record)) fail(409, 'copy_in_use', 'An agent is working in this copy.');
    return await withLocks(context.store, [`copies:${record.folderKey}`], async () => {
      // A copy whose folder is gone has nothing to put aside and nothing for Git to take away: its record is cleared, Git is not asked, and
      // nothing on disk is touched (its branch, which may hold the agent's commits, stays).
      if (await folderGone(record)) {
        record.state = 'removed'; record.removedAt = stamp(context); record.folderGone = true;
        await saveCopy(context, record);
        await changed(context, record.unitId);
        return record;
      }
      // Everything of the copy that is not in the folder as it is (what the agent changed and never joined, a file both sides changed
      // included) is put aside first. If that cannot be done, nothing is removed.
      try {
        const found = await plan(context, record);
        for (const relative of [...found.toFolder, ...found.conflicts.map(item => item.path)]) {
          const bytes = await bytesOf(record.path, relative);
          if (bytes !== null) await keepVersion(context, record.id, 'removed', relative, bytes);
        }
      } catch { fail(409, 'copy_not_saved', 'The work of this copy could not be put aside, so it was not removed.'); }
      try { await git(context, record.folder, ['worktree', 'remove', '--force', record.path]); } catch { await rm(record.path, { recursive: true, force: true }); }
      await git(context, record.folder, ['worktree', 'prune']).catch(() => {});
      try {
        const head = (await git(context, record.folder, ['rev-parse', record.branch], { allow: [0, 128] })).trim();
        if (head === record.baseCommit) await git(context, record.folder, ['branch', '-D', record.branch]);
      } catch { /* the branch stays: it may hold the agent's commits */ }
      record.state = 'removed'; record.removedAt = stamp(context);
      await saveCopy(context, record);
      await changed(context, record.unitId);
      return record;
    });
  } finally { guard.removing.delete(record.id); }
}

// The person's answer to the leftover-copies offer: Remove takes every copy of the card away, Keep leaves them and does not ask again.
export async function answerCopiesOffer(context, ask, input) {
  if (ask.state !== 'pending') fail(409, 'ask_answered', 'The ask was already answered.');
  if (input.decision === 'remove') {
    for (const item of ask.copies ?? []) await removeCopy(context, item.id);
    ask.state = 'answered'; ask.answer = { decision: 'remove', copies: (ask.copies ?? []).length };
  } else if (input.decision === 'keep') {
    for (const item of ask.copies ?? []) { const record = await readCopy(context, item.id); if (record) await saveCopy(context, { ...record, kept: true }); }
    ask.state = 'answered'; ask.answer = { decision: 'keep', copies: (ask.copies ?? []).length };
  } else fail(422, 'invalid_body', 'Remove the copies or Keep them.');
}

// The state of the copies for a conversation: its joins as lines, and the copy it works in.
export async function readCopiesOf(context, unitId) {
  const copies = (await listCopies(context)).filter(record => record.unitId === unitId && record.state === 'active');
  const joins = (await listJoins(context)).filter(item => item.unitId === unitId && (item.state === 'conflict' || item.files > 0));
  return { copies: copies.map(record => ({ id: record.id, name: record.name, path: record.path, folder: record.folder })), joins: joins.slice(-20).map(item => ({ id: item.id, at: item.resolvedAt ?? item.at, state: item.state, files: item.files,
    conflicts: item.state === 'conflict' ? item.conflicts.length : 0, askId: item.askId })) };
}

export { readOffer, updateOffer, sideName, lastJoin };
