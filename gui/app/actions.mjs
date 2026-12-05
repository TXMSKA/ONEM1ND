import { createOperation, request } from "./api.mjs";

export async function connectUnits(api, source, targets, retained = null) {
  const saved = retained instanceof Map ? retained : new Map();
  const results = [];
  for (const target of targets ?? []) {
    if (!target || target.id === source?.id || target.role === "master" || looksLikeCycle(source, target)) {
      results.push({ id: target?.id ?? null, error: { code: "invalid_lead", message: "The lead is not valid." }, uncertain: false });
      continue;
    }
    const body = { leadId: source.id, confirmed: true, expectedRevision: target.revision };
    const operation = saved.get(target.id) ?? createOperation({
      method: "PUT",
      path: "/units/:unitId/lead",
      params: { unitId: target.id },
      body,
    });
    saved.set(target.id, operation);
    try {
      const result = await request(api, "PUT", operation.path, { operation });
      results.push({ id: target.id, data: result.data, operation, uncertain: false });
    } catch (error) {
      if (error && typeof error === "object" && error.operation == null) error.operation = operation;
      const uncertain = error?.code === "timeout" || api.uncertain?.has?.(operation.id) === true;
      results.push({ id: target.id, error, operation, uncertain });
    }
  }
  return results;
}

export async function createUnit(api, input, retained = null) {
  const operation = retained ?? createOperation({
    method: "POST",
    path: "/units",
    body: {
      unit: input.unit,
      role: input.role,
      scope: input.scope,
      machine: input.machine,
      leadId: input.leadId ?? null,
      job: input.job ?? null,
      model: input.model ?? null,
      ...(input.position ? { position: input.position } : {}),
    },
  });
  return commit(api, operation);
}

export async function startSession(api, unit, client, prompt = null, retained = null, mode = {}) {
  let operation = retained ?? createOperation({
    method: 'POST', path: '/units/:unitId/session', params: { unitId: unit.id },
    body: { prompt, runMode: mode.runMode ?? 'task', taskId: mode.taskId ?? null, expectedRevision: unit.revision },
  });
  if (['client', 'model', 'effort', 'runsIn'].some(key => Object.hasOwn(operation.body, key))) {
    const body = Object.fromEntries(Object.entries(operation.body).filter(([key]) => !['client', 'model', 'effort', 'runsIn'].includes(key)));
    operation = Object.freeze({ ...operation, body: Object.freeze(body) });
  }
  const result = await commit(api, operation);
  return { ...result, operation };
}

export async function trackSessionRequest(api, requestId) {
  return request(api, "GET", `/session-requests/${encodeURIComponent(requestId)}`);
}

export async function stopSession(api, sessionId, retained = null) {
  const operation = retained ?? createOperation({
    method: "POST",
    path: "/sessions/:sessionId/stop",
    params: { sessionId },
    body: { confirmed: true },
  });
  const result = await commit(api, operation);
  return { ...result, operation };
}

// The agent waits for another agent to leave the folder (board 4-03h): the wait is called off, its message stays sent and not delivered.
export async function callOffWaiting(api, unitId) {
  const operation = createOperation({ method: "POST", path: "/units/:unitId/call-off-waiting", params: { unitId }, body: {} });
  const result = await commit(api, operation);
  return { ...result, operation };
}

// A start that has not brought its program up yet is cancelled by its request (board 4-03b).
export async function cancelSessionRequest(api, requestId) {
  const operation = createOperation({ method: "POST", path: "/session-requests/:requestId/cancel", params: { requestId }, body: {} });
  const result = await commit(api, operation);
  return { ...result, operation };
}

export function canAccept(task) {
  return task?.status === "review" && task.reviewable === true;
}

export function canSendBack(task) {
  return task?.status === "review";
}

export async function answerApproval(api, approval, decision, retained = null) {
  if (decision === "approve-always" && approval.alwaysAllowed === false) {
    const error = new Error("Approve always is not available.");
    error.code = "always_unavailable";
    throw error;
  }
  const operation = retained ?? createOperation({
    method: "POST",
    path: "/approvals/:approvalId/answer",
    params: { approvalId: approval.id },
    body: { decision, expectedRevision: approval.revision },
  });
  const result = await commit(api, operation);
  return { ...result, operation };
}

export async function trackAnswer(api, approvalId, answerId) {
  return request(api, "GET", `/approvals/${encodeURIComponent(approvalId)}/answers/${encodeURIComponent(answerId)}`);
}

export async function revokeGrant(api, unit, grantId, retained = null) {
  const operation = retained ?? createOperation({
    method: "DELETE",
    path: "/units/:unitId/approval-grants/:grantId",
    params: { unitId: unit.id, grantId },
    body: { expectedRevision: unit.revision },
  });
  const result = await commit(api, operation);
  return { ...result, operation };
}

export async function changeTaskStatus(api, task, status, note = null, retained = null) {
  if (status === "open" && !String(note ?? "").trim()) {
    const error = new Error("A note is required.");
    error.code = "note_required";
    throw error;
  }
  const body = retained?.body ?? { status, expectedRevision: task.revision };
  if (!retained && typeof note === "string") body.note = note;
  const operation = retained ?? createOperation({
    method: "POST",
    path: "/tasks/:taskId/status",
    params: { taskId: task.id },
    body,
  });
  return commit(api, operation);
}

export async function undoTask(api, task, retained = null) {
  const operation = retained ?? createOperation({
    method: "POST",
    path: "/tasks/:taskId/undo",
    params: { taskId: task.id },
    body: { expectedRevision: task.revision },
  });
  return commit(api, operation);
}

async function commit(api, operation) {
  try {
    return await request(api, operation.method, operation.path, { operation });
  } catch (error) {
    if (error && typeof error === "object") error.operation = operation;
    throw error;
  }
}

function looksLikeCycle(source, target) {
  const seen = new Set([target.id]);
  let leadId = source?.leadId ?? null;
  while (leadId) {
    if (seen.has(leadId)) return true;
    if (leadId === target.id) return true;
    seen.add(leadId);
    leadId = null;
  }
  return false;
}

export async function setUnitAlias(api, unit, alias, retained = null) {
  const operation = retained ?? createOperation({
    method: 'PATCH', path: '/units/:unitId/alias', params: { unitId: unit.id },
    body: { alias, expectedRevision: unit.revision },
  });
  return commit(api, operation);
}

export function createGroup(api, title, members, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'POST', path: '/groups', body: { title, members } }));
}
export function removeGroup(api, group, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'DELETE', path: '/groups/:groupId', params: { groupId: group.id },
    body: { confirmed: true, expectedRevision: group.revision } }));
}
export function removeUnit(api, unit, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'DELETE', path: '/units/:unitId', params: { unitId: unit.id },
    body: { confirmed: true, expectedRevision: unit.revision } }));
}
export function undoChange(api, changeId, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'POST', path: '/changes/:changeId/undo', params: { changeId }, body: {} }));
}

// ---- Canvas records (B10). Each builds one operation; passing the operation back retries the very same request.
export function createCanvasCard(api, input, retained = null) {
  const body = { kind: input.kind };
  for (const key of ['resourceId', 'title', 'text', 'position', 'expectedLayoutRevision']) if (input[key] !== undefined) body[key] = input[key];
  return commit(api, retained ?? createOperation({ method: 'POST', path: '/canvas/cards', body }));
}
export function patchCanvasNote(api, card, input, retained = null) {
  const body = { expectedRevision: card.revision };
  for (const key of ['title', 'text']) if (input[key] !== undefined) body[key] = input[key];
  return commit(api, retained ?? createOperation({ method: 'PATCH', path: '/canvas/cards/:cardId', params: { cardId: card.recordId ?? card.id }, body }));
}
export function removeCanvasCard(api, card, layoutRevision, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'DELETE', path: '/canvas/cards/:cardId', params: { cardId: card.recordId ?? card.id },
    body: { expectedRevision: card.revision, expectedLayoutRevision: layoutRevision ?? null } }));
}
export function createCanvasGroup(api, input, retained = null) {
  const body = { title: input.title, members: input.members };
  for (const key of ['position', 'expectedLayoutRevision']) if (input[key] !== undefined) body[key] = input[key];
  return commit(api, retained ?? createOperation({ method: 'POST', path: '/canvas/groups', body }));
}
// One request moves the frame and every member by the same step, so a frame is never half moved.
export function moveCanvasGroup(api, group, move, layoutRevision, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'PATCH', path: '/canvas/groups/:canvasGroupId', params: { canvasGroupId: group.id },
    body: { move, expectedRevision: group.revision, expectedLayoutRevision: layoutRevision ?? null } }));
}
export function renameCanvasGroup(api, group, title, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'PATCH', path: '/canvas/groups/:canvasGroupId', params: { canvasGroupId: group.id },
    body: { title, expectedRevision: group.revision } }));
}
export function removeCanvasGroup(api, group, layoutRevision, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'DELETE', path: '/canvas/groups/:canvasGroupId', params: { canvasGroupId: group.id },
    body: { expectedRevision: group.revision, expectedLayoutRevision: layoutRevision ?? null } }));
}
// The revisions a connection of this kind must carry: the agent's own for a repository, the board's attachments for a board.
export function createCanvasConnection(api, input, retained = null) {
  const body = { from: input.from, to: input.to, kind: input.kind };
  for (const key of ['expectedRevision', 'expectedClusterRevision', 'confirmed']) if (input[key] !== undefined) body[key] = input[key];
  return commit(api, retained ?? createOperation({ method: 'POST', path: '/canvas/connections', body }));
}
export function removeCanvasConnection(api, connection, input = {}, retained = null) {
  const body = { expectedRevision: input.expectedRevision ?? connection.revision };
  for (const key of ['expectedClusterRevision', 'confirmed']) if (input[key] !== undefined) body[key] = input[key];
  return commit(api, retained ?? createOperation({ method: 'DELETE', path: '/canvas/connections/:connectionId', params: { connectionId: connection.id }, body }));
}
export async function boardAttachmentsRevision(api, resourceId) {
  const result = await request(api, 'GET', '/editors/:resourceId/attachments', { params: { resourceId } });
  return result.data?.revision ?? null;
}
// A board is deleted with the revisions of its document, comments, attachments and library, all read from its own detail.
export function deleteBoard(api, resourceId, detail, retained = null) {
  return commit(api, retained ?? createOperation({ method: 'DELETE', path: '/editors/:resourceId', params: { resourceId }, body: { confirmed: true,
    expectedRevision: detail.revision, expectedCommentsRevision: detail.commentsRevision, expectedAttachmentRevision: detail.attachmentRevision, expectedLibraryRevision: detail.libraryRevision } }));
}
