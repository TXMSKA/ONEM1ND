// Widgets detached to the desktop: the windows the main process opens for them, and what the app window and those windows may ask of
// it. A window holds one widget, over everything else on the screen, and is 24 px larger than its container on every side so the
// container's shadow shows. The main process trusts nothing it is told: the spec is checked, a message is taken only from the
// window it belongs to, and the window is kept on a visible display.
import path from 'node:path';

export const WIDGET_MARGIN = 24;
export const WIDGET_PAGE = '/app/widget-window.html';
export const WIDGET_CHANNEL = 'hivem1nd:widget-window:';
export const WIDGET_EVENT = 'hivem1nd:widget-event';
export const STATE_DELAY_MS = 200;
export const MENU_ITEMS_MAX = 8;
export const MENU_TEXT_MAX = 40;
export const MENU_LABEL_MAX = 40;
export const MENU_GAP_MS = 1000;
export const MENU_CLOSE_WAIT_MS = 100;
export const SAVE_MIN_BYTES = 4;
export const SAVE_MAX_BYTES = 50_000_000;
export const SAVE_NAME_MAX = 60;
export const SAVE_TRIES = 99;
export const SAVED_KEPT = 20;
export const WIDGET_FILE_EXT = '.m1w';

const WIDGET_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WINDOW_TOKEN = /^[A-Za-z0-9_-]{8,64}$/;
// The service's own patterns: a chat id is what a message path may hold, a stored widget is a lower-case UUID and .html or .m1w.
const CHAT_ID = /^[A-Za-z0-9_-]{1,180}$/;
const ASSET = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:html|m1w)$/;
// A frame is the address of a single-file widget, or of the index of a package: nothing after the token but index.html.
const FRAME_PATH = /^\/widget-frame\/[0-9a-f]{64}(?:\/index\.html)?$/;
const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];
const DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// The icons a control may name: the host's own, the same list the service takes.
const ICONS = Object.freeze([
  'play', 'pause', 'refresh', 'desktop', 'phone', 'filter', 'clear', 'plus', 'minus', 'search',
  'settings', 'download', 'copy', 'check', 'next', 'prev', 'timer', 'list', 'grid', 'edit',
]);
const KINDS = ['button', 'toggle', 'select'];
const CONTROL_FIELDS = ['id', 'kind', 'icon', 'text', 'selected', 'options'];
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const LOOK_NAMES = ['bg', 'panel', 'card', 'card2', 'line', 'line2', 'text', 'body', 'mute', 'accent', 'accent-soft', 'font'];
const SEND_MAX = 2000;
const BAR_MAX = 60;
const CONTROL_TEXT_MAX = 24;
const BAR_WIDTH = 330;
const BAR_HEIGHT = 40;

const refuse = reason => { throw new Error(`The widget window was refused: ${reason}.`); };
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// The numbers the app stamps its messages with (`at`): the file the entry holds, the grant it accepted and the address, each a count
// that only grows. Returns a clean copy, or null when the value is anything else.
const STAMP_FIELDS = ['file', 'grant', 'address'];
function checkedStamps(value) {
  if (!plain(value) || Object.keys(value).length !== STAMP_FIELDS.length) return null;
  if (!STAMP_FIELDS.every(name => Number.isSafeInteger(value[name]) && value[name] >= 0)) return null;
  return { file: value.file, grant: value.grant, address: value.address };
}
const whole = (value, min, max, name) => (Number.isInteger(value) && value >= min && value <= max ? value : refuse(name));
const fit = (value, min, max) => (max < min ? min : Math.min(max, Math.max(min, value)));

// A frame address of the service: its origin, no credentials, no query or fragment, and the path of a widget frame. Returns the clean address.
export function checkedFrameUrl(value, origin) {
  let frame;
  try { frame = new URL(String(value)); } catch { return refuse('the frame address is not valid'); }
  // The address ends at the path: not even an empty query or fragment follows it.
  if (typeof value !== 'string' || value.length > 300 || !origin || frame.origin !== origin || frame.username || frame.password
    || frame.search || frame.hash || /[?#]/.test(value) || !FRAME_PATH.test(frame.pathname)) refuse('the frame address is not a widget frame of the service');
  return frame.href;
}

// The spec a detach carries, checked field by field. Returns a clean copy; throws on anything outside the plan's ranges.
export function validateWidgetSpec(raw, origin) {
  if (!plain(raw)) refuse('the spec is not an object');
  if ('token' in raw && (typeof raw.token !== 'string' || !WINDOW_TOKEN.test(raw.token))) refuse('the window token is not valid');
  if (typeof raw.id !== 'string' || !WIDGET_ID.test(raw.id)) refuse('the widget id is not valid');
  if (typeof raw.chatId !== 'string' || !CHAT_ID.test(raw.chatId)) refuse('the chat is not valid');
  if (typeof raw.assetId !== 'string' || !ASSET.test(raw.assetId)) refuse('the asset is not valid');
  if (raw.label != null && (typeof raw.label !== 'string' || raw.label.length > 60)) refuse('the label is not valid');
  const chrome = raw.chrome ?? 'default';
  if (chrome !== 'default' && chrome !== 'own') refuse('the chrome is not valid');
  const width = whole(raw.width, 200, 1600, 'the width is out of range');
  const height = whole(raw.height, 120, 1200, 'the height is out of range');
  const barWidth = raw.barWidth == null ? 330 : whole(raw.barWidth, 160, 600, 'the bar width is out of range');
  const barHeight = raw.barHeight == null ? 48 : whole(raw.barHeight, 32, 72, 'the bar height is out of range');
  if (raw.minimized != null && typeof raw.minimized !== 'boolean') refuse('the minimized flag is not valid');
  const minimized = raw.minimized === true;
  if (raw.barText != null && (typeof raw.barText !== 'string' || raw.barText.length > BAR_MAX)) refuse('the bar text is not valid');
  const controls = [];
  if (raw.controls != null) {
    if (!Array.isArray(raw.controls) || raw.controls.length > 6) refuse('the controls are not valid');
    const known = new Set();
    for (const item of raw.controls) {
      if (!plain(item) || Object.keys(item).some(key => !CONTROL_FIELDS.includes(key))) refuse('a control is not valid');
      if (typeof item.id !== 'string' || !WIDGET_ID.test(item.id) || !KINDS.includes(item.kind)) refuse('a control is not valid');
      if (known.has(item.id)) refuse('two controls have the same id');
      known.add(item.id);
      if (item.icon != null && (typeof item.icon !== 'string' || !ICONS.includes(item.icon))) refuse('a control icon is not valid');
      // An empty text is no text: the app's own checked controls carry '' for a control that has none.
      if (item.text != null && (typeof item.text !== 'string' || item.text.length > CONTROL_TEXT_MAX || CONTROL_CHARS.test(item.text))) refuse('a control text is not valid');
      if (item.selected != null && typeof item.selected !== 'boolean') refuse('a control selected flag is not valid');
      const options = item.options ?? [];
      if (!Array.isArray(options) || options.length > 8 || options.some(option => typeof option !== 'string' || !option || option.length > 40 || CONTROL_CHARS.test(option))) refuse('control options are not valid');
      if (item.kind === 'select' && options.length < 1) refuse('a select control needs options');
      if (item.kind !== 'select' && options.length) refuse('only a select control takes options');
      if (item.kind !== 'select' && item.icon == null && !item.text) refuse('a button or toggle control needs an icon or a text');
      controls.push({ id: item.id, kind: item.kind, icon: item.icon ?? null, text: item.text ?? '', selected: item.selected === true, options: [...options] });
    }
  }
  let size;
  if (raw.size != null) {
    if (!plain(raw.size)) refuse('the size is not valid');
    size = { width: whole(raw.size.width, 100, 1800, 'the container width is out of range'), height: whole(raw.size.height, 32, 1400, 'the container height is out of range') };
  } else if (chrome === 'own') size = minimized ? { width: barWidth, height: barHeight } : { width, height };
  else size = minimized ? { width: BAR_WIDTH, height: BAR_HEIGHT } : { width, height };
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y) || Math.abs(raw.x) > 100000 || Math.abs(raw.y) > 100000) refuse('the place is not valid');
  const frameUrl = checkedFrameUrl(raw.frameUrl, origin);
  if (raw.permissions !== undefined && typeof raw.permissions !== 'boolean') refuse('the permissions flag is not valid');
  const look = {};
  if (raw.look != null) {
    if (!plain(raw.look)) refuse('the look is not valid');
    for (const name of LOOK_NAMES) {
      const value = raw.look[name];
      // eslint-disable-next-line no-control-regex
      if (typeof value === 'string' && value.length <= 200 && !/[\u0000-\u001f<>{};]/.test(value)) look[name] = value;
    }
  }
  const language = raw.language === 'es' ? 'es' : 'en';
  return {
    key: `${raw.chatId}:${raw.id}`, token: raw.token ?? null, id: raw.id, chatId: raw.chatId, assetId: raw.assetId, label: raw.label || raw.id, width, height, chrome, controls,
    barText: raw.barText ?? '', minimized, barWidth, barHeight, size, frameUrl, look, language, x: raw.x, y: raw.y, permissions: raw.permissions === true,
  };
}

// Exactly the options of the plan, with the place and size of the window and, in the hidden test mode, a window that cannot take focus.
export function widgetWindowOptions({ spec, bounds, preload, hidden, secureWebPreferences }) {
  return {
    ...bounds,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    show: false,
    ...(hidden ? { focusable: false } : {}),
    title: spec.label,
    webPreferences: { ...secureWebPreferences, preload },
  };
}

// What a widget may put in its menu, checked again: at most eight items, an id of the widget id pattern and a text of 1 to 40
// characters once trimmed; an item outside the limits is dropped. A native menu draws no icons, so none is kept.
export function checkedMenuEntries(list) {
  if (!Array.isArray(list)) return [];
  const items = [];
  for (const item of list) {
    if (items.length >= MENU_ITEMS_MAX) break;
    if (!plain(item) || typeof item.id !== 'string' || !WIDGET_ID.test(item.id) || typeof item.text !== 'string') continue;
    const text = item.text.trim();
    if (text && text.length <= MENU_TEXT_MAX) items.push({ id: item.id, text });
  }
  return items;
}

export function createWidgetHost({ BrowserWindow, Menu, screen, secureWebPreferences, preload, hidden = false, confirmMounts = false, enforceWithdrawal = false, origin, mainWindow, delay = STATE_DELAY_MS }) {
  const records = new Map();

  const relay = message => {
    const target = mainWindow();
    if (target && !target.isDestroyed()) target.webContents.send(WIDGET_EVENT, message);
  };
  const identity = rec => ({ key: rec.key, id: rec.spec.id, chatId: rec.spec.chatId, ...(rec.spec.token === null ? {} : { token: rec.spec.token }) });
  const relayState = rec => relay({ type: 'state', ...identity(rec), minimized: rec.minimized, barText: rec.barText, x: rec.container.x, y: rec.container.y });
  const scheduleState = rec => {
    if (rec.timer) return;
    rec.timer = setTimeout(() => { rec.timer = null; relayState(rec); }, delay);
    rec.timer.unref?.();
  };

  // The container is kept inside the work area of the display it is mostly over; the shadow margin may leave the screen.
  const areaOf = rect => {
    try {
      const display = screen?.getDisplayMatching?.({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
      const area = display?.workArea ?? display?.bounds;
      return area && [area.x, area.y, area.width, area.height].every(Number.isFinite) ? area : null;
    } catch { return null; }
  };
  const keep = rect => {
    const area = areaOf(rect);
    if (!area) return { ...rect, x: Math.round(rect.x), y: Math.round(rect.y) };
    return { ...rect, x: Math.round(fit(rect.x, area.x, area.x + area.width - rect.width)), y: Math.round(fit(rect.y, area.y, area.y + area.height - rect.height)) };
  };
  const boundsOf = container => ({ x: container.x - WIDGET_MARGIN, y: container.y - WIDGET_MARGIN, width: container.width + 2 * WIDGET_MARGIN, height: container.height + 2 * WIDGET_MARGIN });
  const alive = rec => !rec.win.isDestroyed();
  const entryGone = rec => rec.spec.token !== null && rec.told === null;

  const updateVisibility = rec => {
    const nums = rec.nums;
    const needsMount = confirmMounts && nums.address != null;
    // A window without mount confirmation stays visible after its first show.
    if (hidden || !alive(rec) || (rec.visible && !needsMount)) return;
    const visible = !rec.released && records.get(rec.key) === rec
      && rec.ready && rec.told === rec.spec.assetId
      && (nums.address == null || (nums.file <= nums.toldAt && nums.address >= nums.grant))
      && (!needsMount || (nums.mounted !== null && nums.mounted >= nums.grant));
    if (visible === rec.visible) return;
    rec.visible = visible;
    if (visible) rec.win.showInactive();
    else rec.win.hide();
  };

  function startLoad(rec) {
    rec.nums.load++;
    rec.nums.asked = false;
    rec.nums.seq = 0;
    rec.nums.mounted = null;
    rec.ready = false;
    updateVisibility(rec);
  }

  function acceptReady(rec, count) {
    if (rec.nums.readyLoad === rec.nums.load && count === rec.nums.readyCount) rec.ready = true;
  }

  const finish = (rec, kind) => {
    if (rec.released) return;
    rec.released = true;
    clearTimeout(rec.timer);
    rec.timer = null;
    if (records.get(rec.key) === rec) records.delete(rec.key);
    updateVisibility(rec);
    if (kind) relay({ type: kind, ...identity(rec), minimized: rec.minimized, barText: rec.barText });
    if (alive(rec)) rec.win.destroy();
  };

  // The window a message came from: only the main frame of that window's own page, which is a page of the service.
  const recordOf = event => {
    const sender = event?.sender;
    if (!sender) return null;
    for (const rec of records.values()) {
      if (rec.released || !alive(rec) || rec.win.webContents !== sender) continue;
      if (event.senderFrame && event.senderFrame !== sender.mainFrame) return null;
      try {
        const page = new URL(sender.mainFrame?.url ?? '');
        if (page.origin !== origin() || page.pathname !== WIDGET_PAGE || page.username || page.password) return null;
      } catch { return null; }
      return rec;
    }
    return null;
  };

  const detach = raw => {
    const serviceOrigin = origin();
    const spec = validateWidgetSpec(raw, serviceOrigin);
    const at = raw.at == null ? null : (checkedStamps(raw.at) ?? refuse('the stamps are not valid'));
    const known = records.get(spec.key);
    if (known && !known.released && alive(known)) {
      if (spec.token === null || spec.token === known.spec.token) {
        if (!hidden && (!confirmMounts || known.nums.address == null || known.visible)) known.win.focus();
        return { ok: true, existing: true };
      }
      finish(known, null);
    }
    const container = keep({ x: spec.x, y: spec.y, width: spec.size.width, height: spec.size.height });
    const win = new BrowserWindow(widgetWindowOptions({ spec, bounds: boundsOf(container), preload, hidden, secureWebPreferences }));
    const nums = { ...at, toldAt: at?.file, readyCount: 0, load: 1, asked: false, seq: 0, mounted: null };
    const rec = { key: spec.key, spec, win, container, minimized: spec.minimized, barText: spec.barText, inside: false, released: false, timer: null, sends: [], told: spec.assetId, ready: false, visible: false, nums };
    records.set(spec.key, rec);
    const { webContents } = win;
    webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    webContents.on('will-attach-webview', event => event.preventDefault());
    webContents.on('will-navigate', event => event.preventDefault());
    webContents.on('will-redirect', event => event.preventDefault());
    webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => { if (isMainFrame !== false) finish(rec, 'attach'); });
    webContents.on('render-process-gone', () => finish(rec, 'attach'));
    // A window closed from outside the app (the system, a shortcut) is a closed widget.
    win.on('closed', () => finish(rec, 'close'));
    // The window starts as click-through: the margin around the container never takes a click meant for what is behind it.
    win.setIgnoreMouseEvents(true, { forward: true });
    webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
      if (!rec.released && isMainFrame && isSameDocument === false) startLoad(rec);
    });
    if (at) {
      webContents.on('did-finish-load', () => {
        if (rec.released) return;
        rec.ready = false;
        nums.readyLoad = nums.load;
        updateVisibility(rec);
        relay({ type: 'ready', ...identity(rec), count: ++nums.readyCount });
      });
    } else if (!hidden) webContents.on('did-finish-load', () => { rec.ready = true; updateVisibility(rec); });
    Promise.resolve(win.loadURL(`${serviceOrigin}${WIDGET_PAGE}`)).catch(() => finish(rec, 'attach'));
    return { ok: true, existing: false, ...(at && spec.token ? { supportsDrop: true } : {}) };
  };

  // The app window asks for a window to be taken down; it knows already, so nothing is relayed back.
  const release = (key, token) => {
    const rec = typeof key === 'string' ? records.get(key) : null;
    if (!rec || (token !== undefined && token !== rec.spec.token)) return false;
    finish(rec, null);
    return true;
  };

  // The withdrawal can arrive after its replacement, or before the page has asked for its spec.
  function dropOlderFrames(rec, raw, at) {
    const before = raw.dropBefore;
    if (rec.nums.address == null || !at || !rec.spec.token || raw.token !== rec.spec.token || !Number.isSafeInteger(before)
      || before <= (rec.nums.dropBefore ?? 0) || before > Math.max(at.grant, at.address)) return;
    rec.nums.dropBefore = before;
    if (enforceWithdrawal) {
      if (rec.nums.mounted === null || rec.nums.mounted < before) finish(rec, 'attach');
      return;
    }
    if (rec.nums.mounted < before) rec.nums.mounted = null;
    updateVisibility(rec);
    rec.win.webContents.send(WIDGET_CHANNEL + 'drop', before);
  }

  // The app tells the host which file the entry holds, or null when it closes. A withdrawal can return its window to the app.
  const held = raw => {
    if (!plain(raw) || typeof raw.key !== 'string' || !(raw.assetId === null || (typeof raw.assetId === 'string' && ASSET.test(raw.assetId)))) return false;
    if (raw.token != null && (typeof raw.token !== 'string' || !WINDOW_TOKEN.test(raw.token))) return false;
    const at = raw.at == null ? null : checkedStamps(raw.at);
    if (raw.at != null && !at) return false;
    const rec = records.get(raw.key);
    if (!rec || rec.released || !alive(rec) || (raw.token ?? null) !== rec.spec.token) return false;
    if (rec.nums.address != null && at) {
      // A record with stamps takes the told file only from the message with the highest file stamp; a lower one is dropped.
      rec.nums.file = Math.max(rec.nums.file, at.file);
      rec.nums.grant = Math.max(rec.nums.grant, at.grant);
      if (!entryGone(rec) && at.file >= rec.nums.toldAt) { rec.told = raw.assetId; rec.nums.toldAt = at.file; }
      acceptReady(rec, raw.count);
    } else if (!entryGone(rec)) rec.told = raw.assetId;
    dropOlderFrames(rec, raw, at);
    if (!rec.released) updateVisibility(rec);
    return true;
  };

  // The page of a detached widget asks for the widget's right-click menu. The main process draws it natively on that window: the
  // widget's items, a separator when there are any, Permissions only for a package that declares sites, and Export to a file. A widget
  // item goes back to the page; Permissions and Export are handed to the app window.
  const menu = (event, raw) => {
    const rec = recordOf(event);
    if (!rec) throw new Error('The widget window is required.');
    const none = { kind: 'none' };
    if (entryGone(rec)) return none;
    if (!plain(raw) || !plain(raw.labels)) refuse('the menu is not valid');
    const label = value => (typeof value === 'string' && value.trim() && value.length <= MENU_LABEL_MAX ? value.trim() : refuse('a menu label is not valid'));
    const labels = { permissions: label(raw.labels.permissions), export: label(raw.labels.export) };
    const items = checkedMenuEntries(raw.items);
    if (hidden || typeof Menu?.buildFromTemplate !== 'function') return none;
    const at = Date.now();
    if (rec.menuAt != null && at - rec.menuAt < MENU_GAP_MS) return none;
    rec.menuAt = at;
    return new Promise(resolve => {
      let settled = false;
      const answer = value => { if (!settled) { settled = true; resolve(value); } };
      const hand = type => () => {
        if (entryGone(rec) || rec.released) return answer(none);
        relay({ type, ...identity(rec) });
        if (type === 'permissions') {
          const target = mainWindow();
          if (target && !target.isDestroyed()) { if (target.isMinimized?.()) target.restore?.(); target.show?.(); target.focus?.(); }
        }
        answer({ kind: 'host' });
      };
      const template = items.map(item => ({
        label: item.text, click: () => answer(entryGone(rec) || rec.released ? none : { kind: 'item', id: item.id }),
      }));
      if (items.length) template.push({ type: 'separator' });
      if (rec.spec.permissions) template.push({ label: labels.permissions, click: hand('permissions') });
      template.push({ label: labels.export, click: hand('export') });
      try {
        // The menu closes before or after the click handler runs, depending on the system; a close with no choice settles a moment later.
        Menu.buildFromTemplate(template).popup({ window: rec.win, callback: () => { setTimeout(() => answer(none), MENU_CLOSE_WAIT_MS); } });
      } catch { answer(none); }
    });
  };

  const pageStamp = rec => ({ load: rec.nums.load, ...(rec.nums.address == null ? {} : { addressAt: rec.nums.address }) });

  // The app window gives a detached widget the address of a new frame, because what the person allowed changed: the page mounts it
  // in place of the one it has.
  const reload = raw => {
    if (!plain(raw) || typeof raw.key !== 'string') refuse('the reload is not valid');
    const frameUrl = checkedFrameUrl(raw.frameUrl, origin());
    const at = raw.at == null ? null : (checkedStamps(raw.at) ?? refuse('the reload stamps are not valid'));
    const rec = records.get(raw.key);
    if (!rec || rec.released || !alive(rec) || (raw.token !== undefined && raw.token !== rec.spec.token)) return false;
    let replace = true;
    if (rec.nums.address != null && at) {
      // Even a discarded address can carry a grant or file stamp that invalidates the visible frame.
      rec.nums.file = Math.max(rec.nums.file, at.file);
      rec.nums.grant = Math.max(rec.nums.grant, at.grant);
      dropOlderFrames(rec, raw, at);
      if (rec.released) return false;
      updateVisibility(rec);
      acceptReady(rec, raw.count);
      replace = at.address > rec.nums.address;
      if (replace) rec.nums.address = at.address;
    }
    if (entryGone(rec)) return false;
    if (replace) {
      rec.spec = { ...rec.spec, frameUrl };
      rec.win.webContents.send(`${WIDGET_CHANNEL}frame`, { frameUrl, ...pageStamp(rec) });
    }
    updateVisibility(rec);
    return true;
  };

  const specFor = event => {
    const rec = recordOf(event);
    if (!rec) throw new Error('The widget window is required.');
    if (entryGone(rec)) return null;
    if (rec.nums.asked) startLoad(rec);
    rec.nums.asked = true;
    const { x: _x, y: _y, token: _token, ...spec } = rec.spec;
    const withdrawal = rec.nums?.address < rec.nums?.dropBefore ? { dropBefore: rec.nums.dropBefore } : {};
    return { ...spec, ...pageStamp(rec), ...withdrawal, margin: WIDGET_MARGIN, minimized: rec.minimized, barText: rec.barText };
  };

  const move = (rec, dx, dy) => {
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || Math.abs(dx) > 10000 || Math.abs(dy) > 10000) return;
    rec.container = keep({ ...rec.container, x: rec.container.x + dx, y: rec.container.y + dy });
    rec.win.setBounds(boundsOf(rec.container));
    scheduleState(rec);
  };

  const resize = (rec, width, height) => {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 40 || width > 1800 || height < 24 || height > 1400) return;
    rec.container = keep({ ...rec.container, width, height });
    rec.win.setBounds(boundsOf(rec.container));
    scheduleState(rec);
  };

  // What a widget window says. The window must be one the main process opened and the message must come from its own page.
  const message = (event, name, values) => {
    const rec = recordOf(event);
    if (!rec) return;
    if (entryGone(rec)) {
      // Preserve the event for closing-debt retries without forwarding any page data.
      relay({ type: name, ...identity(rec), closing: true });
      return;
    }
    const [first, second] = values;
    switch (name) {
      case 'mounted': {
        const nums = rec.nums;
        if (!confirmMounts || nums.address == null || !event.senderFrame || values.length !== 1 || !plain(first)
          || first.load !== nums.load || !Number.isSafeInteger(first.seq) || first.seq <= nums.seq) break;
        const { address } = first;
        if (Object.hasOwn(first, 'address') && (!Number.isSafeInteger(address) || address < 0)) break;
        nums.seq = first.seq;
        if (address === undefined) nums.mounted = null;
        else if (address >= (nums.dropBefore ?? 0) && address <= nums.address
          && (nums.mounted === null || address > nums.mounted)) nums.mounted = address;
        updateVisibility(rec);
        break;
      }
      case 'attach': finish(rec, 'attach'); break;
      case 'close': finish(rec, 'close'); break;
      case 'minimize': case 'restore':
        rec.minimized = name === 'minimize';
        relayState(rec);
        break;
      case 'bar':
        if (typeof first !== 'string') break;
        rec.barText = first.slice(0, BAR_MAX);
        relayState(rec);
        break;
      case 'send': {
        const text = typeof first === 'string' ? first.trim() : '';
        if (!text || text.length > SEND_MAX) break;
        const now = Date.now();
        while (rec.sends.length && now - rec.sends[0] >= 60_000) rec.sends.shift();
        if (rec.sends.length >= 20 || rec.sends.some(time => now - time < 1000)) break;
        rec.sends.push(now);
        // An answer names the file the window's frame was opened for, whatever the app holds by the time it arrives.
        relay({ type: 'send', ...identity(rec), assetId: rec.spec.assetId, text });
        break;
      }
      case 'move': move(rec, first, second); break;
      case 'resize': resize(rec, first, second); break;
      case 'hit': {
        const inside = first === true;
        if (inside === rec.inside) break;
        rec.inside = inside;
        if (inside) rec.win.setIgnoreMouseEvents(false);
        else rec.win.setIgnoreMouseEvents(true, { forward: true });
        break;
      }
      case 'control-state':
        if (plain(first) && typeof first.id === 'string' && WIDGET_ID.test(first.id)) {
          relay({ type: 'control-state', ...identity(rec), control: first.id, selected: first.selected === true, text: typeof first.text === 'string' ? first.text.slice(0, CONTROL_TEXT_MAX) : '' });
        }
        break;
      default:
    }
  };

  return {
    detach, release, reload, held, menu, specFor, message,
    closeAll() { for (const rec of [...records.values()]) finish(rec, null); },
    size: () => records.size,
    has: key => records.has(key),
  };
}

// Saving a widget file into the person's Downloads folder, and showing it there. The main process takes only bytes that are a ZIP
// archive of a sensible size, makes the file name itself, and never writes over a file that exists.
export function widgetFileName(name) {
  let base = String(typeof name === 'string' ? name : '').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, SAVE_NAME_MAX).trim();
  if (!base || DEVICE_NAME.test(base)) base = 'widget';
  return base;
}

export function createWidgetFiles({ downloads, writeFile, showItemInFolder, randomToken }) {
  const saved = new Map();
  const isZip = bytes => bytes.length >= SAVE_MIN_BYTES && ZIP_SIGNATURE.every((value, index) => bytes[index] === value);

  const save = async request => {
    const bytes = plain(request) ? request.bytes : null;
    const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
    if (!view || view.length < SAVE_MIN_BYTES || view.length > SAVE_MAX_BYTES || !isZip(view)) return { saved: false };
    const base = widgetFileName(request.name);
    let folder;
    try { folder = downloads(); } catch { return { saved: false }; }
    if (typeof folder !== 'string' || !folder) return { saved: false };
    for (let attempt = 1; attempt <= SAVE_TRIES; attempt += 1) {
      const file = `${attempt === 1 ? base : `${base} (${attempt})`}${WIDGET_FILE_EXT}`;
      const target = path.join(folder, file);
      try {
        // The flag fails when the file exists, so a file is never written over.
        await writeFile(target, view, { flag: 'wx' });
      } catch (error) {
        if (error?.code === 'EEXIST') continue;
        return { saved: false };
      }
      const id = randomToken();
      saved.set(id, target);
      while (saved.size > SAVED_KEPT) saved.delete(saved.keys().next().value);
      return { saved: true, name: file, id };
    }
    return { saved: false };
  };

  const reveal = id => {
    const target = typeof id === 'string' ? saved.get(id) : undefined;
    if (!target) return false;
    try { showItemInFolder(target); } catch { return false; }
    return true;
  };

  return { save, reveal, size: () => saved.size };
}
