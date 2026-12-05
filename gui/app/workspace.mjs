import { element, icon } from './components.mjs';
import { clientLabel } from './clusters.mjs';
import { unitDisplayName } from './hierarchy.mjs';
import { text } from './i18n.mjs';
import { sessionText } from './session-copy.mjs';

export function renderConversationHeader(document, { unit, session, language, waiting, onMore, place = '', runsOn = '' }) {
  const t = key => text(language, key);
  const runtime = session?.runsIn ?? unit.runsIn;
  // With sessions (B21b) the state is the state line's and the row's; the header names who answers and where it works.
  if (unit.live) {
    const provider = clientLabel(runtime?.client ?? session?.client, language);
    const sub = [provider, place ? sessionText(language, 'worksInPlace', { place }) : '', runsOn ? sessionText(language, 'runsOn', { machine: runsOn }) : ''].filter(Boolean).join(', ');
    return element(document, 'header', { class: 'o-ch', 'data-conversation-header': unit.id },
      element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, unit.role === 'overseer' ? 'crown' : 'executor')),
      element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: unitDisplayName(unit), title: unitDisplayName(unit) }), element(document, 'p', { class: 'o-cs', text: sub })),
      headerButtons(document, { label: t('cardMore'), onMore }));
  }
  const subtitle = [clientLabel(runtime?.client ?? session?.client, language), runtime?.account, runtime?.model].filter(Boolean).join(', ');
  const state = waiting ? 'waitingForPermission' : session && session.state !== 'stopped' || ['working', 'idle'].includes(unit.status) ? 'ready' : 'finalNotStarted';
  return element(document, 'header', { class: 'o-ch', 'data-conversation-header': unit.id },
    element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, unit.role === 'overseer' ? 'crown' : 'executor')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: unitDisplayName(unit), title: unitDisplayName(unit) }), element(document, 'p', { class: 'o-cs', text: subtitle })),
    // The board (4-15a) has no state text beside the pair; only a permission that waits says so.
    waiting ? element(document, 'span', { class: 'o-state' }, element(document, 'span', { class: 'o-mark waiting', 'aria-hidden': 'true' }), t(state)) : null,
    headerButtons(document, { label: t('cardMore'), onMore }));
}

// The header's pair of bare icons (board dv-kit.mjs:106-113): History, then More. This draws More; the History button and the
// rule that both show only on a conversation that has started are added by the header hook (history-view.mjs).
function headerButtons(document, { label, onMore }) {
  return element(document, 'span', { class: 'o-hbtns', 'data-header-buttons': 'true' },
    element(document, 'button', { type: 'button', class: 'icon-button agent-more', 'data-action': 'agent-more', 'aria-label': label, title: label, onclick: onMore }, icon(document, 'more')));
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
