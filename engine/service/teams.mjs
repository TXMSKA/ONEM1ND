import { CoreError, isUuid, uuidV8 } from './identity.mjs';
import { assertOverseerCreation, createConversation } from './conversations.mjs';
import { createRoomRecord, rawClusters } from './clusters.mjs';
import { connectedClients } from './settings.mjs';
import { readUnitStates, stateHeader, stateRunsIn } from './state.mjs';
import { resolveRoleTemplate } from './role-templates.mjs';
import { launchBoundary, validateRunsIn } from './runs-in.mjs';
import { groupTitle } from './groups.mjs';
import { notePart } from './turn-answer.mjs';
import { directChatId, setChatRefusal } from './chats.mjs';

// A team made by asking (D5, board 6-09): the Overseer names the agents, their roles and the one who leads, and the service makes
// the agents and the group chat that holds them, in one call. A client the person named that is not connected on this computer
// refuses the whole call before anything is made, and the refusal names what is connected (E:6.1).

// The names the app shows for each client (gui/app/start-copy.mjs clientClaude, clientCodex, ...): the board 6-09b reads "Connected: Claude and OpenAI."
export const CLIENT_NAMES = Object.freeze({ claude: 'Claude', codex: 'OpenAI', cursor: 'Cursor', lyra: 'Lyra' });
export const TEAM_MEMBERS_MAX = 12;
const FIELDS = ['title', 'members', 'leader', 'requestId'];
const MEMBER_FIELDS = ['name', 'templateId', 'client'];

const listText = names => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;

// The refusal of a client that is not connected: "Cursor is not connected on this computer. Connected: Claude and OpenAI."
export function notConnectedText(missing, connected) {
  const names = missing.map(id => CLIENT_NAMES[id] ?? id);
  return `${listText(names)} ${names.length === 1 ? 'is' : 'are'} not connected on this computer. Connected: ${connected.length ? listText(connected.map(item => item.title)) : 'none'}.`;
}

// The choice of a client the person named: its first model with its usual effort, as the person would find it in Runs in.
function choiceOn(client) {
  const model = client.models[0];
  if (client.id === 'lyra') return { client: 'lyra', model: model.id, effort: null, mode: model.modes.includes('normal') ? 'normal' : model.modes[0] };
  return { client: client.id, model: model.id, effort: model.efforts.includes('medium') ? 'medium' : model.efforts[0] ?? null, mode: null };
}

function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !FIELDS.includes(key)) || !isUuid(input.requestId)) {
    throw new CoreError(422, 'invalid_body', 'A team needs a title, its members and a stable request id.');
  }
  const title = groupTitle(input.title);
  if (!Array.isArray(input.members) || input.members.length < 2 || input.members.length > TEAM_MEMBERS_MAX) throw new CoreError(422, 'invalid_body', `A team has from 2 to ${TEAM_MEMBERS_MAX} members.`);
  const members = input.members.map(member => {
    if (!member || typeof member !== 'object' || Array.isArray(member) || Object.keys(member).some(key => !MEMBER_FIELDS.includes(key)) || typeof member.templateId !== 'string') {
      throw new CoreError(422, 'invalid_body', 'A member names a role template and may name a name and a client.');
    }
    if (member.name !== undefined && (typeof member.name !== 'string' || !member.name.trim() || member.name.length > 128 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(member.name))) throw new CoreError(422, 'invalid_body', 'A member name is one line of at most 128 characters.');
    if (member.client !== undefined && !Object.hasOwn(CLIENT_NAMES, member.client)) throw new CoreError(422, 'invalid_body', 'A client is claude, codex, cursor or lyra.');
    return { templateId: member.templateId, ...(member.name ? { name: member.name.trim() } : {}), ...(member.client ? { client: member.client } : {}) };
  });
  const leader = input.leader === undefined ? 0 : input.leader;
  if (!Number.isInteger(leader) || leader < 0 || leader >= members.length) throw new CoreError(422, 'invalid_body', 'The leader is the position of one member of the list.');
  return { title, members, leader };
}

export async function createTeam(context, input) {
  const actor = await assertOverseerCreation(context);
  const { title, members, leader } = validate(input);
  const roomId = uuidV8(['team', actor.unitId, input.requestId]);
  const existing = (await rawClusters(context)).find(item => item.cluster.id === roomId);
  const clients = await connectedClients(context);
  const overseer = (await readUnitStates(context)).find(record => record.id === actor.unitId);
  // Every client the person named is checked before any agent is made: a team is made whole or not at all.
  const missing = [...new Set(members.map(member => member.client).filter(id => id && !clients.some(client => client.id === id && client.connected === true)))];
  if (missing.length && !existing) {
    const connected = clients.filter(client => client.connected === true).map(client => ({ id: client.id, title: CLIENT_NAMES[client.id] ?? client.title ?? client.id }));
    // What the person is offered under the refusal (6-09b): the client the Overseer itself runs on, or Settings.
    const own = (() => { try { return JSON.parse(stateHeader(overseer?.bytes ?? Buffer.alloc(0), 'runs-in') || 'null')?.client ?? null; } catch { return null; } })();
    const instead = connected.find(item => item.id === own) ?? connected[0] ?? null;
    notePart(context, actor.unitId, ...(instead ? [{ kind: 'use-client', path: instead.id, label: missing[0] }] : []), { kind: 'open-settings', path: 'agents', label: missing[0] });
    // The Overseer's row says which client was refused until the person writes to it again (6-09b); the mark is the conversation's own.
    await setChatRefusal(context, directChatId(actor.unitId), missing[0]).catch(() => null);
    throw new CoreError(409, 'provider_not_connected', notConnectedText(missing, connected), { missing, connected });
  }
  // Every member is checked as its creation will check it, before the first agent is made: its template, its role, the client it runs in and that client's
  // boundary. A request that cannot be made whole makes nothing (D5).
  if (!existing) {
    const own = overseer ? stateRunsIn(overseer.bytes) : null;
    for (const member of members) {
      const template = await resolveRoleTemplate(context, member.templateId);
      if (template.role === 'overseer') throw new CoreError(403, 'forbidden', 'An agent cannot create another Overseer.');
      const client = member.client ? clients.find(item => item.id === member.client && item.connected === true) : null;
      const runsIn = client ? choiceOn(client) : own;
      if (!runsIn) throw new CoreError(409, 'agent_choice_required', 'The Overseer has no selected agent.');
      const checked = validateRunsIn(runsIn, clients);
      if (!launchBoundary(clients.find(item => item.id === checked.client))) throw new CoreError(409, 'scope_unavailable', 'The selected runtime has no verified native boundary.');
    }
  }
  const made = [], undo = [];
  try {
  for (const [index, member] of members.entries()) {
    const client = member.client ? clients.find(item => item.id === member.client && item.connected === true) : null;
    // Each agent has its own request (a caller that holds one request for the whole call, as the local tools do, must not give it to every agent).
    const result = await createConversation({ ...context, receipt: null }, { templateId: member.templateId, requestId: uuidV8(['team-member', actor.unitId, input.requestId, String(index)]),
      ...(client ? { agentChoice: choiceOn(client) } : {}), ...(member.name ? { alias: member.name } : {}) });
    made.push({ unitId: result.unitId, chatId: result.chatId, templateId: result.templateId, client: result.runsIn?.client ?? null, name: member.name ?? null });
    undo.push({ unitId: result.unitId, revision: result.unitRevision });
  }
  const room = await createRoomRecord(context, { id: roomId, title, members: made.map(item => item.unitId), leaderId: made[leader].unitId });
  notePart(context, actor.unitId, { kind: 'team', path: room.id, label: title });
  return { roomId: room.id, chatId: room.chatId, title, leaderId: made[leader].unitId, members: made, status: 'created' };
  } catch (error) {
    // A creation that still fails half way takes out the agents this call made, so a request makes the whole team or nothing.
    const { deleteUnit } = await import('./delete.mjs');
    const desktop = { ...context, receipt: null, principal: { audience: 'desktop', unitId: 'root:master' } };
    for (const item of undo.reverse()) await deleteUnit(desktop, item.unitId, { confirmed: true, expectedRevision: item.revision, machine: context.paths.machine }).catch(() => null);
    throw error;
  }
}
