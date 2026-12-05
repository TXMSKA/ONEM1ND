import { element, pathIcon } from './components.mjs';
import { askButton, askFrame, askIcon, askText, clockText } from './ask-card.mjs';

// Devices and the phone (task 070, B21e, board row 15). One Devices list in Ajustes, Folder and devices: the computers of this M1ND
// and the phones paired to it, the host and this computer marked, each row with its state, a fixed action column and its menu.
// A computer joining and a phone pairing are one act: the device asks, both screens show one code, and it is let in here. The
// computer that hosts can change at any time. Agents run on both computers; the machine is named where a session runs, and a
// computer that stopped answering is a state line in the sessions that run on it.

const P = {
  computer: 'M3 5h18v11H3zM8 20h8M12 16v4',
  laptop: 'M5 5h14v10H5zM2 19h20',
  phone: 'M7 3h10a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM10 17h4',
  folder: 'M3 7V4h7l2 3h9v13H3z',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  pen: 'M4 16 16 4l4 4L8 20H4z',
  x: 'M6 6l12 12M18 6 6 18',
  away: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5v.01M3 3l18 18',
};
export const deviceGlyph = (document, name, className = 'icon') => pathIcon(document, P[name] ?? P.computer, className);

const COPY = {
  title: ['Devices', 'Dispositivos'],
  folder: ['M1ND folder', 'Carpeta de la M1ND'],
  change: ['Change', 'Cambiar'],
  devices: ['Devices', 'Dispositivos'],
  deviceOne: ['1 device', '1 dispositivo'], deviceCount: ['{count} devices', '{count} dispositivos'],
  add: ['Add device', 'Agregar dispositivo'],
  kindComputer: ['Computer', 'Computadora'],
  kindPhone: ['Phone', 'Teléfono'],
  host: ['Host', 'Anfitriona'], me: ['This device', 'Este dispositivo'],
  online: ['Online', 'En línea'], offline: ['Offline', 'Sin conexión'], connected: ['Connected', 'Conectado'], ended: ['Access ended', 'Acceso finalizado'],
  none: ['no session running', 'ninguna sesión en curso'], one: ['1 session running', '1 sesión en curso'], many: ['{count} sessions running', '{count} sesiones en curso'],
  subSelf: ['Computer. {sessions}', 'Computadora. {sessions}'],
  subJoined: ['Joined on {date}, {rest}', 'Se unió el {date}, {rest}'],
  lastSeen: ['last seen at {time}', 'visto por última vez a las {time}'],
  lastSeenAlone: ['Last seen at {time}', 'Visto por última vez a las {time}'],
  phoneSub: ['Phone, {browser}. Access until {time}', 'Teléfono, {browser}. Acceso hasta las {time}'],
  phoneEnded: ['Phone, {browser}. Access ended at {time}', 'Teléfono, {browser}. Acceso finalizado a las {time}'],
  pairAgain: ['Pair again', 'Emparejar'],
  hostHere: ['Host here', 'Alojar aquí'],
  rename: ['Rename', 'Renombrar'],
  hostOn: ['Host', 'Alojar'],
  fromThere: ['From {machine}', 'Desde {machine}'],
  putOut: ['Remove', 'Quitar'],
  endAccess: ['Revoke', 'Revocar'],
  moreFor: ['More for {name}', 'Más opciones para {name}'],
  newName: ['New name for {name}', 'Nombre nuevo para {name}'],
  hostNote: ['The host keeps the shared copy of this M1ND and lets new devices in. Any computer can take over at any time; no session stops while the host moves to it.',
    'La anfitriona guarda la copia compartida de esta M1ND y deja entrar a los dispositivos nuevos. Cualquier computadora puede tomar su lugar en cualquier momento; ninguna sesión se detiene mientras la anfitriona cambia.'],
  noOther: ['Approve each request here before another computer joins this M1ND or a phone is paired.',
    'Para unir otra computadora a esta M1ND o emparejar un teléfono, primero se aprueba aquí la solicitud del dispositivo.'],
  waiting: ['Pending', 'Pendientes'],
  pairCardTitle: ['Add a phone', 'Agregar un teléfono'],
  pairTitle: ['Pair', 'Emparejar'],
  pairScan: ["Scan the code with the phone's camera, or open this address on it:", 'Escanear el código con la cámara del teléfono, o abrir esta dirección en él:'],
  pairThen: ['The phone then asks to connect and shows a code. It is let in here when both codes match.', 'Luego el teléfono pide conectarse y muestra un código. Se lo deja entrar aquí cuando ambos códigos coinciden.'],
  openUntil: ['Open until {time}', 'Abierto hasta las {time}'],
  cancel: ['Cancel', 'Cancelar'],
  computerHint: ['On the other computer, open ONEM1ND: it finds this M1ND on the network and asks to join. The request appears here with a code.',
    'En la otra computadora, abrir ONEM1ND: encuentra esta M1ND en la red y pide unirse. La solicitud aparece aquí con un código.'],
  close: ['Close', 'Cerrar'],
  hostTaken: ['{machine} hosts this M1ND now', '{machine} aloja esta M1ND ahora'],
  follow: ['{others} follow it. No session stopped.', '{others} la siguen. Ninguna sesión se detuvo.'],
  followNone: ['No session stopped.', 'Ninguna sesión se detuvo.'],
  and: ['and', 'y'],
  thePhone: ['the phone', 'el teléfono'], thePhones: ['the phones', 'los teléfonos'],
  putOutTitle: ['Remove {name}?', '¿Quitar {name}?'],
  putOutBody: ['{name} loses the key and stops receiving changes. {away}What it writes from now on is refused. What it already holds stays on it, and it can ask to join again at any time.',
    '{name} pierde la clave y deja de recibir cambios. {away}Lo que escriba desde ahora se rechaza. Lo que ya tiene queda en ese dispositivo, y puede pedir unirse de nuevo en cualquier momento.'],
  awayOne: ['Its session shows as away on the other computers. ', 'Su sesión aparece como ausente en las otras computadoras. '],
  awayMany: ['Its {count} sessions show as away on the other computers. ', 'Sus {count} sesiones aparecen como ausentes en las otras computadoras. '],
  putOutConfirm: ['Remove', 'Quitar'],
  putOutDone: ['{name} removed', 'Se quitó {name}'],
  endTitle: ['Revoke {name}?', '¿Revocar {name}?'],
  endBody: ['{name} stops reading and writing in this M1ND at once. It can be paired again at any time.', '{name} deja de leer y escribir en esta M1ND de inmediato. Se puede emparejar de nuevo en cualquier momento.'],
  renamed: ['Renamed to {name}', 'Nombre cambiado a {name}'],
  accessEnded: ['{name} revoked', 'Se revocó {name}'],
  // a computer joining, on the asking computer
  offer: ['A M1ND is running on {host}, on this network. This device is empty and can ask to join it.', 'Hay una M1ND en {host}, en esta red. Este dispositivo está vacío y puede pedir unirse.'],
  askJoin: ['Join', 'Unirse'],
  startNew: ['New M1ND', 'Nueva M1ND'],
  waitTitle: ['Waiting for {host} to let this device in', 'Esperando que {host} deje entrar a este dispositivo'],
  waitPurpose: ['The answer is given on {host}. No key or history is shared before it.', 'La respuesta se da en {host}. No se comparte ninguna clave ni historial antes.'],
  waitHint: ['{host} shows the same code. Open until {time}.', '{host} muestra el mismo código. Abierto hasta las {time}.'],
  cancelRequest: ['Cancel', 'Cancelar'],
  waitRow: ['Waiting for {host}', 'Esperando a {host}'],
  importing: ['Receiving the M1ND from {host}', 'Recibiendo la M1ND de {host}'],
  importingDetail: ['The key arrived. The history is copied before this device shares anything of its own.', 'La clave llegó. El historial se copia antes de que este dispositivo comparta algo propio.'],
  declined: ['{host} declined the request.', '{host} rechazó la solicitud.'],
  expired: ['The request expired before {host} answered.', 'La solicitud venció antes de que {host} respondiera.'],
  cancelled: ['The request was cancelled.', 'La solicitud se canceló.'],
  failed: ['The join could not finish.', 'La unión no pudo terminar.'],
  askAgain: ['Retry', 'Reintentar'],
  recordHead: ['Asked to join', 'Se pidió unirse'],
  recordRest: ['the M1ND on {host}.', 'a la M1ND de {host}.'],
  // agents on both computers
  runsOn: ['runs on {machine}', 'se ejecuta en {machine}'],
  onMachine: ['On {machine}, {text}', 'En {machine}, {text}'],
  notAnswering: ['{machine} off', '{machine} apagada'], // the card and list label of a computer that does not answer: board 11-3a "LAPTOP off"
  awayTitle: ['{machine} has not answered since {time}', '{machine} no responde desde las {time}'],
  awayTitleNow: ['{machine} does not answer', '{machine} no responde'],
  awayPlain: ['Runs on {machine}, which is off', 'Corre en {machine}, que está apagada'],
  awayDetail: ['This session runs there and waits for it. Messages written now are sent when it is back.', 'Esta sesión se ejecuta allí y la espera. Los mensajes escritos ahora se envían cuando vuelva.'],
  continueHere: ['Continue on {machine}', 'Continuar en {machine}'],
};

export function deviceText(language, key, values = {}) {
  const pair = COPY[key];
  if (!pair) throw new Error(`Unknown devices copy: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}

const dateText = (language, at) => { const date = new Date(at ?? ''); return Number.isFinite(date.getTime()) ? date.toLocaleDateString(language === 'es' ? 'es' : 'en-GB', { day: 'numeric', month: 'short' }).replace('.', '') : ''; };
const capital = value => value ? value[0].toLocaleUpperCase() + value.slice(1) : value;
const list = (language, items) => items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} ${deviceText(language, 'and')} ${items.at(-1)}`;

// The account also lists registrations from devices outside the local network.
// Only the local device service knows their kind, live sessions and management actions.
export function settingsDevices(localItems = [], status) {
  // Show this device first, then computers and phones in the order they joined.
  // Older records without a join time retain their service order.
  const joined = item => Date.parse(item.joinedAt ?? item.pairedAt) || 0;
  const items = [...localItems].sort((a, b) => Number(Boolean(b.self)) - Number(Boolean(a.self)) || joined(a) - joined(b));
  const machineIds = new Set(localItems.map(item => item.machine).filter(Boolean));
  const deviceIds = new Set(localItems.map(item => item.id));
  for (const device of status?.devices ?? []) {
    if (!device?.id || device.revokedAt || device.id === status.deviceId || deviceIds.has(device.id) || machineIds.has(device.computerId)) continue;
    items.push({ kind: "account-device", id: device.id, name: device.name || device.computerId || device.id, lastSeen: device.lastSeenAt });
    deviceIds.add(device.id);
    if (device.computerId) machineIds.add(device.computerId);
  }
  return items;
}

export function countLine(language, { computers = 0, phones = 0 } = {}) {
  const count = computers + phones;
  return deviceText(language, count === 1 ? 'deviceOne' : 'deviceCount', { count });
}

function sessionsText(language, count) {
  return count === 0 ? deviceText(language, 'none') : count === 1 ? deviceText(language, 'one') : deviceText(language, 'many', { count });
}

// One row: its name and tags, the line under it, the state cell, the fixed action and the menu.
export function deviceRow(item, { language = 'en', now = Date.now(), hostName = null, selfHosts = true } = {}) {
  const t = (key, values) => deviceText(language, key, values);
  if (item.kind === 'account-device') {
    return { id: item.id, kind: item.kind, icon: 'computer', name: item.name, tags: [],
      sub: item.lastSeen ? t('lastSeenAlone', { time: clockText(language, item.lastSeen) }) : '',
      state: null, action: null, menu: [] };
  }
  if (item.kind === 'phone') {
    const ended = item.state !== 'connected';
    return { id: item.id, kind: 'phone', icon: 'phone', name: item.name, tags: [],
      sub: ended ? t('phoneEnded', { browser: item.browser ?? '', time: clockText(language, item.endedAt ?? item.accessUntil) }) : t('phoneSub', { browser: item.browser ?? '', time: clockText(language, item.accessUntil) }),
      state: { mark: ended ? 'idle' : 'ready', label: t(ended ? 'ended' : 'connected') },
      action: ended ? { id: 'pair-again', label: t('pairAgain') } : null,
      menu: [{ id: 'rename', label: t('rename'), icon: 'pen' }, ...(ended ? [] : [{ id: 'end', label: t('endAccess'), icon: 'x', danger: true, rule: true }])] };
  }
  const tags = [...(item.host ? [{ text: t('host'), kind: 'host' }] : []), ...(item.self ? [{ text: t('me'), kind: 'me' }] : [])];
  const online = item.state === 'online';
  let sub;
  if (item.self) sub = t('subSelf', { sessions: sessionsText(language, item.sessions ?? 0) });
  else {
    const rest = online ? sessionsText(language, item.sessions ?? 0) : t('lastSeen', { time: clockText(language, item.lastSeen) });
    sub = t('kindComputer') + '. ' + (item.joinedAt ? t('subJoined', { date: dateText(language, item.joinedAt), rest }) : capital(online ? rest : t('lastSeenAlone', { time: clockText(language, item.lastSeen) })));
  }
  const menu = [{ id: 'rename', label: t('rename'), icon: 'pen' }];
  if (!item.self && !item.host) {
    // Taking over is done on the computer that takes over; from here it is named, and offered there.
    menu.push({ id: 'host', label: t('hostOn', { machine: item.name }), icon: 'computer', disabled: true, note: online ? t('fromThere', { machine: item.name }) : t('offline') });
  }
  // The host puts a computer out: the host itself only after another computer took over, and a computer that does not host names it.
  if (!item.self) {
    // The host is not put out until another computer takes over: its entry is disabled and says nothing more.
    const note = item.host ? null : !selfHosts && hostName ? t('fromThere', { machine: hostName }) : null;
    menu.push({ id: 'put-out', label: t('putOut'), icon: 'x', danger: true, rule: true, ...(item.host ? { disabled: true } : {}), ...(note ? { disabled: true, note } : {}) });
  }
  return { id: item.id, kind: 'computer', icon: 'computer', name: item.name, tags, sub,
    state: { mark: online ? 'ready' : 'idle', label: t(online ? 'online' : 'offline') },
    action: item.self && !item.host ? { id: 'host-here', label: t('hostHere') } : null, menu };
}

export function hostTakenToast(language, { machine, others = [] }) {
  return { title: deviceText(language, 'hostTaken', { machine }), detail: others.length ? deviceText(language, 'follow', { others: list(language, others) }) : deviceText(language, 'followNone') };
}

// The one modal of Base 3: it cannot be undone. A phone ends its access; a computer is put out of this M1ND.
export function putOutSpec(language, item) {
  const t = (key, values) => deviceText(language, key, values);
  if (item.kind === 'phone') return { irreversible: true, title: t('endTitle', { name: item.name }), body: t('endBody', { name: item.name }), confirm: t('endAccess'), cancel: t('cancel') };
  // Its sessions are not closed: they show away on the other computers, and what it writes after this is refused (engine/relan/http.mjs).
  const sessions = (item.sessions ?? 0) + (item.stopped ?? 0);
  const away = sessions === 0 ? '' : sessions === 1 ? t('awayOne') : t('awayMany', { count: sessions });
  return { irreversible: true, title: t('putOutTitle', { name: item.name }), body: t('putOutBody', { name: item.name, away }), confirm: t('putOutConfirm'), cancel: t('cancel') };
}

// ---- the page

function stateCell(document, state) {
  return element(document, 'span', { class: `dv-state ${state.mark}`, 'data-device-state': state.mark },
    element(document, 'span', { class: 'dv-dot', 'aria-hidden': 'true' }), element(document, 'span', { text: state.label }));
}

function rowMenu(document, row, { language, onItem }) {
  const menu = element(document, 'div', { class: 'dv-menu', role: 'menu', 'data-device-menu': row.id, 'aria-label': deviceText(language, 'moreFor', { name: row.name }) });
  for (const item of row.menu) {
    if (item.rule) menu.append(element(document, 'div', { class: 'dv-rule', role: 'separator' }));
    menu.append(element(document, 'button', { type: 'button', role: 'menuitem', class: `dv-mi${item.danger ? ' danger' : ''}`, 'data-action': `device-${item.id}`,
      'aria-disabled': item.disabled ? 'true' : null, disabled: item.disabled ? '' : null, onclick: () => !item.disabled && onItem?.(item.id) },
    deviceGlyph(document, item.icon ?? 'computer'), element(document, 'span', { class: 'dv-ml', text: item.label }), item.note ? element(document, 'span', { class: 'dv-mn', text: item.note }) : null));
  }
  menu.addEventListener('keydown', event => {
    const controls = [...(menu.querySelectorAll?.('button:not([disabled])') ?? [])];
    const index = controls.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown' ? (index + 1) % controls.length : event.key === 'ArrowUp' ? (index + controls.length - 1) % controls.length : null;
    if (event.key === 'Escape') { event.preventDefault(); onItem?.(null); }
    else if (next !== null) { event.preventDefault(); controls[next]?.focus(); }
  });
  return menu;
}

function deviceRowNode(document, item, { language, now, menuOpen, canManage, renaming, actions, hostName, selfHosts }) {
  const row = deviceRow(item, { language, now, hostName, selfHosts });
  const name = renaming
    ? element(document, 'input', { class: 'dv-rename', 'data-device-rename': row.id, 'aria-label': deviceText(language, 'newName', { name: row.name }), value: row.name, maxlength: '40',
      onkeydown: event => { if (event.key === 'Enter') { event.preventDefault(); actions.onRename?.(item, event.target.value); } if (event.key === 'Escape') { event.preventDefault(); actions.onRename?.(item, null); } },
      onblur: event => actions.onRename?.(item, event.target.value) })
    : element(document, 'span', { class: 'dv-name', text: row.name });
  const node = element(document, 'div', { class: `dv-row${menuOpen ? ' menu-open' : ''}`, 'data-device': row.id, 'data-device-kind': row.kind },
    element(document, 'span', { class: 'o-av dv-av', 'aria-hidden': 'true' }, deviceGlyph(document, row.icon)),
    element(document, 'div', { class: 'dv-rt' }, element(document, 'p', { class: 'dv-n' }, name, ...row.tags.map(tag => element(document, 'span', { class: `dv-tag ${tag.kind}`, 'data-device-tag': tag.kind, text: tag.text }))),
      element(document, 'p', { class: 'dv-sub', text: row.sub })),
    row.state ? stateCell(document, row.state) : element(document, 'span', { class: 'dv-state' }),
    element(document, 'span', { class: 'dv-act' }, row.action && canManage ? element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': `device-${row.action.id}`, text: row.action.label,
      onclick: () => actions.onAction?.(item, row.action.id) }) : null),
    canManage && row.menu.length ? element(document, 'button', { type: 'button', class: 'dv-more', 'data-action': 'device-more', 'data-device-more': row.id, 'aria-haspopup': 'menu', 'aria-expanded': String(Boolean(menuOpen)),
      'aria-label': deviceText(language, 'moreFor', { name: row.name }), title: deviceText(language, 'moreFor', { name: row.name }), onclick: () => actions.onMenu?.(menuOpen ? null : row.id) }, deviceGlyph(document, 'more')) : null);
  if (menuOpen) node.append(rowMenu(document, row, { language, onItem: id => actions.onMenuItem?.(item, id) }));
  return node;
}

function addMenu(document, language, actions) {
  const t = key => deviceText(language, key);
  return element(document, 'div', { class: 'dv-add-menu', role: 'menu', 'data-add-menu': 'true', 'aria-label': t('add') },
    ...[['computer', 'kindComputer'], ['phone', 'kindPhone']].map(([kind, title]) =>
      element(document, 'button', { type: 'button', role: 'menuitem', class: 'dv-kind', 'data-add-kind': kind, 'data-action': `add-device-${kind}`, onclick: () => actions.onAddKind?.(kind) },
        element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, deviceGlyph(document, kind)),
        element(document, 'span', { class: 'dv-kn', text: t(title) }))));
}

// Add a phone: the code to scan, the address, how long it stays open, Cancel.
export function renderPairCard(document, { language = 'en', address = '', until = null, qr = null, onCancel } = {}) {
  const t = (key, values) => deviceText(language, key, values);
  return element(document, 'section', { class: 'dv-pair', 'data-pairing': 'open', 'aria-label': t('pairCardTitle') },
    element(document, 'div', { class: 'dv-qr' }, qr),
    element(document, 'div', { class: 'dv-pt' },
      element(document, 'p', { class: 'dv-ptt', text: t('pairCardTitle') }),
      element(document, 'p', { class: 'dv-pp', text: t('pairScan') }),
      element(document, 'p', { class: 'dv-addr', 'data-pairing-address': address, text: address }),
      element(document, 'p', { class: 'dv-pp', text: t('pairThen') }),
      element(document, 'div', { class: 'dv-pf' }, element(document, 'span', { class: 'dv-hint', text: until ? t('openUntil', { time: clockText(language, until) }) : '' }),
        element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'pairing-cancel', text: t('cancel'), onclick: () => onCancel?.() }))));
}

// Folder and devices: the M1ND folder, what waits on the person, Add a phone when open, then the Devices list.
export function renderDevicesPage(document, model, actions = {}) {
  const language = model.language ?? 'en', t = (key, values) => deviceText(language, key, values);
  const page = element(document, 'div', { class: 'dv-page', 'data-devices-page': 'true' });
  if (model.waiting?.length) page.append(element(document, 'p', { class: 'dv-sec', text: t('waiting') }), ...model.waiting);
  if (model.pairing?.open) page.append(renderPairCard(document, { language, address: model.pairing.addresses?.[0] ?? '', until: model.pairing.until, qr: model.qr ?? null, onCancel: actions.onCancelPairing }));
  if (model.computerHint) page.append(element(document, 'div', { class: 'dv-hintbox', role: 'status', 'data-computer-hint': 'true' }, deviceGlyph(document, 'computer'),
    element(document, 'p', { text: t('computerHint') }), element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'computer-hint-close', text: t('close'), onclick: () => actions.onCloseHint?.() })));
  const add = element(document, 'button', { type: 'button', class: `o-btn${model.addOpen ? ' on' : ''}`, 'data-action': 'add-device', 'aria-haspopup': 'menu', 'aria-expanded': String(Boolean(model.addOpen)),
    disabled: model.canManage ? null : '', onclick: () => actions.onAdd?.(!model.addOpen) }, deviceGlyph(document, 'plus'), t('add'));
  page.append(element(document, 'div', { class: 'dv-head', 'data-devices-head': 'true' },
    element(document, 'span', { class: 'dv-count', 'data-devices-count': 'true', text: t(model.items?.length === 1 ? 'deviceOne' : 'deviceCount', { count: model.items?.length ?? 0 }) }),
    element(document, 'span', { class: 'dv-add' }, add, model.addOpen ? addMenu(document, language, actions) : null)));
  const items = model.items ?? [];
  page.append(element(document, 'div', { class: 'dv-box dv-list', 'data-devices': String(items.length) },
    ...items.map(item => deviceRowNode(document, item, { language, now: model.now ?? Date.now(), menuOpen: model.menu === item.id, canManage: model.canManage, renaming: model.renaming === item.id, actions,
      hostName: items.find(other => other.host)?.name ?? null, selfHosts: items.find(other => other.host)?.self ?? true }))));
  if (items.length === 1) page.append(element(document, 'p', { class: 'dv-note mute', 'data-device-empty': 'true', text: t('noOther') }));
  else if (items.some(item => item.kind === 'computer' && !item.self) || items.some(item => item.kind === 'phone')) page.append(element(document, 'p', { class: 'dv-note', 'data-host-note': 'true', text: t('hostNote') }));
  return page;
}

// ---- a computer joining, on the computer that asks

// The first open of a computer: which step the entry into a M1ND is at, from the network status (engine/relan status()).
export function entryStep(status) {
  if (!status || typeof status !== 'object') return { step: 'none' };
  const join = status.join, choice = status.entry?.choice;
  if (join) {
    const host = join.target?.machine ?? join.target?.address ?? '';
    if (['requesting', 'waiting'].includes(join.phase)) return { step: 'waiting', host, verification: join.verification ?? null, since: join.startedAt ?? null, expiresAt: join.expiresAt ?? null, phase: join.phase };
    // An import that met a head it cannot verify has stopped: the join shows its failed state with Retry, not the receiving state (G5).
    if (join.phase === 'importing' && join.error?.code === 'head_refused') return { step: 'ended', host, phase: 'failed', error: join.error };
    if (['key', 'importing'].includes(join.phase)) return { step: 'importing', host };
    if (join.phase === 'complete') return { step: 'none' };
    return { step: 'ended', host, phase: join.phase, error: join.error ?? null };
  }
  if (status.paired && choice !== 'undecided' && choice !== 'join') return { step: 'none' };
  if (choice !== 'undecided' && choice !== 'join') return { step: 'none' };
  const found = status.entry?.joinable?.[0];
  if (found) return { step: 'offer', host: found.machine, relanId: found.relanId, address: found.address };
  return choice === 'undecided' ? { step: 'create' } : { step: 'none' };
}

const bubble = (document, language, text, at) => element(document, 'article', { class: 'bubble', 'data-from': 'root:overseer', 'data-own': 'false', 'data-entry-message': 'true' },
  element(document, 'p', { class: 'bubble-meta' }, element(document, 'strong', { class: 'bubble-from', text: language === 'es' ? 'Overseer' : 'Overseer' }), at ? element(document, 'span', { class: 'bubble-time', text: ` ${clockText(language, at)}` }) : null),
  element(document, 'p', { text }));

// The offer, in the Overseer's conversation after Start: a M1ND was found on the network; join it or start a new one.
export function renderJoinOffer(document, { language = 'en', host = '', at = null, busy = false, onJoin, onCreate } = {}) {
  const t = (key, values) => deviceText(language, key, values);
  return element(document, 'div', { class: 'dv-entry', 'data-entry': 'offer' }, bubble(document, language, t('offer', { host }), at),
    element(document, 'div', { class: 'o-acts dv-entry-acts' }, askButton(document, { label: t('startNew'), action: 'entry-create', busy, onclick: () => onCreate?.() }),
      askButton(document, { label: t('askJoin'), action: 'entry-join', primary: true, busy, onclick: () => onJoin?.() })));
}

// The asking computer, after Ask to join: the code DESKTOP shows too, and Cancel request.
export function renderJoinWaiting(document, { language = 'en', host = '', self = '', verification = '', since = null, expiresAt = null, busy = false, onCancel } = {}) {
  const t = (key, values) => deviceText(language, key, values);
  return askFrame(document, { language, shape: 'join', who: 'Overseer', machine: self, icon: 'crown', time: clockText(language, since), title: t('waitTitle', { host }), purpose: t('waitPurpose', { host }),
    attributes: { 'data-ask': 'join-request', 'data-join-asking': host },
    body: [element(document, 'div', { class: 'ask-vcode', 'data-verification': 'true' }, element(document, 'span', { class: 'ask-vl', text: askText(language, 'code') }),
      element(document, 'span', { class: 'ask-vc', text: String(verification ?? '').replace(/^(\d{3})(\d{3})$/, '$1 $2') })),
    element(document, 'p', { class: 'ask-hint', text: t('waitHint', { host, time: clockText(language, expiresAt) }) })],
    actions: [askButton(document, { label: t('cancelRequest'), action: 'join-cancel', busy, onclick: () => onCancel?.() })] });
}

// The record line of the ask to join, under the offer it answered.
export function renderJoinRecord(document, { language = 'en', host = '', self = '', askedAt = null, answeredAt = null } = {}) {
  return element(document, 'div', { class: 'ask-record', 'data-ask-record': 'join' },
    element(document, 'span', { class: 'ask-ri', 'aria-hidden': 'true' }, askIcon(document, 'check', 'icon')),
    element(document, 'div', { class: 'ask-rt' }, element(document, 'p', { class: 'ask-rl' }, element(document, 'b', { text: deviceText(language, 'recordHead') }), ` ${deviceText(language, 'recordRest', { host })}`),
      element(document, 'p', { class: 'ask-rs', text: askText(language, 'answered', { asked: clockText(language, askedAt), who: 'Overseer', machine: self, answered: clockText(language, answeredAt ?? askedAt) }) })));
}

// The end of a request that did not let this computer in, with its two ways on.
export function renderJoinEnded(document, { language = 'en', host = '', phase = 'declined', busy = false, onAgain, onCreate } = {}) {
  const t = (key, values) => deviceText(language, key, values);
  const key = ['declined', 'expired', 'cancelled'].includes(phase) ? phase : 'failed';
  return element(document, 'div', { class: 'dv-entry', 'data-entry': 'ended', 'data-entry-phase': phase },
    element(document, 'p', { class: 'ask-hint dv-entry-line', role: 'status', text: t(key, { host }) }),
    element(document, 'div', { class: 'o-acts dv-entry-acts' }, askButton(document, { label: t('startNew'), action: 'entry-create', busy, onclick: () => onCreate?.() }),
      askButton(document, { label: t('askAgain'), action: 'entry-join', primary: true, busy, onclick: () => onAgain?.() })));
}

export function renderJoinImporting(document, { language = 'en', host = '' } = {}) {
  const t = (key, values) => deviceText(language, key, values);
  return element(document, 'div', { class: 'ss-state working', role: 'status', 'data-entry': 'importing' },
    element(document, 'span', { class: 'ss-si' }, pathIcon(document, 'M12 3a9 9 0 1 1-9 9', 'ss-ic ss-spin')),
    element(document, 'span', { class: 'ss-rt' }, element(document, 'span', { class: 'ss-st', text: t('importing', { host }) }), element(document, 'span', { class: 'ss-sd', text: t('importingDetail') })));
}

// ---- agents on both computers

export const runsOnText = (language, machine) => deviceText(language, 'runsOn', { machine });
export const machinePreview = (language, machine, text) => text ? deviceText(language, 'onMachine', { machine, text }) : deviceText(language, 'onMachine', { machine, text: '' }).replace(/,\s*$/, '');
export const notAnsweringText = (language, machine) => deviceText(language, 'notAnswering', { machine });

// A computer of this M1ND whose service stopped answering, with since when it was last heard.
export function machineAway(machines = [], id) {
  const beat = machines.find(item => item.id === id);
  if (!beat || beat.answers !== false) return null;
  return { machine: id, since: beat.heartbeatAt ?? null };
}

// The state line of a session whose computer stopped answering: it waits for it; Continue here starts a new session on this one.
export function awayLine(language, { machine, since = null, here = '' }) {
  const t = (key, values) => deviceText(language, key, values);
  return { kind: 'away', two: true, plain: t('awayPlain', { machine }), title: since ? t('awayTitle', { machine, time: clockText(language, since) }) : t('awayTitleNow', { machine }), detail: t('awayDetail'),
    actions: [{ id: 'continue-here', label: t('continueHere', { machine: here }), primary: true }] };
}
