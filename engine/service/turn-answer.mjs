// The turn comes back (N2, D1). What an agent program writes during a turn is posted in the chat that asked, unless the agent
// already answered there with its own tool: one question, one reply. A turn ONEM1ND opened to start the agent answers only
// when the agent read its messages in it; otherwise its words are held while another turn is still to come, and are the
// reply when none comes. The activity of the session follows the stream of the program, and a failure keeps its cause. What
// is kept here lives as long as the session: a session is a child of the service and ends with it.
import { maskSavedKeys } from './api-keys.mjs';

const TEXT_MAX = 200000;
const NATIVE_TEXT_MAX = 600;

const memory = context => (context.store.chatTurns ??= { asked: new Map(), replied: new Map(), delivered: new Map(), held: new Map() });

// A chat message reached an agent: the next end of turn of that agent answers in this chat.
export function noteChatTurn(context, unitId, chatId, body = null) {
  memory(context).asked.set(unitId, { chatId, at: context.now(), body });
}

// The agent answered in a chat with its own tool: its turn does not answer there a second time.
export function noteToolReply(context, unitId, chatId, body = null) {
  const { replied } = memory(context);
  const chats = replied.get(unitId) ?? new Map();
  replied.set(unitId, chats.set(chatId, { body, at: context.now() }));
}

// Whether the agent read messages through ONEM1ND's own tool during these messages of a turn. `server` is the name ONEM1ND
// gave its tool server in this session.
export function readMessages(entries = [], server = null) {
  if (!server) return false;
  const prefix = `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__`;
  return entries.some(({ value }) => value?.type === 'assistant' && !value.parent_tool_use_id
    && (value.message?.content ?? []).some(block => block?.type === 'tool_use' && [`${prefix}read_inbox`, `${prefix}history`].includes(block.name)));
}

// The parts the turn of an agent earned for its answer (a team it made, the clients it could not use). They belong to the chat the turn
// answers and go with the first message the turn posts in that chat, whatever the way it is posted (the words the turn wrote, or the
// agent's own send tool); a turn that posts none drops them.
export function notePart(context, unitId, ...parts) {
  const kept = (context.store.turnParts ??= new Map());
  const held = kept.get(unitId);
  kept.set(unitId, { chatId: held?.chatId ?? memory(context).asked.get(unitId)?.chatId ?? null, parts: [...(held?.parts ?? []), ...parts] });
}

// What the turn earned for a chat, left where it is: a message that may still be refused reads it, and takes it (`takeParts`) only once it is posted.
export function peekParts(context, unitId, chatId = undefined) {
  const held = context.store.turnParts?.get(unitId);
  if (!held || (chatId !== undefined && held.chatId !== null && held.chatId !== chatId)) return [];
  return held.parts;
}

// With a chat, only what the turn earned for that chat (or for no chat in particular) is given; without one, all of it.
export function takeParts(context, unitId, chatId = undefined) {
  const kept = context.store.turnParts;
  const held = kept?.get(unitId);
  if (!held || (chatId !== undefined && held.chatId !== null && held.chatId !== chatId)) return [];
  kept.delete(unitId);
  return held.parts;
}

// The agent was handed word that a message waits.
export function noteDelivery(context, unitId) {
  if (unitId) memory(context).delivered.set(unitId, context.now());
}

// When the agent was last handed word of the message it is asked about; null while the turn that gets it is still to come.
export function handedAt(context, unitId) {
  const { asked, delivered } = memory(context);
  const entry = asked.get(unitId), at = delivered.get(unitId);
  return entry && at !== undefined && at >= entry.at ? at : null;
}

export function holdAnswer(context, unitId, answer) {
  memory(context).held.set(unitId, answer);
}

export function heldAnswer(context, unitId) {
  return memory(context).held.get(unitId) ?? null;
}

export function dropHeld(context, unitId) {
  memory(context).held.delete(unitId);
}

// The message of a chat was answered by the held words: it does not stay asked.
export function settleAsked(context, unitId, chatId) {
  const { asked } = memory(context);
  if (asked.get(unitId)?.chatId === chatId) asked.delete(unitId);
}

// The session is over: nothing of it waits for a later one. What a message that arrives from now asks is not touched.
export function forgetTurns(context, unitId) {
  const kept = memory(context);
  for (const map of [kept.asked, kept.replied, kept.delivered, kept.held]) map.delete(unitId);
}

// What the end of a turn has to answer: the chat that asked and whether the tool already did. A message that arrived while
// the turn ran stays asked, so the turn that reads it answers too; one the tool answered after it arrived does not. With
// `unseen` the turn never had the message in front of it: it stays asked and the turn answers nothing.
export function takeChatTurn(context, unitId, startedAt, { unseen = false } = {}) {
  const { asked, replied } = memory(context);
  const entry = asked.get(unitId);
  const answered = replied.get(unitId);
  replied.delete(unitId);
  if (!entry) return null;
  const reply = answered?.get(entry.chatId);
  if (unseen && !reply) return { chatId: entry.chatId, answered: false, waiting: true };
  const during = reply ? entry.at > reply.at : Number.isFinite(startedAt) && entry.at > startedAt;
  if (!during) asked.delete(unitId);
  return { chatId: entry.chatId, answered: Boolean(reply), ...(entry.body ? { asked: entry.body } : {}), ...(reply?.body ? { reply: reply.body } : {}) };
}

// The words the program wrote in one turn, in each protocol the service drives. Thoughts, tool calls and the work of a
// subagent are not the answer.
export function turnText(entries = []) {
  const blocks = [];
  let chunks = '', result = '';
  for (const { value: message } of entries) {
    if (!message || typeof message !== 'object' || message.parent_tool_use_id) continue;
    if (message.type === 'assistant') {
      for (const block of message.message?.content ?? []) if (block?.type === 'text' && typeof block.text === 'string') blocks.push(block.text);
    } else if (message.type === 'result' && message.is_error !== true && typeof message.result === 'string') result = message.result;
    else if (message.method === 'item/completed' && message.params?.item?.type === 'agentMessage' && typeof message.params.item.text === 'string') blocks.push(message.params.item.text);
    else if (message.method === 'session/update' && message.params?.update?.sessionUpdate === 'agent_message_chunk') chunks += message.params.update.content?.text ?? '';
  }
  const text = (blocks.map(block => block.trim()).filter(Boolean).join('\n\n') || chunks.trim() || result.trim());
  return text.length > TEXT_MAX ? `${text.slice(0, TEXT_MAX - 1)}…` : text;
}

// The first thing a program does in a turn: from here until the end of turn the session is working.
export function opensWork(message) {
  return message?.type === 'assistant' || message?.method === 'item/started' || message?.method === 'item/completed'
    || message?.method === 'turn/started' || message?.method === 'session/update';
}

const CAUSES = [
  ['usage_limit', /usage limit|usage_limit|usagelimit|rate.?limit|quota (?:exceeded|exhausted)|limit reached|too many requests|\b429\b/i],
  ['client_signed_out', /not logged in|please (?:run )?\/login|requires\s+openai\s+auth|invalid api key|authentication[_ ]error|not authenticated|unauthorized|oauth token (?:has )?expired|\b401\b/i],
  ['network_unavailable', /ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|getaddrinfo|fetch failed|network (?:error|is unreachable)|unable to connect|connection error|stream disconnected/i],
  ['client_not_found', /ENOENT.*spawn|spawn .*ENOENT|is not recognized as|command not found/i],
];

// The cause a text of the program names, or null when it names none of the known ones.
export function causeOf(text) {
  const value = String(text ?? '');
  return CAUSES.find(([, pattern]) => pattern.test(value))?.[0] ?? null;
}

// The reset hour a limit message carries: Claude Code ends its line with the epoch second after a bar, Codex and others may
// give an ISO time.
export function resetOf(text) {
  const value = String(text ?? '');
  const epoch = /\|(\d{10})\b/.exec(value)?.[1] ?? /"resets?_?[aA]t"\s*:\s*(\d{10})\b/.exec(value)?.[1];
  if (epoch) return new Date(Number(epoch) * 1000).toISOString();
  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))/.exec(value)?.[1];
  return iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : null;
}

// The error text of the program, bounded and without anything that looks like a secret or is a saved API key (QA2-A finding 1).
export function nativeText(text) {
  const value = maskSavedKeys(String(text ?? '')).replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\b(?:Bearer|Bootstrap)\s+\S+/gi, '[redacted]')
    .replace(/\b(?:sk|sess|key|ghp|gho)-?[A-Za-z0-9_-]{12,}/g, '[redacted]')
    .replace(/((?:token|password|secret|api[_-]?key|authorization)["']?\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,}\n]+)/gi, '$1[redacted]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[redacted]')
    .trim();
  return value.length > NATIVE_TEXT_MAX ? value.slice(-NATIVE_TEXT_MAX) : value;
}

// What a program said that is an error: its error output, and of its protocol only the errors, never the conversation.
export function errorWords(stderr, stdout) {
  const words = [String(stderr ?? '')];
  for (const line of String(stdout ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { if (!line.trimStart().startsWith('{')) words.push(line); continue; }
    if (typeof message?.error?.message === 'string') words.push(message.error.message);
    if (message?.type === 'result' && message.is_error === true && typeof message.result === 'string') words.push(message.result);
  }
  return words.filter(Boolean).join('\n');
}

// How one turn failed, from the end of turn each protocol sends; null for a turn that ended well or was stopped.
export function turnFailure(entries = []) {
  for (const { value: message } of [...entries].reverse()) {
    let text = null;
    if (message?.type === 'result' && (message.is_error === true || message.subtype === 'error_during_execution')) {
      text = [message.result, ...(Array.isArray(message.errors) ? message.errors : []), message.api_error_status].filter(Boolean).join(' ') || message.subtype;
    } else if (message?.method === 'turn/completed' && message.params?.turn?.status === 'failed') {
      const error = message.params.turn.error ?? {};
      text = [error.message, typeof error.codexErrorInfo === 'string' ? error.codexErrorInfo : JSON.stringify(error.codexErrorInfo ?? ''), error.additionalDetails].filter(value => value && value !== '""').join(' ') || 'turn failed';
    } else if (message?.error && message.id !== undefined && !message.method) {
      text = [message.error.message, JSON.stringify(message.error.data ?? '')].filter(value => value && value !== '""').join(' ');
    }
    if (text === null) continue;
    const code = causeOf(text) ?? 'turn_failed';
    return { code, text: nativeText(text), resetAt: code === 'usage_limit' ? resetOf(text) : null };
  }
  return null;
}
