import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { CoreError, canonicalJson, hashBytes, uuidV8 } from './identity.mjs';
import { commitChange, readBytes, revisionOf, withLocks } from './store.mjs';
import { LOOK_TOKEN_KEYS, isColorValue, tokenValueAllowed } from '../../gui/app/looks.mjs';

// Same archive bounds Nebula uses. A theme that fails one of them is not stored.
export const ARCHIVE_LIMIT = 4 * 1024 * 1024;
export const ENTRY_LIMIT = 32;
export const THEME_LIMIT = 64 * 1024;
const LOOKS_FILE = 'user/gui/looks.json';
const SETTINGS_FILE = 'user/gui/settings.json';
const LOOK_ID = /^[a-z][a-z0-9-]{0,63}$/;
const THEME_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.theme\.json$/;

export const BUILTIN_LOOKS = Object.freeze([
  'modern', 'high-contrast', 'terminal', 'nocturne', 'nebula', 'txmska', 'coffee-cat', 'ntk',
]);

// Tokens the shell already reads, plus the radii, overlay and motion an imported theme may add.
// A value is stored only when it cannot escape the custom property it is assigned to.
const TOKEN_KEYS = new Set(LOOK_TOKEN_KEYS);

const REQUIRED_COLORS = ['text', 'body', 'mute', 'bg', 'panel', 'card', 'card2', 'accent', 'accent-ink', 'me', 'me-text', 'error', 'error-ink', 'zone-label'];
const SURFACES = ['bg', 'panel', 'card', 'card2'];
const FILLED = [['accent-ink', 'accent'], ['me-text', 'me'], ['error-ink', 'error'], ['text', 'zone-label']];

function reject(status, code, message, details) {
  throw new CoreError(status, code, message, details ?? {});
}

function absolute(context, relative) {
  return path.join(context.paths.mind, relative);
}

async function readCatalogBytes(context) {
  if (!context?.paths?.mind) return null;
  const file = absolute(context, LOOKS_FILE);
  if (context.store) return readBytes(context.store, file);
  try {
    return await readFile(file);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return null;
  }
}

function sanitize(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (typeof entry.id !== 'string' || !LOOK_ID.test(entry.id) || BUILTIN_LOOKS.includes(entry.id)) return null;
  const en = entry.name?.en;
  const es = entry.name?.es;
  if (!cleanName(en) || !cleanName(es)) return null;
  if (!entry.tokens || typeof entry.tokens !== 'object' || Array.isArray(entry.tokens)) return null;
  const tokens = {};
  for (const key of Object.keys(entry.tokens).sort()) {
    const value = entry.tokens[key];
    if (!TOKEN_KEYS.has(key) || !tokenValueAllowed(key, value)) return null;
    tokens[key] = value;
  }
  return { id: entry.id, name: { en, es }, tokens };
}

function cleanName(value) {
  return typeof value === 'string' && value.length >= 1 && value.length <= 60 && !/[\u0000-\u001f]/.test(value);
}

export async function readLookCatalog(context) {
  try {
    const bytes = await readCatalogBytes(context);
    if (!bytes?.length) return [];
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || parsed.format !== 'hivem1nd-looks-v1' || !Array.isArray(parsed.looks)) return [];
    return parsed.looks.map(sanitize).filter(Boolean);
  } catch {
    return [];
  }
}

export async function lookKnown(context, look) {
  if (typeof look !== 'string' || !LOOK_ID.test(look)) return false;
  if (BUILTIN_LOOKS.includes(look)) return true;
  const catalog = await readLookCatalog(context);
  return catalog.some((item) => item.id === look);
}

// A stored id whose theme file is gone is Salvia on the way out. The file is left alone.
export async function attachLooks(context, settings) {
  const looks = await readLookCatalog(context);
  const next = { ...(settings ?? {}) };
  if (typeof next.look === 'string' && !BUILTIN_LOOKS.includes(next.look) && !looks.some((item) => item.id === next.look)) {
    next.look = 'modern';
  }
  return { settings: next, looks };
}

function decodeArchive(value) {
  if (typeof value !== 'string' || value.trim() === '') reject(422, 'look_empty', 'The file is empty.');
  const cleaned = value.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) reject(422, 'look_not_zip', 'The file is not a ZIP archive.');
  const bytes = Buffer.from(cleaned, 'base64');
  if (bytes.length === 0) reject(422, 'look_empty', 'The file is empty.');
  if (bytes.length > ARCHIVE_LIMIT) reject(422, 'look_too_large', 'The archive is larger than 4 MiB.');
  return bytes;
}

function u16(bytes, offset) {
  if (offset < 0 || offset + 2 > bytes.length) reject(422, 'look_damaged', 'The archive is damaged.');
  return bytes.readUInt16LE(offset);
}

function u32(bytes, offset) {
  if (offset < 0 || offset + 4 > bytes.length) reject(422, 'look_damaged', 'The archive is damaged.');
  return bytes.readUInt32LE(offset);
}

function eocdOffset(bytes) {
  if (bytes.length < 22) reject(422, 'look_not_zip', 'The file is not a ZIP archive.');
  const start = Math.max(0, bytes.length - (22 + 65535));
  for (let offset = bytes.length - 22; offset >= start; offset -= 1) {
    if (bytes[offset] !== 0x50 || bytes[offset + 1] !== 0x4b || bytes[offset + 2] !== 0x05 || bytes[offset + 3] !== 0x06) continue;
    const comment = u16(bytes, offset + 20);
    if (offset + 22 + comment === bytes.length) return offset;
  }
  reject(422, 'look_not_zip', 'The file is not a ZIP archive.');
}

function rejectZip64Extra(extra) {
  let offset = 0;
  while (offset < extra.length) {
    if (offset + 4 > extra.length) reject(422, 'look_damaged', 'The archive is damaged.');
    const id = extra.readUInt16LE(offset);
    const size = extra.readUInt16LE(offset + 2);
    if (id === 1) reject(422, 'look_zip64', 'The archive uses ZIP64.');
    offset += 4 + size;
    if (offset > extra.length) reject(422, 'look_damaged', 'The archive is damaged.');
  }
}

function nameKind(name, madeBy, attr) {
  const system = madeBy >>> 8;
  if (system === 3) {
    const type = ((attr >>> 16) & 0xffff) & 0o170000;
    if (type === 0o120000) return 'link';
    if (type === 0o040000) return 'folder';
  } else if (attr & 0x10) return 'folder';
  if (name.endsWith('/')) return 'folder';
  if (name.includes('\0') || name.includes('\\') || name.includes('..') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'traversal';
  return 'file';
}

function readEntries(bytes) {
  const offset = eocdOffset(bytes);
  if (offset >= 20 && bytes[offset - 20] === 0x50 && bytes[offset - 19] === 0x4b && bytes[offset - 18] === 0x06 && bytes[offset - 17] === 0x07) {
    reject(422, 'look_zip64', 'The archive uses ZIP64.');
  }
  const disk = u16(bytes, offset + 4);
  const cdDisk = u16(bytes, offset + 6);
  const diskEntries = u16(bytes, offset + 8);
  const entries = u16(bytes, offset + 10);
  const cdSize = u32(bytes, offset + 12);
  const cdOffset = u32(bytes, offset + 16);
  if ([disk, cdDisk, diskEntries, entries].includes(0xffff) || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    reject(422, 'look_zip64', 'The archive uses ZIP64.');
  }
  if (disk !== 0 || cdDisk !== 0 || diskEntries !== entries) reject(422, 'look_damaged', 'The archive is damaged.');
  if (entries > ENTRY_LIMIT) reject(422, 'look_too_many', 'The archive has more than 32 entries.');
  if (cdOffset > bytes.length || cdSize > bytes.length - cdOffset) reject(422, 'look_damaged', 'The archive is damaged.');
  const found = [];
  let cursor = cdOffset;
  for (let index = 0; index < entries; index += 1) {
    if (u32(bytes, cursor) !== 0x02014b50) reject(422, 'look_damaged', 'The archive is damaged.');
    const madeBy = u16(bytes, cursor + 4);
    const flags = u16(bytes, cursor + 8);
    const method = u16(bytes, cursor + 10);
    const crc = u32(bytes, cursor + 16);
    const compressedSize = u32(bytes, cursor + 20);
    const uncompressedSize = u32(bytes, cursor + 24);
    const nameLength = u16(bytes, cursor + 28);
    const extraLength = u16(bytes, cursor + 30);
    const commentLength = u16(bytes, cursor + 32);
    const diskStart = u16(bytes, cursor + 34);
    const attr = u32(bytes, cursor + 38);
    const localOffset = u32(bytes, cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    const extraEnd = nameEnd + extraLength;
    const next = extraEnd + commentLength;
    if (next > cdOffset + cdSize) reject(422, 'look_damaged', 'The archive is damaged.');
    if (flags & 0x1 || flags & 0x40 || flags & 0x2000) reject(422, 'look_encrypted', 'The archive is encrypted.');
    if (method !== 0 && method !== 8) reject(422, 'look_method', 'The archive uses a compression that is not allowed.');
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localOffset === 0xffffffff || diskStart === 0xffff) reject(422, 'look_zip64', 'The archive uses ZIP64.');
    if (diskStart !== 0) reject(422, 'look_damaged', 'The archive is damaged.');
    const name = bytes.toString('utf8', nameStart, nameEnd);
    rejectZip64Extra(bytes.subarray(nameEnd, extraEnd));
    const kind = nameKind(name, madeBy, attr);
    if (kind === 'link') reject(422, 'look_link', 'The archive contains a link.');
    if (kind === 'folder') reject(422, 'look_folder', 'The archive contains a folder.');
    if (kind === 'traversal') reject(422, 'look_traversal', 'An entry name leaves the archive.');
    found.push({ name, flags, method, cdOffset, crc, compressedSize, uncompressedSize, localOffset });
    cursor = next;
  }
  if (cursor !== cdOffset + cdSize) reject(422, 'look_damaged', 'The archive is damaged.');
  const themes = found.filter((entry) => THEME_FILE.test(entry.name));
  if (themes.length !== 1 || found.length !== 1) reject(422, 'look_theme_count', 'The archive must contain one theme file.');
  return themes[0];
}

function inflateTheme(bytes, entry) {
  if (entry.uncompressedSize > THEME_LIMIT) reject(422, 'look_theme_size', 'The theme is larger than 64 KiB.');
  const local = entry.localOffset;
  if (u32(bytes, local) !== 0x04034b50) reject(422, 'look_damaged', 'The archive is damaged.');
  const flags = u16(bytes, local + 6);
  const method = u16(bytes, local + 8);
  if (flags & 0x1 || flags & 0x40 || flags & 0x2000) reject(422, 'look_encrypted', 'The archive is encrypted.');
  if (method !== entry.method || flags !== entry.flags) reject(422, 'look_damaged', 'The archive is damaged.');
  const localCrc = u32(bytes, local + 14);
  const localCompressed = u32(bytes, local + 18);
  const localSize = u32(bytes, local + 22);
  if (localCompressed === 0xffffffff || localSize === 0xffffffff) reject(422, 'look_zip64', 'The archive uses ZIP64.');
  // With a data descriptor (bit 3) the local fields may be zero; otherwise they must match the central directory.
  const deferred = (flags & 0x8) !== 0 && localCrc === 0 && localCompressed === 0 && localSize === 0;
  if (!deferred && (localCrc !== entry.crc || localCompressed !== entry.compressedSize || localSize !== entry.uncompressedSize)) reject(422, 'look_damaged', 'The archive is damaged.');
  const nameLength = u16(bytes, local + 26);
  const extraLength = u16(bytes, local + 28);
  const nameStart = local + 30;
  const name = bytes.toString('utf8', nameStart, nameStart + nameLength);
  if (name !== entry.name) reject(422, 'look_damaged', 'The archive is damaged.');
  rejectZip64Extra(bytes.subarray(nameStart + nameLength, nameStart + nameLength + extraLength));
  const start = nameStart + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end < start || end > entry.cdOffset) reject(422, 'look_damaged', 'The archive is damaged.');
  const compressed = bytes.subarray(start, end);
  let output;
  if (method === 0) {
    if (compressed.length !== entry.uncompressedSize) reject(422, 'look_damaged', 'The archive is damaged.');
    output = Buffer.from(compressed);
  } else {
    try {
      output = inflateRawSync(compressed, { maxOutputLength: THEME_LIMIT });
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') reject(422, 'look_theme_size', 'The theme is larger than 64 KiB.');
      reject(422, 'look_damaged', 'The archive is damaged.');
    }
  }
  if (output.length !== entry.uncompressedSize) reject(422, 'look_damaged', 'The archive is damaged.');
  if ((crc32(output) >>> 0) !== entry.crc) reject(422, 'look_damaged', 'The archive is damaged.');
  return output;
}

function parseColor(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (v === 'black') return { r: 0, g: 0, b: 0, a: 1 };
  if (v === 'white') return { r: 255, g: 255, b: 255, a: 1 };
  const hex = v.match(/^#([0-9a-f]{3,8})$/);
  if (hex && [3, 4, 6, 8].includes(hex[1].length)) {
    const digits = hex[1].length <= 4 ? [...hex[1]].map((d) => d + d) : hex[1].match(/../g);
    const [r, g, b, a] = digits.map((pair) => parseInt(pair, 16));
    return { r, g, b, a: a === undefined ? 1 : a / 255 };
  }
  const rgb = v.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([0-9.]+)\s*)?\)$/);
  if (!rgb) return null;
  const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
  if (channels.some((channel) => channel > 255) || !(alpha >= 0 && alpha <= 1)) return null;
  return { r: channels[0], g: channels[1], b: channels[2], a: alpha };
}

function resolveColor(tokens, key, depth = 0) {
  if (depth > 4 || !Object.hasOwn(tokens, key)) return null;
  const value = String(tokens[key]).trim();
  const ref = value.match(/^var\(--([a-z0-9-]+)\)$/);
  if (ref) return resolveColor(tokens, ref[1], depth + 1);
  return parseColor(value);
}

// Paints a colour over an opaque backdrop and returns the opaque result.
function over(color, back) {
  const a = color.a ?? 1;
  return {
    r: color.r * a + back.r * (1 - a),
    g: color.g * a + back.g * (1 - a),
    b: color.b * a + back.b * (1 - a),
    a: 1,
  };
}

function solid(tokens, key) {
  const color = resolveColor(tokens, key);
  if (!color) reject(422, 'look_theme_invalid', 'The theme is missing a required colour.');
  return color;
}

// The page ground is the background over black; every surface and fill is painted over it.
function ground(tokens) {
  return over(solid(tokens, 'bg'), { r: 0, g: 0, b: 0, a: 1 });
}

function surface(tokens, key) {
  return key === 'bg' ? ground(tokens) : over(solid(tokens, key), ground(tokens));
}

function inkOn(tokens, ink, back) {
  return over(solid(tokens, ink), back);
}

function luminance(rgb) {
  return rgb.map((item) => item / 255).map((item) => (item <= 0.04045 ? item / 12.92 : ((item + 0.055) / 1.055) ** 2.4))
    .reduce((sum, item, index) => sum + item * [0.2126, 0.7152, 0.0722][index], 0);
}

function ratio(foreground, background) {
  const left = luminance([foreground.r, foreground.g, foreground.b]);
  const right = luminance([background.r, background.g, background.b]);
  return (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05);
}

function passes(foreground, background, minimum) {
  return ratio(foreground, background) >= minimum - 1e-6;
}

// The filled press for an imported theme is a 6% mix toward black, the same step the error press already uses.
// The included looks keep their own 80% press. Every solid pressed token present is checked as it will be painted,
// because different controls read different ones.
function pressedFills(tokens) {
  const fills = [];
  for (const key of ['control-primary-active', 'accent-press']) {
    if (!Object.hasOwn(tokens, key)) continue;
    const color = resolveColor(tokens, key);
    if (!color) reject(422, 'look_theme_invalid', 'The pressed colour is not a solid colour.');
    fills.push(over(color, ground(tokens)));
  }
  if (!fills.length) {
    const accent = surface(tokens, 'accent');
    fills.push({ r: accent.r * 0.94, g: accent.g * 0.94, b: accent.b * 0.94, a: 1 });
  }
  return fills;
}

function checkContrast(tokens) {
  for (const key of REQUIRED_COLORS) solid(tokens, key);
  for (const back of SURFACES) {
    const paper = surface(tokens, back);
    for (const ink of ['text', 'body']) {
      if (!passes(inkOn(tokens, ink, paper), paper, 4.5)) reject(422, 'look_contrast', 'Text contrast is below 4.5:1.');
    }
    if (!passes(inkOn(tokens, 'mute', paper), paper, 3)) reject(422, 'look_hint', 'Hint contrast is below 3:1.');
  }
  for (const [ink, fill] of FILLED) {
    const paper = surface(tokens, fill);
    if (!passes(inkOn(tokens, ink, paper), paper, 4.5)) reject(422, 'look_filled', 'Filled text contrast is below 4.5:1.');
  }
  for (const fill of pressedFills(tokens)) {
    if (!passes(inkOn(tokens, 'accent-ink', fill), fill, 4.5)) reject(422, 'look_pressed', 'The pressed button is below 4.5:1.');
  }
  if (Object.hasOwn(tokens, 'error-press')) {
    const color = resolveColor(tokens, 'error-press');
    if (!color) reject(422, 'look_theme_invalid', 'The pressed colour is not a solid colour.');
    const fill = over(color, ground(tokens));
    if (!passes(inkOn(tokens, 'error-ink', fill), fill, 4.5)) reject(422, 'look_pressed', 'The pressed button is below 4.5:1.');
  }
}

function assignToken(tokens, key, value) {
  if (Object.hasOwn(tokens, key) || !TOKEN_KEYS.has(key)) return;
  if (!tokenValueAllowed(key, value)) reject(422, 'look_unsafe', 'The theme contains a value that is not allowed.');
  tokens[key] = value;
}

function lengthOf(value) {
  return /^(0|[0-9]{1,4}(?:\.[0-9]+)?px)$/.test(value) ? value : null;
}

const RULE_DEPTH = 4;
const RULE_ITEMS = 256;

// Rules are strings, a list of strings, or a map of such lists. Anything deeper is refused, never walked.
function ruleText(rules) {
  const parts = [];
  function visit(node, depth) {
    if (node == null) return;
    if (depth > RULE_DEPTH) reject(422, 'look_rules', 'The theme rules are nested too deeply.');
    if (typeof node === 'string') {
      parts.push(node);
      if (parts.length > RULE_ITEMS) reject(422, 'look_rules', 'The theme rules are nested too deeply.');
      return;
    }
    if (typeof node !== 'object') reject(422, 'look_rules', 'The theme rules are nested too deeply.');
    const children = Array.isArray(node) ? node : Object.values(node);
    if (children.length > RULE_ITEMS) reject(422, 'look_rules', 'The theme rules are nested too deeply.');
    for (const child of children) visit(child, depth + 1);
  }
  visit(rules, 0);
  return parts.join('\n');
}

// Raw CSS from the theme is never injected. The few rules Sativa needs become tokens the shell already paints.
function absorbRules(tokens, rules) {
  const css = ruleText(rules);
  if (!css.trim()) return;
  if (/url\s*\(|expression\s*\(|@import|javascript:/i.test(css)) reject(422, 'look_unsafe', 'The theme contains a value that is not allowed.');
  for (const block of css.split('}')) {
    const split = block.split('{');
    if (split.length < 2) continue;
    const selector = split[0];
    for (const declaration of split.slice(1).join('{').split(';')) {
      const colon = declaration.indexOf(':');
      if (colon < 0) continue;
      const prop = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      const length = lengthOf(value);
      if ((prop === 'rx' || prop === 'border-radius') && length) {
        if (selector.includes('.is-mini')) assignToken(tokens, 'radius-mini', length);
        else if (selector.includes('.is-folder')) assignToken(tokens, 'radius-folder', length);
        else if (selector.includes('.map-cluster-frame')) assignToken(tokens, 'radius-cluster', length);
        else if (selector.includes('.map-personal-zone')) assignToken(tokens, 'radius-zone', length);
        else if (selector.includes('.map-group-caption')) assignToken(tokens, 'radius-caption', length);
        else if (selector.includes('.card') || selector.includes('textarea') || selector.includes('.queue-item') || selector.includes('.notice')) assignToken(tokens, 'radius-card', length);
        else if (selector.includes('.btn') || selector.includes('.modes') || selector.includes('input') || selector.includes('select')) assignToken(tokens, 'control-radius', length);
      } else if (prop === 'backdrop-filter' && selector.includes('.dialog')) {
        const blur = value.match(/blur\(\s*([0-9.]+px)\s*\)/);
        if (blur) assignToken(tokens, 'overlay-blur', blur[1]);
      } else if ((prop === 'background' || prop === 'background-color') && selector.includes('.dialog') && isColorValue(value)) {
        assignToken(tokens, 'overlay-fill', value);
      } else if (prop === 'transition' && (selector.includes('.btn') || selector.includes('button'))) {
        assignToken(tokens, 'motion', value);
      }
    }
  }
}

function readName(theme) {
  const raw = theme.name;
  if (typeof raw === 'string') {
    const name = raw.trim();
    if (!cleanName(name)) reject(422, 'look_theme_invalid', 'The theme is not valid.');
    return { en: name, es: name };
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const en = typeof raw.en === 'string' ? raw.en.trim() : '';
    const es = typeof raw.es === 'string' ? raw.es.trim() : en;
    if (!cleanName(en) || !cleanName(es)) reject(422, 'look_theme_invalid', 'The theme is not valid.');
    return { en, es };
  }
  reject(422, 'look_theme_invalid', 'The theme is not valid.');
}

function tokenBag(theme) {
  const block = theme.onem1nd && typeof theme.onem1nd === 'object' && !Array.isArray(theme.onem1nd) ? theme.onem1nd : {};
  const tokens = {};
  for (const source of [block.tokens, block.colors, theme.tokens, theme.colors]) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue;
    for (const [key, value] of Object.entries(source)) {
      const name = key.startsWith('--') ? key.slice(2) : key;
      if (!Object.hasOwn(tokens, name)) tokens[name] = value;
    }
  }
  if (typeof block.markNode === 'string' && !Object.hasOwn(tokens, 'mark-node')) tokens['mark-node'] = block.markNode;
  return { block, tokens };
}

function validateTheme(bytes) {
  let theme;
  try {
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    theme = JSON.parse(text);
  } catch {
    reject(422, 'look_theme_json', 'The theme is not valid JSON.');
  }
  if (!theme || typeof theme !== 'object' || Array.isArray(theme)) reject(422, 'look_theme_invalid', 'The theme is not valid.');
  const { block, tokens: raw } = tokenBag(theme);
  const id = typeof theme.id === 'string' ? theme.id : typeof block.id === 'string' ? block.id : '';
  if (!LOOK_ID.test(id)) reject(422, 'look_theme_invalid', 'The theme is not valid.');
  if (BUILTIN_LOOKS.includes(id)) reject(422, 'look_builtin', 'That name is one of the included looks.');
  const name = readName(theme);
  const tokens = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!TOKEN_KEYS.has(key)) continue;
    if (!tokenValueAllowed(key, value)) reject(422, 'look_unsafe', 'The theme contains a value that is not allowed.');
    tokens[key] = value;
  }
  absorbRules(tokens, block.rules ?? theme.rules ?? null);
  checkContrast(tokens);
  const ordered = {};
  for (const key of Object.keys(tokens).sort()) ordered[key] = tokens[key];
  return { id, name, tokens: ordered };
}

async function readSettings(context) {
  const bytes = await readBytes(context.store, absolute(context, SETTINGS_FILE));
  if (!bytes?.length) return { bytes: null, settings: { format: 'hivem1nd-settings-v1', look: 'modern', language: 'en' } };
  try {
    const settings = JSON.parse(bytes.toString('utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings');
    return { bytes, settings };
  } catch {
    reject(422, 'invalid_body', 'Settings could not be read.');
  }
}

async function commitLooks(context, looks, settings, beforeSettings) {
  const looksBytes = Buffer.from(`${canonicalJson({ format: 'hivem1nd-looks-v1', looks })}\n`);
  const settingsBytes = Buffer.from(`${canonicalJson({ ...settings, format: 'hivem1nd-settings-v1' })}\n`);
  const looksPath = absolute(context, LOOKS_FILE);
  const beforeLooks = await readBytes(context.store, looksPath);
  await commitChange(context, {
    id: uuidV8(['looks', context.receipt?.key ?? String(context.now()), hashBytes(looksBytes), hashBytes(settingsBytes)]),
    entries: [
      { resource: LOOKS_FILE, recordPath: looksPath, beforeRevision: revisionOf(beforeLooks), afterBytes: looksBytes, private: true },
      { resource: SETTINGS_FILE, recordPath: absolute(context, SETTINGS_FILE), beforeRevision: revisionOf(beforeSettings), afterBytes: settingsBytes },
    ],
    events: [{ name: 'settings.changed', data: { settings: { ...settings, format: 'hivem1nd-settings-v1' }, revision: hashBytes(settingsBytes) } }],
  });
}

export async function importLook(context, body) {
  if (body?.replace !== undefined && typeof body.replace !== 'boolean') reject(422, 'invalid_body', 'replace must be a boolean.');
  const archive = decodeArchive(body?.archiveBase64);
  const theme = validateTheme(inflateTheme(archive, readEntries(archive)));
  return withLocks(context.store, ['looks-import'], async () => {
    const current = await readLookCatalog(context);
    const existing = current.find((item) => item.id === theme.id);
    if (existing && body.replace !== true) reject(409, 'look_exists', 'This theme is already imported.', { reason: existing.name.en, lookId: existing.id });
    const { bytes, settings } = await readSettings(context);
    if (Object.hasOwn(body, 'expectedRevision') && body.expectedRevision !== revisionOf(bytes)) {
      reject(409, 'revision_conflict', 'The record changed since it was read.', { currentRevision: revisionOf(bytes) });
    }
    const looks = existing ? current.map((item) => item.id === theme.id ? theme : item) : [...current, theme];
    settings.look = theme.id;
    settings.format = 'hivem1nd-settings-v1';
    await commitLooks(context, looks, settings, bytes);
    return { replaced: Boolean(existing), id: theme.id };
  });
}

export async function removeImportedLook(context, id, body) {
  if (body?.confirmed !== true) reject(422, 'invalid_body', 'Removal needs confirmation.');
  if (typeof id !== 'string' || !LOOK_ID.test(id) || BUILTIN_LOOKS.includes(id)) reject(404, 'look_not_found', 'That theme is not imported.');
  return withLocks(context.store, ['looks-import'], async () => {
    const current = await readLookCatalog(context);
    const existing = current.find((item) => item.id === id);
    if (!existing) reject(404, 'look_not_found', 'That theme is not imported.');
    const { bytes, settings } = await readSettings(context);
    if (Object.hasOwn(body, 'expectedRevision') && body.expectedRevision !== revisionOf(bytes)) {
      reject(409, 'revision_conflict', 'The record changed since it was read.', { currentRevision: revisionOf(bytes) });
    }
    const fellBack = settings.look === id;
    if (fellBack) settings.look = 'modern';
    settings.format = 'hivem1nd-settings-v1';
    await commitLooks(context, current.filter((item) => item.id !== id), settings, bytes);
    return { fellBack, id, name: existing.name };
  });
}
