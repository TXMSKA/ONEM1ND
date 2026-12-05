import { element, pathIcon } from './components.mjs';
import { askIcon, askText, clockText } from './ask-card.mjs';

// The phone page (task 070, B21e, board row 15, frames 15.16 to 15.28), served by the service to a paired phone. Two tabs, Chats and
// Waiting; rooms are rows; a conversation opens with its header and a way back; asks are answered here except the ones the computer
// answers (Always, a plan, a push, a join request), which say so in a plain sentence; a session stops and resumes here; without a
// connection a banner says since when. Pairing is the same act as a computer joining: the phone asks, shows a code, and is let in
// on the computer beside the same code.

const P = {
  chats: 'M5 6h14v9H8l-3 3z',
  waiting: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v8M14 12V6.5a1.5 1.5 0 0 1 3 0V15c0 4-2.5 6-6 6',
  back: 'M15 6l-6 6 6 6',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  computer: 'M3 5h18v11H3zM8 20h8M12 16v4',
  right: 'M9 6l6 6-6 6',
  spin: 'M12 3a9 9 0 1 1-9 9',
  nowifi: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5v.01M3 3l18 18',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7',
};
export const phoneGlyph = (document, name, className = 'icon') => pathIcon(document, P[name] ?? P.right, className);

const COPY = {
  chats: ['Chats', 'Chats'], waiting: ['Pending', 'Pendientes'],
  waitingPill: ['{count} waiting', '{count} pendientes'],
  note: ['New conversations, rooms and the map are on the computer.', 'Las conversaciones nuevas, las salas y el mapa están en la computadora.'],
  back: ['Back to the chats', 'Volver a los chats'],
  search: ['Search', 'Buscar'],
  asksOne: ['1 ask, oldest first', '1 solicitud, la más antigua primero'],
  asksMany: ['{count} asks, oldest first', '{count} solicitudes, la más antigua primero'],
  onComputer: ['Answered on the computer', 'Se responde en la computadora'],
  rowSub: ['{who} on {machine}, {age}', '{who} en {machine}, {age}'],
  rowSubHere: ['{who}, {age}', '{who}, {age}'],
  emptyTitle: ['Nothing waits on you.', 'No hay nada pendiente de respuesta.'],
  emptyHint: ['Asks from agents appear here and in their conversation.', 'Las solicitudes de los agentes aparecen aquí y en su conversación.'],
  planOnly: ['A plan is edited and run on the computer. It waits there, in Waiting.', 'Un plan se edita y se ejecuta en la computadora. Espera allí, en Pendientes.'],
  pushOnly: ['A push is answered on the computer. It waits there, in Waiting.', 'Un envío al repositorio se responde en la computadora. Espera allí, en Pendientes.'],
  alwaysOnly: ['Always allowing a command is set on the computer.', 'Permitir siempre un comando se configura en la computadora.'],
  joinOnly: ['A device asking to join is let in on the computer. It waits there, in Waiting.', 'Un dispositivo que pide unirse se deja entrar en la computadora. Espera allí, en Pendientes.'],
  otherOnly: ['This ask is answered on the computer. It waits there, in Waiting.', 'Esta solicitud se responde en la computadora. Espera allí, en Pendientes.'],
  offlineTitle: ['No connection to {host} since {time}', 'Sin conexión con {host} desde las {time}'],
  offlineTitleNow: ['No connection to {host}', 'Sin conexión con {host}'],
  offlineDetail: ['What shows is from {time}. Answers wait and are sent when it is back.', 'Lo que se muestra es de las {time}. Las respuestas esperan y se envían cuando vuelva.'],
  offlineDetailNow: ['Answers wait and are sent when it is back.', 'Las respuestas esperan y se envían cuando vuelva.'],
  retry: ['Retry', 'Reintentar'],
  pairTitle: ['Asking {host} to let this phone in', 'Pidiendo a {host} que deje entrar a este teléfono'],
  pairEndedTitle: ['Pairing ended', 'Emparejamiento finalizado'],
  pairTitleAny: ['Asking the computer to let this phone in', 'Pidiendo a la computadora que deje entrar a este teléfono'],
  pairHint: ['Compare this code with the one on {host}, and approve it there.', 'Comparar este código con el de {host}, y aprobarlo allí.'],
  pairHintAny: ['Compare this code with the one on the computer, and approve it there.', 'Comparar este código con el de la computadora, y aprobarlo allí.'],
  pairWait: ['Waiting for an answer, open until {time}', 'Esperando una respuesta, abierto hasta las {time}'],
  pairAsking: ['Asking to connect', 'Pidiendo conectarse'],
  cancel: ['Cancel', 'Cancelar'],
  pairDeclined: ['{host} declined this phone.', '{host} rechazó este teléfono.'],
  pairExpired: ['The request expired before {host} answered.', 'La solicitud venció antes de que {host} respondiera.'],
  pairCancelled: ['The request was cancelled.', 'La solicitud se canceló.'],
  pairClosed: ['Adding a phone is not open on the computer. It opens from Settings, Devices, Add device.', 'Agregar un teléfono no está abierto en la computadora. Se abre en Ajustes, Dispositivos, Agregar dispositivo.'],
  pairFailed: ['The phone could not reach the computer.', 'El teléfono no pudo comunicarse con la computadora.'],
  askAgain: ['Retry', 'Reintentar'],
  code: ['Verification code', 'Código de verificación'],
  minutes: ['{count} min', '{count} min'], hours: ['{count} h', '{count} h'], now: ['now', 'ahora'],
};

export function phoneText(language, key, values = {}) {
  const pair = COPY[key];
  if (!pair) throw new Error(`Unknown phone copy: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}

const codeText = value => String(value ?? '').replace(/^(\d{3})(\d{3})$/, '$1 $2');

// ---- pairing, on the phone: the same code as on the computer
export function renderPhonePairing(document, { language = 'en', host = '', verification = '', expiresAt = null, state = 'waiting', busy = false, mark = null, onCancel, onAgain } = {}) {
  const t = (key, values) => phoneText(language, key, values);
  const named = host ? { host } : null;
  const gate = element(document, 'div', { class: 'ph-gate', 'data-phone-pairing': state }, mark,
    element(document, 'h1', { class: 'ph-gt', text: state === 'waiting' || state === 'asking' ? (named ? t('pairTitle', named) : t('pairTitleAny')) : t('pairEndedTitle') }));
  if (state === 'waiting' || state === 'asking') {
    gate.append(element(document, 'p', { class: 'ph-gp', text: named ? t('pairHint', named) : t('pairHintAny') }));
    if (verification) gate.append(element(document, 'div', { class: 'ask-vcode ph-code', 'data-verification': 'true' }, element(document, 'span', { class: 'ask-vl', text: t('code') }),
      element(document, 'span', { class: 'ask-vc', text: codeText(verification) })));
    gate.append(element(document, 'p', { class: 'ph-wait', role: 'status' }, phoneGlyph(document, 'spin', 'icon ph-spin'),
      element(document, 'span', { text: verification && expiresAt ? t('pairWait', { time: clockText(language, expiresAt) }) : t('pairAsking') })));
    gate.append(element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'phone-pair-cancel', text: t('cancel'), disabled: busy ? '' : null, onclick: () => onCancel?.() }));
  } else {
    const key = { declined: 'pairDeclined', expired: 'pairExpired', cancelled: 'pairCancelled', closed: 'pairClosed' }[state] ?? 'pairFailed';
    gate.append(element(document, 'p', { class: 'ph-gp', role: 'status', 'data-phone-pair-end': state, text: t(key, { host: host || (language === 'es' ? 'la computadora' : 'the computer') }) }),
      element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'phone-pair-again', text: t('askAgain'), disabled: busy ? '' : null, onclick: () => onAgain?.() }));
  }
  return gate;
}

// ---- the frame: the app bar, the two tabs
export function renderPhoneBar(document, { language = 'en', title = '', waiting = 0, mark = null, onWaiting } = {}) {
  return element(document, 'header', { class: 'ph-top', 'data-phone-bar': 'true' }, mark,
    element(document, 'h2', { class: 'ph-tt', 'data-phone-title': 'true', text: title }),
    waiting ? element(document, 'button', { type: 'button', class: 'pill ph-pill', 'data-action': 'phone-pill-waiting', 'data-waiting': String(waiting), onclick: () => onWaiting?.() },
      phoneGlyph(document, 'waiting'), element(document, 'span', { text: phoneText(language, 'waitingPill', { count: waiting }) })) : null);
}

export function renderPhoneTabs(document, { language = 'en', current = 'chats', waiting = 0, onNavigate } = {}) {
  const nav = element(document, 'nav', { class: 'phone-nav ph-nav', 'data-phone': 'true', 'aria-label': `${phoneText(language, 'chats')}, ${phoneText(language, 'waiting')}` });
  for (const mode of ['chats', 'waiting']) {
    nav.append(element(document, 'button', { type: 'button', 'data-phone-mode': mode, 'data-action': `phone-${mode}`, 'aria-pressed': String(current === mode), onclick: () => onNavigate?.(mode) },
      phoneGlyph(document, mode), element(document, 'span', {}, phoneText(language, mode), mode === 'waiting' && waiting ? element(document, 'b', { class: 'ph-count', text: String(waiting) }) : null)));
  }
  return element(document, 'div', { class: 'phone-dock ph-dock' }, nav);
}

// A conversation's header on the phone: back, who, where it runs.
export function renderPhoneHeader(document, { language = 'en', avatar = null, name = '', sub = '', onBack, more = null } = {}) {
  return element(document, 'header', { class: 'ph-ch', 'data-phone-chat-header': 'true' },
    element(document, 'button', { type: 'button', class: 'ph-back', 'data-action': 'phone-back', 'aria-label': phoneText(language, 'back'), title: phoneText(language, 'back'), onclick: () => onBack?.() }, phoneGlyph(document, 'back')),
    avatar ? element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, avatar) : null,
    element(document, 'div', { class: 'ph-ct' }, element(document, 'p', { class: 'ph-cn', text: name }), sub ? element(document, 'p', { class: 'ph-cs', text: sub }) : null), more);
}

export const phoneNote = (document, language) => element(document, 'p', { class: 'ph-note', 'data-phone-note': 'true', text: phoneText(language, 'note') });

// Which asks the computer answers, and the plain sentence the phone shows in their place.
export function computerOnly(item) {
  if (!item) return null;
  if (item.kind === 'join' || item.kind === 'phone') return 'join';
  if (item.kind === 'plan' || item.shape === 'plan') return 'plan';
  if (item.kind === 'approval' && (item.approval?.action === 'git.push' || item.desktopOnly === true || item.approval?.desktopOnly === true)) return 'push';
  if (item.phone === false && item.kind !== 'approval') return 'other';
  return null;
}

export function renderComputerOnly(document, language, reason) {
  const key = { plan: 'planOnly', push: 'pushOnly', join: 'joinOnly', always: 'alwaysOnly' }[reason] ?? 'otherOnly';
  return element(document, 'p', { class: 'ph-only', 'data-computer-required': reason ?? 'other' }, phoneGlyph(document, 'computer'), element(document, 'span', { text: phoneText(language, key) }));
}

const ageText = (language, since, now) => {
  const minutes = Math.max(0, Math.round((now - Date.parse(since ?? '')) / 60000));
  if (!Number.isFinite(minutes) || minutes < 1) return phoneText(language, 'now');
  return minutes < 60 ? phoneText(language, 'minutes', { count: minutes }) : phoneText(language, 'hours', { count: Math.round(minutes / 60) });
};

// Waiting on the phone: every ask, oldest first; one the computer answers says so on its row and does not open.
export function phoneWaitingRows(items = [], { language = 'en', now = Date.now(), nameOf = id => id, titleOf = item => item.title ?? '' } = {}) {
  return [...items].sort((left, right) => String(left.since ?? '').localeCompare(String(right.since ?? '')) || String(left.id).localeCompare(String(right.id)))
    .map(item => {
      const who = nameOf(item.unitId), age = ageText(language, item.since, now), only = computerOnly(item);
      return { id: item.id, unitId: item.unitId, icon: item.kind === 'join' || item.kind === 'phone' ? 'computer' : item.shape ?? item.kind, title: titleOf(item),
        sub: item.machine ? phoneText(language, 'rowSub', { who, machine: item.machine, age }) : phoneText(language, 'rowSubHere', { who, age }), computer: Boolean(only), item };
    });
}

export function renderPhoneWaiting(document, { language = 'en', rows = [], onOpen } = {}) {
  const t = (key, values) => phoneText(language, key, values);
  if (!rows.length) return element(document, 'div', { class: 'ph-empty', 'data-phone-waiting': '0' }, element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, phoneGlyph(document, 'waiting')),
    element(document, 'p', { class: 'ph-et', text: t('emptyTitle') }), element(document, 'p', { class: 'ph-eh', text: t('emptyHint') }));
  return element(document, 'section', { class: 'ph-waiting', 'data-phone-waiting': String(rows.length) },
    element(document, 'p', { class: 'ph-wh', text: rows.length === 1 ? t('asksOne') : t('asksMany', { count: rows.length }) }),
    element(document, 'div', { class: 'ph-wlist' }, ...rows.map(row => {
      const body = [element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, askIcon(document, row.icon === 'computer' ? 'computer' : ({ approve: 'agent', approval: 'agent', choose: 'list', pick: 'folder', type: 'pen', review: 'doc', plan: 'list' }[row.icon] ?? 'agent'), 'icon')),
        element(document, 'span', { class: 'ph-wt' }, element(document, 'span', { class: 'ph-wn', text: row.title }), element(document, 'span', { class: 'ph-ws', text: row.sub }),
          row.computer ? element(document, 'span', { class: 'ph-wd', 'data-computer-required': 'true' }, phoneGlyph(document, 'computer'), t('onComputer')) : null)];
      return row.computer ? element(document, 'div', { class: 'ph-wrow', 'data-phone-ask': row.id, 'data-kind': row.item?.kind ?? '', 'data-computer-only': 'true' }, ...body)
        : element(document, 'button', { type: 'button', class: 'ph-wrow', 'data-phone-ask': row.id, 'data-kind': row.item?.kind ?? '', 'data-action': 'phone-open-ask', onclick: () => onOpen?.(row) }, ...body, phoneGlyph(document, 'right', 'icon ph-go'));
    })));
}

// The no-connection banner: since when, what still shows, Retry.
export function renderPhoneOffline(document, { language = 'en', host = '', since = null, onRetry } = {}) {
  const t = (key, values) => phoneText(language, key, values);
  const named = host || (language === 'es' ? 'la computadora' : 'the computer');
  return element(document, 'div', { class: 'nb-banner ph-banner', role: 'status', 'data-banner': 'phone-offline' },
    element(document, 'span', { class: 'nb-bi', 'aria-hidden': 'true' }, phoneGlyph(document, 'nowifi', 'nb-ic')),
    element(document, 'div', { class: 'nb-bt' }, element(document, 'p', { class: 'nb-btt', text: since ? t('offlineTitle', { host: named, time: clockText(language, since) }) : t('offlineTitleNow', { host: named }) }),
      element(document, 'p', { class: 'nb-btd', text: since ? t('offlineDetail', { time: clockText(language, since) }) : t('offlineDetailNow') })),
    element(document, 'div', { class: 'nb-ba' }, element(document, 'button', { type: 'button', class: 'btn o-btn', 'data-action': 'retry-stream', onclick: () => onRetry?.() }, phoneGlyph(document, 'refresh'), t('retry'))));
}

export { askText };
