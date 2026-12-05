import { element, pathIcon } from './components.mjs';
import { askButton, askFrame } from './ask-card.mjs';
import { displayName } from './hierarchy.mjs';

// Agents writing in one folder (board row 8, frames 8-1 to 8-5 and the Offer of 12-4): the wait for a writer with "Stop waiting", the offer
// to install Git and its two results, the line a join leaves, the conflict card with a choice per file, and the offer for copies a crash
// left. The service keeps all of it (write-queue.mjs, git-setup.mjs, work-copies.mjs); this file draws it with the app's own pieces.
const COPY = {
  waitingFor: ['Waiting for {name}', 'Espera a {name}'],
  stopWaiting: ['Stop waiting', 'No esperar'],
  writing: ['{name} is writing in {folder}.', '{name} está escribiendo en {folder}.'],
  // Why an agent waits when no copy of its own can be made (E:9.3), in the pattern of the sentence of 8-2c.
  whyUncommitted: ['{folder} has changes not saved in Git. One agent writes at a time.', '{folder} tiene cambios sin guardar en Git. Escribe un agente por vez.'],
  whyFilters: ['{folder} has Git filters of its own. One agent writes at a time.', '{folder} tiene filtros de Git propios. Escribe un agente por vez.'],
  whyNotRepository: ['{folder} is not a Git repository. One agent writes at a time.', '{folder} no es un repositorio de Git. Escribe un agente por vez.'],
  whyGitMissing: ['Git is not installed. One agent writes at a time.', 'Git no está instalado. Escribe un agente por vez.'],
  whyPathTooLong: ['The path of the copy would be too long. One agent writes at a time.', 'La ruta de la copia sería demasiado larga. Escribe un agente por vez.'],
  whyNameTaken: ['A copy with that name is already there. One agent writes at a time.', 'Ya hay una copia con ese nombre. Escribe un agente por vez.'],
  whyTooBig: ['{folder} is too big to copy. One agent writes at a time.', '{folder} es demasiado grande para copiarla. Escribe un agente por vez.'],
  whyGitFailed: ['Git could not make the copy. One agent writes at a time.', 'Git no pudo hacer la copia. Escribe un agente por vez.'],
  whySessionOpen: ['Its session is already open in {folder}. One agent writes at a time.', 'Su sesión ya está abierta en {folder}. Escribe un agente por vez.'],
  leadChose: ['{lead} chose {side}', '{lead} eligió {side}'],
  gitTitle: ['Install Git?', '¿Instalar Git?'],
  gitPurpose: ['With Git, several agents can write in {folder} at once. Installed with winget.', 'Con Git, varios agentes pueden escribir a la vez en {folder}. Se instala con winget.'],
  gitPurposeSome: ['With Git, several agents can write in a folder at once. Installed with winget.', 'Con Git, varios agentes pueden escribir a la vez en una carpeta. Se instala con winget.'],
  notNow: ['Not now', 'Ahora no'], install: ['Install', 'Instalar'], retry: ['Retry', 'Reintentar'],
  gitDone: ['Git installed', 'Git instalado'], gitDonePurpose: ['Each agent now works in its own copy.', 'Cada agente trabaja ahora en su copia.'],
  gitFailed: ['Git was not installed', 'Git no se instaló'],
  failNetwork: ['winget found no network. One agent writes at a time.', 'winget no encontró red. Escribe un agente por vez.'],
  failNoWinget: ['winget was not found. One agent writes at a time.', 'No se encontró winget. Escribe un agente por vez.'],
  failRights: ['winget was refused permission. One agent writes at a time.', 'winget no tuvo permiso. Escribe un agente por vez.'],
  failOther: ['winget did not finish: {detail} One agent writes at a time.', 'winget no terminó: {detail} Escribe un agente por vez.'],
  failOtherPlain: ['winget did not finish. One agent writes at a time.', 'winget no terminó. Escribe un agente por vez.'],
  joined: ['Joined {count} files', '{count} archivos unidos'], joinedOne: ['Joined 1 file', '1 archivo unido'],
  notJoined: ['Not joined: both changed {count} files', 'Sin unir: ambos cambiaron {count} archivos'],
  notJoinedOne: ['Not joined: both changed a file', 'Sin unir: ambos cambiaron un archivo'],
  conflict: ['Conflict', 'Conflicto'], files: ['{count} files', '{count} archivos'], fileOne: ['1 file', '1 archivo'],
  keep: ['Keep', 'Conservar'], askLead: ['Ask lead', 'Consultar líder'], folderSide: ['Folder', 'Carpeta'],
  leftOne: ['A copy was left after a crash', 'Quedó una copia tras un cierre inesperado'], leftTwo: ['Two copies were left after a crash', 'Quedaron dos copias tras un cierre inesperado'],
  leftMany: ['{count} copies were left after a crash', 'Quedaron {count} copias tras un cierre inesperado'],
  copyOf: ['{name} copy', 'Copia de {name}'], remove: ['Remove', 'Quitar'], keepCopies: ['Keep', 'Conservar'],
  folderNotFound: ['Folder not found', 'Carpeta no encontrada'],
  computerOnly: ['This is answered on the computer.', 'Esto se responde en la computadora.'],
};

export function copiesText(language, key, values = {}) {
  const pair = COPY[key] ?? [key, key];
  return String(pair[language === 'es' ? 1 : 0]).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
}

// Paths of the board's own drawing (the frames' icons): a warning, an information circle, a bin, a restore arrow, a download arrow.
const ICONS = {
  alert: 'M12 4 2.8 19.5h18.4zM12 10v4M12 17v.01', info: 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 8v.01', trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13',
  restore: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5', download: 'M12 4v11M7 11l5 5 5-5M5 20h14', stop: 'M7 7h10v10H7z', file: 'M6 3h9l3 3v15H6zM15 3v4h4', folder: 'M3 6h6l2 2h10v11H3z',
};
const icon = (document, name, className = 'icon') => pathIcon(document, ICONS[name], className);

const WHY = { uncommitted: 'whyUncommitted', filters: 'whyFilters', not_repository: 'whyNotRepository', git_missing: 'whyGitMissing', path_too_long: 'whyPathTooLong',
  name_taken: 'whyNameTaken', copy_too_big: 'whyTooBig', git_failed: 'whyGitFailed', session_open: 'whySessionOpen' };

export const writerName = live => displayName(String(live?.waitingOn ?? '').split(':').at(-1));

// 8-1: the agent's message waits for the agent writing in the same folder. The line has the mark of an agent not working, the words,
// and "Stop waiting"; the folder is named under it.
export function renderWriterWait(document, live, { language = 'en', onStop, busy = false } = {}) {
  const name = writerName(live);
  const line = element(document, 'div', { class: 'ss-state plain waitingon', role: 'status', 'data-session-state': 'waiting-on', 'data-waiting-on': live.waitingOn ?? '' },
    element(document, 'span', { class: 'o-mark idle', 'aria-hidden': 'true' }), element(document, 'span', { class: 'ss-st', text: copiesText(language, 'waitingFor', { name }) }),
    element(document, 'span', { class: 'ss-sa' }, element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'session-stop-waiting', 'aria-busy': busy ? 'true' : 'false',
      disabled: busy ? '' : null, onclick: () => onStop?.() }, icon(document, 'stop', 'icon'), element(document, 'span', { text: copiesText(language, 'stopWaiting') }))));
  // The hint says why: no copy could be made (E:9.3) or, when nothing else is the cause, who writes in the folder (8-1).
  const cause = WHY[live.why] ? copiesText(language, WHY[live.why], { folder: live.folder ?? '' }) : '';
  const hint = live.folder ? element(document, 'p', { class: 'ss-hint', 'data-writer-hint': live.why ?? 'one_writer', text: cause || copiesText(language, 'writing', { name, folder: live.folder }) }) : null;
  return element(document, 'div', { class: 'ss-writer-wait' }, line, hint);
}

// 8-2a, 8-2b, 8-2c and the Offer of 12-4: the card of the offer to install Git, in its four states.
export function renderGitOffer(document, item, { language = 'en', busy = false, phone = false, onAnswer } = {}) {
  const t = (key, values) => copiesText(language, key, values);
  const attributes = { 'data-ask': item.askId ?? item.id, 'data-ask-state': item.state, 'data-offer': 'git' };
  const base = { language, shape: 'offer', who: 'ONEM1ND', machine: item.machine, icon: 'info', position: item.position, count: item.count, attributes };
  if (item.state === 'installed') return askFrame(document, { ...base, title: t('gitDone'), purpose: t('gitDonePurpose'), actions: [] });
  const computer = phone ? element(document, 'p', { class: 'ask-hint', 'data-computer-required': 'true', text: t('computerOnly') }) : null;
  if (item.state === 'failed') {
    const result = item.result ?? {}, detail = String(result.detail ?? '').trim();
    const why = result.cause === 'network' ? t('failNetwork') : result.cause === 'no-winget' ? t('failNoWinget') : result.cause === 'rights' ? t('failRights')
      : detail ? t('failOther', { detail: /[.!?]$/.test(detail) ? detail : `${detail}.` }) : t('failOtherPlain');
    return askFrame(document, { ...base, title: t('gitFailed'), purpose: why, body: [computer], actions: phone ? [] : [
      askButton(document, { label: t('notNow'), action: 'git-not-now', quiet: true, busy, onclick: () => onAnswer?.({ decision: 'not-now' }) }),
      askButton(document, { label: t('retry'), action: 'git-retry', primary: true, icon: 'restore', busy, onclick: () => onAnswer?.({ decision: 'retry' }) })] });
  }
  const working = item.state === 'installing' || busy;
  const place = item.folder ? t('gitPurpose', { folder: item.folder }) : t('gitPurposeSome');
  return askFrame(document, { ...base, title: t('gitTitle'), purpose: place, body: [computer], actions: phone ? [] : [
    askButton(document, { label: t('notNow'), action: 'git-not-now', quiet: true, busy: working, onclick: () => onAnswer?.({ decision: 'not-now' }) }),
    askButton(document, { label: t('install'), action: 'git-install', primary: true, icon: 'download', busy: working, onclick: () => onAnswer?.({ decision: 'install' }) })] });
}

// 8-3 and the line above the conflict card of 8-4: what a join left. A clean join leaves one line; a join that could not go leaves another.
export function renderJoinLine(document, join, { language = 'en' } = {}) {
  const t = (key, values) => copiesText(language, key, values);
  if (join.state === 'conflict') {
    return element(document, 'div', { class: 'ss-state plain not-joined', role: 'status', 'data-join-line': 'conflict', 'data-join': join.id },
      icon(document, 'alert', 'ss-ic'), element(document, 'span', { class: 'ss-st', text: join.conflicts === 1 ? t('notJoinedOne') : t('notJoined', { count: join.conflicts }) }));
  }
  return element(document, 'div', { class: 'ss-state plain joined', role: 'status', 'data-join-line': 'joined', 'data-join': join.id },
    pathIcon(document, 'M5 12l4.5 4.5L19 7', 'ss-ic'), element(document, 'span', { class: 'ss-st', text: join.files === 1 ? t('joinedOne') : t('joined', { count: join.files }) }));
}

// 8-4a, 8-4b: one row per file both agents changed, with the file's name and three choices: the copy's agent, the other side, Ask lead.
// A choice answers that file at once; the list scrolls when it is long.
export function renderCopyConflict(document, item, { language = 'en', busy = false, phone = false, copyName = '', nameOf = id => id, onAnswer } = {}) {
  const t = (key, values) => copiesText(language, key, values);
  // A file the person decided leaves the card; a file the lead decided stays, with who chose and what (E:9.4).
  const rows = (item.rows ?? []).filter(row => !row.choice || row.chosenBy);
  const total = rows.length;
  const side = row => (row.folderBy ? nameOf(row.folderBy) : t('folderSide'));
  const choices = row => [
    askButton(document, { label: copyName, action: 'copy-keep-copy', busy, disabled: phone, onclick: () => onAnswer?.({ decision: 'keep', path: row.path, side: 'copy' }) }),
    askButton(document, { label: side(row), action: 'copy-keep-folder', busy, disabled: phone, onclick: () => onAnswer?.({ decision: 'keep', path: row.path, side: 'folder' }) }),
    // Only where the agents have a lead to ask (E:9.4).
    ...(item.leadId ? [askButton(document, { label: t('askLead'), action: 'copy-ask-lead', busy, disabled: phone, onclick: () => onAnswer?.({ decision: 'keep', path: row.path, side: 'lead' }) })] : [])];
  const decided = row => element(document, 'span', { class: 'copy-keep copy-lead-chose', 'data-lead-chose': row.choice, text: t('leadChose', { lead: nameOf(row.chosenBy), side: row.choice === 'copy' ? copyName : side(row) }) });
  const list = element(document, 'div', { class: `ask-items copy-rows${total > 4 ? ' scrolls' : ''}`, 'data-copy-rows': String(rows.length) }, ...rows.map(row => element(document, 'div', { class: 'ask-row copy-row', 'data-copy-file': row.path },
    icon(document, 'file', 'icon'), element(document, 'b', { class: 'copy-name', title: row.path, text: row.path }),
    ...(row.choice ? [decided(row)] : [element(document, 'span', { class: 'copy-keep', text: t('keep') }), element(document, 'span', { class: `copy-choices${item.leadId ? '' : ' two'}` }, ...choices(row))]))));
  const head = element(document, 'div', { class: 'ask-from' }, element(document, 'span', { class: 'ask-fav', 'aria-hidden': 'true' }, icon(document, 'alert', 'icon')),
    element(document, 'span', { class: 'ask-who' }, element(document, 'b', { class: 'ask-name', text: t('conflict') })),
    element(document, 'span', { class: 'ask-count', text: total === 1 ? t('fileOne') : t('files', { count: total }) }));
  return element(document, 'section', { class: 'ask-card', 'data-ask-shape': 'conflict', 'data-conflict': 'copy', 'data-ask': item.askId ?? item.id, 'data-ask-state': item.state }, head, list,
    phone ? element(document, 'p', { class: 'ask-hint', 'data-computer-required': 'true', text: t('computerOnly') }) : null);
}

// 8-5: copies a crash left, in one card, with Remove and Keep.
export function renderCopiesOffer(document, item, { language = 'en', busy = false, phone = false, nameOf = id => id, onAnswer } = {}) {
  const t = (key, values) => copiesText(language, key, values);
  const copies = item.copies ?? [], n = copies.length;
  const title = n === 1 ? t('leftOne') : n === 2 ? t('leftTwo') : t('leftMany', { count: n });
  const list = element(document, 'div', { class: 'ask-items copy-list', 'data-copies': String(n) }, ...copies.map(copy => element(document, 'div', { class: 'ask-row copy-leftover', 'data-copy': copy.id },
    icon(document, 'folder', 'icon'), element(document, 'span', { class: 'ask-rt' }, element(document, 'span', { class: 'ask-in', text: t('copyOf', { name: nameOf(copy.unitId) }) }),
      // A copy whose folder is gone reads its state under the name in place of the path (Executor, G2 follow-up); Remove clears its record.
      element(document, 'span', { class: 'ask-is', title: copy.path, text: copy.gone ? t('folderNotFound') : copy.path })))));
  return askFrame(document, { language, shape: 'offer', who: 'ONEM1ND', machine: item.machine, icon: 'info', title, body: [list], position: item.position, count: item.count,
    attributes: { 'data-ask': item.askId ?? item.id, 'data-ask-state': item.state, 'data-offer': 'copies' },
    actions: phone ? [] : [
      element(document, 'button', { type: 'button', class: 'o-btn danger', 'data-action': 'copies-remove', 'aria-busy': busy ? 'true' : 'false', disabled: busy ? '' : null,
        onclick: () => onAnswer?.({ decision: 'remove' }) }, icon(document, 'trash', 'icon'), element(document, 'span', { text: t('remove') })),
      askButton(document, { label: t('keepCopies'), action: 'copies-keep', primary: true, busy, onclick: () => onAnswer?.({ decision: 'keep' }) })] });
}
