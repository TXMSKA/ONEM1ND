// Context-aware connections: each end attaches to the side of its card that faces the other card,
// several connections on one side spread along it, circles connect along the line between their centres,
// and the arrow shows the direction.
export const SIDES = { R: [1, 0], L: [-1, 0], T: [0, -1], B: [0, 1] };
const NAMES = ['R', 'L', 'T', 'B'];
const anchor = (b, s, off = 0) => s === 'R' ? [b.x + b.w, b.y + b.h / 2 + off] : s === 'L' ? [b.x, b.y + b.h / 2 + off] : s === 'T' ? [b.x + b.w / 2 + off, b.y] : [b.x + b.w / 2 + off, b.y + b.h];
const centre = b => [b.x + b.w / 2, b.y + b.h / 2];
const radial = (b, to) => { const c = centre(b), dx = to[0] - c[0], dy = to[1] - c[1], len = Math.hypot(dx, dy) || 1, n = [dx / len, dy / len], rad = Math.min(b.w, b.h) / 2; return [[c[0] + n[0] * rad, c[1] + n[1] * rad], n]; };
const ends = (a, b, s1, s2, o1 = 0, o2 = 0) => {
  const q1 = a.round ? null : anchor(a, s1, o1), q2 = b.round ? null : anchor(b, s2, o2);
  const [p1, n1] = a.round ? radial(a, q2 || centre(b)) : [q1, SIDES[s1]];
  const [p2, n2] = b.round ? radial(b, q1 || centre(a)) : [q2, SIDES[s2]];
  return { p1, n1, p2, n2 };
};
// bulge: extra length of both control handles, so a curve that leaves its side can swing wide enough to clear a card in its way.
const BULGES = [0, 40, 80, 130, 190, 260];
const shape = ({ p1, n1, p2, n2 }, bulge = 0) => {
  const e = [p2[0] + n2[0] * 7, p2[1] + n2[1] * 7];
  const vx = e[0] - p1[0], vy = e[1] - p1[1];
  const a1 = vx * n1[0] + vy * n1[1], a2 = -(vx * n2[0] + vy * n2[1]);
  const par = n1[0] * n2[0] + n1[1] * n2[1] < -0.98;
  const k1 = Math.max(14, Math.min(110, a1 * (par ? 0.5 : 0.6))) + bulge, k2 = Math.max(14, Math.min(110, a2 * (par ? 0.5 : 0.6))) + bulge;
  return { p1, e, c1: [p1[0] + n1[0] * k1, p1[1] + n1[1] * k1], c2: [e[0] + n2[0] * k2, e[1] + n2[1] * k2] };
};
const at = ({ p1, c1, c2, e }, t) => { const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t; return [a * p1[0] + b * c1[0] + c * c2[0] + d * e[0], a * p1[1] + b * c1[1] + c * c2[1] + d * e[1]]; };
const SAMPLES = Array.from({ length: 39 }, (_, i) => (i + 1) / 40);
const crosses = (sh, others) => { const pts = SAMPLES.map(t => at(sh, t)); return others.some(o => pts.some(p => p[0] > o.x - 8 && p[0] < o.x + o.w + 8 && p[1] > o.y - 8 && p[1] < o.y + o.h + 8)); };
// The sides of both cards a connection uses, and how wide it swings: the shortest clean path, never through a card it does not join.
export function pickRoute(a, b, others = []) {
  let best = null;
  for (const s1 of a.round ? ['O'] : NAMES) for (const s2 of b.round ? ['O'] : NAMES) {
    const en = ends(a, b, s1, s2), { p1, n1, p2, n2 } = en;
    const vx = p2[0] - p1[0], vy = p2[1] - p1[1];
    const a1 = vx * n1[0] + vy * n1[1], a2 = -(vx * n2[0] + vy * n2[1]);
    let cost = Math.hypot(vx, vy) + (a1 < 28 ? (28 - a1) * 6 + 60 : 0) + (a2 < 28 ? (28 - a2) * 6 + 60 : 0);
    if (n1[0] * n2[0] + n1[1] * n2[1] < -0.98) cost += Math.max(0, Math.abs(vx * n1[1] - vy * n1[0]) - 1.4 * a1) * 0.8;
    if (s1 === 'T' || s1 === 'B') cost += 3;
    if (s2 === 'T' || s2 === 'B') cost += 3;
    let bulge = 0;
    if (others.length) {
      // The narrowest swing that clears every card; a combination that never clears is charged for the card it crosses.
      let clear = false;
      for (const extra of BULGES) { bulge = extra; if (!crosses(shape(en, extra), others)) { clear = true; break; } }
      cost += bulge * 0.6 + (clear ? 0 : 1500);
    }
    if (!best || cost < best.cost) best = { cost, s1, s2, bulge };
  }
  return best;
}
export function pick(a, b, others = []) {
  const { s1, s2 } = pickRoute(a, b, others);
  return [s1, s2];
}
// list: [{ a, b, ka, kb }] with a and b as { x, y, w, h, round? } and ka, kb naming the two cards.
// boxes: every card on the canvas as { key, box }, so a connection can keep clear of the others.
export function routeAll(list, boxes = []) {
  const groups = new Map(), picks = list.map(w => pickRoute(w.a, w.b, boxes.filter(o => o.key !== w.ka && o.key !== w.kb).map(o => o.box)));
  const add = (key, box, side, i, end, other) => {
    if (side === 'O') return;
    const k = `${key}:${side}`;
    if (!groups.has(k)) groups.set(k, { box, side, items: [] });
    groups.get(k).items.push({ i, end, at: side === 'R' || side === 'L' ? other.y + other.h / 2 : other.x + other.w / 2 });
  };
  list.forEach((w, i) => { add(w.ka, w.a, picks[i].s1, i, 0, w.b); add(w.kb, w.b, picks[i].s2, i, 1, w.a); });
  const offs = list.map(() => [0, 0]);
  for (const { box, side, items } of groups.values()) {
    const span = (side === 'R' || side === 'L' ? box.h : box.w) - 28;
    const step = items.length > 1 ? Math.min(16, Math.max(0, span) / (items.length - 1)) : 0;
    items.sort((p, q) => p.at - q.at).forEach((it, k) => { offs[it.i][it.end] = (k - (items.length - 1) / 2) * step; });
  }
  const r = v => Math.round(v * 10) / 10;
  return list.map((w, i) => {
    const { s1, s2, bulge } = picks[i], en = ends(w.a, w.b, s1, s2, offs[i][0], offs[i][1]), { p1, p2, n2 } = en, { e, c1, c2 } = shape(en, bulge);
    const bx = p2[0] + n2[0] * 9.5, by = p2[1] + n2[1] * 9.5, px = -n2[1] * 4.5, py = n2[0] * 4.5;
    return {
      d: `M${r(p1[0])} ${r(p1[1])}C${r(c1[0])} ${r(c1[1])} ${r(c2[0])} ${r(c2[1])} ${r(e[0])} ${r(e[1])}`,
      arrow: `M${r(p2[0] + n2[0])} ${r(p2[1] + n2[1])}L${r(bx + px)} ${r(by + py)}L${r(bx - px)} ${r(by - py)}Z`,
      dot: `M${r(p1[0] - 3)} ${r(p1[1])}a3 3 0 1 0 6 0a3 3 0 1 0-6 0Z`,
      start: p1, s1, s2,
      mid: [(p1[0] + 3 * c1[0] + 3 * c2[0] + e[0]) / 8, (p1[1] + 3 * c1[1] + 3 * c2[1] + e[1]) / 8],
    };
  });
}
