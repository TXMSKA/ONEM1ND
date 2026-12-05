import { retryDurableOperation, durableFileFailure, readDurableFile, readRequiredDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CoreError, canonicalJson, hashBytes, isUuid, parseUnitId } from './identity.mjs';
import { clusterChoices, readCluster, resolveClusterLink } from './clusters.mjs';
import { directoryIdentity, pathKey, readRepositoryIdentity } from './cluster-git.mjs';
import { withinClusterRoot } from './cluster-policy.mjs';
import { assertNoLinks } from './paths.mjs';
import { atomicWrite, withLocks } from './store.mjs';
import { protectLocalFile } from './security.mjs';
import { additionsForUnit } from './additions.mjs';
import { gitRead } from './cluster-git.mjs';
import { cancelApproval, readApproval, requestApproval } from './approvals.mjs';
import { NATIVE_APPROVED } from './native-permission.mjs';
import { classifyApprovalAction, ownsSessionExecution } from './adapters.mjs';
import { readUnitState, stateHeader } from './state.mjs';
import { isCopyRoot } from './work-copies.mjs';

import { FILE_DISPLAY_MAX as NATIVE_DISPLAY_MAX } from './approvals.mjs';
import { COMMAND_MAX, commandParts, riskyCommand } from './command-risk.mjs';
import { runsRelay } from './native-launch.mjs';

function fail(code, message) { throw new CoreError(409, code, message); }
function freeze(value) { for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child); return Object.freeze(value); }

// What an agent writes here can give it more than its folders: hooks and settings of Git and of the agent programs.
const GUARDED = new Set(['.git', '.claude', '.codex', '.cursor', '.mcp.json', '.claude.json']);
export const guardedPath = file => String(file).split(/[\\/]/).some(part => GUARDED.has(part.toLowerCase()));
export { riskyCommand };

// A folder that is itself a worktree under .claude is judged by what lies below it.
const worktree = root => /[\\/]\.claude[\\/]worktrees[\\/]/i.test(root.realPath);
function guardedIn(file, roots) {
  const root = roots.find(item => worktree(item) && withinClusterRoot(item.realPath, file, process.platform));
  return guardedPath(root ? path.relative(root.realPath, file) : file);
}
function belowWorktrees(command, roots) {
  return roots.filter(worktree).reduce((text, root) => [root.realPath, root.realPath.replaceAll('\\', '/')].reduce((value, form) => value.split(form).join('.'), text), command);
}

async function callsRelay(operation) {
  for (const part of commandParts(operation.command).slice(0, 64)) {
    if (await runsRelay(part.words, { env: process.env, cwd: path.resolve(operation.cwd, part.folder) })) return true;
  }
  return false;
}

// Keys and sign-ins the programs keep in their own folders.
const CREDENTIAL = /^(?:\.credentials(?:\..*)?|credentials(?:\..*)?|\.claude\.json(?:\..*)?|auth\.json|\.netrc|\.env(?:\..*)?|.*\.(?:key|pem|p12|pfx))$/i;

// A sample of a settings file, and a key a plugin ships for its own tests, are no credentials.
function credential(name, parts) {
  if (!CREDENTIAL.test(name)) return false;
  if (/\.(?:example|sample)$/i.test(name) || /^\.env\.(?:example|sample|template)$/i.test(name)) return false;
  return !(/\.(?:key|pem)$/i.test(name) && ['plugins', 'skills'].includes(parts?.[0]) && parts.slice(1, -1).some(part => /^(?:tests?|__tests__|fixtures?|testdata)$/i.test(part)));
}

// What the program keeps in its own folder: a credential file is never opened (false); its plugins, skills and the results
// of this conversation's tools are read without a card (true); anything else is judged like any path (null).
export async function programFiles(boundary, paths, reading, scope) {
  const homes = boundary.programHomes ?? [];
  if (!homes.length) return null;
  let mine = Boolean(reading) && reading.escalation !== true;
  for (const candidate of paths) {
    const file = path.resolve(candidate);
    const found = homes.find(item => withinClusterRoot(item.home, file, process.platform));
    const beside = homes.some(item => item.person && /^\.claude\.json(?:\..*)?$/i.test(path.basename(file)) && path.dirname(file).toLowerCase() === path.resolve(item.person).toLowerCase());
    const parts = found ? path.relative(found.home, file).split(path.sep) : null;
    if ((found || beside) && credential(path.basename(file), parts)) return false;
    if (!found) { mine = false; continue; }
    const kept = found.client === 'claude' && (['plugins', 'skills'].includes(parts[0]) || parts[0] === 'projects' && parts[2] === scope.nativeSessionId && parts[3] === 'tool-results')
      || found.client === 'codex' && parts[0] === 'skills';
    // A link would lead somewhere else, so the path has to be the real one.
    mine &&= kept && (await verifiedFilePath(file).then(() => true, () => false));
  }
  return mine && paths.length ? true : null;
}

// Git by its own name, which a confined client keeps to the broker.
function gitCommand(command) {
  const executable = command.match(/^\s*(?:"([^"]+)"|'([^']+)'|(\S+))/);
  if (executable && /^git(?:\.exe|\.cmd|\.bat)?$/i.test(path.win32.basename((executable[1] ?? executable[2] ?? executable[3]).replaceAll('/', '\\')))) return true;
  try { return Boolean(classifyApprovalAction('process.run', { command }).gitAction); } catch { return false; }
}

// What an agent may do (D2, D17). Inside its folders it reads, writes and runs without asking; outside them, in the M1ND or
// with Git it asks, and with "Ask first" it asks before every change and command. The service's own records and the
// internals of Git are never opened. The question waits until the person answers it.
export async function requestNativeOperation(context, operation, boundary) {
  operation = Object.fromEntries(Object.entries(operation).filter(([, value]) => value !== undefined));
  const scope = await verifiedSessionScope(context);
  if (boundary?.verified !== true || typeof boundary.authorize !== 'function' || operation.nativeSessionId !== scope.nativeSessionId) return false;
  // What is no file or command to judge (a tool of the person's servers, an address of this computer, a request of Codex
  // that names nothing) asks when it leaves the folders, and with "Ask first".
  if (operation.kind === 'tool') {
    if (typeof operation.display !== 'string' || !operation.display || operation.display.length > NATIVE_DISPLAY_MAX) return false;
    if (operation.escalation !== true && !await asksFirst(context, scope)) return true;
    const pattern = { resource: scope.id, path: scope.launchCwd, operation: 'write', snapshot: hashBytes(Buffer.from(canonicalJson({ operation }))) };
    const pending = await requestApproval(context, { action: 'file.write', pattern, display: operation.display, alwaysAllowed: false, operationId: String(operation.id) });
    const approval = await answeredCard(context, boundary, pending.approval.id);
    if (!approval) return false;
    await verifiedSessionScope(context);
    const result = await boundary.authorize({ scopeId: scope.id, sessionId: scope.sessionId, operation, paths: [], approvalId: approval.id, once: true });
    return result?.authorized === true;
  }
  const reading = operation.kind === 'read';
  let risky = false;
  if (operation.kind === 'process') {
    if (typeof operation.command !== 'string' || typeof operation.cwd !== 'string') return false;
    // A confined client keeps Git to the broker: its sandbox cannot be widened by an answer.
    if (boundary.confined !== false && (operation.command.length > COMMAND_MAX || gitCommand(operation.command))) return false;
    // The Relay run from a shell acts in the M1ND: by name, PATH, link or a script that calls it, it asks.
    risky = riskyCommand(belowWorktrees(operation.command, scope.writeRoots)) || await callsRelay(operation);
    if (operation.paths !== undefined && (!Array.isArray(operation.paths) || operation.paths.length > 255)) return false;
  } else if (!['write', 'read'].includes(operation.kind) || !Array.isArray(operation.paths) || !operation.paths.length || operation.paths.length > 256) return false;
  // A command is judged where it runs and by every file the call itself names.
  const paths = operation.kind === 'process' ? [operation.cwd, ...operation.paths ?? []] : operation.paths;
  const verified = [];
  let mind = false, guarded = false;
  const own = await programFiles(boundary, paths, reading ? operation : null, scope);
  if (own !== null) return own;
  // An agent with no folder starts in one of its own inside the service's data: what it does there is asked, and the rest of
  // that data stays closed.
  const work = !scope.writeRoots.length && path.basename(scope.launchCwd ?? '') === 'work' ? scope.launchCwd : null;
  for (const candidate of paths) {
    const target = await verifiedFilePath(candidate);
    if (withinClusterRoot(context.paths.localDirectory, target.path, process.platform) && !(work && withinClusterRoot(work, target.path, process.platform))) return false;
    guarded ||= !reading && (guardedIn(target.path, scope.writeRoots) || scope.writeRoots.some(root => root.gitCommonDir && withinClusterRoot(root.gitCommonDir, target.path, process.platform)));
    mind ||= withinClusterRoot(context.paths.mind, target.path, process.platform);
    verified.push({ path: target.path, identity: target.identity, ancestor: target.ancestor,
      modified: String(target.state.mtimeNs), changed: String(target.state.ctimeNs), exists: target.exists });
  }
  const inside = verified.every(item => scope.writeRoots.some(root => withinClusterRoot(root.realPath, item.path, process.platform)));
  // "Ask first" is read at each operation, so turning it on or off reaches a session that is already running.
  const askFirst = !reading && await asksFirst(context, scope);
  if (inside && !mind && !risky && !guarded && !askFirst && operation.escalation !== true) {
    if (reading) return true;
    const result = await boundary.authorize({ scopeId: scope.id, sessionId: scope.sessionId, operation,
      paths: verified.map(item => item.path), approvalId: null, automatic: true, once: true });
    return result?.authorized === true;
  }
  const pattern = { resource: scope.id, path: verified[0].path, operation: reading ? 'read' : 'write',
    snapshot: hashBytes(Buffer.from(canonicalJson({ operation, verified }))) };
  // The person approves what they can read: the exact command, or every exact path. What cannot be shown whole is refused.
  const named = operation.kind === 'process' ? [...new Set(verified.slice(1).map(item => item.path))].filter(item => item !== verified[0].path) : [];
  const display = operation.kind === 'process' ? `Run this exact command in ${verified[0].path}: ${operation.command}${named.length ? ` | Files named: ${named.join(' | ')}` : ''}`
    : `${reading ? 'Read' : 'Change'} these exact files: ${verified.map(item => item.path).join(' | ')}`;
  if (display.length > NATIVE_DISPLAY_MAX) return false;
  const pending = await requestApproval(context, { action: 'file.write', pattern, display, alwaysAllowed: false, operationId: String(operation.id) });
  const approval = await answeredCard(context, boundary, pending.approval.id);
  if (!approval) return false;
  await verifiedSessionScope(context);
  for (const previous of verified) {
    const current = await verifiedFilePath(previous.path);
    if (current.identity !== previous.identity || current.ancestor !== previous.ancestor
      || String(current.state.mtimeNs) !== previous.modified || String(current.state.ctimeNs) !== previous.changed || current.exists !== previous.exists) return false;
  }
  if (reading) return true;
  const result = await boundary.authorize({ scopeId: scope.id, sessionId: scope.sessionId, operation,
    paths: verified.map(item => item.path), approvalId: approval.id, once: true });
  return result?.authorized === true;
}

// The turn stays paused on the card; only a bound set by the caller ends the wait without an answer. The approved card,
// or null.
async function answeredCard(context, boundary, id) {
  const deadline = context.nativeApprovalTimeoutMs ? Date.now() + context.nativeApprovalTimeoutMs : Infinity;
  for (;;) {
    if (boundary.signal?.aborted || Date.now() >= deadline) {
      // The turn that asked is gone or stopped: its card goes with it.
      await cancelApproval(context, id).catch(() => {});
      return null;
    }
    const approval = await readApproval(context, id);
    if (Date.parse(approval.expiresAt) <= context.now()) return null;
    if (approval.state !== 'pending' && approval.state !== 'answering') return approval.state === 'approved' ? approval : null;
    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); boundary.signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, 50); boundary.signal?.addEventListener('abort', finish, { once: true });
    });
  }
}
async function asksFirst(context, scope) {
  return (await import('./settings.mjs').then(module => module.readAgentPermissions(context))).some(permission => permission.unitId === scope.unitId
    && permission.client === scope.client && permission.machine === scope.machine && permission.actions.includes('native.ask-first'));
}

function scopePath(context, sessionId) {
  if (!isUuid(sessionId)) fail('scope_unavailable', 'The session scope is unavailable.');
  return path.join(context.paths.localDirectory, 'sessions', sessionId, 'scope.json');
}

// This is an owner-only snapshot, never a request-supplied filesystem capability.
export async function prepareLaunchScope(context, request) {
  const state = await readUnitState(context, parseUnitId(request.unitId));
  if (!state || stateHeader(state.bytes, 'removed') === 'true') fail('scope_unavailable', 'The agent is unavailable.');
  const choice = await clusterChoices(context, request.unitId);
  if (choice.ambiguous) fail('scope_unresolved', 'Choose a cluster before launching this agent.');
  const cluster = choice.clusterId ? await readCluster(context, choice.clusterId, { machine: context.paths.machine }) : null;
  const mapping = cluster && cluster.link.kind !== 'none' ? await resolveClusterLink(context, cluster.link, context.paths.machine) : null;
  const directory = path.dirname(scopePath(context, request.id));
  await assertNoLinks(directory);
  await mkdir(directory, { recursive: true });
  await retryDurableOperation(() => protectLocalFile(directory, { store: context.store }));
  const additions = await additionsForUnit(context, request.unitId);
  const repository = cluster?.link.kind === 'repository' ? await readRepositoryIdentity(mapping.localPath, context.settingsOwner ?? context) : null;
  if (repository && repository.id !== mapping.repositoryId) fail('scope_unavailable', 'The repository changed identity.');
  const permissions = repository ? (await import('./settings.mjs').then(module => module.readAgentPermissions(context))).filter(item => item.client === request.client) : [];
  // With no folder the agent starts in a folder of its own, apart from the file that holds the session's authority.
  const launchCwd = mapping?.localPath ?? path.join(directory, 'work');
  if (!mapping) await retryDurableOperation(() => mkdir(launchCwd, { recursive: true }));
  const scope = { id: randomUUID(), sessionId: request.id, attemptId: null, unitId: request.unitId,
    workspaceRevision: stateHeader(state.bytes, 'workspace-revision'),
    clusterId: cluster?.id ?? null, clusterRevision: cluster?.revision ?? null, machine: context.paths.machine,
    repositoryId: repository?.id ?? null,
    launchCwd, launchCwdIdentity: await directoryIdentity(launchCwd),
    readScope: [request.unitId], contentScope: { additionIds: additions.map(item => item.record.id), scopeRevision: null },
    writeRoots: mapping ? [{ realPath: mapping.localPath, identity: await directoryIdentity(mapping.localPath), gitCommonDir: repository?.commonDir ?? null }] : [],
    git: { commit: permissions.some(item => item.actions.includes('git.commit')), push: permissions.some(item => item.actions.includes('git.push')), intentId: null } };
  scope.revision = hashBytes(Buffer.from(canonicalJson(scope)));
  await saveScope(context, scope);
  return { scope: freeze(scope), cwd: launchCwd, directory };
}

export async function bindLaunchScope(context, scope, registration, pid, executionId) {
  const bound = { ...scope, sessionId: registration.sessionId, client: registration.client, nativeSessionId: registration.nativeSessionId, pid,
    ...(executionId ? { executionId } : {}) };
  return saveScope(context, bound);
}

async function saveScope(context, scope) {
  const file = scopePath(context, scope.sessionId);
  const { revision, ...fields } = scope;
  const record = { ...fields, revision: hashBytes(Buffer.from(canonicalJson(fields))) };
  await assertNoLinks(file);
  await atomicWrite(context.store, file, Buffer.from(`${canonicalJson(record)}\n`), { privateFile: true });
  return record;
}

export async function verifiedSessionScope(context) {
  const actor = context.principal ?? context.credential;
  if (actor?.audience !== 'agent' || !isUuid(actor.sessionId)) fail('scope_unavailable', 'A verified native actor is required.');
  const file = scopePath(context, actor.sessionId);
  const bytes = await readDurableFile(file, { store: context.store, privateFile: true });
  let scope;
  try { scope = JSON.parse(bytes); } catch { scope = null; }
  if (!scope || scope.sessionId !== actor.sessionId || scope.unitId !== actor.unitId || scope.machine !== context.paths.machine
    || !ownsSessionExecution(context, scope) || actor.client && actor.client !== scope.client
    || await context.adapters?.[scope.client]?.confirm?.({ unitId: scope.unitId, client: scope.client, nativeSessionId: scope.nativeSessionId, pid: scope.pid, executionId: scope.executionId, machine: scope.machine, sessionId: scope.sessionId }) !== true) {
    fail('scope_unavailable', 'The native scope binding is no longer owned.');
  }
  const state = await readUnitState(context, parseUnitId(scope.unitId));
  if (!state || /^removed:\s*true$/m.test(state.bytes.toString('utf8').split(/\r?\n\r?\n/)[0])) fail('scope_unavailable', 'The agent is unavailable.');
  const choice = await clusterChoices(context, scope.unitId);
  // Only a session launched in a cluster is tied to that cluster's choice; any session is tied to its workspace assignment.
  if (scope.clusterId && (choice.ambiguous || choice.clusterId !== scope.clusterId) || stateHeader(state.bytes, 'workspace-revision') !== (scope.workspaceRevision ?? null)) fail('scope_unavailable', 'The assigned workspace changed.');
  if (scope.clusterId) {
    const cluster = choice.clusterId === scope.clusterId && await readCluster(context, scope.clusterId, { machine: scope.machine });
    // Write authority follows the agent's cluster and its link, checked below; a new member or a rename changes the
    // cluster's revision without changing what this session may write, so the revision alone does not revoke it.
    if (!cluster || choice.ambiguous) fail('scope_unavailable', 'The approved cluster changed.');
    const mapping = cluster.link.kind !== 'none' && await resolveClusterLink(context, cluster.link, scope.machine).catch(() => fail('scope_unavailable', 'The cluster link changed.'));
    // A session in a copy of the linked folder (work-copies.mjs) writes in `<folder>\.onem1nd\<copy>`, never elsewhere.
    const inCopy = root => isCopyRoot(scope, mapping.localPath, root);
    if (Boolean(mapping) !== Boolean(scope.writeRoots.length) || scope.writeRoots.length && !scope.writeRoots.some(root => pathKey(root.realPath) === pathKey(mapping.localPath) || inCopy(root))) fail('scope_unavailable', 'The cluster link changed.');
  }
  const additions = await additionsForUnit(context, scope.unitId);
  scope.contentScope.additionIds = scope.contentScope.additionIds.filter(id => additions.some(item => item.record.id === id));
  for (const root of scope.writeRoots) {
    await assertNoLinks(root.realPath);
    if (canonicalJson(await directoryIdentity(root.realPath)) !== canonicalJson(root.identity)) fail('scope_unavailable', 'The approved directory changed identity.');
    if (root.gitCommonDir) {
      const repository = await readRepositoryIdentity(root.realPath, context.settingsOwner ?? context).catch(() => fail('scope_unavailable', 'The approved repository changed.'));
      if (repository.id !== scope.repositoryId || pathKey(repository.commonDir) !== pathKey(root.gitCommonDir)) fail('scope_unavailable', 'The approved Git common directory changed.');
    }
  }
  return scope;
}

// The owner-local launch snapshot of one session on this machine, or null when it is absent, unbound or not owner-protected.
export async function readBoundScope(context, sessionId) {
  try {
    const file = scopePath(context, sessionId);
    const scope = JSON.parse(await readDurableFile(file, { store: context.store, privateFile: true }));
    if (scope?.sessionId !== sessionId || scope.machine !== context.paths.machine || typeof scope.nativeSessionId !== 'string' || !Array.isArray(scope.writeRoots)) return null;
    return { scope, directory: path.dirname(file) };
  } catch (error) { if (durableFileFailure(error)) throw error; return null; }
}

export async function verifiedFilePath(candidate) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate) || /[\u0000-\u001f\u007f]/.test(candidate)
    || process.platform === 'win32' && (candidate.startsWith('\\\\') || candidate.slice(2).includes(':') || candidate.split(/[\\/]/).some(part => /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) {
    fail('scope_unavailable', 'An ordinary absolute local path is required.');
  }
  const requested = path.resolve(candidate), missing = [];
  let ancestor = requested;
  for (;;) {
    try {
      await assertNoLinks(ancestor);
      const state = await lstat(ancestor, { bigint: true });
      const actual = await realpath(ancestor);
      if (pathKey(actual) !== pathKey(ancestor) || state.isSymbolicLink()) fail('scope_unavailable', 'Linked paths cannot grant file authority.');
      if (missing.length && !state.isDirectory() || !missing.length && !state.isFile() && !state.isDirectory()) fail('scope_unavailable', 'The file target is unavailable.');
      return { path: path.join(actual, ...missing), ancestor, identity: `${state.dev}:${state.ino}`, exists: missing.length === 0, state };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) fail('scope_unavailable', 'The file ancestor is unavailable.');
      missing.unshift(path.basename(ancestor)); ancestor = parent;
    }
  }
}

// `readable` says the caller can ask the person, so Git's own files may be read after a card, as with the program's tools.
async function scopedTarget(context, candidate, { readable = false } = {}) {
  const scope = await verifiedSessionScope(context), target = await verifiedFilePath(candidate);
  const roots = scope.writeRoots.filter(root => withinClusterRoot(root.realPath, target.path, process.platform));
  const parts = target.path.split(path.sep).map(part => part.toLowerCase());
  const git = parts.includes('.git') || scope.writeRoots.some(root => root.gitCommonDir && withinClusterRoot(root.gitCommonDir, target.path, process.platform));
  if (parts.includes('.m1nd') || git && !readable) fail('scope_unavailable', 'Internal Git and M1ND files require their scoped service operation.');
  if (withinClusterRoot(context.paths.mind, target.path, process.platform) || withinClusterRoot(context.paths.localDirectory, target.path, process.platform)) fail('scope_unavailable', 'M1ND records use actor-bound service tools.');
  return { scope, target, inside: roots.length > 0, git };
}

// A file tool of the service asks like the program's own: outside the folders, in a guarded folder, and with "Ask first"
// before every write. A change the person already approved as a native operation carries that with it.
async function access(context, input, write) {
  const { scope, target, inside, git } = await scopedTarget(context, input?.path, { readable: !write });
  const needs = input?.[NATIVE_APPROVED] !== true && (!inside || git || write && (guardedIn(target.path, scope.writeRoots) || await asksFirst(context, scope)));
  if (needs) await outsideApproval(context, scope, target, input, write, inside);
  return { scope, target, needs };
}

// For callers that cannot ask a person: a file that would need an approval is refused instead.
export async function assertReadableInScope(context, candidate) {
  if (!(await scopedTarget(context, candidate)).inside) throw new CoreError(403, 'forbidden', 'The file is outside the session scope.');
}

async function outsideApproval(context, scope, target, input, write, inside = false) {
  const pattern = { resource: scope.id, path: target.path, operation: write ? 'write' : 'read',
    snapshot: hashBytes(Buffer.from(canonicalJson({ ancestor: target.ancestor, identity: target.identity, exists: target.exists,
      modified: String(target.state.mtimeNs), changed: String(target.state.ctimeNs), size: String(target.state.size),
      expectedRevision: input.expectedRevision ?? null, textHash: write ? hashBytes(Buffer.from(input.text)) : null }))) };
  if (!input.approvalId) {
    const requested = await requestApproval(context, { action: 'file.write', pattern, display: inside ? `${write ? 'Change' : 'Read'} these exact files: ${target.path}`.slice(0, NATIVE_DISPLAY_MAX) : write ? 'Write this exact file outside the cluster' : 'Read this exact file outside the cluster', alwaysAllowed: false, operationId: input.requestId });
    throw new CoreError(409, 'outside_scope', 'This exact file needs person approval.', { approvalId: requested.approval.id });
  }
  const approval = await readApproval(context, input.approvalId);
  if (approval.unitId !== scope.unitId || approval.sessionId !== scope.sessionId || approval.state !== 'approved'
    || approval.action !== 'file.write' || canonicalJson(approval.pattern) !== canonicalJson(pattern)) fail('outside_scope', 'The exact outside-scope operation was not approved.');
  const consumed = path.join(path.dirname(scopePath(context, scope.sessionId)), `outside-${input.approvalId}.json`);
  if (await readDurableFile(consumed)) fail('outside_scope', 'This one-time operation was already used.');
  return consumed;
}

async function consumeOutside(context, scope, target, input, write, needs) {
  if (!needs) return;
  const inside = scope.writeRoots.some(root => withinClusterRoot(root.realPath, target.path, process.platform));
  const consumed = await outsideApproval(context, scope, target, input, write, inside);
  try { await writeDurableFile(consumed, '{}', { store: context.store, exclusive: true, privateFile: true }); }
  catch (error) {
    if (error.code === 'EEXIST') fail('outside_scope', 'This one-time operation was already used.');
    throw error;
  }
}

export async function readScopedFile(context, input) {
  const { scope, target, needs } = await access(context, input, false);
  if (!target.exists || !target.state.isFile() || target.state.nlink !== 1n || target.state.size > 1048576n) fail('scope_unavailable', 'The bounded text file is unavailable.');
  await consumeOutside(context, scope, target, input, false, needs);
  const handle = await open(target.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (`${opened.dev}:${opened.ino}` !== target.identity) fail('scope_unavailable', 'The file changed while opening.');
    const bytes = await handle.readFile();
    if (bytes.length > 1048576 || bytes.includes(0)) fail('scope_unavailable', 'Only bounded text files are supported.');
    const verified = await verifiedFilePath(target.path);
    if (verified.identity !== target.identity) fail('scope_unavailable', 'The file changed while reading.');
    await verifiedSessionScope(context);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const sensitive = /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(?:rsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|p12|pfx)|credentials(?:\..*)?)$/i.test(path.basename(target.path));
    return { path: target.path, revision: hashBytes(bytes), text: sensitive ? text.split(/\r?\n/).map(line => line.match(/^\s*(?:export\s+)?["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[:=]/)?.[1]).filter(Boolean).join('\n') : text };
  } finally { await handle.close(); }
}

export async function writeScopedFile(context, input) {
  if (typeof input?.text !== 'string' || Buffer.byteLength(input.text) > 1048576 || input.expectedRevision !== null && !/^[a-f0-9]{64}$/.test(input.expectedRevision ?? '')) {
    throw new CoreError(422, 'invalid_body', 'A bounded text and exact revision are required.');
  }
  return withLocks(context.store, [`scoped-file:${pathKey(input.path)}`], async () => {
    const { scope, target, needs } = await access(context, input, true);
    if (target.exists && (!target.state.isFile() || target.state.nlink !== 1n)) fail('scope_unavailable', 'Only an ordinary singly linked file may be written.');
    if (!target.exists && path.dirname(target.path) !== target.ancestor) fail('scope_unavailable', 'Create the reviewed parent directory first.');
    const previous = target.exists ? await readFile(target.path) : null;
    if ((previous ? hashBytes(previous) : null) !== input.expectedRevision) fail('revision_conflict', 'The file changed before writing.');
    const checkedTarget = (await access(context, input, true)).target;
    if (checkedTarget.identity !== target.identity || checkedTarget.ancestor !== target.ancestor) fail('scope_unavailable', 'The file ancestor changed before writing.');
    await consumeOutside(context, scope, target, input, true, needs);
    const flags = constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (target.exists ? 0 : constants.O_CREAT | constants.O_EXCL);
    const handle = await open(target.path, flags, 0o600);
    try {
      const opened = await handle.stat({ bigint: true });
      if (opened.nlink !== 1n || target.exists && `${opened.dev}:${opened.ino}` !== target.identity) fail('scope_unavailable', 'The file changed while opening.');
      const checked = await verifiedFilePath(target.path);
      if (checked.identity !== `${opened.dev}:${opened.ino}`) fail('scope_unavailable', 'The parent changed while opening.');
      if (target.exists && hashBytes(await readFile(target.path)) !== input.expectedRevision) fail('revision_conflict', 'The file changed before writing.');
      await verifiedSessionScope(context);
      const bytes = Buffer.from(input.text);
      await handle.writeFile(bytes); await handle.truncate(bytes.length); await handle.sync();
      return { revision: hashBytes(bytes) };
    } finally { await handle.close(); }
  });
}

async function gitSnapshot(context, repository, paths) {
  const options = context.settingsOwner ?? context;
  const filters = await gitRead(repository, ['config', '--get-regexp', '^filter\\.'], { ...options, allowMissing: true });
  if (filters) fail('git_unavailable', 'A repository with executable filters needs a separate review.');
  const commands = await gitRead(repository, ['config', '--get-regexp', '^(core\\.(sshcommand|gitproxy)|remote\\..*\\.(uploadpack|receivepack|vcs))$'], { ...options, allowMissing: true });
  if (commands) fail('git_unavailable', 'A repository with executable Git overrides needs a separate review.');
  const branch = (await gitRead(repository, ['symbolic-ref', '--quiet', '--short', 'HEAD'], options)).trim();
  const head = (await gitRead(repository, ['rev-parse', '--verify', 'HEAD'], options)).trim();
  const indexPath = (await gitRead(repository, ['rev-parse', '--git-path', 'index'], options)).trim();
  const indexFile = path.resolve(repository, indexPath);
  await assertNoLinks(indexFile);
  const index = await readFile(indexFile).then(hashBytes).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  const files = [];
  for (const relative of paths) {
    if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => !part || part === '..' || part.toLowerCase() === '.git') || /[\0\r\n]/.test(relative)) fail('git_changed', 'Only reviewed relative task paths are supported.');
    const target = await verifiedFilePath(path.resolve(repository, relative));
    if (!withinClusterRoot(repository, target.path, process.platform) || target.exists && (!target.state.isFile() || target.state.nlink !== 1n)) fail('git_changed', 'A reviewed task path is unavailable.');
    files.push({ path: relative, hash: target.exists ? hashBytes(await readFile(target.path)) : null, identity: target.identity });
  }
  const configuration = hashBytes(Buffer.from(await gitRead(repository, ['config', '--null', '--list'], options)));
  return { branch, head, index, files, configuration };
}

// Only a desktop instruction or the service's authenticated Run handler creates intent.
export async function approveScopedGit(context, input) {
  if (context.principal?.audience !== 'desktop' || context.principal.unitId !== 'root:master'
    || input.confirmed !== true || !['git.commit', 'git.push'].includes(input.action)
    || !isUuid(input.sessionId) || !Array.isArray(input.paths) || !input.paths.length || new Set(input.paths).size !== input.paths.length
    || typeof input.branch !== 'string' || !input.branch || input.action === 'git.commit' && (typeof input.message !== 'string' || !input.message.trim())) {
    throw new CoreError(403, 'git_intent_required', 'An explicit scoped person instruction is required.');
  }
  return prepareGitIntent(context, input, 'approved');
}

export async function requestScopedGit(context, input) {
  const scope = await verifiedSessionScope(context);
  if (!['git.commit', 'git.push'].includes(input.action) || !Array.isArray(input.paths) || !input.paths.length
    || new Set(input.paths).size !== input.paths.length || typeof input.branch !== 'string' || !input.branch
    || input.action === 'git.commit' && (typeof input.message !== 'string' || !input.message.trim())) throw new CoreError(422, 'invalid_body', 'An exact Git instruction is required.');
  return prepareGitIntent(context, { ...input, sessionId: scope.sessionId }, 'pending');
}

export async function assertGitCapability(context, action, repository) {
  const scope = await verifiedSessionScope(context);
  const { sessionGitPermissions } = await import('./adapters.mjs');
  const permissions = await sessionGitPermissions(context, scope.sessionId, { unitId: scope.unitId, client: scope.client, repository });
  if (!permissions.some(permission => permission.actions.includes(action))) fail('git_capability_required', 'The reviewed session Git capability is unavailable.');
}

async function prepareGitIntent(context, input, state) {
  const file = scopePath(context, input.sessionId);
  await assertNoLinks(file);
  const scope = JSON.parse(await readRequiredDurableFile(file, 'utf8'));
  const actor = { ...context, principal: { audience: 'agent', unitId: scope.unitId, sessionId: input.sessionId } };
  await verifiedSessionScope(actor);
  const root = scope.writeRoots.find(root => pathKey(root.realPath) === pathKey(input.repository));
  if (!root) fail('outside_scope', 'The repository is outside the approved session scope.');
  const { sessionGitPermissions } = await import('./adapters.mjs');
  const permissions = await sessionGitPermissions(context, input.sessionId, { unitId: scope.unitId, client: scope.client, repository: root.realPath });
  if (!permissions.some(permission => permission.actions.includes(input.action))) fail('git_capability_required', 'The reviewed session Git capability is unavailable.');
  const snapshot = await gitSnapshot(context, root.realPath, input.paths);
  if (snapshot.branch !== input.branch) fail('git_changed', 'The reviewed branch changed.');
  if (input.action === 'git.push' && (typeof input.remote !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(input.remote))) fail('git_changed', 'Name one configured remote explicitly.');
  const id = randomUUID(), pattern = { repository: root.realPath, args: [input.branch, ...input.paths, ...(input.action === 'git.commit' ? ['--message', input.message] : ['--remote', input.remote])] };
  const requested = state === 'pending' ? await requestApproval(actor, { action: input.action, pattern, display: input.action === 'git.push' ? 'Push this exact branch to the named remote' : 'Commit only these reviewed task paths', alwaysAllowed: false, operationId: id }) : null;
  const intent = { id, scopeId: scope.id, sessionId: input.sessionId, unitId: scope.unitId,
    machine: scope.machine, client: scope.client, repository: root.realPath, action: input.action, paths: input.paths,
    branch: input.branch, message: input.message ?? null, remote: input.remote ?? null, snapshot, state,
    approvalId: requested?.approval.id ?? null, pattern: requested?.approval.pattern ?? null };
  const intentPath = path.join(path.dirname(file), `git-${id}.json`);
  await atomicWrite(context.store, intentPath, Buffer.from(canonicalJson(intent)), { privateFile: true });
  return { intentId: id, ...(requested ? { approvalId: requested.approval.id, state: 'pending' } : {}) };
}

export async function runScopedGit(context, input) {
  const scope = await verifiedSessionScope(context);
  if (!isUuid(input?.intentId)) fail('git_intent_required', 'Git needs an explicit operation intent.');
  const file = path.join(path.dirname(scopePath(context, scope.sessionId)), `git-${input.intentId}.json`);
  await assertNoLinks(file);
  const bytes = await readDurableFile(file);
  let intent;
  try { intent = JSON.parse(bytes); } catch { intent = null; }
  if (!intent || intent.scopeId !== scope.id || intent.sessionId !== scope.sessionId || intent.unitId !== scope.unitId || intent.machine !== scope.machine) fail('git_intent_required', 'This Git instruction belongs to another session.');
  const { sessionGitPermissions } = await import('./adapters.mjs');
  const permissions = await sessionGitPermissions(context, scope.sessionId, { unitId: scope.unitId, client: scope.client, repository: intent.repository });
  if (!permissions.some(permission => permission.actions.includes(intent.action))) fail('git_capability_required', 'The session Git capability was revoked.');
  return withLocks(context.store, [`git:${pathKey(intent.repository)}`], async () => {
    await assertGitCapability(context, intent.action, intent.repository);
    const current = JSON.parse(await readRequiredDurableFile(file, 'utf8'));
    if (current.state === 'done') return current.result;
    if (current.state === 'pending') {
      const approval = await readApproval(context, current.approvalId);
      if (approval.state !== 'approved' || approval.unitId !== scope.unitId || approval.sessionId !== scope.sessionId
        || approval.action !== intent.action || canonicalJson(approval.pattern) !== canonicalJson(intent.pattern)) fail('git_intent_required', 'The person has not approved this exact Git instruction.');
    } else if (current.state !== 'approved') fail('git_changed', 'The interrupted Git operation must be reconciled.');
    const snapshot = await gitSnapshot(context, intent.repository, intent.paths);
    if (canonicalJson(snapshot) !== canonicalJson(intent.snapshot)) fail('git_changed', 'The branch, HEAD, index or reviewed files changed.');
    await atomicWrite(context.store, file, Buffer.from(canonicalJson({ ...intent, state: 'executing' })));
    const options = context.settingsOwner ?? context;
    if (intent.action === 'git.commit') {
      await gitRead(intent.repository, ['add', '--', ...intent.paths], options);
      await assertGitCapability(context, intent.action, intent.repository);
      const staged = await gitSnapshot(context, intent.repository, intent.paths);
      if (staged.branch !== snapshot.branch || staged.head !== snapshot.head || staged.configuration !== snapshot.configuration
        || canonicalJson(staged.files) !== canonicalJson(snapshot.files)) fail('git_changed', 'The reviewed Git state changed while staging the task.');
      await gitRead(intent.repository, ['-c', 'commit.gpgsign=false', 'commit', '--only', '--message', intent.message, '--', ...intent.paths], options);
    } else {
      const urls = (await gitRead(intent.repository, ['remote', 'get-url', '--push', '--all', intent.remote], options)).trim().split(/\r?\n/);
      if (urls.length !== 1 || !urls[0] || !/^(?:https:\/\/|ssh:\/\/|[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:)/.test(urls[0]) && !path.isAbsolute(urls[0])) fail('git_unavailable', 'The named remote has an unsupported or ambiguous transport.');
      if (path.isAbsolute(urls[0])) await verifiedFilePath(urls[0]);
      await gitRead(intent.repository, ['-c', 'push.gpgSign=false', '-c', 'protocol.ext.allow=never', 'push', '--receive-pack=git-receive-pack', '--', intent.remote, `HEAD:refs/heads/${intent.branch}`], options);
    }
    const result = { intentId: intent.id, state: 'done', action: intent.action };
    await atomicWrite(context.store, file, Buffer.from(canonicalJson({ ...intent, state: 'done', result })));
    return result;
  });
}
