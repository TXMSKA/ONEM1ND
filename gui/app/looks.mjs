// The service admits a token. The shell sets it on the element because a style sheet would violate style-src 'self'.
// The grammar below is shared with the service, so the two can never disagree about what a token may hold.
const TOKEN_NAME = /^[a-z0-9-]{1,40}$/;
const applied = new WeakMap();

// Each token admits one kind of value. Anything else, an image or other loader included, is refused.
const COLOR_KEYS = new Set([
  'bg', 'panel', 'card', 'card2', 'ground', 'text', 'body', 'mute', 'accent', 'accent-ink', 'ring', 'working', 'waiting',
  'error', 'idle', 'error-ink', 'line', 'line2', 'edge', 'accent-soft', 'waiting-soft', 'ring-soft', 'error-soft', 'me',
  'me-text', 'label-bg', 'zone', 'zone-label', 'scrim', 'danger', 'mark-node', 'qr-dark', 'qr-light', 'control-bg',
  'control-bg-hover', 'control-bg-active', 'control-border', 'control-border-hover', 'control-text', 'control-primary-hover',
  'control-primary-active', 'accent-hover', 'accent-press', 'error-press', 'overlay-fill',
]);
const LENGTH_KEYS = new Set([
  'radius-panel', 'radius-control', 'radius-pill', 'radius-circle', 'control-radius', 'radius-card', 'radius-cluster',
  'radius-folder', 'radius-mini', 'radius-zone', 'radius-caption', 'overlay-blur', 'gap', 'bar', 'footer', 'side',
  'inspector', 'target', 'space',
]);
const SHADOW_KEYS = new Set(['panel-shadow', 'node-shadow', 'mode-shadow', 'control-shadow']);
const BORDER_KEYS = new Set(['panel-border', 'focus']);
const FONT_KEYS = new Set(['font', 'mono']);
const MOTION_KEYS = new Set(['motion']);

export const LOOK_TOKEN_KEYS = Object.freeze([...COLOR_KEYS, ...LENGTH_KEYS, ...SHADOW_KEYS, ...BORDER_KEYS, ...FONT_KEYS, ...MOTION_KEYS]);

const VAR = /^var\(--[a-z][a-z0-9-]{0,39}\)$/;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const BYTE = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
const ALPHA = '(?:0|1|0?\\.[0-9]{1,4}|1\\.0{1,4})';
const RGB = new RegExp(`^rgba?\\(\\s*${BYTE}\\s*,\\s*${BYTE}\\s*,\\s*${BYTE}\\s*(?:,\\s*${ALPHA}\\s*)?\\)$`, 'i');
const LENGTH = /^(?:0|-?[0-9]{1,4}(?:\.[0-9]{1,3})?(?:px|rem|em|%))$/;
const DURATION = /^[0-9]{1,5}(?:\.[0-9]{1,3})?(?:ms|s)$/;
const NUMBER = /^-?[0-9]{1,3}(?:\.[0-9]{1,4})?$/;
const BORDER_STYLES = new Set(['none', 'solid', 'dashed', 'dotted', 'double']);
const EASING = new Set(['ease', 'ease-in', 'ease-out', 'ease-in-out', 'linear']);
const PROPERTY = /^[a-z][a-z-]{0,39}$/;
const FAMILY = /^(?:"[A-Za-z0-9 -]{1,40}"|'[A-Za-z0-9 -]{1,40}'|[A-Za-z][A-Za-z0-9-]{0,39})$/;

export function isColorValue(value) {
  const v = value.trim();
  return HEX.test(v) || RGB.test(v) || VAR.test(v) || v === 'transparent' || v === 'black' || v === 'white';
}

// Splits on spaces outside parentheses, so rgba(0, 0, 0, 0.2) stays one word.
function words(value) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const char of value.trim()) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (depth < 0 || depth > 1) return null;
    if (char === ' ' && depth === 0) {
      if (current) out.push(current);
      current = '';
    } else current += char;
  }
  if (depth !== 0) return null;
  if (current) out.push(current);
  return out;
}

function list(value, item) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  parts.push(current);
  return parts.length <= 8 && parts.every((part) => part.trim() !== '' && item(part.trim()));
}

function lengthOrVar(word) {
  return LENGTH.test(word) || VAR.test(word);
}

function shadow(part) {
  const items = words(part);
  if (!items?.length) return false;
  if (items.length === 1 && items[0] === 'none') return true;
  const rest = items[0] === 'inset' ? items.slice(1) : items;
  const lengths = rest.filter((word) => LENGTH.test(word));
  const colors = rest.filter((word) => !LENGTH.test(word));
  return lengths.length >= 2 && lengths.length <= 4 && colors.length <= 1 && colors.every(isColorValue);
}

function border(value) {
  const items = words(value);
  if (!items?.length || items.length > 3) return false;
  return items.every((word) => LENGTH.test(word) || BORDER_STYLES.has(word) || isColorValue(word));
}

function transition(part) {
  const items = words(part);
  if (!items?.length || items.length > 4) return false;
  return items.every((word) => DURATION.test(word) || EASING.has(word) || PROPERTY.test(word)
    || /^cubic-bezier\(\s*[-0-9.]+\s*,\s*[-0-9.]+\s*,\s*[-0-9.]+\s*,\s*[-0-9.]+\s*\)$/.test(word)
      && word.slice(13, -1).split(',').every((n) => NUMBER.test(n.trim())));
}

export function tokenValueAllowed(name, value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 240) return false;
  if (!/^[A-Za-z0-9 #().,%'"-]+$/.test(value)) return false;
  const v = value.trim();
  if (COLOR_KEYS.has(name)) return isColorValue(v);
  if (LENGTH_KEYS.has(name)) {
    const items = words(v);
    return Boolean(items?.length) && items.length <= 4 && items.every(lengthOrVar);
  }
  if (SHADOW_KEYS.has(name)) return list(v, shadow);
  if (BORDER_KEYS.has(name)) return border(v);
  if (FONT_KEYS.has(name)) return list(v, (part) => FAMILY.test(part));
  if (MOTION_KEYS.has(name)) return v === 'none' || list(v, transition);
  return false;
}

export function applyLookTokens(root, tokens) {
  if (!root?.style?.setProperty) return;
  for (const name of applied.get(root) ?? []) root.style.removeProperty(`--${name}`);
  if (!tokens) {
    applied.delete(root);
    delete root.dataset.imported;
    delete root.dataset.importedTokens;
    return;
  }
  const next = [];
  for (const [name, value] of Object.entries(tokens)) {
    if (!TOKEN_NAME.test(name) || !tokenValueAllowed(name, value)) continue;
    root.style.setProperty(`--${name}`, value);
    next.push(name);
    if (name === "control-radius") {
      root.style.setProperty("--imported-control-radius", value);
      next.push("imported-control-radius");
    }
  }
  applied.set(root, next);
  if (next.length) {
    root.dataset.imported = 'true';
    root.dataset.importedTokens = next.join(' ');
  } else {
    delete root.dataset.imported;
    delete root.dataset.importedTokens;
  }
}
