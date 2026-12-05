// Frame against capture, by measurement (task 146).
//
// A board frame is a picture (a PNG drawn from the approved board). This tool captures the real app in the same state, with the frame's own
// data and the frame's viewport, so that what differs is the interface and not the data, and then counts the pixels that differ.
//
//   node test/visual/framediff.mjs [--only <row id substring>[,..]] [--lang en,es] [--out <dir>] [--tolerance <0-255>] [--line <percent>]
//
// Output, per row: <out>/<file>.png (the frame dimmed, every differing pixel red) and one results.json. Exit code 1 when a row is above the line.
//
// How a row is made (the TABLE below):
//   board + screen   the frame: a screen of a board file under the flows directory (its picture is the screen's one image node);
//   scene + capture  the state: a named scene of this file (SCENES) and its arguments, run on the real app in headless Chrome;
//   viewport         the size both sides share;
//   words            'stale frame' rows: text the frame still carries after a rename (old and new), so the board is redrawn first.
// A new board's screens (onem1nd-beta.json, the other boards) are added as rows, and a new kind of state as an entry of SCENES.
//
// What is compared. Data is made equal first: the app is started on a clock fixed to the frame's own moment, and the fixture replies carry the
// frame's names, devices, counts and times (FRAME_DATA). The comparison is then pixel by pixel on RGBA: a pixel differs when any channel is more
// than TOLERANCE apart. TOLERANCE absorbs anti-aliasing and gamma noise only; any layout, spacing, size or colour change is far above it.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, inflateSync, crc32 } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { createGuiFixture } from '../gui-fixture.mjs';
import { deterministicUuid } from '../gui-data.mjs';
import { devicesView } from '../../engine/service/devices.mjs';
import { Browser } from './chrome.mjs';
import { desktopScene, jsonReply } from './desktop-cover-helpers.mjs';

export const FLOWS = process.env.FRAMEDIFF_FLOWS ?? 'C:/Users/ttasc/Web/HIVEM1ND/docs/flows';
export const OUT = path.resolve('.tmp/qa-candidate/146/framediff');
// Per-channel distance (0-255) up to which two pixels count as equal. See report-tool-framediff.md for why 8.
export const TOLERANCE = 8;
// The one pass line, in percent of differing pixels. See report-tool-framediff.md for why 0.5.
export const PASS_LINE = 0.5;

// ---------- PNG, with nothing but zlib (8-bit RGB and RGBA, as Chrome and the board draw them)

export function decodePng(bytes) {
  const buffer = Buffer.from(bytes);
  if (buffer.length < 33 || buffer.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG.');
  let offset = 8, header = null;
  const parts = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset), type = buffer.toString('latin1', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), depth: body[8], color: body[9], interlace: body[12] };
    else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!header) throw new Error('PNG without a header.');
  const { width, height, depth, color, interlace } = header;
  if (depth !== 8 || interlace !== 0 || ![2, 6].includes(color)) throw new Error(`Unsupported PNG (depth ${depth}, colour type ${color}, interlace ${interlace}).`);
  const channels = color === 6 ? 4 : 3, stride = width * channels;
  const raw = inflateSync(Buffer.concat(parts));
  if (raw.length !== (stride + 1) * height) throw new Error('PNG data has the wrong length.');
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], source = y * (stride + 1) + 1, row = y * stride, above = row - stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? out[row + x - channels] : 0, up = y ? out[above + x] : 0, corner = y && x >= channels ? out[above + x - channels] : 0;
      const value = raw[source + x];
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - corner, pa = Math.abs(estimate - left), pb = Math.abs(estimate - up), pc = Math.abs(estimate - corner);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : corner;
      } else if (filter !== 0) throw new Error(`Unknown PNG filter ${filter}.`);
      out[row + x] = (value + predictor) & 255;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    rgba[pixel * 4] = out[pixel * channels]; rgba[pixel * 4 + 1] = out[pixel * channels + 1]; rgba[pixel * 4 + 2] = out[pixel * channels + 2];
    rgba[pixel * 4 + 3] = channels === 4 ? out[pixel * channels + 3] : 255;
  }
  return { width, height, data: rgba };
}

export function encodePng({ width, height, data }) {
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const chunk = (type, body) => {
    const head = Buffer.alloc(8); head.writeUInt32BE(body.length, 0); head.write(type, 4, 'latin1');
    const tail = Buffer.alloc(4); tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])) >>> 0, 0);
    return Buffer.concat([head, body, tail]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// ---------- the comparison

// Two pictures of one size. Returns the share of differing pixels, where they are, and the diff picture (the frame dimmed, differences red).
export function comparePictures(frame, capture, { tolerance = TOLERANCE } = {}) {
  const a = frame.width ? frame : decodePng(frame), b = capture.width ? capture : decodePng(capture);
  if (a.width !== b.width || a.height !== b.height) {
    return { width: a.width, height: a.height, sizeMismatch: `${a.width}x${a.height} against ${b.width}x${b.height}`, differing: a.width * a.height, total: a.width * a.height, percent: 100, box: null, diff: null };
  }
  const total = a.width * a.height, diff = Buffer.alloc(total * 4);
  let differing = 0, left = a.width, right = -1, top = a.height, bottom = -1;
  for (let pixel = 0; pixel < total; pixel++) {
    const at = pixel * 4;
    const delta = Math.max(Math.abs(a.data[at] - b.data[at]), Math.abs(a.data[at + 1] - b.data[at + 1]), Math.abs(a.data[at + 2] - b.data[at + 2]), Math.abs(a.data[at + 3] - b.data[at + 3]));
    if (delta > tolerance) {
      differing++;
      diff[at] = 255; diff[at + 1] = 32; diff[at + 2] = 32; diff[at + 3] = 255;
      const x = pixel % a.width, y = (pixel / a.width) | 0;
      if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
    } else {
      diff[at] = a.data[at] >> 2; diff[at + 1] = a.data[at + 1] >> 2; diff[at + 2] = a.data[at + 2] >> 2; diff[at + 3] = 255;
    }
  }
  return { width: a.width, height: a.height, differing, total, percent: Math.round(differing / total * 100000) / 1000, box: differing ? { left, top, right, bottom } : null, diff: { width: a.width, height: a.height, data: diff } };
}

// ---------- the frame's data

// The frame's own moment (relayplus.mjs: "Updated 09:12", "Last sync Today at 09:11", the devices' last-seen times), on the same day as its dates.
export const FRAME_NOW = new Date(2026, 10, 25, 9, 12, 0, 0);
export const FRAME_DATA = {
  account: { displayName: 'Ana Ríos', email: 'ana@example.com' },
  usage: { usedBytes: 38 * 1024 ** 2, poolBytes: 1024 ** 3 },
  // Minutes before the frame's moment: LAPTOP last seen 08:40, STUDIO 07:15, the iPhone's access ended 08:50, the account's last sync 09:11.
  minutes: { laptop: 32, studio: 117, iphoneEnded: 22, lastSync: 1 },
  folders: { mind: 'C:\\Users\\you\\AppData\\Local\\Cosmic\\onem1nd', staging: 'C:\\Users\\you\\AppData\\Local\\Cosmic\\staging' },
  service: { version: '1.0.0', startWithWindows: true },
  cosmic: 'https://cosmic.example',
  code: 'K4TN 7QJX 2PSD MV6A',
  pendingChanges: 2,
  waiting: [{ id: 'board-review', unitId: 'root:overseer', kind: 'review', shape: 'review' }, { id: 'board-question', unitId: 'root:adjutant', kind: 'question', shape: 'type' }],
};

// The page's clock moves to the frame's moment and keeps running; Intl formatting of given dates is untouched.
const clockBridge = `(() => { const Real = Date, offset = ${FRAME_NOW.getTime()} - Real.now();
  class Framed extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + offset); } static now() { return Real.now() + offset; } }
  globalThis.Date = Framed; window.open = () => null; })();`;

// The Settings states of the Relay+ board: the replies the desktop reads, the way the local Relay+ control route returns them.
function settingsRoute(state, language) {
  const data = (value, meta = {}) => jsonReply({ contract: 'hivem1nd-gui-v3', data: value, meta: { requestId: 'framediff', readAt: FRAME_NOW.toISOString(), eventCursor: 'visual:1', sync: 'local', ...meta } });
  const base = FRAME_DATA.cosmic + (language === 'es' ? '/es/' : '/');
  const pages = { acceptance: base, recovery: base + 'security/' };
  const count = state === 'signed-in-8' ? 8 : state === 'signed-in-3' ? 3 : 1;
  const computers = count === 8 ? ['DESKTOP', 'LAPTOP', 'OFFICE', 'STUDIO', 'WORKSHOP', 'TRAVEL'] : ['DESKTOP', 'LAPTOP'].slice(0, count);
  const ago = minutes => new Date(FRAME_NOW.getTime() - minutes * 60000).toISOString();
  const phone = (name, browser, connected, age) => ({ id: name.toLowerCase(), name, browser, connected, pairedAt: ago(age),
    expiresAt: connected ? FRAME_NOW.toISOString() : ago(FRAME_DATA.minutes.iphoneEnded), endedAt: connected ? null : ago(FRAME_DATA.minutes.iphoneEnded) });
  const heartbeat = id => id === 'STUDIO' ? ago(FRAME_DATA.minutes.studio) : id === 'LAPTOP' ? ago(FRAME_DATA.minutes.laptop) : FRAME_NOW.toISOString();
  // The frame lists the eight devices in the order they joined (DESKTOP, Pixel, LAPTOP, OFFICE, STUDIO, iPhone, WORKSHOP, TRAVEL): join and pairing times give that order.
  const devices = devicesView({ self: 'DESKTOP', machines: computers.map(id => ({ id, answers: !['LAPTOP', 'STUDIO'].includes(id), heartbeatAt: heartbeat(id) })),
    joined: count === 8 ? Object.fromEntries(computers.map((id, i) => [id, ago(480 - i * 60)])) : {},
    phones: [phone('Pixel', 'Chrome', true, 450), phone('iPhone', 'Safari', false, 270)].slice(0, count === 8 ? 2 : count === 3 ? 1 : 0),
    sessions: [{ id: 'office-session', machine: 'OFFICE', state: 'running' }] });
  const ready = { state: 'ready', account: FRAME_DATA.account, entitled: true, plans: [{ key: 'insider', product: 'cosmic', tier: 'insider', label: 'Insider' }], usage: FRAME_DATA.usage,
    devices: [], sync: { state: 'ready' }, keyReady: true, lastSync: ago(FRAME_DATA.minutes.lastSync), signInPending: false };
  const locked = { ...ready, keyReady: false, lastSync: null, pages, sync: { state: 'key-required', methods: { password: true, approval: true, phrase: true } } };
  const signedOut = { state: 'signed-out', sync: { state: 'signed-out' }, signInPending: false };
  const policies = [{ id: 'terms', version: '2', path: '/terms/' }, { id: 'privacy', version: '2', path: '/privacy/' }];
  const consent = { state: 'acceptance-required', account: ready.account, policies, pages, sync: { state: 'acceptance-required', policies } };
  let pending = false;
  const approval = { state: 'approval-code', outcome: 'revealed', code: FRAME_DATA.code, expiresAt: FRAME_NOW.getTime() + 9 * 60_000 };
  const waiting = state === 'signed-in-3' ? FRAME_DATA.waiting.map(item => ({ ...item, state: 'pending', position: 1, count: 1, behind: 0 })) : [];
  return async (request, url) => {
    if (request.method === 'GET' && url.pathname === '/api/v1/asks') return data({ items: waiting, total: waiting.length, conversations: waiting.length, byUnit: Object.fromEntries(waiting.map(item => [item.unitId, 1])), recent: [] });
    if (request.method === 'GET' && ['/api/v1/view', '/api/v1/units', '/api/v1/machines', '/api/v1/sync', '/api/v1/settings', '/api/v1/viewer'].includes(url.pathname)) {
      const response = await fetch(url, { headers: request.headers });
      const payload = await response.json();
      if (response.ok) {
        const result = payload.data;
        payload.meta = { ...payload.meta, readAt: FRAME_NOW.toISOString() };
        if (url.pathname.endsWith('/viewer')) result.language = language;
        else if (url.pathname.endsWith('/settings')) {
          result.settings.language = language;
          result.locations = { ...result.locations, ...FRAME_DATA.folders };
          result.service = { ...result.service, ...FRAME_DATA.service };
        } else {
          const units = url.pathname.endsWith('/units') ? result.items : result.units;
          for (const unit of units ?? []) if (unit.id === 'root:overseer') unit.runsIn = { ...unit.runsIn, client: 'claude' };
          if (url.pathname.endsWith('/view')) {
            result.waiting = waiting; result.counts.waiting = waiting.length;
            result.machines = result.machines.filter(machine => machine.id === 'DESKTOP').map(machine => ({ ...machine, heartbeatAt: FRAME_NOW.toISOString() }));
          } else if (url.pathname.endsWith('/machines')) {
            result.items = result.items.filter(machine => machine.id === 'DESKTOP').map(machine => ({ ...machine, heartbeatAt: FRAME_NOW.toISOString() })); result.total = result.items.length;
          } else if (url.pathname.endsWith('/sync')) result.pendingChanges = FRAME_DATA.pendingChanges;
        }
      }
      return jsonReply(payload, response.status);
    }
    if (request.method === 'GET' && url.pathname === '/api/v1/devices') return data(devices);
    if (request.method === 'GET' && url.pathname === '/api/v1/settings/agents') return data({ items: [
      { id: 'claude', name: 'Claude Code', found: true, cli: { state: 'connected' } }, { id: 'codex', name: 'Codex', found: true, cli: { state: 'connected' } },
      { id: 'cursor', name: 'Cursor', found: true, cli: { state: 'missing' } }, { id: 'lyra', name: 'Lyra', found: true }] });
    if (request.method === 'GET' && url.pathname === '/api/v1/settings/accounts') return data({
      clients: { claude: [{ id: 'default', label: 'alex', default: true }], codex: [{ id: 'default', label: 'alex', default: true }] } });
    if (request.method !== 'POST' || url.pathname !== '/api/v1/relay-plus') return undefined;
    const { action } = JSON.parse(request.body);
    if (action === 'sign-in') {
      if (state === 'error') return jsonReply({ error: { code: 'sign_in_failed', message: 'Sign-in did not finish.' } }, 409);
      pending = true;
      return data({ state: 'sign-in-pending', attemptId: deterministicUuid('settings-board-attempt'), url: FRAME_DATA.cosmic + '/account/sign-in?device=9f3a' });
    }
    if (action === 'inspect' || action === 'request-approval') return data(approval);
    if (action === 'check-acceptance') return data({ ...consent, resumed: false });
    assert.equal(action, 'status');
    if (['signed-out', 'waiting-browser', 'error'].includes(state)) return data({ ...signedOut, signInPending: pending });
    if (state === 'consent') return data(consent);
    if (['password', 'forgot', 'phrase', 'approval'].includes(state)) return data(locked);
    if (state === 'read-only') return data({ ...ready, state: 'read-only', entitled: false, sync: { state: 'read-only' } });
    if (state === 'offline') return data({ ...ready, sync: { state: 'offline' } });
    return data(ready);
  };
}

// ---------- scenes: a named way to put the real app in a state and take its picture

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 50));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined)));
  });
}

// The text the person can see in the capture: one string per text node whose box meets the viewport and every scroll pane around it.
// Used for the stale-frame check (words the frame still shows that the app no longer says).
export const visibleTexts = () => {
  const out = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.replace(/\s+/g, ' ').trim(), el = node.parentElement;
    if (!text || !el || ['SCRIPT', 'STYLE'].includes(el.tagName) || getComputedStyle(el).visibility === 'hidden') continue;
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth) continue;
    let clipped = false;
    for (let up = el; up && up !== document.documentElement && !clipped; up = up.parentElement) {
      const style = getComputedStyle(up);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const box = up.getBoundingClientRect();
      clipped = rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right;
    }
    if (!clipped) out.push(text);
  }
  return out;
};
const readTexts = page => page.eval(visibleTexts);

// Settings and the Relay+ card (the same steps as the s4 Settings scenes of redesign-shell.mjs, on the frame's data).
async function settingsScene(world, { state, language, width = 1440, height = 900 }) {
  const cleanups = [];
  const view = await desktopScene({ after: fn => cleanups.push(fn) }, world.browser, world.fixture, language, world.scratch, { width, route: settingsRoute(state, language), bridge: clockBridge });
  try {
    const { page } = view;
    await view.visible('.shell[data-boot="ready"] [data-action="new-conversation"]');
    await view.settings();
    const activeTab = section => `[data-settings-tab="${section}"][aria-current="location"]`;
    await view.visible(activeTab('account'));
    await page.waitFor(() => document.querySelector('[data-settings-section="devices"] [data-devices]') &&
      document.querySelectorAll('[data-settings-section="agents"] .settings-summary-row').length >= 4 && !document.querySelector('[data-settings-list] > [role="status"]'));
    const action = { 'waiting-browser': 'sign-in', error: 'sign-in', forgot: 'forgot', approval: 'request-approval', phrase: 'phrase' }[state];
    if (action) await view.click(`[data-relay-action="${action}"]`);
    const connected = state.startsWith('signed-in-') || state === 'moved-to-appearance';
    await page.waitFor(expected => document.querySelector('[data-relay-state]')?.dataset.relayState === expected, { args: [connected ? 'signed-in' : state] });
    if (state === 'password') await page.fill('[data-relay-state="password"] input[type="password"]', '••••••••••');
    if (state === 'phrase') {
      const fields = '[data-relay-state="phrase"] input[type="password"]';
      for (let i = 0; i < 9; i++) { await page.eval((sel, index) => document.querySelectorAll(sel)[index].focus(), fields, i); await page.type('sample'); }
      await page.eval(sel => document.querySelectorAll(sel)[9].focus(), fields);
    }
    const section = state === 'moved-to-appearance' ? 'appearance' : state === 'signed-in-8' ? 'devices' : 'account';
    if (section !== 'account') await view.click(`[data-settings-tab="${section}"]`);
    if (state.startsWith('signed-in-')) {
      const count = Number(state.split('-').at(-1));
      await page.waitFor(n => document.querySelectorAll('[data-settings-section="devices"] [data-device]').length === n, { args: [count] });
      if (count === 1) await view.click('[data-device-more="DESKTOP"]');
    }
    if (section === 'appearance') await view.visible('[data-settings-section="appearance"] .look-preview');
    await page.mouseEvent('mouseMoved', width - 2, 2);
    await settle(page);
    await view.visible(activeTab(section));
    await page.waitFor(lang => document.documentElement.lang === lang, { args: [language] });
    const shot = await page.screenshot(null, [width, height]);
    return { bytes: shot.bytes, texts: await readTexts(page), errors: page.errors };
  } finally { for (const fn of cleanups) await fn(); }
}

export const SCENES = { settings: settingsScene };

// ---------- the table: a board frame to a scene state

const RELAY_PLUS = 'onem1nd-relay-plus';
export const SETTINGS_STATES = ['signed-out', 'waiting-browser', 'consent', 'password', 'forgot', 'approval', 'phrase', 'signed-in-1', 'signed-in-3', 'moved-to-appearance', 'signed-in-8', 'read-only', 'offline', 'error'];
// The screen ids of the board: s-r<row>-p<place>-<lang>-<state>, English in row 1, Spanish in row 2.
const settingsRow = (language, state, index) => ({
  id: `settings-${state}-${language}`, file: `${state}-${language}`, language, board: RELAY_PLUS, screen: `s-r${language === 'en' ? 1 : 2}-p${index + 1}-${language}-${state}`,
  scene: 'settings', capture: { state, language }, viewport: [1440, 900], stale: [],
});
export const TABLE = SETTINGS_STATES.flatMap((state, index) => ['en', 'es'].map(language => settingsRow(language, state, index)));

// ---------- stale frames: the frame still carries text that a later wording rule renamed

// Row id -> [old text the frame shows, new text the app says]. Found by reading the text of each frame's own html and of the capture, both
// limited to what is visible in the 1440x900 view, against the rename tables of round r11 (.tmp/qa-candidate/r11/report-words.md) and the
// importTheme rename. A row listed here is compared anyway and marked "stale frame": the board is redrawn first, then the line applies to it.
// The old and new text with their source line are in .tmp/qa-candidate/146/framediff/redraw.md.
export const STALE = {
  "settings-signed-out-en": [["Add a device", "Add device"], ["Syncs this M1ND across devices.", "(line removed)"]],
  "settings-signed-out-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Sincroniza esta M1ND entre dispositivos.", "(línea eliminada)"]],
  "settings-waiting-browser-en": [["Add a device", "Add device"]],
  "settings-waiting-browser-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Abrir de nuevo", "Reabrir"]],
  "settings-consent-en": [["Add a device", "Add device"], ["Terms of Service", "Terms"], ["Privacy Policy", "Privacy"]],
  "settings-consent-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Abrir de nuevo", "Reabrir"], ["Términos del servicio", "Términos"], ["Política de privacidad", "Privacidad"]],
  "settings-password-en": [["Add a device", "Add device"]],
  "settings-password-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Abrir los datos", "Abrir datos"], ["¿Se olvidó la contraseña?", "¿Contraseña olvidada?"]],
  "settings-forgot-en": [["Add a device", "Add device"]],
  "settings-forgot-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Abrir de nuevo", "Reabrir"]],
  "settings-approval-en": [["Add a device", "Add device"], ["Use the recovery phrase instead", "Use phrase"]],
  "settings-approval-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Usar la frase de recuperación", "Usar frase"]],
  "settings-phrase-en": [["Add a device", "Add device"]],
  "settings-phrase-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Abrir los datos", "Abrir datos"]],
  "settings-signed-in-1-en": [["Add a device", "Add device"]],
  "settings-signed-in-1-es": [["Agregar un dispositivo", "Agregar dispositivo"]],
  "settings-signed-in-3-en": [["Add a device", "Add device"]],
  "settings-signed-in-3-es": [["Agregar un dispositivo", "Agregar dispositivo"]],
  "settings-moved-to-appearance-en": [["Salvia high contrast", "Contrast"], ["Import a theme", "Import theme"]],
  "settings-moved-to-appearance-es": [["Salvia alto contraste", "Contraste"], ["Importar un tema", "Importar tema"]],
  "settings-signed-in-8-en": [["Add a device", "Add device"]],
  "settings-signed-in-8-es": [["Agregar un dispositivo", "Agregar dispositivo"], ["Emparejar de nuevo", "Emparejar"]],
  "settings-read-only-en": [["Add a device", "Add device"]],
  "settings-read-only-es": [["Agregar un dispositivo", "Agregar dispositivo"]],
  "settings-offline-en": [["Add a device", "Add device"]],
  "settings-offline-es": [["Agregar un dispositivo", "Agregar dispositivo"]],
  "settings-error-en": [["Add a device", "Add device"]],
  "settings-error-es": [["Agregar un dispositivo", "Agregar dispositivo"]],
};
export const loadStale = () => Object.fromEntries(Object.entries(STALE).map(([id, pairs]) => [id, pairs.map(([old, now]) => ({ old, new: now }))]));

// ---------- the board's frames

const boards = new Map();
export async function loadFrame(row, flows = FLOWS) {
  if (!boards.has(row.board)) boards.set(row.board, JSON.parse(await readFile(path.join(flows, 'boards', row.board + '.json'), 'utf8')));
  const board = boards.get(row.board), screen = board.screens.find(item => item.id === row.screen);
  if (!screen) throw new Error(`${row.id}: the board ${row.board} has no screen ${row.screen}.`);
  const image = screen.root.kids.find(kid => kid.t === 'image');
  if (!image) throw new Error(`${row.id}: the screen ${row.screen} has no picture.`);
  return { title: screen.title, bytes: await readFile(path.join(flows, image.src)) };
}

// ---------- the run

export async function openWorld() {
  const fixture = await createGuiFixture();
  const browser = await Browser.launch();
  return { fixture, browser, scratch: OUT, close: async () => { await browser.close(); await fixture.close(); } };
}

export async function runRows(rows, { out = OUT, tolerance = TOLERANCE, line = PASS_LINE, world = null, flows = FLOWS } = {}) {
  await mkdir(out, { recursive: true });
  const stale = loadStale();
  const own = world ?? await openWorld();
  const results = [], texts = {};
  try {
    for (const row of rows) {
      const scene = SCENES[row.scene];
      if (!scene) throw new Error(`${row.id}: no scene named ${row.scene}.`);
      const frame = await loadFrame(row, flows);
      const taken = await scene(own, row.capture);
      const result = comparePictures(frame.bytes, taken.bytes, { tolerance });
      if (result.diff) await writeFile(path.join(out, row.file + '.png'), encodePng(result.diff));
      await mkdir(path.join(out, 'captures'), { recursive: true });
      await writeFile(path.join(out, 'captures', row.file + '.png'), taken.bytes);
      texts[row.id] = taken.texts ?? [];
      const words = [...(row.stale ?? []), ...(stale[row.id] ?? [])];
      results.push({ id: row.id, board: row.board, screen: row.screen, scene: row.scene, language: row.language, viewport: row.viewport, percent: result.percent, differing: result.differing, total: result.total,
        box: result.box, sizeMismatch: result.sizeMismatch ?? null, pass: result.percent <= line, staleFrame: words.length > 0, stale: words, errors: taken.errors ?? [], diffImage: result.diff ? `${row.file}.png` : null });
    }
  } finally { if (!world) await own.close(); }
  await writeFile(path.join(out, 'results.json'), JSON.stringify({ tolerance, line, measuredAt: new Date().toISOString(), results }, null, 2) + '\n');
  await writeFile(path.join(out, 'capture-texts.json'), JSON.stringify(texts, null, 2) + '\n');
  return results;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith('--')) args[argv[i].slice(2)] = argv[++i];
  return args;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = parseArgs(process.argv.slice(2));
  const only = args.only?.split(','), languages = args.lang?.split(',') ?? ['en', 'es'];
  const rows = TABLE.filter(row => languages.includes(row.language) && (!only || only.some(part => row.id.includes(part))));
  const line = args.line === undefined ? PASS_LINE : Number(args.line);
  const results = await runRows(rows, { out: args.out ? path.resolve(args.out) : OUT, tolerance: args.tolerance === undefined ? TOLERANCE : Number(args.tolerance), line });
  for (const item of results) console.log(`${item.pass ? 'ok  ' : 'OVER'} ${item.id.padEnd(40)} ${String(item.percent).padStart(7)}%${item.staleFrame ? '  stale frame' : ''}${item.sizeMismatch ? '  size ' + item.sizeMismatch : ''}`);
  process.exit(results.every(item => item.pass) ? 0 : 1);
}
