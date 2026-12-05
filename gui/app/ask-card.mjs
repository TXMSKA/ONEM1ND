import { element, pathIcon } from './components.mjs';

// One ask card (task 070, B21a, board row 11, frames 11.12 to 11.27): who asks and on which machine, a title, a one-line
// purpose, the body of its shape, one main action and its secondary ones. Every shape is this frame with another body:
// approve, choose, pick (read folders and files), review, plan, join, type, then progress, result and stopped. One ask at a
// time per conversation; the rest wait behind it, with the count on the card.
const P = {
  agent: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
  crown: 'M3 8l4 4 5-7 5 7 4-4-2 11H5z',
  lead: 'M12 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M18 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M12 9v3M7.5 15.5 12 12l4.5 3.5',
  check: 'M5 12l4.5 4.5L19 7',
  x: 'M6 6l12 12M18 6 6 18',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5',
  stop: 'M7 7h10v10H7z',
  spin: 'M12 3a9 9 0 1 0 9 9',
  dot: 'M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  play: 'M8 5v14l11-7z',
  pen: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  send: 'M5 12h14M13 6l6 6-6 6',
  file: 'M6 3h9l3 3v15H6zM15 3v4h4',
  folder: 'M3 6h6l2 2h10v11H3z',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.5M4 12h.5M4 18h.5',
  computer: 'M3 5h18v11H3zM8 20h8M12 16v4',
  hand: 'M9 11V5a1.5 1.5 0 0 1 3 0v5M12 10V4.5a1.5 1.5 0 0 1 3 0V11M15 11V7a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6h-1a6 6 0 0 1-5-3l-2.5-4.5a1.5 1.5 0 0 1 2.6-1.5L9 14',
  doc: 'M6 3h9l3 3v15H6zM9 11h6M9 15h6',
  right: 'M9 6l6 6-6 6',
  // the board's own drawing for the offers of row 8 (Git, copies a crash left) and the conflict card
  info: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 8v.01',
  alert: 'M12 4 2.8 19.5h18.4zM12 10v4M12 17v.01',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  restore: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
};
export const ASK_ICON = Object.freeze({ approve: 'agent', choose: 'list', pick: 'folder', type: 'pen', review: 'doc', join: 'computer', plan: 'list' });

const COPY = {
  on: ['{who} on {machine}', '{who} en {machine}'],
  of: ['{n} of {total}', '{n} de {total}'],
  behindOne: ['1 more ask waits behind this one', 'Queda 1 solicitud más detrás de esta'],
  behindMany: ['{count} more asks wait behind this one', 'Quedan {count} solicitudes más detrás de esta'],
  behindConflictOne: ['1 more conflict waits behind this one', 'Queda 1 conflicto más detrás de este'],
  behindConflictMany: ['{count} more conflicts wait behind this one', 'Quedan {count} conflictos más detrás de este'],
  notNow: ['Not now', 'Ahora no'],
  choose: ['Choose', 'Elegir'],
  send: ['Send', 'Enviar'],
  skip: ['Skip', 'Omitir'],
  stop: ['Stop', 'Detener'],
  retry: ['Retry', 'Reintentar'],
  approve: ['Approve', 'Aprobar'],
  decline: ['Decline', 'Rechazar'],
  readAll: ['Read all', 'Leer todo'],
  readSome: ['Read {count}', 'Leer {count}'],
  readNone: ['Read', 'Leer'],
  answerHere: ['Answer', 'Respuesta'],
  folder: ['Folder', 'Carpeta'],
  files: ['Files', 'Archivos'],
  size: ['Size', 'Tamaño'],
  selected: ['{count} of {total} selected', '{count} de {total} seleccionadas'],
  totals: ['{files} files, {size}', '{files} archivos, {size}'],
  readTitle: ['Read {count} places', 'Leer {count} lugares'],
  readTitleOne: ['Read 1 place', 'Leer 1 lugar'],
  reading: ['Reading {count} places', 'Leyendo {count} lugares'],
  readingOne: ['Reading 1 place', 'Leyendo 1 lugar'],
  readDone: ['Read {count} places', 'Se leyeron {count} lugares'],
  readDoneOne: ['Read 1 place', 'Se leyó 1 lugar'],
  stoppedAt: ['Reading stopped at {files} of {total} files', 'Lectura detenida en {files} de {total} archivos'],
  progress: ['{files} of {total} files', '{files} de {total} archivos'],
  progressSize: ['{size} of {total}', '{size} de {total}'],
  doneLine: ['{files} files, {size}, read', '{files} archivos, {size}, leídos'],
  stoppedHint: ['What was read is kept, and Retry continues from there.', 'Lo leído se conserva y Reintentar continúa desde ahí.'],
  leftOut: ['Left out, never offered: {list}', 'Fuera de la solicitud, nunca ofrecido: {list}'],
  placeProgress: ['{read} of {total}', '{read} de {total}'],
  reviewNote: ['What to change, sent with Send back', 'Qué cambiar, se envía con Devolver'],
  readOnly: ['Files are only read, never changed.', 'Los archivos solo se leen, nunca se cambian.'],
  joinTitle: ['{machine} asks to join this M1ND', '{machine} pide unirse a esta M1ND'],
  joinPurpose: ['Approving gives {machine} the key of this M1ND and its history, and lists it in Devices.', 'Aprobar le da a {machine} la clave de esta M1ND y su historial, y la agrega en Dispositivos.'],
  code: ['Verification code', 'Código de verificación'],
  joinHint: ['Approve only if {machine} shows the same code. Open until {time}.', 'Aprobar solo si {machine} muestra el mismo código. Abierto hasta las {time}.'],
  phoneTitle: ['A phone asks to connect', 'Un teléfono pide conectarse'],
  phonePurpose: ['{browser} on {device}, on this network. Approving lets it read conversations, write and answer asks for 12 hours.', '{browser} en {device}, en esta red. Aprobar le permite leer conversaciones, escribir y responder solicitudes durante 12 horas.'],
  phoneHint: ['Approve only if the phone shows the same code. Open until {time}.', 'Aprobar solo si el teléfono muestra el mismo código. Abierto hasta las {time}.'],
  rPhoneApprove: ['Let in the phone', 'Se dejó entrar al teléfono'],
  rPhoneDecline: ['Declined the phone', 'Se rechazó el teléfono'],
  computerOnly: ['This ask is answered on the computer.', 'Esta solicitud se responde en la computadora.'],
  answering: ['Answering', 'Respondiendo'],
  waitingTitle: ['Pending', 'Pendientes'],
  waitingNone: ['Nothing waits', 'No hay nada en espera'],
  waitingOne: ['1 ask', '1 solicitud'],
  waitingMany: ['{count} asks in {conversations} conversations, oldest first', '{count} solicitudes en {conversations} conversaciones, la más antigua primero'],
  waitingManyOne: ['{count} asks in 1 conversation, oldest first', '{count} solicitudes en 1 conversación, la más antigua primero'],
  waitingHint: ['Each conversation shows one ask at a time; the rest wait behind it.', 'Cada conversación muestra una solicitud por vez; las demás esperan detrás.'],
  emptyTitle: ['Nothing waits on you.', 'No hay nada pendiente de respuesta.'],
  emptyHint: ['Asks from agents appear here and in their conversation.', 'Las solicitudes de los agentes aparecen aquí y en su conversación.'],
  behind: ['{count} behind', '{count} detrás'],
  age: ['{who} on {machine}, {age}', '{who} en {machine}, {age}'],
  minutes: ['{count} min', '{count} min'],
  hours: ['{count} h', '{count} h'],
  now: ['now', 'ahora'],
  close: ['Close', 'Cerrar'],
  reviewPurpose: ['Accept closes the task. Send back returns it with the note.', 'Aceptar cierra la tarea. Devolver la reenvía con la nota.'],
  planPurpose: ['{count} tasks. Tasks can be changed before it runs.', '{count} tareas. Las tareas se pueden cambiar antes de ejecutar.'],
  recordAsked: ['Asked {time}', 'Pedido a las {time}'],
  recordBy: ['by {who}', 'por {who}'],
  recordOn: ['on {machine}', 'en {machine}'],
  recordAnswered: ['answered {time}', 'respondido a las {time}'],
  recordNoTime: ['Asked', 'Pedido'],
  repositoryOffer: ['the repositories found on this device', 'los repositorios encontrados en este dispositivo'],
  repositoriesDismissed: ['Dismissed', 'Se descartaron'],
  repositoriesAdded: ['Added', 'Se agregaron'],
  rApprove: ['Approved', 'Aprobado'],
  rApproveAlways: ['Approved, always for this agent:', 'Aprobado, siempre para este agente:'],
  rDeny: ['Denied', 'Denegado'],
  rChoose: ['Chose', 'Se eligió'],
  rNotNow: ['Not now:', 'Ahora no:'],
  rSkip: ['Skipped:', 'Omitido:'],
  rSend: ['Answered', 'Se respondió'],
  rGrant: ['Read {count} places:', 'Se leyeron {count} lugares:'],
  rGrantOne: ['Read 1 place:', 'Se leyó 1 lugar:'],
  rAccept: ['Accepted', 'Aceptada'],
  rSendBack: ['Sent back', 'Devuelta'],
  rRun: ['Ran the plan', 'Se ejecutó el plan'],
  rJoinApprove: ['Approved the join of', 'Se aprobó la unión de'],
  rJoinDecline: ['Declined the join of', 'Se rechazó la unión de'],
  rAdd: ['Added', 'Agregado'],
  rDismiss: ['Dismissed', 'Descartado'],
  rWithNote: ['with the note "{note}"', 'con la nota "{note}"'],
  // conflict (B21c): two versions of one thing; the person keeps one
  keep: ['Keep', 'Conservar'],
  cNote: ['The note was changed on two devices', 'La nota se cambió en dos dispositivos'],
  cLayout: ['The canvas was arranged on two devices', 'El lienzo se ordenó en dos dispositivos'],
  cFile: ['{name} was changed on two devices', '{name} se cambió en dos dispositivos'],
  cText: ['Two versions of the text {name}', 'Dos versiones del texto {name}'],
  cApart: ['{one} and {other} changed it while they were apart.', '{one} y {other} lo cambiaron mientras estaban separadas.'],
  cLayoutPurpose: ['One layout is kept on every device.', 'Se conserva un solo orden en todos los dispositivos.'],
  cDraftPurpose: ['A draft not yet saved on this device, and a newer version saved on {machine}.', 'Un borrador sin guardar en este dispositivo y una versión más reciente guardada en {machine}.'],
  cDraftPurposeElsewhere: ['A draft not yet saved on this device, and a newer version saved elsewhere.', 'Un borrador sin guardar en este dispositivo y una versión más reciente guardada en otro lugar.'],
  cChangedAt: ['changed at {time}', 'cambiado a las {time}'],
  cAt: ['at {time}', 'a las {time}'],
  cThis: ['This device', 'Este dispositivo'],
  cSaved: ['Saved version', 'Versión guardada'],
  cDraftFrom: ['draft from {time}', 'borrador de las {time}'],
  cSavedAt: ['saved at {time}', 'guardada a las {time}'],
  cWords: ['{count} words: {text}', '{count} palabras: {text}'],
  cMoved: ['{count} places changed.', '{count} posiciones cambiadas.'],
  cMovedOne: ['1 place changed.', '1 posición cambiada.'],
  cMovedAdded: ['{count} places changed and {added} added.', '{count} posiciones cambiadas y {added} agregadas.'],
  cEmpty: ['Removed on this device.', 'Se quitó en este dispositivo.'],
  cBoth: ['Keep both', 'Conservar ambas'],
  
  
  
  
  cBothSaved: ['Saved as "{name}" next to it.', 'Se guarda como "{name}" al lado.'],
  rKept: ['Kept', 'Se conservó'],
};

export function askText(language, key, values = {}) {
  const pair = COPY[key] ?? [key, key];
  return String(pair[language === 'es' ? 1 : 0]).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
}

export function askIcon(document, name, className = 'icon') { return pathIcon(document, P[name] ?? P.agent, className); }

export function sizeText(bytes, language = 'en') {
  const value = Number(bytes) || 0;
  const unit = value >= 1024 ** 3 ? ['GB', 1024 ** 3] : value >= 1024 ** 2 ? ['MB', 1024 ** 2] : value >= 1024 ? ['KB', 1024] : ['B', 1];
  const shown = unit[1] === 1 ? String(value) : (value / unit[1]).toFixed(1);
  return `${language === 'es' ? shown.replace('.', ',') : shown} ${unit[0]}`;
}
const count = (language, value) => new Intl.NumberFormat(language === 'es' ? 'es' : 'en').format(Number(value) || 0);
export const clockText = (language, at) => { const date = new Date(at ?? ''); return Number.isFinite(date.getTime()) ? date.toLocaleTimeString(language === 'es' ? 'es' : 'en-GB', { hour: '2-digit', minute: '2-digit' }) : ''; };

// The frame. `attributes` keep the data hooks of the renderer that is folded into it.
export function askFrame(document, { language = 'en', shape = 'approve', who = '', machine = '', icon = null, time = '', position = 0, count: total = 0,
  title = '', titleClass = 'ask-title', purpose = '', body = [], actions = [], attributes = {}, className = '' }) {
  const t = (key, values) => askText(language, key, values);
  const card = element(document, 'section', { class: `ask-card${className ? ` ${className}` : ''}`, 'data-ask-shape': shape, ...attributes });
  if (who || machine || time) {
    card.append(element(document, 'div', { class: 'ask-from' },
      element(document, 'span', { class: 'ask-fav', 'aria-hidden': 'true' }, askIcon(document, icon ?? (shape === 'join' ? 'crown' : 'agent'))),
      // Only the agent name shortens; the machine name keeps its own element, never cut.
      element(document, 'span', { class: 'ask-who' }, element(document, 'b', { class: 'ask-name', text: who }),
        machine ? element(document, 'span', { class: 'ask-on', 'data-ask-machine': machine, text: ` ${language === 'es' ? 'en' : 'on'} ${machine}` }) : null)
      // No clock time and no "N of M" at the top right of an ask (board 4-03f, 12-4): the card is the one that waits.
    ));
  }
  if (title) card.append(element(document, 'p', { class: titleClass, text: title }));
  if (purpose) card.append(element(document, 'p', { class: 'ask-purpose', text: purpose }));
  for (const part of body.filter(Boolean)) card.append(part);
  const shown = actions.filter(Boolean);
  if (shown.length) card.append(element(document, 'div', { class: 'o-acts ask-acts' }, ...shown));
  return card;
}

// What a delivered task carries in its report: a line "path +added -removed" per file changed, and the first other line as the
// checks line ("18 cart tests passed"). Anything the report does not carry is not shown.
const FILE_LINE = /^\s*(?:[-*]\s+)?`?([^\s`]+)`?\s+\+(\d+)\s+[-−–](\d+)\s*$/;
export function parseReport(report) {
  const files = [];
  let checks = '';
  for (const line of String(report ?? '').split(/\r?\n/)) {
    const file = FILE_LINE.exec(line);
    if (file) files.push({ path: file[1], added: Number(file[2]), removed: Number(file[3]) });
    else if (!checks && line.trim() && !/^(```|#)/.test(line.trim())) checks = line.trim().replace(/^[-*]\s+/, '');
  }
  return { files, checks };
}

// The files changed with their lines, then the checks line, as the review card of the board shows them.
export function reviewBody(document, language, report) {
  const { files, checks } = parseReport(report);
  const nodes = [];
  if (files.length) nodes.push(element(document, 'div', { class: 'ask-items ask-files', 'data-review-files': String(files.length) }, ...files.map(file =>
    element(document, 'div', { class: 'ask-row file', 'data-review-file': file.path },
      askIcon(document, 'file', 'icon'), element(document, 'span', { class: 'ask-in', text: file.path }),
      element(document, 'span', { class: 'ask-n' }, element(document, 'span', { class: 'ask-add', text: `+${file.added}` }), ' ', element(document, 'span', { class: 'ask-del', text: `−${file.removed}` }))))));
  if (checks) nodes.push(element(document, 'div', { class: 'ask-ok', 'data-review-checks': '' }, askIcon(document, 'check', 'icon'), element(document, 'span', { text: checks })));
  return nodes;
}

export function askButton(document, { label, action, primary = false, quiet = false, icon = null, busy = false, disabled = false, onclick }) {
  return element(document, 'button', { type: 'button', class: `o-btn${primary ? ' primary' : quiet ? ' quiet' : ''}`, 'data-action': action,
    'aria-busy': busy ? 'true' : 'false', disabled: busy || disabled ? '' : null, onclick },
  ...(icon ? [askIcon(document, icon, 'icon')] : []), label);
}

// One ask at a time: the others wait behind, drawn as two layers and counted under it. When every one behind is a conflict, the
// count says conflicts (board frame 13.11).
export function askStack(document, card, behind, language = 'en', { conflicts = false } = {}) {
  if (!behind) return card;
  const key = conflicts ? (behind === 1 ? 'behindConflictOne' : 'behindConflictMany') : behind === 1 ? 'behindOne' : 'behindMany';
  return element(document, 'div', { class: 'ask-stack', 'data-ask-stack': String(behind + 1) }, card,
    element(document, 'div', { class: 'ask-layer', 'aria-hidden': 'true' }), behind > 1 ? element(document, 'div', { class: 'ask-layer', 'aria-hidden': 'true' }) : null,
    element(document, 'p', { class: 'ask-behind', 'data-ask-behind': String(behind), text: askText(language, key, { count: behind }) }));
}

const box = (document, on) => element(document, 'span', { class: `o-box${on ? ' on' : ''}`, 'aria-hidden': 'true' }, on ? askIcon(document, 'check', 'o-ic') : null);
const radio = (document, on) => element(document, 'span', { class: `o-radio${on ? ' on' : ''}`, 'aria-hidden': 'true' }, on ? element(document, 'i') : null);

function progressBody(document, language, item, stopped = false) {
  const t = (key, values) => askText(language, key, values);
  const progress = item.progress ?? { files: 0, bytes: 0, totalFiles: 0, totalBytes: 0 };
  const share = progress.totalFiles ? Math.round(progress.files * 100 / progress.totalFiles) : 0;
  return [
    element(document, 'div', { class: 'p-bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(share), 'data-ask-progress': String(share) },
      element(document, 'i', { style: `width:${share}%` })),
    element(document, 'div', { class: 'p-prog' }, element(document, 'span', { text: t('progress', { files: count(language, progress.files), total: count(language, progress.totalFiles) }) }),
      element(document, 'span', { text: t('progressSize', { size: sizeText(progress.bytes, language), total: sizeText(progress.totalBytes, language) }) })),
    element(document, 'div', { class: 'p-steps' }, ...placeStates(item, stopped).map(({ entry, place }) => {
      const icon = { done: 'check', reading: 'spin', stopped: 'stop', waiting: 'dot' }[place];
      const cls = { done: 'done', reading: 'run', stopped: 'stop', waiting: 'wait' }[place];
      const partial = place === 'reading' || place === 'stopped';
      return element(document, 'div', { class: `p-step ${cls}`, 'data-ask-step': entry.id, 'data-ask-place': place },
        askIcon(document, icon, 'icon'), element(document, 'span', { text: placeName(entry) }),
        element(document, 'span', { class: 'p-count', text: partial && Number.isFinite(entry.read) ? t('placeProgress', { read: count(language, entry.read), total: count(language, entry.files) })
          : `${count(language, entry.files)} ${language === 'es' ? 'archivos' : 'files'}` }));
    })),
  ];
}

// Each granted place in the order it was granted, with its own state: done once every file of it was read, reading while some were
// (or, with none read yet, the first place not done), waiting for the rest. A stopped reading marks the place it stopped in.
function placeStates(item, stopped) {
  const ids = item.answer?.itemIds ?? (item.granted ?? []).map(entry => entry?.id ?? entry);
  const places = ids.map(id => (item.items ?? []).find(entry => entry.id === id)).filter(Boolean);
  const finished = entry => item.state === 'done' || (Number.isFinite(entry.read) ? entry.files > 0 && entry.read >= entry.files : false);
  const partial = places.filter(entry => !finished(entry) && entry.read > 0);
  const current = partial.length ? partial : places.filter(entry => !finished(entry)).slice(0, 1);
  return places.map(entry => ({ entry, place: finished(entry) ? 'done' : current.includes(entry) ? (stopped ? 'stopped' : 'reading') : 'waiting' }));
}

// A place's parent on its row keeps the end of the path (two folders with one name differ there); the tooltip has the whole path.
const shortPath = where => {
  const value = String(where ?? ''), parts = value.split(/[\\/]/).filter(Boolean), sep = value.includes('\\') ? '\\' : '/';
  return parts.length > 2 ? `\u2026${sep}${parts.slice(-2).join(sep)}` : value;
};

const placeName = entry => `${entry.name}${entry.parent ? `, ${String(entry.parent).split(/[\\/]/).filter(Boolean).at(-1) ?? ''}` : ''}`;

// choose, type and pick, then the reading's progress, result and stopped. `state` holds what the person picked or typed
// across redraws ({ choice, text, selected:Set }).
export function renderNativeAsk(document, item, { language = 'en', who = '', state = {}, busy = false, phone = false, onAnswer, onStop, onRetry, onChange } = {}) {
  const t = (key, values) => askText(language, key, values);
  const base = { language, shape: item.shape, who, machine: item.machine, time: clockText(language, item.since ?? item.createdAt), position: item.position, count: item.count,
    icon: ASK_ICON[item.shape] === 'folder' ? 'agent' : 'agent', attributes: { 'data-ask': item.askId ?? item.id, 'data-ask-state': item.state } };
  const computer = phone ? element(document, 'p', { class: 'ask-hint', 'data-computer-required': 'true', text: t('computerOnly') }) : null;
  if (item.shape === 'choose') {
    const chosen = state.choice ?? null;
    const options = element(document, 'div', { class: 'ask-items', role: 'radiogroup' }, ...(item.options ?? []).map(option => element(document, 'button', {
      type: 'button', class: 'ask-row opt', role: 'radio', 'aria-checked': String(chosen === option.id), 'data-option': option.id, disabled: phone || busy ? '' : null,
      onclick: () => { state.choice = option.id; onChange?.(); } }, radio(document, chosen === option.id),
    element(document, 'span', { class: 'ask-rt' }, element(document, 'span', { class: 'ask-in', text: option.label }), option.detail ? element(document, 'span', { class: 'ask-is', text: option.detail }) : null))));
    return askFrame(document, { ...base, title: item.title, purpose: item.purpose, body: [options, computer], actions: phone ? [] : [
      askButton(document, { label: t('notNow'), action: 'ask-not-now', quiet: true, busy, onclick: () => onAnswer?.({ decision: 'not-now' }) }),
      askButton(document, { label: t('send'), action: 'ask-choose', primary: true, busy, disabled: !chosen, onclick: () => chosen && onAnswer?.({ decision: 'choose', optionId: chosen }) })] });
  }
  if (item.shape === 'type') {
    const input = element(document, 'input', { class: 'ask-field', 'data-ask-answer': item.askId ?? item.id, 'aria-label': item.title, placeholder: item.placeholder || t('answerHere'), disabled: phone || busy ? '' : null });
    input.value = state.text ?? '';
    const send = askButton(document, { label: t('send'), action: 'ask-send', primary: true, busy, disabled: !String(state.text ?? '').trim(), onclick: () => input.value.trim() && onAnswer?.({ decision: 'send', text: input.value.trim() }) });
    input.addEventListener('input', () => { state.text = input.value; send.disabled = busy || !input.value.trim(); });
    input.addEventListener('keydown', event => { if (event.key === 'Enter' && input.value.trim()) { event.preventDefault(); onAnswer?.({ decision: 'send', text: input.value.trim() }); } });
    return askFrame(document, { ...base, title: item.title, purpose: item.purpose, body: [input, computer], actions: phone ? [] : [
      askButton(document, { label: t('skip'), action: 'ask-skip', quiet: true, busy, onclick: () => onAnswer?.({ decision: 'skip' }) }), send] });
  }
  // pick: the places an agent asks to read, measured; all are chosen until the person unticks some.
  const places = item.items ?? [];
  if (item.state === 'reading' || item.state === 'stopped' || item.state === 'done') {
    const progress = item.progress ?? {};
    const n = (item.answer?.itemIds ?? item.granted ?? []).length;
    if (item.state === 'done') return askFrame(document, { ...base, title: t(n === 1 ? 'readDoneOne' : 'readDone', { count: n }),
      body: [element(document, 'div', { class: 'ask-ok' }, askIcon(document, 'check', 'icon'), element(document, 'span', { text: t('doneLine', { files: count(language, progress.totalFiles), size: sizeText(progress.totalBytes, language) }) })),
        progressBody(document, language, item)[2]] });
    if (item.state === 'stopped') return askFrame(document, { ...base, title: t('stoppedAt', { files: count(language, progress.files), total: count(language, progress.totalFiles) }),
      body: [...progressBody(document, language, item, true), element(document, 'p', { class: 'ask-hint', text: t('stoppedHint') }), computer], actions: phone ? [] : [
        askButton(document, { label: t('retry'), action: 'ask-retry', primary: true, icon: 'refresh', busy, onclick: () => onRetry?.() })] });
    return askFrame(document, { ...base, title: t(n === 1 ? 'readingOne' : 'reading', { count: n }), body: [...progressBody(document, language, item), computer],
      actions: phone ? [] : [askButton(document, { label: t('stop'), action: 'ask-stop', icon: 'stop', busy, onclick: () => onStop?.() })] });
  }
  const selected = state.selected ??= new Set(places.map(entry => entry.id));
  const chosen = places.filter(entry => selected.has(entry.id));
  const rows = element(document, 'div', { class: 'ask-items', 'data-ask-items': String(places.length) },
    element(document, 'div', { class: 'ask-head' }, element(document, 'span'), element(document, 'span', { text: t('folder') }), element(document, 'span', { text: t('files') }), element(document, 'span', { text: t('size') })),
    ...places.map(entry => element(document, 'button', { type: 'button', class: `ask-row pick${selected.has(entry.id) ? '' : ' off'}`, role: 'checkbox', 'aria-checked': String(selected.has(entry.id)),
      'data-ask-item': entry.id, disabled: phone || busy ? '' : null, title: entry.path,
      onclick: () => { if (selected.has(entry.id)) selected.delete(entry.id); else selected.add(entry.id); onChange?.(); } },
    box(document, selected.has(entry.id)), element(document, 'span', { class: 'ask-rt' }, element(document, 'span', { class: 'ask-in', text: entry.name }), element(document, 'span', { class: 'ask-is', text: shortPath(entry.parent ?? entry.path) })),
    element(document, 'span', { class: 'ask-n', text: count(language, entry.files) }), element(document, 'span', { class: 'ask-n', text: sizeText(entry.bytes, language) }))),
    element(document, 'div', { class: 'ask-total', 'data-ask-total': String(chosen.length) }, element(document, 'span', { text: t('selected', { count: chosen.length, total: places.length }) }),
      element(document, 'span', { text: t('totals', { files: count(language, chosen.reduce((sum, entry) => sum + entry.files, 0)), size: sizeText(chosen.reduce((sum, entry) => sum + entry.bytes, 0), language) }) })));
  const left = (item.omitted ?? []).length ? element(document, 'p', { class: 'ask-hint', 'data-ask-omitted': String(item.omitted.length), text: t('leftOut', { list: item.omitted.map(entry => String(entry.path).split(/[\\/]/).filter(Boolean).at(-1)).join(', ') }) }) : null;
  const all = chosen.length === places.length;
  return askFrame(document, { ...base, title: t(places.length === 1 ? 'readTitleOne' : 'readTitle', { count: places.length }), purpose: `${item.purpose} ${t('readOnly')}`.trim(), body: [rows, left, computer],
    actions: phone ? [] : [askButton(document, { label: t('notNow'), action: 'ask-not-now', quiet: true, busy, onclick: () => onAnswer?.({ decision: 'not-now' }) }),
      askButton(document, { label: chosen.length ? all ? t('readAll') : t('readSome', { count: chosen.length }) : t('readNone'), action: 'ask-grant', primary: true, busy, disabled: !chosen.length,
        onclick: () => chosen.length && onAnswer?.({ decision: 'grant', itemIds: all ? 'all' : chosen.map(entry => entry.id) }) })] });
}

// One conflict card (B21c, board frames 13.10 to 13.12): two versions of one thing, kept by the service as an ask in the
// Overseer's conversation. Each version is an option with where and when it was made and what it says; Keep keeps the chosen one,
// Not now leaves both where they are. `state.choice` holds the version picked across redraws; the recommended one starts chosen.
export function conflictTitle(language, item) {
  const t = (key, values) => askText(language, key, values);
  const name = item.subject?.name ?? item.title ?? '';
  return { note: t('cNote'), layout: t('cLayout'), text: t('cText', { name }) }[item.subjectKind] ?? t('cFile', { name });
}

function versionWords(language, item, option) {
  const t = (key, values) => askText(language, key, values);
  const time = clockText(language, option.at);
  if (option.kind === 'both') {
    return { head: t('cBoth'), when: '', text: item.subjectKind === 'text' ? t('cBothSaved', { name: option.copyName ?? '' }) : '' };
  }
  if (option.kind === 'draft') return { head: t('cThis'), when: time ? t('cDraftFrom', { time }) : '', text: t('cWords', { count: count(language, option.words ?? 0), text: option.text ?? '' }) };
  if (option.kind === 'saved') return { head: option.machine || t('cSaved'), when: time ? t('cSavedAt', { time }) : '', text: t('cWords', { count: count(language, option.words ?? 0), text: option.text ?? '' }) };
  const layout = option.layout;
  const text = layout ? (layout.added ? t('cMovedAdded', { count: count(language, layout.moved), added: count(language, layout.added) }) : t(layout.moved === 1 ? 'cMovedOne' : 'cMoved', { count: count(language, layout.moved) }))
    : option.missing ? t('cEmpty') : option.text ?? '';
  return { head: option.machine ?? '', when: time ? t(item.subjectKind === 'layout' ? 'cAt' : 'cChangedAt', { time }) : '', text };
}

export function renderConflictAsk(document, item, { language = 'en', who = '', state = {}, busy = false, phone = false, onAnswer, onChange } = {}) {
  const t = (key, values) => askText(language, key, values);
  const options = item.options ?? [];
  const chosen = state.choice ?? item.recommended ?? options[0]?.id ?? null;
  const machines = options.filter(option => option.kind === 'version').map(option => option.machine).filter(Boolean);
  const other = item.subject?.otherMachine ?? null;
  const purpose = item.subjectKind === 'layout' ? t('cLayoutPurpose') : item.subjectKind === 'text' ? (other ? t('cDraftPurpose', { machine: other }) : t('cDraftPurposeElsewhere'))
    : t('cApart', { one: machines[0] ?? '', other: machines[1] ?? '' });
  const rows = element(document, 'div', { class: 'ask-items', role: 'radiogroup', 'data-conflict-versions': String(options.length) }, ...options.map(option => {
    const words = versionWords(language, item, option);
    return element(document, 'button', { type: 'button', class: 'ask-row opt ask-ver', role: 'radio', 'aria-checked': String(chosen === option.id), 'data-option': option.id, 'data-version': option.kind,
      disabled: phone || busy ? '' : null, onclick: () => { state.choice = option.id; onChange?.(); } }, radio(document, chosen === option.id),
    element(document, 'span', { class: 'ask-rt' }, element(document, 'span', { class: 'ask-vh' }, element(document, 'b', { text: words.head }), words.when ? ', ' + words.when : ''),
      words.text ? element(document, 'span', { class: 'ask-in ask-vt', text: words.text }) : null));
  }));
  return askFrame(document, { language, shape: 'conflict', who, machine: item.machine ?? '', icon: 'crown',
    time: clockText(language, item.since ?? item.createdAt), position: item.position, count: item.count, title: conflictTitle(language, item), purpose,
    attributes: { 'data-ask': item.askId ?? item.id, 'data-ask-state': item.state, 'data-conflict': item.subjectKind ?? 'file', 'data-conflict-source': item.source ?? 'sync' },
    body: [rows, phone ? element(document, 'p', { class: 'ask-hint', 'data-computer-required': 'true', text: t('computerOnly') }) : null],
    actions: phone ? [] : [askButton(document, { label: t('notNow'), action: 'ask-not-now', quiet: true, busy, onclick: () => onAnswer?.({ decision: 'not-now' }) }),
      askButton(document, { label: t('keep'), action: 'conflict-keep', primary: true, busy, disabled: !chosen, onclick: () => chosen && onAnswer?.({ decision: 'keep', optionId: chosen }) })] });
}

// A machine asking to join, or a phone asking to connect (B21e), in the Overseer's conversation: the code both show, Decline and Approve.
export function renderJoinAsk(document, item, { language = 'en', busy = false, phone = false, onAnswer, machine = '' } = {}) {
  const t = (key, values) => askText(language, key, values);
  const isPhone = item.kind === 'phone';
  return askFrame(document, { language, shape: 'join', who: 'Overseer', machine, icon: 'crown', time: clockText(language, item.since), position: item.position, count: item.count,
    title: isPhone ? t('phoneTitle') : t('joinTitle', { machine: item.machine }), purpose: isPhone ? t('phonePurpose', { browser: item.browser ?? '', device: item.device ?? '' }) : t('joinPurpose', { machine: item.machine }),
    attributes: { 'data-ask': item.id, ...(isPhone ? { 'data-phone-request': item.phoneRequestId ?? '' } : { 'data-join': item.enrollmentId }) },
    body: [element(document, 'div', { class: 'ask-vcode', 'data-verification': 'true' }, element(document, 'span', { class: 'ask-vl', text: t('code') }),
      element(document, 'span', { class: 'ask-vc', text: String(item.verification ?? '').replace(/^(\d{3})(\d{3})$/, '$1 $2') })),
    element(document, 'p', { class: 'ask-hint', text: isPhone ? t('phoneHint', { time: clockText(language, item.expiresAt) }) : t('joinHint', { machine: item.machine, time: clockText(language, item.expiresAt) }) }),
    phone ? element(document, 'p', { class: 'ask-hint', 'data-computer-required': 'true', text: t('computerOnly') }) : null],
    actions: phone ? [] : [askButton(document, { label: t('decline'), action: 'join-decline', busy, onclick: () => onAnswer?.('decline') }),
      askButton(document, { label: t('approve'), action: 'join-approve', primary: true, busy, onclick: () => onAnswer?.('approve') })] });
}

// The line an answered ask leaves in its conversation: who asked, what, the answer in the person's words, when.
export function recordWords(language, record) {
  const t = (key, values) => askText(language, key, values);
  const answer = record.answer ?? {}, decision = answer.decision;
  if (record.kind === 'approval') return [t(decision === 'deny' ? 'rDeny' : decision === 'approve-always' ? 'rApproveAlways' : 'rApprove'), record.what];
  if (record.kind === 'review') return [t(decision === 'send-back' ? 'rSendBack' : 'rAccept'), decision === 'send-back' && answer.text ? `${record.what} ${t('rWithNote', { note: answer.text })}` : record.what];
  if (record.kind === 'plan') return [t('rRun'), record.what];
  if (record.kind === 'join') return [t(decision === 'decline' ? 'rJoinDecline' : 'rJoinApprove'), record.machine];
  if (record.kind === 'phone') return [t(decision === 'decline' ? 'rPhoneDecline' : 'rPhoneApprove'), record.phone ?? ''];
  if (record.kind === 'offer' && record.what === 'Repositories found on this device') {
    return [t(decision === 'dismiss' ? 'repositoriesDismissed' : 'repositoriesAdded'), t('repositoryOffer')];
  }
  if (record.kind === 'offer') return [t(decision === 'dismiss' ? 'rDismiss' : 'rAdd'), record.what];
  if (decision === 'choose') return [`${t('rChoose')} "${answer.text ?? answer.label ?? ''}":`, record.what];
  if (decision === 'send') return [`${t('rSend')} "${answer.text ?? ''}":`, record.what];
  if (decision === 'keep') return [t('rKept'), record.what];
  if (decision === 'grant') { const n = (answer.paths ?? []).length; return [t(n === 1 ? 'rGrantOne' : 'rGrant', { count: n }), (answer.paths ?? []).map(entry => String(entry).split(/[\\/]/).filter(Boolean).at(-1)).join(', ')]; }
  return [t(decision === 'skip' ? 'rSkip' : 'rNotNow'), record.what];
}

export function renderAskRecord(document, record, { language = 'en', who = record.who } = {}) {
  const asked = clockText(language, record.askedAt), answered = clockText(language, record.answeredAt);
  const byline = [asked ? askText(language, 'recordAsked', { time: asked }) : askText(language, 'recordNoTime'),
    who && askText(language, 'recordBy', { who }), record.machine && askText(language, 'recordOn', { machine: record.machine })].filter(Boolean).join(' ');
  const timing = answered ? [byline, askText(language, 'recordAnswered', { time: answered })].join(', ') : byline;
  const [head, rest] = recordWords(language, record), back = ['send-back', 'deny', 'decline', 'not-now', 'skip', 'dismiss'].includes(record.answer?.decision);
  return element(document, 'div', { class: `ask-record${back ? ' back' : ''}`, 'data-ask-record': record.answer?.decision ?? '' },
    element(document, 'span', { class: 'ask-ri', 'aria-hidden': 'true' }, askIcon(document, back ? 'refresh' : 'check', 'icon')),
    element(document, 'div', { class: 'ask-rt' }, element(document, 'p', { class: 'ask-rl' }, element(document, 'b', { text: head }), ` ${rest ?? ''}`),
      element(document, 'p', { class: 'ask-rs', text: timing })));
}

const ageText = (language, since, now) => {
  const minutes = Math.max(0, Math.round((now - Date.parse(since ?? '')) / 60000));
  if (!Number.isFinite(minutes) || minutes < 1) return askText(language, 'now');
  return minutes < 60 ? askText(language, 'minutes', { count: minutes }) : askText(language, 'hours', { count: Math.round(minutes / 60) });
};

// Waiting: every conversation's first ask, oldest first, with how many wait behind it; none, one or many.
export function renderWaitingAsks(document, { items = [], total = 0, language = 'en', now = Date.now(), nameOf = id => id, titleOf = item => item.title, onOpen, onClose, closeLabel }) {
  const t = (key, values) => askText(language, key, values);
  const heads = items.filter(item => item.position === 1);
  const conversations = heads.length;
  const subtitle = !total ? t('waitingNone') : total === 1 ? t('waitingOne') : t(conversations === 1 ? 'waitingManyOne' : 'waitingMany', { count: total, conversations });
  const panel = element(document, 'section', { class: 'ask-waiting', 'data-ask-waiting': String(total) },
    element(document, 'div', { class: 'ask-wh' }, element(document, 'span', { class: 'ask-wav', 'aria-hidden': 'true' }, askIcon(document, 'hand', 'icon')),
      element(document, 'div', {}, element(document, 'p', { class: 'ask-wt', text: t('waitingTitle') }), element(document, 'p', { class: 'ask-ws', text: subtitle })),
      onClose ? element(document, 'button', { type: 'button', class: 'ask-close', 'data-action': 'waiting-close', 'aria-label': closeLabel ?? t('close'), title: closeLabel ?? t('close'), onclick: onClose }, askIcon(document, 'x', 'icon')) : null));
  if (!heads.length) {
    panel.append(element(document, 'div', { class: 'ask-wempty' }, element(document, 'span', { class: 'ask-wav big', 'aria-hidden': 'true' }, askIcon(document, 'hand', 'icon')),
      element(document, 'p', { 'data-empty': 'waiting', text: t('emptyTitle') }), element(document, 'p', { class: 'ask-w2', 'data-empty-next': 'waiting', text: t('emptyHint') })));
    return panel;
  }
  const list = element(document, 'div', { class: 'ask-wl' });
  if (heads.length > 1) list.append(element(document, 'p', { class: 'ask-whint', text: t('waitingHint') }));
  for (const item of heads) list.append(element(document, 'button', { type: 'button', class: 'ask-wrow', 'data-waiting-item': item.id, 'data-kind': item.kind ?? '', 'data-shape': item.shape,
    'data-unit': item.unitId ?? '', onclick: () => onOpen?.(item) },
  element(document, 'span', { class: 'ask-wav', 'aria-hidden': 'true' }, askIcon(document, ASK_ICON[item.shape] ?? 'agent', 'icon')),
  element(document, 'span', { class: 'ask-rt' }, element(document, 'span', { class: 'ask-in', text: titleOf(item) }),
    element(document, 'span', { class: 'ask-is', text: t('age', { who: nameOf(item.unitId), machine: item.machine ?? '', age: ageText(language, item.since, now) }).replace(/ (on|en) ,/, ',') })),
  item.behind ? element(document, 'span', { class: 'ask-wb', text: t('behind', { count: item.behind }) }) : null,
  askIcon(document, 'right', 'icon ask-go')));
  panel.append(list);
  return panel;
}
