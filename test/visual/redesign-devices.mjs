import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { devicesView } from '../../engine/service/devices.mjs';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser } from './chrome.mjs';
import { desktopScene, pauseResponse } from './desktop-cover-helpers.mjs';

// B21e: devices and the phone, every frame of board row 15 (15.1 to 15.28). Desktop frames at 1440x900 and 1024x768, phone frames at
// 390x844, each in English and Spanish. The page talks to the GUI fixture; what each frame needs (the devices list built by the
// service's own devicesView, a join or phone ask with its code, the network entry of a computer that may join, agents on another
// computer, a phone's asks) is answered here on its way. Chrome runs headless; every request stays on the fixture's origins. No
// network port beyond loopback is opened and nothing is paired.

const META = { requestId: 'visual', eventCursor: '1', sync: 'local' };
const envelope = (data, status = 200) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: { ...META, readAt: new Date().toISOString() } }) } });
const keep = (response, payload) => ({ fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } });
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const ahead = minutes => new Date(Date.now() + minutes * 60000).toISOString();
const AGENT = 'project:shop:executor-shop', LEAD = 'env:web:overlord-web', OVERSEER = 'root:overseer', ADJUTANT = 'root:adjutant', EXECUTIVE = 'root:executive', BLOG = 'project:blog:executor-shop';

// ---- the devices, as the service lists them (engine/service/devices.mjs devicesView)
const beat = (id, answers = true, minutes = 0) => ({ id, answers, heartbeatAt: ago(minutes) });
const sessionsOn = (machine, count, state = 'running') => Array.from({ length: count }, (_, index) => ({ id: `${machine}-${state}-${index}`, machine, state }));
const IPHONE = { id: 'phone-iphone', name: 'iPhone', browser: 'Safari', pairedAt: ago(30), expiresAt: ahead(690), endedAt: null, connected: true };
const PIXEL = { id: 'phone-pixel', name: 'Pixel', browser: 'Chrome', pairedAt: ago(900), expiresAt: ago(145), endedAt: ago(145), connected: false };
const JOINED = { LAPTOP: ago(2 * 1440), OFFICE: ago(10 * 1440), STUDIO: ago(2 * 1440) };
function devices({ computers = ['DESKTOP'], phones = [], host = 'DESKTOP', offline = [], pairing = null } = {}) {
  const relan = { paired: true, machine: 'DESKTOP', hosting: host === 'DESKTOP', host, members: computers.filter(id => id !== 'DESKTOP' && !offline.includes(id)).map(machine => ({ machine, seenAt: ago(0) })) };
  const machines = computers.map(id => beat(id, !offline.includes(id), offline.includes(id) ? 60 : 0));
  const sessions = [...sessionsOn('DESKTOP', computers.length === 1 ? 1 : 3), ...sessionsOn('LAPTOP', 2), ...sessionsOn('STUDIO', 2, 'stopped')];
  const view = devicesView({ self: 'DESKTOP', machines, relan, phones, sessions, joined: JOINED, now: Date.now() });
  return { ...view, pairing: pairing ?? { open: false, until: null, addresses: [] }, requests: [], network: { paired: true, hosting: host === 'DESKTOP' } };
}
const TWO = () => devices({ computers: ['DESKTOP', 'LAPTOP'] });
const SOME = () => devices({ computers: ['DESKTOP', 'LAPTOP'], phones: [IPHONE] });
const MANY = () => devices({ computers: ['DESKTOP', 'LAPTOP', 'OFFICE', 'STUDIO'], phones: [IPHONE, PIXEL], offline: ['STUDIO'] });
const PAIRING = { open: true, until: ahead(10), addresses: ['http://10.0.0.8:4210/phone'] };

// ---- the asks
const queue = items => ({ items: items.map((item, index) => ({ position: 1, count: 1, behind: 0, ...item, id: item.id ?? `ask-${index}` })), total: items.length, conversations: new Set(items.map(item => item.unitId)).size, byUnit: {}, recent: [] });
const JOIN = { id: 'join:e1', kind: 'join', shape: 'join', state: 'pending', unitId: OVERSEER, machine: 'STUDIO', title: 'STUDIO', since: ago(1), expiresAt: ahead(9), enrollmentId: 'e1', verification: '482913', binding: 'b'.repeat(32) };
const PHONE_ASK = { id: 'phone:r1', kind: 'phone', shape: 'join', state: 'pending', unitId: OVERSEER, machine: null, device: 'iPhone', browser: 'Safari', title: 'iPhone', since: ago(1), expiresAt: ahead(9), phoneRequestId: 'r1', verification: '615204', binding: 'c'.repeat(32) };
const ENTRY_WAITING = { paired: false, machine: 'STUDIO', entry: { choice: 'join', joinable: [] }, join: { phase: 'waiting', target: { machine: 'DESKTOP', address: '10.0.0.8', port: 43120 }, verification: '482913', startedAt: ago(1), expiresAt: ahead(9), returning: false, error: null } };
const choose = (unitId, minutes, title, machine = 'DESKTOP') => ({ id: `ask:${unitId}:${minutes}`, askId: `d0000000-0000-4000-8000-0000000000${String(minutes).padStart(2, '0')}`, kind: 'ask', shape: 'choose', state: 'pending', unitId, machine, since: ago(minutes),
  title, purpose: 'The plan is written for the one chosen.', options: [{ id: 'o1', label: 'Round each line, then add' }, { id: 'o2', label: 'Add, then round the total' }] });
const PUSH = (unitId, minutes) => ({ id: `push:${unitId}:${minutes}`, kind: 'approval', approvalId: `push-${minutes}`, action: 'git.push', display: 'Run git push origin cart-total', unitId, machine: 'DESKTOP', since: ago(minutes), state: 'pending', desktopOnly: true, phone: false });
const PLAN = (unitId, minutes) => ({ id: `plan:${minutes}`, kind: 'plan', planId: `plan-${minutes}`, title: 'Plan: cart work', unitId, machine: 'DESKTOP', since: ago(minutes), state: 'pending', phone: false });
const WAIT_SOME = [PLAN(LEAD, 9), choose(AGENT, 4, 'Which rounding should the cart use?'), choose(ADJUTANT, 2, 'Read 4 folders', 'LAPTOP')];
const WAIT_MANY = [choose(LEAD, 20, 'Which rounding should the cart use?'), choose(OVERSEER, 15, 'Review task 6: release notes'), choose(EXECUTIVE, 12, 'Review task 2: rounding per line'), PLAN(LEAD, 9),
  choose(ADJUTANT, 6, 'Title for the launch post', 'LAPTOP'), choose(AGENT, 4, 'Run a command: npm run build'), PUSH(AGENT, 3), choose(BLOG, 2, 'Read 4 folders', 'LAPTOP'), { ...JOIN, since: ago(1) }];

// ---- agents on two computers
const ON_LAPTOP = [ADJUTANT, EXECUTIVE];
const MACHINES = (laptopAnswers = true) => [{ id: 'DESKTOP', state: 'running', version: '3.0.0', heartbeatAt: ago(0), answers: true, clients: [], issues: [] },
  { id: 'LAPTOP', state: laptopAnswers ? 'running' : 'stopped', version: '3.0.0', heartbeatAt: laptopAnswers ? ago(0) : ago(3), answers: laptopAnswers, clients: [], issues: [] }];
// ---- a room (B21d's model: a cluster with no folder or repository, two agents or more, and its chat): the fixture's group chat
// Cart release, with the web lead and the shop executor, becomes the room the phone lists as one row (board frames 15.18, 15.19).
const CART_CHAT = '0efb1be7-b006-476d-b0f6-4629d217ab82';
const ROOM = { id: CART_CHAT, chatId: CART_CHAT, title: 'Cart release', parentId: null, deleted: false, revision: 'rev-cart-room', members: [LEAD, AGENT], link: { kind: 'none' }, createdAt: ago(600), updatedAt: ago(600) };
const withRoom = items => [...(items ?? []).filter(item => item.id !== ROOM.id), ROOM];
// The Map draws an agent in the project that holds it (canvas-model.mjs buildCanvasModel) and the fixture's service reads no group: a frame with groups: true reads one repository.
const REPO = { id: 'cluster-shop', title: 'shop', parentId: null, deleted: false, revision: 'c1', members: [AGENT, ADJUTANT, EXECUTIVE], chatId: null, link: { kind: 'repository', projectId: 'shop' }, createdAt: ago(600), updatedAt: ago(600) };
const WORKING = { kind: 'working', at: ago(3), client: 'claude' };
const STOPPED = { kind: 'stopped', at: ago(1), client: 'codex', detail: 'stopped-by-person' };
const entryPhase = phase => ({ ...ENTRY_WAITING, join: { ...ENTRY_WAITING.join, phase } });
const firstOpen = { onboarding: true, steps: ['start-overseer'] };
const remoteHost = () => devices({ computers: ['DESKTOP', 'LAPTOP', 'OFFICE'], host: 'LAPTOP' });

const DESKTOP_SCENES = {
  's4-devices-list': { devices: () => devices({ computers: ['DESKTOP', 'LAPTOP', 'OFFICE', 'STUDIO', 'WORKSHOP', 'TRAVEL'],
    phones: [IPHONE, PIXEL], offline: ['LAPTOP', 'STUDIO'] }), settings: true, wait: '[data-devices="8"] [data-action="device-pair-again"]' },
  '15.1-b5-devices-few': { devices: () => devices(), settings: true, wait: '[data-devices="1"]' },
  '15.2-b5-add-device': { devices: TWO, settings: true, steps: ['add-device'], wait: '[data-add-menu]' },
  '15.3-b5-join-asking': { onboarding: true, entry: ENTRY_WAITING, steps: ['start-overseer'], wait: '[data-join-asking="DESKTOP"]' },
  '15.4-b5-join-host': { devices: TWO, asks: [JOIN], settings: true, wait: '.dv-page [data-join="e1"]' },
  '15.5-b5-phone-add': { devices: () => ({ ...TWO(), pairing: PAIRING }), settings: true, wait: '[data-pairing="open"]' },
  '15.6-b5-phone-ask': { devices: TWO, asks: [PHONE_ASK], settings: true, wait: '.dv-page [data-phone-request="r1"]' },
  '15.7-b5-devices-some': { devices: SOME, settings: true, wait: '[data-devices="3"]' },
  '15.8-b5-devices-many': { devices: MANY, settings: true, wait: '[data-devices="6"]' },
  '15.9-b5-host-take': { devices: () => devices({ computers: ['DESKTOP', 'LAPTOP'], phones: [IPHONE], host: 'LAPTOP' }), settings: true, wait: '[data-action="device-host-here"]' },
  '15.10-b5-host-taken': { devices: () => devices({ computers: ['DESKTOP', 'LAPTOP'], phones: [IPHONE], host: 'LAPTOP' }), after: SOME, settings: true, steps: ['device-host-here'], wait: '[data-map-toast]' },
  'host-undetected': { entry: { paired: true, machine: 'DESKTOP', entry: { unconfirmedHost: true } }, wait: '[data-action="become-host"]' },
  'phone-revoke-menu': { devices: SOME, settings: true, steps: ['more:phone-iphone'], wait: '[data-action="device-end"]' },
  'phone-revoke-confirm': { devices: SOME, settings: true, steps: ['more:phone-iphone', 'device-end'], wait: 'dialog[open][data-irreversible="true"]' },
  '15.11-b5-putout-menu': { devices: MANY, settings: true, steps: ['more:STUDIO'], wait: '[data-device-menu="STUDIO"]' },
  '15.12-b5-putout-confirm': { devices: MANY, settings: true, steps: ['more:STUDIO', 'device-put-out'], wait: 'dialog[open][data-irreversible="true"]' },
  '15.13-b5-parallel-map': { groups: true, laptop: true, open: OVERSEER, steps: ['zoom-near'], wait: '.canvas-machine' },
  // A running turn has no bubble on the desktop (board 4-14b: Stop is the field's Send button), so the working session on LAPTOP shows on its card; its header says where it runs.
  '15.14-b5-parallel-chat': { groups: true, laptop: true, live: { [ADJUTANT]: WORKING }, open: ADJUTANT, wait: '.canvas-mark[data-status="working"]' },
  '15.15-b5-parallel-away': { groups: true, laptop: true, away: true, live: { [ADJUTANT]: WORKING }, open: ADJUTANT, wait: '[data-session-state="away"]' },
  'add-computer-directions': { devices: TWO, settings: true, steps: ['add-device', 'add-device-computer'], wait: '[data-computer-hint]' },
  'device-rename-field': { devices: TWO, settings: true, steps: ['more:LAPTOP', 'device-rename'], wait: '[data-device-rename="LAPTOP"]' },
  'device-renamed': { devices: TWO, settings: true, steps: ['more:LAPTOP', 'device-rename', 'save-name'], wait: 'body:has([data-map-toast]):not(:has(dialog[open])) [data-device="LAPTOP"] .dv-name' },
  'computer-removed': { devices: MANY, settings: true, remove: 'STUDIO', steps: ['more:STUDIO', 'device-put-out', 'confirm-removal'], wait: 'body:has([data-map-toast]):not(:has(dialog[open])) [data-devices="5"]:not(:has([data-device="STUDIO"]))' },
  'phone-access-revoked': { devices: SOME, settings: true, remove: 'phone-iphone', steps: ['more:phone-iphone', 'device-end', 'confirm-removal'], wait: 'body:has([data-map-toast]):not(:has(dialog[open])) [data-device="phone-iphone"] [data-action="device-pair-again"]' },
  'device-self-menu': { devices: TWO, settings: true, steps: ['more:DESKTOP'], wait: '[data-device-menu="DESKTOP"] [data-action="device-rename"]' },
  'device-online-peer-menu': { devices: TWO, settings: true, steps: ['more:LAPTOP'], wait: '[data-device-menu="LAPTOP"] [data-action="device-host"][disabled]' },
  'device-remote-host-menu': { devices: remoteHost, settings: true, steps: ['more:LAPTOP'], wait: '[data-device-menu="LAPTOP"] [data-action="device-put-out"][disabled]' },
  'device-remote-member-menu': { devices: remoteHost, settings: true, steps: ['more:OFFICE'], wait: '[data-device-menu="OFFICE"] [data-action="device-put-out"][disabled]' },
  'device-expired-phone-menu': { devices: MANY, settings: true, steps: ['more:phone-pixel'], wait: '[data-device-menu="phone-pixel"] [data-action="device-rename"]' },
  'join-offer': { ...firstOpen, entry: { ...ENTRY_WAITING, join: null, entry: { choice: 'undecided', joinable: [{ machine: 'DESKTOP', address: '10.0.0.8' }] } }, wait: '[data-entry="offer"]' },
  'join-importing': { ...firstOpen, entry: entryPhase('importing'), wait: '[data-entry="importing"]' },
  'join-complete': { ...firstOpen, entry: entryPhase('importing'), steps: ['start-overseer', 'finish-import'], wait: '.shell:not(:has([data-onboarding-pick])) [data-conversation="env:web:overlord-web"]' },
  'join-declined': { ...firstOpen, entry: entryPhase('declined'), wait: '[data-entry-phase="declined"]' },
  'join-expired': { ...firstOpen, entry: entryPhase('expired'), wait: '[data-entry-phase="expired"]' },
  'join-cancelled': { ...firstOpen, entry: entryPhase('cancelled'), wait: '[data-entry-phase="cancelled"]' },
  'join-failed': { ...firstOpen, entry: entryPhase('failed'), wait: '[data-entry-phase="failed"]' },
  // G5: the import met a head it cannot verify and stopped; the engine's join stays importing with that error and the screen shows the failed state.
  'join-failed-head': { ...firstOpen, entry: { ...ENTRY_WAITING, join: { ...ENTRY_WAITING.join, phase: 'importing', error: { code: 'head_refused' } } }, wait: '[data-entry-phase="failed"]' },
};

const PHONE_SCENES = {
  '15.16-b5-ph-pair': { pair: true, wait: '[data-phone-pairing="waiting"] [data-verification]' },
  '15.17-b5-ph-list-few': { only: [OVERSEER, LEAD, AGENT], wait: '[data-phone-list] [data-conversation]' },
  // Some: eight rows as the frame draws seven, so no search; many: every agent of the fixture, with the search above the rows.
  '15.18-b5-ph-list-some': { only: [OVERSEER, LEAD, AGENT, ADJUTANT, BLOG], room: true, laptop: true, live: { [ADJUTANT]: WORKING, [BLOG]: STOPPED }, asks: WAIT_SOME.slice(1), wait: '[data-phone-list] [data-room-row]' },
  '15.19-b5-ph-list-many': { room: true, laptop: true, live: { [ADJUTANT]: WORKING }, asks: WAIT_MANY.slice(0, 4), wait: '[data-phone-list] [data-room-row]' },
  '15.20-b5-ph-chat': { open: OVERSEER, wait: '[data-phone-chat-header]' },
  '15.21-b5-ph-ask': { open: AGENT, reviewExamples: true, wait: '[data-phone-card="approval"]' },
  '15.22-b5-ph-ask-desktop': { open: AGENT, reviewExamples: true, asks: [PUSH(AGENT, 3)], wait: '[data-computer-required="push"]' },
  '15.23-b5-ph-waiting-none': { asks: [], waiting: true, wait: '[data-phone-waiting="0"]' },
  '15.24-b5-ph-waiting-some': { asks: WAIT_SOME, waiting: true, wait: '[data-phone-waiting="3"]' },
  '15.25-b5-ph-waiting-many': { asks: WAIT_MANY, waiting: true, wait: '[data-phone-waiting="9"]' },
  '15.26-b5-ph-stop': { live: { [AGENT]: WORKING }, open: AGENT, wait: '[data-session-state="working"] [data-action="session-stop"]' },
  '15.27-b5-ph-stopped': { live: { [AGENT]: STOPPED }, open: AGENT, wait: '[data-session-state="stopped"] [data-action="session-resume"]' },
  '15.28-b5-ph-offline': { offline: true, wait: '[data-banner="phone-offline"]' },
  'phone-pending-one': { asks: [choose(AGENT, 1, 'Cart')], waiting: true, wait: '[data-phone-waiting="1"] [data-action="phone-open-ask"]' },
  'phone-no-agents': { only: [], wait: '[data-phone-list] [data-conversation-rows="2"] [data-conversation="service:genesis"]' },
  // A search with no result says only "No matches." and draws no button (board 4-13a), so the frame waits for that line.
  'phone-search-empty': { room: true, search: 'zz-no-match-zz', wait: '[data-phone-list] .o-nomatch' },
  'phone-search-match': { room: true, search: 'Cart release', wait: '[data-conversation-rows="1"] [data-room-row]' },
  'phone-list-read-error': { listError: true, wait: '[data-phone-list] [data-action="retry-conversations"]' },
  'ph-chat-room': { room: true, openRoom: true, wait: `[data-chat="${CART_CHAT}"][data-members]` },
  'ph-chat-review': { open: AGENT, reviewExamples: true, reveal: true, wait: '[data-phone-card="review"] [data-task-status="review"]' },
  'ph-chat-review-awaiting-lead': { open: AGENT, reviewExamples: true, reveal: true, wait: '[data-phone-card="review"] [data-action="accept"]:disabled' }, // the card draws no reason line under a disabled Accept (board review card)
  'ph-chat-review-note': { open: AGENT, reviewExamples: true, reviewNote: true, reveal: true, wait: '[data-phone-card="review"] [data-action="send-back"]:enabled' },
  'ph-chat-review-send-back': { open: AGENT, reviewExamples: true, reviewNote: true, confirmReview: true, wait: 'dialog[open][data-irreversible="true"]' },
  'ph-chat-creation-required': { open: EXECUTIVE, noDirect: true, reveal: true, wait: '[data-phone-chat="required"]' },
  'ph-chat-plan-on-computer': { open: AGENT, asks: [PLAN(AGENT, 1)], reveal: true, wait: '[data-computer-required="plan"]' },
  'ph-chat-join-on-computer': { open: OVERSEER, asks: [JOIN], reveal: true, wait: '[data-computer-required="join"]' },
  'ph-chat-waiting': { open: AGENT, live: { [AGENT]: { kind: 'waiting', client: 'codex', at: ago(1) } }, reveal: true, wait: '[data-session-state="waiting"]' },
  'ph-chat-failed': { open: AGENT, live: { [AGENT]: { kind: 'failed', client: 'codex', at: ago(1) } }, reveal: true, wait: '[data-session-state="failed"]' },
  'ph-chat-signed-out': { open: AGENT, live: { [AGENT]: { kind: 'signedout', client: 'codex', at: ago(1) } }, reveal: true, wait: '[data-session-state="signedout"]' },
  'ph-chat-limit': { open: AGENT, reviewExamples: true, live: { [AGENT]: { kind: 'limit', client: 'codex', at: ago(1), resetAt: ahead(60) } }, reveal: true, wait: '[data-session-state="limit"]' },
  'ph-chat-limit-wait': { open: AGENT, reviewExamples: true, live: { [AGENT]: { kind: 'limit', client: 'codex', waitUntil: ahead(60), resetAt: ahead(60) } }, reveal: true, wait: '[data-session-state="limitwait"]' },
  'ph-chat-away': { laptop: true, away: true, open: ADJUTANT, live: { [ADJUTANT]: WORKING }, reveal: true, wait: '[data-session-state="away"]' },
};

// These gates precede the signed-in phone's navigation. Each uses its own response
// to the phone's pairing request, or its actual Cancel button.
const PHONE_GATES = {
  'pair-contacting': { pair: true, holdAsk: true, wait: '[data-phone-pairing="asking"] [role="status"]' },
  'pair-declined': { pair: true, answer: 'declined', wait: '[data-phone-pair-end="declined"]' },
  'pair-expired': { pair: true, deadline: true, wait: '[data-phone-pair-end="expired"]' },
  'pair-cancelled': { pair: true, cancel: true, wait: '[data-phone-pair-end="cancelled"]' },
  'pair-closed': { pair: true, closed: true, wait: '[data-phone-pair-end="closed"]' },
  'pair-unavailable': { pair: true, unavailable: true, wait: '[data-phone-pair-end="failed"]' },
  'phone-access-ended': { pair: true, endAccess: true, wait: '[data-phone-state="ended"]' },
};

const WORDS = {
  en: { hostMissing: 'No host detected', becomeHost: 'Host here', revoke: 'Revoke', confirmRevoke: 'Revoke iPhone?', title: 'Devices', devices: 'Devices', host: 'Host', me: 'This device', add: 'Add device', another: 'Computer', aPhone: 'Phone', join: 'asks to join this M1ND', code: 'Verification code',
    asking: 'Waiting for DESKTOP to let this device in', phoneAsk: 'A phone asks to connect', pairTitle: 'Add a phone', hostHere: 'Host here', taken: 'DESKTOP hosts this M1ND now', putOut: 'Remove',
    confirm: 'Remove STUDIO?', runsOn: 'runs on LAPTOP', workingOn: 'Working on LAPTOP', away: 'Runs on LAPTOP, which is off', continue: 'Continue on DESKTOP', chats: 'Chats', waiting: 'Pending',
    note: 'New conversations, rooms and the map are on the computer.', pair: 'Asking DESKTOP to let this phone in', nothing: 'Nothing waits on you.', asks: 'oldest first', onComputer: 'Answered on the computer',
    pushOnly: 'A push is answered on the computer', stop: 'Stop', resume: 'Resume', offline: 'No connection to DESKTOP since', notAnswering: 'LAPTOP off', room: 'Room, 2 agents' },
  es: { hostMissing: 'No se detecta la anfitriona', becomeHost: 'Alojar aquí', revoke: 'Revocar', confirmRevoke: '¿Revocar iPhone?', title: 'Dispositivos', devices: 'Dispositivos', host: 'Anfitriona', me: 'Este dispositivo', add: 'Agregar dispositivo', another: 'Computadora', aPhone: 'Teléfono', join: 'pide unirse a esta M1ND', code: 'Código de verificación',
    asking: 'Esperando que DESKTOP deje entrar a este dispositivo', phoneAsk: 'Un teléfono pide conectarse', pairTitle: 'Agregar un teléfono', hostHere: 'Alojar aquí', taken: 'DESKTOP aloja esta M1ND ahora', putOut: 'Quitar',
    confirm: '¿Quitar STUDIO?', runsOn: 'se ejecuta en LAPTOP', workingOn: 'Trabajando en LAPTOP', away: 'Corre en LAPTOP, que está apagada', continue: 'Continuar en DESKTOP', chats: 'Chats', waiting: 'Pendientes',
    note: 'Las conversaciones nuevas, las salas y el mapa están en la computadora.', pair: 'Pidiendo a DESKTOP que deje entrar a este teléfono', nothing: 'No hay nada pendiente de respuesta.', asks: 'la más antigua primero',
    onComputer: 'Se responde en la computadora', pushOnly: 'Un envío al repositorio se responde en la computadora', stop: 'Detener', resume: 'Reanudar', offline: 'Sin conexión con DESKTOP desde las', notAnswering: 'LAPTOP apagada', room: 'Sala, 2 agentes' },
};

async function settle(page, ms = 80) {
  await page.eval(async wait => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, wait));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, ms);
}

// The fixture's own answer to a read the frame changes on its way. A read that fails at the network (a reused keep-alive socket the
// fixture just closed) is asked again: when it was let through instead, the page got the fixture's answer unchanged, with its Overseer,
// and the first open of frame 15.3 never showed (the seat's "Timed out ... waiting for the first open"). DEVICE_FAULT=<path> makes the
// first read of that path fail once, to prove it.
async function upstream(request, state) {
  const path = new URL(request.url).pathname;
  for (let attempt = 1; ; attempt++) {
    try {
      if (process.env.DEVICE_FAULT === path && !state.faulted) { state.faulted = true; throw new TypeError('fetch failed: other side closed'); }
      return await fetch(request.url, { headers: request.headers });
    } catch (error) {
      if (attempt === 3 || error?.name !== 'TypeError') throw error;
      await new Promise(resolve => setTimeout(resolve, 50 * attempt));
    }
  }
}

// Every answer a frame needs, on its way from the fixture.
async function routeScene(page, fixture, scene, language, state) {
  const patchUnit = unit => {
    let next = unit;
    if (scene.laptop && ON_LAPTOP.includes(unit.id)) next = { ...next, machine: 'LAPTOP' };
    if (scene.laptop && unit.id === BLOG) next = { ...next, machine: 'LAPTOP' };
    if (scene.live?.[unit.id]) next = { ...next, live: scene.live[unit.id], ...(scene.live[unit.id].kind === 'working' ? { status: 'working' } : {}) };
    return next;
  };
  const keepUnit = unit => scene.only ? scene.only.includes(unit.id) || unit.role === 'master' : true;
  const onboardingUnit = unit => state.started ? ['master', 'overseer'].includes(unit.role) : unit.role === 'master';
  const answer = async request => {
    const url = new URL(request.url);
    if (url.origin !== fixture.origin && url.origin !== state.homeOrigin) return 'fail';
    const { pathname } = url;
    // DEVICE_SLOW=<path>:<ms>[,<path>:<ms>] holds the first read of each path for that long in the first open, as a loaded machine
    // can. Before the fix, /api/v1/asks:25000,/api/v1/settings/accounts:25000 kept the first open away past its 30 s.
    const slow = String(process.env.DEVICE_SLOW ?? '').split(',').map(item => item.split(':')).find(([path]) => path === pathname);
    state.slowed ??= new Set();
    if (scene.onboarding && slow && request.method === 'GET' && !state.slowed.has(pathname)) { state.slowed.add(pathname); await new Promise(resolve => setTimeout(resolve, Number(slow[1]) || 0)); }
    // Frame 15.16 holds the phone at its ask; every other phone frame is let in through the fixture's approved pairing (B21e).
    if (pathname === '/api/v1/auth/phone' && scene.pair) {
      const body = JSON.parse(request.body ?? '{}');
      if (scene.endAccess) {
        if (body.action !== 'poll') return 'continue';
        const response = await fetch(request.url, { method: 'POST', headers: request.headers, body: request.body });
        const payload = await response.json();
        if (payload.data?.state === 'approved') payload.data.expiresAt = new Date(Date.parse(payload.meta.readAt) + 2500).toISOString();
        return keep(response, payload);
      }
      if (body.action === 'ask') {
        if (scene.holdAsk) await state.captureGate;
        if (scene.closed) return { fulfill: { status: 409, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: 'pairing_closed' } }) } };
        if (scene.unavailable) return 'fail';
        return envelope({ id: 'r1', poll: 'p'.repeat(32), verification: '615204', expiresAt: scene.deadline ? ahead(0.01) : ahead(9), host: 'DESKTOP' }, 201);
      }
      if (body.action === 'poll' && scene.answer) return envelope({ state: scene.answer });
      return envelope({ state: 'pending', expiresAt: ahead(9) });
    }
    if (pathname === '/api/v1/devices') return envelope(state.devices);
    if (request.method === 'PATCH' && pathname === '/api/v1/devices/LAPTOP') {
      const { name } = JSON.parse(request.body);
      state.devices.items = state.devices.items.map(item => item.id === 'LAPTOP' ? { ...item, name } : item);
      return envelope(state.devices);
    }
    if (scene.remove && request.method === 'POST' && pathname === '/api/v1/devices/' + scene.remove + '/put-out') {
      state.devices = scene.remove === 'STUDIO' ? devices({ computers: ['DESKTOP', 'LAPTOP', 'OFFICE'], phones: [IPHONE, PIXEL] })
        : devices({ computers: ['DESKTOP', 'LAPTOP'], phones: [{ ...IPHONE, connected: false, endedAt: ago(0) }] });
      return envelope(state.devices);
    }
    if (request.method === 'POST' && pathname === '/api/v1/relan') { if (scene.after) state.devices = scene.after(); return envelope({ paired: true, machine: 'DESKTOP', hosting: true, host: 'DESKTOP', members: [], enrollments: [] }); }
    if (request.method === 'POST' && pathname === '/api/v1/devices/pairing') return envelope(state.devices.pairing);
    if (scene.offline && pathname === '/api/v1/events') return 'fail';
    if (request.method === 'POST' && pathname === '/api/v1/overseer') { state.started = true; return 'continue'; }
    if (request.method !== 'GET') return 'continue';
    if (scene.listError && pathname === '/api/v1/chats') return envelope(null, 503);
    if (scene.only?.length === 0 && ['/api/v1/groups', '/api/v1/clusters'].includes(pathname)) return envelope({ items: [], total: 0, nextCursor: null });
    if (scene.noDirect && ['/api/v1/view', '/api/v1/chats'].includes(pathname)) {
      const response = await upstream(request, state), payload = await response.json();
      const field = pathname.endsWith('/view') ? 'chats' : 'items';
      payload.data[field] = (payload.data[field] ?? []).filter(chat => chat.kind !== 'direct' || !chat.members.includes(scene.open));
      if (field === 'items') { payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
      return keep(response, payload);
    }
    if (pathname === '/api/v1/asks') {
      const response = await upstream(request, state), payload = await response.json();
      const asks = scene.asks ? queue(scene.asks) : payload.data;
      const entry = state.joined ? { ...ENTRY_WAITING, paired: true, join: { ...ENTRY_WAITING.join, phase: 'complete' } } : scene.entry;
      return keep(response, { ...payload, data: { ...asks, ...(entry ? { entry } : {}) } });
    }
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings') {
      const response = await upstream(request, state), payload = await response.json();
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (payload.data.settings) payload.data.settings.language = language;
      return keep(response, payload);
    }
    if (scene.onboarding && !state.joined && ['/api/v1/view', '/api/v1/layout', '/api/v1/units', '/api/v1/chats', '/api/v1/clusters', '/api/v1/groups'].includes(pathname)) {
      const response = await upstream(request, state);
      if (!response.ok) return 'continue';
      const payload = await response.json();
      const chats = items => state.started ? items.filter(chat => chat.kind === 'direct' && chat.members.includes('root:overseer')) : [];
      if (pathname.endsWith('/view')) { payload.data.units = (payload.data.units ?? []).filter(onboardingUnit); payload.data.chats = chats(payload.data.chats ?? []); payload.data.groups = payload.data.clusters = []; payload.data.layout = { ...payload.data.layout, nodes: {} }; }
      else if (pathname.endsWith('/layout')) payload.data.layout = { ...payload.data.layout, nodes: {} };
      else if (pathname.endsWith('/units')) { payload.data.items = (payload.data.items ?? []).filter(onboardingUnit); payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
      else if (pathname.endsWith('/chats')) { payload.data.items = chats(payload.data.items ?? []); payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
      else { payload.data.items = []; payload.data.total = 0; payload.data.nextCursor = null; }
      return keep(response, payload);
    }
    // Titles and reports are authored task data. Use Spanish sample records for the Spanish review frame.
    if (scene.reviewExamples && language === 'es' && pathname === '/api/v1/tasks') {
      const response = await upstream(request, state), payload = await response.json();
      const examples = {
        '029': ['Entrega para revisión', 'El líder aceptó la entrega.'],
        '030': ['Entrega pendiente de aprobación', 'A la espera del líder.'],
      };
      payload.data.items = payload.data.items.map(task => {
        const example = examples[String(task.number).padStart(3, '0')];
        return example ? { ...task, title: example[0], report: task.report.replace(/^[^\r\n]*/, example[1]) } : task;
      });
      return keep(response, payload);
    }
    const unitPath = /^\/api\/v1\/units\/([^/]+)$/.exec(pathname);
    if (scene.groups && (pathname === '/api/v1/clusters' || pathname === '/api/v1/groups')) return envelope({ items: [REPO], total: 1, nextCursor: null, issues: [] });
    if (scene.room && (pathname === '/api/v1/clusters' || pathname === '/api/v1/groups')) {
      const response = await upstream(request, state);
      if (!response.ok) return 'continue';
      const payload = await response.json();
      payload.data.items = withRoom(payload.data.items); payload.data.total = payload.data.items.length; payload.data.nextCursor = null;
      return keep(response, payload);
    }
    if (scene.only && pathname === '/api/v1/chats') {
      const response = await upstream(request, state), payload = await response.json();
      payload.data.items = (payload.data.items ?? []).filter(chat => (chat.members ?? []).every(id => id === 'root:master' || scene.only.includes(id)));
      payload.data.total = payload.data.items.length;
      return keep(response, payload);
    }
    if (!['/api/v1/view', '/api/v1/units'].includes(pathname) && !unitPath) return 'continue';
    const response = await upstream(request, state);
    if (!response.ok) return 'continue';
    const payload = await response.json();
    if (pathname === '/api/v1/view') {
      payload.data.units = (payload.data.units ?? []).filter(keepUnit).map(patchUnit);
      if (scene.only?.length === 0) payload.data.groups = payload.data.clusters = [];
      if (scene.groups) payload.data.groups = payload.data.clusters = [REPO];
      if (scene.laptop) payload.data.machines = MACHINES(!scene.away);
      if (scene.only) payload.data.chats = (payload.data.chats ?? []).filter(chat => (chat.members ?? []).every(id => id === 'root:master' || scene.only.includes(id)));
      if (scene.room) payload.data.groups = payload.data.clusters = withRoom(payload.data.clusters ?? payload.data.groups);
    } else if (pathname === '/api/v1/units') { payload.data.items = (payload.data.items ?? []).filter(keepUnit).map(patchUnit); payload.data.total = payload.data.items.length; }
    else payload.data = patchUnit(payload.data);
    return keep(response, payload);
  };
  // A read that still fails is failed for the page too, never let through unchanged, and named when the frame fails.
  await page.route(() => true, async request => {
    try { return await answer(request); }
    catch (error) { (state.routeErrors ??= []).push(`${new URL(request.url).pathname}: ${error.message}`); return 'fail'; }
  });
}

// Every API read the page makes, in order, with what came back: the status, or the network error. A frame that does not reach its
// state prints them, so a read that failed, came back late or came back changed is named instead of guessed.
function recordReads(page, state) {
  const open = new Map();
  state.reads = [];
  page.on('Network.requestWillBeSent', event => {
    const url = new URL(event.request.url);
    if (!url.pathname.startsWith('/api/')) return;
    const entry = { at: Math.round(event.timestamp * 1000), method: event.request.method, path: url.pathname, result: 'pending' };
    open.set(event.requestId, entry); state.reads.push(entry);
  });
  const end = (event, result) => { const entry = open.get(event.requestId); if (entry) { entry.result = result; entry.took = Math.round(event.timestamp * 1000) - entry.at; } };
  page.on('Network.responseReceived', event => end(event, String(event.response.status)));
  page.on('Network.loadingFailed', event => end(event, event.canceled ? 'canceled' : event.errorText));
}
// Each read: its path, what came back (or "pending"), when it was asked from the first read, and how long its answer took.
const readsText = state => {
  const reads = state?.reads ?? [], first = reads[0]?.at ?? 0;
  return reads.map(read => `${read.method === 'GET' ? '' : `${read.method} `}${read.path.replace('/api/v1', '')} ${read.result} at +${read.at - first}ms${read.took != null ? ` in ${read.took}ms` : ''}`).join(', ');
};

// A frame that fails while it opens closes its page; a page left open slows the fixture for every frame after it.
async function openDesktop(browser, fixture, scene, options) {
  const track = [];
  try { return await openDesktopRaw(browser, fixture, scene, { ...options, track }); }
  catch (error) { await Promise.all(track.map(page => page.close().catch(() => {}))); throw error; }
}
async function openPhone(browser, fixture, scene, options) {
  const track = [];
  try { return await openPhoneRaw(browser, fixture, scene, { ...options, track }); }
  catch (error) { await Promise.all(track.map(page => page.close().catch(() => {}))); throw error; }
}

async function openDesktopRaw(browser, fixture, scene, { language, width, height, track }) {
  const page = await browser.newPage();
  track?.push(page);
  const state = { devices: scene.devices?.() ?? devices(), started: false, homeOrigin: null };
  recordReads(page, state);
  await page.setViewport(width, height, { language });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { for (const key of Object.keys(localStorage)) if (key.startsWith('hivem1nd:overseer:')|| key.startsWith('hivem1nd:onboarding:')) localStorage.removeItem(key); } catch {}" });
  await routeScene(page, fixture, scene, language, state);
  await page.navigate(fixture.desktopUrl);
  await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')), { timeout: 30000, message: 'the shell to finish reading' });
  if (!scene.onboarding) await page.waitFor(() => Boolean(document.querySelector('[data-action="new-conversation"]')), { timeout: 30000 });
  if (scene.onboarding) {
    try { await page.waitFor(() => Boolean(document.querySelector('[data-onboarding-pick] [data-action="start-overseer"]')), { timeout: 30000, message: 'the first open' }); }
    catch (error) {
      const shown = await page.eval(() => JSON.stringify({ boot: document.querySelector('.shell')?.dataset.boot, mode: document.documentElement.dataset.mode, onboarding: Boolean(document.querySelector('[data-onboarding]')),
        pick: Boolean(document.querySelector('[data-onboarding-pick]')), held: Boolean(document.querySelector('[data-onboarding-held]')), startError: Boolean(document.querySelector('[data-start-error]')),
        selected: document.querySelector('[aria-current="true"], [aria-selected="true"]')?.outerHTML?.slice(0, 200) ?? null, text: document.body.innerText.slice(0, 900) })).catch(() => '');
      throw new Error(`${error.message}\nreads: ${readsText(state)}\nreads failed: ${JSON.stringify(state.routeErrors ?? [])}\npage errors: ${JSON.stringify(page.errors)}\nshown: ${shown}`);
    }
  }
  if (scene.open) {
    await page.waitFor(target => Boolean(document.querySelector(`[data-conversation="${target}"]`)), { args: [scene.open], timeout: 20000 });
    await page.click(`[data-conversation="${scene.open}"]`);
    await page.waitFor(() => Boolean(document.querySelector('[data-conversation-panel]')), { timeout: 20000 });
  }
  if (scene.settings) {
    for (let attempt = 1; ; attempt++) {
      await page.click('[data-action="bar-more"]');
      try { await page.waitFor(() => Boolean(document.querySelector('[data-action="context-settings"]')), { timeout: attempt < 3 ? 4000 : 15000 }); break; }
      catch (error) { if (attempt === 3) throw error; await settle(page, 300); }
    }
    assert.equal(await page.eval(() => document.querySelector('[data-action="context-phone"]').textContent), language === 'es' ? 'Emparejar' : 'Pair');
    await page.click('[data-action="context-settings"]');
    await page.waitFor(() => Boolean(document.querySelector('[data-settings-tab="devices"]')), { timeout: 20000 });
    await page.click('[data-settings-tab="devices"]');
    await page.waitFor(() => Boolean(document.querySelector('[data-devices-page]')), { timeout: 20000, message: 'the devices page' });
  }
  for (const step of scene.steps ?? []) {
    if (step === 'save-name') {
      await page.fill('[data-device-rename="LAPTOP"]', 'Atlas');
      await page.press('Enter');
      await page.waitFor(() => document.querySelector('[data-device="LAPTOP"] .dv-name')?.textContent === 'Atlas');
      continue;
    }
    if (step === 'confirm-removal') {
      const button = 'dialog[open][data-irreversible="true"] button.primary';
      await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [button] });
      await page.click(button);
      continue;
    }
    if (step === 'finish-import') {
      await page.waitFor(() => Boolean(document.querySelector('[data-entry="importing"]')));
      state.joined = true;
      continue;
    }
    // The canvas comes near enough for each card to name its state and where it runs.
    if (step === 'zoom-near') {
      for (let tries = 0; tries < 16 && await page.eval(() => document.querySelector('.canvas-world')?.dataset.detail !== 'near'); tries++) { await page.click('[data-action="zoom-in"]'); await settle(page, 300); }
      continue;
    }
    const selector = step.startsWith('more:') ? `[data-device-more="${step.slice(5)}"]` : `[data-action="${step}"]`;
    await page.waitFor(target => Boolean(document.querySelector(target)), { args: [selector], timeout: 20000, message: `the step ${selector}` });
    await page.eval(target => document.querySelector(target).scrollIntoView({ block: 'nearest' }), selector);
    await page.click(selector);
    await settle(page);
  }
  await waitScene(page, scene, state);
  return page;
}

async function openPhoneRaw(browser, fixture, scene, { language, track }) {
  const page = await browser.newPage();
  track?.push(page);
  await page.setViewport(390, 844, { language, mobile: true });
  if (scene.offline) await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "Object.defineProperty(Navigator.prototype, 'onLine', { configurable: true, get: () => false });" });
  const home = new URL(fixture.phoneUrl);
  const state = { devices: devices(), started: false, homeOrigin: home.origin };
  if (scene.holdAsk) state.captureGate = new Promise(resolve => { scene.release = resolve; });
  recordReads(page, state);
  await routeScene(page, { ...fixture, origin: home.origin }, scene, language, state);
  // The phone opens the address Add a phone shows, or the paired link with its access.
  await page.navigate(scene.pair ? `${home.origin}/phone` : fixture.phoneUrl);
  if (scene.cancel) {
    await page.waitFor(() => Boolean(document.querySelector('[data-phone-pairing="waiting"]')));
    await page.click('[data-action="phone-pair-cancel"]');
  }
  if (!scene.pair) {
    await page.waitFor(() => Boolean(document.querySelector('.shell[data-layout="phone"]')), { timeout: 30000, message: 'the phone shell' });
    if (scene.waiting) { await page.click('[data-action="phone-waiting"]'); await settle(page); }
    if (scene.search) {
      await page.waitFor(() => Boolean(document.querySelector('[data-conversation-search]')));
      await page.fill('[data-conversation-search]', scene.search);
    }
    if (scene.openRoom) {
      await page.waitFor(id => Boolean(document.querySelector(`[data-room-row="${id}"]`)), { args: [CART_CHAT] });
      await page.click(`[data-room-row="${CART_CHAT}"]`);
    }
    if (scene.open) {
      await page.waitFor(target => Boolean(document.querySelector(`[data-conversation="${target}"]`)), { args: [scene.open], timeout: 20000 });
      await page.click(`[data-conversation="${scene.open}"]`);
      await page.waitFor(() => Boolean(document.querySelector('[data-phone-chat-header]')), { timeout: 20000 });
    }
    if (scene.reviewNote) {
      const card = '[data-phone-card="review"] [data-reviewable="true"]';
      await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [card + ' [data-note]'] });
      await page.fill(card + ' [data-note]', language === 'es' ? 'Revisar el total.' : 'Check the total.');
      if (scene.confirmReview) await page.click(card + ' [data-action="send-back"]:enabled');
    }
  }
  await waitScene(page, scene, state);
  if (scene.reveal) {
    await page.eval(target => document.querySelector(target).scrollIntoView({ block: 'center' }), scene.wait);
    await page.waitFor(target => {
      const rect = document.querySelector(target)?.getBoundingClientRect();
      return rect && rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight;
    }, { args: [scene.wait] });
  }
  return page;
}

// A frame that does not reach its state names the reads that failed on their way, as the first open of 15.3 does (the 15.15
// timeout of the second correction could not say whether a read had failed).
async function waitScene(page, scene, state) {
  try { await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [scene.wait], timeout: 30000 }); }
  catch (error) {
    const shown = await page.eval(() => document.body.innerText.slice(0, 900)).catch(() => '');
    throw new Error(`${error.message}\nwaiting for ${scene.wait}\nreads: ${readsText(state)}\nreads failed: ${JSON.stringify(state?.routeErrors ?? [])}\npage errors: ${JSON.stringify(page.errors)}\nshown: ${shown}`);
  }
  await settle(page, 150);
}

// Nothing is cut, spills out of its box or overlaps a neighbour; nothing scrolls sideways.
const layoutProblems = page => page.eval(() => {
  const problems = [];
  const roots = [...document.querySelectorAll('.dv-page, .dv-menu, .dv-add-menu, .ask-card, dialog[open], .ss-state, .ph-head, .ph-body, .ph-dock, .ph-gate, .canvas-machine, [data-conversation]')];
  for (const root of roots) {
    if (root.closest('[hidden]')) continue;
    const box = root.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    // A card's machine tag lives on the canvas, which clips what lies beyond its edge.
    if (root.matches('.canvas-machine') && (box.right < 0 || box.left > innerWidth || !root.closest('.canvas-world'))) continue;
    if (!root.matches('.canvas-machine') && (box.left < -1 || box.right > innerWidth + 1)) problems.push(`${root.className} leaves the window`);
    for (const node of root.querySelectorAll('*')) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || node.closest('[hidden]') || node.closest('svg') || style.visibility === 'hidden') continue;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > box.right + 1 || rect.left < box.left - 1) problems.push(`${node.tagName}.${node.className?.baseVal ?? node.className} spills out of ${root.className}`);
      const clips = style.textOverflow === 'ellipsis' || style.overflow === 'hidden' || style.overflowY === 'auto' || style.overflowX === 'hidden';
      if (!clips && node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0 && node.tagName !== 'INPUT') problems.push(`${node.tagName}.${node.className} is cut: ${node.textContent.slice(0, 40)}`);
    }
    const buttons = [...root.querySelectorAll('button')].filter(node => { const r = node.getBoundingClientRect(); return r.width && r.height && !node.closest('[hidden]'); });
    // A menu floats over the rows under it: only buttons of the same layer may not overlap.
    const layer = node => node.closest('.dv-menu, .dv-add-menu, dialog') ?? null;
    // The composer sits outside the scrolling transcript. Only the visible part of a card can cover it.
    const boundsAgainst = (button, other) => {
      const rect = button.getBoundingClientRect();
      const transcript = button.closest('.ph-chat .transcript');
      if (!transcript || transcript.contains(other) || getComputedStyle(transcript).overflowY === 'visible') return rect;
      const clip = transcript.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: Math.max(rect.top, clip.top), bottom: Math.min(rect.bottom, clip.bottom) };
    };
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      if (buttons[i].contains(buttons[j]) || buttons[j].contains(buttons[i]) || layer(buttons[i]) !== layer(buttons[j])) continue;
      const a = boundsAgainst(buttons[i], buttons[j]), b = boundsAgainst(buttons[j], buttons[i]);
      if (a.bottom <= a.top || b.bottom <= b.top) continue;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`buttons overlap: ${buttons[i].textContent.trim()} / ${buttons[j].textContent.trim()}`);
    }
  }
  // The devices list keeps one state column, whatever action a row holds (board frame b5-host-take), and no name is cut short.
  for (const list of document.querySelectorAll('.dv-list')) {
    const lefts = [...list.querySelectorAll(':scope > .dv-row > .dv-state')].map(node => Math.round(node.getBoundingClientRect().left));
    if (lefts.length && Math.max(...lefts) - Math.min(...lefts) > 1) problems.push(`the state column moves between rows: ${lefts.join(', ')}`);
    for (const node of list.querySelectorAll('.dv-name')) if (node.scrollWidth > node.clientWidth + 1) problems.push(`the name ${node.textContent} is cut`);
  }
  // The message box's placeholder fits on its line.
  for (const field of document.querySelectorAll('[data-composer]')) {
    const text = field.getAttribute('placeholder'), style = getComputedStyle(field);
    if (!text || !field.clientWidth) continue;
    const pen = document.createElement('canvas').getContext('2d');
    pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const room = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    if (pen.measureText(text).width > room + 1) problems.push(`the message box's placeholder is cut: ${text}`);
  }
  if (document.documentElement.scrollWidth > innerWidth) problems.push('the page scrolls sideways');
  return [...new Set(problems)];
});

const seen = page => page.eval(() => document.body.innerText);
// A failed frame keeps its whole report: the reads and what failed come before what the page showed, which alone is cut short.
const failure = error => error.message.split('\n').map(line => line.startsWith('shown: ') ? line.slice(0, 700) : line).join(' / ');

// The phone list as board frames b5-ph-list-few, -some and -many draw it: the avatars 16 px in from the edge; the search only with
// many rows, as wide as the rows' column with the same inset on both sides and clear of the header's bottom line; a room is one row
// that says "Room, N agents", with no chevron and no agents under it.
async function phoneListProblems(page, name, words) {
  const shape = await page.eval(() => {
    const box = node => { const rect = node?.getBoundingClientRect(); return rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom } : null; };
    const room = document.querySelector('.ph-list [data-room-row]');
    return { width: innerWidth, head: box(document.querySelector('.ph-head')), search: box(document.querySelector('.ph-list .o-search')), avatar: box(document.querySelector('.ph-list .o-row .o-av')),
      room: room ? { text: room.innerText, chevrons: room.querySelectorAll('.o-room-toggle').length } : null, members: document.querySelectorAll('.ph-list [data-room-member-row]').length,
      heights: [...document.querySelectorAll('.ph-list .o-row')].map(node => Math.round(node.getBoundingClientRect().height)) };
  });
  const problems = [];
  // The rows keep the frame's height, 60 px, and the list scrolls when they do not fit.
  if (shape.heights.some(height => height < 59)) problems.push(`rows squeezed to ${shape.heights.join(', ')} px`);
  if (Math.abs(shape.avatar.left - 16) > 1) problems.push(`the avatars start at ${shape.avatar.left}px, not 16px`);
  if (name.includes('list-many')) {
    if (!shape.search) problems.push('no search with many rows');
    else {
      if (Math.abs(shape.search.left - shape.avatar.left) > 1) problems.push(`the search starts at ${shape.search.left}px, the avatars at ${shape.avatar.left}px`);
      if (Math.abs((shape.width - shape.search.right) - shape.search.left) > 1) problems.push(`the search is not inset alike on both sides: ${shape.search.left} / ${shape.width - shape.search.right}`);
      if (shape.search.top < shape.head.bottom + 8) problems.push(`the search touches the header line: ${shape.search.top} under ${shape.head.bottom}`);
    }
  } else if (shape.search) problems.push('a search with few rows');
  if (name.includes('list-some') || name.includes('list-many')) {
    if (!shape.room) problems.push('no room row');
    else {
      if (!shape.room.text.includes(words.room)) problems.push(`the room row says "${shape.room.text}"`);
      if (shape.room.chevrons) problems.push('a chevron on the room row');
    }
    if (shape.members) problems.push(`${shape.members} agent rows under the room`);
  }
  return problems;
}

function checkWords(name, text, words) {
  const has = (...parts) => { for (const part of parts) assert.ok(text.includes(part), `${name}: "${part}" in ${text.slice(0, 700)}`); };
  if (name.includes('devices-') || name.includes('add-device')) has(words.title, words.devices, words.host, words.me);
  if (name.includes('add-device')) has(words.another, words.aPhone);
  if (name.includes('join-asking')) has(words.asking, words.code);
  if (name.includes('join-host')) has(`STUDIO ${words.join}`, words.code);
  if (name.includes('phone-add')) has(words.pairTitle, 'http://10.0.0.8:4210/phone');
  if (name.includes('phone-ask')) has(words.phoneAsk, words.code);
  if (name.endsWith('host-take')) has(words.hostHere);
  if (name.includes('host-taken')) has(words.taken);
  if (name === 'host-undetected') has(words.hostMissing, words.becomeHost);
  if (name === 'phone-revoke-menu') has(words.revoke);
  if (name === 'phone-revoke-confirm') has(words.confirmRevoke);
  if (name.includes('putout-menu')) has(words.putOut);
  if (name.includes('putout-confirm')) has(words.confirm);
  if (name.includes('parallel-chat')) has(words.runsOn);
  // The away line is the plain one of board 11-3a ("Runs on LAPTOP, which is off") with Continue here; the 2-line title of 15.15 is gone.
  if (name.includes('parallel-away')) has(words.away, words.continue, words.notAnswering);
  if (name.includes('ph-pair')) has(words.pair, words.code);
  if (name.includes('ph-list')) has(words.chats, words.note);
  if (name.includes('ph-waiting-none')) has(words.nothing);
  if (name.includes('ph-waiting-some') || name.includes('ph-waiting-many')) has(words.asks, words.onComputer);
  if (name === '15.21-b5-ph-ask' && words === WORDS.es) has('Aceptar cierra la tarea.', 'El líder aceptó la entrega.', 'A la espera del líder.');
  if (name.includes('ph-ask-desktop')) has(words.pushOnly);
  if (name.endsWith('ph-stop')) has(words.stop);
  if (name.includes('ph-stopped')) has(words.resume);
  if (name.includes('ph-offline')) has(words.offline);
}

test('B21e devices and the phone, every frame of row 15, in English and Spanish', { timeout: 3600000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-devices'); await mkdir(output, { recursive: true });
  // The first page of a fresh fixture warms its caches; no capture is taken from it.
  await (await openDesktop(browser, fixture, DESKTOP_SCENES['15.1-b5-devices-few'], { language: 'en', width: 1440, height: 900 })).close();
  const only = name => !process.env.DEVICE_SCENES || process.env.DEVICE_SCENES.split(',').some(key => name.startsWith(key));
  // DEVICE_REPEAT runs the desktop frames again, to catch what fails only now and then.
  for (let round = 1; round <= Math.max(1, Number(process.env.DEVICE_REPEAT) || 1); round++) for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    if (process.env.DEVICE_SIZES && !process.env.DEVICE_SIZES.split(',').includes(`${width}-${language}`)) continue;
    await t.test(`desktop ${width}x${height} ${language}${round > 1 ? ` round ${round}` : ''}`, async () => {
      const failed = [];
      for (const [name, scene] of Object.entries(DESKTOP_SCENES)) {
        if (!only(name)) continue;
        let page = null;
        try {
          page = await openDesktop(browser, fixture, scene, { language, width, height });
          if (scene.settings) assert.deepEqual(await page.eval(() => [document.querySelector('[data-settings-section="devices"] h2').textContent,
            document.querySelector('[data-settings-tab="devices"]').textContent.trim()]), [WORDS[language].title, WORDS[language].devices]);
          if (name === 's4-devices-list') {
            const list = await page.eval(() => {
              const area = document.querySelector('[data-settings-section="devices"]');
              const self = area.querySelector('[data-device="DESKTOP"]');
              return { groups: area.querySelectorAll('.dv-list').length, folder: Boolean(area.querySelector('[data-mind-folder]')),
                kind: self.querySelector('.dv-sub').textContent, state: self.querySelector('.dv-state').textContent.trim(),
                kinds: [...area.querySelectorAll('[data-device-kind]')].map(row => row.dataset.deviceKind) };
            });
            assert.equal(list.groups, 1); assert.equal(list.folder, false);
            assert.equal(list.kinds.filter(kind => kind === 'computer').length, 6);
            assert.equal(list.kinds.filter(kind => kind === 'phone').length, 2);
            assert.ok(list.kind.includes(WORDS[language].another));
            assert.ok(!list.kind.includes(list.state), 'the detail reports kind and sessions without repeating the status');
          }
          await page.screenshot(path.join(output, `${name}-${width}-${language}.png`), [width, height]);
          if (process.env.DEVICE_PROBE) console.log('PROBE', name, width, language, JSON.stringify(await page.eval(selector => [...document.querySelectorAll(selector)].map(node => { const box = node.getBoundingClientRect(); return [String(node.className).slice(0, 30), Math.round(box.left), Math.round(box.right), Math.round(box.top), Math.round(box.bottom)]; }), process.env.DEVICE_PROBE)));
          assert.deepEqual(await layoutProblems(page), [], `${name} ${width} ${language}`);
          checkWords(name, await seen(page), WORDS[language]);
          if (name.includes('join-asking') || name.includes('join-host')) assert.equal(await page.eval(() => document.querySelector('[data-verification] .ask-vc')?.textContent), '482 913', 'the code both computers show');
          if (name.includes('phone-ask')) assert.equal(await page.eval(() => document.querySelector('.dv-page [data-verification] .ask-vc')?.textContent), '615 204');
          if (name.includes('parallel-map')) assert.ok(await page.eval(() => [...document.querySelectorAll('.canvas-machine')].some(node => node.textContent.includes('LAPTOP'))), 'the card names LAPTOP');
          assert.deepEqual(page.errors, [], `${name} errors`);
        } catch (error) { if (process.env.DEVICE_TRACE) console.log(`FAILED ${name} ${width} ${language}: ${error.message}`); failed.push(`${name}: ${failure(error)}`); }
        finally { await page?.close(); }
      }
      assert.deepEqual(failed, []);
    });
  }
  for (const language of ['en', 'es']) {
    if (process.env.DEVICE_SIZES && !process.env.DEVICE_SIZES.split(',').includes(`390-${language}`)) continue;
    await t.test(`phone 390x844 ${language}`, async () => {
      const failed = [];
      for (const [name, scene] of Object.entries(PHONE_SCENES)) {
        if (!only(name)) continue;
        let page = null;
        try {
          page = await openPhone(browser, fixture, scene, { language });
          await page.screenshot(path.join(output, `${name}-390-${language}.png`), [390, 844]);
          if (process.env.DEVICE_PROBE) console.log('PROBE', name, 390, language, JSON.stringify(await page.eval(selector => [...document.querySelectorAll(selector)].map(node => { const box = node.getBoundingClientRect(); return [String(node.className).slice(0, 30), Math.round(box.left), Math.round(box.right), Math.round(box.top), Math.round(box.bottom)]; }), process.env.DEVICE_PROBE)));
          assert.deepEqual(await layoutProblems(page), [], `${name} 390 ${language}`);
          checkWords(name, await seen(page), WORDS[language]);
          if (name === 'ph-chat-review') {
            const reached = await page.eval(() => {
              const card = document.querySelector('[data-phone-card="review"] [data-reviewable="false"]');
              return ['send-back', 'accept'].map(action => {
                const button = card?.querySelector(`[data-action="${action}"]`);
                if (!button) return false;
                button.scrollIntoView({ block: 'center' });
                const rect = button.getBoundingClientRect();
                return button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
              });
            });
            assert.deepEqual(reached, [true, true], 'both actions of the lower review card are visible after scrolling');
          }
          if (name.includes('ph-list')) assert.deepEqual(await phoneListProblems(page, name, WORDS[language]), [], `${name} 390 ${language} list`);
          if (name.includes('ph-pair')) assert.equal(await page.eval(() => document.querySelector('[data-verification] .ask-vc')?.textContent), '615 204', 'the phone shows the code the computer shows');
          if (!name.includes('ph-pair') && !name.includes('ph-chat') && !name.includes('ph-ask') && !name.includes('ph-stop')) assert.equal(await page.eval(() => document.querySelectorAll('.ph-nav button').length), 2, 'two tabs, Chats and Waiting');
          assert.deepEqual(page.errors, [], `${name} errors`);
        } catch (error) { if (process.env.DEVICE_TRACE) console.log(`FAILED ${name} 390 ${language}: ${error.message}`); failed.push(`${name}: ${failure(error)}`); }
        finally { await page?.close(); }
      }
      assert.deepEqual(failed, []);
    });
    for (const [name, scene] of Object.entries(PHONE_GATES)) {
      if (!only(name)) continue;
      await t.test(`${name} 390x844 ${language}`, async () => {
        let page;
        try {
          page = await openPhone(browser, fixture, scene, { language });
          assert.equal(await page.eval(() => document.documentElement.lang), language);
          await page.screenshot(path.join(output, `${name}-390-${language}.png`), [390, 844]);
          assert.deepEqual(await layoutProblems(page), []);
        } finally {
          scene.release?.();
          await page?.close();
        }
      });
    }
  }
});

test('the Devices tab while its first device report is outstanding', { timeout: 120000 }, async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-devices'); await mkdir(output, { recursive: true });
  for (const language of ['en', 'es']) await t.test(language, async context => {
    const read = pauseResponse();
    try {
      const view = await desktopScene(context, browser, fixture, language, output, { route: async (request, url) => {
        if (request.method === 'GET' && url.pathname === '/api/v1/devices') {
          await read.promise;
          return envelope(TWO());
        }
      } });
      await view.visible('.shell[data-boot="ready"] [data-action="new-conversation"]');
      await view.settings(); await view.click('[data-settings-tab="devices"]');
      await view.shot('device-list-loading', '[data-settings-section="devices"] [role="status"]');
    } finally { read.release(); }
  });
});
