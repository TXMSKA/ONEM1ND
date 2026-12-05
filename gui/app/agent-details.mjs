// An agent's Details (board 5-3a to 5-5): its folders, each with Changes and Editor, the place it has in the M1ND when it has no folder,
// Ask first, and its role, provider and project. And the panel of pending cards (board 5-2b to 5-2d): every ask that waits, one card each.
import { renderApproval } from './inspector.mjs';
import { element, icon } from './components.mjs';
import { text as appText } from './i18n.mjs';
import { startText } from './start-copy.mjs';

const SCROLLS_FROM = 5; // the box of folders scrolls from the sixth row, as the setup card does

// "C:\shared\icons counts from the next message." for a folder added while the agent works (board 5-4). `added` are the paths that the live session
// does not hold yet.
export function foldersNote(language, added = []) {
  return added.length ? added.map(path => startText(language, 'detailsFolderLater', { path })).join(' ') : '';
}

function folderRow(document, path, index, t, actions) {
  const small = (label, glyph, action, run) => element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': action, onclick: () => run?.(path) }, icon(document, glyph), element(document, 'span', { text: label }));
  return element(document, 'div', { class: 'nx-row nx-frow', 'data-folder': path },
    element(document, 'span', { class: 'nx-top' }, icon(document, 'folder')),
    element(document, 'span', { class: 'nx-name' },
      element(document, 'span', { class: 'nx-line' }, element(document, 'b', { text: path, title: path }), index === 0 ? element(document, 'span', { class: 'nx-tag', 'data-folder-main': 'true', text: t('detailsMain') }) : null),
      element(document, 'span', { class: 'nx-tools' }, small(t('detailsChanges'), 'document', 'folder-changes', actions.onChanges), small(t('detailsEditor'), 'detach', 'folder-editor', actions.onEditor))),
    element(document, 'button', { type: 'button', class: 'o-btn quiet nx-x', 'data-action': 'folder-remove', 'aria-label': t('detailsRemove'), title: t('detailsRemove'), onclick: () => actions.onRemove?.(path) }, icon(document, 'close')));
}

export function renderAgentFolders(document, model, actions = {}) {
  const t = (key, values) => startText(model.language, key, values);
  const folders = model.folders ?? [];
  const rows = folders.length ? folders.map((path, index) => folderRow(document, path, index, t, actions))
    : [element(document, 'div', { class: 'nx-row nx-muted', 'data-folders-none': 'true' }, icon(document, 'folder'), element(document, 'span', { text: t('detailsNoFolder') }))];
  const field = element(document, 'div', { class: 'nx-field', 'data-agent-folders': String(folders.length) },
    element(document, 'div', { class: 'nx-label' }, element(document, 'span', { text: t('detailsFolders') }),
      element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'folder-add', onclick: () => actions.onAdd?.() }, icon(document, 'plus'), element(document, 'span', { text: t('detailsAdd') }))),
    element(document, 'div', { class: `nx-box${folders.length > SCROLLS_FROM ? ' scrolls' : ''}` }, ...rows),
    model.note ? element(document, 'p', { class: 'nx-hint', 'data-folders-note': 'true', text: model.note }) : null);
  const parts = [field];
  // An agent with no folder has its place in the M1ND (board 5-5).
  if (!folders.length && model.place) parts.push(element(document, 'div', { class: 'nx-field', 'data-agent-place': model.place },
    element(document, 'div', { class: 'nx-label' }, element(document, 'span', { text: t('detailsPlace') })),
    element(document, 'div', { class: 'nx-box' }, element(document, 'div', { class: 'nx-row' }, icon(document, 'folder'), element(document, 'b', { class: 'nx-plain', text: model.place }),
      element(document, 'span', { class: 'nx-end' }, element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'place-open', onclick: () => actions.onOpenPlace?.(model.place) }, icon(document, 'detach'), element(document, 'span', { text: t('projectOpen') })))))));
  const ask = element(document, 'div', { class: 'nx-row nx-ask', 'data-ask-first': String(Boolean(model.askFirst)) }, element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: t('detailsAskFirst') })),
    element(document, 'button', { type: 'button', class: `nx-switch${model.askFirst ? ' on' : ''}`, role: 'switch', 'aria-checked': String(Boolean(model.askFirst)), 'aria-label': t('detailsAskFirst'), 'data-action': 'ask-first',
      onclick: () => actions.onAskFirst?.(!model.askFirst) }));
  const fact = (label, value) => element(document, 'p', { class: 'fact' }, element(document, 'span', { class: 'fact-label', text: label }), element(document, 'span', { class: 'fact-value', text: value }));
  const facts = element(document, 'div', { class: 'nx-card', 'data-agent-facts': 'true' }, fact(t('detailsRole'), model.role ?? ''), fact(t('detailsProvider'), model.provider ?? ''), fact(t('detailsProject'), model.project || t('detailsNoProject')));
  return element(document, 'div', { class: 'nx-side', 'data-agent-folders-panel': 'true' }, ...parts, ask, facts);
}

// The pending cards (board 5-2b to 5-5d): a header with the clock, "Pending" and the count, and a card for each ask that waits. `items` are
// { approval, who, machine, time }; the card is the permission card of the conversation (renderApproval), so it answers the same way.
export function renderPendingPanel(document, model, actions = {}) {
  const t = (key, values) => startText(model.language, key, values), items = model.items ?? [], count = items.length;
  const header = element(document, 'header', { class: 'o-ch', 'data-pending-header': String(count) },
    element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, 'timer')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: t('pendingTitle') }), element(document, 'p', { class: 'o-cs', text: t(count === 1 ? 'pendingOne' : 'pendingMany', { count }) })),
    element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'pending-close', onclick: () => actions.onClose?.() }, element(document, 'span', { text: t('pendingClose') })));
  const cards = items.map(item => renderApproval(document, item.approval, model.text ?? ((key, values) => appText(model.language, key, values)), actions.onAnswer, item.busy === true, item.allowAlways !== false, null,
    { language: model.language, who: item.who, machine: item.machine ?? '' }));
  const body = element(document, 'div', { class: `transcript nx-tr top${count > 1 ? ' nx-pending' : ''}${count > 4 ? ' scrolled nx-scrollbar' : ''}`, 'data-pending-list': String(count) }, ...cards);
  return element(document, 'section', { class: 'o-panel o-chat pending-panel', 'data-pending-panel': 'true' }, header, body);
}
