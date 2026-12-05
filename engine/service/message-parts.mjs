// The parts a message carries beside its text. Five kinds are shown under the text in a chat: a picture kept in the
// message assets of the mind, a web or mail link, a Blueprint board, a Void text and a task. Two more kinds belong to
// widgets: a widget is an interactive HTML file kept in the message assets and shown in the chat or as a floating window,
// and a widget answer is the part a person's reply carries to name the widget it came from. Any other kind, or none,
// stays the plain reference attachments always were. A part is a reference, never a command.

export const MESSAGE_ASSETS = 'user/relay/assets';
export const ASSET_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|webp)$/;
// The ending of a widget package, written here once (widget-package.mjs imports from this module, so it re-exports it).
export const WIDGET_PACKAGE_EXT = '.m1w';
// A stored widget is a single HTML file or a package.
export const WIDGET_NAME = new RegExp(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.(?:html|${WIDGET_PACKAGE_EXT.slice(1)})$`);
export const PART_KINDS = Object.freeze(['image', 'link', 'board', 'text', 'task', 'widget', 'widget-answer', 'widget-file', 'team', 'use-client', 'open-settings', 'sketch', 'sketch-board', 'sketch-text', 'console']);
// The console lines a browser test sends (board 4-08): at most this many, each one line of at most this many characters.
export const CONSOLE_LINES_MAX = 40;
export const CONSOLE_LINE_MAX = 300;
export const WIDGET_FILE_MAX_BYTES = 50_000_000;
export const ASSET_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp']);
export const ASSET_MAX_BYTES = 10_000_000;
export const WIDGET_MAX_BYTES = 2_000_000;
// The icons a default widget control can name; the app draws each one in its own icon set.
export const WIDGET_ICONS = Object.freeze([
  'play', 'pause', 'refresh', 'desktop', 'phone', 'filter', 'clear', 'plus', 'minus', 'search',
  'settings', 'download', 'copy', 'check', 'next', 'prev', 'timer', 'list', 'grid', 'edit',
]);

// The keys each widget kind of part may carry, as the agent gives it and as it is stored; any other key is refused.
const WIDGET_PART_KEYS = Object.freeze({
  widget: ['path', 'kind', 'label', 'widget', 'package', 'permissions', 'hash'],
  'widget-file': ['path', 'kind', 'label', 'widget', 'package', 'permissions', 'hash', 'size'],
  'widget-answer': ['path', 'kind', 'label'],
});

const PATH_MAX = 2048;
const KIND_MAX = 64;
const LABEL_MAX = 120;
const WIDGET_LABEL_MAX = 60;
const CONTROL = /[\u0000-\u001f\u007f]/;
const MESSAGE_ID = /^[a-zA-Z0-9_-]{1,180}$/;
const RESOURCE_ID =/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LINK = /^(?:https?:\/\/[^\s/?#@\\]+(?:[/?#][^\s\\]*)?|mailto:[^\s@\\]+@[^\s@\\]+)$/i;
const WIDGET_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WIDGET_FIELDS = ['id', 'display', 'width', 'height', 'detachable', 'chrome', 'controls', 'barWidth', 'barHeight'];
const CONTROL_FIELDS = ['id', 'kind', 'icon', 'text', 'selected', 'options'];
const CONTROL_KINDS = ['button', 'toggle', 'select'];
const CONTROLS_MAX = 6;
const CONTROL_TEXT_MAX = 24;
const OPTIONS_MAX = 8;
const OPTION_TEXT_MAX = 40;
const FLOATING = { width: [200, 1600, 420], height: [120, 1200, 300] };
const INLINE = { height: [60, 800, 160] };
const BAR = { width: [160, 600, 330], height: [32, 72, 48] };

// The network sites a widget package may declare: `https://` and a host name, optionally starting with `*.` and ending with
// `:port`; no path, no query, no address with a user, no IP number. The result is lower case and without repeats.
const NETWORK_SITE = /^https:\/\/(\*\.)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?::([0-9]{1,5}))?$/;
export const NETWORK_MAX = 16;

export function widgetNetwork(list, fail) {
  if (!Array.isArray(list) || list.length > NETWORK_MAX) fail(`The network sites must be a list of at most ${NETWORK_MAX}.`);
  const sites = [];
  for (const entry of list) {
    const text = typeof entry === 'string' ? entry.toLowerCase() : '';
    const match = NETWORK_SITE.exec(text);
    const port = match?.[3] === undefined ? 1 : Number(match[3]);
    const last = match?.[2]?.split('.').at(-1) ?? '';
    // A wildcard stands for the names under a domain, so it needs the domain's two labels after `*.`: `*.example.com`, not `*.com`.
    const wide = match?.[1] !== undefined && match[2].split('.').length < 2;
    // The URL parser rewrites a numeric spelling of an address (0x7f000001, 2130706433, 017700000001): such a host is refused.
    let spelled = false;
    try { spelled = match !== null && new URL(`https://${match[2]}`).hostname === match[2]; } catch { spelled = false; }
    if (!match || match[2].length > 253 || port < 1 || port > 65535 || /^[0-9]+$/.test(last) || wide || !spelled) {
      fail('A network site must be https:// and a host name, optionally starting with *. (then at least two labels, as in *.example.com) and ending with a port, with no path.');
    }
    if (!sites.includes(text)) sites.push(text);
  }
  return sites;
}

const REASON_KEY = /^[a-z]{2}(?:-[A-Z]{2})?$/;
const REASON_MAX = 120;
const REASON_LANGUAGES_MAX = 8;
const LINE_BREAK = new RegExp(`[\r\n${String.fromCharCode(0x85, 0x2028, 0x2029)}]`);

function reasonSentence(value, where, fail) {
  if (typeof value !== 'string') fail(`The network reason${where} must be text.`);
  if (LINE_BREAK.test(value)) fail(`The network reason${where} cannot contain a line break.`);
  if (CONTROL.test(value)) fail(`The network reason${where} cannot contain a control character.`);
  const sentence = value.trim();
  if (sentence.length < 1) fail(`The network reason${where} cannot be empty.`);
  if (sentence.length > REASON_MAX) fail(`The network reason${where} must be at most ${REASON_MAX} characters.`);
  return sentence;
}

// The reason a widget asks for the internet: one sentence, or one per language with `en` always present. Returns the
// sentences trimmed and the languages in sorted order, so two equal manifests give equal permissions.
export function widgetNetworkReason(value, fail) {
  if (typeof value === 'string') return reasonSentence(value, '', fail);
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('The network reason must be a sentence or an object with one sentence per language.');
  const keys = Object.keys(value);
  if (keys.length < 1 || keys.length > REASON_LANGUAGES_MAX) fail(`The network reason needs from 1 to ${REASON_LANGUAGES_MAX} languages.`);
  for (const key of keys) {
    if (!REASON_KEY.test(key)) fail(`The network reason language "${key.slice(0, 40)}" must be two lowercase letters, optionally followed by - and two capitals.`);
  }
  if (!keys.includes('en')) fail('The network reason needs an "en" sentence.');
  return Object.fromEntries(keys.sort().map((key) => [key, reasonSentence(value[key], ` for "${key}"`, fail)]));
}

// The permissions of a package in their stored shape: { network: [...] } with no site, { network: [...], networkReason }
// with at least one. No other key.
export function widgetPermissions(value, fail) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('The widget permissions must be an object.');
  for (const key of Object.keys(value)) if (key !== 'network' && key !== 'networkReason') fail(`The widget permission "${key.slice(0, 40)}" is not known.`);
  const network = value.network === undefined ? [] : widgetNetwork(value.network, fail);
  if (network.length === 0) {
    if (value.networkReason !== undefined) fail('A network reason is only for a widget that names network sites.');
    return { network };
  }
  if (value.networkReason === undefined) fail('A widget that names network sites must say why in networkReason.');
  return { network, networkReason: widgetNetworkReason(value.networkReason, fail) };
}

// The part in its stored shape, {path, kind, label?, widget?, package?, permissions?, hash?, size?}, or a thrown error from
// `fail` with the reason in plain words. A package part names a stored .m1w file and carries the permissions and the hash that
// come from the file's manifest. A widget-file part is a widget part for a file the person is given, never run, and carries
// the size in bytes of that file.
// The refusal for a key a widget part does not have. A part of another kind is left as it is.
export function checkWidgetPartKeys(item, fail) {
  // Own properties only: a kind such as "constructor" is any other kind, never a name the table inherits.
  const allowed = typeof item?.kind === 'string' && Object.hasOwn(WIDGET_PART_KEYS, item.kind) ? WIDGET_PART_KEYS[item.kind] : null;
  if (!allowed) return;
  for (const key of Object.keys(item)) {
    // A size on a part that has none is refused with its own reason, further on.
    if (key === 'size') continue;
    if (!allowed.includes(key)) fail(`A ${item.kind} attachment does not take "${key.slice(0, 40)}"; it takes ${allowed.join(', ')}.`);
  }
}

export function messagePart(item, fail) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) fail('An attachment must be an object with a path.');
  checkWidgetPartKeys(item, fail);
  const { path, kind = null, label = null, widget = undefined, package: packaged = undefined, permissions = undefined, hash = undefined, size = undefined, shot = undefined, lines = undefined, offer = undefined } = item;
  if (typeof path !== 'string' || path.length < 1 || path.length > PATH_MAX || CONTROL.test(path)) {
    fail(`An attachment needs a single-line path of at most ${PATH_MAX} characters.`);
  }
  if (kind !== null && (typeof kind !== 'string' || kind.length > KIND_MAX || CONTROL.test(kind))) fail('An attachment kind must be a short single-line text.');
  if (label !== null && (typeof label !== 'string' || label.length > LABEL_MAX || CONTROL.test(label))) {
    fail(`An attachment label must be single-line text of at most ${LABEL_MAX} characters.`);
  }
  if (kind === 'image' && !ASSET_NAME.test(path)) fail('An image attachment names a stored message asset.');
  if (kind === 'link' && !LINK.test(path)) fail('A link attachment needs an http, https or mailto address.');
  if (kind === 'team' && !RESOURCE_ID.test(path)) fail('A team attachment needs the id of a group chat.');
  if (kind === 'use-client' && !['claude', 'codex', 'cursor', 'lyra'].includes(path)) fail('A use-client attachment names a client.');
  if (kind === 'open-settings' && path !== 'agents') fail('An open-settings attachment names the Agents settings.');
  // The sketch an agent offers (board 4-07a, 4-07b) names nothing but itself; its label is what is to be sketched. The sketch a person
  // sends back names the board or the text it made.
  if (kind === 'sketch' && path !== 'sketch') fail('A sketch attachment has the path "sketch".');
  if ((kind === 'sketch-board' || kind === 'sketch-text') && !RESOURCE_ID.test(path)) fail(`A ${kind} attachment needs the id of a ${kind === 'sketch-board' ? 'Blueprint board' : 'Void text'}.`);
  // A browser test's screenshot is an image whose label is its caption; its console is a list of lines (board 4-08).
  if (shot !== undefined && (kind !== 'image' || shot !== true)) fail('Only an image attachment takes shot, and its value is true.');
  if (lines !== undefined && kind !== 'console') fail('Only a console attachment takes lines.');
  // The sketch a person sends back names the offer message it answers, so the offer they used is the one that closes (G5).
  if (offer !== undefined && ((kind !== 'sketch-board' && kind !== 'sketch-text') || typeof offer !== 'string' || !MESSAGE_ID.test(offer))) fail('Only a sketch-board or sketch-text attachment takes offer, and its value is the id of the offer message.');
  if (kind === 'console') {
    if (path !== 'console') fail('A console attachment has the path "console".');
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > CONSOLE_LINES_MAX) fail(`A console attachment needs from 1 to ${CONSOLE_LINES_MAX} lines.`);
    for (const line of lines) {
      if (typeof line !== 'string' || line.length > CONSOLE_LINE_MAX || CONTROL.test(line)) fail(`A console line must be single-line text of at most ${CONSOLE_LINE_MAX} characters.`);
    }
    return { path, kind, lines: [...lines] };
  }
  if ((kind === 'board' || kind === 'text') && !RESOURCE_ID.test(path)) fail(`A ${kind} attachment needs the id of a ${kind === 'board' ? 'Blueprint board' : 'Void text'}.`);
  if ((kind === 'widget' || kind === 'widget-file' || kind === 'widget-answer') && !WIDGET_NAME.test(path)) fail(`A ${kind} attachment names a stored widget file.`);
  // A task part is a button when it names a canonical task id; an older task reference names the task file and stays a
  // plain reference, as it always was.
  const shown = typeof label === 'string' ? label.trim() : '';
  const widgetLike = kind === 'widget' || kind === 'widget-file';
  if (widgetLike && (shown.length < 1 || shown.length > WIDGET_LABEL_MAX)) fail(`A ${kind} attachment needs a label of 1 to ${WIDGET_LABEL_MAX} characters.`);
  if (!widgetLike && (packaged !== undefined || permissions !== undefined || hash !== undefined)) fail('Only a widget package attachment takes package, permissions and hash.');
  if (kind !== 'widget-file' && size !== undefined) fail('Only a widget-file attachment takes size.');
  if (widgetLike) {
    const options = widgetOptions(widget, fail);
    const isPackage = path.endsWith(WIDGET_PACKAGE_EXT);
    let part;
    if (!isPackage) {
      if (packaged !== undefined || permissions !== undefined || hash !== undefined) fail('Only a widget package attachment takes package, permissions and hash.');
      part = { path, kind, label: shown, widget: options };
    } else {
      if (packaged !== true) fail('A widget package attachment must say package: true.');
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) fail('A widget package attachment needs the SHA-256 of its file as 64 hex characters.');
      part = { path, kind, label: shown, widget: options, package: true, permissions: widgetPermissions(permissions, fail), hash };
    }
    if (kind === 'widget-file') {
      if (!Number.isInteger(size) || size < 1 || size > WIDGET_FILE_MAX_BYTES) fail(`A widget-file attachment needs a size: a whole number of bytes from 1 to ${WIDGET_FILE_MAX_BYTES}.`);
      part.size = size;
    }
    return part;
  }
  if (widget !== undefined) fail('Only a widget attachment takes widget options.');
  return { path, kind, ...(shown ? { label: shown } : {}), ...(shot === true ? { shot: true } : {}), ...(offer !== undefined ? { offer } : {}) };
}

function whole(value, [min, max], name, fail) {
  if (!Number.isInteger(value) || value < min || value > max) fail(`The widget ${name} must be a whole number from ${min} to ${max}.`);
  return value;
}

function oneLine(value, max, name, fail) {
  if (typeof value !== 'string' || value.length < 1 || value.length > max || CONTROL.test(value)) {
    fail(`${name} must be single-line text of 1 to ${max} characters.`);
  }
  return value;
}

// The options of a widget part as stored: every field present, the defaults filled in. An inline widget has no width of
// its own (the message sets it) and no window, so its other window options stay off; barWidth and barHeight exist only with
// the widget's own chrome, which is the one the widget draws, so a widget with its own chrome carries no controls. `controls`
// is left out when there are none and the bar size when it was not given.
export function widgetOptions(widget, fail) {
  if (!widget || typeof widget !== 'object' || Array.isArray(widget)) fail('A widget attachment needs widget options with at least an id.');
  for (const key of Object.keys(widget)) if (!WIDGET_FIELDS.includes(key)) fail(`The widget option "${key.slice(0, 40)}" is not known.`);
  const { id, display = 'inline', width, height, detachable = false, chrome = 'default' } = widget;
  // What the service stores passes this check again: an empty controls list is the same as none, and a null bar size the
  // same as absent.
  const controls = Array.isArray(widget.controls) && widget.controls.length === 0 ? undefined : widget.controls;
  const barWidth = widget.barWidth === null ? undefined : widget.barWidth;
  const barHeight = widget.barHeight === null ? undefined : widget.barHeight;
  if (typeof id !== 'string' || !WIDGET_ID.test(id)) fail('The widget id must be 1 to 64 characters: lowercase letters, digits and hyphens, not starting with a hyphen.');
  if (display !== 'inline' && display !== 'floating') fail('The widget display must be "inline" or "floating".');
  if (typeof detachable !== 'boolean') fail('The widget detachable option must be true or false.');
  if (chrome !== 'default' && chrome !== 'own') fail('The widget chrome must be "default" or "own".');
  const floating = display === 'floating';
  if (!floating && (detachable || chrome !== 'default' || controls !== undefined)) fail('Only a floating widget takes detachable, chrome and controls.');
  if (chrome !== 'own' && (barWidth !== undefined || barHeight !== undefined)) fail('The widget barWidth and barHeight need chrome "own".');
  // An inline widget's width is ignored whatever its value: it is never refused and never kept.
  const stored = {
    id,
    display,
    width: floating ? whole(width ?? FLOATING.width[2], FLOATING.width, 'width', fail) : null,
    height: whole(height ?? (floating ? FLOATING.height[2] : INLINE.height[2]), floating ? FLOATING.height : INLINE.height, 'height', fail),
    detachable,
    chrome,
  };
  if (chrome === 'own') {
    stored.barWidth = whole(barWidth ?? BAR.width[2], BAR.width, 'barWidth', fail);
    stored.barHeight = whole(barHeight ?? BAR.height[2], BAR.height, 'barHeight', fail);
  }
  // A widget with its own chrome has no controls: whatever it lists is dropped, never checked and never a reason to refuse.
  if (controls !== undefined && chrome !== 'own') {
    const list = widgetControls(controls, fail);
    if (list.length) stored.controls = list;
  }
  return stored;
}

function widgetControls(controls, fail) {
  if (!Array.isArray(controls) || controls.length > CONTROLS_MAX) fail(`The widget controls must be a list of at most ${CONTROLS_MAX}.`);
  const seen = new Set();
  return controls.map((control) => {
    if (!control || typeof control !== 'object' || Array.isArray(control)) fail('Each widget control must be an object.');
    for (const key of Object.keys(control)) if (!CONTROL_FIELDS.includes(key)) fail(`The widget control option "${key.slice(0, 40)}" is not known.`);
    const { id, kind, icon, text, selected, options } = control;
    if (typeof id !== 'string' || !WIDGET_ID.test(id)) fail('A widget control id must be 1 to 64 characters: lowercase letters, digits and hyphens, not starting with a hyphen.');
    if (seen.has(id)) fail('The widget control ids must be different.');
    seen.add(id);
    if (!CONTROL_KINDS.includes(kind)) fail('A widget control kind must be "button", "toggle" or "select".');
    if (icon !== undefined && !WIDGET_ICONS.includes(icon)) fail('A widget control icon must be one of the host icon names.');
    if (text !== undefined) oneLine(text, CONTROL_TEXT_MAX, 'A widget control text', fail);
    if (selected !== undefined && typeof selected !== 'boolean') fail('A widget control selected option must be true or false.');
    if (kind !== 'select' && options !== undefined) fail('Only a select control takes options.');
    if (kind === 'select') {
      if (!Array.isArray(options) || options.length < 1 || options.length > OPTIONS_MAX) fail(`A select control needs from 1 to ${OPTIONS_MAX} options.`);
      options.forEach((option) => oneLine(option, OPTION_TEXT_MAX, 'A widget control option', fail));
    } else if (icon === undefined && text === undefined) fail('A button or toggle control needs an icon or a text.');
    return {
      id,
      kind,
      ...(icon !== undefined ? { icon } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(selected !== undefined ? { selected } : {}),
      ...(kind === 'select' ? { options: [...options] } : {}),
    };
  });
}
