// The process of one agent turn (B21b): what folds under the agent's final message. It is read from the native protocol messages
// the session already observes (Codex app-server items, Claude stream-json blocks, Cursor ACP updates): how long the turn took,
// a short line of its thinking, each tool it ran with its time and outcome, and each file it changed with the lines added and
// removed. Model prose is kept only as the bounded thinking line; command text and file paths are the agent's own actions.

const THOUGHT_MAX = 600;
const TOOLS_MAX = 40;
const FILES_MAX = 40;
const COMMAND_MAX = 200;

// A step of the browser tool a test runs in (board 4-08): a tool of a browser tool server, by the name of the tool or of its server.
// The name is the one the program reports: Claude's `mcp__<server>__<tool>`, Codex's server and tool, Cursor's title.
const BROWSER_TOOL = /(?:^|[^a-z])(?:browser|playwright|puppeteer|chrome[-_ ]?devtools)(?:[^a-z]|$)/i;
export const isBrowserTool = (...names) => names.some(name => typeof name === 'string' && BROWSER_TOOL.test(name));

const lines = text => typeof text === 'string' && text ? text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length : 0;

// A unified diff counts its own + and - lines; the headers of each file do not count.
function diffLines(diff) {
  let added = 0, removed = 0;
  for (const line of String(diff ?? '').split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added++;
    else if (line.startsWith('-')) removed++;
  }
  return { added, removed };
}

export const commandText = value => {
  const text = Array.isArray(value) ? value.join(' ') : typeof value === 'string' ? value : '';
  return text.replace(/\s+/g, ' ').trim().slice(0, COMMAND_MAX);
};

const atMs = value => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : null; };

// A turn ends on the native protocol's own end of turn.
export function endsTurn(message) {
  return message?.method === 'turn/completed' || message?.type === 'result' || Boolean(message?.result?.stopReason);
}

// Folds the observed messages of one turn. `entries` are { at, value } in the order they were observed.
export function foldTurn(entries = [], { effort = null, effortMode = null } = {}) {
  const tools = new Map(), files = new Map(), thought = [], browser = new Set();
  let startedAt = null, endedAt = null, stopped = false, failed = false;
  const tool = (id, patch) => { const known = tools.get(id) ?? { command: '', startedAt: null, endedAt: null, ok: null }; tools.set(id, { ...known, ...patch }); };
  const file = (name, added, removed) => {
    if (typeof name !== 'string' || !name) return;
    const known = files.get(name) ?? { path: name, added: 0, removed: 0 };
    files.set(name, { path: name, added: known.added + added, removed: known.removed + removed });
  };
  for (const { at, value: message } of entries) {
    const when = atMs(at);
    if (when !== null) { startedAt ??= when; endedAt = when; }
    if (!message || typeof message !== 'object') continue;
    // Codex app-server: items carry commands, file changes and reasoning.
    if (message.method === 'item/started' || message.method === 'item/completed') {
      const item = message.params?.item ?? {}, done = message.method === 'item/completed';
      if (item.type === 'commandExecution' && item.id) {
        tool(item.id, done ? { endedAt: when, ok: item.status ? item.status === 'completed' && (item.exitCode ?? 0) === 0 : (item.exitCode ?? 0) === 0,
          ...(Number.isFinite(item.durationMs) ? { ms: item.durationMs } : {}) } : { command: commandText(item.command), startedAt: when });
      } else if (item.type === 'mcpToolCall' && item.id && isBrowserTool(item.server, item.tool)) {
        browser.add(item.id);
      } else if (item.type === 'fileChange' && done) {
        for (const change of item.changes ?? []) { const { added, removed } = diffLines(change.diff); file(change.path, added, removed); }
      } else if (item.type === 'reasoning' && done) {
        const text = [item.summary, item.text, item.content].flat().filter(part => typeof part === 'string').join(' ');
        if (text) thought.push(text);
      }
    } else if (message.method === 'turn/completed') {
      const status = message.params?.turn?.status;
      if (status === 'interrupted') stopped = true; else if (status === 'failed') failed = true;
    } else if (message.type === 'assistant') {
      // Claude stream-json: thinking blocks and tool uses; their results arrive in the next user message.
      for (const block of message.message?.content ?? []) {
        if (block?.type === 'thinking' && typeof block.thinking === 'string') thought.push(block.thinking);
        if (block?.type !== 'tool_use' || typeof block.id !== 'string') continue;
        const input = block.input ?? {};
        if (isBrowserTool(block.name)) { browser.add(block.id); continue; }
        if (block.name === 'Bash') tool(block.id, { command: commandText(input.command), startedAt: when });
        else if (['Edit', 'MultiEdit', 'Write', 'NotebookEdit'].includes(block.name)) {
          const edits = block.name === 'MultiEdit' ? input.edits ?? [] : block.name === 'Write' ? [{ old_string: '', new_string: input.content }] : [{ old_string: input.old_string, new_string: input.new_string ?? input.new_source }];
          for (const edit of edits) file(input.file_path ?? input.notebook_path, lines(edit.new_string), lines(edit.old_string));
        } else tool(block.id, { command: commandText(`${block.name} ${input.pattern ?? input.file_path ?? input.path ?? input.url ?? ''}`), startedAt: when });
      }
    } else if (message.type === 'user') {
      for (const block of message.message?.content ?? []) if (block?.type === 'tool_result' && tools.has(block.tool_use_id)) tool(block.tool_use_id, { endedAt: when, ok: block.is_error !== true });
    } else if (message.type === 'result') {
      if (Number.isFinite(message.duration_ms) && startedAt !== null) startedAt = Math.min(startedAt, (endedAt ?? startedAt) - message.duration_ms);
      if (message.is_error === true || message.subtype === 'error_during_execution') failed = true;
    } else if (message.method === 'session/update') {
      // Cursor ACP: thought chunks and tool calls with their status.
      const update = message.params?.update ?? {};
      if (update.sessionUpdate === 'agent_thought_chunk' && typeof update.content?.text === 'string') thought.push(update.content.text);
      if (update.sessionUpdate === 'tool_call' && update.toolCallId && isBrowserTool(update.title, update.rawInput?.name, update.rawInput?.tool)) browser.add(update.toolCallId);
      else if (update.sessionUpdate === 'tool_call' && update.toolCallId) {
        if (update.kind === 'edit') for (const change of update.content ?? []) { if (change?.type === 'diff') file(change.path, lines(change.newText), lines(change.oldText)); }
        else tool(update.toolCallId, { command: commandText(update.rawInput?.command ?? update.title), startedAt: when });
      }
      if (update.sessionUpdate === 'tool_call_update' && tools.has(update.toolCallId) && ['completed', 'failed'].includes(update.status)) tool(update.toolCallId, { endedAt: when, ok: update.status === 'completed' });
    } else if (message.result?.stopReason === 'cancelled') stopped = true;
  }
  const ran = [...tools.values()].filter(item => item.command).slice(0, TOOLS_MAX).map(item => ({ command: item.command,
    ms: Number.isFinite(item.ms) ? item.ms : item.startedAt !== null && item.endedAt !== null ? Math.max(0, item.endedAt - item.startedAt) : null, ok: item.ok !== false }));
  const text = thought.join(' ').replace(/\s+/g, ' ').trim();
  return {
    effort, effortMode,
    startedAt: startedAt === null ? null : new Date(startedAt).toISOString(),
    endedAt: endedAt === null ? null : new Date(endedAt).toISOString(),
    ms: startedAt !== null && endedAt !== null ? Math.max(0, endedAt - startedAt) : null,
    thought: text.length > THOUGHT_MAX ? `${text.slice(0, THOUGHT_MAX - 1)}…` : text,
    tools: ran, files: [...files.values()].slice(0, FILES_MAX), browserSteps: browser.size, stopped, failed,
  };
}

// Collects the messages of the turn in progress for each session and folds them when the turn ends.
export function turnCollector() {
  const open = new Map();
  return {
    add(sessionId, at, value) {
      const entries = open.get(sessionId) ?? [];
      entries.push({ at, value }); open.set(sessionId, entries);
      if (!endsTurn(value)) return null;
      open.delete(sessionId);
      return entries;
    },
    pending(sessionId) { return open.get(sessionId) ?? []; },
  };
}
