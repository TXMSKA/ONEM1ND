// The spacing scale (house rule of 2026-11-30, package P9): every gap, padding and margin of the app's stylesheets is on the scale, gaps in the three
// bands, fixed sizes on a multiple of 4. The scale is the one the board's overlay (.work/board/frames/spacing.css) was made with
// (.work/spacing/scale.mjs); the overlay itself is read too, when it is on this machine, and every value it names must be the app's.
// The four final-*.css files stay linked and listed, and hold no rule: their rules are in styles.css.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const app = name => new URL(`../gui/app/${name}`, import.meta.url);
const read = name => readFileSync(app(name), 'utf8');
const SHEETS = ['settings-account.css', 'styles.css'];
const FINALS = ['final-shell.css', 'final-list.css', 'final-chat.css', 'final-map.css'];

// ---- the scale (a copy of .work/spacing/scale.mjs)
const STEPS = [4, 8, 12, 16, 24, 32, 48, 64, 96];
const gap = v => v <= 1 ? 0 : v <= 4 ? 4 : v < 12 ? 8 : v < 24 ? 16 : 32;
const space = (v, across) => {
  if (v <= 1) return 0;
  if (STEPS.includes(v)) return v;
  if (v < 4) return 4;
  const named = { 5: 4, 6: across ? 8 : 4, 7: 8, 9: 8, 10: across ? 12 : 8, 11: 12, 13: 12, 14: across ? 16 : 12, 15: 16, 18: 16, 20: 16, 22: 24, 28: 24, 40: 32, 56: 48 };
  if (named[v] !== undefined) return named[v];
  if (v > 96) return Math.round(v / 4) * 4;
  return STEPS.reduce((best, s) => Math.abs(s - v) < Math.abs(best - v) ? s : best, STEPS[0]);
};
const fixed = v => v <= 2 || Number.isInteger(v / 4) ? v : Math.round(v / 4) * 4;
const kindOf = property => /^(row-|column-|grid-)?(grid-)?gap$|^(row|column)-gap$|^gap$/.test(property) ? 'gap'
  : /^(padding|margin)(-|$)/.test(property) ? 'space' : /^(min-|max-)?(width|height|block-size|inline-size)$/.test(property) ? 'fixed' : null;
const number = /(-?)(\d*\.?\d+)(px|rem)\b/g;
const rewrite = (text, apply) => text.replace(number, (all, sign, digits, unit) => {
  const px = unit === 'rem' ? Number(digits) * 16 : Number(digits);
  if (px === 0) return all;
  const next = apply(px);
  return next === px ? all : next === 0 ? '0' : `${sign}${next}px`;
});
function scaled(property, value) {
  const kind = kindOf(property);
  if (!kind || /calc|clamp|min\(|max\(|env\(/.test(value)) return value;
  if (kind === 'gap') return rewrite(value, gap);
  if (kind === 'fixed') return rewrite(value, fixed);
  const parts = value.trim().split(/\s+/);
  if (property === 'padding' || property === 'margin') return parts.map((part, i) => rewrite(part, v => space(v, i % 2 === 1))).join(' ');
  return rewrite(value, v => space(v, /-(left|right|inline)/.test(property)));
}
const SPACING = /^(padding|margin|gap|row-gap|column-gap|width|height|min-width|min-height|max-width|max-height)(-|$)/;

// ---- a small reader: rules with their at-rule context and declarations
function rules(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (from, to, context) => {
    let i = from;
    while (i < to) {
      while (i < to && /\s/.test(text[i])) i += 1;
      if (i >= to) break;
      let j = i, depth = 0, quote = null;
      for (; j < to; j += 1) {
        const c = text[j];
        if (quote) { if (c === quote) quote = null; continue; }
        if (c === '"' || c === "'") quote = c;
        else if (c === '(' || c === '[') depth += 1;
        else if (c === ')' || c === ']') depth -= 1;
        else if ((c === '{' || c === ';') && depth === 0) break;
      }
      if (text[j] === ';') { i = j + 1; continue; }
      let k = j + 1, open = 1;
      for (; k < to && open; k += 1) { if (text[k] === '{') open += 1; else if (text[k] === '}') open -= 1; }
      const prelude = text.slice(i, j).trim(), body = [j + 1, k - 1];
      if (/^@(media|supports|layer|container)/.test(prelude)) walk(body[0], body[1], [...context, prelude.replace(/\s+/g, ' ')]);
      else if (!prelude.startsWith('@')) out.push({ selector: prelude.replace(/\s+/g, ' '), context: context.join(' | '), declarations: declarations(text.slice(body[0], body[1])) });
      i = k;
    }
  };
  walk(0, text.length, []);
  return out;
}
function declarations(body) {
  const list = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i <= body.length; i += 1) {
    const c = body[i];
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if ((c === ';' && depth === 0) || i === body.length) {
      const item = body.slice(start, i), at = item.indexOf(':');
      if (at > 0) list.push({ name: item.slice(0, at).trim(), value: item.slice(at + 1).replace(/\s*!important\s*$/, '').trim(), important: /!important\s*$/.test(item) });
      start = i + 1;
    }
  }
  return list;
}

// ---- the values the final board keeps off the scale: its frames decide, not the overlay (P9 follow-up report: each is a size a frame draws, or no frame draws the state)
const KEPT = new Set([
  '.o-listhead | height: 26px', '.hv-pop .hv-error | padding: 4px 8px 2px', '.ss-folders.scrolls | max-height: 274px', '.ss-pop .ss-pr | min-height: 49px',
  '.ask-items[role="radiogroup"] .ask-row.opt | min-height: 38px', '.start-cluster .start-path input | padding-left: 36px', '.nx-empty | gap: 12px',
  // Frame values of the packages P16-P21 (dv.css of the board): 4-08's `.nx-shot` gap 12, `.nx-app` 118 wide, `.nx-msg pre` padding 8px 10px; the `.nx-file` row padding 6px 10px
  // with its 14 px icon, and 14 px for the icon of `.nx-state` (9-1, 10-2); 4-01b's Sign in puts 20 px between its icon and word (P16 follow-up report).
  '.chat-shots | gap: 12px', '.chat-shot .shot-placeholder | min-width: 118px', '.chat-console | padding: 8px 10px', '.chat-actions .chat-file | padding: 6px 10px',
  '.chat-actions .chat-file .icon | width: 14px', '.chat-actions .chat-file .icon | height: 14px', '.nx-state .icon | width: 14px', '.nx-state .icon | height: 14px',
  '.ss-pop .ss-pr .o-btn.ss-sm[data-action="provider-sign-in"] | gap: 20px',
]);

// Overlay lines the final board's frame overrides (3-1 draws the Map's empty state centred, gap 8; the overlay's last lines give the far label 192 wide).
// The phone chat's message box (package G5): the panel is already 12 px in from each edge, and the approved frame b5-ph-chat draws the box from x 12 to 378, so
// styles.css:3612 sets `.ph-chat .composer-field { margin: 0 }`; the overlay's own `margin: 0px 12px` would put it at 24..366 (G5's probe, report item 3).
const FRAME_DECIDES = new Set([
  '.map[data-canvas="free"] .canvas-far-label { width: 180px; margin-left: -96px; }', '.map[data-canvas="free"] .canvas-empty { gap: 16px; }',
  '.ph-chat .composer-field, .ph-chat .composer-row { margin: 0px 12px; }',
]);

test('the four final-*.css files are linked and listed, and hold no rule', () => {
  const html = readFileSync(new URL('../gui/app/index.html', import.meta.url), 'utf8');
  for (const name of FINALS) {
    assert.ok(html.includes(`href="/app/${name}"`), `${name} stays linked`);
    assert.equal(read(name).replace(/\/\*[\s\S]*?\*\//g, '').trim(), '', `${name} holds no rule`);
  }
});

test('every padding, margin, gap and fixed size of styles.css and settings-account.css is on the scale (a kept value is one of the final board\'s)', () => {
  const off = [];
  for (const sheet of SHEETS) for (const rule of rules(read(sheet))) for (const declaration of rule.declarations) {
    if (!SPACING.test(declaration.name) || !kindOf(declaration.name)) continue;
    if (scaled(declaration.name, declaration.value) === declaration.value) continue;
    const key = `${rule.selector} | ${declaration.name}: ${declaration.value}`;
    if (!rule.selector.split(',').some(part => KEPT.has(`${part.trim()} | ${declaration.name}: ${declaration.value}`)) && !KEPT.has(key)) off.push(`${sheet} ${key} (scale: ${scaled(declaration.name, declaration.value)})`);
  }
  assert.deepEqual(off, [], 'off the scale');
});

test('every value the board\'s spacing overlay names for the two stylesheets is the stylesheet\'s own', { skip: !existsSync(new URL('../.work/board/frames/spacing.css', import.meta.url)) && 'the overlay (.work/board/frames/spacing.css) is not on this machine' }, () => {
  const overlay = readFileSync(new URL('../.work/board/frames/spacing.css', import.meta.url), 'utf8').split('\n');
  const from = overlay.findIndex(line => line === '/* gui/app/settings-account.css */'), end = overlay.findIndex(line => line === '/* .work/board/frames/dv.css */');
  assert.ok(from >= 0 && end > from, 'the overlay has a section for each stylesheet');
  const sections = new Map();
  let current = null;
  for (const line of overlay.slice(from, end)) {
    const header = /^\/\* gui\/app\/(.+\.css) \*\/$/.exec(line);
    if (header) { current = header[1]; sections.set(current, []); } else if (current) sections.get(current).push(line);
  }
  // the overlay is Chrome's serialisation: shorthands merged, 0 written 0px; compare longhand by longhand
  const sides = value => { const [a, b = a, c = a, d = b] = value.trim().split(/\s+/); return [a, b, c, d]; };
  const longhands = (name, value) => {
    const v = value.replace(/\b0px\b/g, '0');
    if (name === 'padding' || name === 'margin') return Object.fromEntries(sides(v).map((x, i) => [`${name}-${['top', 'right', 'bottom', 'left'][i]}`, x]));
    if (name === 'gap') { const [a, b = a] = v.trim().split(/\s+/); return { 'row-gap': a, 'column-gap': b }; }
    return { [name]: v.trim() };
  };
  const key = (selector, context) => `${context} || ${selector.replace(/\s+/g, '').replace(/['"]/g, '').replace(/\*(?=::)/g, '')}`;
  let checked = 0;
  for (const sheet of SHEETS) {
    const have = new Map();
    for (const rule of rules(read(sheet))) {
      const list = have.get(key(rule.selector, rule.context)) ?? [];
      list.push(Object.assign({}, ...rule.declarations.filter(d => SPACING.test(d.name)).map(d => longhands(d.name, d.value))));
      have.set(key(rule.selector, rule.context), list);
    }
    const lines = sections.get(sheet) ?? [];
    let context = '';
    const missing = [];
    for (const line of lines) {
      if (/^@media .*\{$/.test(line)) { context = line.replace(/\s*\{$/, '').replace(/\s+/g, ' '); continue; }
      if (line === '}') { context = ''; continue; }
      const m = /^(.+?) \{ (.*) \}$/.exec(line);
      if (!m || FRAME_DECIDES.has(line)) continue;
      // calc(), min(), max() and clamp() are left as written by the scale, and Chrome rewrites their terms (100vw - 2rem as -2rem + 100vw)
      const wanted = Object.assign({}, ...declarations(m[2]).filter(d => !/calc|clamp|min\(|max\(/.test(d.value)).map(d => longhands(d.name, d.value)));
      const candidates = have.get(key(m[1], context)) ?? [];
      checked += 1;
      if (!candidates.some(found => Object.entries(wanted).every(([name, value]) => found[name] === value))) missing.push(`${sheet}: ${line}`);
    }
    assert.deepEqual(missing, [], `${sheet}: overlay lines whose values the stylesheet does not carry`);
  }
  assert.ok(checked > 1400, `the overlay's ${checked} rules were compared`);
});
