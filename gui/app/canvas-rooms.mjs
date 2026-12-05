import { displayName, unitDisplayName } from './hierarchy.mjs';
import { isRoom, roomMembers, roomText } from './room-view.mjs';

// Rooms on the free canvas (B21d, board row 14). A room is drawn as one outline around the cards of its members, named on its edge
// with its agent count: solid for the selected room, dashed for the others. Zoomed out it stays close around the compact cards and
// the names under them. An agent in two rooms keeps its card in the room it stands in; each other room holds a dashed linked copy of
// it, tied to the card. Everything here is pure: the canvas model's cards in, world boxes out; the places the person chose stay.

// Around whole cards: the sides, the top (room for the name on the edge) and the bottom; around far circles, closer.
const PAD = { near: { side: 24, top: 48, bottom: 36 }, far: { side: 12, top: 40, bottom: 18 } };
// A far name keeps its screen size under its circle: 6 px apart, 16 px high, about 7.2 px a letter and 180 px at most.
const FAR_NAME = 22, FAR_LETTER = 7.2, FAR_NAME_WIDTH = 180;
// A far copy writes where its card is on a second line under its name: 14 px high, about 6.4 px a letter.
const FAR_NOTE = 16, NOTE_LETTER = 6.4;
const COPY = { near: { w: 176, h: 52 }, far: { w: 64, h: 64 } };
const COPY_GAP = 24;
// A near copy: its icon, gap, padding and border, about 7.6 px a letter of its name and 6.8 px of its note, 264 px at most.
const NEAR_COPY_FRAME = 64, NEAR_LETTER = 7.6, NEAR_NOTE_LETTER = 6.8, NEAR_COPY_MAX = 264;

const center = box => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const created = cluster => String(cluster.createdAt ?? '');

// What a card takes on the canvas: the card itself near; zoomed out its circle, the name under it and the width of its place.
function extent(card, far, zoom) {
  const box = card.box ?? { x: card.x, y: card.y, w: card.width, h: card.height };
  if (!far) return box;
  // Zoomed far out a name is wider than the card's place; the outline holds the name as well.
  const half = Math.max((card.width ?? box.w) / 2, Math.min(FAR_NAME_WIDTH, String(card.title ?? '').length * FAR_LETTER) / zoom / 2), mid = box.x + box.w / 2;
  return { x: mid - half, y: box.y, w: half * 2, h: box.h + FAR_NAME / zoom };
}

function around(boxes, pad) {
  const x1 = Math.min(...boxes.map(box => box.x)), y1 = Math.min(...boxes.map(box => box.y));
  const x2 = Math.max(...boxes.map(box => box.x + box.w)), y2 = Math.max(...boxes.map(box => box.y + box.h));
  return { x: x1 - pad.side, y: y1 - pad.top, w: x2 - x1 + pad.side * 2, h: y2 - y1 + pad.top + pad.bottom };
}

// The dashed tie from a copy to its card: from the copy's side that faces the card to the card's side that faces the copy. Zoomed
// out, a tie that leaves or reaches a circle from below starts under the lines written under it (`under`), never across them.
function tie(copy, card, under = { copy: 0, card: 0 }) {
  const from = center(copy), to = center(card);
  if (Math.abs(to.y - from.y) >= Math.abs(to.x - from.x)) {
    const down = to.y > from.y;
    return { from: { x: from.x, y: down ? copy.y + copy.h + under.copy : copy.y }, to: { x: to.x, y: down ? card.y : card.y + card.h + under.card } };
  }
  const right = to.x > from.x;
  return { from: { x: right ? copy.x + copy.w : copy.x, y: from.y }, to: { x: right ? card.x : card.x + card.w, y: to.y } };
}

export function canvasRooms(cards = [], clusters = [], units = [], { selectedId = null, far = false, zoom = 1, language = 'en' } = {}) {
  const agents = new Map(cards.filter(card => card.kind === 'agent').map(card => [card.id, card]));
  const rooms = clusters.filter(cluster => isRoom(cluster, units))
    .map((cluster, index) => ({ cluster, index, members: roomMembers(cluster, units).filter(unit => agents.has(unit.id)) }))
    .filter(room => room.members.length)
    .sort((left, right) => created(left.cluster).localeCompare(created(right.cluster)) || left.index - right.index);
  if (!rooms.length) return { outlines: [], copies: [] };
  const roomsOf = new Map();
  for (const room of rooms) for (const unit of room.members) roomsOf.set(unit.id, [...(roomsOf.get(unit.id) ?? []), room]);
  const box = id => agents.get(id).box ?? { x: agents.get(id).x, y: agents.get(id).y, w: agents.get(id).width, h: agents.get(id).height };
  // An agent in several rooms has its card in the room whose own agents stand nearest to it; with none to compare, the oldest room.
  const home = new Map();
  for (const [id, list] of roomsOf) {
    if (list.length === 1) { home.set(id, list[0]); continue; }
    const here = center(box(id));
    let best = list[0], distance = Infinity;
    for (const room of list) {
      const own = room.members.filter(unit => roomsOf.get(unit.id).length === 1).map(unit => center(box(unit.id)));
      if (!own.length) continue;
      const mid = { x: own.reduce((sum, point) => sum + point.x, 0) / own.length, y: own.reduce((sum, point) => sum + point.y, 0) / own.length };
      const gap = Math.hypot(mid.x - here.x, mid.y - here.y);
      if (gap < distance) { distance = gap; best = room; }
    }
    home.set(id, best);
  }
  const pad = PAD[far ? 'far' : 'near'], size = COPY[far ? 'far' : 'near'];
  const outlines = [], copies = [];
  for (const room of rooms) {
    const own = room.members.filter(unit => home.get(unit.id) === room);
    const linked = room.members.filter(unit => home.get(unit.id) !== room);
    const held = own.map(unit => extent(agents.get(unit.id), far, zoom));
    // The copies stand in a row under the room's own cards, from its left edge; a room of copies only puts them beside their cards.
    const base = held.length ? { x: Math.min(...held.map(item => item.x)), y: Math.max(...held.map(item => item.y + item.h)) + COPY_GAP } : null;
    // A near copy is as wide as its name and its note need, up to a card's width and a half; zoomed out its two lines under the
    // circle can be wider than the circle, and the copy takes that width.
    const words = linked.map(unit => {
      const other = home.get(unit.id).cluster, title = unitDisplayName(unit), note = roomText(language, 'alsoIn', { room: displayName(other.title) });
      const width = far ? Math.max(size.w, Math.min(FAR_NAME_WIDTH, Math.max(title.length * FAR_LETTER, note.length * NOTE_LETTER)) / zoom)
        : Math.min(NEAR_COPY_MAX, Math.max(size.w, NEAR_COPY_FRAME + Math.max(title.length * NEAR_LETTER, note.length * NEAR_NOTE_LETTER)));
      return { other, title, note, width, boxW: far ? size.w : width };
    });
    // A copy first takes the free place right of the room's lowest row, when it fits inside the room and clear of its cards;
    // the room then keeps its size and stays clear of the room under it.
    const lowest = held.length ? Math.max(...held.map(item => item.y)) : 0;
    const row = held.filter(item => item.y > lowest - 8);
    const right = held.length ? Math.max(...held.map(item => item.x + item.w)) : 0;
    const height = far ? size.h + (FAR_NAME + FAR_NOTE) / zoom : size.h;
    const clear = slot => held.every(item => slot.x >= item.x + item.w + COPY_GAP || slot.x + slot.w + COPY_GAP <= item.x || slot.y >= item.y + item.h + COPY_GAP || slot.y + slot.h + COPY_GAP <= item.y);
    let beside = row.length ? Math.max(...row.map(item => item.x + item.w)) + COPY_GAP : 0, next = base?.x ?? 0;
    const placed = linked.map((unit, index) => {
      const real = box(unit.id), { other, title, note, width, boxW } = words[index];
      const slot = { x: beside, y: lowest, w: width, h: height };
      let at;
      if (row.length && slot.x + slot.w <= right && clear(slot)) { at = { x: beside + (width - boxW) / 2, y: lowest }; beside += width + COPY_GAP; }
      else if (base) { at = { x: next + (width - boxW) / 2, y: base.y }; next += width + COPY_GAP; }
      else at = { x: real.x, y: real.y + real.h + COPY_GAP * 2 + index * (size.h + COPY_GAP) };
      const copyBox = { x: at.x, y: at.y, w: boxW, h: size.h, round: far };
      return { unitId: unit.id, roomId: room.cluster.id, of: other.id, title, note, role: unit.role, box: copyBox, tie: tie(copyBox, real, far ? { copy: (FAR_NAME + FAR_NOTE) / zoom, card: FAR_NAME / zoom } : undefined), width };
    });
    copies.push(...placed);
    const reach = item => far ? { x: item.box.x + (item.box.w - item.width) / 2, y: item.box.y, w: item.width, h: item.box.h + (FAR_NAME + FAR_NOTE) / zoom } : item.box;
    const bounds = around([...held, ...placed.map(reach)], pad);
    outlines.push({ id: room.cluster.id, title: displayName(room.cluster.title), caption: roomText(language, 'agents', { count: room.members.length }),
      count: room.members.length, selected: room.cluster.id === selectedId, far, bounds, members: own.map(unit => unit.id), copies: placed.map(item => item.unitId) });
  }
  return { outlines, copies };
}

// The boxes Fit frames besides the cards: every outline, with the name on its edge, and as much again under it, so that a fitted
// outline ends above the zoom bar rather than under it.
export function roomBoxes(rooms) {
  return rooms.outlines.map(outline => ({ ...outline.bounds, y: outline.bounds.y - 14, h: outline.bounds.h + 28 }));
}
