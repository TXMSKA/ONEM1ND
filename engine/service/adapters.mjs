import { listDurableDirectory, durableFileFailure, removeDurableFile, writeDurableFile } from '../relan/durable-files.mjs';
import { PRODUCT_VERSION } from '../version.mjs';
import { lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { CLIENTS, CoreError, canonicalJson, hashBytes, inboxDirectory, isUuid, parseTaskId, parseUnitId, uuidV8 } from './identity.mjs';
import { loadTask } from './tasks.mjs';
import { answersFor, paginate, readDetail, readSessions } from './projection.mjs';
import { publishDomainEvents } from './events.mjs';
import { readUnitState, stateHeader, stateRunsIn } from './state.mjs';
import { partTranscript, partsOfBytes } from './parts.mjs';
import { cursorAgentCommand } from '../relay/cursor-wake.mjs';
import { createRelayWakePersistence } from '../relay/store.mjs';
import { commitTransaction, readBytes, revisionOf } from './store.mjs';
import { noteProjectionChange, withLocalChanges, withLocks } from './store.mjs';
import { keepRunning, turnPhases } from './turn-now.mjs';
import { readAgentPermissions } from './settings.mjs';
import { additionsForUnit, readScopedAdditions } from './additions.mjs';
import { accountEnv, accountHome, assertAccountUsable } from './accounts.mjs';
import { KEY_PROVIDERS, ensureKeyMasking, keyForLaunch, maskSavedKeys, maskSavedKeysDeep } from './api-keys.mjs';
import { choiceAccount, launchBoundary, launchChoice, launchChoiceOn } from './runs-in.mjs';
import { bindLaunchScope, prepareLaunchScope, readScopedFile, requestNativeOperation, writeScopedFile } from './file-access.mjs';
import { assertNoLinks } from './paths.mjs';
import { ownedSpawnOptions } from './process-handle.mjs';
import { protectLocalFile } from './security.mjs';
import { discoverLyra, openLyraAdapter } from './lyra.mjs';
import { contextBootstrap, releaseChangeHeld } from './chats.mjs';
import { placeInCopy } from './work-copies.mjs';
import { admitStart } from './write-queue.mjs';
import { EFFORT_AUTO, launchEffort, sessionSetup } from './sessions.mjs';
import { endsTurn, foldTurn, turnCollector } from './turns.mjs';
import { existsSync } from 'node:fs';
import { causeOf, dropHeld, errorWords, forgetTurns, handedAt, heldAnswer, holdAnswer, nativeText, opensWork, readMessages, settleAsked, takeChatTurn, takeParts, turnFailure, turnText } from './turn-answer.mjs';
import { CLAUDE_MODEL_ALIASES, confirmsModel, codexThreadParams, launchArgs, longPath, startupInstruction, claudeConversation, codexSandbox, codexWriteRoots, mcpConfig, userMcpServers, codexRelayServers, TRIED } from './native-launch.mjs';
import { answeredSettings, folderQuestion, keepFolderAnswers, projectSettings, sameSettings, settingsChoice } from './folder-settings.mjs';
import { projectInstructions } from './launch-instructions.mjs';
import { nativePermissionReply } from './native-permission.mjs';
import { turnHeard, turnOver } from './watchdog.mjs';

export { nativePermissionReply };

const LIFETIME_MS = 120000;
const INTERRUPT_MS = 10000;
const PROMPT_MAX = 100000;
// The protocols the person ticked for this task on the plan (board 7-7a, D9): the agent runs them before it reports, as `commands/protocol.md` says.
export function chosenProtocols(host) {
  const names = (host.approval?.plan?.tasks?.find(item => item.id === host.taskId)?.protocols ?? []).filter(item => item.on === true).map(item => item.name);
  return names.length && host.role === 'builder'
    ? `
Protocols the person chose for this task: ${names.join(', ')}. Before you report the task, run each one by following its file as commands/protocol.md says, and put the verdict of every step (pass, fail, not applicable, not run, not verifiable) in your report.` : '';
}
// The kept conversation travels in the startup instruction of the next session: its latest part, bounded.
const KEPT_MAX = 24000;
const TERMINAL = new Set(['started', 'failed', 'expired', 'canceled']);
const STARTABLE = new Set(CLIENTS);

export function ownsSessionExecution(context, record) {
  return record?.client === 'lyra' ? typeof record.executionId === 'string' && (context.ownedExecutions ?? context.store?.ownedExecutions)?.has(record.executionId) === true
    : Number.isInteger(record?.pid) && context.ownedPids?.has(record.pid) === true;
}

export async function sessionsForStop(context, unitId = null) {
  const sessions = await readSessions(context, { requireComplete: true });
  const pids = new Set(context.ownedPids), executions = new Set(context.ownedExecutions ?? context.store.ownedExecutions);
  if (!pids.size && !executions.size) return sessions;
  const registered = new Map(sessions.map(session => [session.id, session]));
  let unboundAttempt = false;
  for (const journal of await listJournals(context)) {
    if (['stopped', 'failed'].includes(journal.phase)) continue;
    if (unitId && journal.unitId === unitId && journal.createAttempted && !journal.pid && !journal.executionId) unboundAttempt = true;
    if (!ownsSessionExecution(context, journal)) continue;
    if (journal.executionId) executions.delete(journal.executionId);
    else pids.delete(journal.pid);
    if (unitId && journal.unitId && journal.unitId !== unitId) continue;
    const session = registered.get(journal.sessionId);
    if (!session || session.unitId !== journal.unitId || session.machine !== context.paths.machine || session.state === 'stopped'
      || session.client !== journal.client || journal.nativeSessionId && session.nativeSessionId !== journal.nativeSessionId) {
      throw new CoreError(409, 'stop_unavailable', 'An owned launch has no verified running registration.');
    }
  }
  if ((!unitId || unboundAttempt) && (pids.size || executions.size)) {
    throw new CoreError(409, 'stop_unavailable', 'An owned launch has no verified journal.');
  }
  return sessions;
}

// Only a single, literal invocation is classified. Shells, aliases and expansion
// need the client's native prompt because their effective operation is unknown.
export function classifyApprovalAction(action, pattern) {
  if (action === 'git.commit' || action === 'git.push') return { gitAction: action, desktopOnly: action === 'git.push' };
  if (action !== 'process.run') return { gitAction: null, desktopOnly: false };
  const command = pattern?.command;
  const unsupported = () => { throw new CoreError(422, 'unsupported_capability', 'The command cannot be classified as one literal operation.'); };
  if (typeof command !== 'string' || !command.trim() || command.length > 100000 || /[\u0000-\u0008\u000a-\u001f\u007f\u2028\u2029]/.test(command)) unsupported();
  const tokens = command.match(/"[^"\r\n]*"|'[^'\r\n]*'|[^\s"']+/g) ?? [];
  if (tokens.join(' ').replace(/\s+/g, ' ') !== command.trim().replace(/\s+/g, ' ')) unsupported();
  const argv = tokens.map(token => {
    const quoted = token[0] === '"' || token[0] === "'";
    if (/[;&|<>`$^()%{}]/.test(token) || (!quoted && token.includes('#'))) unsupported();
    const value = quoted ? token.slice(1, -1) : token;
    if (value.includes('\\') && !/^[A-Za-z]:\\/.test(value)) unsupported();
    return value;
  });
  const executable = argv.shift()?.replaceAll('\\', '/').split('/').at(-1).toLowerCase();
  if (/^(?:sh|bash|zsh|fish|cmd|powershell|pwsh|env|call|start|command|exec|sudo|nohup|nice|time|xargs|eval)(?:\.exe)?$/.test(executable) || executable?.includes('=')) unsupported();
  if (/^git\.(?:cmd|bat)$/.test(executable)) unsupported();
  if (!['git', 'git.exe'].includes(executable)) return { gitAction: null, desktopOnly: false };
  while (argv[0]?.startsWith('-')) {
    if (['-C', '--git-dir', '--work-tree'].includes(argv[0]) && argv[1] && !argv[1].startsWith('-')) argv.splice(0, 2);
    else if (/^--(?:git-dir|work-tree)=.+$/.test(argv[0]) || ['--no-pager', '--no-optional-locks'].includes(argv[0])) argv.shift();
    else unsupported();
  }
  const operation = argv.shift();
  if (!['push', 'commit', 'status', 'diff', 'log', 'show', 'fetch', 'pull', 'checkout', 'switch', 'branch', 'add', 'restore', 'reset', 'merge', 'rebase', 'rev-parse', 'ls-files', 'ls-remote', 'clone', 'init', 'tag'].includes(operation)) unsupported();
  const gitAction = ['push', 'commit'].includes(operation) ? `git.${operation}` : null;
  return { gitAction, desktopOnly: gitAction === 'git.push' };
}

export async function sessionGitPermissions(context, sessionId, { unitId, client, repository } = {}) {
  const registration = await registrationFor(context, sessionId);
  const journal = (await listJournals(context)).find(item => item.sessionId === sessionId && item.phase === 'registered');
  if (!registration || registration.machine !== context.paths.machine || registration.launchKind !== 'cli'
    || !ownsSessionExecution(context, journal) || journal.unitId !== registration.unitId || journal.client !== registration.client
    || unitId !== registration.unitId || client !== registration.client || repository !== journal.repository) return [];
  const permissions = await readAgentPermissions(context);
  return permissions.filter(item => journal.permissionIds?.includes(item.id) && item.client === client)
    .map(item => ({ ...item, sessionId, unitId, repository }));
}

export async function probeClients(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const reports = {};
  for (const client of CLIENTS) {
    if (client === 'lyra') {
      const isolated = options.store?.confineRoot ? { env: { ...env, LYRA_HOME: path.join(options.store.confineRoot, 'lyra') } } : {};
      const found = await discoverLyra({ ...options, ...isolated });
      reports.lyra = { client, installed: Boolean(found), command: null, version: found?.serviceVersion ?? null,
        nativeSupport: false, reason: found ? 'lyra_permission_unverified' : 'lyra_offline',
        capabilities: { create: false, resume: false, stop: true, exactApproval: true, modelSelection: true } };
      continue;
    }
    const located = client === 'lyra' ? null : await locateClient(client, env, platform);
    const unwrapped = located && client !== 'cursor' ? await unwrapLaunch(located.command, client) : null;
    const command = client === 'cursor' ? located?.command ?? null : unwrapped?.command ?? null;
    const installed = Boolean(command);
    let version = null;
    if (installed && options.spawnVersion === true && !String(command).toLowerCase().endsWith('.cmd')) {
      const prefix = client === 'cursor' ? located.args ?? [] : unwrapped.args.slice(0, -launchArgs(client).length);
      version = await versionOf(command, prefix, options);
    }
    reports[client] = {
      client,
      installed,
      command: installed ? command : null,
      version,
      nativeSupport: false,
      reason: installed ? 'native_login_unverified' : 'client_unavailable',
      capabilities: { create: false, resume: true, stop: false, exactApproval: false, modelSelection: false },
    };
  }
  return reports;
}

export function clientRecords(reports) {
  return CLIENTS.map((id) => {
    const installed = reports?.[id]?.installed === true;
    return { id, enabled: installed, installed, supported: CLIENTS.includes(id), reason: reports?.[id]?.reason ?? null };
  });
}

export function createNativeAdapter(client, options = {}) {
  if (client === 'lyra') return openLyraAdapter(options);
  if (!STARTABLE.has(client)) throw new CoreError(503, 'client_unavailable', 'That client cannot start a session.');
  const models = Array.isArray(options.models) ? options.models : [];
  const fixture = options.fixture === true;
  const live = options.live === true || Boolean(options.command) || Boolean(options.spawn);
  // An account's home variable is set for that process only; a request without an account is the default, so no home variable is inherited.
  // A launch on an API key line (Settings > Agents > API keys) carries the key in its environment variable (Claude Code) or in the app server login (Codex, loginWithKey) and nowhere else: only the
  // environment of a probe or of the started process is given it (`key`); the setup reads and the records never see it.
  const envFor = (home, key = null) => {
    const env = accountEnv(options.env ?? process.env, client, home ?? null);
    const variable = KEY_PROVIDERS[client]?.variable;
    if (key && variable) {
      for (const name of Object.keys(env)) if (name.toUpperCase() === variable) delete env[name];
      env[variable] = key;
    }
    return env;
  };
  const children = new Map();
  const sessions = new Map();
  const activityWrites = new Set();
  let closed = false;
  // Stops only the running turn; the session, its chat and its task stay. A turn that is not running answers idle.
  async function interruptTurn(input = {}) {
    const refused = { acknowledged: false, code: 'stop_unavailable' };
    const session = sessions.get(input?.nativeSessionId);
    if (!session) return refused;
    if (input.unitId && session.unitId && input.unitId !== session.unitId) return refused;
    if (fixture) return { acknowledged: true, idle: true };
    if (!session.child || session.child.exitCode != null || session.child.killed === true) return refused;
    const limit = options.interruptTimeoutMs ?? INTERRUPT_MS;
    try {
      const result = client === 'codex' ? await interruptCodex(session, limit) : client === 'cursor' ? await interruptCursor(session, limit)
        : await interruptClaude(session, limit);
      return result.acknowledged === true ? result : refused;
    } catch { return refused; }
  }
  return {
    client,
    nativeSupport: false,
    capabilities: {
      create: ['claude', 'codex', 'cursor'].includes(client) && (fixture || (options.verifiedLogin !== false && live)),
      resume: true,
      stop: true,
      exactApproval: false,
      modelSelection: models.length > 0,
      scopedContent: typeof options.scopedContent?.bind === 'function',
    },
    models,
    async describe(context = {}) {
      if (typeof options.describe === 'function') return options.describe();
      if (fixture) return { id: client, title: client, connected: true, scopeEnforced: true, boundary: 'confined',
        models: models.map(id => ({ id, title: id, efforts: options.efforts ?? ['high'], modes: [] })),
        quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } };
      if (client === 'codex' && live) return probeCodexChoices({ ...options, env: envFor(context.accountHome, context.accountKey), accountKey: context.accountKey ?? null });
      if (live && ['claude', 'cursor'].includes(client)) return probeNativeChoices(client, { ...options, env: envFor(context.accountHome, context.accountKey) }, context);
      return { id: client, title: client, connected: false, models: [], scopeEnforced: false, boundary: null,
        quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } };
    },
    async probe() {
      return { client, nativeSupport: this.nativeSupport, installed: this.capabilities.create };
    },
    async create(request) {
      // The key of a key line is taken out of the request at once: it is held in this variable until the process is started, and a
      // record or a copy of the request never carries it.
      const accountKey = typeof request.accountKey === 'string' ? request.accountKey : null;
      // `accountKeyHold`: the lease of that key in the masking list; it is let go when the process this start spawns ends.
      const keyHold = request.accountKeyHold ?? null;
      if (request.accountKey !== undefined || request.accountKeyHold !== undefined) { request = { ...request }; delete request.accountKey; delete request.accountKeyHold; }
      if (request.workTranscript) {
        const write = request.workTranscript;
        request.workTranscript = value => {
          const pending = Promise.resolve().then(() => write(value)); activityWrites.add(pending);
          pending.then(() => activityWrites.delete(pending), () => activityWrites.delete(pending));
        };
      }
      if (closed || !this.capabilities.create) throw new CoreError(503, 'client_unavailable', 'The native client is not available.');
      if (!request.runsIn && request.model && !models.includes(request.model)) throw new CoreError(422, 'unsupported_model', 'The requested model is not installed.');
      assertNoBypass(request.argv ?? []);
      if (request.runsIn && (request.runsIn.client !== client || request.model !== request.runsIn.model || request.effort !== request.runsIn.effort)) {
        throw new CoreError(422, 'unsupported_launch_choice', 'The immutable launch choice does not match the native request.');
      }
      let boundaryKind = null;
      if (request.runsIn) {
        const capability = await this.describe({ localDirectory: request.probeDirectory, accountHome: request.accountHome, accountKey });
        launchChoiceOn(request.runsIn, capability);
        boundaryKind = launchBoundary(capability);
        if (!boundaryKind) throw new CoreError(409, 'scope_unavailable', 'This client has no verified boundary.');
      }
      // A client reported confined other than Codex is confined by an injected sandbox; without it the launch fails closed.
      if (boundaryKind === 'confined' && !fixture && client !== 'codex' && typeof options.enforceScope !== 'function') throw new CoreError(409, 'scope_unavailable', 'This client has no verified filesystem and process boundary.');
      if (fixture) {
        const created = { ...acceptFixture(client, options.transcript ?? [], request),
          resumed: request.retainedContext?.threadId ? 'native' : request.retainedContext?.messages?.length ? 'kept' : null };
        for (const line of options.transcript ?? []) {
          const message = JSON.parse(line);
          await (request.planTranscript ?? request.workTranscript)?.(message);
          observePlanProtocol({ ...request, nativeSessionId: created.nativeSessionId }, message);
        }
        for (const line of options.observations ?? []) observePlanProtocol({ ...request, nativeSessionId: created.nativeSessionId }, JSON.parse(line));
        // A fixture turn after the handshake: its messages reach the session's transcript as a real client's would (B21b).
        for (const line of options.turn ?? []) await (request.planTranscript ?? request.workTranscript)?.(JSON.parse(line));
        const exit = new EventEmitter(), identity = randomUUID(); let ended = false;
        const processHandle = options.planProcessHandle ?? { identity, verify: async () => true,
          onExit: listener => { exit.on('exit', listener); return () => exit.off('exit', listener); },
          cleanup: async () => ({ closed: ended, identity }), stop: async () => { ended = true; exit.emit('exit'); return { acknowledged: true }; } };
        if (closed) throw unavailable();
        sessions.set(created.nativeSessionId, { ...created, unitId: request.unitId, closedTurns: [], planProcessHandle: processHandle, observer: request.planObserver, permissionRequest: request });
        request.planObserver?.({ id: 'native-init', kind: 'start' });
        return { ...created, processHandle };
      }
      // A confined client other than Codex runs inside an injected sandbox. Claude Code and Cursor are supervised instead:
      // spawned as they are, every native change asks the person first unless that agent was granted automatic work.
      const sandboxed = boundaryKind === 'confined' && typeof options.enforceScope === 'function';
      const supervised = boundaryKind === 'supervised';
      const platform = options.platform ?? process.platform;
      // Plans and supervised launches need a handle that proves the whole process tree ended: a sandbox's own, or the owned one.
      const ownsTree = (supervised || Boolean(request.planObserver)) && !sandboxed;
      if (ownsTree && typeof options.ownProcess !== 'function') throw new CoreError(409, 'cleanup_unavailable', 'Plan and supervised execution require a verified process-tree handle.');
      const nativeLaunch = options.createNativeLaunch?.({ ...request, client }) ?? null;
      request = { ...request, nativeMcp: nativeLaunch?.mcp ?? null };
      if (client === 'claude' && !request.nativeSessionId) request.nativeSessionId = randomUUID();
      request.resumed = await resumeOf(client, request, envFor(request.accountHome));
      if (client === 'claude' && request.resumed === 'native') request.resumeSessionId = request.retainedContext.threadId;
      // A stand-in program given without an environment reads nothing of the person's setup.
      const ownSetup = !(options.command && !options.env);
      request.nativeEnv = ownSetup ? envFor(request.accountHome) : {};
      if (client === 'codex') request.askFirst = Boolean(request.runsIn) && await request.asksFirst?.() === true;
      if (client === 'codex' && ownSetup && request.folderSettings?.trust?.level === 'untrusted') {
        request.projectText = await projectInstructions({ client, folder: request.cwd, env: request.nativeEnv, untrusted: true });
      }
      // The person's own servers may carry keys: they reach the program in a private file. It and the instruction file go
      // once the program has started, and on every way a launch can fail.
      const launchFiles = [];
      const dropLaunchFiles = () => Promise.all(launchFiles.map(file => removeDurableFile(file, { store: request.store }).catch(() => {})));
      const launchFile = async (name, text) => {
        const file = path.join(request.probeDirectory, name);
        launchFiles.push(file);
        await writeDurableFile(file, text, { store: request.store, privateFile: true, aclRunner: options.aclRunner });
        return file;
      };
      try {
        if (client === 'claude' && request.runsIn && request.probeDirectory && ownSetup) {
          if (!request.planObserver) {
            const servers = await userMcpServers(request.nativeEnv, request.cwd);
            if (servers === null) request.withoutToolServers = true;
            else if (Object.keys(servers).length) request.mcpConfigFile = await launchFile(`mcp-${randomUUID()}.json`, JSON.stringify(mcpConfig(servers, request.nativeMcp)));
          }
          // With no folder the program starts in one of the service's own, which holds nobody's instructions.
          const folder = request.cwd && !path.resolve(request.cwd).startsWith(path.resolve(request.probeDirectory)) ? request.cwd : null;
          // What a source that is left out would have carried, ONEM1ND brings as text.
          const dropped = request.folderSettings?.sources ? ['project', 'local'].filter(source => !request.folderSettings.sources.includes(source)) : [];
          // The system prompt stays when Claude Code compacts the conversation, which the first message does not.
          const own = request.bootstrap ? `Your ONEM1ND context, as it was at the last start of this agent:\n${request.bootstrap}` : '';
          const instructions = [own, await projectInstructions({ client, folder, env: request.nativeEnv, dropped })].filter(Boolean).join('\n\n');
          if (instructions) request.instructionsFile = await launchFile(`instructions-${randomUUID()}.md`, instructions);
          request.contextInSystem = Boolean(own);
        }
      } catch (error) {
        nativeLaunch?.close();
        await dropLaunchFiles();
        throw error;
      }
      let child;
      const permissionAbort = new AbortController();
      try {
        // Read again right before the start: a file changed since its answer is not what the person allowed.
        if (request.folderUnchanged && !await request.folderUnchanged()) throw new CoreError(409, 'folder_changed', 'The folder\'s settings changed before the start.');
        const resolvedAs = options.command
          ? { command: options.command, args: options.args ?? launchArgs(client, request) }
          : await resolveLaunch(client, envFor(request.accountHome), platform, request);
        // A Codex on a key line keeps the key's login in its own memory: the credentials store is ephemeral, so no auth file is written.
        const resolved = client === 'codex' && accountKey && resolvedAs?.command ? { ...resolvedAs, args: ephemeralStore(resolvedAs.args) } : resolvedAs;
        if (closed) throw unavailable();
        if (!resolved?.command) throw new CoreError(503, 'client_unavailable', 'The native client is not available.');
        assertNoBypass(resolved.args);
        const spawnOptions = {
          shell: false,
          windowsHide: true,
          cwd: (client === 'claude' ? longPath(request.cwd) : request.cwd) || undefined,
          env: nativeLaunch ? { ...envFor(request.accountHome, accountKey), ...nativeLaunch.env } : envFor(request.accountHome, accountKey),
          stdio: ['pipe', 'pipe', 'pipe'],
          ...(ownsTree ? ownedSpawnOptions(platform) : {}),
        };
        if (sandboxed) {
          const enforced = await options.enforceScope({ command: resolved.command, args: resolved.args, options: spawnOptions, scope: request.launchScope,
            policy: { gitBrokerOnly: true, indirectWrites: 'confined', outsideWrites: 'exact-once', ...(request.planAuthority ? { plan: request.planAuthority } : {}) } });
          if (closed) throw unavailable();
          if (enforced?.verified !== true || typeof enforced.spawn !== 'function') throw new CoreError(409, 'scope_unavailable', 'The OS sandbox could not be verified.');
          request.nativeBoundary = { ...enforced, signal: permissionAbort.signal };
          if (request.planObserver && !enforced.processHandle) throw new CoreError(409, 'cleanup_unavailable', 'The native job ownership is unavailable.');
          child = enforced.spawn();
        } else child = (options.spawn ?? spawn)(resolved.command, resolved.args, spawnOptions);
      } catch (error) {
        nativeLaunch?.close();
        await dropLaunchFiles();
        throw error;
      }
      const spawnedAt = Date.now();
      // The handle is read from the live child before anything else can happen to it.
      let processHandle = request.nativeBoundary?.processHandle ?? null;
      const turnOwner = { nativeSessionId: null };
      if (ownsTree) {
        try {
          processHandle = await options.ownProcess(child, { platform, spawnedAt, stopStep: () => interruptTurn({ nativeSessionId: turnOwner.nativeSessionId }) });
          if (closed) throw unavailable();
        } catch (error) {
          try { child.kill?.(); } catch { /* The child is already gone. */ }
          nativeLaunch?.close();
          await dropLaunchFiles();
          throw error instanceof CoreError ? error : new CoreError(409, 'cleanup_unavailable', 'The native process ownership could not be verified.');
        }
      }
      if (supervised) {
        request.nativeBoundary = supervisedBoundary({ mode: request.nativeMode === 'automatic' ? 'automatic' : 'supervised', processHandle, signal: permissionAbort.signal });
      }
      // Codex confines itself. What it asks to do outside its sandbox becomes a card, with or without "Ask first".
      if (client === 'codex' && request.runsIn && !request.nativeBoundary && !request.planObserver && request.nativePermission) {
        request.nativeBoundary = supervisedBoundary({ mode: 'supervised', processHandle, signal: permissionAbort.signal });
      }
      // The program's own plugins, skills and tool results are read without asking; its credential files are never opened.
      if (request.nativeBoundary && request.runsIn) {
        const env = request.nativeEnv ?? {}, person = env.USERPROFILE || env.HOME || null;
        const home = client === 'claude' ? env.CLAUDE_CONFIG_DIR || (person ? path.join(person, '.claude') : null)
          : client === 'codex' ? env.CODEX_HOME || (person ? path.join(person, '.codex') : null) : null;
        request.nativeBoundary = Object.freeze({ ...request.nativeBoundary, programHomes: home ? [{ client, home, person }] : [] });
      }
      child.once?.('exit', () => { permissionAbort.abort(); nativeLaunch?.close(); });
      if (child?.pid) children.set(child.pid, { child, processHandle });
      if (keyHold) { keyHold.attached = true; child.once?.('close', () => keyHold.release?.()); child.once?.('exit', () => keyHold.release?.()); }
      let opened = null;
      let deadline;
      // The last words of the program, for the cause of a failure. Read beside the channel, which takes its listeners first.
      let said = '', complained = '', version = null;
      request.observedVersion = value => { if (value) version = value; };
      const hear = chunk => {
        said = `${said}${chunk}`.slice(-8000);
        version ??= /"claude_code_version"\s*:\s*"([^"]{1,64})"/.exec(said)?.[1] ?? null;
      };
      const complain = chunk => { complained = `${complained}${chunk}`.slice(-8000); };
      child.stderr?.on?.('data', complain);
      try {
        const opening = openOwnedChannel(client, child, request, options.timeoutMs ?? 30000, accountKey);
        child.stdout?.on?.('data', hear);
        opened = await Promise.race([
          opening.finally(dropLaunchFiles),
          new Promise((_, reject) => { deadline = setTimeout(() => reject(unavailable()), options.timeoutMs ?? 30000); }),
        ]);
        clearTimeout(deadline);
        child.stdout?.off?.('data', hear);
        if (closed) throw unavailable();
        this.nativeSupport = true;
        const record = opened.session ?? { turnId: null, closedTurns: [] };
        record.nativeSessionId = opened.nativeSessionId;
        record.pid = child.pid;
        record.child = child;
        record.incoming = opened.incoming;
        record.rpc = opened.rpc;
        record.unitId = request.unitId ?? null;
        record.nativeLaunch = nativeLaunch;
        record.timeoutMs = options.timeoutMs ?? 30000;
        record.launchChoice = request.runsIn ?? null;
        record.permissionRequest = request;
        record.askedFirst = request.askFirst === true;
        record.planProcessHandle = processHandle ?? undefined;
        // Cursor takes no startup instruction of its own: what was kept travels with what opens its turns.
        record.contextBootstrap = client === 'cursor' && request.resumed === 'kept' ? `${request.bootstrap ?? ''}\nKept native context: ${canonicalJson(request.retainedContext.messages)}` : request.bootstrap ?? '';
        record.contextMessages = request.retainedContext?.messages ?? [];
        record.errorTail = () => complained;
        record.programVersion = version;
        if (!Array.isArray(record.closedTurns)) record.closedTurns = [];
        turnOwner.nativeSessionId = opened.nativeSessionId;
        // The startup message of a Claude Code launch opens its first turn; its result closes it.
        if (client === 'claude') record.claudeTurnOpen = true;
        sessions.set(opened.nativeSessionId, record);
        if (client === 'claude') pumpClaude(record);
        nativeLaunch?.ready(opened.nativeSessionId);
        request.planObserver?.({ id: 'native-init', kind: 'start' });
        return { nativeSessionId: opened.nativeSessionId, pid: child.pid, owned: true, processHandle: processHandle ?? undefined, resumed: request.resumed ?? null,
          ...(request.withoutToolServers ? { withoutToolServers: true } : {}) };
      } catch (error) {
        clearTimeout(deadline);
        nativeLaunch?.close();
        await dropLaunchFiles();
        opened?.incoming?.close();
        let exited;
        if (processHandle) {
          // A child that already ended on its own still has to prove that no descendant remains.
          const live = await processHandle.verify?.() === true;
          const ended = live ? (await processHandle.stop())?.acknowledged === true : child.exitCode != null || child.signalCode != null;
          if (ended) {
            const cleanup = await processHandle.cleanup();
            if (cleanup?.closed === true && cleanup.identity === processHandle.identity) exited = 0;
          }
        } else exited = await finishChild(child, true);
        if (exited == null) {
          const ambiguous = new CoreError(409, 'launch_ambiguous', 'The launch could not be proved or stopped.');
          ambiguous.ownedPid = child.pid;
          throw ambiguous;
        }
        if (child?.pid) children.delete(child.pid);
        child.stdout?.off?.('data', hear);
        if (error instanceof CoreError && error.code !== 'client_unavailable') throw error;
        // What ONEM1ND found while opening the channel is said with the words of the program.
        const words = [error?.nativeText, errorWords(complained, said)].filter(Boolean).join('\n');
        let cause = request.cwd && !existsSync(request.cwd) ? 'folder_missing' : causeOf(words) ?? (error?.code === 'ENOENT' ? 'client_not_found' : 'client_unavailable');
        // A program older than the one tried may not take the launch: the person is told which version is needed.
        if (cause === 'client_unavailable' && TRIED[client] && (/unknown (?:option|argument)|unexpected argument|unrecognized/i.test(`${complained}`) || olderThan(version, TRIED[client]))) cause = 'client_outdated';
        throw causeError(cause, words, version);
      }
    },
    async confirm(proof) {
      if (!proof || proof.client !== client || typeof proof.nativeSessionId !== 'string') return false;
      const session = sessions.get(proof.nativeSessionId);
      if (session && proof.pid !== undefined && session.pid !== proof.pid) return false;
      if (fixture && session) return !proof.unitId || proof.unitId === session.unitId;
      if (!session?.child || session.child.exitCode != null || session.child.killed === true) return false;
      if (proof.unitId && session.unitId && proof.unitId !== session.unitId) return false;
      return true;
    },
    async bindContent(proof, read) {
      if (!this.capabilities.scopedContent || await this.confirm(proof) !== true) throw new CoreError(503, 'scope_unavailable', 'The client cannot enforce scoped content for this session.');
      const result = await options.scopedContent.bind({ ...proof }, read);
      if (result?.bound !== true || result.unitId !== proof.unitId || result.nativeSessionId !== proof.nativeSessionId) throw new CoreError(503, 'scope_unavailable', 'The client did not confirm its scoped content binding.');
      return { bound: true };
    },
    async runtimeAvailable(requirement) {
      return options.scopedContent?.runtimeAvailable ? options.scopedContent.runtimeAvailable(requirement) : false;
    },
    async registered(request, registration, context) {
      const session = sessions.get(registration.nativeSessionId);
      if (session && context) {
        session.contextOwner = context;
        session.registration = registration;
        await persistNativeContext(session);
        session.gitPermissions = request.gitPermissions;
        session.onCompleted = async () => {
          if (request.planObserver) {
            if (session.taskTerminal) await session.planProcessHandle?.stop?.();
            return;
          }
          if (!session.taskTerminal || request.runMode !== 'task') return;
          await stopSession(context, registration.sessionId, { confirmed: true });
        };
        if (!request.planObserver) session.child?.once?.('exit', () => {
          Promise.resolve(endedInTurn(context, registration, session)).catch(() => {})
            .then(() => stopSession(context, registration.sessionId, { confirmed: true })).catch(() => {});
        });
      }
      return request.planActor ? { bound: true } : options.onNativeRegistered?.({ request, registration });
    },
    async gitPermissions({ nativeSessionId, unitId }) {
      const session = sessions.get(nativeSessionId);
      return session?.unitId === unitId && typeof session.gitPermissions === 'function' ? session.gitPermissions() : [];
    },
    async completeTask(input) {
      const session = sessions.get(input.nativeSessionId);
      if (!session || session.unitId !== input.unitId) throw new CoreError(409, 'stop_unavailable', 'The native task binding is unavailable.');
      session.taskTerminal = true;
      session.terminalTurnId = session.turnId;
      return { acknowledged: true };
    },
    async completePlanTask(input) {
      const session = sessions.get(input.nativeSessionId);
      if (!session || !session.permissionRequest?.planObserver && !session.observer) throw new CoreError(403, 'forbidden', 'The plan task is not bound.');
      session.taskTerminal = true; session.terminalTurnId = session.turnId;
      if (fixture) await session.planProcessHandle.stop();
      else if (!session.turnId && client !== 'claude') await session.planProcessHandle.stop();
      return { acknowledged: true };
    },
    async taskEnded(input) {
      if (!fixture) throw new CoreError(409, 'stop_unavailable', 'Only the native transport observes completion.');
      await sessions.get(input.nativeSessionId)?.onCompleted?.();
    },
    async send(input = {}) {
      const session = sessions.get(input?.nativeSessionId);
      if (session?.contextUpdating) return { submitted: false, deferred: true };
      if (!session?.child || session.child.exitCode != null || session.child.killed === true) return { submitted: false };
      const text = typeof input.text === 'string' ? input.text : '';
      try {
        if (client === 'codex') return await submitCodex(session, text);
        if (client === 'cursor') return await submitCursor(session, text);
        return await submitClaude(session, text);
      } catch {
        return { submitted: false, ambiguous: true };
      }
    },
    async observe() {
      return { activity: null, quota: null };
    },
    // What was asked and answered in a turn is kept on this machine, for the start that cannot reopen the conversation.
    // The name ONEM1ND gave its tool server in a session.
    serverName(nativeSessionId) {
      return sessions.get(nativeSessionId)?.permissionRequest?.nativeMcp?.name ?? null;
    },
    async remember(input) {
      const session = sessions.get(input?.nativeSessionId);
      if (!session) return;
      const messages = session.contextMessages ??= [];
      if (input.asked) {
        let at = messages.length;
        while (at > 0 && messages[at - 1].role === 'assistant') at -= 1;
        messages.splice(at, 0, { role: 'user', content: input.asked });
      }
      // Codex and Cursor name their messages as they stream; Claude Code's answer is added here.
      if (input.answered && client === 'claude') messages.push({ role: 'assistant', content: input.answered });
      while (messages.length > 1 && Buffer.byteLength(canonicalJson(messages)) > KEPT_MAX) messages.shift();
      await persistNativeContext(session);
    },
    async readContext(proof) {
      const session = sessions.get(proof.nativeSessionId);
      return session?.contextMeter ?? null;
    },
    async contextBusy(proof) {
      const session = sessions.get(proof.nativeSessionId);
      return Boolean(session?.turnId || session?.submission || session?.busy);
    },
    async reserveContext(proof) {
      const session = sessions.get(proof.nativeSessionId);
      if (!session || session.contextUpdating || session.turnId || session.submission || session.busy) return false;
      session.contextUpdating = true;
      return true;
    },
    async releaseContext(proof) { const session = sessions.get(proof.nativeSessionId); if (session) session.contextUpdating = false; },
    async checkpointContext(proof) {
      const session = sessions.get(proof.nativeSessionId);
      if (!session) throw new CoreError(409, 'context_unavailable', 'The native context is unavailable.');
      const threadId = session.contextThreadId ?? session.nativeSessionId;
      let history = null;
      if (client === 'codex' && session.rpc && proof.cached !== true) {
        const result = await session.rpc.call('thread/read', { threadId, includeTurns: true });
        if (result.result?.thread?.id !== threadId || Buffer.byteLength(canonicalJson(result.result.thread)) > 1048576) throw unavailable();
        history = result.result.thread;
      }
      return { client, threadId, history, messages: session.contextMessages ?? [] };
    },
    async resumePlanReview(input) {
      const session = sessions.get(input.nativeSessionId), checkpoint = input.conversation?.checkpoint;
      if (input.role !== 'reviewer' || session?.permissionRequest?.planActor?.role !== 'reviewer' || checkpoint?.client !== client
        || canonicalJson(checkpoint) !== canonicalJson(session.permissionRequest.retainedContext)
        || !Array.isArray(checkpoint.messages) || Buffer.byteLength(canonicalJson(checkpoint)) > PROMPT_MAX) return false;
      // The verified checkpoint was applied to the new native request, with new actor credentials and review-only authority.
      session.contextMessages = structuredClone(checkpoint.messages); return true;
    },
    async summarizeContext(input) {
      const session = sessions.get(input.nativeSessionId);
      if (!session || fixture || !['codex', 'cursor'].includes(client)) throw new CoreError(409, 'context_unavailable', 'This transport has no verified summary operation.');
      const messages = input.checkpoint?.history ?? input.checkpoint?.messages ?? [];
      const text = `Summarize this conversation in at most 8000 characters. Retain decisions, pending work and constraints. Return only the summary. Do not call tools.\n${canonicalJson(messages)}`;
      if (Buffer.byteLength(text) > PROMPT_MAX) throw new CoreError(409, 'context_unavailable', 'The native summary input exceeds its bound.');
      const threadId = await newContextThread(client, session, '');
      session.permissionRequest.contextOnlyThreads ??= new Set();
      session.permissionRequest.contextOnlyThreads.add(threadId);
      return nativeSummary(client, session, threadId, text);
    },
    async prepareContext(input) {
      const session = sessions.get(input.nativeSessionId);
      if (!session || fixture || !['codex', 'cursor'].includes(client) || session.turnId || session.submission || session.busy) throw new CoreError(409, 'context_unavailable', 'This transport cannot safely replace its current context.');
      session.contextReplacements ??= new Map();
      if (session.contextReplacements.has(input.requestId)) return session.contextReplacements.get(input.requestId);
      const bootstrap = input.summary === null ? input.bootstrap : `${input.bootstrap}\nConversation summary:\n${input.summary}`;
      const threadId = await newContextThread(client, session, bootstrap);
      const replacement = { acknowledged: true, generationId: randomUUID(), summary: input.summary, threadId, bootstrap,
        messages: input.summary ? [{ role: 'assistant', content: input.summary }] : [] };
      session.contextReplacements.set(input.requestId, replacement);
      return replacement;
    },
    async reconcileContext(input) {
      const replacement = sessions.get(input.nativeSessionId)?.contextReplacements?.get(input.requestId);
      return replacement ? { acknowledged: true, requestId: input.requestId, generationId: replacement.generationId,
        replacement, summary: replacement.summary, bootstrap: replacement.bootstrap } : null;
    },
    async commitContext(input) {
      const session = sessions.get(input.nativeSessionId), replacement = input.replacement;
      if (!session || session.contextReplacements?.get(input.requestId)?.threadId !== replacement?.threadId) return false;
      if (session.appliedContext === input.requestId) return true;
      session.contextThreadId = replacement.threadId;
      session.permissionRequest.contextNativeSessionId = replacement.threadId;
      session.contextBootstrap = replacement.bootstrap;
      session.contextMessages = replacement.messages;
      session.contextMeter = null;
      await persistNativeContext(session);
      session.appliedContext = input.requestId;
      return true;
    },
    async requestPermission(nativeRequest) {
      const choice = (nativeRequest?.options ?? []).find((option) => option === 'allow-once' || option === 'reject-once');
      if (!choice || nativeRequest?.always === true) throw new CoreError(422, 'always_unavailable', 'The native request has no exact once decision.');
      return { decision: choice, requestId: nativeRequest.id };
    },
    async permission(proof, input) {
      if (await this.confirm(proof) !== true) throw new CoreError(409, 'scope_unavailable', 'The native permission actor is no longer owned.');
      const session = sessions.get(proof.nativeSessionId);
      const response = await nativePermissionReply({ type: 'control_request', request_id: input.requestId, session_id: proof.nativeSessionId,
        request: { subtype: 'can_use_tool', tool_name: input.toolName, input: input.input } },
      { ...session.permissionRequest, nativeSessionId: proof.nativeSessionId, cwd: input.cwd });
      return { decision: response.response.response.behavior === 'allow' ? 'allow' : 'deny' };
    },
    async stop(session) {
      if (!session?.owned) return { acknowledged: false, code: 'stop_unavailable' };
      const { child, processHandle: handle } = children.get(session.pid) ?? {};
      for (const item of sessions.values()) if (item.pid === session.pid) item.stopping = true;
      if (!child) {
        if (!fixture) return { acknowledged: false, code: 'stop_unavailable' };
        options.signaled?.push(session.pid);
        releaseSession(sessions, session.pid);
        return { acknowledged: true, exitCode: 0 };
      }
      // An owned tree is ended whole and proved closed; otherwise only the child itself is ended.
      let exitCode;
      if (handle) {
        const stopped = (await handle.stop())?.acknowledged === true;
        const cleanup = stopped ? await handle.cleanup() : null;
        exitCode = stopped && cleanup?.closed === true && cleanup.identity === handle.identity ? child.exitCode ?? 0 : null;
      } else exitCode = await finishChild(child, true);
      if (exitCode !== null) {
        releaseSession(sessions, session.pid);
        children.delete(session.pid);
      }
      options.signaled?.push(session.pid);
      return { acknowledged: exitCode !== null, exitCode };
    },
    async interruptTurn(input) { return interruptTurn(input); },
    async close() {
      closed = true;
      if (fixture) for (const item of sessions.values()) releaseSession(sessions, item.pid);
      const stops = await Promise.allSettled([...children.keys()].map(pid => this.stop({ pid, owned: true })));
      await Promise.allSettled([...activityWrites]);
      if (stops.some(result => result.status === 'rejected' || !result.value.acknowledged)) {
        throw new CoreError(409, 'stop_unavailable', 'A native process did not confirm shutdown.');
      }
    },
    reopen() {
      if (children.size || sessions.size || activityWrites.size) throw unavailable();
      closed = false;
    },
  };
}

export function parseCodexLine(line) {
  return parseRpc(line, ['initialize', 'initialized', 'thread/start', 'turn/start', 'turn/steer', 'turn/interrupt']);
}

export function parseCursorLine(line) {
  const message = parseRpc(line, ['initialize', 'authenticate', 'session/new', 'session/prompt', 'session/cancel']);
  if (message.method === 'initialize' && message.params?.protocolVersion !== 1) throw new CoreError(422, 'protocol_error', 'The ACP version is not supported.');
  if (message.result?.outcome === 'allow-always') throw new CoreError(422, 'protocol_error', 'A standing allow is not accepted.');
  return message;
}

export function parseClaudeLine(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    throw new CoreError(422, 'protocol_error', 'The stream line is not JSON.');
  }
  if (message?.type === 'system' && message.subtype === 'init' && typeof message.session_id !== 'string') {
    throw new CoreError(422, 'protocol_error', 'The native initialization event has no session id.');
  }
  if (message?.permissionDecision === 'allow' && message.hookSpecificOutput == null) {
    throw new CoreError(422, 'protocol_error', 'The permission decision is not a hook result.');
  }
  return message;
}

// The account a launch runs on: an account of ONEM1ND's own list (its home folder), the default account (no home), or a saved API key
// (no home; the key's value, opened here for the one process that is started). An account ONEM1ND was signed out of is refused.
// A key is leased to the launch: `release` (once) lets its value out of the masking list when the program it went to has ended, or was never
// started (removing or replacing the saved key meanwhile does not unmask it).
async function launchAccount(context, client, account) {
  let release = null;
  const key = account ? await keyForLaunch(context.settingsOwner ?? context, client, account, { release: give => { release = give; } }) : null;
  if (key) return { home: null, key, release };
  await assertAccountUsable(context, client, account);
  return { home: await accountHome(context, client, account), key: null, release: null };
}

export async function enqueueStart(context, input) {
  await import('./runs.mjs').then(module => module.assertPlanLaunchAuthority(context, input.unitId));
  const unit = parseUnitId(input.unitId);
  const state = (await readUnitState(context, unit))?.bytes;
  if (!state || /^removed:\s*true\s*$/m.test(state.toString('utf8').split(/\r?\n\r?\n/, 1)[0])) throw new CoreError(404, 'unit_not_found', 'The unit does not exist.');
  const stored = stateRunsIn(state);
  let choice = null, offered = null;
  if (stored) {
    const reports = await import('./settings.mjs').then(module => module.connectedClients(context));
    choice = launchChoice({ runsIn: stored }, reports);
    if (!launchBoundary(reports.find(report => report.id === choice.client))) throw new CoreError(409, 'scope_unavailable', 'The selected client has no verified native boundary.');
    const report = reports.find(item => item.id === choice.client);
    offered = (choice.account ? report?.accounts?.find(item => item.id === choice.account) : report)?.models?.find(model => model.id === choice.model) ?? null;
  } else throw new CoreError(409, 'scope_unresolved', 'Choose Runs in before launching this agent.');
  // Under Auto the agent or the Overseer that gives the task may name its level; under Manual the stored level is the only one.
  const askedEffort = input.effort !== undefined && choice.effort === EFFORT_AUTO && offered?.efforts?.includes(input.effort) ? input.effort : undefined;
  if (input.client !== undefined && input.client !== choice.client || input.model !== undefined && input.model !== choice.model
    || input.effort !== undefined && input.effort !== choice.effort && askedEffort === undefined) throw new CoreError(422, 'unsupported_launch_choice', 'Use the stored Runs in choice.');
  const client = choice?.client ?? input.client;
  if (!STARTABLE.has(client)) throw new CoreError(503, 'client_unavailable', 'That client cannot start a session.');
  const id = input.approvalId ? uuidV8(['session-child', input.approvalId])
    : context.receipt ? uuidV8(['session-request', context.receipt.principalHash, context.receipt.key]) : randomUUID();
  const targetMachine = input.targetMachine ?? state.toString('utf8').match(/^machine:\s*(\S+)/m)?.[1] ?? context.paths.machine;
  const previous = await readJson(context, `user/relay/requests/${targetMachine}/${id}.json`);
  if (previous) return input.queueOnly === true ? { status: 202, request: previous, result: await latestResult(context, id), state: 'queued' } : consumeStart(context, id);
  if (hashBytes(state) !== input.stateRevision) throw new CoreError(409, 'unit_changed', 'The unit changed before launch.');
  if (!answersFor(await currentBeat(context), context.now())) throw new CoreError(409, 'machine_unavailable', 'The target machine is not answering.');
  const prompt = input.prompt ?? null;
  if (prompt != null && (typeof prompt !== 'string' || Buffer.byteLength(prompt) > PROMPT_MAX)) {
    throw new CoreError(413, 'message_too_large', 'The start prompt is too large.');
  }
  const role = state.toString('utf8').match(/^role:\s*(\S+)/m)?.[1];
  if (input.runMode !== undefined && !['task', 'chat'].includes(input.runMode)) throw new CoreError(422, 'invalid_body', 'The run mode is not valid.');
  const runMode = input.runMode ?? (role === 'executor' ? 'task' : 'chat');
  const taskId = input.taskId ?? null;
  let task = null;
  if (taskId !== null) {
    parseTaskId(taskId);
    task = await loadTask(context, taskId);
    if (task.toId !== unit.id) throw new CoreError(422, 'invalid_binding', 'The task belongs to another unit.');
  }
  if (runMode === 'task' && taskId === null && !prompt?.trim()) throw new CoreError(422, 'task_required', 'A task or task prompt is required.');
  const adapter = adapterFor(context, client);
  if (!adapter.capabilities.create) throw new CoreError(503, 'client_unavailable', 'The native client is not available.');
  // The level this session runs with: Manual's own, or under Auto the one the task giver set, else the everyday level.
  const { effort, effortMode } = launchEffort(choice, offered, askedEffort ?? task?.effort ?? null);
  if (effortMode === 'auto') choice = Object.freeze({ ...choice, effort });
  const text = state.toString('utf8'), headers = text.split(/\r?\n\r?\n/, 1)[0];
  let instructions = null;
  try { instructions = JSON.parse(headers.match(/^instructions:\s*(.+)$/m)?.[1] ?? 'null'); } catch { instructions = null; }
  const folders = foldersOf(stateHeader(state, 'folders'));
  const setup = sessionSetup({ runsIn: choice, effort, effortMode, role, roleName: headers.match(/^role-name:\s*(.+)$/m)?.[1]?.trim() ?? null,
    instructions: typeof instructions === 'string' ? instructions : null,
    worksIn: { clusterId: headers.match(/^cluster-id:\s*(\S+)/m)?.[1] ?? null, project: unit.scope.kind === 'project' ? unit.scope.name : null, ...(folders.length ? { folders } : {}) } });
  // The part of the conversation this start belongs to, and the record of a change of provider, model or effort that opened it.
  const part = await startPart(context, unit.id, input);
  const changed = input.changedFrom && typeof input.changedFrom === 'object' && !Array.isArray(input.changedFrom) && typeof input.openedBy === 'string'
    ? { changedFrom: { client: input.changedFrom.client ?? null, model: input.changedFrom.model ?? null, effort: input.changedFrom.effort ?? null }, openedBy: input.openedBy } : null;
  const request = {
    format: 'hivem1nd-session-request-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    id,
    unitId: unit.id,
    targetMachine,
    requestedBy: context.principal?.unitId ?? 'root:master',
    sourceMachine: context.paths.machine,
    client,
    model: choice.model,
    runsIn: choice,
    effort: choice.effort,
    effortMode,
    setup,
    // Every agent continues its earlier conversation (D11) unless its state says fresh. The Overseer keeps its own choice.
    fresh: role === 'overseer' ? !/^fresh:\s*false\s*$/m.test(state.toString('utf8').split(/\r?\n\r?\n/, 1)[0])
      : /^fresh:\s*true\s*$/m.test(state.toString('utf8').split(/\r?\n\r?\n/, 1)[0]),
    leadId: input.leadId ?? null,
    job: input.job ?? null,
    ...(folders.length ? { folders } : {}),
    ...(typeof input.before === 'string' && input.before ? { partBefore: input.before } : {}),
    ...(part ? { partChat: part.chatId, partId: part.partId, partContext: part.partContext } : {}),
    ...(changed ?? {}),
    prompt,
    runMode,
    taskId,
    launchKind: 'cli',
    approvalId: input.approvalId ?? null,
    stateRevision: input.stateRevision,
    createdAt: new Date(context.now()).toISOString(),
    expiresAt: new Date(context.now() + LIFETIME_MS).toISOString(),
  };
  await writeJson(context, `user/relay/requests/${request.targetMachine}/${id}.json`, request);
  if (request.targetMachine !== context.paths.machine) return { status: 202, request, state: 'queued' };
  if (input.queueOnly === true) {
    await writeJournal(context, { requestId: id, unitId: unit.id, client, phase: 'prepared', pid: null, sessionId: null, createAttempted: false, at: stamp(context) });
    return { status: 202, request, state: 'queued' };
  }
  return consumeStart(context, id);
}

// The part of its chat a start belongs to. A chat that never had a Start over has one implicit part and starts as it always did,
// unless a change of provider, model or effort asks for the transcript; one that has parts starts in the part it is in.
async function startPart(context, unitId, input) {
  const { directChatId } = await import('./chats.mjs');
  const chatId = isUuid(input.chatId) ? input.chatId : directChatId(unitId);
  const bytes = await readBytes(context.store, absolute(context, `user/relay/chats/${chatId}/chat.md`));
  if (!bytes) return null;
  const parts = partsOfBytes(bytes, chatId);
  const partContext = input.partContext === 'transcript' ? 'transcript' : 'earlier';
  if (!parts.stored && partContext !== 'transcript') return null;
  return { chatId, partId: parts.current, partContext };
}

// The folders of a unit's state, a JSON array of absolute paths.
export function foldersOf(raw) {
  try {
    const value = JSON.parse(raw ?? '[]');
    return Array.isArray(value) && value.every((folder) => typeof folder === 'string' && folder) ? value : [];
  } catch { return []; }
}

export async function consumeStart(context, requestId) {
  context.store.sessionLaunches ??= new Map();
  if (context.store.sessionLaunches.has(requestId)) return context.store.sessionLaunches.get(requestId);
  const work = Promise.resolve().then(async () => {
    const request = await readJson(context, await findRequest(context, requestId));
    if (!request) throw new CoreError(404, 'request_not_found', 'The start request does not exist.');
    if (request.targetMachine !== context.paths.machine) return { status: 202, request, state: 'queued' };
    try {
      return await withLocks(context.store, [`launch:${request.unitId}`, `request:${requestId}`], () => launch(context, request));
    } catch (error) {
      if (durableFileFailure(error)) throw error;
      if (error instanceof CoreError && error.code !== 'injected_crash') {
        await writeResult(context, request, 'failed', null, failureOf(error));
        const journal = await journalFor(context, requestId);
        if (journal && journal.createAttempted !== true) await writeJournal(context, { ...journal, phase: 'failed' });
      }
      throw error;
    }
  }).finally(() => { context.store.sessionLaunches.delete(requestId); context.store.waitingStarts?.delete(requestId); });
  context.store.sessionLaunches.set(requestId, work);
  return work;
}

// Settles what an earlier run of the service left of its starts, and launches nothing: a start that was never tried fails,
// which its conversation says, and one whose program may have been created cannot be proved.
export async function recoverStarts(context, left = null) {
  const journals = left ?? await listJournals(context);
  const results = [];
  for (const journal of journals) {
    if (journal.phase === 'prepared' && journal.createAttempted !== true) {
      const canceled = await readJson(context, `user/relay/request-cancellations/${journal.requestId}.json`);
      await writeJournal(context, { ...journal, phase: 'failed' });
      results.push(await writeResult(context, { id: journal.requestId }, canceled ? 'canceled' : 'failed', null,
        canceled ? null : { code: 'service_restarted', message: 'ONEM1ND closed before this agent started.' }));
      continue;
    }
    if (journal.phase === 'registered' && (journal.client !== 'lyra' || ownsSessionExecution(context, journal))) {
      results.push({ requestId: journal.requestId, state: 'started', sessionId: journal.sessionId, recovered: true });
      continue;
    }
    if (journal.phase === 'failed' || journal.phase === 'stopped') {
      results.push({ requestId: journal.requestId, state: journal.phase, recovered: true });
      continue;
    }
    await writeJournal(context, { ...journal, phase: 'ambiguous', error: 'launch_ambiguous' });
    const failed = await writeResult(context, { ...journal, id: journal.requestId }, 'failed', null, { code: 'launch_ambiguous', message: 'The launch could not be proved.' });
    results.push(failed);
  }
  return results;
}

export async function registerNative(context, input) {
  const sessionId = uuidV8(['session', context.paths.machine, input.client, input.nativeSessionId, input.unitId]);
  const registration = {
    kind: 'registration',
    registrationId: randomUUID(),
    instanceId: `service-${context.paths.machine}`,
    sessionId,
    unit: parseUnitId(input.unitId).unit,
    unitId: input.unitId,
    scopeId: parseUnitId(input.unitId).scope.id,
    nativeSessionId: input.nativeSessionId,
    client: input.client,
    machine: context.paths.machine,
    registeredAt: new Date(context.now()).toISOString(),
    activity: 'idle',
    activityObservedAt: new Date(context.now()).toISOString(),
    quota: null,
    quotaObservedAt: null,
    runMode: input.runMode ?? 'chat',
    taskId: input.taskId ?? null,
    launchKind: input.launchKind ?? 'manual-app',
    // The account the session runs on; the unit is the same unit on any account. Null is the client's default account.
    account: input.account ?? null,
    // How the session started (B21b): who answers, with which effort, preset, instructions and place. It never changes.
    ...(input.setup ? { setup: input.setup } : {}),
    // What a change of provider, model or effort replaced, and the message that opened this session after it.
    ...(input.changedFrom ? { changedFrom: input.changedFrom } : {}),
    ...(typeof input.openedBy === 'string' ? { openedBy: input.openedBy } : {}),
  };
  assertNoSecret(canonicalJson(registration));
  const relay = await createRelayWakePersistence({ mindPath: context.paths.mind, hostname: registration.machine, localDirectory: context.paths.localDirectory, aclRunner: context.store?.aclRunner });
  await relay.withRegistrationLock(registration, () => writeJson(context, `user/relay/sessions/${registration.registrationId}.json`, registration));
  return registration;
}

export function projectSessionRequest(value) {
  const request = value?.request ?? value ?? {};
  const result = value?.result ?? null;
  let state = result?.state ?? value?.state ?? 'queued';
  let error = result?.error ?? null;
  const expiresAt = request.expiresAt ?? null;
  if (value?.consumed !== true && (!result || !TERMINAL.has(result.state)) && value?.now != null && expiresAt && Date.parse(expiresAt) <= value.now) {
    state = 'expired';
    error = error ?? { code: 'approval_expired', message: 'The start request expired.' };
  }
  return {
    requestId: request.id ?? request.requestId ?? null,
    unitId: request.unitId ?? null,
    machine: result?.machine ?? request.targetMachine ?? request.machine ?? null,
    state,
    sessionId: result?.sessionId ?? null,
    error,
    expiresAt,
    client: request.client ?? null,
    runMode: request.runMode ?? 'task',
    taskId: request.taskId ?? null,
    launchKind: request.launchKind ?? 'cli',
  };
}

export async function stopSession(context, sessionId, input = {}) {
  const plan = await import('./runs.mjs').then(module => module.planBindingForSession(context, sessionId));
  if (plan) return import('./runs.mjs').then(module => module.stopPlanSession(context, plan, input));
  return withLocks(context.store, [`stop:${sessionId}`], () => stopOwnedSession(context, sessionId, input));
}

// Stops what the agent is doing now. The session, its chat and its task stay; only the running turn ends.
export async function stopSessionStep(context, sessionId) {
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Only the desktop may stop a step.');
  const plan = await import('./runs.mjs').then(module => module.planBindingForSession(context, sessionId));
  if (plan) throw new CoreError(422, 'invalid_binding', 'Stop a plan step through its plan control.');
  return withLocks(context.store, [`stop-step:${sessionId}`], async () => {
    const registration = await registrationFor(context, sessionId);
    if (!registration) throw new CoreError(404, 'session_not_found', 'The session does not exist.');
    if (registration.machine !== context.paths.machine) throw new CoreError(409, 'remote_session', 'The session belongs to another machine.');
    const journal = (await listJournals(context)).find(item => item.sessionId === sessionId && item.phase === 'registered');
    if (!ownsSessionExecution(context, journal)) throw new CoreError(409, 'stop_unavailable', 'The session is not an owned native process.');
    const adapter = adapterFor(context, journal.client);
    if (typeof adapter.interruptTurn !== 'function') throw new CoreError(409, 'stop_unavailable', 'The native client cannot stop a step.');
    const result = await adapter.interruptTurn({ nativeSessionId: journal.nativeSessionId, unitId: journal.unitId });
    if (result?.acknowledged !== true) throw new CoreError(409, 'stop_unavailable', 'The native client did not confirm that the step stopped.');
    return { sessionId, acknowledged: true, idle: result.idle === true };
  });
}

// Applying a reviewed configuration never grants ownership of an app process.
// Active CLI work needs an adapter-supported reload or an explicit close first.
export async function reloadReviewedClient(context, { client, target, previewId, checkOnly = false }) {
  const journals = (await listJournals(context)).filter(item => item.client === client && !['failed', 'stopped'].includes(item.phase)
    && ownsSessionExecution(context, item));
  const adapter = context.adapters?.[client];
  if (journals.length && typeof adapter?.reload !== 'function') throw new CoreError(409, 'client_reload_required', 'Close the running ONEM1ND sessions, then apply the reviewed changes.');
  if (checkOnly || !journals.length) return;
  const result = await adapter.reload({ owned: true, target, previewId, sessions: journals.map(({ pid, sessionId }) => ({ pid, sessionId })) });
  if (result?.acknowledged !== true) throw new CoreError(409, 'client_reload_required', 'The owned client did not confirm its reload; close its ONEM1ND sessions and retry.');
}

async function stopOwnedSession(context, sessionId, input) {
  if (input?.confirmed !== true) throw new CoreError(422, 'invalid_body', 'Stopping a session needs confirmation.');
  const statusDirectory = `user/relay/session-status/${sessionId}`;
  const names = await listDurableDirectory(absolute(context, statusDirectory));
  for (const name of names.filter((name) => name.endsWith('.json'))) {
    const status = await readJson(context, `${statusDirectory}/${name}`);
    if (status?.sessionId === sessionId && status.state === 'stopped' && status.reason === 'native-acknowledged'
      && status.machine === context.paths.machine) return { sessionId, state: 'stopped', acknowledged: true };
  }
  const registration = await registrationFor(context, sessionId);
  if (registration?.machine && registration.machine !== context.paths.machine) {
    throw new CoreError(409, 'remote_session', 'The session belongs to another machine.');
  }
  const journal = (await listJournals(context)).find((item) => item.sessionId === sessionId);
  if (!ownsSessionExecution(context, journal)) {
    throw new CoreError(409, 'stop_unavailable', 'The session is not an owned native process.');
  }
  const adapter = adapterFor(context, journal.client);
  const native = await adapter.checkpointContext?.({ ...registration, cached: true });
  if (native) {
    const file = path.join(context.paths.localDirectory, 'contexts', sessionId, 'native.json');
    const before = await readBytes(context.store, file);
    await commitTransaction(context.store, { id: randomUUID(), entries: [{ resource: file, recordPath: file, private: true,
      beforeRevision: revisionOf(before), afterBytes: jsonBytes(maskSavedKeysDeep(native)) }], events: [] });
  }
  if (adapter.capabilities?.stop !== true || typeof adapter.stop !== 'function') throw new CoreError(409, 'stop_unavailable', 'The native client cannot stop this session.');
  // Of the ports on this computer the agent named, those listening just before the stop: the ones that are not after it went with the session (E:12.1, board 10-2).
  const ports = await import('./served-ports.mjs');
  const named = ports.mentionedPorts(context, journal.unitId);
  const listening = named.length ? await (context.listeningPorts ?? ports.listeningNow)(named).catch(() => []) : [];
  const stopped = await adapter.stop({ owned: true, pid: journal.pid, executionId: journal.executionId, sessionId });
  if (stopped.acknowledged !== true) throw new CoreError(409, 'stop_unavailable', 'The native process did not acknowledge the stop.');
  const served = listening.length ? await ports.stoppedListening(listening, { now: context.listeningPorts ?? ports.listeningNow }).catch(() => []) : [];
  ports.forgetLoopbackMention(context, journal.unitId);
  const status = {
    format: 'hivem1nd-session-status-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    sessionId,
    state: 'stopped',
    machine: context.paths.machine,
    at: new Date(context.now()).toISOString(),
    reason: 'native-acknowledged',
    ...(served.length ? { servedPorts: served } : {}),
  };
  const relative = `${statusDirectory}/${randomUUID()}.json`;
  await commitTransaction(context.store, { id: randomUUID(), entries: [
    { resource: relative, recordPath: absolute(context, relative), beforeRevision: null, afterBytes: jsonBytes(status) },
    ...(input.onAcknowledged ? await input.onAcknowledged(status) : []),
  ], events: [] });
  context.ownedPids.delete(journal.pid);
  if (journal.executionId) (context.ownedExecutions ?? context.store.ownedExecutions)?.delete(journal.executionId);
  await writeJournal(context, { ...journal, phase: 'stopped', at: stamp(context) });
  turnOver(context, sessionId);
  // The hidden browser of the session ends with it, and with it the page an agent served (board 10-2).
  import('./browser-tools.mjs').then(module => module.closeSessionBrowser(context, sessionId)).catch(() => {});
  await endTurnNow(context, sessionId);
  // What its first turn said and never became a reply is posted now; nothing of this session waits for a later one.
  context.store.turnedSessions?.delete(sessionId);
  if (journal.unitId) {
    if (heldAnswer(context, journal.unitId)?.sessionId === sessionId) await releaseHeld(context, journal.unitId);
    forgetTurns(context, journal.unitId);
    releaseChangeHeld(context, journal.unitId).catch(() => {});
  }
  await import('./approvals.mjs').then(module => module.cancelSessionApprovals(context, sessionId)).catch(() => {});
  context.store.checkoutCache?.delete(sessionId);
  context.credentials?.revokeSession?.(sessionId);
  if (context.watch && journal.unitId) {
    const { clearUnit } = await import('./watch.mjs');
    clearUnit(context.watch, journal.unitId);
  }
  if (context.bus) publishDomainEvents(context, [{ name: 'session.changed', unitId: journal.unitId, data: { session: await readDetail(context, 'sessions', sessionId) } },
    { name: 'unit.changed', unitId: journal.unitId, data: { unit: await readDetail(context, 'units', journal.unitId) } }]);
  return { sessionId, state: 'stopping', acknowledged: true };
}

export async function completeSessionTask(context, sessionId, input) {
  const plan = await import('./runs.mjs').then(module => module.planBindingForSession(context, sessionId));
  if (plan) throw new CoreError(422, 'invalid_binding', 'Report this plan task explicitly through plan_report.');
  const registration = await registrationFor(context, sessionId);
  if (!registration || sessionId !== context.principal?.sessionId || registration.unitId !== context.principal?.unitId || registration.runMode !== 'task'
    || registration.launchKind !== 'cli' || !['delivered', 'failed'].includes(input?.outcome)) {
    throw new CoreError(422, 'invalid_binding', 'The completion must belong to the assigned task session.');
  }
  if (input.taskId !== undefined && input.taskId !== registration.taskId) throw new CoreError(422, 'invalid_binding', 'The task does not match this session.');
  if (registration.taskId) {
    const task = await loadTask(context, registration.taskId);
    if (task.toId !== registration.unitId || input.outcome === 'delivered' && !['review', 'done', 'closed'].includes(task.status)) {
      throw new CoreError(409, 'task_not_terminal', 'The assigned task has not been delivered or closed.');
    }
  }
  const adapter = adapterFor(context, registration.client);
  if (await adapter.confirm?.(registration) !== true) throw new CoreError(409, 'stop_unavailable', 'The native completion cannot be verified.');
  if (typeof adapter.completeTask !== 'function') throw new CoreError(409, 'stop_unavailable', 'The native client cannot observe task completion.');
  const journal = (await listJournals(context)).find((item) => item.sessionId === sessionId);
  if (!ownsSessionExecution(context, journal)) throw new CoreError(409, 'stop_unavailable', 'The native task is not owned by this service.');
  await writeJournal(context, { ...journal, taskCompletion: { taskId: registration.taskId, outcome: input.outcome, at: stamp(context) } });
  const result = await adapter.completeTask(registration);
  if (result?.acknowledged !== true) throw new CoreError(409, 'stop_unavailable', 'The native completion was not acknowledged.');
  return { sessionId, taskId: registration.taskId, state: 'awaiting-native-completion' };
}

export async function assertChatSession(context, sessionId) {
  const registration = await registrationFor(context, sessionId);
  const adapter = registration && context.adapters?.[registration.client];
  if (!registration || registration.unitId !== context.principal?.unitId || registration.runMode !== 'chat'
    || registration.machine !== context.paths.machine || await adapter?.confirm?.(registration) !== true) {
    throw new CoreError(403, 'invalid_binding', 'Only a bound, connected chat session may request another CLI.');
  }
  return registration;
}

export async function cancelStart(context, requestId) {
  const request = await readJson(context, await findRequest(context, requestId));
  if (!request) throw new CoreError(404, 'request_not_found', 'The start request does not exist.');
  const marker = `user/relay/request-cancellations/${requestId}.json`;
  await withLocks(context.store, [`cancel:${requestId}`], async () => {
    if (!await readJson(context, marker)) await writeJson(context, marker, { requestId, at: stamp(context) });
  });
  if (request.targetMachine !== context.paths.machine) return { status: 202, requestId, state: 'canceling' };
  return withLocks(context.store, [`launch:${request.unitId}`, `request:${requestId}`], async () => {
    await cancelOwnedStart(context, request);
    return { status: 200, requestId, state: 'canceled' };
  });
}

async function cancelOwnedStart(context, request) {
  const journal = await journalFor(context, request.id);
  if ((journal?.pid || journal?.executionId) && journal.phase !== 'stopped') {
    if (journal.sessionId) await stopSession(context, journal.sessionId, { confirmed: true });
    else {
      if (!ownsSessionExecution(context, journal)) throw new CoreError(409, 'stop_unavailable', 'The uncertain launch cannot be stopped safely.');
      const stopped = await adapterFor(context, journal.client).stop({ owned: true, pid: journal.pid, executionId: journal.executionId });
      if (stopped?.acknowledged !== true) throw new CoreError(409, 'stop_unavailable', 'The uncertain launch cannot be stopped safely.');
      context.ownedPids.delete(journal.pid);
      if (journal.executionId) (context.ownedExecutions ?? context.store.ownedExecutions)?.delete(journal.executionId);
      await writeJournal(context, { ...journal, phase: 'stopped', at: stamp(context) });
    }
  } else if (journal?.createAttempted && !['failed', 'stopped'].includes(journal.phase)) {
    throw new CoreError(409, 'stop_unavailable', 'The uncertain launch cannot be stopped safely.');
  }
  return writeResult(context, request, 'canceled', journal?.sessionId ?? null, null);
}

async function registrationFor(context, sessionId) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'sessions');
  const names = (await listDurableDirectory(directory)).filter((name) => name.endsWith('.json'));
  const records = [];
  for (const name of names) {
    const record = await readJson(context, `user/relay/sessions/${name}`);
    if (record?.sessionId === sessionId) records.push(record);
  }
  const latest = records.sort((left, right) => String(right.registeredAt ?? '').localeCompare(String(left.registeredAt ?? '')))[0];
  if (!latest) return null;
  const cli = records.find((record) => record.launchKind === 'cli' && ['unitId', 'client', 'machine', 'nativeSessionId'].every((key) => record[key] === latest[key]));
  return cli ? { ...latest, launchKind: 'cli', runMode: cli.runMode, taskId: cli.taskId } : latest;
}

export async function contextSession(context, sessionId) {
  const registration = await registrationFor(context, sessionId);
  if (!registration) throw new CoreError(404, 'session_not_found', 'The session does not exist.');
  if (registration.machine !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Renew context on its immutable owner.');
  const journal = (await listJournals(context)).find(item => item.sessionId === sessionId && item.phase === 'registered');
  const adapter = adapterFor(context, registration.client);
  if (!ownsSessionExecution(context, journal) || await adapter.confirm(registration) !== true) throw new CoreError(409, 'context_unavailable', 'The native context is not owned and live.');
  return { registration, adapter };
}

// Read-only facts for the checkout read: the registration and whether this service still owns the live native process.
export async function sessionOwnership(context, sessionId) {
  const registration = await registrationFor(context, sessionId);
  if (!registration) return null;
  let live = false;
  if (registration.machine === context.paths.machine) {
    const journal = (await listJournals(context)).find(item => item.sessionId === sessionId && item.phase === 'registered');
    live = ownsSessionExecution(context, journal) && await Promise.resolve(context.adapters?.[registration.client]?.confirm?.(registration)).catch(() => false) === true;
  }
  return { registration, live };
}

export function sanitizeSessionTranscript(value) {
  if (Array.isArray(value)) return value.map(sanitizeSessionTranscript);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/^(?:id|pid|threadId|sessionId|nativeSessionId|executionId|toolCallId|request_id|session_id|environment|env|endpoint|pipe|token|credential|secret|password|authorization)$/i.test(key))
    .map(([key, child]) => [key, sanitizeSessionTranscript(child)]));
  return typeof value === 'string' ? maskSavedKeys(value).replace(/\b(?:Bearer|Bootstrap)\s+\S+/gi, '[redacted]')
    .replace(/((?:token|password|secret|api[_-]?key|session|home)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,}\n]+)/gi, '$1[redacted]') : value;
}

// Each turn of an owned session folds into its process (B21b): the messages of the turn are gathered as they are observed and,
// on the native end of turn, the fold is kept with the effort the session runs with. Only the fold is written.
async function collectTurn(context, sessionId, value) {
  context.store.turnCollector ??= turnCollector();
  const first = opensWork(value) && !context.store.turnCollector.pending(sessionId).some(entry => opensWork(entry.value));
  const entries = context.store.turnCollector.add(sessionId, stamp(context), value);
  if (entries) { turnOver(context, sessionId); await endTurnNow(context, sessionId); }
  else await turnHeard(context, sessionId, { opens: opensWork(value) });
  if (!entries) {
    if (first && !endsTurn(value)) await noteSessionState(context, sessionId, { activity: 'busy', failure: null, quota: null }).catch(() => {});
    await noteTurnNow(context, sessionId, value);
    return;
  }
  const turned = context.store.turnedSessions ??= new Set();
  const opening = !turned.has(sessionId);
  turned.add(sessionId);
  const registration = await registrationFor(context, sessionId);
  const turn = sanitizeSessionTranscript(foldTurn(entries, { effort: registration?.setup?.effort ?? null, effortMode: registration?.setup?.effortMode ?? null }));
  await recordSessionActivity(context, sessionId, 'turns', turn);
  // Claude Code takes its first instruction as a turn of its own; the first turn of a session is that one.
  const starting = opening && registration?.client === 'claude';
  const waiting = await answerTurn(context, registration, entries, turn, { starting });
  // A member whose turn it was in a room answered or stayed silent: the round moves to the next member (B21d).
  if (registration?.unitId && !waiting) await roundMoves(context, registration.unitId);
  // The turn is over: what was held for a change of Runs in or folders goes on (R1).
  if (registration?.unitId) releaseChangeHeld(context, registration.unitId).catch(() => {});
}

const roundMoves = (context, unitId) => import('./rooms.mjs').then(module => module.roomTurnEnded({ ...context, receipt: null }, unitId)).catch(() => {});

async function postAnswer(context, unitId, chatId, body) {
  const { postAgentAnswer } = await import('./chats.mjs');
  await postAgentAnswer(context, { chatId, unitId, body })
    .catch(error => { process.stderr.write(`ONEM1ND: the answer of ${unitId} was not posted: ${error?.code ?? 'error'} ${error?.message ?? ''}\n`); });
}

// Held words become the reply: posted once, and the message they answer stops waiting.
async function releaseHeld(context, unitId) {
  const held = heldAnswer(context, unitId);
  if (!held) return;
  dropHeld(context, unitId);
  settleAsked(context, unitId, held.chatId);
  await postAnswer(context, unitId, held.chatId, held.body);
  await roundMoves(context, unitId);
}

// The words of a first turn wait while another turn is still to come: the agent has not yet been handed the message, or was
// handed it a moment ago and its turn is about to open. When neither holds and the session is idle, they are the reply.
function watchHeld(context, registration) {
  const { foldMs = 5000, waitMs = 120000 } = context.heldAnswer ?? {};
  const held = heldAnswer(context, registration.unitId), since = Date.now();
  const look = () => setTimeout(() => {
    if (heldAnswer(context, registration.unitId) !== held) return;
    // A turn under way ends by itself and settles them.
    if (context.store.turnCollector?.pending(registration.sessionId).length) return;
    const handed = handedAt(context, registration.unitId);
    if (handed === null ? Date.now() - since < waitMs : context.now() - handed < foldMs) return look();
    releaseHeld(context, registration.unitId).catch(() => {});
  }, foldMs).unref?.();
  look();
}

// The end of a turn (D1): the session is idle, a failure keeps its cause, and what the program wrote is posted in the chat
// that asked, unless the agent already answered there with its own tool. True says the message still waits for its turn.
async function answerTurn(context, registration, entries, turn, { starting = false } = {}) {
  if (!registration?.unitId) return;
  // A card of this turn that nobody answered has nothing left to allow. The end of another thread of Codex, as the one
  // that summarizes, leaves them.
  const thread = entries.at(-1)?.value?.method === 'turn/completed' ? entries.at(-1).value.params?.threadId : null;
  if (!thread || !registration.nativeSessionId || thread === registration.nativeSessionId) {
    await import('./approvals.mjs').then(module => module.cancelSessionApprovals(context, registration.sessionId, { actions: ['file.write'] })).catch(() => {});
  }
  const failure = turn.stopped ? null : turnFailure(entries);
  const at = stamp(context);
  await noteSessionState(context, registration.sessionId, {
    activity: 'idle',
    failure: failure ? { code: failure.code, text: failure.text, at, version: null } : null,
    quota: failure?.code === 'usage_limit' ? { exhausted: true, remaining: 0, resetAt: failure.resetAt } : null,
  }).catch(error => { process.stderr.write(`ONEM1ND: the state of ${registration.unitId} was not kept: ${error?.code ?? 'error'}\n`); });
  const started = Date.parse(entries.find(entry => opensWork(entry.value))?.at ?? entries[0]?.at ?? '');
  const broken = Boolean(failure || turn.failed || turn.stopped);
  const server = context.adapters?.[registration.client]?.serverName?.(registration.nativeSessionId) ?? null;
  const held = heldAnswer(context, registration.unitId);
  const chat = takeChatTurn(context, registration.unitId, started, { unseen: starting && !broken && !readMessages(entries, server) });
  const body = turnText(entries);
  await context.adapters?.[registration.client]?.remember?.({ nativeSessionId: registration.nativeSessionId, asked: chat?.asked ?? null, answered: chat?.reply ?? body })
    ?.catch(error => { process.stderr.write(`ONEM1ND: the conversation of ${registration.unitId} was not kept: ${error?.code ?? 'error'}\n`); });
  if (chat?.waiting) {
    if (body) {
      holdAnswer(context, registration.unitId, { chatId: chat.chatId, body, sessionId: registration.sessionId });
      watchHeld(context, registration);
    }
    return true;
  }
  // A later turn answers in place of the held words; one that says nothing leaves them as the reply.
  if (held && !chat?.answered && (broken || !body)) await releaseHeld(context, registration.unitId);
  else if (held) dropHeld(context, registration.unitId);
  if (!chat || chat.answered || broken || !body) { takeParts(context, registration.unitId); return false; }
  await postAnswer(context, registration.unitId, chat.chatId, body);
  return false;
}

// A program that ended while a turn was open failed: its session says why.
async function endedInTurn(context, registration, session) {
  turnOver(context, registration.sessionId);
  await endTurnNow(context, registration.sessionId);
  const open = session.claudeTurnOpen || session.turnId || context.store.turnCollector?.pending(registration.sessionId).some(entry => opensWork(entry.value));
  if (session.stopping || !open) return;
  const words = session.errorTail?.() ?? '';
  const code = causeOf(words) ?? 'client_exited';
  await noteSessionState(context, registration.sessionId, { activity: 'idle', failure: { code, text: nativeText(words), at: stamp(context), version: session.programVersion ?? null },
    quota: code === 'usage_limit' ? { exhausted: true, remaining: 0, resetAt: null } : null });
}

// What the stream of the program says about its session, kept on its registration where every list and card reads it.
async function noteSessionState(context, sessionId, patch) {
  const registration = await registrationFor(context, sessionId);
  if (!registration?.registrationId || registration.machine !== context.paths.machine) return;
  const relative = `user/relay/sessions/${registration.registrationId}.json`;
  const relay = await createRelayWakePersistence({ mindPath: context.paths.mind, hostname: registration.machine, localDirectory: context.paths.localDirectory, aclRunner: context.store?.aclRunner });
  const at = stamp(context);
  const changed = await relay.withRegistrationLock(registration, async () => {
    const before = await readBytes(context.store, absolute(context, relative));
    if (!before) return false;
    const next = { ...JSON.parse(before.toString('utf8')), activity: patch.activity, activityObservedAt: at, failure: patch.failure, quietSince: null,
      quota: patch.quota ? { ...patch.quota, observedAt: at } : null, quotaObservedAt: patch.quota ? at : null };
    await commitTransaction(context.store, { id: randomUUID(), entries: [{ resource: relative, recordPath: absolute(context, relative),
      beforeRevision: revisionOf(before), afterBytes: jsonBytes(next) }], events: [] });
    return true;
  });
  if (changed && context.bus) publishDomainEvents(context, [{ name: 'session.changed', unitId: registration.unitId, data: { session: await readDetail(context, 'sessions', sessionId) } },
    { name: 'unit.changed', unitId: registration.unitId, data: { unit: await readDetail(context, 'units', registration.unitId) } }]);
}

// Where the turn stands (thinking, running a command, writing the reply; board 4-03c, 4-03d) lives in memory for the live state. Only the
// command that runs is kept in the local folder, for the recovery pass (board 11-4). What changed is told to the app at most once in 800 ms.
const TURN_NOW_TELL_MS = 800;
async function noteTurnNow(context, sessionId, value) {
  try {
    const tracker = context.store.turnPhases ??= turnPhases();
    const now = tracker.see(sessionId, value);
    if (!now) return;
    const kept = context.store.turnNowKept ??= new Map();
    if ((kept.get(sessionId) ?? null) !== now.command) {
      kept.set(sessionId, now.command);
      await keepRunning(context, sessionId, now.command, stamp(context));
    }
    tellTurnNow(context, sessionId);
  } catch (error) { process.stderr.write(`ONEM1ND: the state of a turn was not noted: ${error?.code ?? 'error'}
`); }
}

async function endTurnNow(context, sessionId) {
  try {
    const had = context.store.turnPhases?.clear(sessionId);
    const command = context.store.turnNowKept?.get(sessionId) ?? null;
    context.store.turnNowKept?.delete(sessionId);
    if (command) await keepRunning(context, sessionId, null, null);
    if (had) noteProjectionChange(context.store);
  } catch { /* the next turn notes its own state */ }
}

function tellTurnNow(context, sessionId) {
  const told = context.store.turnNowTold ??= new Map();
  const entry = told.get(sessionId) ?? { at: 0, timer: null };
  told.set(sessionId, entry);
  const send = () => {
    entry.timer = null; entry.at = Date.now();
    noteProjectionChange(context.store);
    registrationFor(context, sessionId).then(async registration => {
      if (!registration?.unitId || !context.bus) return;
      publishDomainEvents(context, [{ name: 'unit.changed', unitId: registration.unitId, data: { unit: await readDetail(context, 'units', registration.unitId) } }]);
    }).catch(() => {});
  };
  const wait = TURN_NOW_TELL_MS - (Date.now() - entry.at);
  if (wait <= 0) send();
  else if (!entry.timer) { entry.timer = setTimeout(send, wait); entry.timer.unref?.(); }
}

// Since when the turn of a session has said nothing (the watchdog), or that it is no longer quiet.
export async function noteQuiet(context, sessionId, since) {
  const registration = await registrationFor(context, sessionId);
  if (!registration?.registrationId || registration.machine !== context.paths.machine) return;
  const relative = `user/relay/sessions/${registration.registrationId}.json`;
  const relay = await createRelayWakePersistence({ mindPath: context.paths.mind, hostname: registration.machine, localDirectory: context.paths.localDirectory, aclRunner: context.store?.aclRunner });
  const changed = await relay.withRegistrationLock(registration, async () => {
    const before = await readBytes(context.store, absolute(context, relative));
    if (!before) return false;
    const record = JSON.parse(before.toString('utf8'));
    if ((record.quietSince ?? null) === since) return false;
    await commitTransaction(context.store, { id: randomUUID(), entries: [{ resource: relative, recordPath: absolute(context, relative),
      beforeRevision: revisionOf(before), afterBytes: jsonBytes({ ...record, quietSince: since }) }], events: [] });
    return true;
  });
  if (changed && context.bus) publishDomainEvents(context, [{ name: 'session.changed', unitId: registration.unitId, data: { session: await readDetail(context, 'sessions', sessionId) } },
    { name: 'unit.changed', unitId: registration.unitId, data: { unit: await readDetail(context, 'units', registration.unitId) } }]);
}

const CAUSE_MESSAGES = {
  client_not_found: 'The program was not found on this computer.',
  client_signed_out: 'The program is signed out.',
  usage_limit: 'The program reached its usage limit.',
  network_unavailable: 'There is no network connection.',
  folder_missing: 'The folder of the agent is missing.',
  client_outdated: 'The native client is older than the version ONEM1ND needs.',
  client_unavailable: 'The native client is not available.',
};

function olderThan(version, needed) {
  const parts = value => /(\d+)\.(\d+)\.(\d+)/.exec(String(value ?? ''))?.slice(1).map(Number);
  const have = parts(version), want = parts(needed);
  if (!have) return false;
  const index = have.findIndex((value, at) => value !== want[at]);
  return index >= 0 && have[index] < want[index];
}

function causeError(cause, words, version) {
  const error = new CoreError(503, CAUSE_MESSAGES[cause] ? cause : 'client_unavailable', CAUSE_MESSAGES[cause] ?? CAUSE_MESSAGES.client_unavailable);
  error.nativeText = nativeText(words) || null;
  error.nativeVersion = version ?? null;
  return error;
}

// What a failed start leaves on its result: the cause, and the program's own words and version when it said any. Words that
// look like a secret are left out.
function failureOf(error) {
  const plain = { code: error.code, message: error.message };
  if (!error.nativeText && !error.nativeVersion) return plain;
  const full = { ...plain, ...(error.nativeText ? { text: error.nativeText } : {}), ...(error.nativeVersion ? { version: error.nativeVersion } : {}) };
  try { assertNoSecret(canonicalJson(full)); return full; } catch { return plain; }
}

// The unit's previous native session and what was kept of its conversation, for the start that resumes it.
async function previousSession(context, request) {
  if (request.partContext === 'transcript') return null;
  const journal = (await listJournals(context)).filter(item => item.unitId === request.unitId && item.client === request.client && item.sessionId && item.requestId !== request.id && inPart(item, request))
    .sort((a, b) => (b.contextSequence ?? 0) - (a.contextSequence ?? 0) || String(b.at).localeCompare(String(a.at)))[0];
  if (!journal) return null;
  const bytes = await readBytes(context.store, path.join(context.paths.localDirectory, 'contexts', journal.sessionId, 'native.json'));
  return { sessionId: journal.sessionId, nativeSessionId: journal.nativeSessionId ?? null, context: bytes ? JSON.parse(bytes) : null };
}

async function recordSessionActivity(context, sessionId, kind, value) {
  // A saved API key that a line repeats is cut before anything reads the line: the transcript, the turn and the reply posted from it.
  await ensureKeyMasking(context);
  if (kind === 'transcript') value = maskSavedKeysDeep(value);
  if (kind === 'work' && (!['step_start', 'step_end'].includes(value?.kind) || !['edit', 'work', 'tests', 'build', 'plan', 'review'].includes(value.step))) return;
  if (kind === 'transcript') await collectTurn(context, sessionId, value).catch(() => {});
  return withLocalChanges(context.store, async () => {
    const root = path.join(context.paths.localDirectory, 'session-work', sessionId, kind), counterFile = path.join(root, 'counter.json');
    const before = await readBytes(context.store, counterFile), counter = before ? JSON.parse(before) : { sequence: 0, bytes: 0, ids: [], truncated: false };
    if (counter.truncated || kind === 'work' && counter.ids.includes(value.id)) return;
    const publicValue = kind === 'work' ? { kind: value.kind, step: value.step } : sanitizeSessionTranscript(value);
    const encoded = Buffer.from(canonicalJson(publicValue));
    if (encoded.length > 65536 || counter.bytes + encoded.length > 16000000 || counter.sequence >= 10000) counter.truncated = true;
    else { counter.sequence++; counter.bytes += encoded.length; if (kind === 'work') counter.ids.push(value.id); }
    const record = { id: randomUUID(), sequence: counter.sequence, at: stamp(context), ...kind === 'work'
      ? { kind: publicValue.kind, key: publicValue.step, stepKey: hashBytes(Buffer.from(value.id.replace(/:(?:start|end)$/, ''))), state: publicValue.kind === 'step_start' ? 'busy' : 'done', values: { step: publicValue.step } }
      : kind === 'turns' ? { turn: publicValue } : { text: canonicalJson(publicValue) } };
    await commitTransaction(context.store, { id: randomUUID(), entries: [
      { resource: counterFile, recordPath: counterFile, beforeRevision: revisionOf(before), afterBytes: jsonBytes(counter), private: true },
      ...counter.truncated ? [] : [{ resource: root, recordPath: path.join(root, `${String(counter.sequence).padStart(12, '0')}.json`), beforeRevision: null, afterBytes: jsonBytes(record), private: true }],
    ], events: [] });
    if (kind === 'work' || kind === 'turns') publishDomainEvents(context, [{ name: 'session.work', data: { sessionId, sequence: counter.sequence, ...(kind === 'turns' ? { turns: true } : {}) } }]);
  });
}

export async function readSessionActivity(context, sessionId, kind, query = {}) {
  if (context.principal?.audience !== 'desktop') throw new CoreError(403, 'forbidden', 'Session work is private to the desktop.');
  const registration = await registrationFor(context, sessionId);
  if (!registration) throw new CoreError(404, 'session_not_found', 'The session does not exist.');
  if (registration.machine !== context.paths.machine) throw new CoreError(409, 'machine_unavailable', 'Read session work on its immutable owner.');
  const journal = (await listJournals(context)).find(item => item.sessionId === sessionId && item.createAttempted && ['registered', 'stopped'].includes(item.phase));
  if (!journal || !['work', 'transcript', 'turns'].includes(kind)) throw new CoreError(409, 'context_unavailable', 'The session has no verified work binding.');
  const root = path.join(context.paths.localDirectory, 'session-work', sessionId, kind);
  const bytes = await readBytes(context.store, path.join(root, 'counter.json'));
  const counter = bytes ? JSON.parse(bytes) : { sequence: 0, truncated: false };
  const page = paginate(Array.from({ length: counter.sequence }, (_, index) => ({ id: String(index + 1).padStart(12, '0') })),
    { ...query, limit: Math.min(Number(query.limit ?? 50), 100), filters: { sessionId, kind }, snapshot: `${sessionId}:${counter.sequence}` });
  return { ...page, truncated: counter.truncated, items: await Promise.all(page.items.map(async item => JSON.parse(await readBytes(context.store, path.join(root, `${item.id}.json`))))) };
}

// A start in a part continues only a session of the same part; a start with no part continues the unit's latest as always.
const inPart = (journal, request) => !request.partId || journal.partId === request.partId;

// What the new session starts with of the earlier conversation: the earlier session's own, when it was in the same part, else the
// transcript of the part. A start opened by a change of provider, model or effort always takes the transcript.
async function retainedFor(context, request) {
  const kept = request.partContext === 'transcript' ? null : await previousContext(context, request);
  if (kept || !request.partChat) return kept;
  const transcript = await partTranscript(context, request.partChat, request.partId, { before: request.partBefore ?? null });
  if (!transcript.messages.length) return null;
  return { client: request.client, threadId: null, messages: transcript.messages.map(({ role, content }) => ({ role, content })), fromPart: transcript.partId, ...(transcript.truncated ? { truncated: true } : {}) };
}

async function previousContext(context, request) {
  if (request.fresh !== false) return null;
  const journals = (await listJournals(context)).filter(item => item.unitId === request.unitId && item.client === request.client
    && item.sessionId && item.requestId !== request.id && inPart(item, request)).sort((a, b) => (b.contextSequence ?? 0) - (a.contextSequence ?? 0)
      || String(b.at).localeCompare(String(a.at)));
  for (const journal of journals) {
    const bytes = await readBytes(context.store, path.join(context.paths.localDirectory, 'contexts', journal.sessionId, 'native.json'));
    if (bytes) return JSON.parse(bytes);
  }
  return null;
}

// The card of a folder's settings, answered once per folder and file content (D24: the start waits as long as it takes).
async function folderGate(context, request, scope) {
  const folder = scope.scope.writeRoots.length ? scope.cwd : null;
  const { root, files } = await projectSettings(request.client, folder);
  // The answer holds while the files stay as they were answered for: they are read again right before the program starts.
  const unchanged = async () => sameSettings(files, (await projectSettings(request.client, folder)).files);
  // An agent with no folder starts in one of its own, which Codex is not to trust either.
  const chosen = refused => ({ settings: settingsChoice(request.client, root ?? scope.cwd, files, refused), unchanged });
  if (!files.length) return chosen([]);
  const { refused, unanswered } = await answeredSettings(context, files);
  if (unanswered.length) {
    const approvals = await import('./approvals.mjs');
    const owner = { ...context, receipt: null, principal: { audience: 'agent', unitId: request.unitId, sessionId: request.id } };
    // From before the card exists the start does not expire: it waits for the person and then goes on.
    (context.store.waitingStarts ??= new Set()).add(request.id);
    const asked = await approvals.requestApproval(owner, { action: 'file.write', alwaysAllowed: false, operationId: request.id,
      display: folderQuestion(unanswered).slice(0, 2000), pattern: { resource: `folder-settings:${request.id}`, path: unanswered[0].name } });
    for (;;) {
      if (await readJson(context, `user/relay/request-cancellations/${request.id}.json`)) {
        await approvals.cancelApproval(owner, asked.approval.id).catch(() => {});
        return 'canceled';
      }
      const approval = await approvals.readApproval(context, asked.approval.id);
      if (!['pending', 'answering'].includes(approval.state)) {
        // A card closed with no answer of the person decides nothing: the files stay out of this start only.
        if (['approved', 'denied'].includes(approval.state)) await keepFolderAnswers(context, unanswered, approval.state === 'approved');
        if (approval.state !== 'approved') refused.push(...unanswered);
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
  return chosen(refused);
}

// The session works in the first folder of its conversation and may read and write the others. A conversation with no folders
// keeps the place its repository gives it.
async function placeInFolders(request, prepared) {
  if (!request.folders?.length) return prepared;
  const { directoryIdentity, pathKey } = await import('./cluster-git.mjs');
  const roots = [];
  for (const folder of request.folders) {
    try {
      const real = path.resolve(folder);
      roots.push({ realPath: real, identity: await directoryIdentity(real), gitCommonDir: null });
    } catch { throw new CoreError(409, 'scope_unavailable', 'A folder of this conversation is not available on this machine.'); }
  }
  const scope = prepared.scope, kept = scope.writeRoots;
  // A cluster without a link has no write roots to keep, and its workspace check would refuse a root it does not know.
  const extend = !scope.clusterId || kept.length > 0;
  const writeRoots = extend ? [...kept, ...roots.filter(root => !kept.some(item => pathKey(item.realPath) === pathKey(root.realPath)))] : kept;
  return { ...prepared, cwd: roots[0].realPath, scope: Object.freeze({ ...scope, launchCwd: roots[0].realPath, launchCwdIdentity: roots[0].identity, writeRoots }) };
}

// The lease of a key line's value is let go when the program ends; a launch that never starts one lets it go at once.
async function launch(context, request) {
  const hold = {};
  try { return await launchOn(context, request, hold); } finally { if (!hold.attached) hold.release?.(); }
}

async function launchOn(context, request, hold) {
  await import('./runs.mjs').then(module => module.assertPlanLaunchAuthority(context, request.unitId));
  if (await readJson(context, `user/relay/request-cancellations/${request.id}.json`)) {
    return { status: 200, request, result: await cancelOwnedStart(context, request), replayed: true };
  }
  const existing = await latestResult(context, request.id);
  if (existing && TERMINAL.has(existing.state)) return { status: 200, request, result: existing, replayed: true };
  const journals = await listJournals(context);
  const current = journals.find((item) => item.requestId === request.id);
  if (current?.createAttempted === true) {
    await writeJournal(context, { ...current, phase: 'ambiguous' });
    return finish(context, request, 'failed', null, { code: 'launch_ambiguous', message: 'The launch could not be proved.' });
  }
  if (Date.parse(request.expiresAt) <= context.now()) {
    if (current && current.phase !== 'failed') await writeJournal(context, { ...current, phase: 'failed' });
    return finish(context, request, 'expired', null, { code: 'approval_expired', message: 'The start request expired.' });
  }
  if (!answersFor(await currentBeat(context), context.now())) throw new CoreError(409, 'machine_unavailable', 'The target machine is not answering.');
  const state = (await readUnitState(context, parseUnitId(request.unitId)))?.bytes;
  if (!state || hashBytes(state) !== request.stateRevision) throw new CoreError(409, 'unit_changed', 'The unit changed before launch.');
  if (!request.runsIn) throw new CoreError(409, 'scope_unresolved', 'Choose Runs in before launching this agent.');
  // The agent starts only when it may write in its folder (D15, E:9.1): another agent writing there makes the start wait as a message waits,
  // "Stop waiting" lets it go on, and a start called off while it waits ends here.
  const startCancelled = async () => Boolean(await readJson(context, `user/relay/request-cancellations/${request.id}.json`));
  let turn = await admitStart(context, request.unitId, { cancelled: startCancelled });
  if (turn.cancelled) return { status: 200, request, result: await cancelOwnedStart(context, request), replayed: false };
  // An agent that has a copy of its folder (D15, work-copies.mjs) starts, and may write, in the copy.
  const prepared = await placeInFolders(request, await prepareLaunchScope(context, request));
  let scope = await placeInCopy(context, request, prepared);
  // The queue let the agent in for its copy, and the copy could not be used after all (its folder went in between): it never falls back to the
  // folder another agent may hold. The start meets the queue again, as a writer of the folder, which may wait or make a new copy.
  for (let again = 0; turn.copy && !scope.scope?.copyId; again += 1) {
    if (again === 3) throw new CoreError(409, 'copy_unavailable', 'The copy of the folder could not be used.');
    turn = await admitStart(context, request.unitId, { cancelled: startCancelled });
    if (turn.cancelled) return { status: 200, request, result: await cancelOwnedStart(context, request), replayed: false };
    scope = await placeInCopy(context, request, prepared);
  }
  const cwd = scope.cwd;
  // The settings a folder brings are asked about once; the start waits for the answer.
  let folder = request.runsIn ? await folderGate(context, request, scope) : null;
  if (folder === 'canceled') return { status: 200, request, result: await cancelOwnedStart(context, request), replayed: false };
  // A launch whose process is gone, such as one that ended with a previous service, no longer holds the unit.
  if (journals.some((item) => item.unitId === request.unitId && item.requestId !== request.id && !['failed', 'stopped'].includes(item.phase) && item.createAttempted === true
    && !launchGone(context, item))) {
    throw new CoreError(409, 'unit_in_use', 'The unit already has a launch in progress.');
  }
  const adapter = adapterFor(context, request.client);
  // The home of the chosen account reaches the client only through this launch; it is not kept in the request records.
  const { home, key: accountKey, release: keyRelease } = await launchAccount(context, request.client, choiceAccount(request.runsIn));
  hold.release = keyRelease;
  if (request.runsIn) {
    const report = await adapter.describe?.({ localDirectory: scope.directory, store: context.store, accountHome: home, accountKey });
    if (report?.connected !== true && report?.cause) throw causeError(report.cause, '', null);
    request = { ...request, runsIn: launchChoiceOn(request.runsIn, report) };
    if (!launchBoundary(report)) throw new CoreError(409, 'scope_unavailable', 'The native boundary changed before launch.');
  }
  try {
    const additions = await additionsForUnit(context, request.unitId);
    if (additions.length && (adapter.capabilities?.scopedContent !== true || typeof adapter.bindContent !== 'function')) throw new CoreError(503, 'scope_unavailable', 'The client cannot enforce scoped content for this session.');
    for (const addition of additions) for (const requirement of addition.record.requirements) {
      if (await adapter.runtimeAvailable?.(requirement) !== true) throw new CoreError(503, 'runtime_unavailable', `Required runtime unavailable: ${requirement}.`, { requirement });
    }
  } catch (error) {
    if (durableFileFailure(error)) throw error;
    await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'failed', pid: null, sessionId: null, createAttempted: false, at: stamp(context) });
    await writeResult(context, request, 'failed', null, { code: error instanceof CoreError ? error.code : 'scope_unavailable', message: error instanceof CoreError ? error.message : 'The scoped content check could not be verified.' });
    throw error;
  }
  const contentReader = proof => readScopedAdditions(context, { unitId: request.unitId, client: request.client,
    nativeSessionId: proof.nativeSessionId, sessionId: uuidV8(['session', context.paths.machine, request.client, proof.nativeSessionId, request.unitId]) });
  const repository = scope.scope.writeRoots.find(root => root.gitCommonDir)?.realPath ?? null;
  const stored = await readAgentPermissions(context);
  const permissions = stored.filter(item => item.client === request.client && repository !== null && item.actions.includes('git.commit'));
  // Inside its folders the agent works without asking. "Ask first" is read at each operation, not fixed at the launch.
  const nativeMode = 'automatic';
  const permissionBinding = { repository, permissionIds: permissions.map(item => item.id) };
  await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'prepared', pid: null, sessionId: null, createAttempted: false, at: stamp(context) });
  if (context.launchFault === 'prepared') throw new CoreError(500, 'injected_crash', 'Injected crash before native creation.');
  await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'prepared', pid: null, sessionId: null, createAttempted: true, at: stamp(context) });
  if (context.launchFault === 'gap') throw new CoreError(500, 'injected_crash', 'Injected crash during native creation.');
  let created;
  const earlier = await previousSession(context, request);
  let activitySessionId = null;
  const earlyActivity = [];
  const activity = (kind, value) => {
    if (!activitySessionId) { if (earlyActivity.length < 100) earlyActivity.push({ kind, value }); return; }
    return recordSessionActivity(context, activitySessionId, kind, value);
  };
  try {
    const actorContext = () => {
      if (!created) throw new CoreError(409, 'scope_unavailable', 'The native session is not registered yet.');
      return { ...context, principal: { audience: 'agent', unitId: request.unitId,
        sessionId: uuidV8(['session', context.paths.machine, request.client, created.nativeSessionId, request.unitId]) } };
    };
    const asksFirst = async () => (await readAgentPermissions(context)).some(item => item.unitId === request.unitId && item.client === request.client
      && item.machine === context.paths.machine && item.actions.includes('native.ask-first'));
    const create = async () => adapter.create({ ...request, ...(folder?.settings ? { folderSettings: folder.settings } : {}), ...(folder ? { folderUnchanged: folder.unchanged } : {}), asksFirst, accountHome: home, accountKey, accountKeyHold: hold, nativeMode, bootstrap: await contextBootstrap(context, request.unitId, { client: request.client }), retainedContext: await retainedFor(context, request), previousSession: earlier, cwd, probeDirectory: scope.directory, launchScope: scope.scope, contentReader: adapter.capabilities?.scopedContent ? contentReader : null,
      nativePermission: (operation, boundary) => requestNativeOperation(actorContext(), operation, boundary),
      scopedRead: input => readScopedFile(actorContext(), input),
      scopedWrite: input => writeScopedFile(actorContext(), input),
      store: context.store,
      workObserver: value => activity('work', value), workTranscript: value => activity('transcript', value),
      agentPermissions: permissions.map(item => ({ ...item, unitId: request.unitId, requestId: request.id, repository })) });
    // A file that changed since its answer is asked about again before the program starts.
    for (let attempt = 0; !created; attempt += 1) {
      try { created = await create(); }
      catch (error) {
        if (error?.code !== 'folder_changed' || attempt >= 4) throw error;
        folder = await folderGate(context, request, scope);
        if (folder === 'canceled') return { status: 200, request, result: await cancelOwnedStart(context, request), replayed: false };
      }
    }
  } catch (error) {
    if (durableFileFailure(error)) throw error;
    if (error?.ownedPid) {
      context.ownedPids ??= new Set();
      context.ownedPids.add(error.ownedPid);
      await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'ambiguous', pid: error.ownedPid, sessionId: null, createAttempted: true, at: stamp(context) });
      return finish(context, request, 'failed', null, { code: 'launch_ambiguous', message: 'The native launch has not been confirmed.' });
    }
    if (error instanceof CoreError) {
      await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'failed', pid: null, sessionId: null, createAttempted: true, at: stamp(context) });
      await writeResult(context, request, 'failed', null, failureOf(error));
    }
    throw error;
  }
  const pid = created.pid;
  context.ownedPids ??= new Set();
  if (created.executionId) { context.ownedExecutions ??= context.store.ownedExecutions ??= new Set(); context.ownedExecutions.add(created.executionId); }
  else context.ownedPids.add(pid);
  const ownership = created.executionId ? { executionId: created.executionId } : {};
  await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'spawned', pid, ...ownership, sessionId: null, createAttempted: true, nativeSessionId: created.nativeSessionId, at: stamp(context) });
  if (context.launchFault === 'spawned') throw new CoreError(500, 'injected_crash', 'Injected crash after spawn.');
  const registration = await registerNative(context, { client: request.client, nativeSessionId: created.nativeSessionId, unitId: request.unitId, runMode: request.runMode, taskId: request.taskId, launchKind: 'cli', account: choiceAccount(request.runsIn),
    ...(request.changedFrom ? { changedFrom: request.changedFrom, openedBy: request.openedBy } : {}),
    // An agent that had an earlier session and could not continue it says so in its conversation (E:13.1).
    setup: request.setup ? { ...request.setup, ...(request.fresh === false && earlier && !created.resumed ? { startedFresh: true } : {}),
      ...(created.withoutToolServers ? { withoutToolServers: true } : {}) } : null });
  if (scope) await bindLaunchScope(context, scope.scope, registration, pid, created.executionId);
  await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'registered', pid, ...ownership, nativeSessionId: created.nativeSessionId, sessionId: registration.sessionId,
    contextSequence: Math.max(0, ...journals.map(item => item.contextSequence ?? 0)) + 1, createAttempted: true, ...permissionBinding, ...(request.partId ? { partId: request.partId } : {}), at: stamp(context) });
  activitySessionId = registration.sessionId;
  for (const item of earlyActivity) await activity(item.kind, item.value);
  const { createContext } = await import('./context.mjs');
  await createContext(context, registration, adapter);
  try {
    if (adapter.capabilities?.scopedContent) {
      const proof = { unitId: request.unitId, client: request.client, nativeSessionId: created.nativeSessionId, machine: context.paths.machine, sessionId: registration.sessionId };
      const bound = await adapter.bindContent(proof, () => contentReader(proof));
      if (bound?.bound !== true) throw new CoreError(503, 'scope_unavailable', 'The client did not confirm its scoped content binding.');
    }
    await adapter.registered?.({ ...request,
      onLocalStarted: () => localResult(context, request, 'started', registration.sessionId, null),
      onLocalFailed: error => localResult(context, request, 'failed', registration.sessionId, { code: error.code ?? 'lyra_turn_failed', message: 'The local turn could not be confirmed.' }),
      onLocalAborted: () => stopSession(context, registration.sessionId, { confirmed: true }),
      gitPermissions: () => sessionGitPermissions(context, registration.sessionId, { unitId: request.unitId, client: request.client, repository }) }, registration,
    { ...context, localTaskEnded: binding => stopSession(context, binding.sessionId, { confirmed: true }) });
  } catch (error) {
    if (durableFileFailure(error)) throw error;
    await stopSession(context, registration.sessionId, { confirmed: true });
    await writeJournal(context, { requestId: request.id, unitId: request.unitId, client: request.client, phase: 'failed', pid, sessionId: registration.sessionId, createAttempted: true, at: stamp(context) });
    return finish(context, request, 'failed', null, { code: error.code ?? 'native_login_unverified', message: 'The native session could not enter Relay.' });
  }
  if (await readJson(context, `user/relay/request-cancellations/${request.id}.json`)) return { status: 200, request, result: await cancelOwnedStart(context, request) };
  await preload(context, request, registration.sessionId);
  if (request.client === 'lyra') return { status: 202, request, state: 'starting', result: await latestResult(context, request.id), replayed: false };
  return finish(context, request, 'started', registration.sessionId, null);
}

async function finish(context, request, state, sessionId, error) {
  const result = await writeResult(context, request, state, sessionId, error);
  return { status: state === 'started' ? 200 : 409, request, result, replayed: false };
}

async function writeResult(context, request, state, sessionId, error) {
  const previous = await latestResult(context, request.id);
  if (previous && TERMINAL.has(previous.state) && state !== 'canceled') return previous;
  if (previous?.state === 'canceled') return previous;
  const result = {
    format: 'hivem1nd-session-result-v1', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    id: randomUUID(),
    requestId: request.id,
    machine: context.paths.machine,
    state,
    sessionId,
    error,
    at: stamp(context),
  };
  assertNoSecret(canonicalJson(result));
  await writeJson(context, `user/relay/request-results/${request.id}/${result.id}.json`, result);
  return result;
}

async function preload(context, request, sessionId) {
  const markerPath = `user/relay/preloads/${request.id}.json`;
  if (await readJson(context, markerPath)) return null;
  const messageId = request.id;
  const assignment = request.prompt ?? `Carry out assigned task ${request.taskId}.`;
  const bytes = Buffer.from(`id: ${messageId}\nfrom: master\nfrom-id: root:master\nto-id: ${request.unitId}\nkind: message\nrequest-id: ${request.id}\nrun-mode: ${request.runMode}\ntask-id: ${request.taskId ?? ''}\ntimestamp: ${stamp(context)}\n\n${assignment}\n`);
  const message = `${inboxDirectory(parseUnitId(request.unitId))}/${stamp(context).replace(/[-:]/g, '').replace('.000Z', '').replace('T', '-')}-${context.paths.machine}-${messageId}.md`;
  await commit(context, [
    { relative: markerPath, bytes: jsonBytes({ requestId: request.id, messageId, sessionId }) },
    ...(request.prompt || request.taskId ? [{ relative: message, bytes }] : []),
  ]);
  return messageId;
}

async function latestResult(context, requestId) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'request-results', requestId);
  const names = (await listDurableDirectory(directory)).filter((name) => name.endsWith('.json'));
  const results = [];
  for (const name of names) {
    const value = await readJson(context, `user/relay/request-results/${requestId}/${name}`);
    if (value) results.push(value);
  }
  results.sort((left, right) => Number(left.state === 'canceled') - Number(right.state === 'canceled') || Date.parse(left.at) - Date.parse(right.at) || (left.id < right.id ? -1 : 1));
  return results.at(-1) ?? null;
}

// The service launches its agents as its own children and keeps their process ids, so a launch whose process this service
// does not own ended with a previous service. Asking the system about the old id cannot tell: Windows answers EPERM for a
// process that is gone. Without the set of owned processes nothing is assumed gone.
function launchGone(context, journal) {
  const owned = context?.ownedPids;
  if (!(owned instanceof Set) || !Number.isInteger(journal?.pid)) return false;
  return !owned.has(journal.pid);
}

export async function listJournals(context) {
  const directory = path.join(context.paths.localDirectory, 'session-starts');
  const names = (await listDurableDirectory(directory)).filter((name) => name.endsWith('.json'));
  const journals = [];
  for (const name of names) {
    const bytes = await readBytes(context.store, path.join(directory, name));
    if (bytes) journals.push(JSON.parse(bytes.toString('utf8')));
  }
  return journals;
}

// A journal is stored as <requestId>.json, so a lookup by request reads that one file instead of every journal.
async function journalFor(context, requestId) {
  if (!isUuid(requestId)) return (await listJournals(context)).find((item) => item.requestId === requestId) ?? null;
  const bytes = await readBytes(context.store, path.join(context.paths.localDirectory, 'session-starts', `${requestId}.json`));
  const journal = bytes ? JSON.parse(bytes.toString('utf8')) : null;
  return journal?.requestId === requestId ? journal : null;
}

export async function writeJournal(context, journal) {
  const relative = path.join(context.paths.localDirectory, 'session-starts', `${journal.requestId}.json`);
  const current = await readBytes(context.store, relative);
  await commitTransaction(context.store, {
    id: randomUUID(),
    entries: [{ resource: `session-starts/${journal.requestId}.json`, recordPath: relative, beforeRevision: revisionOf(current), afterBytes: jsonBytes(journal) }],
    events: [],
  });
}

async function findRequest(context, requestId) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'requests');
  const machines = await listDurableDirectory(directory);
  for (const machine of machines) {
    const relative = `user/relay/requests/${machine}/${requestId}.json`;
    if (await readBytes(context.store, absolute(context, relative))) return relative;
  }
  return '';
}

async function currentBeat(context) {
  if (context.beat) return context.beat;
  const machine = context.paths?.machine;
  if (!context.paths?.origin || !machine) return null;
  try {
    return JSON.parse(await readFile(path.join(context.paths.origin, 'machines', machine, 'service.json'), 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function readStartRequest(context, requestId, options = {}) {
  const relative = await findRequest(context, requestId);
  const request = relative ? await readJson(context, relative) : null;
  if (!request) throw new CoreError(404, 'request_not_found', 'The start request does not exist.');
  const snapshot = async () => {
    const result = await latestResult(context, requestId);
    const current = await journalFor(context, requestId);
    // A start that waited for the person's card does not expire.
    const consumed = current?.createAttempted === true && current?.phase !== 'failed' || context.store.waitingStarts?.has(requestId) === true;
    const canceling = !result || result.state !== 'canceled' ? await readJson(context, `user/relay/request-cancellations/${requestId}.json`) : null;
    return { request, result: canceling ? { ...result, state: 'canceling' } : result, now: context.now(), consumed, state: current && !result ? 'starting' : 'queued', current };
  };
  const loaded = await snapshot();
  if (options.readOnly !== true && request.targetMachine === context.paths.machine && !loaded.result && !loaded.consumed && Date.parse(request.expiresAt) > context.now()) {
    consumeStart(context, requestId).catch(() => {});
  }
  if (options.readOnly === true || loaded.consumed || TERMINAL.has(loaded.result?.state) || Date.parse(request.expiresAt) > context.now()) return loaded;
  return withLocks(context.store, [`request:${requestId}`], async () => {
    const fresh = await snapshot();
    if (!fresh.consumed && !TERMINAL.has(fresh.result?.state)) {
      if (fresh.current && fresh.current.phase !== 'failed') await writeJournal(context, { ...fresh.current, phase: 'failed', pid: null });
      fresh.result = await writeResult(context, request, 'expired', null, { code: 'approval_expired', message: 'The start request expired.' });
    }
    return fresh;
  });
}

function adapterFor(context, client) {
  const adapter = context.adapters?.[client] ?? createNativeAdapter(client, { models: context.models ?? [] });
  return adapter;
}

function acceptFixture(client, transcript, request) {
  if (client === 'codex') {
    const start = transcript.map(parseCodexLine).find((line) => line.result?.thread?.id);
    if (!start) throw new CoreError(422, 'protocol_error', 'The native transcript/thread has no thread id.');
    return { nativeSessionId: start.result.thread.id, pid: 4101, fixture: true };
  }
  if (client === 'cursor') {
    const start = transcript.map(parseCursorLine).find((line) => line.result?.sessionId);
    if (!start) throw new CoreError(422, 'protocol_error', 'The ACP transcript has no session id.');
    return { nativeSessionId: start.result.sessionId, pid: 4102, fixture: true };
  }
  const init = transcript.map(parseClaudeLine).find((line) => line.type === 'system' && line.subtype === 'init');
  if (!init?.session_id || (request.nativeSessionId && init.session_id !== request.nativeSessionId)) {
    throw new CoreError(422, 'protocol_error', 'The native initialization session does not match.');
  }
  return { nativeSessionId: init.session_id, pid: 4103, fixture: true };
}

function parseRpc(line, methods) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    throw new CoreError(422, 'protocol_error', 'The protocol line is not JSON.');
  }
  if (message.method && !methods.includes(message.method)) throw new CoreError(422, 'protocol_error', 'The protocol method is not supported.');
  if (message.method === 'initialize' && message.params?.clientInfo && !message.params.clientInfo.name) {
    throw new CoreError(422, 'protocol_error', 'The initialize client is incomplete.');
  }
  return message;
}

function assertNoBypass(argv) {
  if (argv.some((arg) => /dangerously-skip-permissions|dangerously-bypass|bypassPermissions|danger-full-access|dangerFullAccess|--yolo|--force|--trust|--allow-all|--auto-approve/i.test(String(arg)))) {
    throw new CoreError(422, 'unsupported_action', 'Permission bypass flags are not accepted.');
  }
}

function assertNoSecret(text) {
  if (/token|pipe|authorization|secret/i.test(text)) throw new CoreError(422, 'invalid_body', 'A session record contains a secret.');
}

function cleanPath(value) {
  const normalized = path.normalize(value);
  return process.platform === 'win32' ? normalized.replaceAll('\\\\', '\\') : normalized;
}

const EXPLICIT_EXECUTABLE = {
  claude: 'ONEM1ND_CLAUDE',
  codex: 'ONEM1ND_CODEX',
  cursor: 'ONEM1ND_CURSOR',
};

function explicitExecutable(client, env) {
  const key = EXPLICIT_EXECUTABLE[client];
  if (!key || env[key] == null || env[key] === '') return undefined;
  const value = env[key];
  if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) return null;
  return value;
}

async function regularFile(file) {
  try {
    const stats = await lstat(file);
    return stats.isFile() && !stats.isSymbolicLink() ? file : null;
  } catch {
    return null;
  }
}

async function discoverCodex(env) {
  if (typeof env.LOCALAPPDATA !== 'string' || !path.isAbsolute(env.LOCALAPPDATA)) return null;
  const bin = path.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  let names;
  try {
    names = await readdir(bin, { withFileTypes: true });
  } catch {
    return null;
  }
  const found = [];
  for (const entry of names.slice(0, 32)) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    if (entry.name === '.' || entry.name === '..' || entry.name.includes('..')) continue;
    const directory = path.join(bin, entry.name);
    try {
      const stats = await lstat(directory);
      if (!stats.isDirectory() || stats.isSymbolicLink()) continue;
    } catch {
      continue;
    }
    const file = await regularFile(path.join(directory, 'codex.exe'));
    if (!file) continue;
    const stats = await lstat(file);
    found.push({ file, mtime: stats.mtimeMs });
  }
  found.sort((left, right) => right.mtime - left.mtime || left.file.localeCompare(right.file));
  return found[0]?.file ?? null;
}

async function discoverClaude(env) {
  const homes = [env.USERPROFILE, env.HOME].filter((item) => typeof item === 'string' && path.isAbsolute(item));
  for (const home of homes) {
    for (const relative of [['.local', 'bin', 'claude.exe'], ['.local', 'bin', 'claude.cmd']]) {
      const file = await regularFile(path.join(home, ...relative));
      if (file) return file;
    }
  }
  if (typeof env.APPDATA === 'string' && path.isAbsolute(env.APPDATA)) {
    return regularFile(path.join(env.APPDATA, 'npm', 'claude.cmd'));
  }
  return null;
}

async function locateClient(client, env, platform) {
  const explicit = explicitExecutable(client, env);
  if (explicit === null) return null;
  if (explicit) {
    const file = await regularFile(explicit);
    if (!file) return null;
    return { command: file, args: [] };
  }
  if (client === 'cursor') {
    const cursor = await cursorAgentCommand({ env, platform });
    if (!path.isAbsolute(cursor.command)) return null;
    const file = await regularFile(cursor.command);
    if (!file) return null;
    return { command: file, args: cursor.args };
  }
  const onPath = await findExecutable(client, env);
  if (onPath) return { command: onPath, args: [] };
  const discovered = client === 'codex' ? await discoverCodex(env) : client === 'claude' ? await discoverClaude(env) : null;
  return discovered ? { command: discovered, args: [] } : null;
}

export async function resolveLaunch(client, env = process.env, platform = process.platform, request = {}) {
  const located = await locateClient(client, env, platform);
  if (!located) return null;
  if (client === 'cursor') return { command: located.command, args: [...located.args, ...launchArgs(client, request)] };
  return unwrapLaunch(located.command, client, request);
}

async function unwrapLaunch(file, client, request = {}) {
  if (!file) return null;
  if (!file.toLowerCase().endsWith('.cmd')) return { command: file, args: launchArgs(client, request) };
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  const root = path.dirname(file);
  const expanded = text.replaceAll('%dp0%', `${root}${path.sep}`).replaceAll('%~dp0', `${root}${path.sep}`);
  const exe = [...expanded.matchAll(/"([^"\r\n]+\.exe)"/gi)].map((match) => match[1]).find((item) => !/[/\\]node\.exe$/i.test(item) && !item.includes('%'));
  if (exe) {
    try {
      const stats = await lstat(exe);
      if (stats.isFile() && !stats.isSymbolicLink()) return { command: cleanPath(exe), args: launchArgs(client, request) };
    } catch {
      // The wrapper names an executable that is not installed.
    }
  }
  const script = [...expanded.matchAll(/"([^"\r\n]+\.js)"/gi)].map((match) => match[1]).find((item) => !item.includes('%'));
  if (!script) return null;
  let node = process.execPath;
  try {
    const bundled = path.join(root, 'node.exe');
    if ((await lstat(bundled)).isFile()) node = bundled;
  } catch {
    // Use the Node executable that is already running this service.
  }
  return { command: node, args: [script, ...launchArgs(client, request)] };
}

function unavailable() {
  return new CoreError(503, 'client_unavailable', 'The native client is not available.');
}

function loginFailed(text) {
  return /not logged in|requires\s+openai\s+auth|uv_os_get_passwd|enomem/i.test(String(text));
}

// requiresOpenaiAuth describes the provider. A null account with that flag still needs sign-in.
function accountReady(message) {
  const result = message?.result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  if (!Object.hasOwn(result, 'account')) return false;
  if (typeof result.requiresOpenaiAuth !== 'boolean') return false;
  if (result.account === null) return result.requiresOpenaiAuth === false;
  if (typeof result.account !== 'object' || Array.isArray(result.account)) return false;
  return result.account.type === 'chatgpt' || result.account.type === 'apiKey';
}

async function openOwnedChannel(client, child, request, timeoutMs, accountKey = null) {
  const incoming = readLines(child, timeoutMs);
  const session = { nativeSessionId: null, turnId: null, closedTurns: [] };
  try {
    if (client === 'claude') {
      const nativeSessionId = await claudeHandshake(child, request, incoming);
      return { nativeSessionId, incoming, rpc: null, session: null };
    }
    const rpc = openRpc(child, incoming, session, timeoutMs, request);
    const nativeSessionId = client === 'codex' ? await codexHandshake(rpc, request, accountKey) : await cursorHandshake(rpc, request);
    session.nativeSessionId = nativeSessionId;
    return { nativeSessionId, incoming, rpc, session };
  } catch (error) {
    incoming.close();
    throw error;
  }
}

function releaseSession(sessions, pid) {
  for (const [id, item] of sessions) {
    if (item.pid !== pid) continue;
    item.nativeLaunch?.close();
    item.incoming?.close();
    sessions.delete(id);
  }
}

async function submitCodex(session, text) {
  rememberContextInput(session, text);
  const input = [{ type: 'text', text }];
  // "Ask first" is read at each turn: on, the turn gets a read-only sandbox; off again, the launch's own.
  let policy = null;
  const launch = session.permissionRequest;
  if (launch?.runsIn && launch.asksFirst) {
    const asks = await launch.asksFirst() === true;
    if (asks || session.askedFirst) policy = !asks && codexSandbox({ ...launch, askFirst: false }) === 'workspace-write'
      ? { type: 'workspaceWrite', writableRoots: codexWriteRoots(launch), networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true } : { type: 'readOnly', networkAccess: false };
    session.askedFirst = asks;
  }
  // turn/steer echoes turnId. turn/start is the call that returns turn.id.
  const expected = typeof session.turnId === 'string' && session.turnId ? session.turnId : null;
  const started = expected
    ? await session.rpc.call('turn/steer', { threadId: session.contextThreadId ?? session.nativeSessionId, expectedTurnId: expected, input })
    : await session.rpc.call('turn/start', { threadId: session.contextThreadId ?? session.nativeSessionId, input,
      ...(session.launchChoice ? { model: session.launchChoice.model, effort: session.launchChoice.effort } : {}), ...(policy ? { sandboxPolicy: policy } : {}) });
  if (expected) {
    const turnId = started?.result?.turnId;
    if (typeof turnId !== 'string' || turnId !== expected) return { submitted: false, ambiguous: true };
    return { submitted: true };
  }
  const turnId = started?.result?.turn?.id;
  if (typeof turnId !== 'string' || !turnId) return { submitted: false, ambiguous: true };
  if (!session.closedTurns?.includes(turnId)) session.turnId = turnId;
  return { submitted: true };
}

// Rejects when the promise does not settle in time; the timer never outlives the race.
function within(promise, limit) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new CoreError(409, 'stop_unavailable', 'The native client did not answer in time.')), limit); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function interruptCodex(session, limit) {
  const turnId = typeof session.turnId === 'string' && session.turnId ? session.turnId : null;
  if (!turnId) return { acknowledged: true, idle: true };
  const answered = await within(session.rpc.call('turn/interrupt', { threadId: session.contextThreadId ?? session.nativeSessionId, turnId }), limit);
  return answered?.error == null && answered?.result !== undefined ? { acknowledged: true } : { acknowledged: false };
}

async function interruptClaude(session, limit) {
  if (session.claudeTurnOpen !== true) return { acknowledged: true, idle: true };
  const id = randomUUID();
  session.controls ??= new Map();
  const answered = new Promise((resolve) => { session.controls.set(id, resolve); });
  try {
    sendLine(session.child, { type: 'control_request', request_id: id, request: { subtype: 'interrupt' } });
    const response = await within(answered, limit);
    return response?.response?.subtype === 'success' ? { acknowledged: true } : { acknowledged: false };
  } finally { session.controls.delete(id); }
}

async function interruptCursor(session, limit) {
  const prompt = session.activePrompt;
  if (!prompt) return { acknowledged: true, idle: true };
  session.rpc.notify('session/cancel', { sessionId: session.contextThreadId ?? session.nativeSessionId });
  const answered = await within(prompt, limit);
  // A prompt that ended on its own before the cancel reached it has nothing left to stop.
  return answered?.result?.stopReason === 'cancelled' ? { acknowledged: true } : answered?.result ? { acknowledged: true, idle: true } : { acknowledged: false };
}

// One boundary object per launch. Claude Code and Cursor are never confined on Windows, so authority comes from the person
// (supervised: each exact operation needs its own approval) or from the grant they made (automatic).
export function supervisedBoundary({ mode, processHandle, signal }) {
  const used = new Set();
  return Object.freeze({ verified: true, confined: false, mode, processHandle, signal,
    async authorize(input) {
      if (input?.once !== true) return { authorized: false };
      if (mode === 'automatic' && input.automatic === true) return { authorized: true };
      // One approval permits one operation, never a second.
      if (typeof input.approvalId !== 'string' || used.has(input.approvalId)) return { authorized: false };
      used.add(input.approvalId);
      return { authorized: true };
    } });
}

async function submitCursor(session, text) {
  rememberContextInput(session, text);
  // The turn runs as long as the agent works; only this call's wait is bounded. Stopping the step needs the real prompt.
  const prompting = session.rpc.call('session/prompt', {
    sessionId: session.contextThreadId ?? session.nativeSessionId,
    prompt: [{ type: 'text', text: session.contextBootstrap ? `${session.contextBootstrap}\n${text}` : text }],
  }, { timeoutMs: null });
  session.activePrompt = prompting;
  const settle = () => { if (session.activePrompt === prompting) session.activePrompt = null; };
  prompting.then(settle, settle);
  const prompted = await within(prompting, session.timeoutMs ?? 30000).catch(error => { if (error?.code === 'stop_unavailable') throw unavailable(); throw error; });
  if (!prompted?.result || typeof prompted.result !== 'object') return { submitted: false, ambiguous: true };
  if (typeof prompted.result.stopReason === 'string') await session.onCompleted?.();
  return { submitted: true };
}

async function localResult(context, request, state, sessionId, error) {
  const result = await writeResult(context, request, state, sessionId, error);
  if (context.bus) publishDomainEvents(context, [{ name: 'session.request.changed', unitId: request.unitId,
    data: projectSessionRequest({ request, result }) }]);
  return result;
}

async function submitClaude(session, text) {
  rememberContextInput(session, text);
  if (session.submission) return { submitted: false, ambiguous: true };
  let timer;
  const submitted = new Promise((resolve) => {
    session.submission = (result) => { clearTimeout(timer); session.submission = null; resolve(result); };
    timer = setTimeout(() => session.submission?.({ submitted: false, ambiguous: true }), session.timeoutMs);
  });
  try {
    session.claudeTurnOpen = true;
    sendLine(session.child, { type: 'user', message: { role: 'user', content: text } });
  } catch {
    session.claudeTurnOpen = false;
    session.submission?.({ submitted: false });
    return { submitted: false };
  }
  return submitted;
}

// The permission requests of a session: an answered one is the first to be forgotten when there are many.
function answered(entry) {
  Promise.resolve(entry.response).catch(() => {}).finally(() => { entry.done = true; });
  return entry;
}
function pruneRequests(requests) {
  for (const [id, entry] of requests) {
    if (requests.size < 256) break;
    if (entry.done) requests.delete(id);
  }
}
// The end of a turn closes its questions; with a thread given, only those of that thread.
function endRequests(requests, thread = null) {
  for (const [id, entry] of requests) {
    if (thread && entry.thread && entry.thread !== thread) continue;
    entry.abort.abort();
    requests.delete(id);
  }
}

async function pumpClaude(session) {
  const permissions = new Map();
  while (session.child.exitCode == null && !session.child.killed) {
    let message;
    try { message = parseClaudeLine(await session.incoming.line()); }
    catch (error) {
      if (error?.timeout === true) continue;
      session.submission?.({ submitted: false, ambiguous: true });
      break;
    }
    if (message.type === 'control_response' && typeof message.response?.request_id === 'string' && session.controls?.has(message.response.request_id)) {
      session.controls.get(message.response.request_id)(message);
      continue;
    }
    if (message.session_id && message.session_id !== session.nativeSessionId) continue;
    // A saved API key a line repeats is cut before any transcript gets the line, as Codex's are (QA2-A finding 1).
    await (session.permissionRequest?.planTranscript ?? session.permissionRequest?.workTranscript)?.(maskSavedKeysDeep(message));
    observePlanProtocol(session.permissionRequest, message);
    if (message.type === 'control_cancel_request') { permissions.get(message.request_id)?.abort.abort(); continue; }
    // The turn is over: what still waited for an answer in it is cancelled, and its requests are forgotten.
    if (message.type === 'result') endRequests(permissions);
    if (message.type === 'control_request' && typeof message.request_id === 'string') {
      const fingerprint = canonicalJson(message), previous = permissions.get(message.request_id);
      const denied = () => nativePermissionReply(message);
      let response;
      if (!previous) pruneRequests(permissions);
      if (previous && previous.fingerprint !== fingerprint || !previous && permissions.size >= 256) response = denied();
      else if (previous) response = previous.response;
      else {
        const abort = new AbortController(), boundary = session.permissionRequest.nativeBoundary;
        response = nativePermissionReply(message, { ...session.permissionRequest, nativeSessionId: session.nativeSessionId,
          nativeBoundary: boundary ? { ...boundary, signal: AbortSignal.any([abort.signal, boundary.signal]) } : null });
        permissions.set(message.request_id, answered({ fingerprint, response, abort }));
      }
      response.then(result => { if (session.child.exitCode == null && !session.child.killed) sendLine(session.child, result); }).catch(() => {});
      continue;
    }
    if (message.type === 'assistant' || message.type === 'result') {
      session.submission?.({ submitted: !message.is_error, ...(message.is_error ? { ambiguous: true } : {}) });
      session.submission = null;
    }
    if (message.type === 'result' && message.session_id === session.nativeSessionId) {
      session.claudeTurnOpen = false;
      await session.onCompleted?.().catch(() => {});
    }
  }
}

// Only structured protocol identities become milestones; model prose and command text never do.
function observePlanProtocol(request, message) {
  const observer = request?.planObserver ?? request?.workObserver;
  if (!observer) return;
  let item, state, id, step;
  if (['item/started', 'item/completed'].includes(message.method) && message.params?.threadId === (request.contextNativeSessionId ?? request.nativeSessionId)) {
    item = message.params.item; state = message.method === 'item/started' ? 'start' : 'end'; id = item?.id;
    step = item?.type === 'fileChange' ? 'edit' : item?.type === 'commandExecution' ? 'work' : null;
  } else if (message.method === 'session/update' && message.params?.sessionId === request.nativeSessionId) {
    item = message.params.update; id = item?.toolCallId;
    state = item?.sessionUpdate === 'tool_call' ? 'start' : item?.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(item.status) ? 'end' : null;
    step = item?.kind === 'edit' ? 'edit' : item?.kind === 'execute' ? 'work' : null;
  } else if (message.type === 'assistant' && message.session_id === request.nativeSessionId) {
    for (const block of message.message?.content ?? []) if (block.type === 'tool_use' && typeof block.id === 'string') {
      const step = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(block.name) ? 'edit' : block.name === 'Bash' ? 'work' : null;
      if (step) Promise.resolve(observer({ id: `${block.id}:start`, kind: 'step_start', step, wireHash: hashBytes(Buffer.from(canonicalJson(block))) })).catch(() => {});
    }
    return;
  }
  if (step && state && typeof id === 'string' && id.length <= 100) Promise.resolve(observer({ id: `${id}:${state}`, kind: `step_${state}`, step, wireHash: hashBytes(Buffer.from(canonicalJson(message))) })).catch(() => {});
}

export async function launchPlanSession(context, host) {
  // A plan's agent writes in the folder its group is linked to, so it waits for the agent writing there too; it never has a copy of its own.
  if (host.unitId) await admitStart(context, host.unitId, { copy: false });
  const { resolveClusterLink, readCluster } = await import('./clusters.mjs');
  const { directoryIdentity, readRepositoryIdentity } = await import('./cluster-git.mjs');
  const desktop = { ...context, principal: { audience: 'desktop', unitId: 'root:master' } };
  const cluster = await readCluster(desktop, host.approval.plan.clusterId, { machine: host.machine });
  if (cluster.revision !== host.approval.clusterRevision) throw new CoreError(409, 'plan_changed', 'The approved cluster changed before launch.');
  const mapping = cluster.link.kind === 'none' ? null : await resolveClusterLink(desktop, cluster.link, host.machine);
  const directory = path.join(context.paths.localDirectory, 'runs', host.runId, 'sessions', host.sessionId);
  await mkdir(directory, { recursive: true }); await protectLocalFile(directory, { store: context.store });
  const repository = cluster.link.kind === 'repository' ? await readRepositoryIdentity(mapping.localPath, context.settingsOwner ?? context) : null;
  const scope = { id: randomUUID(), revision: host.approval.plan.revision, sessionId: host.sessionId, attemptId: host.attemptId, unitId: host.unitId,
    clusterId: cluster.id, clusterRevision: cluster.revision, machine: host.machine, repositoryId: repository?.id ?? null, readScope: host.unitId ? [host.unitId] : [],
    contentScope: { additionIds: [], scopeRevision: null }, writeRoots: mapping ? [{ realPath: mapping.localPath,
      identity: await directoryIdentity(mapping.localPath), gitCommonDir: repository?.commonDir ?? null }] : [], git: { commit: false, push: false, intentId: null } };
  const choice = host.assignment.runsIn, adapter = context.adapters?.[choice.client];
  if (!adapter) throw new CoreError(503, 'client_unavailable', 'The selected plan client is unavailable.');
  const task = host.taskId ? await loadTask(context, host.taskId) : null;
  const prompt = `Plan ${host.runId}, attempt ${host.attemptId}, role ${host.role}, task ${host.taskId ?? 'coordination'}. Only the coordinator dispatches roles through plan_dispatch. Confirm start, report bounded steps and explicitly report the task through plan_report. Git is performed by the owner from the approved task paths. Review authority grants no build, Git or session dispatch.${task ? `\nApproved task:\n${task.body}` : ''}${chosenProtocols(host)}`;
  if (Buffer.byteLength(prompt) > PROMPT_MAX || choice.client === 'lyra' && prompt.length > 8000) throw new CoreError(413, 'message_too_large', 'The approved task exceeds the native input bound.');
  const actor = { ...context, principal: { audience: 'agent', unitId: host.unitId, sessionId: host.sessionId } };
  const fileTool = async (name, input) => (await import('./runs.mjs')).planFileTool(actor, name, input);
  const request = { id: host.attemptId, planActor: { runId: host.runId, attemptId: host.attemptId, sessionId: host.sessionId, unitId: host.unitId, role: host.role, taskId: host.taskId },
    unitId: host.unitId, client: choice.client, machine: host.machine, model: choice.model, effort: choice.effort, runsIn: choice,
    runMode: host.role === 'coordinator' ? 'chat' : 'task', taskId: host.taskId, cwd: mapping?.localPath ?? directory, probeDirectory: directory,
    launchScope: scope, store: context.store, prompt, bootstrap: canonicalJson({ role: host.role, actorId: host.actorId, assignment: host.assignment,
      plan: host.approval.plan, unit: host.unitId ? JSON.parse(await contextBootstrap(context, host.unitId, { client: choice.client })) : null, resources: ['plan'] }),
    retainedContext: host.reviewConversation?.checkpoint ?? null, planObserver: host.observer, planTranscript: host.transcript,
    planAuthority: { role: host.role, writablePaths: host.role === 'builder' ? host.approval.taskWitnesses.find(task => task.id === host.taskId)?.paths ?? [] : [] },
    nativePermission: (operation, boundary) => import('./runs.mjs').then(module => module.requestPlanNativeOperation(actor, operation, boundary)),
    scopedRead: input => fileTool('file_read', input), scopedWrite: input => fileTool('file_write', input) };
  if (Buffer.byteLength(request.bootstrap) > PROMPT_MAX || choice.client === 'lyra' && request.bootstrap.length > 12000) throw new CoreError(409, 'context_unavailable', 'The approved plan exceeds this client input budget.');
  // A plan's agent does not wait for a card: it takes the folder's settings only where the person allowed them before.
  const project = await projectSettings(choice.client, mapping?.localPath ?? null);
  const before = project.files.length ? await answeredSettings(context, project.files) : null;
  const folderSettings = settingsChoice(choice.client, project.root ?? mapping?.localPath ?? directory, project.files, before ? [...before.refused, ...before.unanswered] : []);
  // A file changed since it was read for this start ends it: a plan's agent asks nobody.
  const folderUnchanged = async () => sameSettings(project.files, (await projectSettings(choice.client, mapping?.localPath ?? null)).files);
  const used = await launchAccount(context, choice.client, choiceAccount(choice)), hold = { release: used.release };
  const created = await adapter.create({ ...request, ...(folderSettings ? { folderSettings } : {}), folderUnchanged, accountHome: used.home, accountKey: used.key, accountKeyHold: hold })
    .catch(error => { hold.release?.(); throw error; });
  if (!hold.attached) hold.release?.();
  if (!created.processHandle) throw new CoreError(409, 'cleanup_unavailable', 'The selected client did not provide verified execution ownership.');
  if (host.reviewConversation && await adapter.resumePlanReview?.({ ...created, conversation: host.reviewConversation, role: 'reviewer' }) !== true) {
    await created.processHandle.stop(); throw new CoreError(409, 'context_unavailable', 'The planner conversation cannot be reopened with review authority.');
  }
  const registration = { ...request.planActor, nativeSessionId: created.nativeSessionId, client: choice.client, machine: host.machine, runMode: request.runMode, launchKind: 'plan' };
  const scopeFile = path.join(context.paths.localDirectory, 'runs', host.runId, 'scopes', `${host.attemptId}.json`);
  await commitTransaction(context.store, { id: randomUUID(), entries: [{ resource: scopeFile, recordPath: scopeFile, beforeRevision: null,
    afterBytes: Buffer.from(canonicalJson({ scope, role: host.role, taskId: host.taskId, actorId: host.actorId })), private: true }], events: [] });
  return { ...created, registered: async binding => {
    const { callPlanTool } = await import('./runs.mjs');
    const tools = Object.fromEntries(['plan_confirm_start', 'plan_step', 'plan_report', 'plan_dispatch', 'plan_send', 'plan_read', 'plan_extend', 'plan_agree'].map(name => [name,
      input => callPlanTool({ ...context, principal: { audience: 'agent', unitId: host.unitId, sessionId: host.sessionId } }, name, input)]));
    await adapter.registered?.(request, registration, { ...context, localPlanBinding: { ...binding, lead: host.role === 'coordinator', tools } });
    if (choice.client !== 'lyra') Promise.resolve(adapter.send({ ...registration, text: prompt })).catch(() => {});
  } };
}

async function claudeHandshake(child, request, incoming) {
  sendLine(child, { type: 'user', message: { role: 'user', content: startupInstruction(request) } });
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const line = await incoming.line();
    if (loginFailed(line) || loginFailed(incoming.stderr())) throw unavailable();
    let message;
    try {
      message = parseClaudeLine(line);
    } catch {
      continue;
    }
    if (message?.type === 'result' && message.is_error) throw unavailable();
    if (message?.type === 'system' && message.subtype === 'init' && message.session_id === request.nativeSessionId) {
      if (request.runsIn && !confirmsModel(request.runsIn.model, message.model)) throw new CoreError(422, 'unsupported_launch_choice', 'The native client did not confirm the selected model.');
      return request.nativeSessionId;
    }
  }
  throw unavailable();
}

function noteTurn(session, message) {
  if (!session || message?.method !== 'turn/completed') return;
  const params = message.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) return;
  const turn = params.turn;
  const turnId = turn && typeof turn === 'object' && !Array.isArray(turn) ? turn.id : null;
  if (typeof params.threadId !== 'string' || typeof turnId !== 'string' || !turnId) return;
  if (params.threadId !== (session.contextThreadId ?? session.nativeSessionId)) return;
  if (!Array.isArray(session.closedTurns)) session.closedTurns = [];
  if (session.closedTurns.length >= 16) session.closedTurns.shift();
  session.closedTurns.push(turnId);
  if (session.turnId === turnId) session.turnId = null;
  if (session.terminalTurnId === turnId) session.onCompleted?.().catch(() => {});
}

function openRpc(child, incoming, session, timeoutMs, request = {}) {
  let nextId = 1;
  let stopped = false;
  let started = false;
  const pending = new Map();
  const early = new Map();
  const nativeRequests = new Map();
  request.nativeItems = new Map();
  const failAll = (error) => {
    stopped = true;
    for (const waiter of [...pending.values()]) waiter.reject(error);
    early.clear();
  };
  const remember = (message) => {
    if (!message || message.id == null || message.method != null) return;
    if (message.result === undefined && message.error == null) return;
    const waiter = pending.get(message.id);
    if (!waiter) {
      if (!early.has(message.id) && early.size >= 8) early.delete(early.keys().next().value);
      early.set(message.id, message);
      return;
    }
    if (message.error != null) waiter.reject(Object.assign(unavailable(), { rpcCode: message.error.code ?? null, rpcMessage: String(message.error.message ?? '').slice(0, 300) }));
    else waiter.resolve(message);
  };
  // A turn/completed notice arrives while no request is waiting, so the read loop stays up.
  const pump = async () => {
    while (!stopped) {
      let line;
      try {
        line = await incoming.line();
      } catch (error) {
        if (!stopped && error?.timeout === true) continue;
        failAll(unavailable());
        break;
      }
      if (stopped) break;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        if (loginFailed(line) || loginFailed(incoming.stderr())) failAll(unavailable());
        continue;
      }
      if (loginFailed(incoming.stderr())) {
        failAll(unavailable());
        break;
      }
      await (request.planTranscript ?? request.workTranscript)?.(maskSavedKeysDeep(message));
      if (message?.error != null && loginFailed(JSON.stringify(message.error))) {
        remember(message);
        failAll(unavailable());
        break;
      }
      if (message?.method && message.id == null) {
        observePlanProtocol(request, message);
        noteContext(session, message);
        if (message.method === 'serverRequest/resolved') nativeRequests.get(message.params?.requestId)?.abort.abort();
        if (message.method === 'turn/completed') endRequests(nativeRequests, message.params?.threadId ?? null);
        if (message.method === 'item/started' && message.params?.item?.id) {
          if (request.nativeItems.size >= 256) request.nativeItems.delete(request.nativeItems.keys().next().value);
          request.nativeItems.set(message.params.item.id, message.params.item);
        }
        noteTurn(session, message);
        continue;
      }
      if (typeof message?.method === 'string' && (typeof message.id === 'string' || typeof message.id === 'number')) {
        const fingerprint = canonicalJson(message), previous = nativeRequests.get(message.id);
        if (!previous) pruneRequests(nativeRequests);
        if (previous && previous.fingerprint !== fingerprint || !previous && nativeRequests.size >= 256) {
          sendLine(child, { jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'The native operation identity changed.' } });
          continue;
        }
        if (!previous) {
          const abort = new AbortController(), boundary = request.nativeBoundary;
          const response = nativePermissionReply(message, { ...request,
            nativeBoundary: boundary ? { ...boundary, signal: AbortSignal.any([abort.signal, boundary.signal]) } : null });
          nativeRequests.set(message.id, answered({ fingerprint, response, abort, thread: message.params?.threadId ?? null }));
          response.then(result => { if (!stopped) sendLine(child, result); }).catch(() => failAll(unavailable()));
        } else previous.response.then(result => { if (!stopped) sendLine(child, result); }).catch(() => {});
        continue;
      }
      if (message?.result?.stopReason) endRequests(nativeRequests);
      remember(message);
    }
  };
  incoming.onEnd(() => failAll(unavailable()));
  const ensure = () => {
    if (started) return;
    started = true;
    pump().catch(() => {});
  };
  return {
    call(method, params, callOptions = {}) {
      const id = nextId;
      nextId += 1;
      let timer;
      const limit = Object.hasOwn(callOptions, 'timeoutMs') ? callOptions.timeoutMs : timeoutMs;
      const promise = new Promise((resolve, reject) => {
        const waiter = {
          done: false,
          resolve(message) {
            if (waiter.done) return;
            waiter.done = true;
            clearTimeout(timer);
            pending.delete(id);
            resolve(message);
          },
          reject(error) {
            if (waiter.done) return;
            waiter.done = true;
            clearTimeout(timer);
            pending.delete(id);
            reject(error);
          },
        };
        if (limit !== null) timer = setTimeout(() => waiter.reject(unavailable()), limit);
        pending.set(id, waiter);
      });
      const message = { jsonrpc: '2.0', id, method };
      if (params !== undefined) message.params = params;
      try {
        sendLine(child, message);
      } catch {
        pending.get(id)?.reject(unavailable());
        return promise;
      }
      const queued = early.get(id);
      if (queued) {
        early.delete(id);
        remember(queued);
      }
      ensure();
      return promise;
    },
    notify(method, params) {
      const message = { jsonrpc: '2.0', method };
      if (params !== undefined) message.params = params;
      sendLine(child, message);
    },
  };
}

const sandboxType = request => codexSandbox(request) === 'workspace-write' ? 'workspaceWrite' : 'readOnly';

// How a launch continues the earlier conversation: the program's own resume, what was kept of it, or neither. A plan's
// roles never reopen a conversation.
async function resumeOf(client, request, env) {
  const kept = request.retainedContext;
  if (!request.planObserver && client === 'claude' && kept?.threadId && await claudeConversation(env, kept.threadId)) return 'native';
  return kept?.messages?.length ? 'kept' : null;
}

async function codexHandshake(rpc, request, accountKey = null) {
  if (!request.cwd) throw unavailable();
  const init = await rpc.call('initialize', { clientInfo: { name: 'onem1nd', title: 'ONEM1ND', version: PRODUCT_VERSION } });
  if (init?.error) throw unavailable();
  // Codex names its version in what it calls itself.
  request.observedVersion?.(/\/(\d+\.\d+\.\d+[^ ]{0,20})/.exec(init?.result?.userAgent ?? '')?.[1] ?? null);
  rpc.notify('initialized');
  if (accountKey) await loginWithKey(rpc, accountKey);
  const account = await rpc.call('account/read', {});
  if (!accountReady(account)) throw unavailable();
  // The person's Relay is turned off by name before a thread starts its servers. Without the list there is no launch.
  if (request.runsIn) {
    // Only a Codex without the method is old; any other failure is said as it came.
    const read = await rpc.call('config/read', { cwd: request.cwd }).catch(error => {
      if (error?.rpcCode === -32601 || /unknown (?:variant|method)\W{0,3}config\/read/i.test(error?.rpcMessage ?? '')) throw causeError('client_outdated', 'Codex did not report its tool servers.', null);
      throw causeError('client_unavailable', `Codex did not report its tool servers: ${error?.rpcMessage ?? 'it did not answer in time.'}`, null);
    });
    if (!read?.result?.config) throw causeError('client_unavailable', 'Codex answered without its tool servers.', null);
    request.offServers = await codexRelayServers(read.result.config.mcp_servers, { env: request.nativeEnv ?? {}, cwd: request.cwd, own: request.nativeMcp?.name });
  }
  let thread = null;
  const previous = request.retainedContext?.threadId;
  if (previous) {
    request.resumed = 'native';
    thread = await rpc.call('thread/fork', { ...codexThreadParams(request), threadId: previous }).catch(() => null);
    // A forked thread keeps the developer instructions it had until it compacts, so those of this start are added to its
    // history. A thread that does not take them starts anew.
    const forked = thread?.result?.thread?.id;
    if (forked && request.bootstrap) {
      const text = codexThreadParams(request).config.developer_instructions;
      const added = await rpc.call('thread/inject_items', { threadId: forked, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text }] }] }).catch(() => null);
      if (!added) thread = null;
    }
  }
  if (!thread?.result?.thread?.id) {
    request.resumed = request.retainedContext?.messages?.length ? 'kept' : null;
    thread = await rpc.call('thread/start', codexThreadParams(request));
  }
  if (!thread.result?.thread?.id) throw unavailable();
  if (request.runsIn && (thread.result.model !== request.runsIn.model || thread.result.reasoningEffort !== request.runsIn.effort
    || thread.result.sandbox?.type !== sandboxType(request))) throw new CoreError(409, 'scope_unavailable', 'The client did not confirm its effective native policy and launch choice.');
  request.nativeSessionId = thread.result.thread.id;
  return thread.result.thread.id;
}

async function cursorHandshake(rpc, request) {
  if (!request.cwd) throw unavailable();
  const init = await rpc.call('initialize', {
    protocolVersion: 1,
    clientCapabilities: { fs: { readTextFile: typeof request.scopedRead === 'function', writeTextFile: typeof request.scopedWrite === 'function' }, terminal: false },
  });
  if (init?.error) throw unavailable();
  const method = (init.result?.authMethods ?? []).find((item) => /existing|login/i.test(`${item.id ?? ''} ${item.name ?? item}`));
  if (!method) throw unavailable();
  const auth = await rpc.call('authenticate', { methodId: method.id ?? method });
  if (auth?.error) throw unavailable();
  const session = await rpc.call('session/new', { cwd: request.cwd, mcpServers: request.nativeMcp ? [request.nativeMcp] : [] });
  if (!session.result?.sessionId) throw unavailable();
  if (request.runsIn) {
    let configOptions = session.result.configOptions ?? [];
    for (const [category, value] of [['model', request.runsIn.model], ['thought_level', request.runsIn.effort]]) {
      const option = configOptions.find(option => option.category === category && option.type === 'select' && option.options?.flatMap(item => item.options ?? [item]).some(item => item.value === value));
      if (!option) throw new CoreError(422, 'unsupported_launch_choice', 'The ACP choice is unavailable.');
      const changed = await rpc.call('session/set_config_option', { sessionId: session.result.sessionId, configId: option.id, value });
      configOptions = changed.result?.configOptions ?? [];
      if (configOptions.find(item => item.id === option.id)?.currentValue !== value) throw new CoreError(422, 'unsupported_launch_choice', 'The ACP choice was not applied.');
    }
  }
  request.nativeSessionId = session.result.sessionId;
  return session.result.sessionId;
}

// A key line's Codex signs in with the key through the app server's own login request, in the memory of that process: the credentials
// store is ephemeral, so the program writes no auth file. The key is in this one request and in no record, journal or error text:
// a failure of the login is the fixed "unavailable", never the program's words.
const EPHEMERAL_STORE = ['-c', 'cli_auth_credentials_store="ephemeral"'];
function ephemeralStore(args) {
  if (args.some(arg => /cli_auth_credentials_store/.test(String(arg)))) return args;
  const at = args.indexOf('app-server');
  return at >= 0 ? [...args.slice(0, at + 1), ...EPHEMERAL_STORE, ...args.slice(at + 1)] : [...args, ...EPHEMERAL_STORE];
}

async function loginWithKey(rpc, key) {
  let answer;
  try { answer = await rpc.call('account/login/start', { type: 'apiKey', apiKey: key }); } catch { throw unavailable(); }
  if (answer?.result?.type !== 'apiKey') throw unavailable();
}

async function probeCodexChoices(options) {
  let child, incoming, deadline;
  const unavailableReport = { id: 'codex', title: 'Codex', connected: false, models: [], scopeEnforced: false, boundary: null,
    quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } };
  try {
    const found = options.command ? { command: options.command, args: options.args ?? launchArgs('codex') }
      : await resolveLaunch('codex', options.env ?? process.env, options.platform ?? process.platform);
    if (!found) return { ...unavailableReport, cause: 'client_not_found' };
    const launch = options.accountKey ? { ...found, args: ephemeralStore(found.args) } : found;
    assertNoBypass(launch.args);
    child = (options.spawn ?? spawn)(launch.command, launch.args, { shell: false, windowsHide: true, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    incoming = readLines(child, options.timeoutMs ?? 3000);
    deadline = setTimeout(() => { incoming.close(); child.kill(); }, Math.min(options.timeoutMs ?? 5000, 10000));
    const rpc = openRpc(child, incoming, {}, options.timeoutMs ?? 3000);
    await rpc.call('initialize', { clientInfo: { name: 'onem1nd', title: 'ONEM1ND', version: PRODUCT_VERSION } });
    rpc.notify('initialized');
    if (options.accountKey) await loginWithKey(rpc, options.accountKey);
    if (!accountReady(await rpc.call('account/read', {}))) return { ...unavailableReport, cause: 'client_signed_out' };
    const models = [], cursors = new Set(); let cursor = null;
    for (let page = 0; page < 16; page++) {
      const listed = await rpc.call('model/list', { cursor, limit: 100 });
      if (!Array.isArray(listed.result?.data)) return unavailableReport;
      for (const model of listed.result.data) {
        const efforts = model.supportedReasoningEfforts?.map(item => item.reasoningEffort);
        if (typeof model.model !== 'string' || !Array.isArray(efforts) || !efforts.length || efforts.some(item => typeof item !== 'string')) continue;
        if (!model.hidden) models.push({ id: model.model, title: model.displayName ?? model.model, efforts, modes: [] });
      }
      cursor = listed.result.nextCursor;
      if (!cursor) {
        const observed = await rpc.call('account/rateLimits/read', {}).catch(() => null);
        const windows = [observed?.result?.rateLimits?.primary, observed?.result?.rateLimits?.secondary]
          .filter(window => Number.isFinite(window?.usedPercent) && window.usedPercent >= 0 && window.usedPercent <= 100);
        windows.sort((left, right) => right.usedPercent - left.usedPercent);
        const limiting = windows[0];
        return { ...unavailableReport, connected: models.length > 0, scopeEnforced: models.length > 0, boundary: models.length > 0 ? 'confined' : null, models,
          quota: limiting ? { remainingPercent: 100 - limiting.usedPercent, period: Number.isFinite(limiting.windowDurationMins) ? `${limiting.windowDurationMins}m` : null, known: true } : unavailableReport.quota };
      }
      if (cursors.has(cursor)) return unavailableReport;
      cursors.add(cursor);
    }
    return unavailableReport;
  } catch { return unavailableReport; }
  finally { clearTimeout(deadline); incoming?.close(); if (child) await finishChild(child); }
}

async function probeNativeChoices(client, options, context) {
  const unavailableReport = { id: client, title: client === 'claude' ? 'Claude Code' : 'Cursor', connected: false, models: [], scopeEnforced: false, boundary: null,
    quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } };
  const root = context.localDirectory;
  if (typeof root !== 'string' || !path.isAbsolute(root)) return unavailableReport;
  const directory = path.join(root, `probe-${client}-${randomUUID()}`);
  let child, incoming, deadline;
  try {
    await assertNoLinks(root); await mkdir(directory, { recursive: true });
    await protectLocalFile(directory, { store: context.store, aclRunner: options.aclRunner });
    const launch = options.command ? { command: options.command, args: options.args ?? launchArgs(client) }
      : await resolveLaunch(client, options.env ?? process.env, options.platform ?? process.platform);
    if (!launch) return { ...unavailableReport, cause: 'client_not_found' };
    const args = client === 'claude' ? [...launch.args, '--permission-prompt-tool', 'stdio', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', ''] : launch.args;
    assertNoBypass(args);
    child = (options.spawn ?? spawn)(launch.command, args, { shell: false, windowsHide: true, cwd: directory, env: options.env ?? process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    incoming = readLines(child, options.timeoutMs ?? 3000);
    deadline = setTimeout(() => { incoming.close(); child.kill(); }, Math.min(options.timeoutMs ?? 5000, 10000));
    const models = [];
    let quota = unavailableReport.quota;
    if (client === 'claude') {
      const control = async request => {
        const id = randomUUID(); sendLine(child, { type: 'control_request', request_id: id, request });
        for (let count = 0; count < 64; count++) {
          const message = JSON.parse(await incoming.line());
          if (message.type === 'control_request') { sendLine(child, await nativePermissionReply(message)); continue; }
          if (message.type === 'control_response' && message.response?.request_id === id) {
            if (message.response.subtype !== 'success') throw unavailable();
            return message.response.response;
          }
        }
        throw unavailable();
      };
      const initialized = await control({ subtype: 'initialize', hooks: null });
      const account = initialized?.account;
      // Signed in is a mail, a token, a key or a plan. Claude Code leaves the mail out until it has written the account into
      // its own configuration, which a short question like this one may end before; the plan is there all along.
      if (!account || ![account.email, account.tokenSource, account.apiKeySource, account.subscriptionType].some(value => typeof value === 'string' && value && value !== 'none')) return { ...unavailableReport, cause: 'client_signed_out' };
      for (const model of (initialized.models ?? []).slice(0, 256)) {
        if (model.supportsEffort !== true || !Array.isArray(model.supportedEffortLevels) || !model.supportedEffortLevels.length
          || model.supportedEffortLevels.some(effort => !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort))) continue;
        const id = model.resolvedModel ?? model.value;
        // A family's alias is a row of its own beside the exact model it resolves to now: the alias is stored as it is and the program
        // resolves it at each start.
        const alias = typeof model.value === 'string' && CLAUDE_MODEL_ALIASES.includes(model.value) && id !== model.value && !models.some(item => item.id === model.value) ? model.value : null;
        if (alias) models.push({ id: alias, title: `${alias[0].toUpperCase()}${alias.slice(1)}`, efforts: [...model.supportedEffortLevels], modes: [] });
        if (typeof id === 'string' && id) models.push({ id, title: model.displayName ?? id, efforts: [...model.supportedEffortLevels], modes: [] });
      }
      const usage = await control({ subtype: 'get_usage', skip_behaviors: true }).catch(() => null);
      if (usage?.rate_limits_available === true) {
        const limits = Object.entries(usage.rate_limits ?? {}).filter(([, value]) => Number.isFinite(value?.utilization) && value.utilization >= 0 && value.utilization <= 100);
        limits.sort((left, right) => right[1].utilization - left[1].utilization);
        if (limits.length) quota = { remainingPercent: 100 - limits[0][1].utilization, period: limits[0][0], known: true };
      }
    } else {
      const rpc = openRpc(child, incoming, {}, options.timeoutMs ?? 3000);
      const initialized = await rpc.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const method = initialized.result?.authMethods?.find(item => /existing|login/i.test(`${item.id} ${item.name ?? ''}`));
      if (!method) return { ...unavailableReport, cause: 'client_signed_out' };
      await rpc.call('authenticate', { methodId: method.id });
      const session = await rpc.call('session/new', { cwd: directory, mcpServers: [] });
      if (typeof session.result?.sessionId !== 'string') return unavailableReport;
      let config = session.result.configOptions ?? [];
      const option = config.find(item => item.category === 'model' && item.type === 'select');
      for (const model of (option?.options ?? []).flatMap(item => item.options ?? [item]).slice(0, 64)) {
        if (typeof model.value !== 'string' || !model.value) continue;
        const changed = await rpc.call('session/set_config_option', { sessionId: session.result.sessionId, configId: option.id, value: model.value });
        config = changed.result?.configOptions ?? [];
        if (config.find(item => item.id === option.id)?.currentValue !== model.value) continue;
        const effort = config.find(item => item.category === 'thought_level' && item.type === 'select');
        const efforts = (effort?.options ?? []).flatMap(item => item.options ?? [item]).map(item => item.value);
        if (efforts.length && efforts.every(value => typeof value === 'string' && value)) models.push({ id: model.value, title: model.name ?? model.value, efforts, modes: [] });
      }
    }
    // Claude Code and Cursor cannot be confined on Windows: connected, they are supervised unless a sandbox hook is injected.
    const confined = typeof options.enforceScope === 'function';
    return { ...unavailableReport, connected: models.length > 0, models, quota, scopeEnforced: models.length > 0 && confined,
      boundary: models.length > 0 ? confined ? 'confined' : 'supervised' : null };
  } catch { return unavailableReport; }
  finally {
    clearTimeout(deadline); incoming?.close(); if (child) await finishChild(child);
    if (path.dirname(directory) === path.resolve(root)) {
      await assertNoLinks(directory); await rm(directory, { recursive: true, force: true });
    }
  }
}

async function persistNativeContext(session) {
  if (!session.contextOwner || !session.registration) return;
  const context = session.contextOwner, file = path.join(context.paths.localDirectory, 'contexts', session.registration.sessionId, 'native.json');
  const before = await readBytes(context.store, file);
  // The kept conversation is the agent's words: a saved API key it repeats is cut before it is written (QA2-A finding 1).
  const after = jsonBytes({ client: session.registration.client, threadId: session.contextThreadId ?? session.nativeSessionId,
    messages: maskSavedKeysDeep(session.contextMessages ?? []) });
  if (before?.equals(after)) return;
  await commitTransaction(context.store, { id: randomUUID(), entries: [{ resource: file, recordPath: file, private: true,
    beforeRevision: revisionOf(before), afterBytes: after }], events: [] });
}

function rememberContextInput(session, text) {
  session.contextMessages ??= [];
  session.contextMessages.push({ role: 'user', content: text });
  if (Buffer.byteLength(canonicalJson(session.contextMessages)) > PROMPT_MAX) session.contextIncomplete = true;
}

function noteContext(session, message) {
  const params = message.params ?? {}, active = session.contextThreadId ?? session.nativeSessionId;
  session.summaryObserver?.(message);
  if ((params.threadId ?? params.sessionId) !== active) return;
  if (message.method === 'thread/tokenUsage/updated') {
    const used = params.tokenUsage?.last?.totalTokens, capacity = params.tokenUsage?.modelContextWindow;
    session.contextMeter = Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(capacity) && capacity > 0
      ? { used, capacity, unit: 'tokens', estimated: false } : null;
    const owner = session.contextOwner;
    if (owner) import('./context.mjs').then(({ readContext }) => readContext({ ...owner, principal: { audience: 'desktop', unitId: 'root:master' } }, session.registration.sessionId)).catch(() => {});
  }
  if (message.method === 'item/completed' && params.item?.type === 'agentMessage' && typeof params.item.text === 'string') {
    session.contextMessages ??= [];
    session.contextMessages.push({ role: 'assistant', content: params.item.text });
  }
  if (message.method === 'session/update' && params.update?.sessionUpdate === 'agent_message_chunk' && typeof params.update.content?.text === 'string') {
    session.contextMessages ??= [];
    const last = session.contextMessages.at(-1);
    if (last?.role === 'assistant') last.content += params.update.content.text;
    else session.contextMessages.push({ role: 'assistant', content: params.update.content.text });
  }
}

async function newContextThread(client, session, bootstrap) {
  const request = session.permissionRequest;
  if (client === 'codex') {
    const response = await session.rpc.call('thread/start', codexThreadParams({ ...request, bootstrap }));
    if (!response.result?.thread?.id || response.result.model !== request.runsIn.model
      || response.result.reasoningEffort !== request.runsIn.effort || response.result.sandbox?.type !== sandboxType(request)) throw unavailable();
    return response.result.thread.id;
  }
  return cursorHandshake(session.rpc, { ...request });
}

async function nativeSummary(client, session, threadId, text) {
  let output = '', complete, fail, timer;
  const done = new Promise((resolve, reject) => { complete = resolve; fail = reject;
    timer = setTimeout(() => reject(new CoreError(409, 'context_unavailable', 'The native summary was not confirmed.')), session.timeoutMs); });
  session.summaryObserver = message => {
    const params = message.params ?? {};
    if ((params.threadId ?? params.sessionId) !== threadId) return;
    if (message.method === 'item/completed' && params.item?.type === 'agentMessage') output += params.item.text ?? '';
    if (message.method === 'session/update' && params.update?.sessionUpdate === 'agent_message_chunk') output += params.update.content?.text ?? '';
    if (output.length > 8000) fail(new CoreError(409, 'context_unavailable', 'The native summary exceeds its bound.'));
    if (message.method === 'turn/completed') params.turn?.status === 'completed' ? complete(output) : fail(unavailable());
  };
  done.catch(() => {});
  try {
    if (client === 'codex') {
      const response = await session.rpc.call('turn/start', { threadId, input: [{ type: 'text', text }], model: session.launchChoice.model, effort: session.launchChoice.effort });
      if (!response.result?.turn?.id) throw unavailable();
      return await done;
    }
    const response = await session.rpc.call('session/prompt', { sessionId: threadId, prompt: [{ type: 'text', text }] });
    if (response.result?.stopReason !== 'end_turn') throw unavailable();
    return output;
  } finally { clearTimeout(timer); session.summaryObserver = null; }
}

function sendLine(child, message) {
  child.stdin.write(`${JSON.stringify(message)}\n`);
}

function readLines(child, timeoutMs) {
  let buffer = '';
  let stderr = '';
  let ended = false;
  const queue = [];
  const pending = [];
  const listeners = new Set();
  const push = (line) => {
    if (ended) return;
    const waiter = pending[0];
    if (waiter) waiter.resolve(line);
    else queue.push(line);
  };
  const failPending = (error) => {
    for (const waiter of pending.splice(0)) waiter.reject(error);
  };
  const onStdout = (chunk) => {
    buffer += chunk.toString('utf8');
    if (buffer.length > 1000000) child.kill?.();
    let newline = buffer.indexOf('\n');
    while (newline >= 0) {
      push(buffer.slice(0, newline).replace(/\r$/, ''));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  };
  const onStderr = (chunk) => {
    stderr += chunk.toString('utf8');
    if (stderr.length > 8000) stderr = stderr.slice(-8000);
  };
  const onExit = () => {
    if (!ended && buffer.trim()) push(buffer.trim());
    end(unavailable());
  };
  const end = (error) => {
    if (ended) return;
    ended = true;
    queue.length = 0;
    child.stdout?.off?.('data', onStdout);
    child.stderr?.off?.('data', onStderr);
    child.off?.('exit', onExit);
    failPending(error);
    for (const listener of listeners) listener();
  };
  child.stdout?.on?.('data', onStdout);
  child.stderr?.on?.('data', onStderr);
  child.once?.('exit', onExit);
  return {
    stderr: () => stderr,
    onEnd(listener) {
      listeners.add(listener);
      if (ended) listener();
    },
    line() {
      if (ended) return Promise.reject(unavailable());
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const waiter = {
          done: false,
          timer: null,
          resolve(line) {
            if (waiter.done) return;
            waiter.done = true;
            clearTimeout(waiter.timer);
            const index = pending.indexOf(waiter);
            if (index >= 0) pending.splice(index, 1);
            resolve(line);
          },
          reject(error) {
            if (waiter.done) return;
            waiter.done = true;
            clearTimeout(waiter.timer);
            const index = pending.indexOf(waiter);
            if (index >= 0) pending.splice(index, 1);
            reject(error);
          },
        };
        const error = unavailable();
        error.timeout = true;
        waiter.timer = setTimeout(() => waiter.reject(error), timeoutMs);
        pending.push(waiter);
      });
    },
    close() {
      end(unavailable());
    },
  };
}

function finishChild(child, requireExit = false) {
  if (!child) return Promise.resolve(null);
  return new Promise((resolve) => {
    if (child.exitCode != null || child.signalCode != null) {
      resolve(child.exitCode ?? 0);
      return;
    }
    const onExit = code => {
      clearTimeout(timer);
      resolve(code ?? 0);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* The process is already gone. */ }
      child.off?.('exit', onExit);
      resolve(requireExit ? null : 1);
    }, 2000);
    child.once?.('exit', onExit);
    try { child.kill(); } catch {
      clearTimeout(timer);
      child.off?.('exit', onExit);
      resolve(requireExit ? null : 1);
    }
  });
}

async function findExecutable(name, env) {
  const pathValue = env.PATH || env.Path || '';
  const extensions = env.PATHEXT ? env.PATHEXT.split(';') : ['.exe', '.cmd', ''];
  for (const directory of pathValue.split(path.delimiter)) {
    // A relative entry would be read against the folder the agent starts in: the person's, never a place to find the program.
    if (!directory || !path.isAbsolute(directory)) continue;
    for (const extension of extensions) {
      const candidate = path.join(directory, extension && !name.toLowerCase().endsWith(extension.toLowerCase()) ? `${name}${extension}` : name);
      try {
        const stats = await lstat(candidate);
        if (stats.isFile()) return candidate;
      } catch {
        /* Absent candidates are not installed. */
      }
    }
  }
  return null;
}

function versionOf(command, args, options) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, [...args, '--version'], { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      resolve(null);
      return;
    }
    options.fixture?.children?.push(child);
    let output = '', failed = false;
    const timer = setTimeout(() => {
      failed = true;
      child.kill('SIGKILL');
    }, 1500);
    child.stdout?.on('data', (chunk) => {
      output += chunk.toString('utf8');
    });
    child.on('error', () => { failed = true; });
    child.once('close', () => {
      clearTimeout(timer);
      resolve(failed ? null : output.trim().slice(0, 120) || null);
    });
  });
}

async function writeJson(context, relative, value) {
  await commit(context, [{ relative, bytes: jsonBytes(value) }]);
}

async function readJson(context, relative) {
  if (!relative) return null;
  const bytes = await readBytes(context.store, absolute(context, relative));
  return bytes ? JSON.parse(bytes.toString('utf8')) : null;
}

async function commit(context, records) {
  await commitTransaction(context.store, {
    id: randomUUID(),
    entries: records.map((record) => ({
      resource: record.relative,
      recordPath: absolute(context, record.relative),
      beforeRevision: null,
      afterBytes: record.bytes,
    })),
    events: [],
  });
}

function stamp(context) {
  return new Date(context.now()).toISOString();
}

function jsonBytes(value) {
  return Buffer.from(`${canonicalJson(value)}\n`);
}

function absolute(context, relative) {
  if (path.isAbsolute(relative)) return relative;
  return path.join(context.paths.mind, ...relative.split('/'));
}
