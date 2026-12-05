import { element, pathIcon } from './components.mjs';
import { clockText } from './ask-card.mjs';

// Stop all and resume all (task 070, B21c, board frames 13.13 to 13.15). The bar menu stops every session that runs on this
// computer at once; the middle column then lists each one with what it was doing: stopped at a safe point, or cut while a command
// ran or during a reply. Resume all starts them again; a cut run is repeated first, and the list says which ones repeat.
const COPY = {
  menuStop: ['Stop', 'Detener'],
  menuWorking: ['{count} working', '{count} trabajando'],
  menuResume: ['Resume', 'Reanudar'],
  menuStopped: ['{count} stopped', '{count} detenidas'],
  menuStoppedOne: ['1 stopped', '1 detenida'],
  stoppedTitle: ['{count} sessions stopped', '{count} sesiones detenidas'],
  stoppedTitleOne: ['1 session stopped', '1 sesión detenida'],
  stoppedSub: ['Stopped at {time} by you', 'Detenidas a las {time} desde este dispositivo'],
  resumingTitle: ['Resuming {count} sessions', 'Reanudando {count} sesiones'],
  resumingTitleOne: ['Resuming 1 session', 'Reanudando 1 sesión'],
  resumedSub: ['Resumed at {time} by you', 'Reanudadas a las {time} desde este dispositivo'],
  safe: ['Stopped at a safe point and noted where it stood.', 'Se detuvo en un punto seguro y anotó dónde estaba.'],
  cutCommand: ['Cut while running {what}. It is repeated first.', 'Se cortó mientras ejecutaba {what}. Se repite primero.'],
  cutReply: ['Cut during a reply. It is asked again first.', 'Se cortó durante una respuesta. Se pide de nuevo primero.'],
  stopFailed: ['It could not be stopped; it may still be running.', 'No se pudo detener; puede seguir trabajando.'],
  cut: ['Cut', 'Cortada'],
  resumed: ['Resumed', 'Reanudada'],
  repeating: ['Repeating', 'Repitiendo'],
  failed: ['Not resumed', 'Sin reanudar'],
  resumedLine: ['Resumed where it stood.', 'Siguió donde estaba.'],
  repeatCommand: ['Running {what} again.', 'Ejecutando {what} de nuevo.'],
  repeatReply: ['Asking the cut reply again.', 'Pidiendo de nuevo la respuesta cortada.'],
  resumeFailed: ['It could not start again; open it to retry.', 'No pudo volver a empezar; se puede reintentar desde su conversación.'],
  footCut: ['{count} runs were cut. They are repeated first.', '{count} ejecuciones se cortaron. Se repiten primero.'],
  footCutOne: ['1 run was cut. It is repeated first.', '1 ejecución se cortó. Se repite primero.'],
  footSafe: ['Every session stopped at a safe point.', 'Todas las sesiones se detuvieron en un punto seguro.'],
  footResumed: ['{resumed} resumed. {repeating} repeat what was cut, then go on.', '{resumed} reanudadas. {repeating} repiten lo cortado y siguen.'],
  footResumedAll: ['{resumed} resumed where they stood.', '{resumed} reanudadas donde estaban.'],
  resumeAll: ['Resume all {count}', 'Reanudar las {count}'],
  resumeOne: ['Resume', 'Reanudar'],
  close: ['Close', 'Cerrar'],
  none: ['No session was running.', 'No había ninguna sesión trabajando.'],
  resumedToast: ['{count} sessions resumed', '{count} sesiones reanudadas'],
  resumedToastOne: ['1 session resumed', '1 sesión reanudada'],
};

export function sweepText(language, key, values = {}) {
  const pair = COPY[key];
  if (!pair) throw new Error(`Unknown stop-all copy: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ''));
}

// A count beside a menu entry, in the singular where the language has one for it.
export const sweepCount = (language, key, count) => sweepText(language, count === 1 && COPY[`${key}One`] ? `${key}One` : key, { count });

const GLYPH = { stop: 'M7 7h10v10H7z', play: 'M8 5v14l11-7z', x: 'M6 6l12 12M18 6 6 18', right: 'M9 6l6 6-6 6', agent: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3',
  lead: 'M12 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M18 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M12 9v3M7.5 15.5 12 12l4.5 3.5',
  crown: 'M3 8l4 4 5-7 5 7 4-4-2 11H5z' };
const glyph = (document, name, className = 'icon') => pathIcon(document, GLYPH[name] ?? GLYPH.agent, className);

// The words of one row: what the session was doing when it was stopped, or what it does now that it resumes.
export function sweepRow(language, item, phase) {
  const t = (key, values) => sweepText(language, key, values);
  const what = item.cut?.what ?? '';
  if (phase === 'resuming') {
    if (item.state === 'failed' || item.state === 'gone') return { detail: t('resumeFailed'), tag: t('failed'), tone: 'cut' };
    if (item.cut?.kind === 'command') return { detail: t('repeatCommand', { what }), tag: t('repeating'), tone: 'run' };
    if (item.cut?.kind === 'reply') return { detail: t('repeatReply'), tag: t('repeating'), tone: 'run' };
    return { detail: t('resumedLine'), tag: t('resumed'), tone: 'ok' };
  }
  if (item.state === 'failed') return { detail: t('stopFailed'), tag: '', tone: '' };
  if (item.cut?.kind === 'command') return { detail: t('cutCommand', { what }), tag: t('cut'), tone: 'cut' };
  if (item.cut?.kind === 'reply') return { detail: t('cutReply'), tag: t('cut'), tone: 'cut' };
  return { detail: t('safe'), tag: '', tone: '' };
}

// `record` is the service's stop-all record; `phase` is stopped or resuming. `nameOf` and `iconOf` turn a unit id into its name and
// glyph; `onOpen` opens a conversation, `onResume` resumes all, `onClose` closes the panel.
export function renderSweepPanel(document, record, { language = 'en', phase = 'stopped', nameOf = id => id, iconOf = () => 'agent', busy = false, onOpen, onResume, onClose } = {}) {
  const t = (key, values) => sweepText(language, key, values);
  const items = phase === 'resuming' ? record.resumed ?? [] : (record.sessions ?? []);
  const count = items.length;
  const title = phase === 'resuming' ? t(count === 1 ? 'resumingTitleOne' : 'resumingTitle', { count }) : t(count === 1 ? 'stoppedTitleOne' : 'stoppedTitle', { count });
  const sub = phase === 'resuming' ? t('resumedSub', { time: clockText(language, record.resumedAt) }) : t('stoppedSub', { time: clockText(language, record.stoppedAt) });
  const header = element(document, 'div', { class: 'sw-head', 'data-sweep-header': phase },
    element(document, 'span', { class: 'o-av sw-av', 'aria-hidden': 'true' }, glyph(document, phase === 'resuming' ? 'play' : 'stop')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: title }), element(document, 'p', { class: 'o-cs', text: sub })),
    element(document, 'button', { type: 'button', class: 'btn quiet sw-close', 'data-action': 'close-sweep', 'aria-label': t('close'), title: t('close'), onclick: onClose }, glyph(document, 'x')));
  const list = element(document, 'div', { class: 'sw-list', 'data-sweep-list': String(count) });
  for (const item of items) {
    const words = sweepRow(language, item, phase);
    list.append(element(document, 'button', { type: 'button', class: 'sw-row', 'data-sweep-row': item.unitId, 'data-sweep-cut': item.cut?.kind ?? 'safe', onclick: () => onOpen?.(item.unitId) },
      element(document, 'span', { class: 'o-av sw-ra', 'aria-hidden': 'true' }, glyph(document, iconOf(item.unitId))),
      element(document, 'span', { class: 'o-rt' }, element(document, 'span', { class: 'o-rn', text: nameOf(item.unitId) }), element(document, 'span', { class: 'o-rp sw-detail', text: words.detail })),
      words.tag ? element(document, 'span', { class: `sw-tag${words.tone ? ` ${words.tone}` : ''}`, 'data-sweep-tag': words.tone || 'none', text: words.tag }) : null,
      glyph(document, 'right', 'icon sw-go')));
  }
  if (!count) list.append(element(document, 'p', { class: 'sw-empty', text: t('none') }));
  const cut = items.filter(item => item.cut && item.cut.kind !== 'safe').length;
  const foot = element(document, 'div', { class: 'sw-foot', 'data-sweep-footer': phase });
  if (phase === 'resuming') {
    const repeating = items.filter(item => item.state === 'repeating').length, resumed = items.filter(item => item.state === 'resumed').length;
    foot.append(element(document, 'span', { class: 'sw-ft', text: repeating ? t('footResumed', { resumed, repeating }) : t('footResumedAll', { resumed }) }),
      element(document, 'button', { type: 'button', class: 'btn o-btn', 'data-action': 'close-sweep-done', text: t('close'), onclick: onClose }));
  } else {
    const resumable = items.filter(item => item.state === 'stopped').length;
    foot.append(element(document, 'span', { class: 'sw-ft', text: cut ? t(cut === 1 ? 'footCutOne' : 'footCut', { count: cut }) : t('footSafe') }));
    if (resumable) foot.append(element(document, 'button', { type: 'button', class: 'btn o-btn primary', 'data-action': 'resume-all', 'aria-busy': busy ? 'true' : 'false', disabled: busy ? '' : null,
      onclick: onResume }, glyph(document, 'play'), resumable === 1 ? t('resumeOne') : t('resumeAll', { count: resumable })));
  }
  return element(document, 'section', { class: 'chat-panel sw-panel', 'data-sweep': phase, 'aria-label': title }, header, list, foot);
}
