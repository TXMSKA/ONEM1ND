// The project panel (board 6-08a to 6-08e, 6-11): the project's name and its count, two tabs, Agents and Resources, and under them the
// project's folder (with Change) and the list of the tab. Resources lists only this project's boards (Blueprint) and texts (Void).
// The folder is linked and changed through the routes that exist: POST /cluster-links, PATCH /clusters/:id with the link and
// DELETE /cluster-links/:id (start-api.mjs). The panel draws only Change (board 6-08); `onChange` is the caller's.
import { clientLabel, clusterLead } from './clusters.mjs';
import { element, icon } from './components.mjs';
import { displayName, hierarchyIcon, unitDisplayName } from './hierarchy.mjs';
import { startText } from './start-copy.mjs';

const MANY = 11; // from the twelfth row the list scrolls (board 6-08b, 6-08e)

// The editors the project owns: its repository's name is the `project` of each one. A folder project that has no repository name owns none.
export function projectResources(cluster, editors = []) {
  const name = cluster?.link?.kind === 'repository' ? cluster.link.projectId : null;
  return name ? [...editors].filter(item => item && item.project === name && ['blueprint', 'void'].includes(item.kind)) : [];
}

// The agents of the project, the lead first (board 6-08a): the others in the order of their names.
export function projectAgents(cluster, units = []) {
  const members = units.filter(unit => unit && !unit.removed && unit.role !== 'master' && cluster.members.includes(unit.id));
  const lead = clusterLead(cluster, units);
  return [...members].sort((a, b) => (b.id === lead?.id) - (a.id === lead?.id) || unitDisplayName(a).localeCompare(unitDisplayName(b)));
}

function line(document, { glyph, name, sub = '', end = [], attributes = {}, onActivate = null }) {
  const row = element(document, 'div', { class: 'nx-row', ...attributes, ...(onActivate ? { role: 'button', tabindex: '0' } : {}) },
    glyph ? icon(document, glyph) : null,
    element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: name }), sub ? element(document, 'small', { text: sub }) : null),
    element(document, 'span', { class: 'nx-end' }, ...end));
  if (onActivate) {
    row.addEventListener('click', event => { if (!event?.target?.closest?.('button')) onActivate(); });
    row.addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && event.target === row) { event.preventDefault?.(); onActivate(); } });
  }
  return row;
}

function folderField(document, model, actions, t) {
  const link = model.link, kind = model.cluster.link?.kind ?? 'none', path = link?.localPath ?? null;
  const change = element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': kind === 'none' ? 'link-folder' : 'project-change-folder', onclick: () => actions.onChange?.() },
    element(document, 'span', { text: t(kind === 'none' ? 'projectLinkFolder' : 'projectChange') }));
  let row;
  if (kind === 'none') row = element(document, 'div', { class: 'nx-row nx-muted', 'data-folder-state': 'none' }, icon(document, 'folder'), element(document, 'span', { text: t('projectNoFolder') }));
  else {
    row = element(document, 'div', { class: 'nx-row', 'data-folder-state': path ? 'known' : model.loading ? 'loading' : 'missing', ...(path ? { 'data-folder': path } : {}) }, icon(document, 'folder'),
      element(document, 'span', { class: 'nx-path', title: path ?? '', text: path ?? startText(model.language, model.loading ? 'loadingFolder' : model.unreadable ? 'unavailable' : 'notOnMachine') }),
      null);
  }
  return element(document, 'div', { class: 'nx-field', 'data-project-folder': kind }, element(document, 'div', { class: 'nx-label' }, element(document, 'span', { text: t('projectFolder') }), change), element(document, 'div', { class: 'nx-box' }, row));
}

function listBody(document, model, actions, t) {
  const lang = model.language;
  if (model.tab === 'resources') {
    const items = projectResources(model.cluster, model.editors);
    if (!items.length) return element(document, 'p', { class: 'nx-hint nx-empty', 'data-project-empty': 'resources', text: t('projectNoResources') });
    const rows = items.map(item => line(document, { glyph: item.kind === 'blueprint' ? 'blueprint' : 'document', name: item.title || item.path || '', sub: t(item.kind === 'blueprint' ? 'resourceBoard' : 'resourceText'),
      attributes: { 'data-resource': item.id, 'data-resource-kind': item.kind },
      end: [element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'project-open-resource', onclick: () => actions.onOpenResource?.(item) }, icon(document, 'detach'), element(document, 'span', { text: t('projectOpen') }))] }));
    return element(document, 'div', { class: `nx-box${rows.length > MANY ? ' scrolls' : ''}`, 'data-project-list': 'resources' }, ...rows);
  }
  const agents = projectAgents(model.cluster, model.units), lead = clusterLead(model.cluster, model.units);
  if (!agents.length) return element(document, 'div', { class: 'nx-empty', 'data-project-empty': 'agents' }, element(document, 'p', { class: 'nx-hint', text: t('projectNoAgents') }),
    actions.onNewAgent ? element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'new-agent', onclick: () => actions.onNewAgent() }, element(document, 'span', { text: startText(lang, 'mapAddAgent') })) : null);
  const rows = agents.map(unit => line(document, { glyph: hierarchyIcon(unit), name: unitDisplayName(unit), sub: clientLabel(unit.runsIn?.client, lang) || '',
    attributes: { 'data-cluster-agent': unit.id }, onActivate: actions.onOpenAgent ? () => actions.onOpenAgent(unit) : null,
    end: unit.id === lead?.id ? [element(document, 'span', { class: 'nx-tag', 'data-lead': 'true', text: t('projectLead') })] : [] }));
  return element(document, 'div', { class: `nx-box${rows.length > MANY ? ' scrolls' : ''}`, 'data-project-list': 'agents' }, ...rows);
}

export function renderProjectPanel(document, model, actions = {}) {
  const t = (key, values) => startText(model.language, key, values);
  const cluster = model.cluster, count = projectAgents(cluster, model.units).length;
  model.tab ??= 'agents';
  const root = element(document, 'section', { class: 'chat-panel agent-conversation project-panel', 'data-project-panel': cluster.id, 'data-agent-tab': model.tab });
  const tabs = element(document, 'div', { class: 'session-tabs', role: 'tablist' });
  const body = element(document, 'div', { class: 'transcript nx-tr top', 'data-project-body': 'true' });
  const paint = () => {
    root.setAttribute('data-agent-tab', model.tab);
    tabs.replaceChildren(...[['agents', 'projectAgents'], ['resources', 'projectResources']].map(([key, word]) => element(document, 'button', { type: 'button', role: 'tab', class: 'session-tab',
      'data-action': `project-tab-${key}`, 'aria-selected': String(model.tab === key), text: t(word),
      onclick: () => { if (model.tab === key) return; model.tab = key; actions.onTab?.(key); paint(); } })));
    body.replaceChildren(folderField(document, model, actions, t), listBody(document, model, actions, t));
  };
  paint();
  const more = actions.onMore ? element(document, 'button', { type: 'button', class: 'icon-button agent-more', 'data-action': 'project-more', 'aria-label': startText(model.language, 'moreMenu'), onclick: () => actions.onMore() }, icon(document, 'more')) : null;
  root.append(element(document, 'header', { class: 'o-ch', 'data-project-header': cluster.id },
    element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, 'folder')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: displayName(cluster.title) }), element(document, 'p', { class: 'o-cs', 'data-project-count': String(count), text: t(count === 1 ? 'projectAgentOne' : 'projectAgentMany', { count }) })), more),
    tabs, body);
  return root;
}
