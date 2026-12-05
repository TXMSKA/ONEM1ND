import { element, pathIcon } from './components.mjs';
import { askButton, askFrame, askText, clockText, reviewBody } from './ask-card.mjs';
import { clientLabel, clusterLead } from './clusters.mjs';
import { displayName, unitDisplayName, unitRoleName } from './hierarchy.mjs';

// Rooms (B21d, board row 14). A room is a group conversation with several agent members: a row of the conversation list with its
// agents under it, a header that says who leads it, the tabs Chat, Work and Members, the message box that says who answers before
// sending, the @ picker of the members not yet named, the line of a passed word and the "Read by N" under a group's round.

const P = {
  room: 'M4 4h16v16H4zM9 9h6v6H9z',
  lead: 'M12 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M18 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M12 9v3M7.5 15.5 12 12l4.5 3.5',
  agent: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
  chevron: 'M6 9l6 6 6-6',
  right: 'M9 6l6 6-6 6',
  up: 'M6 15l6-6 6 6',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
  pass: 'M3 12h13M11 7l5 5-5 5M20 5v14',
  answers: 'M4 5h16v11H9l-5 4z',
  plus: 'M12 5v14M5 12h14',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5',
  stop: 'M7 7h10v10H7z',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  check: 'M5 12l4.5 4.5L19 7',
  spin: 'M12 3a9 9 0 1 1-9 9',
  hand: 'M9 11V5a1.5 1.5 0 0 1 3 0v5M12 10V4.5a1.5 1.5 0 0 1 3 0V11M15 11V7a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-2.5-4.5a1.5 1.5 0 0 1 2.6-1.5L9 14',
  dot: 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  group: 'M3 8h11v8H8l-5 4zM10 8V4h11v9h-2l2 3-5-3',
  close: 'M6 6l12 12M18 6 6 18',
};
const glyph = (document, name, className = 'icon') => pathIcon(document, P[name], className);

export const ROOM_COPY = {
  room: ['Group chat', 'Chat grupal'],
  subLead: ['Group chat, {count} agents, {lead} leads', 'Chat grupal, {count} agentes, lidera {lead}'],
  subNoLead: ['Group chat, {count} agents, no lead', 'Chat grupal, {count} agentes, sin líder'],
  subPlain: ['Group chat, {count} agents', 'Chat grupal, {count} agentes'],
  // The phone's list still says "Room" (board b5-ph-list-some); only the desktop's header and list were drawn again.
  subPhone: ['Room, {count} agents', 'Sala, {count} agentes'],
  agents: ['{count} agents', '{count} agentes'],
  more: ['{count} more', '{count} más'],
  chat: ['Chat', 'Chat'], work: ['Work', 'Trabajo'], members: ['Members', 'Miembros'],
  moreMenu: ['More', 'Más'],
  oneLine: ['Compact', 'Compacto'],
  fullLines: ['Expanded', 'Expandido'],
  toEveryone: ['to everyone', 'para todos'],
  to: ['to {name}', 'para {name}'],
  passed: ['{lead} passed the word to {name}, {time}', '{lead} dio la palabra a {name}, {time}'],
  readBy: ['Read by {count}', 'Leído por {count}'],
  answers: ['Answers:', 'Responde:'],
  answersMany: ['Answers:', 'Responden:'],
  theLeader: ['the leader', 'el líder'],
  theGroup: ['the group, {count}', 'el grupo, {count}'],
  and: ['{first} and {last}', '{first} y {last}'],
  messageTo: ['Message {name}...', 'Mensaje para {name}...'],
  mentionHint: ['An agent named answers. The others read the message.', 'Responde el agente nombrado. Los demás leen el mensaje.'],
  mentionList: ['Members to name', 'Miembros para nombrar'],
  membersLine: ['{count} agents, each reading what is said here.', '{count} agentes, cada uno lee lo que se dice aquí.'],
  addAgent: ['Add agent', 'Agregar agente'],
  leadTag: ['Lead', 'Líder'],
  changeLead: ['Change lead', 'Cambiar líder'],
  removeMember: ['Remove', 'Quitar'],
  memberLeft: ['{name} left the group chat.', '{name} salió del chat grupal.'],
  // 6-09a, 6-09b: the card of a team the Overseer made and the two answers under its refusal.
  useClient: ['Use {client}', 'Usar {client}'],
  useClientAsk: ['Use {client} instead of {missing}.', 'Usar {client} en lugar de {missing}.'],
  openSettings: ['Open Settings', 'Abrir Ajustes'],
  onMachine: ['on {machine}', 'en {machine}'],
  working: ['Working', 'Trabajando'],
  waitingOnYou: ['Waiting on you', 'Pendiente de respuesta'],
  ready: ['Ready', 'Listo'],
  stopped: ['Stopped', 'Detenido'],
  failed: ['Failed', 'Falló'],
  workNone: ['No plan in this room yet.', 'Esta sala todavía no tiene un plan.'],
  workNoneLead: ['When {lead} is asked for a plan in Chat, its draft appears here to edit and run.', 'Cuando se pide un plan a {lead} en el chat, el borrador aparece aquí para editarlo y ejecutarlo.'],
  workNoneGroup: ['When a plan is asked for in Chat, its draft appears here to edit and run.', 'Cuando se pide un plan en el chat, el borrador aparece aquí para editarlo y ejecutarlo.'],
  draftWaiting: ['Draft, waiting on you', 'Borrador, pendiente de respuesta'],
  planTitle: ['Plan: {title}', 'Plan: {title}'],
  draftPurpose: ['{count} tasks for {agents} agents. Tasks can be changed, added or removed before it runs.', '{count} tareas para {agents} agentes. Las tareas se pueden cambiar, agregar o quitar antes de ejecutar.'],
  draftPurposeOne: ['{count} tasks for 1 agent. Tasks can be changed, added or removed before it runs.', '{count} tareas para 1 agente. Las tareas se pueden cambiar, agregar o quitar antes de ejecutar.'],
  nothingRuns: ['Nothing runs yet. Run starts the plan here, and each task shows its agent and its state.', 'Todavía no se ejecuta nada. Ejecutar inicia el plan aquí, y cada tarea muestra su agente y su estado.'],
  sendBack: ['Send back', 'Devolver'],
  editRun: ['Run', 'Ejecutar'],
  stopRun: ['Stop', 'Detener'],
  runningSince: ['Running since {time}, run by you', 'En ejecución desde las {time}, iniciado por la persona'],
  progress: ['{done} of {total} tasks done', '{done} de {total} tareas hechas'],
  reviewTitle: ['Review task {n}: {title}', 'Revisar la tarea {n}: {title}'],
  accept: ['Accept', 'Aceptar'],
  done: ['Done {time}', 'Hecha {time}'],
  doneGroup: ['Done', 'Hechas'],
  runningNext: ['Running and next', 'En ejecución y siguientes'],
  running: ['Running', 'En ejecución'],
  after: ['After task {n}', 'Después de la tarea {n}'],
  next: ['Next', 'Siguiente'],
  alsoIn: ['Also in {room}', 'También en {room}'],
  alsoInList: ['also in {rooms}', 'también en {rooms}'],
  alsoRead: ['{name} read this in {room}, where it is also a member.', '{name} leyó esto en {room}, donde también es miembro.'],
};

export function roomText(language, key, values = {}) {
  const pair = ROOM_COPY[key] ?? [key, key];
  return String(pair[language === 'es' ? 1 : 0]).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
}

// ---- the room model ---------------------------------------------------------------------------------------------------------
// A room is a group of the canvas that holds no folder or repository and has two agents or more.
export function roomMembers(cluster, units = []) {
  const byId = new Map(units.filter(unit => unit && !unit.removed && unit.role !== 'master').map(unit => [unit.id, unit]));
  return (cluster?.members ?? []).map(id => byId.get(id)).filter(Boolean);
}

export function isRoom(cluster, units = []) {
  return Boolean(cluster && !cluster.deleted && (cluster.link?.kind ?? 'none') === 'none' && roomMembers(cluster, units).length >= 2);
}

export const roomLeader = (cluster, units = []) => clusterLead(cluster, units);

export function roomSummary(language, cluster, units = [], { leadKnown = true } = {}) {
  const members = roomMembers(cluster, units), lead = roomLeader(cluster, units);
  if (lead) return roomText(language, 'subLead', { count: members.length, lead: unitDisplayName(lead) });
  return roomText(language, leadKnown ? 'subNoLead' : 'subPlain', { count: members.length });
}

const joinNames = (language, names) => names.length < 2 ? names.join('') : roomText(language, 'and', { first: names.slice(0, -1).join(', '), last: names.at(-1) });

// The line in the message box that says who answers before sending (B21d): the leader, the group with its size, or the named agents.
export function answerLine(language, { members = [], leader = null, mentions = [] } = {}) {
  if (leader) return { label: roomText(language, 'answers'), value: roomText(language, 'theLeader'), mode: 'leader' };
  const named = mentions.map(id => members.find(unit => unit.id === id)).filter(Boolean);
  if (named.length) return { label: roomText(language, named.length > 1 ? 'answersMany' : 'answers'), value: joinNames(language, named.map(unitDisplayName)), mode: 'named' };
  return { label: roomText(language, 'answers'), value: roomText(language, 'theGroup', { count: members.length }), mode: 'group' };
}

// The members named in a text, as "@Name": longer names first, so "@Shop developer 2" never reads as "@Shop developer".
export function mentionsIn(value, members = []) {
  const textValue = String(value ?? ''), found = [];
  const named = [...members].sort((left, right) => unitDisplayName(right).length - unitDisplayName(left).length);
  let rest = textValue;
  for (const unit of named) {
    const token = `@${unitDisplayName(unit)}`;
    const at = rest.indexOf(token);
    if (at < 0) continue;
    found.push({ id: unit.id, at: textValue.indexOf(token) });
    rest = rest.split(token).join(' '.repeat(token.length));
  }
  return found.sort((left, right) => left.at - right.at).map(item => item.id);
}

// The "@..." being typed at the caret, or null.
export function mentionQuery(value, caret = String(value ?? '').length) {
  const before = String(value ?? '').slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1]))) return null;
  const query = before.slice(at + 1);
  if (query.length > 40 || /\n/.test(query) || /\s{2}/.test(query)) return null;
  return { start: at, query };
}

// The members the @ picker offers: those not named yet, matching what is typed.
export function mentionChoices(members = [], mentioned = [], query = '') {
  const needle = String(query ?? '').trim().toLocaleLowerCase();
  return members.filter(unit => !mentioned.includes(unit.id) && (!needle || unitDisplayName(unit).toLocaleLowerCase().startsWith(needle)));
}

// The text with a picked member put in place of the "@..." being typed.
export function insertMention(value, caret, unit) {
  const found = mentionQuery(value, caret);
  if (!found) return { value, caret };
  const token = `@${unitDisplayName(unit)} `;
  const next = `${value.slice(0, found.start)}${token}${value.slice(caret).replace(/^\s+/, '')}`;
  return { value: next, caret: found.start + token.length };
}

// A message split into its plain parts and its "@Name" chips; an agent's message that opens with a name is addressed to it.
export function messageSegments(body, members = []) {
  const textValue = String(body ?? ''), names = [...members].sort((left, right) => unitDisplayName(right).length - unitDisplayName(left).length);
  const parts = [];
  let index = 0, plain = '';
  while (index < textValue.length) {
    const unit = textValue[index] === '@' ? names.find(item => textValue.startsWith(`@${unitDisplayName(item)}`, index)) : null;
    if (unit) {
      if (plain) parts.push({ text: plain }); plain = '';
      parts.push({ mention: unit.id, text: `@${unitDisplayName(unit)}` });
      index += unitDisplayName(unit).length + 1;
    } else { plain += textValue[index]; index += 1; }
  }
  if (plain) parts.push({ text: plain });
  return parts;
}

export function addressedTo(body, members = []) {
  const parts = messageSegments(String(body ?? '').trimStart(), members);
  if (!parts[0]?.mention) return { to: null, body };
  const rest = parts.slice(1).map(part => part.text).join('').replace(/^[\s,:]+/, '');
  return { to: parts[0].mention, body: rest };
}

// ---- the conversation list ------------------------------------------------------------------------------------------------
// The project an agent's conversation is listed under: the folder group it belongs to, else the project of its scope, else none.
export function projectOf(unit, clusters = []) {
  if (!unit) return null;
  const folder = clusters.find(cluster => cluster && !cluster.deleted && (cluster.link?.kind ?? 'none') !== 'none' && (cluster.id === unit.clusterId || (cluster.members ?? []).includes(unit.id)));
  const name = folder ? folder.title : unit.scope?.kind === 'project' ? unit.scope.name : '';
  return displayName(name) || null;
}

// A room is listed under a project when all its agents work in that one project.
function roomProject(members, clusters) {
  const names = new Set(members.map(unit => projectOf(unit, clusters)));
  return names.size === 1 ? [...names][0] : null;
}

// A room is a row with its agents under it. The agents of a room are not rows of their own; an agent in two rooms is under both.
// The open room, or the room of the open agent, shows its members; the others show how many agents they hold.
// On the phone (B21e, board frame b5-ph-list-some) a room is one row, "Room, N agents" then its status, with nothing under it; its
// agents keep their own rows, since the phone has nothing that opens a room's members.
export function roomListRows(rows, { clusters = [], units = [], selectedUnitId = null, selectedChatId = null, opened = new Set(), language = 'en', live = () => null, asks = {}, phone = false } = {}) {
  // Each agent's row says its project, for the headings of the list (board 7-1).
  for (const row of rows) if (row.kind === 'unit' && row.project === undefined) row.project = projectOf(row.unit, clusters);
  const rooms = new Map(), projects = new Map();
  for (const cluster of clusters) {
    if (isRoom(cluster, units)) rooms.set(cluster.chatId ?? cluster.id, cluster);
    // A project's own chat is the project's group chat: a row under its heading (board 7-1), opened with the tabs Chat, Work and Members.
    else if (cluster && !cluster.deleted && (cluster.link?.kind ?? 'none') !== 'none') projects.set(cluster.chatId ?? cluster.id, cluster);
  }
  if (!rooms.size && !projects.size) return rows;
  const inRoom = new Set([...rooms.values()].flatMap(cluster => roomMembers(cluster, units).map(unit => unit.id)));
  const result = [];
  for (const row of rows) {
    if (!phone && row.kind === 'unit' && inRoom.has(row.unit.id) && row.unit.role !== 'overseer') continue;
    const home = row.kind === 'chat' ? projects.get(row.chat.id) : null;
    if (home) {
      const held = roomMembers(home, units);
      result.push({ ...row, kind: 'room', room: home, groupId: home.id, projectChat: true, open: false, members: [], project: displayName(home.title),
        preview: phone ? row.preview : roomText(language, 'agents', { count: held.length }), asks: 0 });
      continue;
    }
    const cluster = row.kind === 'chat' ? rooms.get(row.chat.id) : null;
    if (!cluster) { result.push(row); continue; }
    const members = roomMembers(cluster, units);
    const open = !phone && (selectedChatId === row.chat.id || members.some(unit => unit.id === selectedUnitId) || opened.has(cluster.id));
    const size = roomText(language, phone ? 'subPhone' : 'agents', { count: members.length });
    result.push({ ...row, kind: 'room', room: cluster, groupId: cluster.id, open, members, project: roomProject(members, clusters),
      preview: phone ? [size, row.preview].filter(Boolean).join('. ') : open ? row.preview || size : size,
      asks: members.reduce((sum, unit) => sum + Math.max(0, Number(asks?.[unit.id]) || 0), 0) });
    if (open) for (const [index, unit] of members.entries()) {
      result.push({ id: `member:${cluster.id}:${unit.id}`, kind: 'member', unit, room: cluster, title: unitDisplayName(unit), preview: '', last: index === members.length - 1,
        lead: roomLeader(cluster, units)?.id === unit.id, live: live(unit), asks: Math.max(0, Number(asks?.[unit.id]) || 0), unread: 0 });
    }
  }
  return result;
}

// ---- the room's header and tabs -------------------------------------------------------------------------------------------
export function renderRoomHeader(document, { language = 'en', cluster, units = [], onMore }) {
  const members = roomMembers(cluster, units), lead = roomLeader(cluster, units);
  const faces = element(document, 'span', { class: 'rm-faces', 'aria-hidden': 'true', 'data-room-faces': String(members.length) },
    ...members.slice(0, 3).map(unit => element(document, 'span', { class: 'rm-face' }, glyph(document, unit.id === lead?.id ? 'lead' : 'agent', 'icon'))),
    members.length > 3 ? element(document, 'span', { class: 'rm-face rm-more', text: `+${members.length - 3}` }) : null);
  return element(document, 'header', { class: 'rm-head', 'data-room-header': cluster.id },
    element(document, 'span', { class: 'agent-avatar rm-avatar', 'aria-hidden': 'true' }, glyph(document, 'group')),
    element(document, 'div', { class: 'rm-titles' }, element(document, 'h2', { class: 'rm-title', text: displayName(cluster.title) }),
      element(document, 'p', { class: 'rm-sub', 'data-room-summary': 'true', text: roomSummary(language, cluster, units), title: roomSummary(language, cluster, units) })),
    faces,
    element(document, 'button', { type: 'button', class: 'icon-button agent-more', 'data-action': 'room-more', 'aria-label': roomText(language, 'moreMenu'), title: roomText(language, 'moreMenu'), onclick: onMore }, glyph(document, 'more')));
}

export function renderRoomTabs(document, { language = 'en', tab = 'chat', id, onSelect }) {
  const bar = element(document, 'div', { class: 'session-tabs rm-tabs', role: 'tablist', 'aria-label': roomText(language, 'room') });
  for (const key of ['chat', 'work', 'members']) {
    bar.append(element(document, 'button', { type: 'button', class: 'session-tab', role: 'tab', id: `room-${id}-${key}`, 'data-action': `room-${key}`, 'data-room-tab': key,
      'aria-selected': String(tab === key), 'aria-controls': `room-${id}-panel`, tabindex: tab === key ? '0' : '-1', text: roomText(language, key), onclick: () => onSelect(key) }));
  }
  return bar;
}

// ---- the chat ----------------------------------------------------------------------------------------------------------------
export function renderPassLine(document, { language = 'en', lead, to, at }) {
  return element(document, 'p', { class: 'rm-line rm-pass', 'data-room-pass': to },
    glyph(document, 'pass'), element(document, 'span', {}, ...interleave(document, roomText(language, 'passed', { lead: '\u0000', name: '\u0001', time: clockText(language, at) }), { '\u0000': lead, '\u0001': to })));
}

export function renderReadBy(document, { language = 'en', count }) {
  return element(document, 'p', { class: 'rm-line rm-read', 'data-room-read': String(count) }, glyph(document, 'eye'), element(document, 'span', { text: roomText(language, 'readBy', { count }) }));
}

// An agent that is a member of another room and names that room in its message read it there: the room it names, or null.
export function alsoReadIn(message, room, clusters = [], units = []) {
  const body = String(message?.body ?? '');
  if (!message?.fromId || !body) return null;
  // The name as whole words, whatever its case; a longer name is tried first, so "Release checks" is not read as "Release".
  const names = title => new RegExp(`(?<![\\p{L}\\p{N}])${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
  const titleOf = cluster => String(displayName(cluster.title ?? '') ?? '');
  return [...clusters].sort((left, right) => titleOf(right).length - titleOf(left).length).find(other => other.id !== room?.id && isRoom(other, units)
    && (other.members ?? []).includes(message.fromId) && titleOf(other) && names(titleOf(other)).test(body)) ?? null;
}

export function renderAlsoRead(document, { language = 'en', name, room, id }) {
  return element(document, 'p', { class: 'rm-line rm-also', 'data-room-also': id }, glyph(document, 'room'), element(document, 'span', { text: roomText(language, 'alsoRead', { name, room }) }));
}

// The asks a room's chat shows: the pending asks of its members, the oldest first; one shows at a time, the rest wait behind it.
export function roomAsks(items = [], cluster, units = []) {
  const members = new Set(roomMembers(cluster, units).map(unit => unit.id));
  return items.filter(item => item.kind === 'ask' && item.state === 'pending' && members.has(item.unitId))
    .sort((left, right) => String(left.since ?? '').localeCompare(String(right.since ?? '')));
}

const interleave = (document, template, names) => template.split(/(\u0000|\u0001)/).filter(Boolean).map(part => names[part] !== undefined ? element(document, 'b', { text: names[part] }) : part);

// The text of a bubble with its "@Name" chips.
export function renderSegments(document, body, members = []) {
  return messageSegments(body, members).map(part => part.mention ? element(document, 'span', { class: 'rm-chip', 'data-mention': part.mention, text: part.text }) : part.text);
}

// ---- the message box ------------------------------------------------------------------------------------------------------
export function renderAnswerLine(document, line) {
  return element(document, 'p', { class: 'rm-answers', 'data-answers': line.mode, 'aria-live': 'polite' }, glyph(document, 'answers'),
    element(document, 'span', { class: 'rm-answers-label', text: line.label }), ' ', element(document, 'b', { class: 'rm-answers-value', text: line.value }));
}

export function renderMentionPicker(document, { language = 'en', items = [], active = 0, onPick, leadId = null }) {
  const list = element(document, 'div', { class: 'rm-pick', role: 'listbox', id: 'room-mention-list', 'aria-label': roomText(language, 'mentionList'), 'data-mention-picker': String(items.length) });
  const scroll = element(document, 'div', { class: 'rm-pick-scroll' });
  for (const [index, unit] of items.entries()) {
    scroll.append(element(document, 'div', { class: 'rm-pick-item', role: 'option', id: `room-mention-${index}`, 'data-mention-option': unit.id, 'aria-selected': String(index === active),
      onmousedown: event => { event.preventDefault?.(); onPick(unit); } },
    element(document, 'span', { class: 'rm-pick-av', 'aria-hidden': 'true' }, glyph(document, 'agent')),
    element(document, 'span', { class: 'rm-pick-t' }, element(document, 'b', { text: unitDisplayName(unit) }), element(document, 'span', { text: memberLine(language, unit) })),
    unit.id === leadId ? element(document, 'span', { class: 'rm-tag', 'data-lead-tag': 'true', text: roomText(language, 'leadTag') }) : null));
  }
  list.append(scroll, element(document, 'p', { class: 'rm-pick-hint', text: roomText(language, 'mentionHint') }));
  return list;
}

// The collision rule of every open list (base2fix): down when it fits, otherwise the side with more room, height capped to that
// room, scrolling, the chosen item in view. The @ picker sits over the message box's width and never over the box itself.
export function placeMentionPicker(panel) {
  const pick = panel?.querySelector?.('.rm-pick');
  const field = panel?.querySelector?.('.composer-field');
  const view = panel?.ownerDocument?.defaultView;
  if (!pick || !field || !view || typeof field.getBoundingClientRect !== 'function') return null;
  const transcript = panel.querySelector('.transcript') ?? panel;
  // Out of the flow first, so the message box is measured where it stands without the list.
  pick.style.position = 'fixed';
  const box = field.getBoundingClientRect(), top = transcript.getBoundingClientRect().top + 8;
  const scroll = pick.querySelector('.rm-pick-scroll');
  // 240 px wide, from the left edge of the message box (board 7-3b); a narrower box keeps its own width.
  Object.assign(pick.style, { position: 'fixed', left: `${box.left}px`, width: `${Math.min(box.width, 240)}px`, top: 'auto', bottom: 'auto', maxHeight: '' });
  if (scroll) scroll.style.maxHeight = '';
  const natural = pick.getBoundingClientRect().height;
  const below = view.innerHeight - 8 - (box.bottom + 6), above = box.top - 6 - top;
  const up = natural > below && above > below;
  const room = Math.max(96, up ? above : below);
  if (up) pick.style.bottom = `${view.innerHeight - (box.top - 6)}px`; else pick.style.top = `${box.bottom + 6}px`;
  pick.classList.toggle('up', up);
  if (natural > room && scroll) scroll.style.maxHeight = `${Math.max(48, room - (natural - scroll.getBoundingClientRect().height))}px`;
  const chosen = scroll?.querySelector('[aria-selected="true"]');
  if (chosen && scroll && chosen.offsetTop + chosen.offsetHeight > scroll.clientHeight) scroll.scrollTop = Math.max(0, chosen.offsetTop - (scroll.clientHeight - chosen.offsetHeight) / 2);
  return { up, room };
}

// ---- the members view ------------------------------------------------------------------------------------------------------
const providerName = (unit, language) => unit?.runsIn?.client ? (unit.runsIn.client === 'lyra' ? 'Local' : clientLabel(unit.runsIn.client, language)) : '';

// `also` names the other rooms the agent is a member of: "OpenAI, also in Release, Store page" (board 7-4e).
export function memberLine(language, unit, machine = null, also = [], state = '') {
  // The second line of a row: the role, the provider, then what the agent is doing when it is not simply ready (board 7-3d, 7-4e: `member(key, { extra })`).
  const parts = [unitRoleName(unit, language), providerName(unit, language), state && state !== 'ready' ? roomText(language, state) : ''].filter(Boolean);
  if (also.length) parts.push(roomText(language, 'alsoInList', { rooms: also.join(', ') }));
  const line = parts.join(', ');
  return unit.machine && machine && unit.machine !== machine ? `${line}, ${roomText(language, 'onMachine', { machine: unit.machine })}` : line;
}

export function memberState(unit, live = null, waiting = false) {
  if (waiting || live?.kind === 'waiting') return 'waitingOnYou';
  if (live?.kind === 'working' || ['busy', 'working', 'active'].includes(unit?.status)) return 'working';
  if (live?.kind === 'failed') return 'failed';
  if (live?.kind === 'stopped') return 'stopped';
  return 'ready';
}

export function renderRoomMembers(document, { language = 'en', cluster, units = [], machine = null, live = () => null, waiting = () => false, onAdd, onOpen, onChangeLead, onRemove, id, rooms = [] }) {
  const members = roomMembers(cluster, units), lead = roomLeader(cluster, units);
  const root = element(document, 'section', { class: 'rm-members', role: 'tabpanel', id: `room-${id}-panel`, 'aria-labelledby': `room-${id}-members`, 'data-room-members': String(members.length) },
    element(document, 'div', { class: 'rm-members-head' }, element(document, 'p', { title: roomText(language, 'membersLine', { count: members.length }), text: roomText(language, 'agents', { count: members.length }) }),
      element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'room-add-agent', onclick: onAdd }, glyph(document, 'plus'), roomText(language, 'addAgent'))));
  const list = element(document, 'div', { class: 'rm-member-list' });
  // The group a x left with one agent has ended as a room and lists no rows (P18d); a group of one made on its own keeps its row.
  for (const unit of cluster?.endedRoom === true && members.length < 2 ? [] : members) {
    const state = memberState(unit, live(unit), waiting(unit));
    const chosen = unit.id === lead?.id, name = unitDisplayName(unit);
    // A row holds buttons of its own (7-3d), so it is not a button: it opens the agent on a click or on Enter, and the buttons keep their own.
    const stop = event => event?.stopPropagation?.();
    list.append(element(document, 'div', { class: 'rm-member', tabindex: '0', 'data-room-member': unit.id, 'data-member-state': state, onclick: () => onOpen?.(unit),
      onkeydown: event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault?.(); onOpen?.(unit); } } },
      element(document, 'span', { class: 'rm-member-av', 'aria-hidden': 'true' }, glyph(document, chosen ? 'lead' : 'agent')),
      element(document, 'span', { class: 'rm-member-t' }, element(document, 'span', { class: 'rm-member-n' }, element(document, 'b', { text: name }),
        chosen ? element(document, 'span', { class: 'rm-tag', 'data-lead-tag': 'true', text: roomText(language, 'leadTag') }) : null),
      element(document, 'span', { class: 'rm-member-s', text: memberLine(language, unit, machine, rooms.filter(other => other.id !== cluster.id && isRoom(other, units) && (other.members ?? []).includes(unit.id)).map(other => displayName(other.title)), state) })),
      onChangeLead || onRemove ? element(document, 'span', { class: 'rm-member-end' },
        !chosen && onChangeLead ? element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'room-change-lead', onclick: event => { stop(event); onChangeLead(unit); } }, roomText(language, 'changeLead')) : null,
        // The x is on every row, a group of two included (board 7-4a): taking one of two out leaves one agent and ends the room.
        onRemove ? element(document, 'button', { type: 'button', class: 'o-btn quiet', 'data-action': 'room-remove-member', 'aria-label': `${roomText(language, 'removeMember')} ${name}`, title: roomText(language, 'removeMember'), onclick: event => { stop(event); onRemove(unit); } }, glyph(document, 'close')) : null) : null));
  }
  root.append(list);
  return root;
}

// ---- a team the Overseer made, and the answers under a refusal (boards 6-09a, 6-09b) -----------------------------------------------
// The card under "Done.": one row for each agent of the group the Overseer made, the lead first with its tag, each opening that agent.
export function renderTeamCard(document, { language = 'en', group, units = [], iconFor = null, onOpen }) {
  const members = roomMembers(group, units), lead = roomLeader(group, units);
  const ordered = [...members.filter(unit => unit.id === lead?.id), ...members.filter(unit => unit.id !== lead?.id)];
  const box = element(document, 'div', { class: 'rm-team', 'data-team-card': group.id, 'data-team-members': String(ordered.length) });
  for (const unit of ordered) {
    box.append(element(document, 'button', { type: 'button', class: 'o-row rm-team-row', 'data-team-member': unit.id, onclick: () => onOpen?.(unit) },
      element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, iconFor?.(unit) ?? glyph(document, unit.id === lead?.id ? 'lead' : 'agent')),
      element(document, 'span', { class: 'o-rt' }, element(document, 'span', { class: 'o-rn', text: unitDisplayName(unit) }), element(document, 'span', { class: 'o-rp', text: clientLabel(unit.runsIn?.client, language) })),
      unit.id === lead?.id ? element(document, 'span', { class: 'rm-tag', 'data-lead-tag': 'true', text: roomText(language, 'leadTag') }) : null,
      glyph(document, 'right')));
  }
  return box;
}

// Under the refusal of a client that is not connected: use the one the Overseer runs on, or open Settings to connect the other.
export function renderProviderOffer(document, { language = 'en', offers = [], onUse, onSettings }) {
  const row = element(document, 'div', { class: 'o-acts rm-offer', 'data-provider-offer': String(offers.length) });
  for (const offer of offers) {
    if (offer.kind === 'use-client') row.append(element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'offer-use-client', 'data-client': offer.client, onclick: () => onUse?.(offer),
      text: roomText(language, 'useClient', { client: clientLabel(offer.client, language) }) }));
    else row.append(element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'offer-open-settings', onclick: () => onSettings?.(offer), text: roomText(language, 'openSettings') }));
  }
  return row;
}

// ---- the work view ---------------------------------------------------------------------------------------------------------
// The room's plans (merged difference 6): none yet, a draft as the edit then run ask, the running plan with its review ask on top
// and its tasks, and, with many tasks, the done ones folded into one row.
export function roomWorkPhase(model) { return model.running ? 'running' : model.draft ? 'draft' : 'none'; }

const taskStateWords = (language, task) => task.state === 'done' ? roomText(language, 'done', { time: task.doneAt ? clockText(language, task.doneAt) : '' }).trim()
  : task.state === 'review' ? roomText(language, 'waitingOnYou') : task.state === 'busy' ? roomText(language, 'running')
    : task.after ? roomText(language, 'after', { n: task.after }) : roomText(language, 'next');
const taskStateGlyph = task => task.state === 'done' ? 'check' : task.state === 'review' ? 'hand' : task.state === 'busy' ? 'spin' : 'dot';

function taskRow(document, language, task) {
  return element(document, 'div', { class: 'rm-task', 'data-room-task': String(task.n), 'data-task-state': task.state },
    element(document, 'span', { class: 'rm-task-n', text: String(task.n) }),
    element(document, 'span', { class: 'rm-task-t' }, element(document, 'b', { text: task.title }),
      element(document, 'span', { class: 'rm-task-a' }, glyph(document, 'agent'), element(document, 'span', { text: task.agent }))),
    element(document, 'span', { class: `rm-task-s ${task.state}` }, glyph(document, taskStateGlyph(task)), element(document, 'span', { text: taskStateWords(language, task) })));
}

export function renderRoomWork(document, model, actions = {}) {
  const language = model.language ?? 'en', phase = roomWorkPhase(model);
  const root = element(document, 'section', { class: 'rm-work', role: 'tabpanel', id: `room-${model.id}-panel`, 'aria-labelledby': `room-${model.id}-work`, 'data-room-work': phase });
  if (phase === 'none') {
    root.append(element(document, 'div', { class: 'rm-empty', 'data-empty': 'room-work' }, element(document, 'span', { class: 'rm-empty-ic', 'aria-hidden': 'true' }, glyph(document, 'list')),
      element(document, 'p', { class: 'rm-empty-t', text: roomText(language, 'workNone') }),
      element(document, 'p', { class: 'rm-empty-s', text: model.lead ? roomText(language, 'workNoneLead', { lead: model.lead }) : roomText(language, 'workNoneGroup') })));
    return root;
  }
  if (phase === 'draft') {
    const draft = model.draft;
    root.append(element(document, 'p', { class: 'rm-work-label', text: roomText(language, 'draftWaiting') }));
    const rows = element(document, 'div', { class: 'ask-items rm-draft-tasks' }, ...draft.tasks.map((task, index) => element(document, 'div', { class: 'ask-row rm-draft-task', 'data-room-draft-task': String(index + 1) },
      element(document, 'span', { class: 'rm-task-n', text: String(index + 1) }), element(document, 'b', { class: 'ask-in', text: task.title }), element(document, 'span', { class: 'ask-n', text: task.agent }))));
    root.append(askFrame(document, { language, shape: 'plan', who: draft.who, machine: draft.machine, icon: draft.leadIcon ? 'lead' : 'agent', time: clockText(language, draft.at),
      title: roomText(language, 'planTitle', { title: draft.title }), purpose: roomText(language, draft.agents === 1 ? 'draftPurposeOne' : 'draftPurpose', { count: draft.tasks.length, agents: draft.agents }),
      body: [rows], attributes: { 'data-room-draft': draft.id ?? 'draft' },
      actions: [askButton(document, { label: roomText(language, 'sendBack'), action: 'room-draft-send-back', onclick: actions.onSendBack }),
        askButton(document, { label: roomText(language, 'editRun'), action: 'room-draft-edit-run', primary: true, icon: 'pen', onclick: actions.onEditRun })] }));
    root.append(element(document, 'p', { class: 'rm-work-note', text: roomText(language, 'nothingRuns') }));
    return root;
  }
  const run = model.running, total = run.tasks.length, doneCount = run.tasks.filter(task => task.state === 'done').length;
  const percent = total ? Math.round(doneCount / total * 100) : 0;
  root.append(element(document, 'section', { class: 'rm-run', 'data-room-run': run.id ?? 'run' },
    element(document, 'div', { class: 'rm-run-head' }, element(document, 'div', {}, element(document, 'b', { class: 'rm-run-title', text: roomText(language, 'planTitle', { title: run.title }) }),
      element(document, 'p', { class: 'rm-run-since', text: roomText(language, 'runningSince', { time: clockText(language, run.since) }) })),
    element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'room-stop-run', disabled: run.busy ? '' : null, onclick: actions.onStop }, glyph(document, 'stop'), roomText(language, 'stopRun'))),
    element(document, 'div', { class: 'rm-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(percent) }, element(document, 'i', { style: `width:${percent}%` })),
    element(document, 'p', { class: 'rm-run-count' }, element(document, 'span', { text: roomText(language, 'progress', { done: doneCount, total }) }), element(document, 'span', { text: `${percent}%` }))));
  if (model.review) {
    const review = model.review;
    root.append(askFrame(document, { language, shape: 'review', who: review.who, machine: review.machine, time: clockText(language, review.at),
      title: roomText(language, 'reviewTitle', { n: review.n, title: review.title }), purpose: askText(language, 'reviewPurpose'), body: reviewBody(document, language, review.report),
      attributes: { 'data-room-review': review.taskId ?? 'review' },
      actions: [askButton(document, { label: roomText(language, 'sendBack'), action: 'room-review-send-back', onclick: actions.onReviewSendBack }),
        askButton(document, { label: roomText(language, 'accept'), action: 'room-review-accept', primary: true, onclick: actions.onAccept })] }));
  }
  const done = run.tasks.filter(task => task.state === 'done');
  const fold = total > 8 && done.length > 1;
  if (fold) {
    const open = Boolean(model.doneOpen);
    root.append(element(document, 'button', { type: 'button', class: 'rm-done', 'data-action': 'room-done-tasks', 'aria-expanded': String(open), 'data-room-done': String(done.length), onclick: actions.onToggleDone },
      glyph(document, 'check'), element(document, 'b', { text: roomText(language, 'doneGroup') }), element(document, 'span', { text: String(done.length) }), glyph(document, open ? 'up' : 'chevron', 'icon rm-done-chev')));
    if (open) root.append(element(document, 'div', { class: 'rm-tasks' }, ...done.map(task => taskRow(document, language, task))));
    root.append(element(document, 'p', { class: 'rm-work-label', text: roomText(language, 'runningNext') }));
  }
  root.append(element(document, 'div', { class: 'rm-tasks', 'data-room-tasks': String(fold ? total - done.length : total) },
    ...(fold ? run.tasks.filter(task => task.state !== 'done') : run.tasks).map(task => taskRow(document, language, task))));
  return root;
}


