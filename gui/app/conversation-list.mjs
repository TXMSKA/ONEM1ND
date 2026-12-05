import { previewLine } from './chat-media.mjs';
import { element, icon, pathIcon } from './components.mjs';
import { displayName, openContextMenu, unitDisplayName, unitRoleName } from './hierarchy.mjs';
import { cardinal, text, unitContext } from './i18n.mjs';
import { moveFocus } from './lists.mjs';
import { liveRowText } from './session-copy.mjs';
import { clientLabel } from './clusters.mjs';
import { machinePreview, notAnsweringText } from './devices-view.mjs';
import { finalHook, setFinalHook } from './final-hooks.mjs';
import { listText } from './list-copy.mjs';
import { restoreArchived, restoreTarget } from './chats.mjs';

const providerName = language => id => id === 'lyra' ? 'Local' : clientLabel(id, language);

const SEARCH_ICON = 'M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-3.6-3.6';
// The mark a row carries for the state of its agent's session (B21b): working, stopped, failed, signed out, usage limit.
const LIVE_MARKS = Object.freeze({ working: 'M12 3a9 9 0 1 1-9 9', stopped: 'M8 8h8v8H8z', failed: 'M12 4 3 19h18zM12 10v4M12 16h.1',
  signedout: 'M10 17l5-5-5-5M15 12H3M15 4h4v16h-4', limit: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18', away: 'M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10', 'waiting-on': 'M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10' });

// Where an agent runs, on its row (B21e): another computer of this M1ND is named first; one that stopped answering says so.
export function placedPreview(language, row, text) {
  if (!row?.elsewhere) return text;
  if (row.away) return notAnsweringText(language, row.elsewhere);
  const value = String(text ?? '');
  return machinePreview(language, row.elsewhere, value ? value[0].toLocaleLowerCase(language) + value.slice(1) : '');
}

// Incubator and Genesis have a place at the end of the list: their unit when one exists, otherwise a row that offers to set it up.
const SERVICES = Object.freeze([{ role: 'incubator', labelKey: 'finalIncubator', glyph: 'bulb' }, { role: 'genesis', labelKey: 'finalGenesis', glyph: 'genesis' }]);

// `asks` counts what waits on the person in each agent's conversation (B21a); its row says so before its unread messages.
export function conversationRows({ units = [], chats = [], query = '', language = 'en', archived = false, offerServices = false, asks = {} } = {}) {
  const agents = new Map((archived ? [] : units).filter(unit => unit.id && unit.role !== 'master' && !unit.removed && !unit.deleted).map(unit => [unit.id, unit]));
  const direct = new Map();
  for (const chat of chats) {
    const member = chat.kind === 'direct' && chat.members?.length === 2 && chat.members.includes('root:master')
      ? chat.members.find(id => id !== 'root:master') : null;
    if (member && agents.has(member) && !chat.archived) direct.set(member, chat);
  }
  const preview = chat => previewLine(chat?.lastMessage);
  const rows = [...agents.values()].map(unit => {
    const chat = direct.get(unit.id);
    return { id: unit.id, kind: 'unit', unit, chat, title: unitDisplayName(unit),
      preview: preview(chat) || unitContext(language, unit.context) || unitRoleName(unit, language),
      unread: Math.max(0, Number(chat?.unread ?? unit.unread) || 0), asks: Math.max(0, Number(asks?.[unit.id]) || 0) };
  });
  const directIds = new Set([...direct.values()].map(chat => chat.id));
  for (const chat of chats) {
    if (directIds.has(chat.id) || Boolean(chat.archived) !== archived || !archived && chat.listed === false || chat.deleted) continue;
    rows.push({ id: `chat:${chat.id}`, kind: 'chat', chat, title: displayName(chat.title) || chat.id, preview: preview(chat), unread: Math.max(0, Number(chat.unread) || 0) });
  }
  const needle = query.trim().toLocaleLowerCase(language);
  const sorted = rows.filter(row => !needle || [row.title, row.preview, row.unit?.role, row.unit?.scope?.name].join(' ').toLocaleLowerCase(language).includes(needle))
    .sort((a, b) => Number(b.unit?.role === 'overseer') - Number(a.unit?.role === 'overseer')
      || Number(Boolean(b.chat?.pinned)) - Number(Boolean(a.chat?.pinned))
      || String(b.chat?.lastMessage?.timestamp ?? '').localeCompare(String(a.chat?.lastMessage?.timestamp ?? ''))
      || a.title.localeCompare(b.title, language) || a.id.localeCompare(b.id));
  // While the units are unknown, and while a search or the archive narrows the list, a missing service does not mean it is not set up.
  if (offerServices && !needle && !archived) {
    for (const service of SERVICES) {
      if (![...agents.values()].some(unit => unit.role === service.role)) {
        sorted.push({ id: `service:${service.role}`, kind: 'service', role: service.role, glyph: service.glyph, title: text(language, service.labelKey), preview: text(language, 'notSetUp'), unread: 0 });
      }
    }
  }
  return sorted;
}

const MEMBER_HEIGHT = 34;
// Each row sits in a slot of its height and a 4 px gap (board 7-1): a row 56, a project heading 26, an agent of a room 34.
const GAP = 4, HEADING_HEIGHT = 26;
const ROOM_ICON = 'M4 4h16v16H4zM9 9h6v6H9z';
const LEAD_ICON = 'M12 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M18 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M12 9v3M7.5 15.5 12 12l4.5 3.5';
const AGENT_ICON = 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3';
const CHEVRON_DOWN = 'M6 9l6 6 6-6', CHEVRON_RIGHT = 'M9 6l6 6-6 6';

// The conversations as the desktop list draws them (board 7-1): the Overseer first, then each project's conversations under its
// heading in the order the projects first appear, then the conversations outside any project under "No project". An agent of a room
// stays under its room. A search, the archive and the phone list the rows flat.
export function listEntries(rows, language = 'en') {
  const lead = [], groups = new Map(), loose = [];
  let current = loose;
  for (const row of rows) {
    if (row.kind === 'member') { current.push(row); continue; }
    if (row.kind === 'provisional' || row.unit?.role === 'overseer') { lead.push(row); current = lead; continue; }
    const project = row.project ?? (row.unit?.scope?.kind === 'project' ? displayName(row.unit.scope.name) : null);
    if (project && !groups.has(project)) groups.set(project, []);
    current = project ? groups.get(project) : loose;
    current.push(row);
  }
  const entries = [...lead];
  for (const [project, items] of groups) entries.push({ id: `heading:project:${project}`, kind: 'heading', title: project }, ...items);
  if (loose.length) entries.push({ id: 'heading:none', kind: 'heading', title: listText(language, 'noProject') }, ...loose);
  return entries;
}

// The rows the window draws: from the first that reaches into sight to the last that starts before its end, with a margin each side.
function offsetRange(tops, heights, total, scrollTop, height, margin = 448) {
  let start = 0;
  while (start < tops.length && tops[start] + heights[start] < scrollTop - margin) start += 1;
  let end = start;
  while (end < tops.length && tops[end] < scrollTop + height + margin) end += 1;
  return { start, end, before: tops[start] ?? total, after: end < tops.length ? total - tops[end] : 0 };
}

// An agent of a room, under the room's row: its name, a mark for the room's leader, and its state or what waits on the person.
function memberRow(document, row, { language, state, selected, position, size, onSelect }) {
  const node = element(document, 'button', { type: 'button', class: `o-row o-mem${row.last ? ' last' : ''}`, role: 'option', 'data-conversation': row.id, 'data-room-member-row': row.unit.id,
    'data-action': `conversation-${row.id}`, 'aria-selected': String(selected), 'aria-posinset': String(position), 'aria-setsize': String(size),
    tabindex: state.focusId === row.id ? '0' : '-1', title: row.title, onclick: () => { state.focusId = row.id; onSelect(row); } },
  element(document, 'span', { class: 'o-mem-av', 'aria-hidden': 'true' }, pathIcon(document, row.lead ? LEAD_ICON : AGENT_ICON, 'icon')),
  element(document, 'span', { class: 'o-rn', text: row.title }));
  if (row.asks) node.append(element(document, 'span', { class: 'o-badge o-ask-badge', 'data-ask-badge': String(row.asks), 'aria-label': cardinal(language, 'waitingOnYou', row.asks), text: row.asks }));
  else if (row.live && LIVE_MARKS[row.live.kind]) node.append(element(document, 'span', { class: `o-live ${row.live.kind}`, 'data-live-mark': row.live.kind, 'aria-hidden': 'true' }, pathIcon(document, LIVE_MARKS[row.live.kind], 'icon')));
  node.addEventListener('focus', () => { state.focusId = row.id; });
  return node;
}

// The rows each list panel was drawn from, so a hook can find the conversation behind a row it only sees as a node.
const PANELS = new WeakMap();

export function renderConversationList(document, { state, rows, language, selectedUnitId, selectedChatId, selectedGroupId = null, onToggleRoom = null, onProject = null, canCreate, canSetUp = true, onCreate, onSelect, onSearch, status = 'ready', onRetry, archived = false, hasArchived = true, onArchive, phone = false }) {
  const t = key => text(language, key);
  const panel = element(document, 'aside', { class: 'o-panel o-list', 'data-conversation-list': 'true', 'aria-label': t('conversations') });
  PANELS.set(panel, { rows });
  // The phone lists the conversations only (B21e): creating, rooms and the archive stay on the computer; search shows with many.
  if (!phone) panel.append(element(document, 'button', { type: 'button', class: 'o-new', 'data-action': 'new-conversation', disabled: canCreate ? null : '', onclick: onCreate },
    icon(document, 'plus'), t('newConversation')));
  const search = element(document, 'input', { type: 'search', class: 'o-search-input', 'data-conversation-search': 'true',
    'data-keep': 'conversations', 'aria-label': t('search'), placeholder: t('search'), value: state.query ?? '' });
  search.addEventListener('input', () => { state.query = search.value; state.scrollTop = 0; onSearch(); });
  // The field has the width of New conversation, with the search mark at its left.
  if (!phone || rows.length > 8 || state.query) panel.append(element(document, 'div', { class: 'o-search' }, pathIcon(document, SEARCH_ICON), search));
  const flat = phone || archived || Boolean(String(state.query ?? '').trim());
  const entries = flat ? rows : listEntries(rows, language);
  // The rows in the order they are drawn: the order the keyboard walks and the place each row announces.
  const ordered = flat ? rows : entries.filter(entry => entry.kind !== 'heading');
  const places = new Map(ordered.map((row, index) => [row, index + 1]));
  const host = element(document, 'div', { class: phone ? 'o-rows' : 'o-rows o-gap', role: 'listbox', tabindex: '0', 'aria-label': t('conversations'), 'data-action': 'conversation-list', 'data-conversation-rows': String(rows.length) });
  state.rowHeight = 56;
  // A room's agents sit under it in shorter rows (B21d), so each row has its own height and the window is measured by offsets.
  const heights = entries.map(entry => (entry.kind === 'heading' ? HEADING_HEIGHT : entry.kind === 'member' ? MEMBER_HEIGHT : state.rowHeight) + (phone ? 0 : GAP));
  const tops = [];
  let total = 0;
  for (const height of heights) { tops.push(total); total += height; }
  const paint = (focus = false) => {
    const retainFocus = document.activeElement?.getAttribute?.('data-conversation') && host.contains(document.activeElement);
    state.height = host.clientHeight || state.height || 560;
    if (state.scrollTop >= total) state.scrollTop = 0;
    const range = offsetRange(tops, heights, total, state.scrollTop, state.height);
    const spacer = height => element(document, 'div', { 'aria-hidden': 'true', style: `height:${height}px;flex:none` });
    const nodes = entries.slice(range.start, range.end).map(row => {
      if (row.kind === 'heading') {
        const head = element(document, 'div', { class: 'o-listhead', role: 'presentation', 'data-list-heading': row.id, text: row.title });
        // A project's name opens the project (board 6-08): its folder, its agents, its boards and texts.
        if (onProject && String(row.id).startsWith('heading:project:')) {
          head.setAttribute('class', 'o-listhead is-project');
          head.setAttribute('data-project-heading', row.title);
          head.addEventListener('click', () => onProject(row.title));
        }
        return head;
      }
      const position = places.get(row);
      if (row.kind === 'member') return memberRow(document, row, { language, state, selected: selectedUnitId === row.unit.id, position, size: rows.length, onSelect });
      const selected = row.kind === 'service' ? false : row.kind === 'room' ? selectedChatId === row.chat.id || selectedGroupId === row.room.id : row.unit ? selectedUnitId === row.unit.id : selectedChatId === row.chat.id;
      const lasting = row.away ? null : row.chat?.refusal ? listText(language, 'notConnected', { client: clientLabel(row.chat.refusal, language) }) : row.live && (LIVE_MARKS[row.live.kind] || row.live.kind === 'waiting' && row.live.detail === 'findings') ? liveRowText(row.live, language, providerName(language)) : null;
      const node = element(document, 'button', { type: 'button', class: 'o-row', role: 'option',
        'data-conversation': row.id, 'data-action': `conversation-${row.id}`, 'aria-selected': String(selected), 'aria-posinset': String(position), 'aria-setsize': String(rows.length),
        tabindex: state.focusId === row.id ? '0' : '-1', title: row.title, onclick: () => { state.focusId = row.id; onSelect(row); } },
      element(document, 'span', { class: 'o-av' }, row.kind === 'room' ? pathIcon(document, ROOM_ICON, 'icon') : icon(document, row.kind === 'service' ? row.glyph : row.unit?.role === 'overseer' ? 'crown' : row.unit ? 'executor' : 'chats')),
      element(document, 'span', { class: 'o-rt' }, element(document, 'span', { class: 'o-rn', text: row.title }), element(document, 'span', { class: 'o-rp', text: placedPreview(language, row, lasting ?? row.preview) })));
      if (row.elsewhere) node.setAttribute('data-runs-on', row.elsewhere);
      if (row.kind === 'room') {
        node.setAttribute('class', 'o-row o-room');
        node.setAttribute('data-room-row', row.room.id);
        node.setAttribute('data-room-members', String(row.members.length));
        if (!phone && !row.projectChat) node.setAttribute('aria-expanded', String(Boolean(row.open)));
        if (row.projectChat) node.setAttribute('data-project-chat', row.room.id);
      }
      if (row.kind === 'service') {
        node.setAttribute('data-service-row', row.role);
        node.setAttribute('aria-label', `${row.title}, ${row.preview}`);
        if (!canSetUp) node.setAttribute('aria-disabled', 'true');
      }
      // A lasting state of the agent's session says itself in the preview and with its mark (B21b); an ask waiting comes first.
      if (row.asks) node.append(element(document, 'span', { class: 'o-badge o-ask-badge', 'data-ask-badge': String(row.asks), 'aria-label': cardinal(language, 'waitingOnYou', row.asks), text: row.asks }));
      else if (row.away) node.append(element(document, 'span', { class: 'o-live away', 'data-live-mark': 'away', 'aria-hidden': 'true' }, pathIcon(document, LIVE_MARKS.away, 'icon')));
      else if (row.live && LIVE_MARKS[row.live.kind]) node.append(element(document, 'span', { class: `o-live ${row.live.kind}`, 'data-live-mark': row.live.kind, 'aria-hidden': 'true' }, pathIcon(document, LIVE_MARKS[row.live.kind], 'icon')));
      else if (row.unread) node.append(element(document, 'span', { class: 'o-badge', 'aria-label': text(language, 'unreadCount', { count: row.unread }), text: row.unread }));
      // The chevron opens or closes a room's agents without opening the room; the phone lists a room as one row, with no chevron.
      if (row.kind === 'room' && !phone && !row.projectChat) node.append(element(document, 'span', { class: 'o-room-toggle', 'data-action': `room-toggle-${row.room.id}`, 'aria-hidden': 'true',
        onclick: event => { event.stopPropagation?.(); onToggleRoom?.(row); } }, pathIcon(document, row.open ? CHEVRON_DOWN : CHEVRON_RIGHT, 'icon o-room-chev')));
      node.addEventListener('focus', () => { state.focusId = row.id; });
      return node;
    });
    host.replaceChildren(spacer(range.before), ...nodes, spacer(range.after));
    host.scrollTop = state.scrollTop;
    if (focus || retainFocus) (nodes.find(node => node.getAttribute('data-conversation') === state.focusId) ?? host).focus();
  };
  host.addEventListener('scroll', () => {
    if (host.scrollTop === state.scrollTop) return;
    state.scrollTop = host.scrollTop; paint();
  });
  host.addEventListener('keydown', event => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const direction = { ArrowDown: 1, ArrowUp: -1, Home: 'home', End: 'end' }[event.key];
    if (direction != null) {
      event.preventDefault();
      // moveFocus scrolls by one row height; the window here has rows of several heights, so it is told where the focus went and scrolls by offsets.
      const kept = state.scrollTop; moveFocus(state, ordered, direction); state.scrollTop = kept;
      const index = entries.findIndex(entry => entry.id === state.focusId);
      if (index >= 0) {
        if (tops[index] < state.scrollTop) state.scrollTop = tops[index];
        else if (tops[index] + heights[index] > state.scrollTop + state.height) state.scrollTop = Math.max(0, tops[index] + heights[index] - state.height);
      }
      paint(true);
    }
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); const row = ordered.find(row => row.id === state.focusId) ?? ordered[0]; if (row) onSelect(row);
    }
  });
  // Once the list is known, a search with no result says only "No matches." (board 4-13a); there is no button.
  const known = !['error', 'loading', 'idle'].includes(status);
  if (!rows.length) panel.append(element(document, 'p', { 'data-empty': 'conversations', class: known && state.query ? 'o-nomatch' : null, text: known && state.query ? listText(language, 'noMatches') : known && archived ? listText(language, 'noArchived') : t(status === 'error' ? 'listError' : status === 'loading' || status === 'idle' ? 'loadingList' : state.query ? 'emptySearch' : 'emptyChats') }));
  if (!rows.length && status !== 'error' && state.query && !known) panel.append(element(document, 'button', { type: 'button', class: 'o-btn quiet', 'data-action': 'clear-search', text: t('clearSearch'),
    onclick: () => { state.query = ''; state.scrollTop = 0; onSearch(); } }));
  if (status === 'error') panel.append(element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'retry-conversations', text: t('retry'), onclick: onRetry }));
  panel.append(host);
  // Archived shows only when something is archived (board 3-1), and always while the archived list is open, so its way back is there.
  if (!phone && (hasArchived || archived)) panel.append(element(document, 'button', { type: 'button', class: 'o-btn quiet', 'data-action': 'archived-chats', 'aria-pressed': String(archived), text: t('finalArchived'), onclick: onArchive }));
  paint();
  return panel;
}

// ---- the hooks of the final window ---------------------------------------------------------------------------------------------
// Archived is its own list (board 4-12): the panel has a head with a way back, the archived conversations, and no "New
// conversation". The Archived button of the conversation list keeps its place at the bottom, and goes while a search is typed.
// The button is the app's own control, so the way back is that same button drawn as the arrow: its handler stays the app's.
const BACK_ICON = 'M19 12H5M11 6l-6 6 6 6';
const ARCHIVE_ICON = 'M4 5h16v4H4zM6 9v10h12V9M10 13h4';
const RESTORE_ICON = 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5';

export function archivedListHook(node, ctx = {}) {
  const toggle = node?.querySelector?.('[data-action="archived-chats"]');
  if (!toggle || node.getAttribute('data-archived-list') != null) return node;
  const document = ctx.document ?? node.ownerDocument, language = ctx.language ?? 'en';
  if (toggle.getAttribute('aria-pressed') !== 'true') {
    if (String(node.querySelector('[data-conversation-search]')?.value ?? '').trim()) toggle.remove();
    return node;
  }
  node.setAttribute('data-archived-list', 'true');
  const count = Number(node.querySelector('[data-conversation-rows]')?.getAttribute('data-conversation-rows')) || 0;
  node.querySelector('[data-action="new-conversation"]')?.remove();
  toggle.remove();
  toggle.setAttribute('class', 'icon-button o-archived-back');
  toggle.setAttribute('aria-label', listText(language, 'back'));
  toggle.setAttribute('title', listText(language, 'back'));
  toggle.replaceChildren(pathIcon(document, BACK_ICON, 'icon'));
  node.insertBefore(element(document, 'div', { class: 'o-archived-head', 'data-archived-head': 'true' }, toggle,
    element(document, 'h2', { class: 'o-cn', text: listText(language, 'archived') }),
    element(document, 'span', { class: 'o-archived-count', text: count || '' })), node.children[0] ?? null);
  // A right click on an archived row offers Restore (board 4-12e); the click lands on the list, which draws its rows as it scrolls.
  const rows = PANELS.get(node)?.rows ?? [];
  node.querySelector('[data-conversation-rows]')?.addEventListener('contextmenu', event => {
    const id = event.target?.closest?.('[data-conversation]')?.getAttribute('data-conversation');
    const chat = rows.find(row => row.id === id)?.chat;
    if (!chat || !restoreTarget(chat)) return;
    event.preventDefault?.();
    const { menu } = openContextMenu(document, { x: event.clientX ?? 0, y: event.clientY ?? 0, label: listText(language, 'archived'), items: [{ id: 'restore', label: listText(language, 'restore'), run: () => restoreThen(ctx, chat) }], pointer: true });
    menu.classList.add('o-archived-menu');
    // The canvas menu's look (final-map.css), as every menu the app opens has it.
    menu.setAttribute('data-canvas-menu', 'true');
    menu.querySelector('[data-action="context-restore"]')?.replaceChildren(pathIcon(document, RESTORE_ICON, 'icon'), listText(language, 'restore'));
  });
  return node;
}

// Restores an archived conversation; once the service has done it the conversation is no longer archived and the shell is drawn again.
export async function restoreThen(ctx, chat) {
  const { name } = await restoreArchived(ctx.api, chat);
  chat.archived = false; chat.listed = true;
  ctx.rerender?.();
  // The board's toast (4-12f). ctx.toast is P1's; until it is there nothing is shown.
  ctx.toast?.(listText(ctx.language ?? 'en', 'restored', { name: displayName(name) }));
}

// An archived conversation has no message field: the bar that says so, with Restore, stands in its place.
export function restoreBar(document, language, { chat, api, rerender, toast }) {
  const target = restoreTarget(chat);
  const button = element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'restore-archived', disabled: target ? null : '',
    onclick: async () => {
      try { await restoreThen({ api, rerender, toast, language }, chat); } catch (error) { button.setAttribute('data-restore-error', error?.code ?? 'failed'); }
    } }, element(document, 'span', { text: listText(language, 'restore') }));
  return element(document, 'div', { class: 'o-archived-bar', 'data-archived-bar': chat.id },
    element(document, 'span', { class: 'o-archived-state', 'aria-hidden': 'true' }, pathIcon(document, ARCHIVE_ICON, 'icon')),
    element(document, 'span', { class: 'o-archived-words' }, element(document, 'b', { text: listText(language, 'archivedBar') })),
    element(document, 'span', { class: 'o-archived-actions' }, button));
}

// The composer is also P3's hook: this one changes it only for an archived conversation and returns the node unchanged otherwise.
export function archivedComposerHook(node, ctx = {}) {
  if (!ctx.chat?.archived) return node;
  return restoreBar(ctx.document ?? node.ownerDocument, ctx.language ?? 'en', { chat: ctx.chat, api: ctx.api, rerender: ctx.rerender, toast: ctx.toast });
}

// A name has one hook; a hook set earlier on the same name runs first and this one works on what it returned.
function registerAfter(name, hook) {
  const earlier = finalHook(name);
  setFinalHook(name, earlier ? (node, ctx) => hook(earlier(node, ctx) ?? node, ctx) : hook);
}
registerAfter('list', archivedListHook);
registerAfter('composer', archivedComposerHook);
