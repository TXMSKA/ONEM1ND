import { element, pathIcon } from './components.mjs';

// The notices base (task 070, B21c, board row 13, frame 13.1 "which kind when"). One kind per situation, in one place, and each
// says what happened and offers its way out:
// - banner: a lasting condition of the whole app (the service stopped, no connection, the host computer away), under the bar,
//   one at a time in that order, leaving by itself when the condition ends;
// - toast: a passing result, or an error one action can fix, bottom right, up to three; a result leaves after 6 s, an error
//   stays until answered or closed;
// - state: the trouble of one session, its state line in its conversation and the mark on its row (B21b);
// - ask: a choice only the person can make, a conflict included (B21a);
// - modal: only to confirm something that cannot be undone; anything else acts at once and offers Undo in its toast;
// - system: a notification of the computer when something waits and the app is not in front, grouped after the first, with the
//   count on the taskbar and the bar.

export const RESULT_MS = 6000;
export const TOASTS_SHOWN = 3;
export const BANNER_ORDER = Object.freeze(['service', 'offline', 'host', 'restart']);

const COPY = {
  offlineTitle: ['No internet connection since {time}', 'Sin conexión a internet desde las {time}'],
  offlineDetail: ['Sessions on online providers wait and go on when it returns. Local models keep working.', 'Las sesiones con proveedores en línea esperan y siguen cuando vuelve. Los modelos locales siguen funcionando.'],
  offlineNow: ['No internet connection', 'Sin conexión a internet'],
  retryNow: ['Retry now', 'Reintentar ahora'],
  hostTitle: ['{host}, the device that hosts this M1ND, has not answered since {time}', '{host}, el dispositivo que aloja este M1ND, no responde desde las {time}'],
  hostTitleNow: ['{host}, the device that hosts this M1ND, does not answer', '{host}, el dispositivo que aloja este M1ND, no responde'],
  hostDetail: ['This device keeps working on its own copy. The changes are shared when {host} is back or another device hosts.', 'Este dispositivo sigue trabajando con su propia copia. Los cambios se comparten cuando {host} vuelve u otro dispositivo aloja.'],
  hostHere: ['Host here', 'Alojar aquí'],
  close: ['Close', 'Cerrar'],
  // After a restart (board 11-4): the agents the service found cut, and Resume all.
  restartedTitle: ['The service restarted.', 'El servicio se reinició.'],
  restartedOne: ['1 agent cut off: {names}.', '1 agente interrumpido: {names}.'],
  restartedMany: ['{count} agents cut off: {names}.', '{count} agentes interrumpidos: {names}.'],
  restartedMore: ['{count} agents cut off: {names} and {more} more.', '{count} agentes interrumpidos: {names} y {more} más.'],
  resumeAll: ['Resume all', 'Reanudar todo'],
  notifyOne: ['{who} asks {what}', '{who} pide {what}'],
  notifyMany: ['{count} asks wait in ONEM1ND', '{count} solicitudes esperan en ONEM1ND'],
  notifyMore: ['And {count} more', 'Y {count} más'],
  open: ['Open', 'Abrir'],
  openWaiting: ['Open Waiting', 'Abrir Pendientes'],
  // The notification of the computer for a session that finished, failed or needs an answer (board 11-2a..d).
  kindDone: ['{who} finished', '{who} terminó'],
  kindFailed: ['{who} failed', '{who} falló'],
  kindNeeds: ['{who} needs you', '{who} necesita respuesta'],
  noticesFrom: ['{count} notices from {project}', '{count} avisos de {project}'],
  noticesMixed: ['{count} notices in ONEM1ND', '{count} avisos en ONEM1ND'],
  trayWorking: ['Working', 'Trabajando'],
  trayWaiting: ['Questions waiting', 'Preguntas en espera'],
  trayQuit: ['Quit', 'Salir'],
  agentsNone: ['No agents working', 'Ningún agente trabajando'],
  agentsOne: ['1 agent working', '1 agente trabajando'],
  agentsMany: ['{count} agents working', '{count} agentes trabajando'],
  questionsNone: ['No questions waiting', 'Ninguna pregunta en espera'],
  questionsOne: ['1 question waiting', '1 pregunta en espera'],
  questionsMany: ['{count} questions waiting', '{count} preguntas en espera'],
  notifyMoreKinds: ['And {count} more.', 'Y {count} más.'],
};

export function noticeText(language, key, values = {}) {
  const entry = COPY[key];
  if (!entry) throw new Error(`Unknown notice copy: ${key}`);
  return entry[language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}

// ---- the rule: which kind for which situation
// `situation.kind`: service, offline, host (lasting, app-wide); result, error (passing); session (one session's trouble);
// choice, conflict (only the person decides); confirm (with `irreversible`); waiting (with `inFront`).
export function noticeKind(situation = {}) {
  const kind = situation.kind;
  if (BANNER_ORDER.includes(kind)) return 'banner';
  if (kind === 'result') return 'toast';
  if (kind === 'error') return situation.recoverable === false ? 'state' : 'toast';
  if (kind === 'session') return 'state';
  if (kind === 'choice' || kind === 'conflict') return 'ask';
  if (kind === 'confirm') return situation.irreversible === true ? 'modal' : null;
  if (kind === 'waiting') return situation.inFront === false ? 'system' : null;
  return null;
}

// ---- banner: one at a time, the first condition that holds in this order
export function pickBanner(conditions = {}) {
  for (const kind of BANNER_ORDER) if (conditions[kind]) return { kind, ...conditions[kind] };
  return null;
}

const GLYPH = {
  power: 'M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0',
  nowifi: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5v.01M3 3l18 18',
  computer: 'M3 5h18v11H3zM8 20h8M12 16v4',
  sync: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  check: 'M5 12l4.5 4.5L19 7',
  alert: 'M12 4 2.5 20h19zM12 10v4.5M12 17.2v.01',
  x: 'M6 6l12 12M18 6 6 18',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  spin: 'M12 3a9 9 0 1 0 9 9',
};
export const noticeGlyph = (document, name, className = 'nb-ic') => pathIcon(document, GLYPH[name] ?? GLYPH.alert, className);

// `banner`: { kind, tone ('error' or ''), icon, title, detail, actions: [{ id, label, primary, run, disabled }], attributes, copyAttributes }.
export function renderBanner(document, banner) {
  const node = element(document, 'div', { class: `nb-banner${banner.tone ? ' ' + banner.tone : ''}`, role: banner.tone === 'error' ? 'alert' : 'status', 'data-banner': banner.kind, ...(banner.attributes ?? {}) },
    element(document, 'span', { class: `nb-bi${banner.busy ? ' busy' : ''}`, 'aria-hidden': 'true' }, noticeGlyph(document, banner.busy ? 'spin' : banner.icon ?? 'alert')),
    element(document, 'div', { class: 'nb-bt', ...(banner.copyAttributes ?? {}) }, element(document, 'p', { class: 'nb-btt', text: banner.title }),
      banner.detail ? element(document, 'p', { class: 'nb-btd', text: banner.detail }) : null));
  const actions = element(document, 'div', { class: 'nb-ba' });
  for (const action of banner.actions ?? []) actions.append(element(document, 'button', { type: 'button', class: `btn o-btn${action.primary ? ' primary' : ''}`, 'data-action': action.id,
    text: action.label, disabled: action.disabled ? '' : null, onclick: action.run }));
  if (actions.children?.length ?? actions.childNodes?.length) node.append(actions);
  return node;
}

// A lasting condition as a floating notice (board dv-kit.mjs:183-185, frames 11-3a and 11-4): the same card as a toast, bottom right,
// the first of the stack. It keeps the banner's data (kind, attributes, copy) so the screen and the tests find it as before; a
// busy condition has the toast's spinner, and it has no close button: it leaves when the condition ends.
export function bannerToast(banner) {
  const actions = (banner.actions ?? []).map(action => ({ id: action.id, label: action.label, run: action.run,
    className: `btn o-btn nb-act${action.primary ? ' is-primary' : ''}`, attributes: action.disabled ? { disabled: '' } : {} }));
  return { key: `banner:${banner.kind}`, tone: banner.busy ? 'slow' : 'error', title: banner.title, detail: banner.detail ?? '',
    className: `nb-banner-toast${banner.tone === 'warning' ? ' warning' : ''}`, action: actions[0], more: actions.slice(1),
    attributes: { 'data-banner': banner.kind, ...(banner.attributes ?? {}) }, wordsAttributes: banner.copyAttributes ?? {}, ...(banner.onClose ? { onClose: banner.onClose } : {}) };
}

// ---- toasts: a passing result or an error with one action; newest at the bottom; up to three
// A toast: { key, tone: 'result' | 'error' | 'slow', at, until, title, detail, action: { id, label, run, className, icon }, attributes, onClose }.
export function liveToasts(toasts = [], now = Date.now()) {
  const live = toasts.filter(toast => toast.tone !== 'result' || (toast.until ?? (toast.at ?? 0) + RESULT_MS) > now);
  // Up to three: the oldest results leave first, an error or a request still waiting stays.
  while (live.length > TOASTS_SHOWN) {
    const index = live.findIndex(toast => toast.tone === 'result');
    live.splice(index >= 0 ? index : 0, 1);
  }
  return live;
}

export function resultUntil(at, until = null) {
  return typeof until === 'number' ? Math.min(until, at + RESULT_MS) : at + RESULT_MS;
}

export function renderToast(document, toast, { language = 'en' } = {}) {
  const error = toast.tone === 'error', slow = toast.tone === 'slow';
  const node = element(document, 'div', { class: `nb-toast${error ? ' error' : slow ? ' slow' : ''}${toast.className ? ` ${toast.className}` : ''}`, role: error ? 'alert' : 'status', 'data-toast': toast.tone,
    ...(toast.attributes ?? {}) });
  // The check or the alert mark is drawn by the stylesheet, so the words are the toast's first child and read first.
  if (slow) node.append(element(document, 'span', { class: 'spinner nb-spin', 'aria-hidden': 'true' }));
  const words = element(document, 'div', { class: 'nb-tt', ...(toast.wordsAttributes ?? {}) }, element(document, 'strong', { text: toast.title, ...(toast.titleAttributes ?? {}) }));
  if (toast.detail) words.append(element(document, 'p', { text: toast.detail, ...(toast.detailAttributes ?? {}) }));
  node.append(words);
  for (const action of [toast.action, ...(toast.more ?? [])].filter(Boolean)) {
    node.append(element(document, 'button', { type: 'button', class: action.className ?? 'btn o-btn nb-act', 'data-action': action.id, ...(action.attributes ?? {}), onclick: action.run,
      ...(action.icon ? {} : { text: action.label }) }, action.icon ? [noticeGlyph(document, action.icon), action.label] : null));
  }
  if (toast.onClose) {
    node.append(element(document, 'button', { type: 'button', class: `btn quiet nb-x${toast.closeClass ? ` ${toast.closeClass}` : ''}`, 'data-action': toast.closeAction ?? 'close-toast',
      ...(toast.closeAttributes ?? {}), 'aria-label': noticeText(language, 'close'), title: noticeText(language, 'close'), onclick: toast.onClose }, noticeGlyph(document, 'x')));
  }
  return node;
}

// ---- modal: only to confirm what cannot be undone. Anything else acts at once.
export function confirmIrreversible(document, show, spec) {
  if (spec.irreversible !== true) { Promise.resolve().then(() => spec.onConfirm?.()).catch(() => {}); return null; }
  const dialog = show(document, spec);
  dialog?.setAttribute?.('data-irreversible', 'true');
  const confirm = dialog?.querySelector?.('.dialog-actions .primary, .o-acts .primary');
  if (confirm && spec.danger !== false) confirm.className = `${confirm.className} danger nb-danger`;
  return dialog;
}

// ---- tray counts: what the icon of the computer's tray says (board 11-1a..d). `sessions` are { status } rows, `asks` the pending
// asks ({ state } or none). Working is the sessions at work; waiting is the questions that need the person.
export function trayCounts({ sessions = [], asks = [] } = {}) {
  const count = list => Array.isArray(list) ? list.length : Math.max(0, Math.trunc(Number(list)) || 0);
  const working = Array.isArray(sessions) ? sessions.filter(row => row?.status === 'working').length : count(sessions);
  const waiting = Array.isArray(asks) ? asks.filter(row => (row?.state ?? 'pending') === 'pending').length : count(asks);
  return { working, waiting };
}

// The words under the icon: "2 agents working, 1 question waiting" (board 11-1a..d).
export function trayTooltip(language, { working = 0, waiting = 0 } = {}) {
  const agents = noticeText(language, working === 0 ? 'agentsNone' : working === 1 ? 'agentsOne' : 'agentsMany', { count: working });
  const questions = noticeText(language, waiting === 0 ? 'questionsNone' : waiting === 1 ? 'questionsOne' : 'questionsMany', { count: waiting });
  return `${agents}, ${questions.charAt(0).toLowerCase()}${questions.slice(1)}`;
}

const KIND_KEY = Object.freeze({ done: 'kindDone', failed: 'kindFailed', needs: 'kindNeeds' });
const kindTitle = (language, item) => noticeText(language, KIND_KEY[item.kind], { who: item.who });

// ---- system notification: when something waits and the app is not in front. The first item is told on its own; what follows
// while the app stays behind is grouped into one notification that replaces it. The taskbar carries the count.
// `state` keeps what was told; `items` are the pending asks with { id, who, what }.
export function systemNotice(state, items = [], { inFront = true, language = 'en' } = {}) {
  const seen = state.seen ?? new Set();
  const fresh = items.filter(item => !seen.has(item.id));
  for (const item of items) seen.add(item.id);
  state.seen = seen;
  const badge = items.length;
  if (inFront) { state.told = 0; return { notice: null, badge }; }
  if (!fresh.length) return { notice: null, badge };
  state.told = (state.told ?? 0) + fresh.length;
  // Finished, failed and needs-you items (an item with a `kind`) tell their own words; the others are asks and keep theirs.
  const kinded = items.filter(item => KIND_KEY[item.kind]);
  if (kinded.length === items.length && kinded.length) {
    if (state.told === 1 && items.length === 1) {
      const [item] = items;
      return { badge, notice: { tag: 'onem1nd-waiting', kind: item.kind, title: kindTitle(language, item), body: item.detail ?? '', action: noticeText(language, 'open'), target: item.target ?? item.id } };
    }
    const projects = [...new Set(items.map(item => item.project ?? ''))];
    const project = projects.length === 1 && projects[0] ? projects[0] : '';
    const shown = items.slice(0, 3);
    const phrases = shown.map(item => kindTitle(language, item)).join(', ') + '.';
    const more = items.length > shown.length ? ' ' + noticeText(language, 'notifyMoreKinds', { count: items.length - shown.length }) : '';
    return { badge, notice: { tag: 'onem1nd-waiting', title: project ? noticeText(language, 'noticesFrom', { count: items.length, project }) : noticeText(language, 'noticesMixed', { count: items.length }),
      body: phrases + more, action: noticeText(language, 'open'), target: project ? `project:${project}` : 'waiting', grouped: true } };
  }
  if (state.told === 1 && items.length === 1) {
    const [item] = fresh;
    return { badge, notice: { tag: 'onem1nd-waiting', title: item.title ?? noticeText(language, 'notifyOne', { who: item.who, what: item.what }), body: item.detail ?? '', action: noticeText(language, 'open'), target: item.id } };
  }
  const shown = items.slice(0, 3);
  return { badge, notice: { tag: 'onem1nd-waiting', title: noticeText(language, 'notifyMany', { count: items.length }),
    lines: [...shown.map(item => `${item.who}: ${item.what}`), ...(items.length > shown.length ? [noticeText(language, 'notifyMore', { count: items.length - shown.length })] : [])],
    body: '', action: noticeText(language, 'openWaiting'), target: 'waiting', grouped: true } };
}
