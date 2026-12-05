import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { listRoleTemplates } from '../../engine/service/role-templates.mjs';
import { dispose, makeCoreFixture } from '../core-fixture.mjs';
import { deterministicUuid } from '../gui-data.mjs';
import { createGuiFixture } from '../gui-fixture.mjs';
import { Browser, until } from './chrome.mjs';
import { captureState } from './state-helpers.mjs';
import { pauseResponse } from './desktop-cover-helpers.mjs';

// B21b: sessions in the chat and who answers, every frame of board rows 11.1 to 11.11 and 12, at 1440x900 and 1024x768 in English and
// Spanish. The page talks to the GUI fixture; the sessions, their turns, the agents of the machine, the presets and the messages it reads
// are answered here so each frame can be shown. Chrome runs headless and every request stays on the fixture's origin.

const AGENT = 'project:shop:executor-shop', DIRECT = deterministicUuid(['direct-chat', [AGENT, 'root:master'].sort()]);
const META = { requestId: 'visual', readAt: '2026-11-12T12:00:00.000Z', eventCursor: '1', sync: 'local' };
const envelope = (data, status = 200) => ({ fulfill: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: META }) } });
const keep = (response, payload) => ({ fulfill: { status: response.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } });
const page0 = items => ({ items, total: items.length, nextCursor: null, issues: [] });
const at = minutes => new Date(Date.parse('2026-11-12T09:00:00.000Z') + minutes * 60000).toISOString();
// A live state is measured from the page's own clock: working for 2 minutes, not since a fixed morning.
const ago = minutes => new Date(Date.now() - minutes * 60000).toISOString();

const client = (id, title, models) => ({ id, title, connected: true, scopeEnforced: true, boundary: 'confined', models, quota: { known: false, remainingPercent: null, period: null }, context: { known: false, compact: false } });
const levels = ['low', 'medium', 'high', 'max'];
// The probe lists each family's alias beside the exact model (package G7): Opus, Opus 5.5, Sonnet, Sonnet 5.5, Haiku, Haiku 5.5 (board M4.9).
const CLAUDE = client('claude', 'Claude Code', [['opus', 'Opus'], ['opus-5-5', 'Opus 5.5'], ['sonnet', 'Sonnet'], ['sonnet-5-5', 'Sonnet 5.5'], ['haiku', 'Haiku'], ['haiku-5-5', 'Haiku 5.5'], ['opus-4-1', 'Opus 4.1'], ['opus-4', 'Opus 4'], ['sonnet-4-5', 'Sonnet 4.5'],
  ['sonnet-4', 'Sonnet 4'], ['haiku-4-5', 'Haiku 4.5'], ['haiku-3-5', 'Haiku 3.5']].map(([id, title]) => ({ id, title, efforts: levels, modes: [] })));
const CODEX = client('codex', 'Codex', [{ id: 'gpt-5', title: 'GPT-5', efforts: ['low', 'medium', 'high'], modes: [] }, { id: 'gpt-5-mini', title: 'GPT-5 mini', efforts: ['low', 'medium', 'high'], modes: [] }]);
const LYRA = client('lyra', 'Lyra', [{ id: 'lyra-base', title: 'Lyra base', efforts: [], modes: ['fast', 'normal'] }, { id: 'llama-3-1', title: 'Llama 3.1 8B', efforts: [], modes: ['normal'] },
  { id: 'qwen-2-5', title: 'Qwen 2.5 7B', efforts: [], modes: ['normal'] }, { id: 'lyra-thinking', title: 'Lyra thinking', efforts: [], modes: ['thinking'] }]);
const items = (...found) => ['claude', 'codex', 'cursor', 'copilot', 'antigravity', 'opencode'].map(id => ({ id, found: found.includes(id), cli: { state: found.includes(id) ? 'connected' : 'missing' } }));
const AGENTS = { items: items('claude', 'codex', 'cursor'), clients: [CLAUDE, CODEX, LYRA] };

const SHOP = { id: 'cluster-shop', title: 'shop', parentId: null, deleted: false, revision: 'c1', members: [AGENT], chatId: null, link: { kind: 'repository', projectId: 'shop' }, createdAt: at(0), updatedAt: at(0) };
const SETUP = { provider: 'codex', model: 'gpt-5', effort: 'medium', effortMode: 'auto', preset: 'executor', role: 'executor', instructions: 'Carry out the tasks given in the repository this conversation works in. Ask before reading or changing anything outside it.', worksIn: { clusterId: 'cluster-shop', project: 'shop' } };
const run = (id, minute, extra = {}) => ({ id, unitId: AGENT, client: 'codex', nativeSessionId: id, runMode: 'chat', taskId: null, launchKind: 'cli', account: null, registeredAt: at(minute), setup: SETUP, activity: 'idle', quota: null, wake: { enabled: false, deadlineAt: null, pausedReason: null }, state: 'registered', ...extra });
const tool = (command, ms, ok = true) => ({ command, ms, ok });
const T1 = { id: 'turn-1', startedAt: at(3), endedAt: at(6.1), ms: 9000, thought: 'Each line is added in cents.', effort: 'medium', effortMode: 'auto', tools: [tool('rg -n "lineTotal" src/cart', 300), tool('npm test -- cart', 11000), tool('npm run lint', 4000)], files: [{ path: 'src/cart/total.js', added: 22, removed: 4 }, { path: 'src/cart/total.test.js', added: 30, removed: 0 }], stopped: false, failed: false };
const T2 = { id: 'turn-2', startedAt: at(8), endedAt: at(11.1), ms: 14000, thought: 'The total drifted by a cent on carts with many lines. The invoices round each line first, so the sum now adds rounded lines.', effort: 'medium', effortMode: 'auto',
  tools: [tool('rg -n "lineTotal" src/cart', 300), tool('npm test -- cart', 12000, false), tool('npm test -- cart', 11000), tool('npm run lint', 4000)], files: [{ path: 'src/cart/total.js', added: 18, removed: 6 }, { path: 'src/cart/total.test.js', added: 41, removed: 0 }, { path: 'src/cart/format.js', added: 3, removed: 3 }], stopped: false, failed: false };
const say = (minute, text, me = false) => ({ minute, text, me });
const MSGS = [say(3, 'Start with the cart total.', true), say(6, 'The cart total is in place. Each line is added in cents and shown in euros with two decimals.'), say(8, 'Round each line before adding.', true), say(11, 'Done. Each line is rounded to cents before the sum, and the 18 cart tests pass.')];
const READY = { kind: 'ready', at: at(2), client: 'codex' };
const TASK = { id: 'project:shop:004', number: '004', title: 'Cart total in euros', status: 'open', reviewable: false, toId: AGENT, fromId: 'project:shop:overlord-shop', from: 'Shop lead', date: at(2),
  request: 'Compute the cart total in euros with two decimals. Round each line to cents before adding, as the invoices do.\n\nDone when the 18 cart tests pass and the total matches the three sample carts in docs/carts.md.\n\nOut of scope: free shipping, which waits for the next version.\n\nThe rounding rules are in docs/invoices.md.', requirements: [], approvedBy: null, undoAvailable: false };
const SUMMARY = '[data-session-summary="1"] [data-action="session-summary"]';
const DRAFT = { draft: true, wait: '[data-session-setup="1"]' };
const chat = { open: AGENT };
const twoRuns = [run('r1', 2, { state: 'stopped', endedAt: at(62), endReason: 'native-acknowledged' }), run('r2', 70, { setup: { ...SETUP, provider: 'claude', model: 'sonnet-5-5', effort: null, effortMode: 'auto' } })];

// Each frame: the agents of the machine, the runs and turns of the conversation, its state, its messages, what to press, and what to wait for.
const activeChat = { ...chat, runs: [run('r1', 2)], live: READY, messages: MSGS };
const workTab = '[data-action="session-work"]';
const transcriptMenu = ['[data-action="agent-more"]', '[data-action="context-full-transcript"]'];
const workRecord = (sequence, state) => ({ id: 'step-' + sequence, sequence, kind: 'step_start', state, at: ago(3), values: { step: 'build' } });
const overseerChat = { open: 'root:overseer', runs: [run('r1', 2, { unitId: 'root:overseer' })], overseer: READY };
const contextReading = { generationId: 'g1', percent: 85, revision: 'v1' };
const picture = n => ({ kind: 'image', path: deterministicUuid(['scene-picture', n]) + '.png', label: 'Shop ' + n });
const photoChat = { ...activeChat, messages: [{ ...say(6, 'Shop'), attachments: [picture(1), picture(2), { kind: 'task', path: TASK.id, label: 'Cart' }] }] };
const stopStep = '[data-action="stop-step"]';
const SCENES = {
  '11.1-setup-new': { ...DRAFT },
  '11.2-turn-folded': { ...chat, runs: [run('r1', 2)], turns: { r1: [T1, T2] }, messages: MSGS, live: READY, wait: '[data-turn="turn-2"]' },
  '11.3-turn-open': { ...chat, runs: [run('r1', 2)], turns: { r1: [T2] }, messages: MSGS.slice(2), live: READY, press: ['[data-turn="turn-2"] [data-action="turn-process"]'], wait: '[data-turn-process]' },
  '11.4-state-working': { ...chat, runs: [run('r1', 2, { activity: 'busy' })], turns: { r1: [T1] }, messages: MSGS.slice(0, 3), live: { kind: 'working', at: ago(2), client: 'codex' }, wait: '[data-turn-live]' },
  '11.5-state-waiting': { ...chat, runs: [run('r1', 2)], turns: { r1: [T1] }, messages: MSGS.slice(0, 2), live: { kind: 'waiting', at: at(12), client: 'codex', title: 'Permission to run a command' }, approvals: true, wait: '[data-session-state="waiting"]' },
  '11.6-state-stopped': { ...chat, runs: [run('r1', 2, { state: 'stopped', endedAt: at(41), endReason: 'native-acknowledged' })], turns: { r1: [T2] }, messages: MSGS.slice(2), live: { kind: 'stopped', at: at(41), client: 'codex', detail: 'native-acknowledged' }, wait: '[data-session-state="stopped"]' },
  '11.7-state-failed': { ...chat, runs: [run('r1', 2)], turns: { r1: [T2] }, messages: MSGS.slice(2), live: { kind: 'failed', at: at(44), client: 'codex' }, wait: '[data-session-state="failed"]' },
  '11.8-state-signed-out': { ...chat, runs: [run('r1', 2)], turns: { r1: [T2] }, messages: [...MSGS.slice(2), say(62, 'Add the free shipping rule.', true)], live: { kind: 'signedout', at: at(62), client: 'codex' }, wait: '[data-session-state="signedout"]' },
  '11.9-state-limit': { ...chat, runs: [run('r1', 2, { quota: { exhausted: true, resetAt: at(90) } })], turns: { r1: [T1] }, messages: MSGS.slice(0, 2), live: { kind: 'limit', at: at(70), client: 'codex', resetAt: at(90) }, wait: '[data-session-state="limit"]' },
  '11.10-two-sessions': { ...chat, runs: [run('r1', 2, { state: 'stopped', endedAt: at(62), endReason: 'native-acknowledged' })], turns: { r1: [T2] }, messages: MSGS.slice(2), live: { kind: 'stopped', at: at(62), client: 'codex', detail: 'native-acknowledged' },
    press: [SUMMARY, '[data-action="change-who-answers"]'], wait: '[data-session-setup="2"]' },
  '11.11-brief': { ...chat, runs: [run('r1', 2, { taskId: TASK.id, runMode: 'task', activity: 'busy' })], turns: {}, messages: [say(3, 'Starting with the cart total in src/cart/total.js.')], tasks: [TASK], live: { kind: 'working', at: ago(1), client: 'codex' }, wait: '[data-brief]' },
  '12.1-setup-agent': { ...DRAFT, press: ['[data-setup-field="role"]'], wait: '[data-setup-list="role"]' }, // the Preset field is the Role field (board 12-1)
  '12.2-overseer-new': { open: 'root:overseer', overseer: { kind: 'new', at: null, client: 'claude' }, wait: '[data-setup-kind="overseer"]' },
  '12.3-providers-few': { ...DRAFT, agents: { items: items('claude', 'codex'), clients: [CLAUDE, CODEX, LYRA] }, press: ['[data-setup-field="provider"]'], wait: '[data-setup-list="provider"]' },
  '12.4-providers-some': { ...DRAFT, press: ['[data-setup-field="provider"]'], wait: '[data-setup-list="provider"]' },
  '12.5-providers-many': { ...DRAFT, agents: { items: items('claude', 'codex', 'cursor', 'copilot', 'antigravity', 'opencode'), clients: [CLAUDE, { ...CODEX, accounts: [{ id: 'work', label: 'work', connected: true, models: CODEX.models }] }, LYRA] },
    press: ['[data-setup-field="provider"]'], wait: '[data-setup-list="provider"]' },
  '12.6-models-many': { ...DRAFT, press: ['[data-setup-field="model"]'], wait: '[data-setup-list="model"]' },
  '12.7-models-expanded': { ...DRAFT, press: ['[data-setup-field="model"]', '[data-action="other-models"]'], wait: '[data-option="haiku-3-5"]' },
  '12.8-models-up': { ...chat, runs: [run('r1', 2, { state: 'stopped', endedAt: at(62), endReason: 'native-acknowledged' })], turns: { r1: [T2] }, messages: MSGS, live: { kind: 'stopped', at: at(62), client: 'codex', detail: 'native-acknowledged' },
    press: [SUMMARY, '[data-action="change-who-answers"]', '[data-setup-field="provider"]', '[data-option="claude"]', '[data-setup-field="model"]', '[data-action="other-models"]', '[data-option="sonnet-4-5"]', '[data-setup-field="model"]'], wait: '[data-setup-list="model"]' },
  '12.9-models-few': { ...DRAFT, press: ['[data-setup-field="provider"]', '[data-option="codex"]', '[data-setup-field="model"]'], wait: '[data-setup-list="model"]' },
  '12.10-models-local': { ...DRAFT, press: ['[data-setup-field="provider"]', '[data-option="lyra"]', '[data-setup-field="model"]'], wait: '[data-setup-list="model"]' },
  '12.11-effort-open': { ...DRAFT, press: ['[data-setup-field="effort"]'], wait: '[data-setup-list="effort"]' },
  '12.12-effort-manual': { ...DRAFT, press: ['[data-setup-field="effort"]', '[data-option="high"]'], wait: '[data-setup-field="effort"]' },
  '12.13-effort-turns': { ...chat, runs: [run('r1', 2)], turns: { r1: [T1, { ...T1, id: 'turn-3', endedAt: at(8.1), ms: 2000, effort: 'low', tools: [], files: [{ path: 'src/cart/page.js', added: 1, removed: 1 }] }, { ...T2, id: 'turn-4', endedAt: at(19.1), ms: 51000, effort: 'high' }] },
    messages: [say(3, 'Start with the cart total.', true), say(6, 'The cart total is in place.'), say(8, 'Fix the typo in the cart title.', true), say(8, 'Fixed: "Your cart" in the title.'), say(12, 'Find why large carts are a cent off.', true), say(19, 'Each line was rounded after the sum. It is rounded first now, and 18 tests pass.')], live: READY, wait: '[data-turn="turn-4"]' },
  '12.14-pick-where': { ...DRAFT, wait: '[data-setup-folders]' }, // Works in is the Folders box (board 4-02a): the folder is added from the host's own picker, so there is no list to open
  '12.15-change-open': { ...chat, runs: [run('r1', 2)], turns: { r1: [T1] }, messages: MSGS, live: READY, press: [SUMMARY], wait: '[data-action="change-who-answers"]' },
  '12.16-change-setup': { ...chat, runs: [run('r1', 2)], turns: { r1: [T1] }, messages: MSGS, live: READY, press: [SUMMARY, '[data-action="change-who-answers"]', '[data-setup-field="provider"]', '[data-option="claude"]'], wait: '[data-session-setup="2"]' },
  '12.17-change-started': { ...chat, runs: twoRuns, turns: { r1: [T1] }, messages: [...MSGS.slice(0, 2), say(72, 'Go on with the shipping rule.', true)], live: { kind: 'ready', at: at(70), client: 'claude' }, wait: '[data-session-summary="2"]' },
  '12.18-signin-list': { ...DRAFT, agents: { items: items('claude', 'codex', 'cursor'), clients: [CLAUDE, LYRA] }, press: ['[data-setup-field="provider"]', '[data-action="provider-sign-in"][data-client="codex"]'], wait: '[data-provider-state="signing-in"]' },
  '12.19-signin-list-done': { ...DRAFT, agents: { items: items('claude', 'codex', 'cursor'), clients: [CLAUDE, CODEX, LYRA] }, press: ['[data-setup-field="provider"]'], wait: '[data-setup-list="provider"]' },
  '12.20-signin-line': { ...chat, runs: [run('r1', 2)], turns: { r1: [T2] }, messages: [...MSGS.slice(2), say(62, 'Add the free shipping rule.', true)], live: { kind: 'signedout', at: at(62), client: 'codex' }, press: ['[data-action="session-sign-in"]'], wait: '[data-session-state="signingin"]' },
  '12.21-signin-after': { ...chat, runs: [run('r1', 2, { activity: 'busy' })], turns: { r1: [T2] }, messages: [...MSGS.slice(2), say(62, 'Add the free shipping rule.', true)], live: { kind: 'working', at: ago(1), client: 'codex' }, wait: '[data-turn-live]' },
};

Object.assign(SCENES, {
  'chat-earlier-loading': { ...overseerChat, older: true, messages: Array.from({ length: 36 }, (_, i) => say(i + 1, 'Cart ' + (i + 1))), wait: '[data-message="m-0"]' },
  'message-posting': { ...activeChat, post: 'hold', wait: '[data-send-state="sending"]' },
  'message-unconfirmed': { ...activeChat, post: 'fail', wait: '[data-action="retry-message"]' },
  'message-stored': { ...activeChat, messages: [{ ...say(5, 'Cart', true), delivery: { state: 'stored' } }], wait: '[data-send-state="storedReceipt"]' },
  'message-delivered': { ...activeChat, messages: [{ ...say(5, 'Cart', true), delivery: { state: 'delivered', deliveredAt: at(6) } }], wait: '[data-send-state="deliveredReceipt"]' },
  'message-read': { ...activeChat, wait: '[data-send-state="readReceipt"]' },
  'work-stop-busy': { ...activeChat, work: page0([workRecord(1, 'busy')]), stop: 'stopped', hold: 'stop-step', press: [workTab, stopStep], wait: '[data-action="stop-step"][aria-busy="true"]' },
  'transcript-loading': { ...activeChat, transcript: page0([]), hold: 'transcript', press: transcriptMenu, wait: '[data-full-transcript] [aria-busy="true"]' },
  'chat-reading': { ...activeChat, hold: 'messages', wait: '[data-loading="chat"]' },
  'chat-unreadable': { ...activeChat, failMessages: true, wait: '[data-empty="unread"]' },
  'gallery-loading': { ...photoChat, hold: 'image', wait: '.gallery-stage [data-state="loading"]' },
  'stopped-by-service': { ...activeChat, live: { kind: 'stopped', at: at(30), detail: 'service-stopped', client: 'codex' }, wait: '[data-session-state="stopped"]' },
  'work-before-first-session': { ...chat, live: { kind: 'new' }, press: [workTab], wait: '[data-unit-work]' },
  'work-empty': { ...activeChat, work: page0([]), press: [workTab], wait: '[data-session-work]:not(:has([data-work-sequence]))' },
  'work-stop-idle': { ...activeChat, work: page0([]), stop: 'idle', press: [workTab, stopStep], wait: '[data-stop-outcome="idle"]' },
  'work-stop-done': { ...activeChat, work: page0([workRecord(1, 'busy')]), stop: 'stopped', press: [workTab, stopStep], wait: '[data-stop-outcome="stopped"]' },
  'work-stop-failed': { ...activeChat, work: page0([workRecord(1, 'busy')]), stop: 'error', press: [workTab, stopStep], wait: '[data-stop-outcome="failed"]' },
  'context-unknown': { ...overseerChat, context: { ...contextReading, percent: null }, wait: '[data-context-generation="g1"]:not(:has([role="meter"]))' },
  'context-normal': { ...overseerChat, context: { ...contextReading, percent: 30 }, wait: '[role="meter"][aria-valuenow="30"]' },
  'context-high': { ...overseerChat, context: contextReading, wait: '[data-context-notice] [data-action="context-clear"]:enabled' },
  'context-estimated': { ...overseerChat, context: { ...contextReading, estimated: true }, wait: '[data-estimated="true"] [role="meter"]' },
  'context-dismissed': { ...overseerChat, context: { ...contextReading, dismissed: true }, wait: '[data-context-generation="g1"] .context-bar.is-full' },
  'context-pending': { ...overseerChat, context: { ...contextReading, operation: { state: 'pending', action: 'compact' } }, wait: '[data-action="context-compact"][aria-busy="true"]' },
  'context-failed': { ...overseerChat, context: { ...contextReading, operation: { state: 'failed', action: 'compact', error: { code: 'unavailable' } } }, wait: '[data-action="retry-context"]' },
  'gallery-carousel': { ...photoChat, wait: '[data-gallery="2"] img[data-gallery-image]' },
  'gallery-unavailable': { ...photoChat, failImages: true, wait: '[data-gallery-image][data-state="failed"]' },
  'legacy-session-descriptor': { ...activeChat, runs: [run('r1', 2, { setup: null, startedWith: { role: 'executor', unitId: AGENT, references: ['README.md'] } })], wait: '[data-started-with] summary' },
  'setup-no-provider': { ...DRAFT, agents: { clients: [], items: [] }, wait: '[data-setup-no-provider]' }, // a new conversation has no Start button: the first message starts it
  'setup-start-failed': { ...DRAFT, failStart: true, press: [{ type: '[data-first-message]', value: 'Plan the cart work.' }, '[data-action="send-first"]'], wait: '[data-setup-error]' },
  'limit-reset-unknown': { ...activeChat, live: { kind: 'limit', client: 'codex' }, wait: '[data-session-state="limit"]' },
  'limit-wait': { ...activeChat, live: { kind: 'limit', client: 'codex', resetAt: at(90), waitUntil: at(90) }, wait: '[data-session-state="limitwait"]' },
  'work-log': { ...activeChat, work: { ...page0([workRecord(1, 'done'), workRecord(2, 'fail'), workRecord(3, 'busy')]), nextCursor: 'older' }, press: [workTab], wait: '[data-action="older-work"]' },
  'work-failed': { ...activeChat, work: 'error', press: [workTab], wait: '[data-action="retry-work"]' },
  'private-log': { ...activeChat, transcript: 'cart-review', press: transcriptMenu, wait: '[data-full-transcript] pre' },
  'private-log-failed': { ...activeChat, transcript: 'error', press: transcriptMenu, wait: '[data-full-transcript] [role="alert"]' },
  'private-log-empty': { ...activeChat, transcript: page0([]), press: transcriptMenu, wait: '[data-full-transcript] [data-action="transcript-page"][hidden]' },
});

const WORDS = {
  en: { setup: 'Session 1 setup', provider: 'Provider', effort: 'Effort', overseer: 'Overseer setup', fixed: 'Fixed for the Overseer', resume: 'Resume', retry: 'Retry', signIn: 'Sign in', wait: 'Wait until', stop: 'Stop', go: 'Waiting for you', latest: 'Latest', auto: 'Auto', brief: 'handed this brief', thought: 'Changed 3 files, ran 4 commands', ended: 'Session 1 ended at' },
  es: { setup: 'Configuración de la sesión 1', provider: 'Proveedor', effort: 'Esfuerzo', overseer: 'Configuración del Overseer', fixed: 'Fijas para el Overseer', resume: 'Reanudar', retry: 'Reintentar', signIn: 'Iniciar sesión', wait: 'Esperar hasta', stop: 'Detener', go: 'Espera respuesta', latest: 'Recientes', auto: 'Auto', brief: 'entregó este encargo', thought: 'Cambió 3 archivos, ejecutó 4 comandos', ended: 'La sesión 1 terminó a las' },
};

async function settle(page) {
  await page.eval(async () => {
    await document.fonts.ready;
    await new Promise(resolve => setTimeout(resolve, 80));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

async function openScene(browser, fixture, templates, scene, { language, width, height, gate }) {
  const page = await browser.newPage();
  const mobile = width === 390, entry = mobile ? fixture.phoneUrl : fixture.desktopUrl;
  const chatId = scene.open && scene.open !== AGENT ? deterministicUuid(['direct-chat', [scene.open, 'root:master'].sort()]) : DIRECT;
  const messagesPath = '/api/v1/chats/' + chatId + '/messages';
  // History and More show only on a conversation that has started (board change P13): a scene with runs or messages is a started one.
  const startedChat = chat => ({ ...chat, started: Boolean(scene.runs?.length || scene.messages?.length) });
  await page.setViewport(width, height, { language, mobile });
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: "try { for (const key of Object.keys(localStorage)) if (key.startsWith('hivem1nd:overseer:') || key.startsWith('hivem1nd:onboarding:')) localStorage.removeItem(key); } catch {}" });
  const agents = scene.agents ?? AGENTS;
  const patchUnit = unit => unit.id === AGENT ? { ...unit, runsIn: { client: scene.live?.client === 'claude' ? 'claude' : 'codex', model: scene.live?.client === 'claude' ? 'sonnet-5-5' : 'gpt-5', effort: 'auto', mode: null },
    clusterId: 'cluster-shop', ...(scene.live ? { live: scene.live, status: scene.live.kind === 'working' ? 'working' : 'idle' } : {}) } : unit;
  // The Overseer that exists but never started: its conversation holds its setup.
  const patchOverseer = unit => unit.id === 'root:overseer' && scene.overseer ? { ...unit, live: scene.overseer, runsIn: { client: 'claude', model: 'sonnet-5-5', effort: 'auto', mode: null } } : unit;
  const visibleUnits = list => list.map(patchUnit).map(patchOverseer);
  await page.route(() => true, async request => {
    const url = new URL(request.url);
    if (url.origin !== new URL(entry).origin) return 'fail';
    const { pathname, searchParams } = url;
    if (scene.older && pathname === messagesPath && searchParams.has('cursor')) {
      gate.reading = true;
      await gate.promise;
      return envelope(page0([]));
    }
    if (scene.post && request.method === 'POST' && pathname === messagesPath) {
      if (scene.post === 'hold') await gate.promise;
      return envelope(null, 503);
    }
    if (scene.hold && (pathname === '/api/v1/sessions/r1/' + scene.hold ||
      scene.hold === 'messages' && pathname === '/api/v1/chats/' + DIRECT + '/messages' ||
      scene.hold === 'image' && pathname.includes('/assets/'))) await gate.promise;
    if (scene.failMessages && pathname === '/api/v1/chats/' + DIRECT + '/messages') return envelope(null, 503);
    if (scene.stop && request.method === 'POST' && pathname === '/api/v1/sessions/r1/stop-step') return scene.stop === 'error' ? envelope(null, 503) : envelope({ idle: scene.stop === 'idle' });
    if (scene.context && pathname === '/api/v1/sessions/r1/context') return envelope(scene.context);
    if (scene.messages && pathname.includes('/assets/') && [picture(1).path, picture(2).path].includes(pathname.split('/').at(-1))) {
      if (scene.failImages) return envelope(null, 404);
      return { fulfill: { status: 200, headers: { 'content-type': 'image/png' }, body: await readFile(new URL('../../assets/setup-wizard.png', import.meta.url)) } };
    }
    if (scene.failStart && request.method === 'POST' && pathname === '/api/v1/conversations') return envelope(null, 503);
    if (request.method === 'POST' && pathname === '/api/v1/settings/accounts/sign-in') return envelope({ machine: 'visual', confirmed: true, pending: [], clients: { claude: [], codex: [] }, signIn: { client: 'codex', state: 'opened' } });
    if (request.method !== 'GET') return 'continue';
    if (pathname === '/api/v1/role-templates') return envelope(templates);
    if (pathname === '/api/v1/asks') return envelope({ items: [], total: 0, conversations: 0, byUnit: {}, recent: [] });
    if (pathname === '/api/v1/ask-records') return envelope({ items: [], total: 0 });
    if (pathname === '/api/v1/approvals' && !scene.approvals) return envelope(page0([]));
    if (pathname === '/api/v1/sessions') return envelope(page0((scene.runs ?? []).filter(item => !searchParams.get('unitId') || item.unitId === searchParams.get('unitId'))));
    const turns = /^\/api\/v1\/sessions\/([^/]+)\/turns$/.exec(pathname);
    if (turns) return envelope(page0(scene.turns?.[decodeURIComponent(turns[1])] ?? []));
    if (scene.work && pathname === '/api/v1/sessions/r1/work') return scene.work === 'error' ? envelope(null, 503) : envelope(scene.work);
    if (scene.transcript && pathname === '/api/v1/sessions/r1/transcript') {
      if (scene.transcript === 'error') return envelope(null, 503);
      if (scene.transcript !== 'cart-review') return envelope(scene.transcript);
      const older = url.searchParams.has('cursor');
      const rows = language === 'es' ? ['Revisar el redondeo del carrito.', 'Se redondeó cada línea antes de sumar.', 'Pasaron las 18 pruebas del carrito.']
        : ['Review the cart rounding.', 'Rounded each line before adding.', 'All 18 cart tests passed.'];
      return envelope({ ...page0((older ? rows.slice(0, 1) : rows.slice(1)).map(text => ({ text }))), total: rows.length, nextCursor: older ? null : 'older' });
    }
    if (pathname === '/api/v1/tasks') return envelope(page0(scene.tasks ?? []));
    if (pathname === '/api/v1/settings/agents') {
      const response = await fetch(request.url, { headers: request.headers }), real = await response.json();
      if (!response.ok) return keep(response, real);
      return keep(response, { ...real, data: { ...real.data, items: agents.items, connectedClients: agents.clients, defaultRunsIn: null } });
    }
    if (pathname === '/api/v1/viewer' || pathname === '/api/v1/settings') {
      const response = await fetch(request.url, { headers: request.headers }), payload = await response.json();
      if (!response.ok) return keep(response, payload);
      if (pathname.endsWith('/viewer')) payload.data.language = language; else if (payload.data.settings) payload.data.settings.language = language;
      return keep(response, payload);
    }
    const detail = [`/api/v1/units/${AGENT}`, '/api/v1/units/root:overseer'].includes(decodeURIComponent(pathname));
    if (!detail && !['/api/v1/view', '/api/v1/units', '/api/v1/clusters', '/api/v1/chats', messagesPath].includes(pathname)) return 'continue';
    const response = await fetch(request.url, { headers: request.headers });
    if (!response.ok) return 'continue';
    const payload = await response.json();
    if (detail) payload.data = patchOverseer(patchUnit(payload.data));
    else if (pathname === '/api/v1/view') {
      payload.data.units = visibleUnits(payload.data.units ?? []);
      payload.data.sessions = scene.runs ?? [];
      payload.data.tasks = [...(payload.data.tasks ?? []).filter(task => task.toId !== AGENT), ...(scene.tasks ?? [])];
      payload.data.waiting = (payload.data.waiting ?? []).filter(item => scene.approvals || item.unitId !== AGENT);
      payload.data.groups = payload.data.clusters = [SHOP];
      if (scene.overseerNew) { payload.data.chats = []; payload.data.layout = { ...payload.data.layout, nodes: {} }; }
      else payload.data.chats = (payload.data.chats ?? []).map(startedChat);
    } else if (pathname === '/api/v1/units') { payload.data.items = visibleUnits(payload.data.items ?? []); payload.data.total = payload.data.items.length; payload.data.nextCursor = null; }
    else if (pathname === '/api/v1/clusters') { payload.data.items = [SHOP]; payload.data.total = 1; payload.data.nextCursor = null; }
    else if (pathname === '/api/v1/chats' && scene.overseerNew) { payload.data.items = []; payload.data.total = 0; payload.data.nextCursor = null; }
    else if (pathname === '/api/v1/chats') payload.data.items = (payload.data.items ?? []).map(startedChat);
    else if (pathname.endsWith('/messages') && scene.messages) {
      const template = payload.data.items[0] ?? {}, other = scene.open ?? AGENT;
      payload.data.items = scene.messages.map((message, index) => ({ ...template, id: `m-${index}`, fromId: message.me ? 'root:master' : other, authorId: message.me ? 'root:master' : other, toId: message.me ? other : 'root:master',
        recipientIds: [message.me ? other : 'root:master'], subject: '', body: message.text, timestamp: at(message.minute), date: at(message.minute), read: true, replyRequested: false, attachments: message.attachments ?? [], pending: false, failed: false,
        delivery: message.delivery ?? { state: 'read', deliveredAt: at(message.minute), readAt: at(message.minute) } }));
      payload.data.total = payload.data.items.length + (scene.older ? 1 : 0); payload.data.nextCursor = scene.older ? 'older' : null;
    }
    return keep(response, payload);
  });
  await page.navigate(entry);
  if (mobile) await page.waitFor(() => Boolean(document.querySelector('[data-phone-list]')));
  else {
    await page.waitFor(() => Boolean(document.querySelector('.shell[data-boot="ready"]')));
    await page.waitFor(() => Boolean(document.querySelector('[data-action="new-conversation"]')));
  }
  // A click that lands while the first data arrive can be drawn over; it is pressed again until the new conversation shows.
  if (scene.draft) for (let attempt = 1; ; attempt++) {
    await page.click('[data-action="new-conversation"]');
    try { await page.waitFor(() => Boolean(document.querySelector('[data-draft-conversation]')), { timeout: 5000 }); break; }
    catch (error) { if (attempt === 4) throw error; }
  }
  if (scene.open) {
    await page.waitFor(id => Boolean(document.querySelector(`[data-conversation="${id}"]`)), { args: [scene.open] });
    for (let attempt = 1; ; attempt++) {
      await page.click(`[data-conversation="${scene.open}"]`);
      try { await page.waitFor(() => Boolean(document.querySelector('[data-session-summary], [data-session-setup]')), { timeout: 20000 }); break; }
      catch (error) { if (attempt === 3) throw error; }
    }
  }
  // The setup needs the agents and the presets; the lists open once they are read.
  await page.waitFor(() => !document.querySelector('[data-session-setup]') || document.querySelector('[data-setup-field="provider"] .o-sv')?.textContent, { timeout: 20000 });
  for (const selector of scene.press ?? []) {
    // { type, value }: the text goes into the field first, as a person typing it.
    if (typeof selector === 'object') {
      await page.waitFor(target => Boolean(document.querySelector(target)), { args: [selector.type], timeout: 20000 });
      await page.eval((target, value) => { const input = document.querySelector(target); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); }, selector.type, selector.value);
      continue;
    }
    await page.waitFor(target => Boolean(document.querySelector(target)), { args: [selector], timeout: 20000 });
    await page.eval(target => document.querySelector(target).scrollIntoView({ block: 'nearest' }), selector);
    await page.click(selector);
    await settle(page);
  }
  if (scene.post) {
    await page.waitFor(() => document.querySelector('[data-composer]')?.getClientRects().length);
    await page.fill('[data-composer]', 'Cart'); await page.click('[data-action="send"]');
  }
  if (scene.older) {
    await page.waitFor(() => document.querySelector('.transcript')?.querySelectorAll('[data-message]').length >= 30);
    await until(async () => {
      if (gate.reading) return true;
      await page.eval(async () => {
        const transcript = document.querySelector('.transcript');
        transcript.scrollTop = 140;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        document.querySelector('.transcript').scrollTop = 0;
      });
      return gate.reading;
    }, { timeout: 20000, interval: 200, message: 'older messages requested while reading the first page' });
  }
  try { await page.waitFor(selector => Boolean(document.querySelector(selector)), { args: [scene.wait], timeout: 20000 }); }
  catch (error) {
    const shown = await page.eval(() => document.querySelector('[data-conversation-panel]')?.innerText?.slice(0, 600) ?? document.body.innerText.slice(0, 600)).catch(() => '');
    const markup = process.env.SESSION_DEBUG ? await page.eval(() => JSON.stringify([...document.querySelectorAll('[data-session-state], .ss-state, [data-action="session-stop"], [data-live]')].map(node => node.tagName + '.' + node.className + ' ' + (node.getAttribute('data-session-state') ?? '') + ' ' + node.textContent.slice(0, 80)))).catch(() => '') : '';
    throw new Error(`${error.message}\nwaiting for ${scene.wait}\npage errors: ${JSON.stringify(page.errors)}\nshown: ${shown}${markup ? `\nmarkup: ${markup}` : ''}`);
  }
  await settle(page);
  return page;
}

// Nothing in the sessions' parts is cut, spills out of its box, leaves the conversation column or overlaps a neighbour; an open list
// stays between the top of the messages and the state line and message box, and keeps its chosen item in view.
const layoutProblems = page => page.eval(() => {
  const problems = [];
  const column = document.querySelector('[data-conversation-panel]').getBoundingClientRect();
  const roots = [...document.querySelectorAll('.ss-setup, .ss-sum, .ss-turn, .ss-state, .ss-brief, .ss-div, .ss-pop, [data-conversation-panel] .o-ch, .o-row')];
  for (const root of roots) {
    if (root.closest('[hidden]')) continue;
    const box = root.getBoundingClientRect();
    if (!box.width) continue;
    if (!root.matches('.o-row') && (box.left < column.left - 1 || box.right > column.right + 1)) problems.push(`${root.className} leaves the conversation column`);
    for (const node of root.querySelectorAll('*')) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || node.closest('[hidden]') || node.closest('svg')) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      if (rect.right > box.right + 1 || rect.left < box.left - 1) problems.push(`${node.tagName}.${node.className?.baseVal ?? node.className} spills out of ${root.className} by ${Math.round(Math.max(rect.right - box.right, box.left - rect.left))}px: "${String(node.textContent).slice(0, 40)}"`);
      const clips = style.textOverflow === 'ellipsis' || style.overflow === 'hidden' || style.overflowY === 'auto';
      if (!clips && node.children.length === 0 && node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0 && node.tagName !== 'TEXTAREA') problems.push(`${node.tagName}.${node.className} is cut: ${node.textContent.slice(0, 40)}`);
    }
    const buttons = [...root.querySelectorAll('button')].filter(node => node.getBoundingClientRect().width);
    for (let i = 0; i < buttons.length; i++) for (let j = i + 1; j < buttons.length; j++) {
      const a = buttons[i].getBoundingClientRect(), b = buttons[j].getBoundingClientRect();
      if (buttons[i].contains(buttons[j]) || buttons[j].contains(buttons[i])) continue;
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) problems.push(`buttons overlap: ${buttons[i].textContent} / ${buttons[j].textContent}`);
    }
  }
  const pop = document.querySelector('.ss-pop');
  if (pop) {
    const box = pop.getBoundingClientRect(), transcript = document.querySelector('[data-conversation-panel] .transcript').getBoundingClientRect();
    // A new conversation's list opens over the empty chat and may reach its message box (no frame says otherwise; open question in the F2 report): there only the state line bounds it.
    const draft = Boolean(document.querySelector('[data-draft-conversation]'));
    const floor = Math.min(...[...document.querySelectorAll(draft ? '[data-conversation-panel] .ss-state' : '[data-conversation-panel] .ss-state, [data-conversation-panel] .composer-field')].map(node => node.getBoundingClientRect().top));
    if (box.bottom > floor + 1) problems.push('the open list covers the state line or the message box');
    // The Model and Effort lists are as wide as the row of the two fields, left-aligned with it (board M4.9); a field alone in its row keeps its own width.
    const row = pop.closest('.ss-grid') ?? pop.closest('.ss-field');
    if (row) { const r = row.getBoundingClientRect(); if (Math.abs(box.left - r.left) > 1 || Math.abs(box.width - r.width) > 1) problems.push(`the open list is ${Math.round(box.width)} px at ${Math.round(box.left)}, its row is ${Math.round(r.width)} px at ${Math.round(r.left)}`); }
    const search = pop.querySelector('.ss-search');
    if (search && search.getBoundingClientRect().height > 40) problems.push('the search row wraps');
    // The model list is part of the setup (board M4.9): 16 px under the row of Model and Effort, whole in the part of the chat that shows, clear of its field,
    // with Folders (when there is one) below it, and one line per model (the accent mark is pinned in test/gui-setup-final.test.mjs).
    if (pop.matches('[data-setup-list="model"], [data-setup-list="effort"]')) {
      const field = document.querySelector('[data-setup-row="model"]').getBoundingClientRect(), shown = document.querySelector('[data-conversation-panel] .transcript');
      // The effort list has its note between the row and itself (board M4.11): 16 px under the row, 16 px above the list.
      const isEffort = pop.matches('[data-setup-list="effort"]'), note = isEffort ? document.querySelector('[data-setup-note="effort"]')?.getBoundingClientRect() : null;
      if (isEffort) { if (!note) problems.push('the effort list has no note above it'); else if (Math.abs(note.top - field.bottom - 16) > 1) problems.push(`the effort note is ${Math.round(note.top - field.bottom)} px under the row, not 16`); }
      const gap = box.top - (note ? note.bottom : field.bottom);
      const rows = pop.querySelector('.ss-scroll'), more = pop.querySelector('.ss-more');
      if (rows.getBoundingClientRect().height > 308.5) problems.push(`the rows of the list are ${Math.round(rows.getBoundingClientRect().height)} px, not 308 at most`);
      if (getComputedStyle(rows).maskImage !== 'none') problems.push('the list fades at an edge, the board draws none');
      if (more && (more.querySelector('.context-badge, .ss-chev') || getComputedStyle(more).borderTopWidth !== '0px')) problems.push('Others is not a plain row');
      if (getComputedStyle(pop).position !== 'static') problems.push('the model list is a layer over the setup, not part of it');
      if (Math.abs(gap - 16) > 1) problems.push(`the model list is ${Math.round(gap)} px under its row, not 16`);
      if (box.top < field.bottom) problems.push('the model list covers its field');
      if (box.bottom > shown.getBoundingClientRect().top + shown.clientHeight + 1) problems.push('the model list is cut at the bottom of the chat');
      const folders = document.querySelector('[data-setup-row="folders"]');
      if (folders && folders.getBoundingClientRect().top < box.bottom) problems.push('Folders is under the model list, not below it');
      for (const row of pop.querySelectorAll('.ss-opt')) if (row.classList.contains('ss-more') ? false : row.querySelector('.ss-od') || !row.classList.contains('one')) problems.push(`a model row has two lines: ${row.textContent}`);
    }
    if (box.top < transcript.top - 1) problems.push('the open list rises above the messages');
    const chosen = pop.querySelector('[aria-selected="true"]'), scroll = pop.querySelector('.ss-scroll');
    if (chosen && scroll) { const c = chosen.getBoundingClientRect(), s = scroll.getBoundingClientRect(); if (c.top < s.top - 1 || c.bottom > s.bottom + 1) problems.push('the chosen item is out of view'); }
  }
  // The state line and the summary each keep one line of title.
  for (const node of document.querySelectorAll('.ss-state:not(.two) .ss-st, .ss-sum-t')) { const rect = node.getBoundingClientRect(), line = parseFloat(getComputedStyle(node).lineHeight) || 16; if (rect.height > line * 1.5) problems.push(`${node.className} wraps: ${node.textContent}`); }
  if (document.documentElement.scrollWidth > innerWidth) problems.push('the page scrolls sideways');
  return problems;
});

const seen = page => page.eval(() => [...document.querySelectorAll('[data-conversation-panel] .ss-setup, [data-conversation-panel] .ss-sum, [data-conversation-panel] .ss-turn, [data-conversation-panel] .ss-state, [data-conversation-panel] .ss-brief, [data-conversation-panel] .ss-div, .ss-pop')].map(node => node.textContent).join(' | '));

async function captureChatMedia(page, capture, name) {
  if (name === 'gallery-carousel') {
    await capture('gallery-next-picture', '[data-gallery-index="1"][aria-pressed="true"]', { clicks: ['[data-action="gallery-next"]'] });
    await capture('gallery-grid', '[data-gallery-grid] img', { clicks: ['[data-gallery-view="grid"]'] });
    await capture('gallery-list', '[data-gallery-list]', { clicks: ['[data-gallery-view="list"]'] });
    await capture('message-actions', '[data-chat-action="task"]');
    await capture('attach-dialog', 'dialog[open] [data-attach-link]', { clicks: ['[data-action="attach"]'] });
    await capture('attach-invalid-link', '[data-attach-link][aria-invalid="true"]', { clicks: ['[data-action="attach-link"]'] });
    await page.fill('[data-attach-link]', 'https://example.org/cart');
    await capture('attachment-pending-send', '[data-composer-parts] [data-part="link"]', { clicks: ['[data-action="attach-link"]'] });
  }
}

test('B21b sessions in the chat and who answers, every frame of rows 11.1 to 11.11 and 12, in English and Spanish at two sizes', { timeout: 3600000 }, async t => {
  const core = await makeCoreFixture(); t.after(() => dispose(core));
  const templates = await listRoleTemplates({ store: core.store, paths: core.paths });
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const browser = await Browser.launch(); t.after(() => browser.close());
  const output = path.resolve('.work/redesign-sessions'); await mkdir(output, { recursive: true });
  // The first page of a fresh fixture warms its caches; no capture is taken from it.
  await (await openScene(browser, fixture, templates, SCENES['11.1-setup-new'], { language: 'en', width: 1440, height: 900 })).close();
  for (const [width, height] of [[1440, 900], [1024, 768]]) for (const language of ['en', 'es']) {
    const words = WORDS[language];
    await t.test(`${width}x${height} ${language}`, async () => {
      for (const [name, scene] of Object.entries(SCENES)) {
        if (process.env.SESSION_SCENES && !process.env.SESSION_SCENES.split(',').some(key => name.startsWith(key))) continue;
        const gate = pauseResponse();
        let page;
        try {
          page = await openScene(browser, fixture, templates, scene, { language, width, height, gate });
          if (scene.hold || scene.context || scene.stop || scene.failImages || scene.failMessages || scene === SCENES['gallery-carousel']) {
            await page.eval(css => document.querySelector(css).scrollIntoView({ block: 'nearest' }), scene.wait);
            await page.waitFor(css => {
              const rect = document.querySelector(css)?.getBoundingClientRect();
              return rect?.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0;
            }, { args: [scene.wait], message: name });
          }
          await page.screenshot(path.join(output, `${name}-${width}-${language}.png`), [width, height]);
          assert.deepEqual(await layoutProblems(page), [], `${name} ${width} ${language}`);
          const text = await seen(page);
          if (name === 'private-log') {
            assert.equal(await page.eval(() => [...document.querySelectorAll('[data-full-transcript] pre')].at(-1)?.textContent),
              language === 'es' ? 'Pasaron las 18 pruebas del carrito.' : 'All 18 cart tests passed.');
            await page.click('[data-action="transcript-page"]');
            await page.waitFor(expected => document.querySelector('[data-full-transcript] pre')?.textContent === expected,
              { args: [language === 'es' ? 'Revisar el redondeo del carrito.' : 'Review the cart rounding.'] });
          }
          // Task 146 (FINDING 91): with no provider the setup says so whole, offers the one action that adds one, and shows no blank Model.
          if (name === 'setup-no-provider') {
            const whole = { en: ['No provider can answer here yet', 'Add provider'], es: ['Todavía no hay un proveedor que pueda responder aquí', 'Agregar proveedor'] }[language];
            const found = await page.eval(() => {
              const note = document.querySelector('[data-setup-no-provider]'), button = document.querySelector('[data-session-setup="1"] [data-action="add-provider"]');
              return { note: note?.textContent, fits: Boolean(note) && note.scrollWidth <= note.clientWidth && note.getBoundingClientRect().height >= 17,
                button: button?.textContent, model: Boolean(document.querySelector('[data-session-setup="1"] [data-setup-field="model"]')),
                provider: document.querySelector('[data-session-setup="1"] [data-setup-field="provider"] .o-sv')?.textContent };
            });
            assert.deepEqual([found.note, found.button, found.fits, found.model], [whole[0], whole[1], true, false], name + ' ' + width + ' ' + language);
            assert.ok(found.provider && found.provider !== whole[0], 'the provider field holds a short word, not the explanation');
          }
          if (name === '11.1-setup-new') assert.ok(text.includes(words.setup) && text.includes(words.provider) && text.includes(words.effort), text);
          if (name === '11.3-turn-open') assert.ok(text.includes(words.thought), text);
          // Working is the folded line with the ring (board 4-03d); Stop is the send button of the field (board 4-14b), named by its label.
          if (name === '11.4-state-working') assert.equal(await page.eval(() => document.querySelector('[data-action="stop"]')?.getAttribute('aria-label') ?? ''), words.stop, text);
          // Waiting for you is one plain line that goes to the ask when pressed (board 4-03f), not a box with a "View ask" button.
          if (name === '11.5-state-waiting') assert.ok(text.includes(words.go) && await page.eval(() => Boolean(document.querySelector('[data-session-state="waiting"][data-action="session-go-to-ask"]'))), text);
          if (name === '11.6-state-stopped') assert.ok(text.includes(words.resume), text);
          if (name === '11.7-state-failed') assert.ok(text.includes(words.retry), text);
          if (name === '11.8-state-signed-out') assert.ok(text.includes(words.signIn), text);
          if (name === '11.9-state-limit') assert.ok(text.includes(words.wait), text);
          if (name === '11.10-two-sessions') assert.ok(text.includes(words.ended), text);
          if (name === '11.11-brief') assert.ok(text.includes(words.brief), text);
          // "Fixed for the Overseer" is no longer drawn (a line that is neither a state nor a fact, rule of 2026-11-26; no frame draws it): the Overseer's block has no Role field.
          if (name === '12.2-overseer-new') assert.ok(text.includes(words.overseer) && await page.eval(() => !document.querySelector('[data-session-setup] [data-setup-field="role"]')), text);
          if (name === '12.6-models-many') assert.equal(await page.eval(() => document.querySelector('[data-setup-list="model"] .ss-gl').textContent), words.latest);
          if (name === '12.11-effort-open') assert.ok(text.includes(words.auto), text);
          // Near the bottom of the column (12.8) the model list is no layer that opens upward: it follows its row and the chat scrolls to it (board M4.9).
          if (name === '12.8-models-up') assert.deepEqual(await page.eval(() => { const pop = document.querySelector('.ss-pop'), t = document.querySelector('[data-conversation-panel] .transcript'); return [pop.classList.contains('up'), pop.classList.contains('ss-flow'), t.scrollTop > 0]; }), [false, true, true], 'the chat scrolls to the model list');
          if (name === '12.13-effort-turns') assert.deepEqual(await page.eval(() => [...document.querySelectorAll('[data-turn-effort]')].map(node => node.dataset.turnEffort)), ['medium', 'low', 'high']);
          if (name === '11.2-turn-folded') assert.equal(await page.eval(() => document.querySelectorAll('.canvas-badge[data-badge="unread"]').length), 0, 'the canvas card counts asks, not unread messages');
          // The brief is the first thing in its session: right after its summary, before any message.
          if (name === '11.11-brief') assert.equal(await page.eval(() => document.querySelector('[data-session-summary="1"]').nextElementSibling?.matches('[data-brief]')), true);
          assert.deepEqual(page.errors, []);
          const capture = (suffix, selector, actions) => captureState(page, output, suffix, width, height, language, selector, actions);
          await captureChatMedia(page, capture, name);
          if (name === 'legacy-session-descriptor') await capture('legacy-session-references', '[data-started-with][open] li', { clicks: ['[data-started-with] summary'] });
          if (name === '11.11-brief') await capture('brief-expanded', '[data-action="whole-brief"][aria-expanded="true"]', { clicks: ['[data-action="whole-brief"]'] });
          if (name === '11.2-turn-folded') await capture('agent-menu', '[data-action="context-full-transcript"]', { clicks: ['[data-action="agent-more"]'] });
          if (name === '11.4-state-working') await capture('agent-details', '[data-agent-details]', { clicks: ['[data-action="session-details"]'] });
          if (name === '12.1-setup-agent') await capture('preset-search-empty', '[data-setup-list="role"] .ss-empty', { field: '[data-setup-search="role"]', value: 'zzzz' });
          if (name === '12.12-effort-manual') await capture('manual-effort-picker', '[data-setup-list="effort"] [data-option="high"][aria-selected="true"]', { clicks: ['[data-setup-field="effort"]'] });
          if (name === '12.6-models-many') {
            await capture('model-search-result', '[data-setup-list="model"] [data-option="haiku-3-5"]', { field: '[data-setup-search="model"]', value: '3.5' });
            await capture('model-search-empty', '[data-setup-list="model"] .ss-empty', { field: '[data-setup-search="model"]', value: 'zzzz' });
          }
          assert.deepEqual(page.errors, [], `${name} follow-up errors`);
        } finally { gate.release(); await page?.close(); }
      }
    });
  }
  for (const language of ['en', 'es']) {
    for (const name of ['11.11-brief', '12.15-change-open', '12.17-change-started', 'limit-reset-unknown', 'gallery-carousel', 'gallery-unavailable',
      'chat-reading', 'chat-unreadable', 'gallery-loading', 'stopped-by-service', 'chat-earlier-loading',
      'message-posting', 'message-unconfirmed', 'message-stored', 'message-delivered', 'message-read']) {
      if (process.env.SESSION_SCENES && !process.env.SESSION_SCENES.split(',').some(key => name.startsWith(key))) continue;
      await t.test(name + ' 390 ' + language, async () => {
        const scene = SCENES[name];
        const gate = pauseResponse();
        let page;
        try {
          page = await openScene(browser, fixture, templates, scene, { language, width: 390, height: 844, gate });
          const capture = (suffix, selector, actions) => captureState(page, output, suffix, 390, 844, language, selector, actions);
          await page.waitFor(lang => document.documentElement.lang === lang, { args: [language] });
          await capture(name, scene.wait);
          await captureChatMedia(page, capture, name);
          if (name === '11.11-brief') await capture('brief-expanded', '[data-action="whole-brief"][aria-expanded="true"]', { clicks: ['[data-action="whole-brief"]'] });
          assert.deepEqual(page.errors, []);
        } finally { gate.release(); await page?.close(); }
      });
    }
  }
});
