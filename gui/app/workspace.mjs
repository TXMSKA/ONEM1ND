import { element, icon } from './components.mjs';
import { clientLabel } from './clusters.mjs';
import { unitDisplayName } from './hierarchy.mjs';
import { text } from './i18n.mjs';

export function renderConversationHeader(document, { unit, session, language, waiting, onMore }) {
  const t = key => text(language, key);
  const runtime = session?.runsIn ?? unit.runsIn;
  const subtitle = [clientLabel(runtime?.client ?? session?.client, language), runtime?.account, runtime?.model].filter(Boolean).join(', ');
  const state = waiting ? 'waitingForPermission' : session && session.state !== 'stopped' || ['working', 'idle'].includes(unit.status) ? 'ready' : 'finalNotStarted';
  return element(document, 'header', { class: 'o-ch', 'data-conversation-header': unit.id },
    element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, unit.role === 'overseer' ? 'crown' : 'executor')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: unitDisplayName(unit) }), element(document, 'p', { class: 'o-cs', text: subtitle })),
    element(document, 'span', { class: 'o-state' }, element(document, 'span', { class: `o-mark ${waiting ? 'waiting' : state === 'ready' ? 'ready' : 'idle'}`, 'aria-hidden': 'true' }), t(state)),
    element(document, 'button', { type: 'button', class: 'icon-button agent-more', 'data-action': 'agent-more', 'aria-label': t('cardMore'), onclick: onMore }, icon(document, 'more')));
}

export function renderWorkspace(document, { list, conversation, language }) {
  const root = element(document, 'div', { class: 'o-work', 'data-conversation-workspace': 'true' });
  const chat = element(document, 'section', { class: 'o-panel o-chat', 'data-conversation-panel': 'true', 'aria-label': text(language, 'conversations') }, conversation);
  const canvas = element(document, 'section', { class: 'o-panel o-canvas', 'data-canvas-panel': 'true', 'aria-label': text(language, 'map') },
    // The canvas is one focusable stop, so a dialog opened from its menu can give focus back to it.
    element(document, 'div', { class: 'map', tabindex: '0', 'data-action': 'canvas', 'aria-label': text(language, 'map') }));
  root.append(list, chat, canvas);
  return root;
}
