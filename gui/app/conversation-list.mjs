import { element, icon, pathIcon } from './components.mjs';
import { displayName, unitDisplayName, unitRoleName } from './hierarchy.mjs';
import { text } from './i18n.mjs';
import { moveFocus, windowRange } from './lists.mjs';

const SEARCH_ICON = 'M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-3.6-3.6';

// Incubator and Genesis have a place at the end of the list: their unit when one exists, otherwise a row that offers to set it up.
const SERVICES = Object.freeze([{ role: 'incubator', labelKey: 'finalIncubator', glyph: 'bulb' }, { role: 'genesis', labelKey: 'finalGenesis', glyph: 'genesis' }]);

export function conversationRows({ units = [], chats = [], query = '', language = 'en', archived = false, offerServices = false } = {}) {
  const agents = new Map((archived ? [] : units).filter(unit => unit.id && unit.role !== 'master' && !unit.removed && !unit.deleted).map(unit => [unit.id, unit]));
  const direct = new Map();
  for (const chat of chats) {
    const member = chat.kind === 'direct' && chat.members?.length === 2 && chat.members.includes('root:master')
      ? chat.members.find(id => id !== 'root:master') : null;
    if (member && agents.has(member) && !chat.archived) direct.set(member, chat);
  }
  const preview = chat => String(chat?.lastMessage?.body || chat?.lastMessage?.subject || '').replace(/\s+/g, ' ').trim();
  const rows = [...agents.values()].map(unit => {
    const chat = direct.get(unit.id);
    return { id: unit.id, kind: 'unit', unit, chat, title: unitDisplayName(unit),
      preview: preview(chat) || unit.context?.trim() || unitRoleName(unit, language),
      unread: Math.max(0, Number(chat?.unread ?? unit.unread) || 0) };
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

export function renderConversationList(document, { state, rows, language, selectedUnitId, selectedChatId, canCreate, canSetUp = true, onCreate, onSelect, onSearch, status = 'ready', onRetry, archived = false, onArchive }) {
  const t = key => text(language, key);
  const panel = element(document, 'aside', { class: 'o-panel o-list', 'data-conversation-list': 'true', 'aria-label': t('conversations') });
  panel.append(element(document, 'button', { type: 'button', class: 'o-new', 'data-action': 'new-conversation', disabled: canCreate ? null : '', onclick: onCreate },
    icon(document, 'plus'), t('newConversation')));
  const search = element(document, 'input', { type: 'search', class: 'o-search-input', 'data-conversation-search': 'true',
    'data-keep': 'conversations', 'aria-label': t('search'), placeholder: t('search'), value: state.query ?? '' });
  search.addEventListener('input', () => { state.query = search.value; state.scrollTop = 0; onSearch(); });
  // The field has the width of New conversation, with the search mark at its left.
  panel.append(element(document, 'div', { class: 'o-search' }, pathIcon(document, SEARCH_ICON), search));
  const host = element(document, 'div', { class: 'o-rows', role: 'listbox', tabindex: '0', 'aria-label': t('conversations'), 'data-action': 'conversation-list', 'data-conversation-rows': String(rows.length) });
  state.rowHeight = 56;
  const paint = (focus = false) => {
    const retainFocus = document.activeElement?.getAttribute?.('data-conversation') && host.contains(document.activeElement);
    state.height = host.clientHeight || state.height || 560;
    if (state.scrollTop >= rows.length * state.rowHeight) state.scrollTop = 0;
    const range = windowRange(state.scrollTop, state.height, state.rowHeight, rows.length);
    const spacer = height => element(document, 'div', { 'aria-hidden': 'true', style: `height:${height}px;flex:none` });
    const nodes = rows.slice(range.start, range.end).map((row, offset) => {
      const selected = row.kind === 'service' ? false : row.unit ? selectedUnitId === row.unit.id : selectedChatId === row.chat.id;
      const node = element(document, 'button', { type: 'button', class: 'o-row', role: 'option',
        'data-conversation': row.id, 'data-action': `conversation-${row.id}`, 'aria-selected': String(selected), 'aria-posinset': String(range.start + offset + 1), 'aria-setsize': String(rows.length),
        tabindex: state.focusId === row.id ? '0' : '-1', title: row.title, onclick: () => { state.focusId = row.id; onSelect(row); } },
      element(document, 'span', { class: 'o-av' }, icon(document, row.kind === 'service' ? row.glyph : row.unit?.role === 'overseer' ? 'crown' : row.unit ? 'executor' : 'chats')),
      element(document, 'span', { class: 'o-rt' }, element(document, 'span', { class: 'o-rn', text: row.title }), element(document, 'span', { class: 'o-rp', text: row.preview })));
      if (row.kind === 'service') {
        node.setAttribute('data-service-row', row.role);
        node.setAttribute('aria-label', `${row.title}, ${row.preview}`);
        if (!canSetUp) node.setAttribute('aria-disabled', 'true');
      }
      if (row.unread) node.append(element(document, 'span', { class: 'o-badge', 'aria-label': text(language, 'unreadCount', { count: row.unread }), text: row.unread }));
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
    if (direction != null) { event.preventDefault(); moveFocus(state, rows, direction); paint(true); }
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault(); const row = rows.find(row => row.id === state.focusId) ?? rows[0]; if (row) onSelect(row);
    }
  });
  if (!rows.length) panel.append(element(document, 'p', { 'data-empty': 'conversations', text: t(status === 'error' ? 'listError' : status === 'loading' || status === 'idle' ? 'loadingList' : state.query ? 'emptySearch' : 'emptyChats') }));
  if (!rows.length && status !== 'error' && state.query) panel.append(element(document, 'button', { type: 'button', class: 'o-btn quiet', 'data-action': 'clear-search', text: t('clearSearch'),
    onclick: () => { state.query = ''; state.scrollTop = 0; onSearch(); } }));
  if (status === 'error') panel.append(element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'retry-conversations', text: t('retry'), onclick: onRetry }));
  panel.append(host);
  panel.append(element(document, 'button', { type: 'button', class: 'o-btn quiet', 'data-action': 'archived-chats', 'aria-pressed': String(archived), text: t('finalArchived'), onclick: onArchive }));
  paint();
  return panel;
}
