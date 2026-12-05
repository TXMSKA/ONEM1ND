import path from 'node:path';
import { commandText } from './turns.mjs';
import { atomicWrite, readBytes } from './store.mjs';

// Where the turn of a session stands now (board 4-03b to 4-03e, 4-03j, 11-4): thinking, running a step, or writing its reply. It is read
// from the native messages the session already observes, as turns.mjs reads them after the turn. The state lives in memory and is
// shown through the live state: the step that runs (what it does, to which file or command) and how many steps the turn has taken. Only
// the command that runs is also kept in a local file, so that after a restart the recovery pass can say which command the restart cut
// (live.cut.what).
const FORMAT = 'onem1nd-turn-now-v1';
const EDITS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const READS = new Set(['Read', 'NotebookRead']);
const SEARCHES = new Set(['Grep', 'Glob', 'WebSearch', 'LS']);

const fileOf = context => path.join(context.paths.localDirectory, 'turn-now.json');
// The name of a file as the step says it: the last part of its path.
const baseName = value => String(value ?? '').split(/[\\/]/).filter(Boolean).at(-1) ?? '';
const step = (kind, name = '', command = null) => ({ kind, name: String(name ?? '').slice(0, 200), command });

// One tracker for every session of a service. `see` gives the new state when a message changed it, or null.
export function turnPhases() {
  const open = new Map();
  const stateOf = sessionId => { let state = open.get(sessionId); if (!state) open.set(sessionId, state = { tools: new Map(), answering: false, count: 0, shown: null }); return state; };
  const begin = (state, id, item) => {
    if (!state.tools.has(id)) state.count += 1;
    state.tools.set(id, item);
    state.answering = false;
  };
  const snapshot = state => {
    const running = [...state.tools.values()], last = running.at(-1) ?? null;
    return { phase: running.length ? 'running' : state.answering ? 'answering' : 'thinking', command: running.filter(item => item.command).at(-1)?.command ?? null,
      step: last ? { kind: last.kind, name: last.name } : null, steps: state.count };
  };
  const apply = (state, message) => {
    if (!message || typeof message !== 'object' || message.parent_tool_use_id) return;
    const method = message.method;
    if (method === 'item/started' || method === 'item/completed') {
      // Codex app-server
      const item = message.params?.item ?? {}, done = method === 'item/completed';
      if (!item.id) { if (item.type === 'agentMessage') state.answering = !done; return; }
      if (done) {
        if (item.type === 'agentMessage') state.answering = false;
        else if (item.type === 'reasoning') state.answering = false;
        else state.tools.delete(item.id);
        return;
      }
      if (item.type === 'commandExecution') { const command = commandText(item.command); begin(state, item.id, step('run', command, command)); }
      else if (item.type === 'fileChange') begin(state, item.id, step('edit', baseName(item.changes?.[0]?.path)));
      else if (item.type === 'webSearch') begin(state, item.id, step('search'));
      else if (item.type === 'mcpToolCall') begin(state, item.id, step('other', item.tool ?? item.server ?? 'tool', commandText(item.tool ?? '')));
      else if (item.type === 'agentMessage') state.answering = true;
      else if (item.type === 'reasoning') state.answering = false;
    } else if (method === 'item/agentMessage/delta') state.answering = true;
    else if (message.type === 'assistant') {
      // Claude stream-json: the blocks in the order they were written
      for (const block of message.message?.content ?? []) {
        if (block?.type === 'text' && block.text) state.answering = true;
        else if (block?.type === 'thinking') state.answering = false;
        else if (block?.type === 'tool_use' && typeof block.id === 'string') {
          const input = block.input ?? {}, name = block.name ?? '';
          if (name === 'Bash') { const command = commandText(input.command); begin(state, block.id, step('run', command, command)); }
          else if (EDITS.has(name)) begin(state, block.id, step('edit', baseName(input.file_path ?? input.notebook_path)));
          else if (READS.has(name)) begin(state, block.id, step('read', baseName(input.file_path ?? input.notebook_path), commandText(`${name} ${input.file_path ?? ''}`)));
          else if (SEARCHES.has(name)) begin(state, block.id, step('search', '', commandText(`${name} ${input.pattern ?? input.query ?? input.path ?? ''}`)));
          else begin(state, block.id, step('other', name, commandText(`${name} ${input.pattern ?? input.file_path ?? input.path ?? input.url ?? ''}`)));
        }
      }
    } else if (message.type === 'user') {
      for (const block of message.message?.content ?? []) if (block?.type === 'tool_result') state.tools.delete(block.tool_use_id);
      state.answering = false;
    } else if (method === 'session/update') {
      // Cursor ACP
      const update = message.params?.update ?? {};
      if (update.sessionUpdate === 'agent_message_chunk') state.answering = true;
      else if (update.sessionUpdate === 'agent_thought_chunk') state.answering = false;
      else if (update.sessionUpdate === 'tool_call' && update.toolCallId) {
        const file = baseName(update.content?.find?.(change => change?.path)?.path ?? update.locations?.[0]?.path);
        if (update.kind === 'edit') begin(state, update.toolCallId, step('edit', file));
        else if (update.kind === 'read') begin(state, update.toolCallId, step('read', file || baseName(update.title), commandText(update.title)));
        else if (update.kind === 'search') begin(state, update.toolCallId, step('search', '', commandText(update.title)));
        else if (update.kind === 'execute' || update.rawInput?.command) { const command = commandText(update.rawInput?.command ?? update.title); begin(state, update.toolCallId, step('run', command, command)); }
        else begin(state, update.toolCallId, step('other', update.title ?? update.kind ?? 'tool', commandText(update.title)));
      } else if (update.sessionUpdate === 'tool_call_update' && ['completed', 'failed'].includes(update.status)) state.tools.delete(update.toolCallId);
    }
  };
  return {
    see(sessionId, message) {
      const state = stateOf(sessionId);
      apply(state, message);
      const now = snapshot(state), shown = state.shown;
      if (shown && shown.phase === now.phase && shown.command === now.command && shown.steps === now.steps && shown.step?.kind === now.step?.kind && shown.step?.name === now.step?.name) return null;
      state.shown = now;
      return now;
    },
    current(sessionId) { return open.get(sessionId)?.shown ?? null; },
    // The turn is over: nothing runs. True when something was shown.
    clear(sessionId) { const had = Boolean(open.get(sessionId)?.shown); open.delete(sessionId); return had; },
  };
}

export const turnNowOf = (context, sessionId) => context.store?.turnPhases?.current(sessionId) ?? null;

// The commands running now, each with the session it runs in, kept in the local folder. One writer at a time.
export async function readRunning(context) {
  if (!context.paths?.localDirectory) return {};
  const bytes = await readBytes(context.store, fileOf(context)).catch(() => null);
  if (!bytes) return {};
  try { const value = JSON.parse(bytes); return value?.format === FORMAT && value.sessions && typeof value.sessions === 'object' ? value.sessions : {}; }
  catch { return {}; }
}

export async function keepRunning(context, sessionId, command, at) {
  if (!context.paths?.localDirectory || !context.store) return;
  const queue = context.store.turnNowWrites = (context.store.turnNowWrites ?? Promise.resolve()).catch(() => {}).then(async () => {
    const sessions = { ...await readRunning(context) };
    if (command) sessions[sessionId] = { command, at }; else if (sessionId in sessions) delete sessions[sessionId]; else return;
    await atomicWrite(context.store, fileOf(context), Buffer.from(`${JSON.stringify({ format: FORMAT, machine: context.paths.machine ?? null, sessions })}\n`));
  });
  await queue.catch(() => {});
}

// After the recovery pass has read the file the commands it names have no program behind them any more.
export async function forgetRunning(context) {
  if (!context.paths?.localDirectory || !context.store) return;
  await atomicWrite(context.store, fileOf(context), Buffer.from(`${JSON.stringify({ format: FORMAT, machine: context.paths.machine ?? null, sessions: {} })}\n`)).catch(() => {});
}
