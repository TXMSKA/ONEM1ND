import { element, pathIcon } from './components.mjs';
import { formatClock } from './i18n.mjs';
import { glyph } from './session-setup.mjs';
import { effortName, sessionText, shortDuration, stepText } from './session-copy.mjs';

// A conversation and its sessions (B21b). The conversation keeps every message; a session is one run of an agent in it with its own
// setup. Runs that keep the same setup (Resume, Retry) stay one session; changing who answers starts the next one. This module puts
// the sessions, their briefs, the messages and the folded process of each turn in time order and draws the parts that are new.

const SLACK_MS = 120000;

// The words the board draws on the conversation (4-03, 4-04, 4-06) that the shared copy of the sessions does not have.
const CHAT_COPY = {
  changedFile: ['Changed 1 file', 'Cambió 1 archivo'], changedFiles: ['Changed {count} files', 'Cambió {count} archivos'],
  ranCommand: ['ran 1 command', 'ejecutó 1 comando'], ranCommands: ['ran {count} commands', 'ejecutó {count} comandos'],
  commands: ['Commands', 'Comandos'],
  pageWent: ['Session stopped, the page went with it', 'Sesión detenida, la página se cerró'], pageGone: ['The page closed with its session', 'La página se cerró con su sesión'],
  openedBrowserOne: ['opened the browser, 1 step', 'abrió el navegador, 1 paso'], openedBrowser: ['opened the browser, {count} steps', 'abrió el navegador, {count} pasos'],
  waitingForYou: ['Waiting for you', 'Espera respuesta'],
  limitWaiting: ['Waiting for the {provider} limit, resets {time}', 'Espera el límite de {provider} hasta las {time}'],
  today: ['Today', 'Hoy'], yesterday: ['Yesterday', 'Ayer'],
  newSession: ['New session', 'Sesión nueva'],
  newSessionOn: ['New session on {machine}', 'Sesión nueva en {machine}'],
};
export function chatText(language, key, values = {}) {
  const pair = CHAT_COPY[key];
  if (!pair) throw new Error(`Unknown chat copy: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}
const upper = value => value.charAt(0).toUpperCase() + value.slice(1);
const at = value => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : null; };

export function setupKey(run) {
  const setup = run?.setup;
  if (!setup) return `client:${run?.client ?? ''}`;
  return JSON.stringify([setup.provider, setup.account ?? null, setup.model, setup.effortMode === 'auto' ? 'auto' : setup.effort ?? null, setup.preset ?? null,
    setup.instructions ?? null, setup.worksIn?.clusterId ?? setup.worksIn?.project ?? null]);
}

// The runs of one unit grouped into sessions, numbered from 1, each with when it started and how it ended.
export function groupSessions(runs = [], unit = null) {
  const sorted = [...runs].filter(run => run && (!unit || run.unitId === unit.id))
    .sort((left, right) => String(left.registeredAt ?? '').localeCompare(String(right.registeredAt ?? '')) || String(left.id).localeCompare(String(right.id)));
  const sessions = [];
  for (const run of sorted) {
    const last = sessions.at(-1);
    if (last && setupKey(last.runs.at(-1)) === setupKey(run)) { last.runs.push(run); continue; }
    sessions.push({ ordinal: sessions.length + 1, id: run.id, runs: [run] });
  }
  return sessions.map(session => {
    const first = session.runs[0], latest = session.runs.at(-1);
    const setup = first.setup ?? (unit?.runsIn && first.client === unit.runsIn.client ? { provider: unit.runsIn.client, account: unit.runsIn.account ?? null, model: unit.runsIn.model,
      effort: unit.runsIn.effort === 'auto' ? null : unit.runsIn.effort, effortMode: unit.runsIn.effort === 'auto' ? 'auto' : unit.runsIn.effort ? 'manual' : null, preset: unit.role,
      role: unit.role, roleName: unit.roleName ?? null, instructions: unit.instructions ?? null, worksIn: { clusterId: unit.clusterId ?? null, project: unit.scope?.kind === 'project' ? unit.scope.name : null } }
      : { provider: first.client, model: null, effort: null, effortMode: null, preset: unit?.role ?? null, role: unit?.role ?? null });
    return { ...session, setup, machine: first.machine ?? null, startedAt: first.registeredAt ?? null, state: latest.state, endedAt: latest.state === 'stopped' ? latest.endedAt ?? null : null,
      endReason: latest.state === 'stopped' ? latest.endReason ?? null : null, taskId: first.taskId ?? null, runIds: session.runs.map(run => run.id) };
  });
}

// The parts of the conversation in time order: each session's summary and brief where it started, the messages, and each turn's
// process right after the message it ended with. Messages from before the first session stay first.
export function sessionTimeline({ messages = [], sessions = [], turns = [], joins = [], pages = [] } = {}) {
  const entries = [];
  let order = 0;
  for (const session of sessions) {
    const start = at(session.startedAt) ?? 0;
    entries.push({ type: 'session', session, key: start - SLACK_MS, order: order++ });
    if (session.taskId) entries.push({ type: 'brief', session, key: start - SLACK_MS, order: order++ });
    // A run of the same session that starts on another computer says so where it starts (board 11-3b).
    for (let index = 1; index < (session.runs?.length ?? 0); index++) {
      const before = session.runs[index - 1], run = session.runs[index];
      if (before.machine && run.machine && before.machine !== run.machine) entries.push({ type: 'fresh', session, note: 'startedOn', machine: run.machine, at: run.registeredAt ?? null, key: (at(run.registeredAt) ?? 0) - 1, order: order++ });
    }
  }
  for (const message of messages) entries.push({ type: 'message', message, key: at(message.timestamp ?? message.date) ?? Number.MAX_SAFE_INTEGER, order: order++ });
  for (const turn of turns) entries.push({ type: 'turn', turn, key: (at(turn.endedAt) ?? at(turn.at) ?? Number.MAX_SAFE_INTEGER) + 1, order: order++ });
  // What a join of the agent's copy left (8-3, 8-4), at the time it happened.
  for (const join of joins) entries.push({ type: 'join', join, key: (at(join.at) ?? Number.MAX_SAFE_INTEGER) + 2, order: order++ });
  // The line a stopped run leaves when the page it served stopped with it (board 10-2).
  for (const page of pages) entries.push({ type: 'page', page, key: (at(page.at) ?? Number.MAX_SAFE_INTEGER) + 3, order: order++ });
  entries.sort((left, right) => left.key - right.key || left.order - right.order);
  // A session ended before the next one began says so on a line of its own.
  const out = [];
  for (const entry of entries) {
    if (entry.type === 'session' && entry.session.ordinal > 1) {
      const before = sessions[entry.session.ordinal - 2];
      if (before?.endedAt) out.push({ type: 'ended', session: before });
    }
    out.push(entry);
    const earlier = entry.type === 'session' && entry.session.ordinal > 1 ? sessions[entry.session.ordinal - 2] : null;
    if (entry.type === 'session' && earlier?.machine && entry.session.machine && earlier.machine !== entry.session.machine) out.push({ type: 'fresh', session: entry.session, note: 'startedOn', machine: entry.session.machine });
    else if (entry.type === 'session' && entry.session.setup?.startedFresh) out.push({ type: 'fresh', session: entry.session });
    if (entry.type === 'session' && entry.session.setup?.withoutToolServers) out.push({ type: 'fresh', session: entry.session, note: 'startedWithoutServers' });
  }
  return out;
}

// ---- the folded process under a final message
export function turnLine(turn, language) {
  const t = (key, values) => sessionText(language, key, values);
  const c = (key, values) => chatText(language, key, values);
  const tools = turn.tools?.length ?? 0, files = turn.files?.length ?? 0;
  const parts = [];
  const thought = Number.isFinite(turn.ms) && turn.ms > 0 ? t('thoughtFor', { time: shortDuration(language, turn.ms) }) : '';
  if (files) parts.push(files === 1 ? c('changedFile') : c('changedFiles', { count: files }));
  if (tools) parts.push(tools === 1 ? c('ranCommand') : c('ranCommands', { count: tools }));
  // A test in the browser folds into one line of its steps (board 4-08).
  const steps = Number.isInteger(turn.browserSteps) ? turn.browserSteps : 0;
  if (steps) parts.push(steps === 1 ? c('openedBrowserOne') : c('openedBrowser', { count: steps }));
  if (!parts.length) parts.push(thought || t('thinking'));
  let line = parts.join(', ');
  if (turn.stopped) line = t('beforeStopped', { text: line });
  else if (turn.failed) line = t('beforeFailed', { text: line });
  return upper(line);
}

export function effortChip(turn, language) {
  if (!turn?.effort) return '';
  const level = effortName(language, turn.effort);
  return turn.effortMode === 'auto' ? sessionText(language, 'autoLevel', { level }) : level;
}

export function renderTurnFold(document, turn, { language = 'en', open = false, onToggle, onFullLog } = {}) {
  const t = (key, values) => sessionText(language, key, values);
  const chip = effortChip(turn, language);
  const root = element(document, 'div', { class: `ss-turn${open ? ' open' : ''}`, 'data-turn': turn.id ?? '' });
  const took = Number.isFinite(turn.ms) && turn.ms > 0 ? shortDuration(language, turn.ms) : '';
  root.append(element(document, 'button', { type: 'button', class: 'ss-fold', 'aria-expanded': String(open), 'data-action': 'turn-process', 'aria-label': `${t('processOf')}: ${turnLine(turn, language)}`,
    onclick: () => onToggle?.(!open) }, glyph(document, open ? 'chevron' : 'right', 'ss-ic ss-chev'),
  element(document, 'span', { class: 'ss-fold-t', text: turnLine(turn, language) }),
  chip ? element(document, 'span', { class: 'ss-eff', 'data-turn-effort': turn.effort, text: chip }) : null,
  took ? element(document, 'span', { class: 'ss-time', text: took }) : null));
  if (!open) return root;
  const box = element(document, 'div', { class: 'ss-proc', 'data-turn-process': 'true' });
  if (turn.files?.length) box.append(element(document, 'div', { class: 'ss-sec', 'data-turn-files': String(turn.files.length) },
    element(document, 'p', { class: 'ss-pt' }, element(document, 'span', { text: t('filesChanged') }), element(document, 'span', { class: 'ss-n', text: String(turn.files.length) })),
    ...turn.files.map(file => element(document, 'div', { class: 'ss-pr' }, glyph(document, 'pen'), element(document, 'code', { text: file.path, title: file.path }),
      element(document, 'span', { class: 'ss-n' }, element(document, 'span', { class: 'ss-add', text: `+${file.added}` }), ...(file.removed ? [' ', element(document, 'span', { class: 'ss-del', text: `−${file.removed}` })] : []))))));
  if (turn.tools?.length) box.append(element(document, 'div', { class: 'ss-sec', 'data-turn-tools': String(turn.tools.length) },
    element(document, 'p', { class: 'ss-pt' }, element(document, 'span', { text: chatText(language, 'commands') }), element(document, 'span', { class: 'ss-n', text: String(turn.tools.length) })),
    ...turn.tools.map(tool => element(document, 'div', { class: 'ss-pr', 'data-tool-ok': String(tool.ok !== false) }, glyph(document, tool.ok === false ? 'x' : 'check', `ss-ic${tool.ok === false ? ' bad' : ''}`),
      element(document, 'code', { text: tool.command, title: tool.command }), element(document, 'span', { class: 'ss-n', text: shortDuration(language, tool.ms) })))));
  if (turn.thought || Number.isFinite(turn.ms)) box.append(element(document, 'div', { class: 'ss-sec ss-think' },
    element(document, 'p', { class: 'ss-pt' }, element(document, 'span', { text: t('thinking') }), element(document, 'span', { class: 'ss-n', text: shortDuration(language, turn.ms) })),
    turn.thought ? element(document, 'p', { class: 'ss-pp', text: turn.thought }) : null));
  box.append(element(document, 'div', { class: 'ss-sec' }, element(document, 'button', { type: 'button', class: 'ss-plink', 'data-action': 'full-log', onclick: onFullLog },
    element(document, 'span', { text: t('fullLog') }), glyph(document, 'right'))));
  root.append(box);
  return root;
}

// The time a turn has run, "4 min 12 s" (board 4-03e); under a minute nothing is said.
export function elapsedText(language, ms) {
  if (!Number.isFinite(ms) || ms < 60000) return '';
  const minutes = Math.floor(ms / 60000), seconds = Math.floor(ms % 60000 / 1000);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

// `step` is what runs now (board 4-03d): its words in place of "Thinking", and the steps the turn has taken from the second on, at the right.
export function renderLiveFold(document, language, { elapsed = null, step = null, steps = 0 } = {}) {
  const time = elapsedText(language, elapsed), said = step ? stepText(language, step) : '';
  return element(document, 'div', { class: 'ss-turn ss-now', 'data-turn-live': 'true' }, element(document, 'span', { class: 'ss-fold ss-now', role: 'status', ...(said ? { 'data-live-step': step.kind } : {}) },
    glyph(document, 'spin', 'ss-ic ss-spin'), element(document, 'span', { class: 'ss-fold-t', text: said || sessionText(language, 'thinkingLive'), ...(said ? { title: said } : {}) }),
    said ? null : element(document, 'span', { class: 'ss-dots', 'aria-hidden': 'true', text: '•••' }),
    said && steps >= 2 ? element(document, 'span', { class: 'ss-time', 'data-live-steps': String(steps), text: sessionText(language, 'stepCount', { count: steps }) }) : null),
  // How long the turn has run is its own plain line under the fold, no mark (board 4-03e).
  time ? element(document, 'span', { class: 'ss-line ss-elapsed', 'data-live-elapsed': 'true', text: time }) : null);
}

// The agent is writing its reply (board 4-03c): its bubble with three dots, in place of the folded line.
export function renderAnswering(document, language, name) {
  return element(document, 'article', { class: 'bubble ss-answering', 'data-own': 'false', 'data-turn-live': 'answering' },
    element(document, 'p', { class: 'bubble-meta' }, element(document, 'strong', { class: 'bubble-from', text: name })),
    element(document, 'p', { class: 'ss-dots-row' }, element(document, 'span', { class: 'ss-dots3', role: 'status', 'aria-label': sessionText(language, 'answeringRow') }, element(document, 'i'), element(document, 'i'), element(document, 'i'))));
}

// The line a stopped session leaves when the page it served went with it, and Resume under it where the session can be resumed (board 10-2).
export function renderPageLine(document, language, { onResume = null } = {}) {
  const line = renderStateLine(document, { kind: 'stopped', plain: chatText(language, 'pageWent'), actions: [] }, () => {}, { language });
  line.setAttribute('data-page-went', 'true');
  if (!onResume) return line;
  return element(document, 'div', { class: 'ss-page', 'data-page-line': 'true' }, line,
    element(document, 'div', { class: 'ss-page-act' }, element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'session-resume', onclick: () => onResume() },
      glyph(document, 'play', 'ss-ic'), element(document, 'span', { text: sessionText(language, 'resume') }))));
}

export function renderEnded(document, session, language) {
  const time = formatClock(language, session.endedAt);
  const byPerson = session.endReason === 'native-acknowledged' || session.endReason === 'stopped-by-person';
  return element(document, 'div', { class: 'ss-div', role: 'separator', 'data-session-ended': String(session.ordinal), text: sessionText(language, byPerson ? 'endedStopped' : 'endedPlain', { n: session.ordinal, time }) });
}

const INFO = 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 8v.01';
const DEVICES = 'M3 5h13v10H3zM8 19h4M10 15v4M18 9h3v11h-3z';
export function renderFresh(document, session, language, note = 'startedFresh', { machine = '' } = {}) {
  const words = note === 'startedFresh' ? chatText(language, 'newSession') : note === 'startedOn' ? chatText(language, 'newSessionOn', { machine }) : sessionText(language, note);
  return element(document, 'div', { class: 'ss-line', role: 'note', 'data-session-fresh': String(session.ordinal), 'data-session-note': note },
    pathIcon(document, INFO, 'ss-ic'), element(document, 'span', { text: words, ...(note === 'startedOn' ? {} : { title: sessionText(language, note) }) }));
}

// A day line between the messages of two days (board 4-06a): Yesterday, Today, or the date.
export function renderDayLine(document, label) {
  return element(document, 'div', { class: 'hv-date', role: 'separator', 'data-day-line': 'true', text: label });
}

// ---- the brief handed to an agent: the first thing in its session
export function renderBrief(document, task, { language = 'en', from = '', open = false, onToggle, at: time = null } = {}) {
  const t = (key, values) => sessionText(language, key, values);
  const text = String(task.request ?? task.body ?? '').replace(/\r\n/g, '\n').trim();
  const paragraphs = text.split(/\n{2,}/).map(part => part.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const shown = open ? paragraphs : paragraphs.slice(0, 3);
  const number = String(task.number ?? task.id?.split(':').at(-1) ?? '').replace(/^0+(?=\d)/, '');
  const root = element(document, 'section', { class: 'ss-brief', 'data-brief': task.id ?? '' },
    element(document, 'div', { class: 'ss-from' }, element(document, 'span', { class: 'ss-fav' }, glyph(document, 'agent')),
      element(document, 'span', { class: 'ss-fw', text: t('handedBrief', { name: from }) }), time ? element(document, 'span', { class: 'ss-time', text: formatClock(language, time) }) : null),
    element(document, 'p', { class: 'ss-bt-title', text: number ? t('taskTitle', { number, title: task.title ?? '' }) : task.title ?? '' }),
    element(document, 'div', { class: 'ss-bt' }, ...shown.map(part => element(document, 'p', { text: part }))));
  if (paragraphs.length > 3 || open) root.append(element(document, 'button', { type: 'button', class: 'ss-bl', 'aria-expanded': String(open), 'data-action': 'whole-brief', onclick: () => onToggle?.(!open) },
    element(document, 'span', { text: open ? t('showLess') : t('showBrief') }), glyph(document, 'chevron', `ss-ic ss-chev${open ? ' up' : ''}`)));
  return root;
}

// ---- the state line above the message box: one state, its one action
const STATE_ICON = { starting: 'spin', cutoff: 'stop', quiet: 'clock', working: 'spin', waiting: 'hand', stopped: 'stop', failed: 'alert', signedout: 'signin', signingin: 'spin', limit: 'clock', limitwait: 'clock', away: 'away' };

const CAUSE_KEYS = Object.freeze({ client_not_found: 'causeNotFound', network_unavailable: 'causeNetwork', folder_missing: 'causeFolder', client_exited: 'causeExited', client_outdated: 'causeOutdated', service_restarted: 'causeRestarted' });
// The oldest versions ONEM1ND was tried with.
const NEEDED = Object.freeze({ claude: '2.1.318', codex: '0.169.0' });

// `machine` names the computer the session runs on when it is not this one (B21e).
export function stateLineModel(live, { language = 'en', providerName = id => id, now = Date.now(), alternative = null, signingIn = false, waitingReset = false, machine = null, phone = false } = {}) {
  if (!live) return null;
  const t = (key, values) => sessionText(language, key, values);
  const clock = value => value ? formatClock(language, value) : '';
  const provider = providerName(live.client);
  // The program is being started (board 4-03b): a plain line with the ring. The field's Stop cancels the start; the phone has no field, so it has the action here.
  if (live.kind === 'working' && live.phase === 'starting') return { kind: 'starting', plain: t('starting', { provider }), actions: phone ? [{ id: 'stop-start', label: t('stop'), icon: 'stop' }] : [] };
  // A restart cut the command the session ran (board 11-4): one plain line; Resume all is in the banner and the bar menu.
  if (live.kind === 'stopped' && live.cut?.kind === 'command' && live.cut.what) return { kind: 'cutoff', plain: t('cutOffBy', { what: live.cut.what }), actions: [] };
  // A turn that has said nothing for a while says for how long, with Stop and Keep waiting (N8).
  if (live.kind === 'working' && live.quiet) {
    const since = at(live.at), minutes = since === null ? 1 : Math.max(1, Math.round((now - since) / 60000));
    // The board's silent turn has the one action; Stop is the Send button of the field (4-14b).
    return { kind: 'quiet', closable: true, title: t('quiet', { duration: shortDuration(language, minutes * 60000) }), detail: t('quietDetail'),
      actions: [{ id: 'keep-waiting', label: t('keepWaiting'), primary: true }] };
  }
  if (live.kind === 'working') {
    const since = at(live.at), minutes = since === null ? null : Math.max(1, Math.round((now - since) / 60000));
    const title = machine ? (minutes ? t('workingOn', { machine, duration: shortDuration(language, minutes * 60000) }) : t('workingNowOn', { machine }))
      : minutes ? t('working', { duration: shortDuration(language, minutes * 60000) }) : t('workingNow');
    return { kind: 'working', title, detail: live.detail || t('workingDetail'),
      actions: [{ id: 'stop', label: t('stop'), icon: 'stop' }] };
  }
  if (live.kind === 'waiting') return { kind: 'waiting', plain: chatText(language, 'waitingForYou'), title: live.at ? t('waitingSince', { time: clock(live.at) }) : t('waitingDetail'), detail: live.title || t('waitingDetail'),
    actions: [{ id: 'go-to-ask', label: t('goToAsk'), primary: true }] };
  if (live.kind === 'stopped') return { kind: 'stopped', closable: true, title: t('sessionStopped'),
    detail: live.detail === 'native-acknowledged' || live.detail === 'stopped-by-person' ? t('stoppedByYou') : t('stoppedOther'), actions: [{ id: 'resume', label: t('resume'), primary: true, icon: 'play' }] };
  // A failure the service could name says its cause; a program that is not there is solved in Settings, the rest by trying again.
  if (live.kind === 'failed') return { kind: 'failed', closable: true, title: live.at ? t('failedAt', { time: clock(live.at) }) : t('failed'),
    detail: t(CAUSE_KEYS[live.detail] ?? 'failedDetail', { provider, version: NEEDED[live.client] ?? '' }),
    actions: [live.detail === 'client_not_found' ? { id: 'open-settings', label: t('openSettings'), primary: true }
      : { id: 'retry', label: t('retry'), primary: true, icon: 'refresh' }] };
  if (live.kind === 'signedout' && signingIn) return { kind: 'signingin', title: t('signingIn', { provider }), detail: t('signingInDetail'), actions: [{ id: 'sign-in-cancel', label: t('cancel') }] };
  if (live.kind === 'signedout') return { kind: 'signedout', closable: true, title: t('signedOutTitle'), detail: t('signedOutDetail', { provider }), actions: [{ id: 'sign-in', label: t('signIn'), primary: true, icon: 'signin' }] };
  if (live.kind === 'limit' && waitingReset && live.resetAt) return { kind: 'limitwait', plain: chatText(language, 'limitWaiting', { provider, time: clock(live.resetAt) }), title: t('waitingReset', { time: clock(live.resetAt) }), detail: t('waitingResetDetail'), actions: [] };
  if (live.kind === 'limit') return { kind: 'limit', two: true, title: live.at ? t('limitAt', { provider, time: clock(live.at) }) : t('limitNow', { provider }),
    detail: live.resetAt ? t('limitResets', { time: clock(live.resetAt) }) : t('limitUnknown'),
    actions: [...(alternative ? [{ id: 'go-on', label: t('goOnWith', { provider: alternative.title }), value: alternative.id }] : []),
      { id: 'wait', label: live.resetAt ? t('waitUntil', { time: clock(live.resetAt) }) : t('wait'), primary: true }] };
  return null;
}

// A stopped, failed, signed-out or silent turn is a bubble with a plain mark, its action and a close (board 4-14). `onClose` is passed
// where the bubble may be closed; `language` names the close button.
export function renderStateLine(document, line, onAction, { onClose = null, language = 'en' } = {}) {
  if (!line) return null;
  // Waiting for you or for the limit to reset is one plain line, a mark and the words, under what it waits on (board 4-03f, 4-03g). Where
  // there is an action (the ask above) the whole line does it.
  if (line.plain) {
    const action = line.actions?.[0] ?? null;
    const mark = line.kind === 'waiting' ? element(document, 'span', { class: 'o-mark waiting', 'aria-hidden': 'true' }) : line.kind === 'away' ? pathIcon(document, DEVICES, 'ss-ic') : line.kind === 'starting' ? element(document, 'span', { class: 'spinner ss-ring', 'aria-hidden': 'true' }) : glyph(document, STATE_ICON[line.kind] ?? 'clock', 'ss-ic');
    const attributes = { class: `ss-state plain ${line.kind}`, role: 'status', 'data-session-state': line.kind, title: line.detail ?? '' };
    if (!action) return element(document, 'div', attributes, mark, element(document, 'span', { class: 'ss-st', text: line.plain }));
    if (line.kind !== 'waiting') return element(document, 'div', attributes, mark, element(document, 'span', { class: 'ss-st', text: line.plain }),
      element(document, 'span', { class: 'ss-sa' }, ...line.actions.map(item => element(document, 'button', { type: 'button', class: `o-btn${item.primary ? ' primary' : ''}`, 'data-action': `session-${item.id}`, onclick: () => onAction(item) }, item.label))));
    return element(document, 'button', { ...attributes, type: 'button', role: null, 'data-action': `session-${action.id}`, onclick: () => onAction(action) }, mark, element(document, 'span', { class: 'ss-st', text: line.plain }));
  }
  const root = element(document, 'div', { class: `ss-state ${line.kind}${line.two ? ' two' : ''}`, role: 'status', 'data-session-state': line.kind },
    element(document, 'span', { class: 'ss-si' }, line.kind === 'stopped' ? element(document, 'span', { class: 'o-mark stopped', 'aria-hidden': 'true' })
      : glyph(document, STATE_ICON[line.kind] ?? 'alert', `ss-ic${['working', 'signingin'].includes(line.kind) ? ' ss-spin' : ''}`)),
    element(document, 'span', { class: 'ss-rt' }, element(document, 'span', { class: 'ss-st', text: line.title, title: line.title }), element(document, 'span', { class: 'ss-sd', text: line.detail, title: line.detail })));
  const closable = Boolean(line.closable && onClose);
  if (line.actions.length || closable) root.append(element(document, 'span', { class: 'ss-sa' }, ...line.actions.map(action => element(document, 'button', { type: 'button',
    class: `o-btn${action.primary ? ' primary' : ''}`, 'data-action': `session-${action.id}`, onclick: () => onAction(action) }, action.label)),
  closable ? element(document, 'button', { type: 'button', class: 'ss-close', 'data-action': 'session-close', 'aria-label': sessionText(language, 'closeBubble'), title: sessionText(language, 'closeBubble'), onclick: () => onClose() }, glyph(document, 'x')) : null));
  return root;
}
