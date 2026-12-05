import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser } from './chrome.mjs';
import { captureState } from './state-helpers.mjs';

// B21c: the notices base, every frame of board row 13 (13.1 to 13.21), at 1440x900 and 1024x768 in English and Spanish. The page
// talks to the GUI fixture; what each frame needs (the asks, a conflict, the host away, the stop-all record, the standing
// permissions, a failed read) is answered here. Chrome runs headless and every request stays on the fixture's origin. A system
// notification is never shown: the desktop host is a fake that records what it was asked to show.

const BLOG = 'project:blog:executor-shop', AGENT = 'project:shop:executor-shop', LEAD = 'env:web:overlord-web', OVERSEER = 'root:overseer';
const META = { requestId: 'visual', readAt: '2026-11-12T12:00:00.000Z', eventCursor: '1', sync: 'local' };
const envelope = (data, status = 200) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META }) } });
const failure = (status, code) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code, message: 'The fixture refused this read.' } }) } });
const keep = (response, payload) => ({ fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } });
const page0 = items => ({ items, total: items.length, nextCursor: null, issues: [] });
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const queue = items => ({ items, total: items.length, conversations: new Set(items.map(item => item.unitId)).size, byUnit: {}, recent: [] });

const version = (id, machine, minutes, text, extra = {}) => ({ id, kind: 'version', machine, at: ago(minutes), text, ...extra });
const conflict = (askId, extra) => ({ id: `ask:${askId}`, askId, kind: 'ask', shape: 'conflict', state: 'pending', unitId: OVERSEER, machine: 'DESKTOP', since: ago(1), position: 1, count: 1, behind: 0, source: 'sync', recommended: 'current', ...extra });
const SYNC = conflict('c0000000-0000-4000-8000-000000000001', { subjectKind: 'note', subject: { name: '', otherMachine: 'LAPTOP' },
  options: [version('current', 'DESKTOP', 40, 'Free shipping over 50 waits for the next version.'), version('copy', 'LAPTOP', 38, 'Free shipping over 60 starts in May.'), { id: 'both', kind: 'both', machine: 'LAPTOP' }] });
const LAYOUT = conflict('c0000000-0000-4000-8000-000000000002', { subjectKind: 'layout', subject: { name: '', otherMachine: 'LAPTOP' }, count: 3, behind: 2,
  options: [version('current', 'DESKTOP', 40, '', { layout: { moved: 3, added: 0 } }), version('copy', 'LAPTOP', 37, '', { layout: { moved: 2, added: 1 } })] });
const LAYOUT_BEHIND = [{ ...SYNC, askId: 'c0000000-0000-4000-8000-000000000003', id: 'ask:c3', position: 2, count: 3, behind: 0, since: ago(0.5) }, { ...SYNC, askId: 'c0000000-0000-4000-8000-000000000004', id: 'ask:c4', position: 3, count: 3, behind: 0, since: ago(0.4) }];
const DRAFT = conflict('c0000000-0000-4000-8000-000000000005', { source: 'draft', subjectKind: 'text', subject: { name: 'Launch post', otherMachine: 'LAPTOP' }, recommended: 'saved',
  options: [{ id: 'mine', kind: 'draft', machine: 'DESKTOP', at: ago(46), words: 640, text: 'Corner shop anniversary' }, { id: 'saved', kind: 'saved', machine: 'LAPTOP', at: ago(41), words: 655, text: 'Corner shop anniversary, final' },
    { id: 'both', kind: 'both', copyName: 'Launch post, draft' }] });
const QUESTIONS = {
  en: [
    ['Which rounding should the cart use?', 'Round each line, then add', 'Add, then round the total'],
    ['Which shipping rule goes first?', 'Free shipping', 'Flat rate'],
    ['Which folder holds the prices?', 'Catalog', 'Billing'],
    ['Title for the launch post', 'Opening day', 'Meet the shop'],
  ],
  es: [
    ['¿Qué redondeo debe usar el carrito?', 'Redondear cada línea y sumar', 'Sumar y redondear el total'],
    ['¿Qué regla de envío se aplica primero?', 'Envío gratuito', 'Tarifa fija'],
    ['¿Qué carpeta contiene los precios?', 'Catálogo', 'Facturación'],
    ['Título de la publicación de lanzamiento', 'Día de apertura', 'La nueva tienda'],
  ],
};
const choose = (unitId, minutes, question, language) => {
  const [title, ...labels] = QUESTIONS[language][question];
  return { id: 'ask:' + unitId + ':' + minutes, askId: 'd0000000-0000-4000-8000-00000000000' + minutes,
    kind: 'ask', shape: 'choose', state: 'pending', unitId, machine: 'DESKTOP', since: ago(minutes), position: 1, count: 1, behind: 0, title,
    purpose: language === 'es' ? 'El plan se redacta según la opción elegida.' : 'The plan is written for the one chosen.',
    options: labels.map((label, index) => ({ id: 'o' + (index + 1), label })) };
};
const ONE = language => queue([choose(AGENT, 2, 0, language)]);
const FOUR = language => queue([AGENT, LEAD, OVERSEER, BLOG].map((unit, index) => choose(unit, 5 - index, index, language)));
const AWAY = { self: 'DESKTOP', host: 'LAPTOP', away: { host: 'LAPTOP', since: ago(1) } };

// Stop all stops every session the fixture shows working: the agent was cut while a command ran, the Overseer during a reply, the
// rest at a safe point. The service then publishes, for each, the session stopped and the unit with its new state (adapters.mjs,
// stopOwnedSession); the fixture sends the same events on the app's live stream, so the rows and the cards change through them.
const cutFor = unitId => unitId === AGENT ? { kind: 'command', what: 'npm test -- cart' } : unitId === OVERSEER ? { kind: 'reply' } : { kind: 'safe' };
const STOP_RECORD = unitIds => ({ format: 'onem1nd-stop-all-v1', machine: 'DESKTOP', stoppedAt: ago(0), resumedAt: null, by: 'person',
  sessions: unitIds.map((unitId, index) => ({ sessionId: `s-${index}`, unitId, cut: cutFor(unitId), state: 'stopped' })) });
const RESUMED = record => ({ ...record, resumedAt: ago(0), resumed: record.sessions.map(item => ({ ...item, state: item.cut.kind === 'safe' ? 'resumed' : 'repeating' })) });
const grant = (id, unitId, command, minutes) => ({ unitId, machine: 'DESKTOP', grant: { id, action: 'process.run', pattern: { command, cwd: 'C:\\Users\\you\\Web\\shop' }, grantedAt: ago(minutes), grantedBy: 'root:master' } });
const GRANTS_ONE = [grant('g0000000-0000-4000-8000-000000000002', AGENT, 'npm run build', 30)];
const GRANTS_MANY = [grant('g0000000-0000-4000-8000-000000000001', AGENT, 'npm test -- cart', 40), ...GRANTS_ONE, grant('g0000000-0000-4000-8000-000000000003', AGENT, 'npm run lint', 900),
  grant('g0000000-0000-4000-8000-000000000004', LEAD, 'git status', 1000), grant('g0000000-0000-4000-8000-000000000005', OVERSEER, 'npm run preview', 2000)];

// The Map draws an agent in the project that holds it (canvas-model.mjs buildCanvasModel), and the fixture's service reads no group; the scene reads the one repository.
const SHOP = { id: 'cluster-shop', title: 'shop', parentId: null, deleted: false, revision: 'c1', members: [AGENT, LEAD], chatId: null, link: { kind: 'repository', projectId: 'shop' }, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' };
const WORKING = { kind: 'working', at: ago(2), client: 'codex' };
const FAILED = { kind: 'failed', at: ago(1), client: 'codex', detail: 'session_failed' };
const OPEN_OVERSEER = { open: OVERSEER, wait: '.ask-card[data-ask-shape="conflict"]' };
const SCENES = {
  'permissions-empty': { grants: [], settings: true, wait: '[data-standing-page] .settings-standing > p' },
  'conflict-file': { asks: queue([{ ...SYNC, subjectKind: 'file', subject: { name: 'README.md', otherMachine: 'LAPTOP' } }]), ...OPEN_OVERSEER, also: '[data-conflict="file"]' },
  'stop-all-race-empty': { live: WORKING, stopAll: true, finishedEarly: true, steps: ['bar-more', 'context-stop-all'], wait: '[data-sweep-list="0"] .sw-empty' },
  '13.1-rules': { network: AWAY, asks: queue([SYNC]), ...OPEN_OVERSEER },
  '13.2-banner-offline': { offline: true, wait: '[data-banner="offline"]' },
  '13.3-banner-stopped': { stopped: true, wait: '[data-service-banner="stopped"]' },
  '13.4-banner-host': { network: AWAY, wait: '[data-banner="host"]' },
  // A passing result with Undo: the agent renamed. Undo runs after the capture, so the next frames find it as it was.
  '13.5-toast-result': { open: AGENT, steps: ['panel-more', 'context-agent-rename', 'rename:Cart developer'], wait: '[data-map-toast] [data-action="map-undo"]', undo: 'rename' },
  '13.6-toast-error': { open: AGENT, failChat: true, wait: '[data-activity-count]' },
  '13.7-toast-stack': { open: AGENT, failChat: true, steps: ['panel-more', 'context-agent-rename', 'rename:Cart developer'], wait: '[data-activity-count]', also: '[data-map-toast] [data-action="map-undo"]', undo: 'rename' },
  '13.8-session-trouble': { open: AGENT, live: FAILED, wait: '[data-session-state="failed"]' },
  // The menu's Archive (board 4-11a, in place of Remove) takes the agent off the list and Undo brings it back, so no modal asks first: the result toast offers Undo (the rule of 13.1). The agent
  // removed has no session running, so nothing waits for a stop.
  '13.9-modal-remove': { open: BLOG, steps: ['panel-more', 'context-agent-archive'], wait: '[data-map-toast] [data-action="map-undo"]', undo: 'remove' },
  '13.10-conflict-sync': { asks: queue([SYNC]), ...OPEN_OVERSEER },
  '13.11-conflict-layout': { asks: queue([LAYOUT, ...LAYOUT_BEHIND]), ...OPEN_OVERSEER, also: '.ask-stack' },
  '13.12-conflict-draft': { asks: queue([DRAFT]), ...OPEN_OVERSEER },
  '13.13-stopall-menu': { live: WORKING, stopAll: true, steps: ['bar-more'], wait: '[data-action="context-stop-all"]' },
  '13.14-stopall-stopped': { live: WORKING, stopAll: true, steps: ['bar-more', 'context-stop-all', 'zoom-near'], wait: '[data-sweep="stopped"]', marks: 'stopped' },
  '13.15-stopall-resuming': { live: WORKING, stopAll: true, steps: ['bar-more', 'context-stop-all', 'resume-all'], wait: '[data-sweep="resuming"]' },
  '13.16-perms-one': { grants: GRANTS_ONE, settings: true, wait: '[data-standing-agent]' },
  '13.17-perms-many': { grants: GRANTS_MANY, settings: true, wait: '[data-standing-agent]' },
  '13.18-perms-taken': { grants: GRANTS_MANY, settings: true, steps: [`take-back:${GRANTS_ONE[0].grant.id}`], wait: '[data-settings-toast] [data-action="settings-undo"]', undo: 'grant' },
  '13.19-notify-one': { asks: ONE, host: true, behind: true, wait: '[data-conversation]', notice: 1 },
  '13.20-notify-many': { asks: FOUR, host: true, behind: true, wait: '[data-conversation]', also: '.ask-card[data-ask-shape="choose"]', notice: 4 },
  '13.21-bar-count': { asks: FOUR, host: true, wait: '[data-conversation]', badge: 4 },
};

const WORDS = {
  en: { offline: 'No internet connection since', stopped: 'The ONEM1ND service stopped on', restart: 'Restart', host: 'the device that hosts this M1ND', hostHere: 'Host here', keep: 'Keep', notNow: 'Not now',
    note: 'The note was changed on two devices', layout: 'The canvas was arranged on two devices', draft: 'Two versions of the text Launch post', menu: 'Stop', stoppedPanel: 'sessions stopped', resuming: 'Resuming',
    resumeAll: 'Resume all', resumed: 'sessions resumed', perms: 'What an agent may do without asking each time', takeBack: 'Take back', taken: 'Taken back: npm run build', many: '4 notices in ONEM1ND', cut: 'Cut while running npm test -- cart',
    renamed: 'Renamed to Cart developer', newName: 'has a new name.', archived: 'Archived', undo: 'Undo', asksAgain: 'asks again next time.', back: 'Agents', behind: 'more conflicts wait behind this one', stoppedAt: 'Stopped at' },
  es: { offline: 'Sin conexión a internet desde las', stopped: 'El servicio de ONEM1ND se detuvo en', restart: 'Reiniciar', host: 'el dispositivo que aloja este M1ND', hostHere: 'Alojar aquí', keep: 'Conservar', notNow: 'Ahora no',
    note: 'La nota se cambió en dos dispositivos', layout: 'El lienzo se ordenó en dos dispositivos', draft: 'Dos versiones del texto Launch post', menu: 'Detener', stoppedPanel: 'sesiones detenidas', resuming: 'Reanudando',
    resumeAll: 'Reanudar las', resumed: 'sesiones reanudadas', perms: 'Lo que un agente puede hacer sin preguntar cada vez', takeBack: 'Retirar', taken: 'Retirado: npm run build', many: '4 avisos en ONEM1ND', cut: 'Se cortó mientras ejecutaba npm test -- cart',
    renamed: 'Nombre cambiado a Cart developer', newName: 'tiene un nombre nuevo.', archived: 'Archivados', undo: 'Deshacer', asksAgain: 'vuelve a preguntar la próxima vez.', back: 'Agentes', behind: 'conflictos más detrás de este', stoppedAt: 'Detenida a las' },
};

async function settle(page, ms = 80) {
  await page.eval(async wait => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, wait));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, ms);
}

// A scene that fails while it opens closes its page; a page left open would slow the fixture for every frame after it.
async function openScene(browser, fixture, scene, options) {
  const track = [];
  try { return await openSceneRaw(browser, fixture, scene, { ...options, track }); }
  catch (error) { await Promise.all(track.map(page => page.close().catch(() => {}))); throw error; }
}

async function openSceneRaw(browser, fixture, scene, { language, width, height, track }) {
  if (typeof scene.asks === 'function') scene = { ...scene, asks: scene.asks(language) };
  const page = await browser.newPage();
  track?.push(page);
  await page.setViewport(width, height, { language });
  const init = ["try { for (const key of Object.keys(localStorage)) if (key.startsWith('hivem1nd:overseer:') || key.startsWith('hivem1nd:onboarding:')) localStorage.removeItem(key); } catch {}"];
  if (scene.offline) init.push("Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => false });");
  // The desktop host is a fake: it records each notification and the taskbar count, and shows nothing.
  if (scene.host) init.push("window.__notices = []; window.hivem1nd = { notify: n => { window.__notices.push(n); return true; }, setBadge: c => { window.__badge = c; return c; }, embeddedUpdate: async () => {}, embeddedEvent: () => {}, onEmbeddedStatus: () => () => {} };");
  if (scene.behind) init.push('document.hasFocus = () => false;');
  for (const source of init) await page.send('Page.addScriptToEvaluateOnNewDocument', { source });
  const failedRequests = [];
  page.on('Network.responseReceived', event => { if (event.response.status >= 400) failedRequests.push(`${event.response.status} ${new URL(event.response.url).pathname}`); });
  page.on('Network.loadingFailed', event => { if (!event.canceled) failedRequests.push(`failed ${event.errorText}`); });
  const state = { events: 0, grants: scene.grants ? [...scene.grants] : null, stop: { stoppedAt: null, resumedAt: null, sessions: [] } };
  // A unit stopped by Stop all and not resumed yet shows stopped, with the hour, as the service's view reports it (sessions.mjs).
  const stoppedNow = id => Boolean(state.stop.stoppedAt && !state.stop.resumedAt && state.stop.sessions.some(item => item.unitId === id));
  const patchUnit = unit => unit.role === 'master' || !scene.live ? unit : stoppedNow(unit.id) ? { ...unit, live: { kind: 'stopped', at: state.stop.stoppedAt, client: scene.live.client } }
    : { ...unit, live: unit.id === AGENT || scene.live.kind === 'working' ? scene.live : unit.live, ...(scene.live.kind === 'working' ? { status: 'working' } : {}) };
  const fixtureGet = async route => (await (await fetch(`${fixture.origin}/api/v1${route}`, { headers: fixture.headers })).json()).data;
  // What the service publishes for each session Stop all or Resume all touched: the session, then the unit with its state.
  const publishSweep = async record => {
    for (const item of record.sessions) {
      const unit = patchUnit(await fixtureGet(`/units/${encodeURIComponent(item.unitId)}`));
      await fixture.control.emit('session.changed', { session: { id: item.sessionId, unitId: item.unitId, state: stoppedNow(item.unitId) ? 'stopped' : 'registered', endedAt: stoppedNow(item.unitId) ? record.stoppedAt : null } });
      await fixture.control.emit('unit.changed', { unit });
    }
  };
  await page.route(() => true, async request => {
    const url = new URL(request.url);
    if (url.origin !== fixture.origin) return 'fail';
    const { pathname } = url;
    if (scene.stopped) {
      // Once the app opened, every new stream finds the service gone (the open one is dropped by the fixture).
      if (pathname === '/api/v1/events' && state.stopNow) return failure(503, 'service_unavailable');
      if (pathname === '/api/v1/viewer/recovery') return envelope({ origin: `${fixture.origin}/`, token: 'visual-recovery' });
      if (pathname === '/status') return { fulfill: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ state: 'stopped' }) } };
    }
    if (request.method === 'POST' && pathname === '/api/v1/stop-all') {
      const working = (await fixtureGet('/units?limit=200')).items.map(patchUnit).filter(unit => unit.live?.kind === 'working').map(unit => unit.id);
      state.stop = STOP_RECORD(scene.finishedEarly ? [] : working);
      setTimeout(() => publishSweep(state.stop).catch(() => {}), 60);
      return envelope(state.stop);
    }
    if (request.method === 'POST' && pathname === '/api/v1/stop-all/resume') { state.stop = RESUMED(state.stop); setTimeout(() => publishSweep(state.stop).catch(() => {}), 60); return envelope(state.stop); }
    if (request.method === 'DELETE' && /\/approval-grants\//.test(pathname)) { const id = pathname.split('/').at(-1); state.taken = state.grants.find(item => item.grant.id === id); state.grants = state.grants.filter(item => item.grant.id !== id); return envelope({ state: 'revoked', grantId: id }); }
    // Undo of Take back: the same permission comes back under a new id (approvals.mjs, restoreGrant).
    if (request.method === 'POST' && /\/approval-grants\/[^/]+\/restore$/.test(pathname)) {
      const back = { ...state.taken, grant: { ...state.taken.grant, id: 'g0000000-0000-4000-8000-0000000000aa' } };
      state.grants = [...state.grants, back];
      return envelope({ unitId: back.unitId, grantId: back.grant.id, restoredFrom: state.taken.grant.id, state: 'granted', revision: 'r' });
    }
    if (request.method !== 'GET') return 'continue';
    if (pathname === '/api/v1/stop-all') return envelope(state.stop);
    if (pathname === '/api/v1/asks') return envelope({ ...(scene.asks ?? queue([])), ...(scene.network ? { network: scene.network } : {}) });
    if (pathname === '/api/v1/ask-records') return envelope({ items: [], total: 0 });
    if (scene.failChat && /^\/api\/v1\/chats\/[^/]+\/messages$/.test(pathname)) return failure(500, 'internal_error');
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings' || pathname === '/api/v1/settings/permissions') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (pathname.endsWith('/settings') && payload.data.settings) payload.data.settings.language = language;
      if (pathname.endsWith('/permissions') && state.grants) payload.data = { ...payload.data, unitGrants: state.grants, agentPermissions: [] };
      return keep(response, payload);
    }
    const route = decodeURIComponent(pathname);
    // History and More show only on a conversation that has started (board change P13): a scene that opens a conversation opens a started one.
    const wantsLive = Boolean(scene.live) && ['/api/v1/view', '/api/v1/units', `/api/v1/units/${AGENT}`].includes(route);
    const wantsStarted = Boolean(scene.open) && ['/api/v1/view', '/api/v1/chats'].includes(route);
    const wantsGroups = ['/api/v1/view', '/api/v1/clusters'].includes(route);
    if (!wantsLive && !wantsStarted && !wantsGroups) return 'continue';
    const response = await fetch(request.url, { headers: request.headers });
    if (!response.ok) return 'continue';
    const payload = await response.json();
    const started = chat => ({ ...chat, started: true });
    if (route === '/api/v1/clusters') { payload.data.items = [SHOP]; payload.data.total = 1; payload.data.nextCursor = null; }
    else if (route === '/api/v1/view') { payload.data.groups = payload.data.clusters = [SHOP]; if (wantsLive) payload.data.units = (payload.data.units ?? []).map(patchUnit); if (wantsStarted) payload.data.chats = (payload.data.chats ?? []).map(started); }
    else if (route === '/api/v1/chats') payload.data.items = (payload.data.items ?? []).map(started);
    else if (route === '/api/v1/units') payload.data.items = (payload.data.items ?? []).map(patchUnit);
    else payload.data = patchUnit(payload.data);
    return keep(response, payload);
  });
  await page.navigate(fixture.desktopUrl);
  try { await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')), { timeout: 30000 }); }
  catch (error) { throw new Error(`${error.message}
page errors: ${JSON.stringify(page.errors)}
boot: ${await page.eval(() => (document.querySelector('.shell')?.dataset.boot ?? 'none') + ' ' + (document.querySelector('.opening-content')?.innerText ?? document.body.innerText).slice(0, 300)).catch(() => '')}
requests: ${JSON.stringify(failedRequests.slice(-6))}`); }
  await page.waitFor(() => Boolean(document.querySelector('[data-action="new-conversation"]')), { timeout: 30000 });
  const openConversation = async id => {
    await page.waitFor(target => Boolean(document.querySelector(`[data-conversation="${target}"]`)), { args: [id], timeout: 20000 });
    for (let attempt = 1; ; attempt++) {
      await page.click(`[data-conversation="${id}"]`);
      try { await page.waitFor(target => document.querySelector('[data-conversation-panel]') && document.querySelector(`[data-conversation="${target}"][aria-selected="true"], [data-conversation="${target}"][aria-current="true"], [data-conversation="${target}"].is-selected`), { args: [id], timeout: 8000 }); break; }
      catch (error) { if (attempt === 3) break; }
    }
  };
  if (scene.stopped) { state.stopNow = true; fixture.control.dropStreams(); }
  if (scene.open) await openConversation(scene.open);
  if (scene.settings) {
    // A menu closes on any scroll while the page still settles; it is opened again until its entry shows (three tries).
    for (let attempt = 1; ; attempt++) {
      await page.click('[data-action="bar-more"]');
      try { await page.waitFor(() => Boolean(document.querySelector('[data-action="context-settings"]')), { timeout: attempt < 3 ? 4000 : 15000 }); break; }
      catch (error) { if (attempt === 3) throw error; await settle(page, 300); }
    }
    await page.click('[data-action="context-settings"]');
    await page.waitFor(() => Boolean(document.querySelector('[data-action="settings-tab-agents"]')), { timeout: 20000 });
    await page.click('[data-action="settings-tab-agents"]');
    // The permissions always allowed are their own page, reached from Agents (board frames 13.16 to 13.18).
    await page.waitFor(() => Boolean(document.querySelector('[data-action="settings-open-permissions"]')), { timeout: 20000 });
    await page.click('[data-action="settings-open-permissions"]');
    if (scene.grants?.length === 0) await page.waitFor(() => Boolean(document.querySelector('[data-standing-page] .settings-standing > p')));
    else await page.waitFor(() => Boolean(document.querySelector('[data-standing-agent]')), { timeout: 20000 });
  }
  if (scene.stopAll) await page.waitFor(() => Boolean(document.querySelector('.o-row, [data-conversation]')), { timeout: 20000 });
  // A menu closes on any scroll, and a chat that has just opened still scrolls to its last message; when the entry a step
  // needs is not there, the menu it lives in is opened again (three tries at most).
  const selectorOf = step => step === 'panel-more' ? '[data-conversation-panel] [data-action="agent-more"], [data-action="agent-more"]' : step.startsWith('take-back:') ? `[data-action="settings-revoke-${step.slice(10)}"]` : `[data-action="${step}"]`;
  let opener = null;
  for (const step of scene.steps ?? []) {
    if (step.startsWith('conversation:')) { await openConversation(step.slice(13)); opener = null; continue; }
    if (step.startsWith('rename:')) {
      await page.waitFor(() => Boolean(document.querySelector('[data-alias-input]')), { timeout: 20000, message: 'the rename field' });
      await page.fill('[data-alias-input]', step.slice(7)); await page.press('Enter'); await page.mouseEvent('mouseMoved', 2, 2); await settle(page); opener = null; continue;
    }
    // The canvas comes near enough for each card to name its state.
    if (step === 'zoom-near') {
      for (let tries = 0; tries < 16 && await page.eval(() => document.querySelector('.canvas-world')?.dataset.detail !== 'near'); tries++) { await page.click('[data-action="zoom-in"]'); await settle(page, 300); }
      opener = null; continue;
    }
    const selector = selectorOf(step);
    for (let attempt = 1; ; attempt++) {
      try { await page.waitFor(target => Boolean(document.querySelector(target)), { args: [selector], timeout: opener && attempt < 3 ? 4000 : 20000, message: 'the step ' + selector }); break; }
      catch (error) { if (!opener || attempt === 3) throw error; await page.click(opener); await settle(page, 300); }
    }
    await page.eval(target => document.querySelector(target).scrollIntoView({ block: 'nearest' }), selector);
    await page.click(selector);
    await settle(page);
    opener = ['bar-more', 'panel-more'].includes(step) ? selector : null;
  }
  try {
    await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [scene.wait], timeout: 30000 });
    if (scene.finishedEarly) await page.waitFor(() => /\d{1,2}:\d{2}/.test(document.querySelector('[data-sweep-header] .o-cs')?.textContent ?? ''));
    if (scene.also) await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [scene.also], timeout: 10000 });
  } catch (error) {
    const shown = await page.eval(() => document.body.innerText.slice(0, 800)).catch(() => '');
    throw new Error(`${error.message}\nwaiting for ${scene.wait}\npage errors: ${JSON.stringify(page.errors)}\nshown: ${shown}`);
  }
  if (scene.wait.startsWith('.ask-card')) await page.eval(selector => document.querySelector(selector).scrollIntoView({ block: 'center' }), scene.wait);
  // The stop events reach the rows and the cards: each stopped one says so, with the hour.
  if (scene.marks) await page.waitFor(() => document.querySelectorAll('[data-live-mark="stopped"]').length >= 3 && [...document.querySelectorAll('.canvas-activity')].some(node => /\d/.test(node.textContent) && node.querySelector('[data-status="stopped"]')),
    { timeout: 20000, message: 'the stopped marks on the rows and the cards' }).catch(async error => {
    const shown = await page.eval(() => JSON.stringify({ rows: document.querySelectorAll('[data-live-mark="stopped"]').length, working: document.querySelectorAll('[data-live-mark="working"]').length,
      detail: document.querySelector('.canvas-world')?.dataset.detail, cards: [...document.querySelectorAll('.canvas-activity')].map(node => node.textContent + ':' + node.querySelector('[data-status]')?.dataset.status).slice(0, 6) })).catch(() => '');
    await page.screenshot(path.resolve('.work/pkg-F2-scratch/dev-tmp/stopped-marks.png'), page.viewport).catch(() => {});
    throw new Error(`${error.message} ${shown}`);
  });
  await settle(page, 120);
  return page;
}

// Nothing in a notice is cut, spills out of its box or overlaps a neighbour; banners sit under the bar and toasts bottom right, inside
// the window; nothing scrolls sideways.
const layoutProblems = page => page.eval(() => {
  const problems = [];
  const roots = [...document.querySelectorAll('.nb-banner, .nb-toast, .ask-card, .sw-panel, .sp-agent, dialog[open], .context-menu')];
  for (const root of roots) {
    if (root.closest('[hidden]')) continue;
    const box = root.getBoundingClientRect();
    if (!box.width) continue;
    if (box.left < -1 || box.right > innerWidth + 1 || box.bottom > innerHeight + 1 && !root.matches('.sp-agent, .ask-card')) problems.push(`${root.className} leaves the window`);
    for (const node of root.querySelectorAll('*')) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || node.closest('[hidden]') || node.closest('svg')) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > box.right + 1 || rect.left < box.left - 1) problems.push(`${node.tagName}.${node.className?.baseVal ?? node.className} spills out of ${root.className}`);
      const clips = style.textOverflow === 'ellipsis' || style.overflow === 'hidden' || style.overflowY === 'auto';
      if (!clips && node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0) problems.push(`${node.tagName}.${node.className} is cut: ${node.textContent.slice(0, 40)}`);
    }
    // What a scrolling list hides under its edge is not on screen: each button counts only where its list shows it.
    const shownBox = node => {
      let box = node.getBoundingClientRect(), { left, top, right, bottom } = box;
      for (let up = node.parentElement; up && up !== root.parentElement; up = up.parentElement) {
        if (!/(auto|scroll|hidden)/.test(getComputedStyle(up).overflowY)) continue;
        const clip = up.getBoundingClientRect();
        left = Math.max(left, clip.left); top = Math.max(top, clip.top); right = Math.min(right, clip.right); bottom = Math.min(bottom, clip.bottom);
      }
      return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    };
    const buttons = [...root.querySelectorAll('button')].filter(node => shownBox(node).width && shownBox(node).height && !node.closest('[hidden]'));
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      const a = shownBox(buttons[i]), b = shownBox(buttons[j]);
      if (buttons[i].contains(buttons[j]) || buttons[j].contains(buttons[i])) continue;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`buttons overlap: ${buttons[i].textContent} / ${buttons[j].textContent}`);
    }
  }
  const banner = document.querySelector('.nb-banner'), bar = document.querySelector('.bar'), work = document.querySelector('.workspace');
  if (banner && bar && banner.getBoundingClientRect().top < bar.getBoundingClientRect().bottom - 1) problems.push('the banner covers the bar');
  if (banner && work && work.getBoundingClientRect().top < banner.getBoundingClientRect().bottom - 1) problems.push('the banner covers the work area');
  const toasts = document.querySelector('.nb-toasts');
  // The toast area is one box as wide as its widest toast with the toasts pushed to its right edge (styles.css, .notice-area.nb-toasts): what must stay
  // inside the canvas and clear of the zoom is the toasts themselves, so the box is the union of the toasts drawn.
  const drawn = toasts ? [...toasts.querySelectorAll('.nb-toast')].map(node => node.getBoundingClientRect()).filter(rect => rect.width) : [];
  if (toasts && drawn.length) {
    const box = { left: Math.min(...drawn.map(r => r.left)), right: Math.max(...drawn.map(r => r.right)), top: Math.min(...drawn.map(r => r.top)), bottom: Math.max(...drawn.map(r => r.bottom)) };
    if (box.right < innerWidth * 0.6) problems.push('the toasts are not on the right');
    if (box.bottom > innerHeight) problems.push('the toasts leave the window');
    if (toasts.children.length > 3) problems.push('more than three toasts');
    const canvas = document.querySelector('[data-canvas-panel]')?.getBoundingClientRect();
    if (canvas?.width && box.left < canvas.left - 1) problems.push('the toasts leave the canvas');
    for (const control of document.querySelectorAll('[data-action="zoom-in"], [data-action="zoom-out"], [data-action="fit-map"]')) {
      const z = control.getBoundingClientRect();
      if (z.width && z.left < box.right && box.left < z.right && z.top < box.bottom && box.top < z.bottom) problems.push('the toasts cover the zoom');
    }
  }
  // Activity and the toasts share the bottom right; neither covers the other.
  const queue = document.querySelector('.queue-stack')?.getBoundingClientRect(), notes = drawn.length ? { left: Math.min(...drawn.map(r => r.left)), right: Math.max(...drawn.map(r => r.right)), top: Math.min(...drawn.map(r => r.top)), bottom: Math.max(...drawn.map(r => r.bottom)), height: 1 } : null;
  if (queue?.height && notes?.height && queue.left < notes.right && notes.left < queue.right && queue.top < notes.bottom - 1 && notes.top < queue.bottom - 1) problems.push('Activity covers the toasts');
  if (document.documentElement.scrollWidth > innerWidth) problems.push('the page scrolls sideways');
  return problems;
});

const seen = page => page.eval(() => [...document.querySelectorAll('.nb-banner, .nb-toast, .ask-card, .sw-panel, .sp-agent, .sp-lead, dialog[open], .context-menu')].map(node => node.textContent).join(' | '));

test('B21c the notices base, every frame of row 13, in English and Spanish at two sizes', { timeout: 3600000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-notices'); await mkdir(output, { recursive: true });
  // The first page of a fresh fixture warms its caches; no capture is taken from it.
  await (await openScene(browser, fixture, SCENES['13.4-banner-host'], { language: 'en', width: 1440, height: 900 })).close();
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    const words = WORDS[language];
    if (process.env.NOTICE_SIZES && !process.env.NOTICE_SIZES.split(',').includes(`${width}-${language}`)) continue;
    await t.test(`${width}x${height} ${language}`, async () => {
      const failed = [];
      for (const [name, scene] of Object.entries(SCENES)) {
        if (process.env.NOTICE_SCENES && !process.env.NOTICE_SCENES.split(',').some(key => name.startsWith(key))) continue;
        // Each frame is checked on its own; every failing frame is named at the end.
        let page = null;
        try {
          page = await openScene(browser, fixture, scene, { language, width, height });
          await page.screenshot(path.join(output, `${name}-${width}-${language}.png`), [width, height]);
          assert.deepEqual(await layoutProblems(page), [], `${name} ${width} ${language}`);
          const text = await seen(page);
          const has = (...parts) => { for (const part of parts) assert.ok(text.includes(part), `${name} ${language}: "${part}" in ${text.slice(0, 600)}`); };
          if (name === '13.20-notify-many') has(...QUESTIONS[language][2]);
          if (name === '13.1-rules') has(words.host, words.note);
          if (name === '13.2-banner-offline') has(words.offline);
          if (name === '13.3-banner-stopped') has(words.stopped, words.restart);
          if (name === '13.4-banner-host') has(words.host, words.hostHere);
          if (name === '13.5-toast-result' || name === '13.7-toast-stack') has(words.renamed, words.newName, words.undo);
          if (name === '13.9-modal-remove') { has(words.archived, words.undo); assert.equal(await page.eval(() => document.querySelectorAll('dialog[open]').length), 0, 'no modal'); }
          if (name === '13.7-toast-stack') assert.ok(await page.eval(() => document.querySelectorAll('.nb-toasts .nb-toast').length >= 2), 'a result and an error stacked');
          // Each toast is one row: its mark, its words, its action and its close, side by side.
          for (const row of await page.eval(() => [...document.querySelectorAll('.nb-toasts .nb-toast')].map(toast => { const kids = [...toast.querySelectorAll(':scope > .nb-tt, :scope > button')].map(node => node.getBoundingClientRect()); return kids.length < 2 ? true : kids.every(r => r.top < kids[0].bottom && kids[0].top < r.bottom); })))
            assert.ok(row, `${name}: a toast breaks into rows`);
          if (name.startsWith('13.10')) has(words.note, words.keep, words.notNow);
          if (name.startsWith('13.11')) { has(words.layout); assert.ok((await page.eval(() => document.querySelector('[data-ask-behind]')?.textContent ?? '')).includes(words.behind), 'the queue counts conflicts'); }
          if (name.startsWith('13.12')) has(words.draft);
          if (name === '13.13-stopall-menu') has(words.menu);
          if (name === '13.14-stopall-stopped') {
            has(words.stoppedPanel, words.resumeAll, words.cut);
            const marks = await page.eval(() => ({ rows: [...document.querySelectorAll('[data-conversation]')].filter(row => row.querySelector('[data-live-mark="stopped"]')).map(row => row.textContent),
              cards: [...document.querySelectorAll('.canvas-activity')].filter(node => node.querySelector('[data-status="stopped"]')).map(node => node.textContent) }));
            assert.ok(marks.rows.length >= 3 && marks.rows.every(row => row.includes(words.stoppedAt)), `rows: ${JSON.stringify(marks.rows)}`);
            assert.ok(marks.cards.length >= 1 && marks.cards.every(card => card.includes(words.stoppedAt)), `cards: ${JSON.stringify(marks.cards)}`);
          }
          if (name === '13.15-stopall-resuming') has(words.resuming, words.resumed);
          if (name === '13.16-perms-one' || name === '13.17-perms-many' || name === '13.18-perms-taken') {
            has(words.perms, words.takeBack);
            assert.equal(await page.eval(() => document.querySelector('[data-action="settings-back-agents"]')?.textContent.trim()), words.back);
            assert.equal(await page.eval(() => document.querySelector('[data-settings-tab="agents"]')?.getAttribute('aria-current')), 'location', 'Agents stays current in the Settings navigation');
          }
          if (name === '13.17-perms-many') assert.equal(await page.eval(() => document.querySelectorAll('[data-standing-agent]').length), 3);
          if (name === '13.18-perms-taken') has(words.taken, words.asksAgain, words.undo);
          if (scene.notice) {
            const notices = await page.eval(() => window.__notices ?? []);
            assert.equal(notices.length, 1, `${name}: one notification`);
            if (scene.notice === 4) assert.equal(notices[0].title, words.many); else assert.equal(notices[0].grouped, undefined);
          }
          if (scene.badge) assert.equal(await page.eval(() => window.__badge), scene.badge);
          const capture = (suffix, selector, clicks) => captureState(page, output, suffix, width, height, language, selector, { clicks });
          if (name === '13.10-conflict-sync') await capture('conflict-select-copy', '[data-option="copy"][aria-checked="true"]', ['[data-option="copy"]']);
          if (name === '13.12-conflict-draft') await capture('conflict-keep-both', '[data-option="both"][aria-checked="true"]', ['[data-option="both"]']);
          if (name === '13.14-stopall-stopped') await capture('resume-all-menu', '[data-action="context-resume-all"]', ['[data-action="close-sweep"]', '[data-action="bar-more"]']);
          if (!scene.host) assert.equal(await page.eval(() => window.__notices === undefined), true, 'no notification without the desktop host');
          // Undo after the capture: it works, and the next frames find the agent and the permissions as they were.
          if (scene.undo === 'grant') {
            const before = await page.eval(() => document.querySelectorAll('[data-permission]').length);
            await page.click('[data-action="settings-undo"]');
            await page.waitFor(count => document.querySelectorAll('[data-permission]').length === count + 1, { args: [before], timeout: 20000, message: 'Undo gave the permission back' });
          } else if (scene.undo) {
            await page.click('[data-action="map-undo"]');
            await page.waitFor(([id, gone]) => !document.querySelector('[data-action="map-undo"]') && !document.querySelector('[data-queue-state="running"]')
              && Boolean(document.querySelector(`[data-conversation="${id}"]`)) && !document.querySelector(`[data-conversation="${id}"]`).textContent.includes(gone), { args: [[scene.open, 'Cart developer']], timeout: 30000, message: 'Undo brought the agent back as it was' });
          }
          assert.deepEqual(page.errors, [], `${name} errors`);
        } catch (error) { if (process.env.NOTICE_TRACE) console.log(`FAILED ${name} ${width} ${language}: ${error.message.slice(0, 900)} ${Array.isArray(error.actual) ? JSON.stringify(error.actual) : ''}`); failed.push(`${name}: ${error.message.split('\n').slice(0, 4).join(' / ').slice(0, 700)}${Array.isArray(error.actual) ? ' ' + JSON.stringify(error.actual).slice(0, 700) : ''}`); }
        finally { await page?.close(); }
      }
      assert.deepEqual(failed, []);
    });
  }
});
