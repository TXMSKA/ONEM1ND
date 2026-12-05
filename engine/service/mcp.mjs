import { listDurableDirectory, readDurableFile } from '../relan/durable-files.mjs';
import { PRODUCT_VERSION } from '../version.mjs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { admitMessage } from '../sync/limits.mjs';
import { noteSync, openSync, stageTransaction } from '../sync/store.mjs';
import { CoreError, ROLES, canonicalJson, hashBytes, isUuid, parseTaskId, parseUnitId, uuidV8 } from './identity.mjs';
import { safeError } from './security.mjs';
import { readEditor, locateEditor, addNode, updateNode, removeNode, replaceRange, replyComment, requireAttachment, createBoard, createText } from './editors.mjs';
import { publishDomainEvents } from './events.mjs';
import { readApproval, requestApproval } from './approvals.mjs';
import { completeSessionTask, ownsSessionExecution } from './adapters.mjs';
import { assertGitCapability, assertReadableInScope, readScopedFile, requestScopedGit, runScopedGit, verifiedSessionScope, writeScopedFile } from './file-access.mjs';
import { carryHostConversation } from '../relay/carry-over.mjs';
import { recordActivity } from './watch.mjs';
import { atomicWrite, commitTransaction, readBytes, revisionOf, withLocalChanges, withReceipt } from './store.mjs';
import { LYRA_ASKS, lyraToolDefinitions, validateLyraInput } from './lyra.mjs';
import { paginate, readCollection, readDetail, readProjection, viewBatch } from './projection.mjs';
import { postMailbox, readMailbox } from './chats.mjs';
import { loadTask } from './tasks.mjs';
import { customRoleText } from './state.mjs';
import { additionsForUnit, readScopedAdditions } from './additions.mjs';
import { openInApp } from './app-bridge.mjs';
import { assertPlanActor, callPlanTool, planToolSchemas, planBindingForSession, planFileTool, assertOrdinaryRunSend, readPlanInbox } from './runs.mjs';
import { readCanvasContext, readCanvasNote } from './canvas-connections.mjs';
import { assertOverseerCreation, createConversation, createConversationGroup } from './conversations.mjs';
import { createTeam } from './teams.mjs';
import { BROWSER_TOOLS, browserToolSchemas, callBrowserTool } from './browser-tools.mjs';
import { noteToolReply } from './turn-answer.mjs';
import { createAsk, readAskStatus, readGrantedFile, requestRead } from './asks.mjs';
import { ensureKeyMasking, maskSavedKeysDeep } from './api-keys.mjs';

// What an agent sends through a tool is cut of every saved API key before it is checked, stored or shown (package G1 follow-up):
// the three ways in are `dispatch`/`callTool` (the agents of programs), `callLocalTool` (the local model) and runs.mjs `callPlanTool`.
async function withoutSavedKeys(context, value) {
  await ensureKeyMasking(context);
  return maskSavedKeysDeep(value);
}

const PROTOCOL = '2025-03-26';
const MUTATIONS = new Set(['blueprint_create', 'void_create', 'blueprint_add_node', 'blueprint_update_node', 'blueprint_remove_node', 'blueprint_reply_comment', 'void_replace_range', 'void_reply_comment']);

export function localToolNames(context) {
  return lyraToolDefinitions().filter(tool => context.localPlanBinding?.unitId !== null || tool.name.startsWith('plan_') || ['m1nd_read', 'file_read', 'file_write'].includes(tool.name)).filter(tool => !tool.name.startsWith('plan_') || tool.name === 'plan_propose'
    || context.localPlanBinding && (tool.name !== 'plan_dispatch' || context.localPlanBinding.lead === true)).filter(tool => tool.name !== 'plan_propose'
    || !context.localPlanBinding && context.localLead === true).filter(tool => !['conversation_create', 'canvas_group_create', 'team_create'].includes(tool.name)
      || context.localCreation === true).map(tool => tool.name).reduce(fitToLyra(context), []);
}

// Lyra takes at most 16 tools in one turn (Lyra packages/service/src/tools.ts:38 `toolSelection ... .max(16)` and :134 `select`, which refuses `true`
// when the app has more than 16; ONEM1ND's own check is `boundedRequest` in lyra.mjs). Each local agent gets what its role needs within that: every
// tool its role has, and the five of the browser (decision 12 addition) unless that is more than 16. Then the least needed go first. The Overseer, which
// creates teams and does not test pages, gives up the browser first; an agent of a plan gives up the direct messages (the plan's own send and read are
// the same) and the asking and granting of folders, which a conversation agent has, and last its ask_person.
export const LYRA_TURN_TOOLS = 16;
const GIVE_UP_CREATOR = ['browser', 'read_granted', 'ask_status', 'read_request'];
const GIVE_UP_PLAN = ['message_send', 'message_read', 'read_granted', 'ask_status', 'read_request', 'ask_person'];
const GIVE_UP_AGENT = ['read_granted', 'ask_status', 'read_request'];
function fitToLyra(context) {
  let dropped = null;
  return (kept, name, index, all) => {
    if (dropped === null) {
      const order = context.localCreation === true ? GIVE_UP_CREATOR : context.localPlanBinding ? GIVE_UP_PLAN : GIVE_UP_AGENT;
      dropped = new Set();
      // The browser goes whole or not at all: five tools that do not work together are no use.
      for (const candidate of order) { if (all.length - dropped.size <= LYRA_TURN_TOOLS) break; for (const name of candidate === 'browser' ? BROWSER_TOOLS : [candidate]) if (all.includes(name)) dropped.add(name); }
    }
    if (!dropped.has(name)) kept.push(name);
    return kept;
  };
}

function localText(value) {
  return String(value).replace(/(?:-----BEGIN [^-]*PRIVATE KEY-----)[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----)/g, '[redacted]')
    .replace(/(["']?(?:[A-Za-z_][\w.-]*(?:token|password|secret|api[_-]?key)|token|password|secret|api[_-]?key)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,}\r\n]+)/gi, '$1[redacted]')
    .replace(/\b(?:Bearer|Bootstrap)\s+[A-Za-z0-9_-]+/gi, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{43}\b/g, '[redacted]');
}

function localOutput(value) {
  if (typeof value === 'string') return localText(value).slice(0, 8000);
  const result = JSON.parse(JSON.stringify(value));
  const sanitize = record => {
    if (!record || typeof record !== 'object') return;
    for (const [key, child] of Object.entries(record)) {
      if (typeof child === 'string') record[key] = /token|password|secret|api[_-]?key/i.test(key) ? '[redacted]' : localText(child);
      else sanitize(child);
    }
  };
  sanitize(result);
  let output = JSON.stringify(result);
  for (const key of ['text', 'excerpt', 'body']) {
    if (output.length <= 8000 || typeof result[key] !== 'string') continue;
    let low = 0, high = result[key].length, text = result[key];
    while (low < high) {
      const end = Math.ceil((low + high) / 2);
      result[key] = text.slice(0, end);
      if (JSON.stringify(result).length <= 8000) low = end; else high = end - 1;
    }
    result[key] = text.slice(0, low);
    if (key === 'text' && Number.isInteger(result.start)) result.end = result.start + result.text.length;
    output = JSON.stringify(result);
  }
  return output.length <= 8000 ? output : JSON.stringify({ error: 'result_too_large' });
}

// Both schema validation and ownership run again here, even if the upstream service validated input.
export async function callLocalTool(context, registration, event, signal) {
  if (event && typeof event === 'object' && event.input !== undefined) event = { ...event, input: await withoutSavedKeys(context, event.input) };
  const verify =() => context.localPlanBinding?.role ? assertPlanActor(context, context.localPlanBinding.runId) : verifiedSessionScope(context);
  await verify();
  if (registration.client !== 'lyra' || registration.machine !== context.paths.machine
    || registration.unitId !== context.principal.unitId || registration.sessionId !== context.principal.sessionId) throw new CoreError(403, 'forbidden', 'The local callback cannot change its actor.');
  if (context.localAppLive && !await context.localAppLive()) throw new CoreError(403, 'lyra_revoked', 'The local application permission is unavailable.');
  if (!isUuid(event?.id) || !localToolNames(context).includes(event.name) || !['allowed', 'ask'].includes(event.permission)) throw new CoreError(403, 'forbidden', 'This tool is unavailable to the local actor.');
  const args = validateLyraInput(event.name, event.input);
  const tool = lyraToolDefinitions().find(item => item.name === event.name);
  if (['conversation_create', 'canvas_group_create', 'team_create'].includes(event.name)) {
    try {
      signal?.throwIfAborted();
      await assertOverseerCreation(context, event.name === 'team_create' ? null : args); // a team's members are not canvas references
      return await transactLegacy(context, `lyra/${event.name}`, args, registration, 'local', async () => {
        if (!await approveLocalTool(context, tool, args, args.requestId, signal)) return { error: 'denied', ...(event.permission === 'ask' ? { decision: 'once' } : {}) };
        await verify(); signal?.throwIfAborted();
        const result = await executeLocalTool(context, registration, event.name, args, event.id, signal);
        return { output: localOutput(result), ...(event.permission === 'ask' ? { decision: 'once' } : {}) };
      });
    } catch (error) { return { output: localOutput(safeError(error, args.requestId)), error: 'failed' }; }
  }
  if (event.name.startsWith('plan_') && event.name !== 'plan_propose') {
    const binding = context.localPlanBinding;
    if (!binding || args.runId !== binding.runId || args.attemptId && args.attemptId !== binding.attemptId
      || binding.unitId !== registration.unitId || binding.sessionId !== registration.sessionId) throw new CoreError(403, 'forbidden', 'The plan belongs to another actor.');
    if (typeof binding.tools?.[event.name] !== 'function') return { error: 'unavailable' };
  }
  const value = await transactLegacy(context, `lyra/${event.name}`, { ...args, requestId: event.id }, registration, 'local', async () => {
    try {
      signal?.throwIfAborted();
      // An ask is itself the person's decision in the conversation; it needs no approval of its own.
      if (!context.localPlanBinding && !LYRA_ASKS.includes(event.name) && (tool.effect !== 'read' || event.permission === 'ask')) {
        if (!await approveLocalTool(context, tool, args, event.id, signal)) return { error: 'denied', ...(event.permission === 'ask' ? { decision: 'once' } : {}) };
      }
      await verify(); signal?.throwIfAborted();
      if (context.localAppLive && !await context.localAppLive()) return { error: 'unavailable' };
      let result;
      for (;;) {
        try { result = await executeLocalTool(context, registration, event.name, args, event.id, signal); break; }
        catch (error) {
          if (error.code !== 'outside_scope' || !isUuid(error.details?.approvalId) || args.approvalId) throw error;
          if (!await waitLocalApproval(context, error.details.approvalId, signal)) return { error: 'denied', ...(event.permission === 'ask' ? { decision: 'once' } : {}) };
          args.approvalId = error.details.approvalId;
          signal?.throwIfAborted(); await verify();
        }
      }
      return { output: localOutput(result),
        ...(event.permission === 'ask' ? { decision: 'once' } : {}) };
    } catch { return { error: 'failed' }; }
  });
  return value;
}

async function approveLocalTool(context, tool, args, id, signal) {
  // The exact proposed data remains readable in the approval pattern. It cannot select a file callback.
  const preview = canonicalJson(args).replaceAll('\\', '%5C').replaceAll('/', '%2F').replaceAll('?', '%3F').replaceAll('*', '%2A');
  const requested = await requestApproval(context, { action: 'file.write', alwaysAllowed: false, operationId: id,
    display: `${tool.title.en} / ${tool.title.es}`,
    pattern: { resource: `lyra:${id}:${hashBytes(Buffer.from(canonicalJson(args)))}`, path: `${tool.name}/${localText(preview)}` } });
  return waitLocalApproval(context, requested.approval.id, signal);
}

async function waitLocalApproval(context, id, signal) {
  // A turn that is stopped leaves no card waiting: the listener is set before the first check, and every way out that is
  // not the person's answer closes the card.
  const cancel = () => import('./approvals.mjs').then(module => module.cancelApproval(context, id)).catch(() => {});
  signal?.addEventListener('abort', cancel, { once: true });
  let answered = false;
  try {
  const deadline = context.nativeApprovalTimeoutMs ? Date.now() + context.nativeApprovalTimeoutMs : Infinity;
  for (;;) {
    signal?.throwIfAborted();
    const plan = context.localPlanBinding?.role ? await assertPlanActor(context, context.localPlanBinding.runId) : null;
    if (!plan) await verifiedSessionScope(context);
    if (context.localAppLive && !await context.localAppLive()) return false;
    const approval = await readApproval(context, id);
    if (approval.unitId !== (plan?.actorId ?? context.principal.unitId) || approval.sessionId !== context.principal.sessionId
      || Date.parse(approval.expiresAt) <= context.now() || Date.now() >= deadline) return false;
    if (!['pending', 'answering'].includes(approval.state)) { answered = true; return approval.state === 'approved'; }
    await new Promise(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, 25); signal?.addEventListener('abort', finish, { once: true });
    });
  }
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!answered) await cancel();
  }
}

// The tools of the hidden browser, for an agent of a program and for the local model: the folders a file address may name are the session's.
export function runBrowserTool(context, actor, name, args) {
  const inFolders = file => assertReadableInScope({ ...context, principal: { audience: 'agent', unitId: actor.unitId, sessionId: actor.sessionId, client: actor.client } }, file).then(() => true, () => false);
  return callBrowserTool(context, { unitId: actor.unitId, sessionId: actor.sessionId }, name, args, { inFolders });
}

async function executeLocalTool(context, registration, name, args, id, signal) {
  if (BROWSER_TOOLS.includes(name)) return runBrowserTool(context, { unitId: registration.unitId, sessionId: registration.sessionId, client: registration.client }, name, args);
  if (name === 'conversation_create') return createConversation(context, args);
  if (name === 'canvas_group_create') return createConversationGroup(context, args);
  if (name === 'team_create') return createTeam(context, args);
  if (name === 'message_send') await assertOrdinaryRunSend(context);
  if (context.localPlanBinding?.role && name === 'm1nd_read') {
    const binding = await assertPlanActor(context, context.localPlanBinding.runId);
    const { readPlanRecord, publicPlan } = await import('./plans.mjs');
    const { readRunRecord } = await import('./runs.mjs');
    const run = (await readRunRecord(context, binding.runId)).record;
    if (args.resourceId === 'inbox') return readPlanInbox(context, args);
    if (args.resourceId !== 'plan') throw new CoreError(403, 'forbidden', 'The resource is outside this plan actor.');
    return publicPlan((await readPlanRecord(context, run.planId)).record);
  }
  if (name === 'file_read') {
    const file = context.localPlanBinding?.role ? await planFileTool(context, 'file_read', { ...args, requestId: id }) : await readScopedFile(context, { ...args, requestId: id });
    return { revision: file.revision, start: args.start, end: Math.min(args.end, file.text.length), text: file.text.slice(args.start, args.end) };
  }
  if (name === 'file_write') return context.localPlanBinding?.role ? planFileTool(context, 'file_write', { ...args, requestId: id }) : writeScopedFile(context, { ...args, requestId: id });
  if (name === 'message_read' && context.localPlanBinding) return callPlanTool(context, 'plan_read', { runId: context.localPlanBinding.runId, messageIds: args.messageIds, requestId: id });
  if (name === 'message_read') return readMailbox(context, registration.unitId, args);
  if (name === 'message_send') {
    const batch = viewBatch(context);
    for (const unitId of args.recipientIds) await batch.detail('units', unitId);
    const messages = [];
    for (const unitId of args.recipientIds) {
      signal?.throwIfAborted(); await verifiedSessionScope(context);
      const key = uuidV8(['lyra-send', registration.sessionId, id, unitId]);
      const sent = await withReceipt(context.store, { principal: registration.sessionId, key, method: 'POST', path: `/lyra/mailboxes/${unitId}`,
        body: { text: args.text }, requestId: key }, receipt => postMailbox({ ...context, receipt }, unitId, { body: args.text, subject: 'Message' }));
      messages.push({ recipientId: unitId, messageId: sent.replayed ? sent.body.id : sent.message.id });
    }
    return { messages };
  }
  if (name === 'plan_propose') return (await import('./plans.mjs')).proposePlan(context, args);
  if (['ask_person', 'read_request', 'ask_status', 'read_granted'].includes(name)) {
    const agent = { ...context, principal: { audience: 'agent', unitId: registration.unitId, sessionId: registration.sessionId } };
    if (name === 'ask_person') return createAsk(agent, { ...args, requestId: args.requestId ?? id });
    if (name === 'read_request') return requestRead(agent, { ...args, requestId: args.requestId ?? id });
    if (name === 'ask_status') return readAskStatus(agent, args.askId, { offset: args.offset, limit: args.limit });
    return readGrantedFile(agent, args);
  }
  if (name.startsWith('plan_')) return context.localPlanBinding.tools[name](args, { actor: context.principal, signal });
  return readLocalResource(context, registration, args);
}

async function readLocalResource(context, registration, args) {
  const scope = await verifiedSessionScope(context);
  if (['notes', 'connections'].includes(args.resourceId)) {
    const canvas = await readCanvasContext(context);
    return args.resourceId === 'notes' ? canvas.notes : canvas.handoffs;
  }
  if (args.resourceId.startsWith('note:')) return readCanvasNote(context, args.resourceId.slice(5));
  if (args.resourceId === `unit:${registration.unitId}`) {
    const unit = await readDetail(context, 'units', registration.unitId);
    return { id: unit.id, role: unit.role, leadId: unit.leadId, clusterId: unit.clusterId, status: unit.status, runsIn: unit.runsIn };
  }
  if (args.resourceId === 'inbox') {
    const page = await readCollection(context, 'messages', { mailboxId: registration.unitId, limit: Math.min(args.limit ?? 4, 4), cursor: args.cursor ?? null });
    return { items: page.items.filter(message => message.toId === registration.unitId).map(message => ({ id: message.id, fromId: message.fromId, subject: message.subject, body: message.body.slice(0, 1200) })), nextCursor: page.nextCursor };
  }
  if (args.resourceId === 'tasks' || args.resourceId === 'content') {
    const items = args.resourceId === 'tasks' ? (await readProjection(context)).tasks.filter(task => task.toId === registration.unitId)
      .map(task => ({ id: task.id, title: task.title, resourceId: `task:${task.id}` }))
      : (await additionsForUnit(context, registration.unitId)).filter(item => scope.contentScope.additionIds.includes(item.record.id))
        .map(item => ({ id: item.record.id, title: item.record.title, resourceId: `content:${item.record.id}` }));
    return paginate(items, { limit: Math.min(args.limit ?? 10, 10), cursor: args.cursor ?? null, filters: { resourceId: args.resourceId }, snapshot: canonicalJson(items) });
  }
  if (args.resourceId === 'rules' || args.resourceId === 'role') {
    const unit = await readDetail(context, 'units', registration.unitId);
    if (!ROLES.includes(unit.role)) throw new CoreError(403, 'forbidden', 'The role is unavailable.');
    if (args.resourceId === 'role' && unit.role === 'custom') {
      await verifiedSessionScope(context);
      return { resourceId: args.resourceId, excerpt: customRoleText({ name: unit.roleName, description: unit.roleDescription }).slice(0, 7000) };
    }
    const file = args.resourceId === 'rules' ? path.join(context.paths.mind, 'rules.md') : path.join(context.paths.mind, 'roles', `${unit.role}.md`);
    const bytes = await readDurableFile(file, { store: { confineRoot: context.paths.mind }, validate(state) {
      if (!state.isFile() || state.nlink !== 1 || state.size > 1048576) throw new CoreError(413, 'body_too_large', 'The role text exceeds its bound.');
    } });
    if (bytes === null) throw Object.assign(new Error('Role text is absent.'), { code: 'ENOENT' });
    await verifiedSessionScope(context);
    return { resourceId: args.resourceId, excerpt: bytes.toString('utf8').slice(0, 7000) };
  }
  if (args.resourceId.startsWith('task:')) {
    const task = await loadTask(context, parseTaskId(args.resourceId.slice(5)).id);
    if (task.toId !== registration.unitId) throw new CoreError(403, 'forbidden', 'The task belongs to another actor.');
    return { id: task.id, title: task.title, status: task.status, body: task.body };
  }
  if (args.resourceId.startsWith('editor:')) {
    const resourceId = args.resourceId.slice(7);
    if (!isUuid(resourceId)) throw new CoreError(422, 'invalid_body', 'The resource identifier is invalid.');
    await requireAttachment(context, resourceId);
    const editor = await readEditor(context, resourceId);
    return { resourceId, kind: editor.kind, title: editor.title, revision: editor.revision, excerpt: JSON.stringify(editor.document).slice(0, 7000) };
  }
  if (args.resourceId.startsWith('content:')) {
    const parts = args.resourceId.slice(8).split('/'), additionId = parts.shift();
    if (!isUuid(additionId) || !scope.contentScope.additionIds.includes(additionId)) throw new CoreError(403, 'forbidden', 'The content is outside this actor scope.');
    const additions = await readScopedAdditions(context, registration);
    const addition = additions.find(item => item.addition.id === additionId);
    if (!parts.length) return addition?.files.map(file => ({ path: file.path, resourceId: `content:${additionId}/${file.path}` }));
    const file = addition?.files.find(file => file.path === parts.join('/'));
    if (!file) throw new CoreError(404, 'not_found', 'The content is unavailable.');
    if (/^(?:\.env(?:\..*)?|.*\.(?:key|pem|p12|pfx)|credentials(?:\..*)?)$/i.test(path.basename(file.path))) return { keys: [] };
    return Buffer.from(file.bytesBase64, 'base64').toString('utf8').slice(0, 7000);
  }
  throw new CoreError(403, 'forbidden', 'The resource is outside this actor scope.');
}

function tool(name, description, properties, required) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

const resourceId = { type: 'string', format: 'uuid', maxLength: 36 };
const label = { type: 'string', maxLength: 180 };
const revision = { type: 'string', format: 'hash', maxLength: 64 };
const requestId = { type: 'string', format: 'uuid', maxLength: 36 };
const text = { type: 'string', maxLength: 10000 };
const documentTitle = { type: 'string', minLength: 1, maxLength: 120 };
const canvasPosition = { type: 'object', properties: { x: { type: 'number', minimum: -100000, maximum: 100000 }, y: { type: 'number', minimum: -100000, maximum: 100000 } }, required: ['x', 'y'], additionalProperties: false };
const agentChoice = { anyOf: [{ type: 'string', enum: ['same-as-overseer'] }, { type: 'object', properties: {
  client: { type: 'string', maxLength: 32 }, model: { type: 'string', maxLength: 256 }, effort: { type: ['string', 'null'], maxLength: 64 },
  mode: { type: ['string', 'null'], maxLength: 32 }, account: { type: 'string', maxLength: 80 },
}, required: ['client', 'model', 'effort', 'mode'], additionalProperties: false }] };

export function toolSchemas() {
  return [
    tool('conversation_create', 'Create one Ready conversation as the registered Overseer on its owner. Inherit its agent by default. Reuse requestId after a lost response; completed calls remain created if a later team call fails. This does not launch work.', {
      templateId: { type: 'string', minLength: 1, maxLength: 60 }, templateRevision: revision, repositoryId: { type: 'string', maxLength: 80 },
      agentChoice, leadId: { type: ['string', 'null'], maxLength: 256 }, position: canvasPosition,
      expectedLayoutRevision: revision, expectedRepositoryRevision: revision, requestId,
    }, ['templateId', 'requestId']),
    tool('canvas_group_create', 'Create one persisted visual frame as the registered Overseer. Members are canonical typed references; grouping changes no workspace or execution authority. Retry the same requestId after failure without recreating earlier conversations.', {
      title: { type: 'string', minLength: 1, maxLength: 240 }, members: { type: 'array', maxItems: 255, items: { type: 'string', maxLength: 300 } },
      position: canvasPosition, expectedLayoutRevision: revision, requestId,
    }, ['title', 'members', 'requestId']),
    tool('team_create', 'Create a team as the registered Overseer: one agent for each member and the group chat that holds them, with its lead (the member at position leader, the first by default). Name a client only when the person asked for it; one that is not connected refuses the whole call, nothing is made, and the refusal names the clients that are connected: tell the person which. Reuse requestId after a lost response. This does not launch work.', {
      title: { type: 'string', minLength: 1, maxLength: 240 }, requestId, leader: { type: 'integer', minimum: 0, maximum: 11 },
      members: { type: 'array', minItems: 2, maxItems: 12, items: { type: 'object', properties: { templateId: { type: 'string', minLength: 1, maxLength: 60 }, name: { type: 'string', minLength: 1, maxLength: 128 },
        client: { type: 'string', enum: ['claude', 'codex', 'cursor', 'lyra'] } }, required: ['templateId'], additionalProperties: false } },
    }, ['title', 'members', 'requestId']),
    tool('canvas_context', 'List the handoff recipients and note references attached to this owned agent. Connections grant no execution or file authority.', {}, []),
    tool('canvas_note_read', 'Read one plain-text note attached to this owned agent.', { noteId: resourceId }, ['noteId']),
    ...planToolSchemas(),
    tool('plan_propose', 'Propose a plan to the person as a draft card in the chat of the cluster this agent leads. Nothing is built or sent; new tasks go to the lead until the person changes them. Match each task to the protocols that fit it (protocol_list) and name them in its protocols: the person ticks which stay.', { clusterId: resourceId, title: { type: 'string', maxLength: 240 }, branch: { type: 'string', maxLength: 240 },
      tasks: { type: 'array', maxItems: 50, items: { type: 'object' } }, requestId }, ['clusterId', 'title', 'tasks']),
    tool('native_permission', 'Resolve one exact native file or process permission for this owned actor.', { toolName: label, input: { type: 'object' }, cwd: { type: 'string', maxLength: 4096 }, requestId }, ['toolName', 'input', 'cwd', 'requestId']),
    tool('file_read', 'Read one bounded file through the owned session scope.', { path: { type: 'string', maxLength: 4096 }, approvalId: requestId }, ['path']),
    tool('file_write', 'Write one reviewed file through the owned session scope.', { path: { type: 'string', maxLength: 4096 }, text: { type: 'string', maxLength: 1000000 }, expectedRevision: revision, approvalId: requestId, requestId }, ['path', 'text', 'requestId']),
    tool('git_execute', 'Execute one separately approved scoped Git instruction.', { intentId: requestId, requestId }, ['intentId', 'requestId']),
    tool('git_request', 'Request a separate explicit instruction for one reviewed scoped commit or push.', { action: { type: 'string', enum: ['git.commit', 'git.push'] }, repository: { type: 'string', maxLength: 4096 }, branch: label,
      paths: { type: 'array', maxItems: 256, items: { type: 'string', maxLength: 4096 } }, message: { type: 'string', maxLength: 10000 }, remote: label, requestId }, ['action', 'repository', 'branch', 'paths', 'requestId']),
    tool('session_open', 'Ask the person to open one connected CLI for a registered unit on this device.', { client: { type: 'string', enum: ['claude', 'codex', 'cursor'], maxLength: 32 }, machine: label, unitId: { type: 'string', maxLength: 256 }, runMode: { type: 'string', enum: ['task', 'chat'] }, taskId: { type: ['string', 'null'], maxLength: 256 }, requestId }, ['client', 'machine', 'unitId', 'runMode', 'taskId', 'requestId']),
    tool('ask_person', 'Ask the person one thing in this conversation: choose one of 2 to 8 options, or type a line. The ask waits behind earlier ones; read the answer with ask_status. Nothing in the answer grants file, Git or session authority.', {
      shape: { type: 'string', enum: ['choose', 'type'] }, title: { type: 'string', minLength: 1, maxLength: 160 }, purpose: { type: 'string', maxLength: 400 },
      options: { type: 'array', maxItems: 8, items: { type: 'object', properties: { label: { type: 'string', minLength: 1, maxLength: 120 }, detail: { type: 'string', maxLength: 200 } }, required: ['label'], additionalProperties: false } },
      placeholder: { type: 'string', maxLength: 120 }, requestId }, ['shape', 'title', 'requestId']),
    tool('read_request', 'Ask the person to read up to 32 absolute folders or files, with a one-line purpose. The service measures them (files, size; no links followed) and never offers secrets, tokens, account files or credentials. Nothing is readable until the person grants all, some or none; read the grant with ask_status and each file with read_granted. Stop withdraws the grant.', {
      paths: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 4096 } }, purpose: { type: 'string', minLength: 1, maxLength: 400 }, requestId }, ['paths', 'purpose', 'requestId']),
    tool('ask_status', 'Read one ask of this agent: its state (pending, answered, declined, reading, stopped, done, stale), the answer, and for a reading the granted files (paged by offset) and the progress.', {
      askId: resourceId, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 500 } }, ['askId']),
    tool('read_granted', 'Read one granted text file of a reading (up to 60,000 characters from start). Each file read counts towards the progress the person sees; a stopped reading refuses.', {
      askId: resourceId, path: { type: 'string', maxLength: 4096 }, start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 0 } }, ['askId', 'path']),
    tool('pass_word', 'As the leader of a room, pass the word on one message of the person to another member of the room: a line in the room says so and that member answers in your place.', {
      chatId: resourceId, messageId: resourceId, unitId: { type: 'string', maxLength: 256 } }, ['chatId', 'messageId', 'unitId']),
    tool('resolve_conflict', 'As the lead of the agents whose work met in one file, decide a file the person asked you about: side copy keeps the version of the agent copy, side folder keeps the version in the folder. One file per call; the person may also pick on the card.', {
      askId: resourceId, path: { type: 'string', minLength: 1, maxLength: 1024 }, side: { type: 'string', enum: ['copy', 'folder'] } }, ['askId', 'path', 'side']),
    // P19 (D9, A:Q19, A:Q20): the protocols of the mind, the answer to Check and the report of each step of a run.
    tool('protocol_list', 'List the protocols of the mind (name, purpose, scope, trigger, number of steps), or read one in full by name. Use it to match the work to the protocols that fit it: a plan lists them per task, Check offers the ones that fit what changed.', { name: { type: 'string', maxLength: 80 } }, []),
    tool('protocol_offer', 'Answer Check: say which protocols fit what changed in this conversation, one short reason each, or an empty list when none fits. Offer only the ones that match, never every protocol; nothing runs until the person chooses.', {
      matches: { type: 'array', maxItems: 64, items: { type: 'object', properties: { name: { type: 'string', maxLength: 80 }, why: { type: 'string', maxLength: 240 } }, required: ['name'], additionalProperties: false } } }, ['matches']),
    tool('protocol_report', 'Report one step of a protocol the person chose to run: the protocol, the step number, the number of steps, one verdict (pass, fail, not applicable, not run, not verifiable) and, for a fail, what you observed. Set stop to true only on a fail that is the case named by the stop line of the protocol, which ends the protocol there.', {
      protocol: { type: 'string', maxLength: 80 }, step: { type: 'integer', minimum: 1, maximum: 100 }, steps: { type: 'integer', minimum: 1, maximum: 100 },
      verdict: { type: 'string', enum: ['pass', 'fail', 'not applicable', 'not run', 'not verifiable'] }, finding: { type: 'string', maxLength: 1000 }, stop: { type: 'boolean' } }, ['protocol', 'step', 'steps', 'verdict']),
    tool('session_complete', 'Acknowledge terminal delivery or failure of this assigned task; wait for native completion before the CLI closes.', { outcome: { type: 'string', enum: ['delivered', 'failed'] }, taskId: { type: ['string', 'null'], maxLength: 256 }, requestId }, ['outcome', 'requestId']),
    tool('blueprint_create', 'Create a Blueprint format 4 JSON board with one frame in docs/flows/boards/<id>.json in this agent\'s project; the agent is attached to it.', { title: documentTitle, requestId }, ['title', 'requestId']),
    tool('blueprint_open', 'Read one Blueprint format 4 board and its threads; revision and commentsRevision are the SHA-256 of the same JSON bytes. Legacy module boards are read-only imports.', { resourceId }, ['resourceId']),
    tool('blueprint_add_node', 'Add a format 4 design node (box, text, vector, image or icon) to a box in an existing screen; place is relative to its parent. A stale SHA-256 expectedRevision returns conflict.', { resourceId, screenId: label, parentId: label, index: { type: 'integer', minimum: 0 }, node: { type: 'object' }, expectedRevision: revision, requestId }, ['resourceId', 'screenId', 'parentId', 'node', 'expectedRevision', 'requestId']),
    tool('blueprint_update_node', 'Merge format 4 properties into a design node; id, t and kids cannot change. Screens and page objects follow the format 4 tree.', { resourceId, nodeId: label, changes: { type: 'object' }, expectedRevision: revision, requestId }, ['resourceId', 'nodeId', 'changes', 'expectedRevision', 'requestId']),
    tool('blueprint_remove_node', 'Remove a format 4 design node, descendants and their links; comment threads remain as orphans. A screen root cannot be removed.', { resourceId, nodeId: label, expectedRevision: revision, requestId }, ['resourceId', 'nodeId', 'expectedRevision', 'requestId']),
    tool('blueprint_reply_comment', 'Append a plain-text reply to a format 4 board thread as this unit, preserving resolved. expectedCommentsRevision is the board SHA-256; stale revisions return conflict.', { resourceId, threadId: label, text, expectedCommentsRevision: revision, requestId }, ['resourceId', 'threadId', 'text', 'expectedCommentsRevision', 'requestId']),
    tool('app_open', 'Show one Blueprint board or Void text to the person in the embedded app of ONEM1ND: give resourceId, or path (project-relative or absolute) with an optional project. Returns not_running when the desktop app is not open; nothing is started and no window takes focus.', { app: { type: 'string', enum: ['blueprint', 'void'] }, resourceId, path: { type: 'string', maxLength: 4096 }, project: label }, ['app']),
    tool('void_create', 'Create a Void text in this agent\'s project, for a document or copy; the agent is attached to it.', { title: documentTitle, requestId }, ['title', 'requestId']),
    tool('void_open', 'Read one Void text.', { resourceId }, ['resourceId']),
    tool('void_replace_range', 'Apply or propose a text range.', { resourceId, k: { type: 'string', maxLength: 240 }, lang: { type: 'string', maxLength: 16 }, start: { type: 'integer', minimum: 0 }, end: { type: 'integer', minimum: 0 }, expectedText: text, replacement: text, expectedRevision: revision, mode: { type: 'string', enum: ['apply', 'propose'] }, threadId: label, expectedCommentsRevision: revision, requestId }, ['resourceId', 'k', 'lang', 'start', 'end', 'expectedText', 'replacement', 'expectedRevision', 'requestId']),
    // The hidden browser every agent gets (decision 12 addition, board 4-08).
    ...browserToolSchemas(),
    tool('void_reply_comment', 'Reply on a Void comment.', { resourceId, threadId: label, text, expectedCommentsRevision: revision, requestId }, ['resourceId', 'threadId', 'text', 'expectedCommentsRevision', 'requestId']),
  ];
}

export function validateRpc(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return { ok: false, code: -32600, message: 'Invalid Request' };
  }
  if (message.id !== undefined && message.id !== null && !['string', 'number'].includes(typeof message.id)) {
    return { ok: false, code: -32600, message: 'Invalid Request' };
  }
  return { ok: true };
}

function rpcFailure(idValue, code, message, errorCode) {
  const requestId = typeof idValue === 'string' && isUuid(idValue) ? idValue : null;
  return {
    jsonrpc: '2.0',
    id: idValue ?? null,
    error: { code, message, data: safeError(new CoreError(400, errorCode, message), requestId).error },
  };
}

function schemaError(idValue, message) {
  return rpcFailure(idValue, -32602, message, 'invalid_body');
}

function checkArgs(name, args) {
  const definition = toolSchemas().find((item) => item.name === name);
  if (!definition) return { code: -32601, message: 'Method not found' };
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { code: -32602, message: 'Tool arguments must be an object.' };
  for (const key of definition.inputSchema.required) {
    if (args[key] === undefined) return { code: -32602, message: `Missing ${key}.` };
  }
  for (const [key, value] of Object.entries(args)) {
    const rule = definition.inputSchema.properties[key];
    if (!rule) return { code: -32602, message: `Unknown argument ${key}.` };
    if (!valueMatches(rule, value)) return { code: -32602, message: `Invalid argument ${key}.` };
  }
  return null;
}

function valueMatches(rule, value) {
  if (rule.anyOf) return rule.anyOf.some(choice => valueMatches(choice, value));
  if (Array.isArray(rule.type)) return value === null && rule.type.includes('null') || typeof value === 'string' && rule.type.includes('string') && value.length <= (rule.maxLength ?? Infinity);
  if (rule.type === 'boolean') return typeof value === 'boolean';
  if (rule.type === 'number') return typeof value === 'number' && Number.isFinite(value) && value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
  if (rule.type === 'integer') return Number.isInteger(value) && value >= (rule.minimum ?? 0) && value <= (rule.maximum ?? Number.MAX_SAFE_INTEGER);
  if (rule.type === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value) && (!rule.properties
    || (rule.required ?? []).every(key => Object.hasOwn(value, key)) && Object.entries(value).every(([key, child]) => rule.properties[key] ? valueMatches(rule.properties[key], child) : rule.additionalProperties !== false));
  if (rule.type === 'array') return Array.isArray(value) && value.length <= rule.maxItems && value.every(item => valueMatches(rule.items, item));
  if (rule.type !== 'string' || typeof value !== 'string') return false;
  if (value.length < (rule.minLength ?? 0)) return false;
  if (rule.maxLength && value.length > rule.maxLength) return false;
  if (rule.enum && !rule.enum.includes(value)) return false;
  if (rule.format === 'uuid') return isUuid(value);
  if (rule.format === 'hash') return /^[0-9a-f]{64}$/.test(value);
  return true;
}

export async function callTool(context, name, args) {
  args = await withoutSavedKeys(context, args);
  if (name === 'send_message') await assertOrdinaryRunSend(context);
  const value = await runTool(context, name, args);
  if (name.startsWith('plan_') || await planBindingForSession(context, context.principal?.sessionId ?? context.credential?.sessionId)) return value;
  if (!context.wake?.touch) return value;
  const registration = await canonicalRegistration(context);
  if (!await proveBinding(context, registration)) return value;
  const touched = await context.wake.touch({ unit: registration.unit, unitId: registration.unitId,
    nativeSessionId: registration.nativeSessionId, client: registration.client, machine: registration.machine });
  return touched?.notice ? { ...value, wakeNotice: touched.notice } : value;
}

async function runTool(context, name, args) {
  if (name === 'plan_propose') {
    await canonicalRegistration(context);
    return (await import('./plans.mjs')).proposePlan(context, args);
  }
  if (name.startsWith('plan_')) return callPlanTool(context, name, args);
  const planBinding = await planBindingForSession(context, context.principal?.sessionId ?? context.credential?.sessionId);
  if (['conversation_create', 'canvas_group_create', 'team_create'].includes(name)) {
    if (planBinding) throw new CoreError(403, 'forbidden', 'Plan actors cannot create conversations or canvas groups.');
    const registration = await canonicalRegistration(context);
    if (!await proveBinding(context, registration)) throw new CoreError(403, 'forbidden', 'The Overseer process is no longer owned.');
    await assertOverseerCreation(context);
    return name === 'conversation_create' ? createConversation(context, args) : name === 'team_create' ? createTeam(context, args) : createConversationGroup(context, args);
  }
  if (planBinding && ['list_inbox', 'read_inbox', 'history'].includes(name)) {
    if (args.unit !== undefined && args.unit !== planBinding.unitId || args.nativeSessionId !== undefined && args.nativeSessionId !== planBinding.nativeSessionId
      || args.client !== undefined && args.client !== planBinding.client) throw new CoreError(403, 'forbidden', 'The plan inbox belongs to another actor.');
    const page = await readPlanInbox(context, { limit: Math.min(args.limit ?? 50, 100), unread: name !== 'history' });
    const messages = args.ids ? page.items.filter(m => args.ids.includes(m.id)) : page.items;
    if (name === 'read_inbox') await callPlanTool(context, 'plan_read', { runId: planBinding.runId, messageIds: args.ids ?? messages.map(m => m.id), requestId: args.requestId ?? randomUUID() });
    return { messages, unread: page.total, nextCursor: page.nextCursor };
  }
  if (planBinding && ['file_read', 'file_write'].includes(name)) return planFileTool(context, name, { ...args, expectedRevision: args.expectedRevision ?? null });
  if (planBinding?.unitId === null) throw new CoreError(403, 'forbidden', 'A direct plan actor may use only its bound plan tools.');
  if (['ask_person', 'read_request', 'ask_status', 'read_granted'].includes(name)) {
    await canonicalRegistration(context);
    const agent = { ...context, principal: { audience: 'agent', unitId: context.credential.unitId, sessionId: context.credential.sessionId } };
    if (name === 'ask_person') return createAsk(agent, args);
    if (name === 'read_request') return requestRead(agent, args);
    if (name === 'ask_status') return readAskStatus(agent, args.askId, { offset: args.offset, limit: args.limit });
    return readGrantedFile(agent, args);
  }
  if (name === 'resolve_conflict') {
    await canonicalRegistration(context);
    const agent = { ...context, principal: { audience: 'agent', unitId: context.credential.unitId, sessionId: context.credential.sessionId } };
    return import('./work-copies.mjs').then(module => module.resolveConflictAsLead(agent, args));
  }
  if (['protocol_list', 'protocol_offer', 'protocol_report'].includes(name)) {
    await canonicalRegistration(context);
    const agent = { ...context, principal: { audience: 'agent', unitId: context.credential.unitId, sessionId: context.credential.sessionId } };
    return import('./checks.mjs').then(module => module.callProtocolTool(agent, name, args));
  }
  if (BROWSER_TOOLS.includes(name)) {
    await canonicalRegistration(context);
    return runBrowserTool(context, context.credential, name, args);
  }
  if (name === 'pass_word') {
    await canonicalRegistration(context);
    const agent = { ...context, principal: { audience: 'agent', unitId: context.credential.unitId, sessionId: context.credential.sessionId } };
    return import('./rooms.mjs').then(module => module.passWord(agent, args.chatId, args.messageId, { unitId: args.unitId }));
  }
  if (name === 'canvas_context') return readCanvasContext(context);
  if (name === 'canvas_note_read') return readCanvasNote(context, args.noteId);
  if (name === 'native_permission') {
    const registration = await canonicalRegistration(context);
    await verifiedSessionScope(context);
    return transactLegacy(context, name, args, registration, name, () => context.adapters[registration.client].permission(registration, args));
  }
  if (['file_read', 'file_write', 'git_request', 'git_execute'].includes(name)) {
    const registration = await canonicalRegistration(context);
    await verifiedSessionScope(context);
    if (name === 'file_read') return readScopedFile(context, args);
    if (name === 'git_request') {
      await assertGitCapability(context, args.action, args.repository);
      return transactLegacy(context, name, args, registration, name, () => requestScopedGit(context, args));
    }
    if (name === 'git_execute') return runScopedGit(context, args);
    return transactLegacy(context, name, args, registration, name, () => writeScopedFile(context, { ...args, expectedRevision: args.expectedRevision ?? null }));
  }
  if (name === 'session_open' || name === 'session_complete') {
    const registration = await canonicalRegistration(context);
    return transactLegacy(context, name, args, registration, name, () => name === 'session_open'
      ? requestApproval(context, { action: 'session.open', pattern: { client: args.client, machine: args.machine, unitId: args.unitId, runMode: args.runMode, taskId: args.taskId }, display: `Asks to open a session: ${args.client} CLI on ${args.machine}`, alwaysAllowed: false, operationId: args.requestId })
      : completeSessionTask(context, registration.sessionId, args));
  }
  if (typeof args?.resourceId === 'string' && (name.startsWith('blueprint_') || name.startsWith('void_'))) {
    await requireAttachment(context, args.resourceId);
  }
  if (name === 'app_open') return openApp(context, args);
  if (name === 'blueprint_open' || name === 'void_open') {
    const value = await readEditor(context, args.resourceId);
    noteActivity(context, args.resourceId, null, name === 'void_open' ? 'void' : 'blueprint');
    return value;
  }
  if (MUTATIONS.has(name)) return mutateTool(context, name, args);
  const legacy = await legacyCall(context, name, args);
  if (legacy !== undefined) return legacy;
  throw new CoreError(404, 'not_found', 'The tool does not exist.');
}

async function openApp(context, args) {
  if ((args.resourceId === undefined) === (args.path === undefined)) throw new CoreError(422, 'invalid_body', 'Give either resourceId or path.');
  // An agent opens by path only what its session scope lets it read without a person's approval.
  if (args.resourceId === undefined) return openInApp(context, args, (context.principal?.audience ?? context.credential?.audience) === 'agent' ? file => assertReadableInScope(context, file) : null);
  await requireAttachment(context, args.resourceId);
  const found = await locateEditor(context, args.resourceId);
  if ((found.kind === 'void') !== (args.app === 'void') || args.project !== undefined && args.project !== found.project) throw new CoreError(422, 'invalid_body', 'The resource does not belong to that app.');
  return openInApp(context, { app: args.app, project: found.project, path: found.path });
}

async function mutateTool(context, name, args) {
  const saved = await withReceipt(context.store, {
    principal: context.credential?.token ?? context.principal?.stableId ?? 'mcp',
    key: args.requestId,
    method: 'POST',
    path: `/mcp/${name}`,
    body: args,
    requestId: args.requestId,
  }, async (receipt) => {
    const value = await runMutation(context, name, args);
    noteActivity(context, args.resourceId ?? value?.id, focusFor(name, args), name.startsWith('void_') ? 'void' : 'blueprint');
    await atomicWrite(context.store, path.join(context.store.localDirectory, 'receipts', receipt.principalHash, `${receipt.key}.json`), Buffer.from(`${canonicalJson({
      ...receipt,
      status: 200,
      response: value,
    })}\n`));
    return value;
  });
  return saved?.replayed ? saved.body : saved;
}

export async function dispatch(context, message) {
  const valid = validateRpc(message);
  if (!valid.ok) return rpcFailure(message?.id ?? null, valid.code, valid.message, valid.code === -32700 ? 'invalid_json' : 'invalid_body');
  const { id: rpcId, method, params = {} } = message;
  if (method.startsWith('notifications/')) return { notification: true };
  if (method === 'initialize') {
    if (params.protocolVersion !== PROTOCOL) return schemaError(rpcId, 'Unsupported protocol version');
    return { jsonrpc: '2.0', id: rpcId, result: { protocolVersion: PROTOCOL, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'onem1nd-relay', version: PRODUCT_VERSION } } };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id: rpcId, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id: rpcId, result: { tools: await listedTools() } };
  if (method === 'tools/call') {
    if (params.arguments !== undefined) params.arguments = await withoutSavedKeys(context, params.arguments);
    const problem = checkArgs(params.name, params.arguments ?? {});
    if (problem?.code === -32601 && await legacyNamed(params.name)) {
      try {
        const value = await callTool(context, params.name, params.arguments ?? {});
        return toolSuccess(rpcId, value);
      } catch (error) {
        return toolFailure(rpcId, params.arguments ?? {}, error);
      }
    }
    if (problem) return rpcFailure(rpcId ?? null, problem.code, problem.message, problem.code === -32601 ? 'not_found' : 'invalid_body');
    try {
      const value = await callTool(context, params.name, params.arguments);
      return toolSuccess(rpcId, value);
    } catch (error) {
      return toolFailure(rpcId, params.arguments ?? {}, error);
    }
  }
  return rpcFailure(rpcId ?? null, -32601, 'Method not found', 'not_found');
}

function toolSuccess(rpcId, value) {
  return { jsonrpc: '2.0', id: rpcId, result: { content: [{ type: 'text', text: JSON.stringify({ contract: 'hivem1nd-gui-v3', data: value }) }], isError: false } }; // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
}

function toolFailure(rpcId, args, error) {
  const requestId = isUuid(args.requestId) ? args.requestId : (isUuid(rpcId) ? rpcId : null);
  const body = safeError(error instanceof CoreError ? error : new CoreError(500, 'internal_error', 'The request failed.'), requestId);
  return { jsonrpc: '2.0', id: rpcId, result: { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }] } };
}

async function listedTools() {
  const { RELAY_TOOLS } = await import('../relay/mcp.mjs');
  return [...RELAY_TOOLS, ...toolSchemas()];
}

async function legacyNamed(name) {
  const { RELAY_TOOLS } = await import('../relay/mcp.mjs');
  return RELAY_TOOLS.some((item) => item.name === name);
}

const LEGACY_METHODS = {
  register: 'register', send_message: 'send', link: 'link', list_inbox: 'inbox', read_inbox: 'read', history: 'history',
  threads: 'threads', status: 'overview', events: 'events', reminder: 'reminder', delivery_status: 'delivery',
};
const LEGACY_MUTATIONS = new Set(['register', 'send', 'link', 'read']);

async function legacyCall(context, name, args) {
  const method = LEGACY_METHODS[name];
  if (!method) return undefined;
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const registration = await canonicalRegistration(context);
  assertCallerBinding(input, registration);
  const forwarded = forwardedArgs(method, input, registration);
  const { openRelayOperations } = await import('./client.mjs');
  const relay = await openRelayOperations({
    mindPath: context.paths.mind,
    hostname: registration.machine,
    sessionId: registration.sessionId,
    client: registration.client,
    scopeLock: true,
    pinnedRegistration: registration,
    proveBinding: () => proveBinding(context, registration),
    sessionLive: async candidate => await sessionStopped(context, candidate.sessionId) ? false
      : await context.adapters?.[candidate.client]?.confirm?.(candidate) === true ? true : null,
    commitFile: (destination, bytes) => commitMindFile(context, destination, bytes),
  });
  const run = async () => {
    try {
      const value = await relay[method](forwarded);
      if (await proveBinding(context, registration)) {
        await relay.hold();
        const binding = { unit: registration.unit, unitId: registration.unitId, nativeSessionId: registration.nativeSessionId,
          client: registration.client, machine: registration.machine };
        if (method === 'register') await context.wake?.takeOver?.(binding);
      }
      return value;
    } catch (error) {
      if (error?.code === 'FORBIDDEN_SCOPE' || error?.code === 'UNPROVED_SESSION') {
        throw new CoreError(403, 'forbidden', 'The tool cannot use another unit or session.');
      }
      // A wrong or expired code is the person's to fix, so its reason reaches the session instead of a generic failure.
      const linkStatus = { LINK_NOT_FOUND: 404, LINK_LOCKED: 429, NOT_LINK_MEMBER: 403, LINK_EMPTY: 409 }[error?.code];
      if (linkStatus) throw new CoreError(linkStatus, error.code.toLowerCase(), error.message);
      throw error;
    }
  };
  if (!LEGACY_MUTATIONS.has(method)) return run();
  return transactLegacy(context, name, input, registration, method, run);
}

async function canonicalRegistration(context) {
  const credential = context.credential;
  if (credential?.audience !== 'agent' || !credential.unitId || !credential.sessionId || !context.paths?.mind || !context.paths?.machine) {
    throw new CoreError(403, 'forbidden', 'The tool needs a bound agent session.');
  }
  const directory = path.join(context.paths.mind, 'user', 'relay', 'sessions');
  const names = await listDurableDirectory(directory);
  let match = null;
  for (const name of names) {
    if (!/^[A-Za-z0-9._-]+\.json$/.test(name)) continue;
    const bytes = await readDurableFile(path.join(directory, name));
    let record;
    try {
      record = JSON.parse(bytes);
    } catch {
      continue;
    }
    if (record?.kind !== 'registration' || record.sessionId !== credential.sessionId) continue;
    if (record.unitId !== credential.unitId || record.machine !== context.paths.machine) continue;
    if (!record.client || !record.nativeSessionId || !record.unit) continue;
    if (!match || String(record.registeredAt ?? '') >= String(match.registeredAt ?? '')) match = record;
  }
  if (!match) throw new CoreError(403, 'forbidden', 'The session has no canonical registration.');
  if (await sessionStopped(context, credential.sessionId)) throw new CoreError(403, 'forbidden', 'The session is stopped.');
  return match;
}

function assertCallerBinding(args, registration) {
  if (args.unit !== undefined && !unitMatches(args.unit, registration)) {
    throw new CoreError(403, 'forbidden', 'The tool cannot use another unit.');
  }
  if (args.client !== undefined && args.client !== registration.client) {
    throw new CoreError(403, 'forbidden', 'The tool cannot use another client.');
  }
  if (args.nativeSessionId !== undefined && args.nativeSessionId !== registration.nativeSessionId) {
    throw new CoreError(403, 'forbidden', 'The tool cannot use another native session.');
  }
}

function unitMatches(unit, registration) {
  return typeof unit === 'string' && (unit.toLowerCase() === registration.unit.toLowerCase() || unit === registration.unitId);
}

function forwardedArgs(method, args, registration) {
  if (method === 'register') {
    return {
      unit: registration.unit,
      nativeSessionId: registration.nativeSessionId,
      client: registration.client,
      ...(args.activity !== undefined ? { activity: args.activity } : {}),
      ...(args.quota !== undefined ? { quota: args.quota } : {}),
    };
  }
  const copy = { ...args };
  delete copy.requestId;
  delete copy.unit;
  delete copy.client;
  delete copy.nativeSessionId;
  if (method !== 'overview') delete copy.machine;
  return copy;
}

export function carryNativeConversation(context, binding, hostSessionId) {
  return carryHostConversation({ mindPath: context.paths.mind, hostname: context.paths.machine,
    binding, hostSessionId, controller: context.wake,
    proveBinding: async proof => !await sessionStopped(context, proof.sessionId)
      && await context.adapters?.[proof.client]?.confirm?.(proof) === true,
    commitFile: (destination, bytes) => commitMindFile(context, destination, bytes) });
}

async function proveBinding(context, registration) {
  const adapter = context.adapters?.[registration.client];
  if (typeof adapter?.confirm !== 'function') return false;
  const confirmed = await adapter.confirm({
    unitId: registration.unitId,
    nativeSessionId: registration.nativeSessionId,
    client: registration.client,
    machine: registration.machine,
  });
  if (confirmed !== true) return false;
  const directory = path.join(context.paths.localDirectory, 'session-starts');
  const names = await listDurableDirectory(directory);
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const bytes = await readDurableFile(path.join(directory, name));
    let journal;
    try {
      journal = JSON.parse(bytes);
    } catch {
      continue;
    }
    if (journal?.sessionId !== registration.sessionId) continue;
    if (ownsSessionExecution(context, journal)) return true;
  }
  return false;
}

async function sessionStopped(context, sessionId) {
  const directory = path.join(context.paths.mind, 'user', 'relay', 'session-status', sessionId);
  const names = await listDurableDirectory(directory);
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const bytes = await readDurableFile(path.join(directory, name));
    try {
      const record = JSON.parse(bytes);
      if (record?.state === 'stopped') return true;
    } catch {
      continue;
    }
  }
  return false;
}

async function transactLegacy(context, name, args, registration, method, run) {
  const requestId = isUuid(args.requestId) ? args.requestId : randomUUID();
  if (method === 'send') {
    if (!context.ledger) throw new CoreError(503, 'service_unavailable', 'Message admission is not composed.');
    await admitMessage(context.ledger, { id: requestId, record: Buffer.from(String(args.body ?? ''), 'utf8') });
  }
  const saved = await withReceipt(context.store, {
    principal: context.credential?.token ?? registration.sessionId,
    key: requestId,
    method: 'POST',
    path: `/mcp/${name}`,
    body: args,
    requestId,
  }, async (receipt) => {
    const value = await run();
    await atomicWrite(context.store, path.join(context.store.localDirectory, 'receipts', receipt.principalHash, `${receipt.key}.json`), Buffer.from(`${canonicalJson({
      ...receipt,
      status: 200,
      response: value,
    })}\n`));
    context.security?.record({
      type: 'auth.success',
      actor: registration.unitId,
      session: registration.sessionId,
      outcome: 'success',
    });
    return value;
  });
  return saved?.replayed ? saved.body : saved;
}

async function commitMindFile(context, destination, bytes) {
  // A board an agent's message carries gets the picture of its screen before it is committed, outside the lock of local changes (decision 21, board 4-07c).
  const relative = path.relative(context.paths.mind, destination).split(path.sep).join('/');
  if (/^user\/relay\/chats\/[^/]+\/(?!chat\.md$)[^/]+\.md$/.test(relative)) bytes = await import('./chats.mjs').then(module => module.withBoardPicturesInFile(context, bytes));
  return withLocalChanges(context.store, () => commitMindFileLocked(context, destination, bytes));
}

async function commitMindFileLocked(context, destination, bytes) {
  const relative = path.relative(context.paths.mind, destination);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new CoreError(403, 'forbidden', 'The tool cannot write outside the mind.');
  }
  const normalized = relative.split(path.sep).join('/');
  const current = await readBytes(context.store, destination);
  const chatFile = !current && /^user\/relay\/chats\/([^/]+)\/(?!chat\.md$)[^/]+\.md$/.exec(normalized);
  const turn = chatFile ? await import('./chats.mjs').then(module => module.withTurnParts(context, chatFile[1], bytes)) : null;
  if (turn) bytes = turn.bytes;
  const id = randomUUID();
  await commitTransaction(context.store, {
    id,
    entries: [{
      resource: normalized,
      recordPath: destination,
      beforeRevision: current ? revisionOf(current) : null,
      afterBytes: bytes,
    }],
    events: [],
  });
  turn?.spend();
  const sync = context.sync ?? openSync({ store: context.store, paths: context.paths, now: () => context.now?.() ?? Date.now() });
  const changes = await stageTransaction(sync, [{ target: { kind: 'mind', path: normalized }, bytes }], { transactionId: id });
  noteSync(context, changes.length ? 'pending' : 'local');
  const sent = !current && /^user\/relay\/chats\/([^/]+)\/(?!chat\.md$)[^/]+\.md$/.exec(normalized);
  if (sent) {
    const { announceChatMessage } = await import('./chats.mjs');
    const message = await announceChatMessage(context, sent[1], normalized, bytes);
    if (message?.fromId) {
      noteToolReply(context, message.fromId, sent[1], message.body);
      const { noteRoomReply } = await import('./rooms.mjs');
      await noteRoomReply(context, sent[1], message.fromId, message.id).catch(error => { process.stderr.write(`ONEM1ND: the room did not take the reply: ${error?.code ?? 'error'}
`); });
    }
  }
  if (typeof context.pulse?.changed === 'function') {
    const result = await context.pulse.changed(changes.map((change) => change.id));
    if (result?.published === true) noteSync(context, 'published');
  }
}

async function runMutation(context, name, args) {
  if (name === 'blueprint_create' || name === 'void_create') return createForAgent(context, name === 'void_create' ? 'void' : 'blueprint', args);
  if (name === 'blueprint_add_node') return addNode(context, args.resourceId, args);
  if (name === 'blueprint_update_node') return updateNode(context, args.resourceId, args.nodeId, { changes: args.changes, expectedRevision: args.expectedRevision });
  if (name === 'blueprint_remove_node') return removeNode(context, args.resourceId, args.nodeId, { expectedRevision: args.expectedRevision });
  if (name === 'blueprint_reply_comment' || name === 'void_reply_comment') {
    return replyComment(context, args.resourceId, args.threadId, { text: args.text, expectedCommentsRevision: args.expectedCommentsRevision });
  }
  if (name === 'void_replace_range') return replaceRange(context, args.resourceId, args);
  throw new CoreError(404, 'not_found', 'The tool does not exist.');
}

function focusFor(name, args) {
  if (name.startsWith('void_') && args.k) return { k: args.k, lang: args.lang ?? null, start: args.start ?? null, end: args.end ?? null };
  if (args.nodeId) return { screenId: args.screenId ?? null, nodeId: args.nodeId };
  return null;
}

// Any agent of a project may start a board or a text there and is attached to what it starts; a document the person made
// still needs the person to attach the agent before the agent can change it.
async function createForAgent(context, kind, args) {
  // The same identity decides attachment, so the agent that creates is the one attached.
  const unitId = context.principal?.unitId ?? context.credential?.unitId ?? null;
  if ((context.principal?.audience ?? context.credential?.audience) !== 'agent' || !unitId) throw new CoreError(403, 'forbidden', 'Only an agent creates through its tools.');
  const scope = parseUnitId(unitId).scope;
  if (scope.kind !== 'project') throw new CoreError(409, 'project_required', 'Only an agent of a project can create a board or a text.');
  const title = String(args.title ?? '').trim();
  if (!title || title.length > 120) throw new CoreError(422, 'invalid_body', 'The title must be 1 to 120 characters.');
  const slug = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  const id = `${slug || kind}-${args.requestId.slice(0, 8)}`;
  if (kind === 'void') {
    return createText(context, { project: scope.name, path: `docs/${id}.json`, attached: [unitId],
      document: { formatVersion: 1, id, title, pages: [{ k: 'Intro', en: '' }] } });
  }
  const pageId = randomUUID(), screenId = randomUUID();
  const document = { formatVersion: 4, id, title, note: '',
    pages: [{ id: pageId, title: 'Page 1', objects: [], order: [screenId] }],
    screens: [{ id: screenId, title, pageId, x: 0, y: 0, w: 1440, h: 900,
      root: { id: randomUUID(), name: title, t: 'box', dir: 'stack', place: { x: 0, y: 0 }, w: 1440, h: 900, fill: '#ffffff', kids: [] } }],
    links: [], components: [], fonts: [], threads: [] };
  return createBoard(context, { project: scope.name, document, attached: [unitId] });
}

function noteActivity(context, resourceId, focus, kind) {
  const unitId = context.credential?.unitId ?? context.principal?.unitId ?? null;
  const at = new Date(context.now?.() ?? Date.now()).toISOString();
  const data = { resourceId, kind, unitId, at, focus };
  publishDomainEvents(context, [{ name: 'editor.activity', resourceId, unitId, data }]);
  if (context.watch && unitId) recordActivity(context.watch, { unitId, resourceId, at, focus });
}
