// A conversation that holds its own history (board 4-15, Tom 2026-12-02). Starting over archives nothing: the conversation starts
// fresh and what came before becomes an earlier part, listed under the History button of the header. An earlier part is read only,
// with a Restore bar in place of the message field; Restore makes it current and the part that was current becomes an earlier part.
// Start over and Restore each leave a notice with Undo. History and More show only on a conversation that has started.
//
// This module registers on four hooks (final-hooks.mjs): header (the History button, More only when started), conversationMenu
// (Start over), transcript (the earlier part, the notice) and composer (the Restore bar in place of the field).
// The routes are R2 to R6 of the history contract: GET /chats/:chatId/parts, GET /chats/:chatId/messages?part=, POST
// /chats/:chatId/parts (Start over), POST /chats/:chatId/parts/:partId/restore and POST /changes/:changeId/undo.
import { startSession } from './actions.mjs';
import { perform, request } from './api.mjs';
import { authoredMessages } from './chats.mjs';
import { element, pathIcon } from './components.mjs';
import { appendMessageText } from './chat-media.mjs';
import { finalHook, setFinalHook } from './final-hooks.mjs';
import { openContextMenu, unitDisplayName } from './hierarchy.mjs';
import { formatShortTime, text } from './i18n.mjs';
import { sessionText } from './session-copy.mjs';

const CLOCK = 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 7v5l3 2';
const RESTORE = 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5';
const OPEN = 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6';
const FOLDER = 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';
const PAGE = 50, PAGES = 40;

// One state per conversation: the part being read, its messages, the notice, the last failure and the messages of the parts left behind.
const states = new Map();
let lastChat = null;

// A day as the board writes it: "28 Nov", "28 nov" in Spanish; the viewer's time zone.
export function dayLabel(language, value) {
  const date = new Date(value);
  if (value == null || value === '' || Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(language === 'es' ? 'es' : 'en-GB', { day: 'numeric', month: 'short' }).format(date).replace(/\.$/, '');
}
const blank = () => ({ parts: null, viewing: null, earlier: null, notice: null, error: null, stale: new Set(), fresh: null, busy: false });

// Opening another conversation leaves the part, the notice and the failure of the one before behind.
function enter(chat) {
  if (lastChat !== chat.id) {
    const before = states.get(lastChat);
    if (before) Object.assign(before, { viewing: null, earlier: null, notice: null, error: null, parts: null });
    lastChat = chat.id;
  }
  if (!states.has(chat.id)) states.set(chat.id, blank());
  return states.get(chat.id);
}
export const historyState = chatId => states.get(chatId) ?? null;
export function resetHistory() { states.clear(); lastChat = null; }

const t = (ctx, key, values) => sessionText(ctx.language, key, values);
// The machine a change is asked on: the unit's own; a group has no unit, so this computer's (what /view says it is) is read once.
const machines = new WeakMap();
async function machineOf(ctx) {
  const known = ctx.unit?.machine ?? ctx.session?.machine ?? ctx.chat?.machine ?? null;
  if (known) return known;
  if (!machines.has(ctx.api)) machines.set(ctx.api, request(ctx.api, 'GET', '/view').then(result => result.data?.mind?.machine ?? null, () => null));
  return machines.get(ctx.api);
}
// After a refused revision the conversation is read again; its revision stands for the stale one the shell still holds.
const revisionOf = (ctx, st) => st.fresh && st.fresh.base === ctx.chat.revision ? st.fresh.revision : ctx.chat.revision;
const messagesOf = ctx => [...ctx.document.querySelectorAll('[data-message]')].map(node => node.getAttribute('data-message')).filter(Boolean);

// ---- the routes
async function readParts(ctx) {
  const result = await request(ctx.api, 'GET', '/chats/:chatId/parts', { params: { chatId: ctx.chat.id } });
  return result.data?.items ?? [];
}

// Every message of a part, oldest first; no part is the current one.
export async function readPart(api, chatId, partId = null) {
  const items = []; let cursor = null;
  for (let page = 0; page < PAGES; page++) {
    const query = { limit: String(PAGE), ...(partId ? { part: partId } : {}), ...(cursor ? { cursor } : {}) };
    const result = await request(api, 'GET', '/chats/:chatId/messages', { params: { chatId }, query });
    items.push(...(result.data?.items ?? []));
    cursor = result.data?.nextCursor ?? null;
    if (!cursor) break;
  }
  const stamp = message => String(message.timestamp || message.date || '');
  return authoredMessages(items).map((message, index) => ({ message, index })).sort((left, right) => stamp(left.message).localeCompare(stamp(right.message)) || left.index - right.index).map(item => item.message);
}

// ---- the menu: History
async function openHistory(ctx, button, event = null) {
  const st = enter(ctx.chat);
  // The place of the menu is read before the parts are: the shell may draw the header again while they load.
  const box = button.getBoundingClientRect?.(), bottom = (button.closest?.('header') ?? button).getBoundingClientRect?.()?.bottom;
  let parts = null;
  try { parts = await readParts(ctx); st.parts = parts; } catch { st.parts = null; }
  const items = parts ? parts.map(part => ({ id: `part-${part.id}`, glyph: part.current ? (st.viewing ? null : 'check') : st.viewing === part.id ? 'check' : null,
    label: part.current ? t(ctx, 'historyNow') : dayLabel(ctx.language, part.startedAt ?? part.endedAt) || t(ctx, 'historyUndated'),
    hint: part.current ? t(ctx, 'historyThis') : part.messageCount === 1 ? t(ctx, 'historyCountOne') : t(ctx, 'historyCount', { count: part.messageCount ?? 0 }),
    run: () => viewPart(ctx, part) }))
    : [{ id: 'history-failed', label: t(ctx, 'historyFailed'), disabled: true }];
  // Opened with the pointer the menu holds the focus itself; with the keyboard (a click that has no press behind it) the first entry does.
  const opened = openContextMenu(ctx.document, { x: box ? box.right - 240 : 0, y: bottom != null ? bottom - 1 : 0, items, label: t(ctx, 'history'), pointer: event?.detail > 0 });
  if (opened?.menu) {
    opened.menu.setAttribute('data-history-menu', 'true');
    opened.menu.setAttribute('data-canvas-menu', 'true');
    opened.menu.style.width = '240px';
    if (box) opened.menu.style.left = `${Math.max(8, box.right - 240)}px`;
  }
}

async function viewPart(ctx, part) {
  const st = enter(ctx.chat);
  st.error = null;
  if (part.current) { st.viewing = null; st.earlier = null; ctx.rerender(); return; }
  st.viewing = part.id; st.earlier = { id: part.id, items: [], loading: true, failed: false };
  ctx.rerender();
  try { st.earlier.items = await readPart(ctx.api, ctx.chat.id, part.id); }
  catch { if (st.viewing === part.id) st.earlier.failed = true; }
  if (st.viewing === part.id) { st.earlier.loading = false; ctx.rerender(); }
}

// ---- Start over, Restore and Undo
function refused(ctx, st, error) {
  st.busy = false; st.notice = null;
  if (error?.code === 'revision_conflict') {
    // Another page changed the conversation first: it is read again, and nothing is announced.
    st.error = 'partFailed';
    return Promise.allSettled([readParts(ctx).then(parts => { st.parts = parts; }),
      request(ctx.api, 'GET', '/chats/:chatId', { params: { chatId: ctx.chat.id } }).then(result => { st.fresh = { ...result.data, base: ctx.chat.revision }; })]).then(() => ctx.rerender());
  }
  st.error = error?.code === 'session_running' ? 'sessionRunning' : 'partFailed';
  ctx.rerender();
  return Promise.resolve();
}

// What the shell still holds of the part that was left is hidden by id; the part that is current is shown again. The shell reads the
// messages of the current part by itself (view.changed); this keeps the others out of the transcript.
async function settle(ctx, st, kind, answer) {
  const ids = [...messagesOf(ctx)];
  // The part that was left is the one the answer names when it says that part is no longer current; the service may also name the part
  // that became current, so the chat's own part id (read before the change) is what stands for the one that was left.
  const leftId = answer.part && answer.part.current === false ? answer.part.id : ctx.chat.partId ?? null;
  let left = ids, current = [];
  try { if (leftId) left = [...new Set([...ids, ...(await readPart(ctx.api, ctx.chat.id, leftId)).map(item => item.id)])]; } catch { /* the ids on screen are enough */ }
  try { current = (await readPart(ctx.api, ctx.chat.id)).map(item => item.id); } catch { /* the current part is read by the shell */ }
  const before = new Set(st.stale), keep = new Set(current);
  st.stale = new Set([...before, ...left].filter(id => !keep.has(id)));
  st.viewing = null; st.earlier = null; st.parts = null; st.error = null; st.busy = false; st.fresh = null;
  st.notice = { kind, changeId: answer.changeId, before, current };
  ctx.rerender();
}

export async function startOver(ctx) {
  const st = enter(ctx.chat);
  if (st.busy) return;
  st.busy = true; st.error = null;
  try {
    const result = await perform(ctx.api, { method: 'POST', path: '/chats/:chatId/parts', params: { chatId: ctx.chat.id }, body: { machine: await machineOf(ctx), expectedRevision: revisionOf(ctx, st) } });
    await settle(ctx, st, 'started-over', result.data);
  } catch (error) { await refused(ctx, st, error); }
}

export async function restorePart(ctx, partId) {
  const st = enter(ctx.chat);
  if (st.busy) return;
  st.busy = true; st.error = null;
  try {
    // Restore asks nothing: the one press does it.
    const result = await perform(ctx.api, { method: 'POST', path: '/chats/:chatId/parts/:partId/restore', params: { chatId: ctx.chat.id, partId }, body: { machine: await machineOf(ctx), expectedRevision: revisionOf(ctx, st) } });
    await settle(ctx, st, 'restored', result.data);
  } catch (error) { await refused(ctx, st, error); }
}

export async function undoChange(ctx) {
  const st = enter(ctx.chat), notice = st.notice;
  if (!notice || st.busy) return;
  st.busy = true; st.error = null;
  try {
    await perform(ctx.api, { method: 'POST', path: '/changes/:changeId/undo', params: { changeId: notice.changeId }, body: {} });
    st.stale = new Set([...notice.before, ...notice.current]);
    st.notice = null; st.viewing = null; st.earlier = null; st.parts = null; st.busy = false;
    ctx.rerender();
  } catch (error) {
    st.busy = false; st.notice = null;
    st.error = error?.code === 'undo_conflict' ? 'undoFailed' : 'partFailed';
    ctx.rerender();
  }
}

// ---- drawing
const glyph = (ctx, d) => pathIcon(ctx.document, d, 'icon');

function bar(ctx, { icon, title, detail = '', action, onAction, attributes = {} }) {
  const doc = ctx.document;
  return element(doc, 'div', { class: 'hv-bubble', ...attributes },
    element(doc, 'span', { class: 'hv-state' }, glyph(ctx, icon)),
    element(doc, 'span', { class: 'hv-words' }, element(doc, 'b', { text: title }), detail ? element(doc, 'span', { text: detail }) : null),
    element(doc, 'span', { class: 'hv-actions' }, element(doc, 'button', { type: 'button', class: `o-btn ${attributes['data-history-restore-bar'] ? 'primary' : 'quiet'}`, 'data-action': attributes['data-history-restore-bar'] ? 'history-restore' : 'history-undo', onclick: onAction },
      element(doc, 'span', { text: action }))));
}

function noticeNode(ctx, st) {
  const kind = st.notice.kind === 'restored' ? 'restored' : 'startedOver';
  return bar(ctx, { icon: RESTORE, title: t(ctx, `${kind}Title`), detail: t(ctx, `${kind}Detail`), action: t(ctx, 'undo'), onAction: () => undoChange(ctx), attributes: { 'data-history-notice': st.notice.kind, role: 'status' } });
}

function errorNode(ctx, st) {
  return element(ctx.document, 'p', { class: 'hv-error', role: 'alert', 'data-history-error': st.error, text: t(ctx, st.error) });
}

function earlierMessage(ctx, message) {
  const doc = ctx.document, own = message.fromId === 'root:master';
  const name = own ? text(ctx.language, 'person') : ctx.unit ? unitDisplayName(ctx.unit) : String(message.from ?? message.fromId ?? '');
  const when = formatShortTime(ctx.language, message.timestamp || message.date || '');
  const row = element(doc, 'div', { class: 'hv-text', 'data-history-message': message.id });
  appendMessageText(doc, row, message.body || message.subject || '');
  return element(doc, 'article', { class: own ? 'bubble own hv-own' : 'bubble', 'data-own': own ? 'true' : 'false', 'data-from': message.fromId ?? '' },
    element(doc, 'p', { class: 'bubble-meta' }, element(doc, 'strong', { class: 'bubble-from', text: name }), when ? element(doc, 'time', { class: 'bubble-time', text: when }) : null), row);
}

// The earlier part in place of the conversation: its messages with a date line over each day, nothing else, read only.
function earlierTranscript(node, ctx, st) {
  const doc = ctx.document, earlier = st.earlier;
  const children = [];
  if (earlier?.loading) children.push(element(doc, 'p', { 'data-history-loading': 'true', text: text(ctx.language, 'loadingConversation') }));
  else if (earlier?.failed) children.push(element(doc, 'p', { class: 'hv-error', role: 'alert', 'data-history-error': 'read', text: t(ctx, 'historyFailed') }));
  else {
    let day = null;
    for (const message of earlier?.items ?? []) {
      const stamp = message.timestamp || message.date || '', key = dayLabel(ctx.language, stamp);
      if (key && key !== day) { day = key; children.push(element(doc, 'div', { class: 'hv-date', 'data-history-date': key, text: key })); }
      children.push(earlierMessage(ctx, message));
    }
  }
  node.replaceChildren(...children);
  node.setAttribute('data-history-part', st.viewing);
  return node;
}

function transcriptHook(node, ctx) {
  if (!ctx.chat?.id) return node;
  const st = enter(ctx.chat);
  if (st.viewing) return earlierTranscript(node, ctx, st);
  if (st.stale.size) for (const row of node.querySelectorAll('[data-message]')) if (st.stale.has(row.getAttribute('data-message'))) (row.closest('article') ?? row).remove();
  if (st.notice || st.error) node.querySelector('[data-empty="chat"]')?.remove();
  if (st.error) node.append(errorNode(ctx, st));
  if (st.notice) node.append(noticeNode(ctx, st));
  return node;
}

// An earlier part has no message field: the bar with Restore takes its place. An archived conversation is left to the one that draws it.
function composerHook(node, ctx) {
  if (!ctx.chat?.id || ctx.chat.archived) return node;
  const st = enter(ctx.chat);
  if (!st.viewing) return node;
  return bar(ctx, { icon: CLOCK, title: t(ctx, 'earlierPart'), action: t(ctx, 'restore'), onAction: () => restorePart(ctx, st.viewing), attributes: { 'data-history-restore-bar': st.viewing } });
}

// The folders of the conversation (4-02e): the main one as a chip, the others as +N. The unit carries them as `folders`, the first the main one (R7).
function foldersChips(ctx) {
  const folders = Array.isArray(ctx.unit?.folders) ? ctx.unit.folders.filter(item => typeof item === 'string' && item) : [];
  if (!folders.length) return null;
  const doc = ctx.document;
  const main = element(doc, 'span', { class: 'hv-folder', 'data-folder-main': folders[0], title: folders.join('\n') }, glyph(ctx, FOLDER), element(doc, 'span', { text: folders[0] }));
  // A right click on the main folder offers "Open in explorer" (board 4-02e); the desktop host shows the folder. The +N chip has no menu.
  main.addEventListener('contextmenu', event => {
    event.preventDefault?.();
    const label = text(ctx.language, 'openInExplorer');
    const opened = openContextMenu(doc, { x: event.clientX ?? 0, y: event.clientY ?? 0, label, pointer: true,
      items: [{ id: 'open-folder', label, glyph: 'folder', run: () => { ctx.openFolder?.(folders[0]); } }] });
    opened?.menu?.querySelector('[data-action="context-open-folder"] path')?.setAttribute('d', OPEN);
    opened?.menu?.setAttribute('data-canvas-menu', 'true');
    opened?.menu?.setAttribute('data-folder-menu', 'true');
  });
  return element(doc, 'span', { class: 'hv-chips', 'data-folders': String(folders.length) }, main,
    folders.length > 1 ? element(doc, 'span', { class: 'hv-folder', 'data-folders-more': String(folders.length - 1), title: folders.slice(1).join('\n') }, element(doc, 'span', { text: `+${folders.length - 1}` })) : null);
}

// The header's pair: History, then More. Neither shows on a conversation that has not started.
// A room's header (ctx.kind 'room') has its More button bare: the pair is made around it.
function pairOf(node, ctx) {
  const wrap = node.querySelector('.o-hbtns');
  if (wrap) return wrap;
  const more = node.querySelector('[data-action="room-more"]');
  if (!more) return null;
  const made = element(ctx.document, 'span', { class: 'o-hbtns', 'data-header-buttons': 'true' });
  node.insertBefore(made, more); more.remove(); made.append(more);
  return made;
}

function headerHook(node, ctx) {
  const wrap = pairOf(node, ctx);
  if (!wrap) return node;
  const room = ctx.kind === 'room' || node.getAttribute?.('data-room-header') != null;
  // A room keeps More always: one with no message yet must still be deletable. History and the folders show only once it has started.
  if (ctx.chat?.started !== true) { if (!room) wrap.remove(); return node; }
  const chips = room || node.querySelector('.hv-chips') ? null : foldersChips(ctx);
  if (chips) node.insertBefore(chips, wrap);
  if (!wrap.querySelector('[data-action="history"]')) {
    const label = t(ctx, 'history');
    const button = element(ctx.document, 'button', { type: 'button', class: 'icon-button hv-history', 'data-action': 'history', 'aria-label': label, title: label, 'aria-haspopup': 'menu' }, glyph(ctx, CLOCK));
    button.addEventListener('click', event => openHistory(ctx, button, event));
    wrap.replaceChildren(button, ...[...wrap.children]);
  }
  return node;
}

// Resume leads the menu while the session is stopped or failed, whether or not its bubble was closed (4-14g). Start over sits before Archive,
// or before the removal when there is no Archive.
function menuHook(items, ctx) {
  if (!Array.isArray(items)) return items;
  let shown = items;
  if (['stopped', 'failed'].includes(ctx.session?.state) && ctx.unit?.id && !shown.some(item => item.id === 'resume')) {
    shown = [{ id: 'resume', label: t(ctx, 'resume'), glyph: 'play', run: () => startSession(ctx.api, ctx.unit, null, null, null, { runMode: 'chat' }).then(() => ctx.rerender(), () => ctx.rerender()) }, ...shown];
  }
  // Start over is the agent's chat menu (board 4-15c); a group's menu is Rename, Move, Archive, Delete (7-5), and the group keeps its History button.
  if (ctx.kind === 'room' || ctx.chat?.started !== true || ctx.chat.archived || shown.some(item => item.id === 'start-over')) return shown;
  const entry = { id: 'start-over', label: t(ctx, 'startOver'), glyph: 'refresh', run: () => startOver(ctx) };
  // The menu opens as soon as this returns; its icon for Start over is the board's drawing, which the icon table of components.mjs lacks.
  queueMicrotask(() => ctx.document.querySelector('[data-action="context-start-over"]')?.querySelector('path')?.setAttribute('d', RESTORE));
  const at = shown.findIndex(item => /archive|remove|delete/.test(String(item.id)));
  return at < 0 ? [...shown, entry] : [...shown.slice(0, at), entry, ...shown.slice(at)];
}

// A hook name holds one function: this one runs after whatever was registered before it, on what that one returned.
function chain(name, fn) {
  const before = finalHook(name);
  setFinalHook(name, (node, ctx) => fn(before ? before(node, ctx) ?? node : node, ctx));
}

chain('header', headerHook);
chain('conversationMenu', menuHook);
chain('transcript', transcriptHook);
chain('composer', composerHook);
