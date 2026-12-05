// The answer to a native client that asks before it acts.
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CoreError } from './identity.mjs';

function unavailable() {
  return new CoreError(503, 'client_unavailable', 'The native client is not available.');
}

function ownServerTool(request, toolName) {
  const name = request.nativeMcp?.name;
  if (typeof name !== 'string' || !name || typeof toolName !== 'string') return false;
  const prefix = `mcp__${name.replace(/[^A-Za-z0-9_-]/g, '_')}__`;
  return toolName.startsWith(prefix) && toolName.length > prefix.length;
}

// The program's own tools that change no file and run no command of their own: the web, its lists and its helpers, whose
// own changes ask like any other. Tools of the program's own servers are named mcp__<server>__<tool>.
// The task list is of the conversation alone; the person's scheduled prompts and an agent waking itself stay refused.
const FREE_TOOLS = new Set(['WebSearch', 'WebFetch', 'TodoWrite', 'Task', 'Agent', 'TaskOutput', 'TaskStop', 'BashOutput', 'KillShell', 'KillBash', 'ExitPlanMode',
  'ListMcpResourcesTool', 'ReadMcpResourceTool', 'Skill', 'ToolSearch', 'EnterPlanMode', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate', 'ReportFindings']);

// An address of this computer or of its network, by how it is written: localhost, a loopback, private or link-local
// number. A name that only resolves to one is not seen.
export function localAddress(value) {
  let host;
  try { host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `http://${value}`).hostname; }
  catch { return true; }
  host = host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  const mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped) host = [mapped[1], mapped[2]].flatMap(part => { const number = Number.parseInt(part, 16); return [number >> 8, number & 255]; }).join('.');
  if (host.includes(':')) return host === '::1' || host === '::' || /^f[cd]|^fe[89ab]/.test(host);
  const [, first, second] = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host) ?? [];
  if (first === undefined) return false;
  const [a, b] = [Number(first), Number(second)];
  return a === 127 || a === 10 || a === 0 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 169 && b === 254;
}

// What the card of a tool shows: its name and what it was given, when that fits.
function toolWords(name, input) {
  const given = JSON.stringify(input ?? {});
  return `Use this tool: ${name}${given.length <= 1500 ? ` with ${given}` : ' (what it was given is too long to show)'}`;
}
const READ_TOOLS = Object.freeze({ Read: 'file_path', NotebookRead: 'notebook_path', Glob: 'path', Grep: 'path', LS: 'path' });

// Set by this module alone on a file call the person already allowed as a native operation. A symbol never arrives in the
// arguments a program sends.
export const NATIVE_APPROVED = Symbol('native-approved');

// Where a search pattern may reach besides the folder it starts in: the fixed part of an absolute pattern, and "ask" for one
// that climbs or is written with variables.
function patternReach(pattern) {
  if (typeof pattern !== 'string') return { paths: [], ask: false };
  const ask = /(?:^|[\\/{,])\.\.(?:[\\/},]|$)|^~|\$|%/.test(pattern);
  if (!isAbsolute(pattern)) return { paths: [], ask };
  const fixed = pattern.split(/[*?\[{]/)[0];
  return { paths: [fixed === pattern ? pattern : /[\\/]$/.test(fixed) ? fixed : dirname(fixed)], ask };
}

// Every file an ACP tool call names, under whatever key and however deep it puts it. Keys that carry text are not names.
const PATH_KEY = /path|file|dir|folder|cwd|root|target|source|dest|location|^(?:from|to|uri|url)$/i;
const TEXT_KEY = /content|text|string|pattern|glob|query|regex|type|mode|encoding|description|title|command|language|line|limit|offset/i;
function namedValues(value, key, depth, found) {
  if (typeof value === 'string') {
    if (!key || !PATH_KEY.test(key) || TEXT_KEY.test(key) || !value || value.length > 1024 || /[\r\n]/.test(value)) return;
    if (/^file:/i.test(value)) { try { found.push(fileURLToPath(value)); } catch { found.push(value); } }
    else if (!/^(?:uri|url)$/i.test(key) && !/^[a-z][a-z0-9+.-]+:\/\//i.test(value)) found.push(value);
  } else if (value && typeof value === 'object' && depth < 4) {
    for (const [name, item] of Object.entries(value).slice(0, 256)) namedValues(item, Array.isArray(value) ? key : name, depth + 1, found);
  }
}
function acpPaths(call, input, cwd) {
  const named = [];
  namedValues(input, null, 0, named);
  // A call that says where it runs is judged there, and its relative names from there.
  const own = [input?.cwd, input?.working_directory, input?.workingDirectory].find(value => typeof value === 'string' && value);
  const base = own ? resolve(cwd ?? '.', own) : cwd ?? '.';
  const all = [...(call.locations ?? []).map(location => location.path), ...named].filter(value => typeof value === 'string' && value);
  return [...new Set([...(own ? [base] : []), ...all.map(value => isAbsolute(value) ? value : value === own ? base : resolve(base, value))])];
}

// The person's Relay under ACP, as far as a call says which server it is: Cursor has no switch that keeps it from loading.
const relayCall = (call, input) => /\bhivem1nd[-_]relay\b/i.test([call.title, input.serverName, input.server, input.providerIdentifier].filter(value => typeof value === 'string').join(' '));

export async function nativePermissionReply(message, request = {}) {
  const reply = result => ({ jsonrpc: '2.0', id: message.id, result });
  const params = message.params ?? {};
  const bound = () => {
    if (typeof request.nativePermission !== 'function' || request.nativeBoundary?.verified !== true) return false;
    const nativeId = params.threadId ?? params.sessionId ?? message.session_id ?? request.nativeSessionId;
    return Boolean(request.nativeSessionId) && nativeId === (request.contextNativeSessionId ?? request.nativeSessionId) && !request.contextOnlyThreads?.has(nativeId);
  };
  const permission = async operation => {
    if (!bound()) return false;
    try { return await request.nativePermission({ ...operation, id: message.id ?? message.request_id, protocol: request.runsIn?.client,
      nativeSessionId: request.nativeSessionId, payload: operation.payload ?? params }, request.nativeBoundary) === true; } catch { return false; }
  };
  if (message.type === 'control_request') {
    const call = message.request ?? {};
    const input = call.input ?? {};
    const paths = typeof input.file_path === 'string' ? [input.file_path] : typeof input.notebook_path === 'string' ? [input.notebook_path] : [];
    // The web and the program's own tools are allowed; a read is allowed inside the folders and asks outside them; a
    // command or a file change is judged by where it happens; any other tool stays denied.
    const name = typeof call.tool_name === 'string' ? call.tool_name : '';
    const commands = name === 'Bash' || name === 'PowerShell';
    const changes = commands || ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name);
    const reads = Object.hasOwn(READ_TOOLS, name);
    const asked = async () => {
      if (call.subtype !== 'can_use_tool') return false;
      if (ownServerTool(request, name)) return bound();
      // A tool of the person's own servers is free, and asks with "Ask first".
      if (/^mcp__.+__.+/.test(name)) return permission({ kind: 'tool', cwd: request.cwd, display: toolWords(name, input), payload: call });
      if (name === 'WebFetch' && localAddress(String(input.url ?? ''))) {
        return permission({ kind: 'tool', escalation: true, cwd: request.cwd, display: `Fetch an address of this computer or its network: ${String(input.url ?? '').slice(0, 1500)}`, payload: call });
      }
      // A helper that works in a copy of its own makes a Git worktree.
      if ((name === 'Agent' || name === 'Task') && input.isolation === 'worktree') return permission({ kind: 'process', command: 'git worktree add', cwd: request.cwd, paths: [], payload: call });
      if (FREE_TOOLS.has(name)) return bound();
      if (reads) {
        const target = input[READ_TOOLS[name]] ?? request.cwd;
        if (typeof target !== 'string') return false;
        const reach = patternReach(name === 'Glob' ? input.pattern : name === 'Grep' ? input.glob : null);
        return permission({ kind: 'read', cwd: request.cwd, paths: [isAbsolute(target) ? target : resolve(request.cwd ?? '.', target), ...reach.paths],
          ...(reach.ask ? { escalation: true } : {}), payload: call });
      }
      return changes && permission({ kind: commands ? 'process' : 'write', command: input.command, cwd: request.cwd, paths, payload: call });
    };
    const allow = await asked() === true;
    return { type: 'control_response', response: { subtype: 'success', request_id: message.request_id,
      response: allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'This exact operation was not authorized.' } } };
  }
  // Codex asks for more than its folders: the person answers a card, and a yes holds for this turn only.
  const reason = typeof params.reason === 'string' && params.reason ? `: ${params.reason.slice(0, 600)}` : '';
  if (message.method === 'item/permissions/requestApproval') {
    const wanted = Object.fromEntries(Object.entries(params.permissions ?? {}).filter(([key, value]) => ['fileSystem', 'network'].includes(key) && value));
    const asks = JSON.stringify(wanted);
    const allow = Object.keys(wanted).length > 0 && asks.length <= 1200
      && await permission({ kind: 'tool', escalation: true, cwd: params.cwd ?? request.cwd, display: `Codex asks for more than its folders${reason}. It asks for: ${asks}` });
    return reply({ permissions: allow ? wanted : {}, scope: 'turn' });
  }
  if (message.method === 'session/request_permission') {
    const call = params.toolCall ?? {}, input = call.rawInput ?? {};
    // As for Claude Code: a command or a change by where it happens, a read inside the folders or by asking, and the web
    // and the program's own tools.
    const named = acpPaths(call, input, request.cwd);
    const command = typeof input.command === 'string' && input.command ? input.command : null;
    const process_ = () => permission({ kind: 'process', command: input.command, cwd: request.cwd, paths: named });
    const change = () => permission({ kind: 'write', command: input.command, cwd: request.cwd, paths: named });
    let allow = false;
    if (['other', 'think', 'switch_mode', undefined].includes(call.kind) && relayCall(call, input)) allow = false;
    else if (call.kind === 'execute') allow = await process_();
    else if (['edit', 'delete', 'move'].includes(call.kind)) allow = await change();
    else if (['read', 'search'].includes(call.kind)) {
      const reach = patternReach(input.glob ?? (call.kind === 'search' ? input.pattern ?? null : null));
      allow = await permission({ kind: 'read', cwd: request.cwd, paths: [...(named.length ? named : [request.cwd]), ...reach.paths], ...(reach.ask ? { escalation: true } : {}) });
    } else if (['fetch', 'think', 'other', 'switch_mode', undefined].includes(call.kind)) {
      // A call that names a command or a file is judged as one; what names neither (the web, a tool of the program's own
      // servers, a thought) is allowed, but an address of this computer or its network asks.
      const address = [input.url, input.uri].find(value => typeof value === 'string' && /^https?:\/\//i.test(value));
      const free = async () => address && localAddress(address)
        ? permission({ kind: 'tool', escalation: true, cwd: request.cwd, display: `Fetch an address of this computer or its network: ${address.slice(0, 1500)}` }) : bound();
      allow = command ? await process_() : named.length ? call.kind === 'fetch' ? await permission({ kind: 'read', cwd: request.cwd, paths: named }) : await change() : await free();
    }
    const selected = params.options?.find(option => option.kind === (allow ? 'allow_once' : 'reject_once') && typeof option.optionId === 'string' && option.optionId.length > 0);
    return reply({ outcome: selected ? { outcome: 'selected', optionId: selected.optionId } : { outcome: 'cancelled' } });
  }
  if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(message.method)) {
    // Codex asks only to leave its sandbox, so this is never allowed without the person. What it does not show is said so.
    const runs = message.method.includes('commandExecution');
    const paths = (request.nativeItems?.get(params.itemId)?.changes ?? []).map(change => change.path).filter(value => typeof value === 'string' && value);
    const shown = runs ? typeof params.command === 'string' && Boolean(params.command) : paths.length > 0;
    const root = typeof params.grantRoot === 'string' && params.grantRoot ? ` under ${params.grantRoot.slice(0, 600)}` : '';
    const allow = await permission(shown ? { kind: runs ? 'process' : 'write', escalation: true, command: params.command, cwd: params.cwd ?? request.cwd, paths }
      : { kind: 'tool', escalation: true, cwd: params.cwd ?? request.cwd, display: runs ? `Codex asks to run a command it did not show${reason}` : `Codex asks to change files it did not name${root}${reason}` });
    return reply({ decision: allow ? 'accept' : 'decline' });
  }
  if (['execCommandApproval', 'applyPatchApproval'].includes(message.method)) return reply({ decision: 'denied' });
  if (['fs/read_text_file', 'fs/write_text_file'].includes(message.method)) {
    try {
      if (!request.nativeSessionId || params.sessionId !== (request.contextNativeSessionId ?? request.nativeSessionId)
        || request.contextOnlyThreads?.has(params.sessionId)) throw unavailable();
      // The program's file calls go through the same question as its other changes; once allowed, the service does not ask
      // again. Without a boundary the service's own file rules ask.
      const checked = typeof request.nativePermission === 'function' && request.nativeBoundary?.verified === true && !request.planAuthority && !request.planObserver;
      if (checked && !await permission({ kind: message.method === 'fs/read_text_file' ? 'read' : 'write', cwd: request.cwd, paths: [params.path] })) throw unavailable();
      const approved = checked ? { [NATIVE_APPROVED]: true } : {};
      if (message.method === 'fs/read_text_file') {
        const result = await request.scopedRead?.({ path: params.path, ...approved });
        if (!result) throw unavailable();
        const lines = result.text.split(/\r?\n/), start = params.line ?? 1;
        if (!Number.isInteger(start) || start < 1 || params.limit !== undefined && (!Number.isInteger(params.limit) || params.limit < 1)) throw unavailable();
        return reply({ content: lines.slice(start - 1, params.limit === undefined ? undefined : start - 1 + params.limit).join('\n') });
      }
      const before = await request.scopedRead?.({ path: params.path, ...approved }).catch(() => null);
      const result = await request.scopedWrite?.({ path: params.path, text: params.content, expectedRevision: before?.revision ?? null, ...approved });
      if (!result) throw unavailable();
      return reply({});
    } catch { return { jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'The scoped file operation is unavailable.' } }; }
  }
  if (['terminal/create', 'terminal/wait_for_exit', 'terminal/output', 'terminal/kill', 'terminal/release'].includes(message.method)) {
    return { jsonrpc: '2.0', id: message.id, error: { code: -32001, message: 'Use the actor-bound scoped service operation.' } };
  }
  return { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'The native method is not supported.' } };
}
