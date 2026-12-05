// The hands of the free canvas (B10): hover tools, move, select, connect, menus, notes and keys. The renderer (map.mjs) draws what this
// module decides; this module never touches an element except through the renderer's own `redraw` and `patch`. Every write goes through
// actions.mjs with the revisions the model carries, and every gesture works in world coordinates: a drop lands exactly where it was made.
import { CANVAS_LIMIT, boxesTouch, canvasFitView, canvasZoomAt, clampCanvasCoordinate, hitNode, hitRing, toWorld } from './map-geometry.mjs';
import { canvasBoxes, canvasConnectionKind, selectedAgentIds, selectedMemberRefs } from './canvas-model.mjs';
import {
  boardAttachmentsRevision, createCanvasCard, createCanvasConnection, createCanvasGroup, moveCanvasGroup, patchCanvasNote,
  removeCanvasCard, removeCanvasConnection, removeCanvasGroup, renameCanvasGroup,
} from './actions.mjs';
import { setDraft } from './state.mjs';
import { text as copy } from './i18n.mjs';
import { startText } from './start-copy.mjs';

export const HOVER_MS = 150;
export const HIDE_MS = 200;
export const DRAG_PX = 4;
export const SETTLE_MS = 220;
export const STEP = 8;
export const STEP_FAST = 32;
// The zoom below which cards are drawn as circles, and the highest zoom at which they still are (the same hysteresis the renderer uses).
const NEAR_ZOOM = 0.7, FAR_ZOOM = 0.78;
export const CLIP_FORMAT = 'onem1nd-canvas-clip-v1';
export const NOTE_LIMIT = 8000;
const CLIP_CARDS = 20;
const TYPING = 'input, textarea, select, [contenteditable="true"], [role="menu"], [data-canvas-menu]';

// Clipboard data the canvas accepts: its own card clip, or plain text for a note. Anything else, HTML and files included, is refused.
export function parseClipboard(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > NOTE_LIMIT * 4) return null;
  if (/^\s*</.test(raw) && /<\/?[A-Za-z][^>]*>/.test(raw)) return null;
  let clip = null;
  if (/^\s*\{/.test(raw)) { try { clip = JSON.parse(raw); } catch { return null; } }
  if (!clip) return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw) || raw.length > NOTE_LIMIT ? null : [{ kind: 'note', text: raw.trim() }];
  if (clip?.format !== CLIP_FORMAT || !Array.isArray(clip.cards) || !clip.cards.length || clip.cards.length > CLIP_CARDS) return null;
  const cards = [];
  for (const item of clip.cards) {
    if (item?.kind === 'note' && typeof item.text === 'string' && item.text.length <= NOTE_LIMIT && !/<\/?[A-Za-z][^>]*>/.test(item.text)) cards.push({ kind: 'note', text: item.text });
    else if ((item?.kind === 'repository' || item?.kind === 'board') && typeof item.resourceId === 'string' && item.resourceId.length <= 80) cards.push({ kind: item.kind, resourceId: item.resourceId });
    else return null;
  }
  return cards;
}

// Fit leaves this much room around what it frames; a new group frame is brought into view with the same room.
export const FIT_MARGIN = 48;
export const BAR_GAP = 14;
export const MENU_MARGIN = 8;
// The marks of the canvas menu that the shared icon set does not draw: a note, a frame and a clipboard (the approved frames).
export const MENU_PATHS = Object.freeze({
  'new-conversation': 'M5 5h14v11H10l-5 4z',
  'new-note': 'M6 3h9l3 3v15H6zM15 3v4h4',
  'new-cluster': 'M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM12 10v6M9 13h6',
  paste: 'M6 3h9l3 3v15H6zM15 3v4h4M9 12h6M9 16h6',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
});

// The view that shows a whole world box with `margin` around it, moved by the least it takes and never zoomed. A box too large for the
// stage keeps its top left corner, where its name is, in view.
export function revealBox(view, rect, box, margin = FIT_MARGIN) {
  const axis = (origin, start, size, room) => {
    const from = origin + start * view.zoom, to = from + size * view.zoom;
    let shift = from < margin ? margin - from : to > room - margin ? room - margin - to : 0;
    if (from + shift < margin) shift = margin - from;
    return origin + shift;
  };
  return { ...view, x: axis(view.x, box.x, box.w, rect.width), y: axis(view.y, box.y, box.h, rect.height) };
}

// Where the bar of a pick goes, in screen pixels: above what it selects with a gap, below only when there is no room above, and sideways
// before it would cover a card or a name. `anchor` is what the pick spans (its cards and its frames), `obstacles` are the cards, the names
// of the frames and the zoom bar. A place inside the stage with nothing under it wins; failing that, the one with the least covered.
export function placeSelectionBar({ size, anchor, obstacles = [], stage, gap = BAR_GAP, margin = MENU_MARGIN }) {
  const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const middle = (anchor.left + anchor.right) / 2 - size.w / 2;
  const sides = [['above', anchor.top - gap - size.h, false], ['below', anchor.bottom + gap, true]];
  const slides = [middle, anchor.left, anchor.right - size.w];
  const spots = [];
  for (const [, top, below] of sides) for (const slide of slides) {
    const left = Math.max(stage.left + margin, Math.min(slide, stage.right - margin - size.w));
    spots.push({ left, top, below });
  }
  let best = null;
  for (const [order, spot] of spots.entries()) {
    const box = { left: spot.left, top: spot.top, right: spot.left + size.w, bottom: spot.top + size.h };
    const out = box.top < stage.top + margin || box.bottom > stage.bottom - margin ? 1 : 0;
    const covered = obstacles.reduce((sum, item) => sum + overlap(box, item), 0);
    const score = [out, covered > 0.5 ? 1 : 0, covered, order];
    const first = best ? score.findIndex((value, index) => value !== best.score[index]) : 0;
    if (!best || first >= 0 && score[first] < best.score[first]) best = { ...spot, score };
  }
  return { left: best.left, top: best.top, below: best.below };
}

// A menu kept inside the stage: the top left corner it was asked for, moved by the least it takes.
export function clampToStage(box, stage, margin = MENU_MARGIN) {
  return { left: Math.max(stage.left + margin, Math.min(box.left, stage.right - margin - box.width)), top: Math.max(stage.top + margin, Math.min(box.top, stage.bottom - margin - box.height)) };
}

const isTyping = target => Boolean(target) && (['INPUT', 'TEXTAREA', 'SELECT'].includes(String(target.tagName ?? '').toUpperCase()) || target.isContentEditable === true || target.closest?.(TYPING));
const roundTo = value => Math.round(value * 100) / 100;

export function createCanvasController(map, deps) {
  const s = map.canvas ??= { toolsRef: null, hoverRef: null, hoverTimer: null, hideTimer: null, space: false, pointer: null, editing: null, notice: null,
    settling: new Map(), ghosts: null, menuOpen: false, writes: 0, rendering: false };
  const timers = map.timers ?? { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id) };
  const language = () => deps.language?.() ?? 'en';
  const t = (key, values) => copy(language(), key, values);
  // The words of the final Map live in start-copy.mjs.
  const w = (key, values) => startText(language(), key, values);
  const model = () => deps.model();
  const rectOf = () => { const box = map.host?.getBoundingClientRect?.(); return box ? { left: box.left, top: box.top, width: box.width, height: box.height } : { left: 0, top: 0, width: 760, height: 700 }; };
  const worldOf = event => toWorld({ x: event.clientX, y: event.clientY }, rectOf(), map.view);
  const cardById = id => model().cards.find(card => card.id === id) ?? null;
  const cardByRef = ref => model().byRef.get(ref) ?? null;
  const cardAt = (world, slop = 0) => hitNode(world, model().cards, map.view.zoom, slop);
  const reduced = () => Boolean(map.reducedMotion || map.document?.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  const clock = () => map.document?.defaultView?.performance?.now?.() ?? Date.now();
  const capable = capability => !map.store?.capabilities || map.store.capabilities.includes(capability);
  const layoutRevision = () => map.authoritative?.revision ?? map.revision ?? null;

  // ---- Notices and writes
  function notify(key, error = null) {
    s.notice = { key, code: error?.code ?? null, message: t(key) };
    map.onNotice?.(s.notice);
    deps.redraw();
  }
  function clearNotice() { if (s.notice) { s.notice = null; deps.redraw(); } }
  // One write: the request is made once and, when its answer is lost, sent again as the very same operation.
  async function write(run, failure = 'canvasWriteFailed') {
    let operation = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const result = await run(operation);
        deps.refreshCanvas?.();
        return result;
      } catch (error) {
        operation = error?.operation ?? operation;
        if (attempt === 0 && operation && !error?.status) continue;
        notify(failure, error);
        deps.refreshCanvas?.();
        return null;
      }
    }
    return null;
  }

  const keep = (collection, result) => { if (result?.data) deps.applyRecord?.(collection, result.data); return result; };
  // A card made at a point is drawn there at once; the layout the service saved with it arrives behind.
  const place = (ref, point) => { map.positions[ref] = { ...point }; map.saved.cards ??= {}; map.saved.cards[ref] = { ...point }; };

  // ---- Selection
  function select(ids, { focus = null, announce = true } = {}) {
    map.selection = new Set(ids);
    map.selectedGroupId = null;
    map.focusId = focus ?? [...map.selection].at(-1) ?? null;
    if (announce) map.onSelection?.([...map.selection]);
  }
  // Opening shows the card's conversation. From the tools of a card that is already picked the whole pick stays; a click picks the card alone.
  function open(card, { keep = false } = {}) {
    if (!keep || !map.selection.has(card.id)) map.selection = new Set([card.id]);
    map.selectedGroupId = null;
    map.focusId = card.id;
    if (card.kind === 'agent') { if (keep && map.onOpen) map.onOpen(card.id); else map.onSelect?.(card.id); }
    else map.onOpenCard?.(card.ref);
  }
  function messageCard(card) {
    if (card.kind !== 'agent') return;
    if (!map.selection.has(card.id)) map.selection = new Set([card.id]);
    map.focusId = card.id;
    if (map.onMessage) map.onMessage(card.id); else if (map.onOpen) map.onOpen(card.id); else map.onSelect?.(card.id);
  }
  function messageSelection() {
    const ids = selectedAgentIds(model(), map.selection);
    if (ids.length > 1) { map.pendingMessage = ids; map.onGroupMessage?.(ids); } else if (ids.length === 1) messageCard(cardById(ids[0]));
    return ids;
  }

  // Move and Delete of a pick (board 7-2c): the agents of the pick go to another project, or are deleted after the app's own confirmation.
  function moveSelection(at = null) {
    const ids = selectedAgentIds(model(), map.selection);
    if (ids.length) map.onMoveAgents?.(ids, at);
    return ids;
  }
  function deleteSelection() {
    // Agents are deleted after the app asks; a note leaves the Map.
    return removeSelection() ?? { removed: [], deleted: [] };
  }

  // ---- Hover tools: after HOVER_MS on a card, and at once for the keyboard
  function showTools(ref, { keyboard = false } = {}) {
    timers.clear(s.hideTimer); s.hideTimer = null;
    if (s.toolsRef === ref) return;
    s.toolsRef = ref; s.toolsKeyboard = keyboard;
    deps.redraw();
  }
  function hideTools(now = false) {
    timers.clear(s.hoverTimer); timers.clear(s.hideTimer); s.hoverTimer = s.hideTimer = null;
    const go = () => { s.hideTimer = null; if (s.toolsRef) { s.toolsRef = null; s.toolsKeyboard = false; deps.redraw(); } };
    if (now) go(); else s.hideTimer = timers.set(go, HIDE_MS);
  }
  function hover(ref) {
    if (ref === s.hoverRef) return;
    s.hoverRef = ref;
    timers.clear(s.hoverTimer); s.hoverTimer = null;
    if (!ref) { if (s.toolsRef) hideTools(false); return; }
    timers.clear(s.hideTimer); s.hideTimer = null;
    if (s.toolsRef === ref) return;
    s.hoverTimer = timers.set(() => { s.hoverTimer = null; if (s.hoverRef === ref && !map.gesture) showTools(ref); }, HOVER_MS);
  }
  function toolAction(action, ref, at = null) {
    const card = cardByRef(ref);
    if (!card) return;
    if (action === 'open') open(card, { keep: true });
    else if (action === 'message') messageCard(card);
    else if (action === 'more') cardMenu(card, at);
  }

  // ---- Menus
  // Every menu of the canvas rests plain: no entry opens filled, the one under the pointer or the keyboard takes the raised fill, and
  // the menu stays inside the stage. The marks the shared icon set lacks are drawn over its page mark. Nothing here touches the shared menu.
  function showMenu(spec) {
    const bounds = rectOf();
    const shown = { ...spec, bounds, items: spec.items.map(item => ({ ...item, primary: false })) };
    const menu = map.openMenu?.(shown)?.menu;
    if (menu) {
      menu.setAttribute?.('data-canvas-menu', 'true');
      for (const item of shown.items) {
        const path = item.path ?? MENU_PATHS[item.id];
        if (path) menu.querySelector?.(`[data-action="context-${item.id}"]`)?.querySelector?.('path')?.setAttribute('d', path);
      }
      const box = menu.getBoundingClientRect?.();
      if (box?.width) {
        const spot = clampToStage(box, { left: bounds.left, top: bounds.top, right: bounds.left + bounds.width, bottom: bounds.top + bounds.height });
        menu.style.left = `${Math.round(spot.left)}px`; menu.style.top = `${Math.round(spot.top)}px`;
      }
    }
    return shown;
  }
  function menuItems(card) {
    const items = [];
    const edges = model().connections.filter(edge => edge.from === card.ref || edge.to === card.ref);
    if (card.kind === 'note') items.push({ id: 'edit', label: t('canvasEdit'), glyph: 'pen', run: () => beginEdit(card.ref) });
    else items.push({ id: 'open', label: t('cardOpen'), glyph: 'chats', run: () => open(card, { keep: true }) });
    if (card.kind === 'agent') items.push(...(map.extraCardItems?.(card) ?? []));
    if (card.kind === 'agent' && capable('unit.connect')) items.push({ id: 'lead', label: t('canvasSetLead'), glyph: 'hierarchy', run: () => { select([card.id]); map.onGroupConnect?.({ source: card.id, targets: [] }, null); } });
    if (edges.length && capable('unit.connect')) items.push({ id: 'disconnect', label: t('canvasDisconnect'), glyph: 'minus', rule: true, run: () => disconnectCard(card) });
    if (card.kind !== 'agent') items.push({ id: 'remove', label: t(card.kind === 'note' ? 'delete' : 'canvasRemove'), glyph: 'close', rule: !edges.length, run: () => removeCards([card.id]) });
    if (card.kind === 'agent' || card.kind === 'board') items.push({ id: 'delete', label: t('delete'), glyph: 'close', danger: true, rule: card.kind === 'agent' && !edges.length, run: () => deleteCards([card.id]) });
    return items;
  }
  function cardMenu(card, at = null, how = {}) {
    if (!map.selection.has(card.id)) select([card.id], { announce: false });
    const box = at ?? deps.cardScreenBox?.(card) ?? { x: 0, y: 0 };
    s.menuOpen = true;
    hideTools(true);
    const spec = { x: box.x, y: box.y, label: t('canvasCardActions', { name: card.title || t('canvasNewNote') }), items: menuItems(card), card: card.ref, pointer: how.pointer === true };
    return showMenu(spec);
  }
  function canvasMenu(world, at, how = {}) {
    // What the app adds to the menu (the New project entry, creating the Overseer) comes from the app, not from the canvas.
    const extra = map.extraCanvasItems?.(world) ?? [];
    const items = [];
    if (map.onNewConversation) items.push({ id: 'new-conversation', label: w('mapConversation'), accessibleLabel: t('newConversation'), glyph: 'chats', run: () => map.onNewConversation({ position: spot(world, 196, 88) }) });
    if (capable('layout.write')) items.push({ id: 'new-note', label: w('mapNote'), accessibleLabel: t('canvasNewNote'), glyph: 'document', run: () => addNote(world) });
    items.push(...extra.filter(item => item.id === 'new-cluster').map(item => ({ ...item, glyph: 'folder' })));
    items.push(...extra.filter(item => item.id !== 'new-cluster'));
    if (capable('layout.write')) items.push({ id: 'paste', label: w('mapPaste'), glyph: 'document', run: () => paste(world) });
    items.push({ id: 'fit', label: w('mapFit'), glyph: 'focus', run: () => fit() });
    s.menuOpen = true;
    // Opened with the pointer, no entry takes the focus fill: only the one under the pointer is raised (board 6-02a).
    const spec = { x: at.x, y: at.y, label: w('mapMenu'), items, world, pointer: how.pointer === true };
    return showMenu(spec);
  }
  // The insertion point stays where the person clicked, whatever the menu had to do to stay on screen: a card is centred on it.
  const spot = (world, width, height) => ({ x: roundTo(clampCanvasCoordinate(world.x - width / 2)), y: roundTo(clampCanvasCoordinate(world.y - height / 2)) });
  function freeRepositories() {
    const used = new Set(model().cards.filter(card => card.kind === 'repository').map(card => card.resourceId));
    // A project is on this machine when its record says it is available (an older record carries its local path instead).
    return (map.store?.view?.projects ?? map.canvasInput?.projects ?? []).filter(project => project.available === true || Boolean(project.localPath) || project.local === true)
      .filter(project => !used.has(project.id ?? project.name)).map(project => ({ id: project.id ?? project.name, title: project.title ?? project.name ?? project.id }));
  }
  function freeBoards() {
    const used = new Set(model().cards.filter(card => card.kind === 'board').map(card => card.resourceId));
    const editors = map.store?.view?.editors ?? map.canvasInput?.editors ?? [...(map.store?.indexes.editors?.values?.() ?? [])];
    return editors.filter(item => item.kind === 'blueprint' && !used.has(item.id)).map(item => ({ id: item.id, title: item.title ?? item.id }));
  }
  function chooseResource(kind, choices, world, at) {
    if (!choices.length) return;
    if (choices.length === 1) return addResource(kind, choices[0].id, world);
    showMenu({ x: at.x, y: at.y, label: t(kind === 'repository' ? 'canvasAddRepository' : 'canvasAddBoard'),
      items: choices.slice(0, 24).map((choice, index) => ({ id: `${kind}-${index}`, label: choice.title, run: () => addResource(kind, choice.id, world) })) });
  }

  // ---- Creating cards, groups and connections
  async function addResource(kind, resourceId, world) {
    const size = kind === 'board' ? [140, 36] : [110, 36];
    const position = spot(world, ...size);
    const result = keep('cards', await write(operation => createCanvasCard(map.api, { kind, resourceId, position, expectedLayoutRevision: layoutRevision() }, operation)));
    if (result) { place(`${kind}:${result.data.id}`, position); select([`${kind}:${result.data.id}`], { announce: false }); deps.redraw(); }
    return result;
  }
  async function addNote(world, input = {}) {
    const body = input.text ?? t('canvasNewNote');
    const position = spot(world, 176, 56);
    const result = keep('cards', await write(operation => createCanvasCard(map.api, { kind: 'note', title: t('canvasNewNote'), text: body, position, expectedLayoutRevision: layoutRevision() }, operation)));
    if (result) {
      const ref = `note:${result.data.id}`;
      place(ref, position);
      if (!input.quiet) { select([ref], { announce: false }); beginEdit(ref, { fresh: true }); } else deps.redraw();
    }
    return result;
  }
  // A new frame is brought into view, its name included, by the least pan and with the margin Fit uses; the zoom stays as it is.
  function revealFrame(id) {
    const frame = model().frames.find(item => item.id === id);
    if (!frame) return;
    const next = revealBox(map.view, rectOf(), frame.bounds);
    if (next.x === map.view.x && next.y === map.view.y) return;
    map.flight = null; map.autoFit = false;
    map.view = next;
  }
  async function addGroup(world) {
    const number = model().frames.length + 1;
    const position = spot(world, 244, 160);
    const result = keep('groups', await write(operation => createCanvasGroup(map.api, { title: t('canvasGroupName', { number }), members: [], position, expectedLayoutRevision: layoutRevision() }, operation)));
    if (result) { map.saved.frames ??= {}; map.saved.frames[result.data.id] = { ...position }; revealFrame(result.data.id); beginEdit(`group:${result.data.id}`, { fresh: true }); }
    return result;
  }
  async function groupSelection() {
    const members = selectedMemberRefs(model(), map.selection);
    if (members.length < 2) return null;
    const number = model().frames.length + 1;
    const result = keep('groups', await write(operation => createCanvasGroup(map.api, { title: t('canvasGroupName', { number }), members }, operation)));
    if (result) { revealFrame(result.data.id); beginEdit(`group:${result.data.id}`, { fresh: true }); }
    return result;
  }
  async function paste(world) {
    let raw = null;
    try { raw = await (map.readClipboard ? map.readClipboard() : map.document?.defaultView?.navigator?.clipboard?.readText?.()); } catch { raw = null; }
    const cards = parseClipboard(raw);
    if (!cards) { notify('canvasWriteFailed'); return []; }
    const made = [];
    let index = 0;
    for (const card of cards) {
      const at = { x: world.x + index * 24, y: world.y + index * 24 };
      index += 1;
      const result = card.kind === 'note' ? await addNote(at, { text: card.text, quiet: true }) : await addResource(card.kind, card.resourceId, at);
      if (result) made.push(`${card.kind}:${result.data.id}`);
    }
    if (made.length) select(made, { announce: false });
    return made;
  }

  function clusterRevision(unitId) {
    const unit = map.store?.indexes.units.get(unitId) ?? map.units.find(item => item.id === unitId);
    const groups = [...(map.store?.indexes.groups?.values?.() ?? map.groups ?? [])];
    const home = groups.find(group => !group.deleted && (group.id === unit?.clusterId || !unit?.clusterId && group.members?.includes(unitId)));
    return home?.revision;
  }
  function repositoryClusterRevision(projectId) {
    const groups = [...(map.store?.indexes.groups?.values?.() ?? map.groups ?? [])];
    return groups.find(group => !group.deleted && group.link?.kind === 'repository' && group.link.projectId === projectId)?.revision;
  }
  async function connect(plan) {
    const { from, to, kind, source, target } = plan;
    const unit = map.store?.indexes.units.get(source.id) ?? map.units.find(item => item.id === source.id);
    if (kind === 'works-in') {
      const ok = await map.confirm?.({ kind: 'works-in', title: t('canvasWorksInTitle', { name: source.title }), body: t('canvasWorksInBody', { name: source.title, repository: target.title }), confirm: t('canvasWorksInConfirm') });
      if (!ok) return null;
    }
    return write(async operation => {
      const body = { from, to, kind };
      if (kind === 'works-in') Object.assign(body, { expectedRevision: unit?.revision, expectedClusterRevision: repositoryClusterRevision(target.resourceId), confirmed: true });
      else if (target.kind === 'board') body.expectedRevision = await boardAttachmentsRevision(map.api, target.resourceId);
      const result = await createCanvasConnection(map.api, body, operation);
      if (result?.data?.from && result.data.to && result.data.kind) keep('connections', result);
      return result;
    }, 'canvasConnectionFailed');
  }
  async function disconnectCard(card) {
    const edges = model().connections.filter(edge => edge.from === card.ref || edge.to === card.ref);
    if (!edges.length) return [];
    const strong = edges.filter(edge => edge.kind === 'lead' || edge.kind === 'works-in');
    if (strong.length) {
      const lead = strong.find(edge => edge.kind === 'lead');
      const name = card.title;
      const ok = await map.confirm?.({ kind: 'disconnect', title: t('canvasLeadTitle', { name }), body: t('canvasLeadBody', { name }), confirm: t('canvasDisconnect') });
      if (!ok) return [];
      void lead;
    }
    const done = [];
    for (const edge of edges) {
      const result = await write(async operation => {
        const input = { expectedRevision: edge.revision };
        if (edge.kind === 'lead') input.confirmed = true;
        if (edge.kind === 'works-in') Object.assign(input, { confirmed: true, expectedClusterRevision: clusterRevision(card.id) });
        if (edge.kind === 'context' && cardByRef(edge.to)?.kind === 'board') input.expectedRevision = await boardAttachmentsRevision(map.api, cardByRef(edge.to).resourceId);
        const removed = await removeCanvasConnection(map.api, edge, input, operation);
        if (removed?.data?.deleted === true && removed.data.from) keep('connections', removed);
        return removed;
      }, 'canvasConnectionFailed');
      if (result) {
        done.push(edge.id);
        // The wire stays as a dashed trace while it can be taken back; the app may offer Undo through map.onWireRemoved.
        (map.ghostWires ??= []).push({ id: edge.id, kind: edge.kind, d: edge.route?.d ?? '', at: Date.now() });
        map.onWireRemoved?.({ edge, from: cardByRef(edge.from), to: cardByRef(edge.to) });
        map.ghostTimer ??= timers.set(() => { map.ghostTimer = null; deps.redraw(); }, 10050);
      }
    }
    return done;
  }

  // ---- Removing and deleting
  async function removeCards(ids) {
    const cards = ids.map(cardById).filter(card => card && card.kind !== 'agent');
    const done = [];
    for (const card of cards) {
      const result = keep('cards', await write(operation => removeCanvasCard(map.api, card, layoutRevision(), operation)));
      if (result) done.push(card.id);
    }
    map.selection = new Set([...map.selection].filter(id => !done.includes(id)));
    if (done.length) { map.onSelection?.([...map.selection]); deps.redraw(); }
    return done;
  }
  function deleteCards(ids) {
    const cards = ids.map(cardById).filter(Boolean);
    const agents = cards.filter(card => card.kind === 'agent').map(card => card.id);
    const boards = cards.filter(card => card.kind === 'board');
    if (agents.length) map.onDelete?.({ units: agents, cluster: null });
    for (const board of boards) map.onDeleteResource?.({ kind: 'board', card: board });
    return { agents, boards: boards.map(card => card.id) };
  }
  // Delete and Backspace: a resource card leaves the canvas; an agent or a board is deleted after its confirmation.
  function removeSelection() {
    const ids = [...map.selection];
    if (!ids.length) return null;
    const cards = ids.map(cardById).filter(Boolean);
    const plain = cards.filter(card => !['agent', 'board'].includes(card.kind)).map(card => card.id);
    const heavy = cards.filter(card => ['agent', 'board'].includes(card.kind)).map(card => card.id);
    if (plain.length) removeCards(plain);
    if (heavy.length) deleteCards(heavy);
    return { removed: plain, deleted: heavy };
  }

  // ---- Editing a note or the name of a group, in place
  function beginEdit(ref, { fresh = false } = {}) {
    const isGroup = ref.startsWith('group:');
    const record = isGroup ? model().frames.find(frame => frame.id === ref.slice(6)) : cardByRef(ref);
    if (!record) return false;
    if (!isGroup && record.kind !== 'note') return false;
    const original = isGroup ? record.title : record.text;
    s.editing = { ref, kind: isGroup ? 'group' : 'note', original, text: map.store?.drafts?.get(ref) ?? original, fresh };
    if (map.store && !isGroup) setDraft(map.store, ref, s.editing.text);
    deps.redraw();
    return true;
  }
  function typeEdit(value) { if (s.editing) { s.editing.text = value; if (s.editing.kind === 'note' && map.store) setDraft(map.store, s.editing.ref, value); } }
  function leaveEdit() {
    const editing = s.editing;
    s.editing = null;
    if (editing?.kind === 'note' && map.store) setDraft(map.store, editing.ref, null);
    return editing;
  }
  async function commitEdit(value = null) {
    if (s.rendering || !s.editing) return null;
    const editing = leaveEdit();
    const next = (value ?? editing.text ?? '').toString();
    deps.redraw();
    if (editing.kind === 'group') {
      const title = next.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 240);
      const group = model().frames.find(frame => frame.id === editing.ref.slice(6));
      if (!group || !title || title === editing.original) return null;
      return keep('groups', await write(operation => renameCanvasGroup(map.api, group, title, operation)));
    }
    const card = cardByRef(editing.ref);
    if (!card || next === editing.original || !next.trim() || next.length > NOTE_LIMIT) return null;
    const result = keep('cards', await write(operation => patchCanvasNote(map.api, card, { text: next }, operation)));
    if (!result) { s.editing = { ...editing, text: next, fresh: false }; if (map.store) setDraft(map.store, editing.ref, next); deps.redraw(); }
    return result;
  }
  function cancelEdit() { if (!s.editing) return false; leaveEdit(); deps.redraw(); return true; }

  // ---- Viewport
  // Fit frames the cards as they will be drawn once the view is there: whole cards when the zoom is near, circles when it is far.
  function fit(rect = rectOf()) {
    map.flight = null;
    // A stage too small to frame anything leaves the view as it is.
    if (rect.width <= 96 || rect.height <= 96) return map.view;
    const close = canvasBoxes(deps.modelAt ? deps.modelAt(0) : model());
    if (!close.length) return map.view;
    let view = canvasFitView(close, rect), far = false;
    if (view.zoom < NEAR_ZOOM && deps.modelAt) { view = canvasFitView(canvasBoxes(deps.modelAt(1)), rect, { max: FAR_ZOOM }); far = true; }
    map.view = view;
    deps.setDetail?.(far);
    map.autoFit = true;
    deps.redraw();
    return map.view;
  }
  function zoom(client, next) {
    map.flight = null; map.autoFit = false;
    map.view = canvasZoomAt(map.view, rectOf(), client, next);
    deps.redraw();
  }
  function wheel(event) {
    event.preventDefault?.();
    if (map.gesture) return;
    hideTools(true);
    zoom({ x: event.clientX, y: event.clientY }, map.view.zoom * Math.exp(-(event.deltaY ?? 0) * (event.deltaMode === 1 ? 0.05 : 0.0015)));
  }

  // ---- Pointer
  function startPan(event, gesture = {}) {
    event.preventDefault?.();
    map.autoFit = false; map.flight = null;
    map.gesture = { kind: 'pan', pointerId: event.pointerId, originClient: { x: event.clientX, y: event.clientY }, originView: { ...map.view }, dragging: false, ...gesture };
    deps.capture?.(event);
  }
  function down(event) {
    if (event.target?.closest?.('[data-canvas-ui]')) return;
    if (event.button === 2) return;
    if (event.target === map.host || !event.target?.closest?.('[data-card-ref]')) deps.focusHost?.();
    s.pointer = worldOf(event);
    if (s.notice) s.notice = null;
    hideTools(true);
    if (event.button === 1 || event.button === 0 && s.space) { startPan(event); return; }
    if (event.button !== 0 && event.button !== undefined) return;
    const world = worldOf(event), data = model();
    const frameId = event.target?.closest?.('[data-canvas-group-id]')?.getAttribute?.('data-canvas-group-id');
    if (frameId) {
      const frame = data.frames.find(item => item.id === frameId);
      if (frame) {
        const members = frame.members.map(ref => cardByRef(ref)).filter(Boolean);
        map.gesture = { kind: 'frame', id: frameId, frame, ids: members.map(card => card.id), baselines: Object.fromEntries(members.map(card => [card.id, { ...map.positions[card.id] }])),
          anchor: { ...(map.saved.frames?.[frameId] ?? frame.bounds) }, start: world, originClient: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId, dragging: false };
        deps.capture?.(event);
        return;
      }
    }
    const rings = [s.toolsRef, s.hoverRef, ...map.selection].filter(Boolean);
    for (const key of new Set(rings)) {
      const card = cardById(key) ?? cardByRef(key);
      const side = card && hitRing(world, card.box, map.view.zoom);
      if (side) {
        map.gesture = { kind: 'connect', source: card.ref, side, pointerId: event.pointerId, originClient: { x: event.clientX, y: event.clientY }, moved: false };
        map.pendingConnect = { source: card.ref, target: null, invalid: null, point: world };
        deps.capture?.(event);
        deps.patch();
        return;
      }
    }
    const card = cardAt(world);
    if (card) {
      const ids = map.selection.has(card.id) && !event.shiftKey ? [...map.selection] : [card.id];
      map.gesture = { kind: 'move', id: card.id, ids, baselines: Object.fromEntries(ids.map(id => [id, { ...map.positions[id] }])), start: world,
        originClient: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId, dragging: false, shift: Boolean(event.shiftKey) };
      s.pressed = card.id;
      deps.capture?.(event);
      deps.patch();
      return;
    }
    map.gesture = { kind: 'marquee', start: world, current: world, previous: event.shiftKey ? new Set(map.selection) : new Set(), originClient: { x: event.clientX, y: event.clientY },
      pointerId: event.pointerId, dragging: false, shift: Boolean(event.shiftKey) };
    deps.capture?.(event);
  }
  function lift(gesture) {
    gesture.dragging = true;
    s.pressed = null;
    if (gesture.kind === 'move') {
      if (!map.selection.has(gesture.id)) select([gesture.id], { announce: false });
      else if (!gesture.ids.every(id => map.selection.has(id))) select(gesture.ids, { announce: false });
      s.ghosts = Object.fromEntries(gesture.ids.map(id => [id, { ...gesture.baselines[id] }]));
    }
    if (gesture.kind === 'frame') s.ghosts = null;
    map.autoFit = false;
  }
  function move(event) {
    const gesture = map.gesture;
    const world = worldOf(event);
    s.pointer = world;
    if (!gesture) {
      if (event.target?.closest?.('[data-canvas-ui]')) { timers.clear(s.hideTimer); s.hideTimer = null; return; }
      if (event.pointerType === 'touch') return;
      const card = cardAt(world);
      hover(card ? card.ref : null);
      return;
    }
    const distance = Math.hypot(event.clientX - gesture.originClient.x, event.clientY - gesture.originClient.y);
    if (gesture.kind === 'pan') {
      if (!gesture.dragging && distance < DRAG_PX) return;
      gesture.dragging = true;
      map.view = { ...map.view, x: gesture.originView.x + event.clientX - gesture.originClient.x, y: gesture.originView.y + event.clientY - gesture.originClient.y };
      deps.patch(true);
      return;
    }
    if (gesture.kind === 'connect') {
      if (distance >= 6) gesture.moved = true;
      const hit = cardAt(world, 8);
      const plan = hit && hit.ref !== gesture.source ? canvasConnectionKind(model(), gesture.source, hit.ref) : null;
      map.pendingConnect = { source: gesture.source, target: plan?.ok ? hit.ref : null, invalid: hit && hit.ref !== gesture.source && !plan?.ok ? hit.ref : null, reason: plan?.reason ?? null, point: world, plan: plan?.ok ? plan : null };
      deps.patch();
      return;
    }
    if (!gesture.dragging && distance < DRAG_PX) return;
    if (!gesture.dragging) lift(gesture);
    if (gesture.kind === 'marquee') {
      gesture.current = world;
      const x = Math.min(world.x, gesture.start.x), y = Math.min(world.y, gesture.start.y);
      const area = { x, y, w: Math.abs(world.x - gesture.start.x), h: Math.abs(world.y - gesture.start.y) };
      const hit = model().cards.filter(card => boxesTouch(card.box, area)).map(card => card.id);
      map.selection = new Set([...gesture.previous, ...hit]);
      deps.patch();
      return;
    }
    // The drop is the pointer's own world position plus the card's own offset: no grid, no snapping, no clamping to the stage.
    const dx = (event.clientX - gesture.originClient.x) / map.view.zoom, dy = (event.clientY - gesture.originClient.y) / map.view.zoom;
    for (const id of gesture.ids) {
      map.positions[id] = { x: clampCanvasCoordinate(gesture.baselines[id].x + dx), y: clampCanvasCoordinate(gesture.baselines[id].y + dy) };
    }
    if (gesture.kind === 'frame') {
      map.saved.frames ??= {};
      map.saved.frames[gesture.id] = { x: gesture.anchor.x + dx, y: gesture.anchor.y + dy };
      gesture.delta = { x: dx, y: dy };
    }
    deps.patch();
  }
  function settle(ids) {
    if (reduced()) return;
    const until = clock() + SETTLE_MS;
    for (const id of ids) s.settling.set(id, until);
    timers.set(() => { for (const id of ids) if (s.settling.get(id) === until) s.settling.delete(id); deps.patch(); }, SETTLE_MS);
  }
  // The moved cards are saved in one layout write, with the revision the canvas holds; a lost answer is sent again as the same request.
  function commitMove(ids) {
    let queued = false;
    for (const id of ids) {
      const point = map.positions[id];
      if (!point) continue;
      const slot = id.includes(':') && /^(repository|board|note):/.test(id) ? 'cards' : 'nodes';
      map.saved[slot] ??= {};
      map.saved[slot][id] = { x: point.x, y: point.y };
      if (map.persist) { deps.queueLayoutPatch(map, id, point); queued = true; }
    }
    return queued ? deps.flushLayout(map) : null;
  }
  async function commitFrame(gesture) {
    const dx = roundTo(gesture.delta?.x ?? 0), dy = roundTo(gesture.delta?.y ?? 0);
    if (!dx && !dy) return null;
    if (!map.persist) return null;
    const group = gesture.frame;
    return keep('groups', await write(operation => moveCanvasGroup(map.api, group, { x: dx, y: dy }, layoutRevision(), operation)));
  }
  function up(event) {
    const gesture = map.gesture;
    if (!gesture) return;
    map.gesture = null;
    s.pressed = null;
    const world = worldOf(event);
    if (gesture.kind === 'pan') { deps.redraw(); return; }
    if (gesture.kind === 'connect') {
      const pending = map.pendingConnect;
      map.pendingConnect = null;
      deps.redraw();
      if (!gesture.moved) { // a tap on a ring offers the lead dialog, as the keyboard does
        const card = cardByRef(gesture.source);
        if (card?.kind === 'agent') { select([card.id]); map.onGroupConnect?.({ source: card.id, targets: [] }, { x: event.clientX, y: event.clientY }); }
        return;
      }
      if (pending?.plan) connect(pending.plan);
      else if (pending?.invalid) notify('canvasConnectionInvalid');
      return;
    }
    if (gesture.kind === 'marquee') {
      if (!gesture.dragging) {
        select([], { announce: true });
        s.hoverRef = null;
      } else map.onSelection?.([...map.selection]);
      deps.redraw();
      return;
    }
    if (gesture.kind === 'frame') {
      if (!gesture.dragging) { map.selectedGroupId = gesture.id; deps.redraw(); return; }
      settle(gesture.ids); s.ghosts = null;
      commitFrame(gesture);
      deps.redraw();
      return;
    }
    if (gesture.kind === 'move') {
      if (!gesture.dragging) {
        const card = cardById(gesture.id);
        if (gesture.shift) {
          const next = new Set(map.selection);
          if (next.has(gesture.id)) next.delete(gesture.id); else next.add(gesture.id);
          select([...next], { focus: gesture.id });
        } else if (card) { select([card.id], { announce: false }); open(card); }
        deps.redraw();
        return;
      }
      for (const id of gesture.ids) map.positions[id] = { x: clampCanvasCoordinate(map.positions[id].x), y: clampCanvasCoordinate(map.positions[id].y) };
      s.ghosts = null;
      settle(gesture.ids);
      map.dragEndedAt = Date.now();
      commitMove(gesture.ids);
      deps.redraw();
    }
    void world;
  }
  // A cancelled gesture, by Escape or by the system, leaves everything where it was and writes nothing.
  function cancel() {
    const gesture = map.gesture;
    if (!gesture) return false;
    if (gesture.baselines) for (const [id, point] of Object.entries(gesture.baselines)) map.positions[id] = { ...point };
    if (gesture.kind === 'frame' && map.saved.frames) { if (gesture.frame.bounds && gesture.anchor) map.saved.frames[gesture.id] = { x: gesture.anchor.x, y: gesture.anchor.y }; }
    if (gesture.kind === 'marquee') map.selection = new Set(gesture.previous);
    if (gesture.kind === 'pan') map.view = { ...map.view, x: gesture.originView.x, y: gesture.originView.y };
    map.pendingConnect = null;
    map.gesture = null;
    s.pressed = null; s.ghosts = null;
    deps.redraw();
    return true;
  }

  // ---- Keys
  function nudge(event) {
    const step = event.shiftKey ? STEP_FAST : STEP;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
    if (!delta) return false;
    const focused = event.target?.closest?.('[data-card-ref]')?.getAttribute?.('data-card-ref');
    const card = focused ? cardByRef(focused) : null;
    const ids = card && !map.selection.has(card.id) ? [card.id] : [...map.selection];
    if (!ids.length) return false;
    event.preventDefault?.();
    hideTools(true);
    for (const id of ids) if (map.positions[id]) map.positions[id] = { x: clampCanvasCoordinate(map.positions[id].x + delta[0]), y: clampCanvasCoordinate(map.positions[id].y + delta[1]) };
    commitMove(ids);
    deps.redraw();
    return true;
  }
  function key(event) {
    if (event.key === 'Escape') {
      if (s.editing) { cancelEdit(); return; }
      if (map.layerAbove?.()) return;
      if (cancel()) { event.preventDefault?.(); return; }
      if (s.toolsRef || s.menuOpen) { s.menuOpen = false; hideTools(true); return; }
      if (map.selection.size) { select([]); deps.redraw(); }
      return;
    }
    if (isTyping(event.target) || s.editing) return;
    if (event.key === ' ' && !event.target?.closest?.('button, [data-card-ref]')) { s.space = true; event.preventDefault?.(); deps.panMode?.(true); return; }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (map.selection.size) { event.preventDefault?.(); removeSelection(); }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'a') { event.preventDefault?.(); select(model().cards.map(card => card.id)); deps.redraw(); return; }
    if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'v') { event.preventDefault?.(); paste(s.pointer ?? toWorld({ x: rectOf().left + rectOf().width / 2, y: rectOf().top + rectOf().height / 2 }, rectOf(), map.view)); return; }
    if (nudge(event)) return;
    const focused = event.target?.closest?.('[data-card-ref]')?.getAttribute?.('data-card-ref');
    const card = focused ? cardByRef(focused) : map.focusId ? cardById(map.focusId) : null;
    if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') {
      if (!card) return;
      event.preventDefault?.();
      cardMenu(card, deps.cardScreenBox?.(card));
      return;
    }
    if (event.key === 'Home' || String(event.key).toLowerCase() === 'f' && !event.ctrlKey && !event.metaKey) { event.preventDefault?.(); fit(); return; }
    if (card && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault?.();
      if (card.kind === 'note' && event.key === 'Enter') { beginEdit(card.ref); return; }
      select([card.id], { announce: false });
      open(card);
    }
  }
  function keyUp(event) { if (event.key === ' ' && s.space) { s.space = false; deps.panMode?.(false); } }

  // ---- Menus at the pointer, double click and focus
  function context(event) {
    event.preventDefault?.();
    const projectId = event.target?.closest?.('[data-project-id]')?.getAttribute?.('data-project-id');
    if (projectId) { hideTools(true); map.onContextMenu?.({ kind: 'cluster', id: projectId, x: event.clientX, y: event.clientY }); return; }
    if (event.target?.closest?.('[data-canvas-ui]')) return;
    const keyboard = !event.clientX && !event.clientY;
    const box = keyboard ? event.target?.getBoundingClientRect?.() : null;
    const at = { x: box ? box.left + box.width / 2 : event.clientX, y: box ? box.top + box.height / 2 : event.clientY };
    const world = keyboard && box ? toWorld(at, rectOf(), map.view) : worldOf(event);
    const card = cardAt(world, 2);
    hideTools(true);
    if (card) { cardMenu(card, at, { pointer: !keyboard }); return; }
    canvasMenu(world, at, { pointer: !keyboard });
  }
  function dblclick(event) {
    if (event.target?.closest?.('[data-canvas-ui]')) return;
    const frameId = event.target?.closest?.('[data-canvas-group-id]')?.getAttribute?.('data-canvas-group-id');
    if (frameId) { beginEdit(`group:${frameId}`); return; }
    const card = cardAt(worldOf(event));
    if (card?.kind === 'note') beginEdit(card.ref);
  }
  function focusIn(event) {
    // The focus a press gives its card is not the keyboard arriving: nothing is drawn again under the pointer.
    if (map.gesture) return;
    const ref = event.target?.closest?.('[data-card-ref]')?.getAttribute?.('data-card-ref');
    if (ref) { map.focusId = cardByRef(ref)?.id ?? map.focusId; showTools(ref, { keyboard: true }); }
    else if (event.target?.closest?.('.canvas-tools')) timers.clear(s.hideTimer);
  }
  function focusOut(event) {
    const next = event.relatedTarget;
    if (next?.closest?.('.canvas-tools, [data-card-ref]')) return;
    if (s.toolsKeyboard) hideTools(false);
  }

  function input(type, event) {
    switch (type) {
      case 'pointerdown': return down(event);
      case 'pointermove': return move(event);
      case 'pointerup': return up(event);
      case 'pointercancel': return cancel();
      case 'keydown': return key(event);
      case 'keyup': return keyUp(event);
      case 'contextmenu': return context(event);
      case 'dblclick': return dblclick(event);
      case 'wheel': return wheel(event);
      case 'focusin': return focusIn(event);
      case 'focusout': return focusOut(event);
      case 'pointerleave': return hover(null);
      default: return undefined;
    }
  }

  return { input, state: s, showTools, hideTools, hover, toolAction, cardMenu, canvasMenu, menuItems, open, messageCard, messageSelection, moveSelection, deleteSelection, groupSelection,
    addNote, addGroup, addResource, paste, connect, disconnectCard, removeCards, removeSelection, deleteCards, beginEdit, typeEdit, commitEdit, cancelEdit,
    fit, zoom, commitMove, cancel, settle, notify, clearNotice, write, worldOf };
}
