// A widget package: a ZIP archive with index.html and manifest.json at its root. The manifest names the widget, carries its
// display options and declares the permissions it asks for. This module reads and checks a package, packs a folder or a
// single HTML file into one, and writes the content security policy that keeps a running package inside what the person
// allowed.
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { ZipError, readZipEntry, readZipIndex, writeZip } from '../zip.mjs';
import { WIDGET_PACKAGE_EXT, widgetOptions, widgetPermissions } from './message-parts.mjs';
import { maskSavedKeys } from './api-keys.mjs';

// The ending is defined in message-parts.mjs, which this module imports from; it is re-exported so every import keeps working.
export { WIDGET_PACKAGE_EXT };
export const WIDGET_PACKAGE_MAX_BYTES = 50_000_000;
export const WIDGET_PACKAGE_MAX_ENTRIES = 500;
export const WIDGET_PACKAGE_MAX_UNPACKED = 200_000_000;
export const WIDGET_PACKAGE_MAX_DEPTH = 8;
// The document is read whole into memory to be served with the kit inlined, so it is held to a far lower ceiling than a file.
export const WIDGET_PACKAGE_MAX_DOCUMENT = 8_000_000;
// A deflated entry is inflated whole to be served; a larger file has to be stored, so a package never holds a file it cannot serve.
export const WIDGET_PACKAGE_MAX_DEFLATED = 64_000_000;
export const WIDGET_MANIFEST_FORMAT = 'onem1nd-widget-1';
const MANIFEST_MAX = 65_536;

// The endings a package may hold, with the content type each is served as.
export const WIDGET_PACKAGE_TYPES = Object.freeze({
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  ico: 'image/x-icon',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
});
// Media and fonts are already compressed (or not worth it), so they are stored when a folder is packed; text is deflated.
export const WIDGET_PACKAGE_STORED = Object.freeze([
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'ico', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'mp4', 'm4v', 'webm', 'ogv',
  'woff2', 'woff', 'ttf', 'otf',
]);
const ICON_ENDINGS = ['png', 'jpg', 'jpeg', 'webp'];
const MANIFEST_FIELDS = ['format', 'name', 'id', 'version', 'author', 'icon', 'display', 'width', 'height', 'detachable', 'chrome', 'controls', 'barWidth', 'barHeight', 'permissions'];
const CONTROL = /[\u0000-\u001f\u007f]/;

// A package that cannot be accepted; the message is the plain reason.
export class WidgetPackageError extends Error {
  constructor(message, code = 'invalid_package') {
    super(message);
    this.name = 'WidgetPackageError';
    this.code = code;
  }
}

const refuse = (reason) => { throw new WidgetPackageError(reason); };

export function endingOf(name) {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot < 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export function contentTypeOf(name) {
  return WIDGET_PACKAGE_TYPES[endingOf(name)] ?? 'application/octet-stream';
}

function text(value, min, max, name) {
  if (typeof value !== 'string' || CONTROL.test(value) || value.trim().length < min || value.trim().length > max) {
    refuse(`The manifest ${name} must be single-line text of ${min} to ${max} characters.`);
  }
  return value.trim();
}

// The manifest as stored: { name, id, version, author, icon, widget, permissions: { network } }. Strict: an unknown field,
// a wrong type or a value out of range is refused with its reason. The display options go through the same check as the
// widget part of a message, so the two never differ.
export function parseManifest(source) {
  let value;
  try {
    value = JSON.parse(typeof source === 'string' ? source : Buffer.from(source).toString('utf8'));
  } catch {
    return refuse('The manifest is not valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse('The manifest must be a JSON object.');
  for (const key of Object.keys(value)) if (!MANIFEST_FIELDS.includes(key)) refuse(`The manifest field "${key.slice(0, 40)}" is not known.`);
  if (value.format !== WIDGET_MANIFEST_FORMAT) refuse(`The manifest format must be "${WIDGET_MANIFEST_FORMAT}".`);
  const name = text(value.name, 1, 60, 'name');
  const version = value.version === undefined ? null : text(value.version, 1, 20, 'version');
  const author = value.author === undefined ? null : text(value.author, 1, 60, 'author');
  let icon = null;
  if (value.icon !== undefined) {
    if (typeof value.icon !== 'string' || value.icon.length < 1 || value.icon.length > 200 || CONTROL.test(value.icon)) refuse('The manifest icon must name a file of the package.');
    icon = value.icon;
  }
  const options = { id: value.id };
  for (const key of ['display', 'width', 'height', 'detachable', 'chrome', 'controls', 'barWidth', 'barHeight']) if (value[key] !== undefined) options[key] = value[key];
  const widget = widgetOptions(options, refuse);
  const permissions = value.permissions === undefined ? { network: [] } : widgetPermissions(value.permissions, refuse);
  return { name, id: widget.id, version, author, icon, widget, permissions };
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function reason(error) {
  if (error instanceof WidgetPackageError) return error;
  if (error instanceof ZipError) return new WidgetPackageError(error.message, error.code);
  return error;
}

// Checks a package whole. Returns { manifest, index, hash }: the manifest as parsed, the index of its files (name, method,
// size, offset and the rest), and the SHA-256 of the bytes. Every entry is read whole, one at a time and none kept, so its size
// and checksum are proven before the package is accepted. A package already stored (`stored: true`) was proven when it was
// accepted, so it is checked again against its hash and manifest without reading every entry a second time.
export async function checkPackage(bytes, { stored = false } = {}) {
  const zip = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try {
    const { entries } = readZipIndex(zip, { maxBytes: WIDGET_PACKAGE_MAX_BYTES, maxEntries: WIDGET_PACKAGE_MAX_ENTRIES, maxTotal: WIDGET_PACKAGE_MAX_UNPACKED });
    const files = entries.filter((entry) => !entry.folder);
    for (const file of files) {
      if (!Object.hasOwn(WIDGET_PACKAGE_TYPES, endingOf(file.name))) refuse(`The file "${file.name.slice(0, 60)}" is of a kind a widget package does not take.`);
    }
    const byName = new Map(files.map((entry) => [entry.name, entry]));
    const document = byName.get('index.html');
    const manifestEntry = byName.get('manifest.json');
    if (!document) refuse('The package needs index.html at its root.');
    if (!manifestEntry) refuse('The package needs manifest.json at its root.');
    if (manifestEntry.size > MANIFEST_MAX) refuse('The manifest is larger than 64 KB.');
    if (document.size > WIDGET_PACKAGE_MAX_DOCUMENT) refuse('index.html is larger than 8 MB.');
    for (const file of files) {
      if (file.method !== 0 && file.size > WIDGET_PACKAGE_MAX_DEFLATED) {
        refuse(`The file "${file.name.slice(0, 60)}" is larger than 64 MB and deflated; a file that large must be stored, not deflated.`);
      }
    }
    if (!stored) for (const file of files) await readZipEntry(zip, file);
    let manifestText;
    try { manifestText = new TextDecoder('utf-8', { fatal: true }).decode(await readZipEntry(zip, manifestEntry)); } catch (error) {
      if (error instanceof ZipError) throw error;
      return refuse('The manifest is not valid UTF-8 text.');
    }
    const manifest = parseManifest(manifestText);
    try { new TextDecoder('utf-8', { fatal: true }).decode(await readZipEntry(zip, document)); } catch (error) {
      if (error instanceof ZipError) throw error;
      return refuse('index.html is not valid UTF-8 text.');
    }
    if (manifest.icon !== null) {
      const icon = byName.get(manifest.icon);
      if (!icon) refuse('The manifest names an icon that is not in the package.');
      if (!ICON_ENDINGS.includes(endingOf(icon.name))) refuse('The icon must be a png, jpg or webp file.');
      const { verifiedImage } = await import('./editors.mjs');
      const image = verifiedImage(await readZipEntry(zip, icon));
      if (!image) refuse('The icon is not a whole PNG, JPEG or WebP image.');
    }
    return { manifest, index: files, hash: sha256(zip) };
  } catch (error) {
    throw reason(error);
  }
}

// Folders are walked without following a link; the file kinds, counts and sizes are the package's own limits.
async function walk(folder, depth, found, state) {
  const names = (await readdir(folder)).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
  for (const name of names) {
    const file = path.join(folder, name);
    const stats = await lstat(file);
    if (stats.isSymbolicLink()) refuse(`The folder holds a link, "${name.slice(0, 60)}", which a package cannot.`);
    const relative = state.prefix ? `${state.prefix}/${name}` : name;
    if (stats.isDirectory()) {
      if (depth + 1 > WIDGET_PACKAGE_MAX_DEPTH) refuse(`The folder goes deeper than ${WIDGET_PACKAGE_MAX_DEPTH} levels.`);
      const before = state.prefix;
      state.prefix = relative;
      await walk(file, depth + 1, found, state);
      state.prefix = before;
      continue;
    }
    if (!stats.isFile()) refuse(`"${name.slice(0, 60)}" is not a regular file.`);
    if (!Object.hasOwn(WIDGET_PACKAGE_TYPES, endingOf(name))) refuse(`The file "${relative.slice(0, 60)}" is of a kind a widget package does not take.`);
    if (found.length + 1 > WIDGET_PACKAGE_MAX_ENTRIES) refuse(`The folder holds more than ${WIDGET_PACKAGE_MAX_ENTRIES} files.`);
    state.total += stats.size;
    if (state.total > WIDGET_PACKAGE_MAX_UNPACKED) refuse('The files are larger than 200 MB together.');
    found.push({ file, name: relative });
  }
}

// A text file of a folder an agent names is cut of every saved API key before it is packed into the mind (package G1 follow-up);
// a file that is not UTF-8 text (an image, a font) is packed as it is.
function withoutSavedKeys(bytes) {
  if (bytes.includes(0)) return bytes;
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return bytes; }
  const masked = maskSavedKeys(text);
  return masked === text ? bytes : Buffer.from(masked, 'utf8');
}

// Packs a folder that holds index.html and manifest.json. Returns { bytes, manifest, index, hash } of the package, checked.
export async function packFolder(folderPath) {
  try {
    const found = [];
    await walk(folderPath, 0, found, { prefix: '', total: 0 });
    const files = [];
    for (const item of found) {
      files.push({ name: item.name, bytes: withoutSavedKeys(await readFile(item.file)), store: WIDGET_PACKAGE_STORED.includes(endingOf(item.name)) });
    }
    const bytes = writeZip(files);
    if (bytes.length > WIDGET_PACKAGE_MAX_BYTES) refuse('The package is larger than 50 MB.');
    return { bytes, ...(await checkPackage(bytes)) };
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') throw new WidgetPackageError('The folder cannot be read.');
    throw reason(error);
  }
}

// The package of a simple HTML widget, for export: its file as index.html and a manifest made from its label and options,
// with no permissions. `options` is the stored widget object of the part.
export function packSimple(htmlBytes, label, options) {
  const manifest = { format: WIDGET_MANIFEST_FORMAT, name: label, id: options.id, display: options.display };
  if (options.display === 'floating') {
    manifest.width = options.width;
    manifest.height = options.height;
    manifest.detachable = options.detachable;
    manifest.chrome = options.chrome;
    if (options.chrome === 'own') {
      manifest.barWidth = options.barWidth;
      manifest.barHeight = options.barHeight;
    } else if (options.controls?.length) manifest.controls = options.controls;
  } else manifest.height = options.height;
  return writeZip([
    { name: 'index.html', bytes: Buffer.from(htmlBytes) },
    { name: 'manifest.json', bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) },
  ]);
}

// The bytes the export route answers for the widget of a stored asset: the package itself, or the package of a simple HTML
// widget made on the spot from its label and options. A widget-file part records the length of exactly this.
export function widgetFileBytes(assetName, bytes, label, options) {
  return assetName.endsWith(WIDGET_PACKAGE_EXT) ? bytes : packSimple(bytes, label, options);
}

// The policy of a running package. `prefix` is the address prefix of its frame, `<origin>/widget-frame/<token>/`; `network`
// is what the manifest declares and the person granted, and is empty when there is none.
export function cspFor({ prefix, network = [] }) {
  const sites = network.length ? ` ${network.join(' ')}` : '';
  return `sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' ${prefix}; style-src 'unsafe-inline' ${prefix}; img-src data: blob: ${prefix}${sites}; font-src data: ${prefix}${sites}; media-src data: blob: ${prefix}${sites}; connect-src ${prefix}${sites}; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`;
}
