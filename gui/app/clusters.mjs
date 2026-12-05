import { element, icon, labelDialog, progressMark } from './components.mjs';
import { displayName as shownName, pathFolder } from './hierarchy.mjs';
import { AGENT_ROLES, ROLE_DESCRIPTION_MAX, ROLE_NAME_MAX, roleLabel, startText } from './start-copy.mjs';

export function connectedChoices(clients = []) {
  return clients.filter(client => client.connected === true);
}

// Claude Code and Cursor may run supervised under the person's explicit choice, without claiming confinement.
export function launchable(client) {
  return client?.connected === true && (client.scopeEnforced === true
    && (client.boundary === undefined || client.boundary === 'confined')
    || ['claude', 'cursor'].includes(client.id) && supervisedClient(client));
}

export function supervisedClient(client) {
  return client?.boundary === 'supervised' && client.scopeEnforced !== true;
}

// The accounts a client can run on, the default one first, when it has two or more; otherwise none, and no Account choice is shown.
// The default account is the client itself. An account without `account` in a stored choice is the default one.
export function clientAccounts(client) {
  const extras = Array.isArray(client?.accounts) ? client.accounts.filter(item => item?.connected !== false) : [];
  return extras.length ? [{ id: 'default', label: null, models: client.models, quota: client.quota }, ...extras] : [];
}

// The client as one account sees it: that account's own models and quota.
export function accountClient(client, accountId) {
  if (!accountId || accountId === 'default') return client;
  const account = clientAccounts(client).find(item => item.id === accountId);
  return account ? { ...client, models: account.models, quota: account.quota } : null;
}

export function validRunsIn(choice, clients) {
  const found = connectedChoices(clients).find(item => item.id === choice?.client);
  const client = found ? accountClient(found, choice?.account) : null;
  const model = client?.models.find(item => item.id === choice?.model);
  return Boolean(launchable(client) && model && (client.id === 'lyra'
    ? choice.effort === null && model.modes.includes(choice.mode)
    : choice.mode === null && (model.efforts.includes(choice.effort) || choice.effort === 'auto' && model.efforts.length > 0)));
}

export function initialRunsIn(clients, preferred = null, kind = null) {
  const available = connectedChoices(clients).filter(item => !kind || (kind === 'local') === (item.id === 'lyra'));
  if (validRunsIn(preferred, available)) return { ...preferred };
  for (const client of available) for (const model of client.models) {
    const value = { client: client.id, model: model.id, effort: client.id === 'lyra' ? null : model.efforts[0] ?? null,
      mode: client.id === 'lyra' ? model.modes[0] ?? null : null };
    if (validRunsIn(value, available)) return value;
  }
  return null;
}

// The pick moved to another account of the same client: the model and effort stay when that account has them, otherwise its first.
export function accountChoice(client, choice, accountId) {
  const shown = accountClient(client, accountId);
  const model = shown.models.find(item => item.id === choice.model) ?? shown.models[0];
  const effort = model.efforts.includes(choice.effort) ? choice.effort : model.efforts[0] ?? null;
  const { account, ...rest } = choice;
  return { ...rest, model: model.id, effort: client.id === 'lyra' ? null : effort, ...(accountId === 'default' ? {} : { account: accountId }) };
}

// One table of provider names: the header, the chip, the card and the pickers all read it through `clientLabel`.
const CLIENT_KEYS = { claude: 'clientClaude', codex: 'clientCodex', cursor: 'clientCursor', lyra: 'clientLyra' };
const EFFORT_KEYS = ['low', 'medium', 'high', 'max', 'xhigh', 'fast', 'normal', 'thinking'];

// Two short numbers joined by a separator are one version: "claude-opus-5-5" reads "Claude Opus 5.5".
export function readable(value) {
  if (value == null || value === '') return '';
  return String(value).replace(/(?<!\d)(\d{1,2})[_-](\d{1,2})(?!\d)/g, '$1.$2').replace(/[_-]+/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
}

// A catalog that only knows the id shows a readable name instead of the raw id.
function displayName(title, id, named = readable) {
  return !title || title === id ? named(id) : title;
}

export function clientLabel(id, language = 'en') {
  const key = CLIENT_KEYS[typeof id === 'string' ? id : ''];
  return key ? startText(language, key) : readable(id);
}

// A catalog title that is only the id is not a name. Known clients use the copy table; other ids are title case.
export function catalogLabel(title, id, language = 'en') {
  const name = typeof title === 'string' ? title.trim() : '';
  const key = typeof id === 'string' ? id.trim() : '';
  // A known provider has one name, whatever title the service sends.
  if (CLIENT_KEYS[key]) return clientLabel(key, language);
  if (name && key && name.localeCompare(key, undefined, { sensitivity: 'accent' }) !== 0) return name;
  return readable(key || name);
}

export function effortLabel(value, language = 'en') {
  if (typeof value !== 'string' || value === '') return '';
  return EFFORT_KEYS.includes(value) ? startText(language, value) : readable(value);
}

// `brief` says the vendor once: "Claude Code" with "Claude Opus 5.5" reads "Claude Code, Opus 5.5".
export function runsInLabel(choice, clients = [], language = 'en', { brief = false } = {}) {
  if (!choice) return '';
  const client = clients.find(item => item.id === choice.client);
  const effort = choice.mode ?? choice.effort;
  const clientName = catalogLabel(client?.title, choice.client, language);
  const accountName = choice.account ? clientAccounts(client).find(item => item.id === choice.account)?.label ?? choice.account : null;
  let modelName = catalogLabel(accountClient(client, choice.account)?.models.find(item => item.id === choice.model)?.title, choice.model, language);
  const vendor = `${clientName.split(' ')[0]} `;
  if (brief && modelName.length > vendor.length && modelName.startsWith(vendor)) modelName = modelName.slice(vendor.length);
  return [accountName ? `${clientName} (${accountName})` : clientName, modelName, effortLabel(effort, language)].filter(Boolean).join(', ');
}

export function repositorySelection(offer) {
  return new Set((offer?.groups ?? []).flatMap(group => group.repositories.map(repo => repo.id)));
}

export function acceptedRepositoryCluster(clusters, addition) {
  return clusters.find(cluster => !cluster.deleted && cluster.link?.kind === 'repository' && cluster.link.projectId === addition.projectId) ?? null;
}

export function filterRepositories(offer, query = '') {
  const needle = query.trim().toLowerCase();
  return (offer?.groups ?? []).map(group => ({ ...group, repositories: group.repositories.filter(repo =>
    !needle || [group.title, group.path, repo.name, ...repo.worktrees.flatMap(tree => [tree.path, tree.branch])]
      .some(value => String(value ?? '').toLowerCase().includes(needle))) })).filter(group => group.repositories.length);
}

export function clusterLead(cluster, units = []) {
  const members = units.filter(unit => !unit.removed && unit.role !== 'master' && cluster.members.includes(unit.id));
  const chosen = cluster.leaderId ? members.find(unit => unit.id === cluster.leaderId) : null; // set by the person (7-3d) or by the Overseer (6-09a)
  if (chosen) return chosen;
  const leads = members.filter(unit => unit.role === 'overlord' && !members.some(other => other.id === unit.leadId));
  if (leads.length === 1) return leads[0];
  return members.length === 1 ? members[0] : null;
}

function button(document, label, action, onclick, primary = false) {
  return element(document, 'button', { type: 'button', class: `btn${primary ? ' primary' : ''}`, 'data-action': action, text: label, onclick });
}

function tick(document, label, checked, onChange, attributes = {}) {
  const input = element(document, 'input', { type: 'checkbox', ...attributes });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return element(document, 'label', { class: 'start-check' }, input, element(document, 'span', { text: label }));
}

function options(document, items, selected, onChoose) {
  return element(document, 'div', { class: 'start-segment', role: 'group' }, items.map(item =>
    button(document, item.label, `choose-${item.id}`, () => onChoose(item.id))
  ).map((node, index) => { node.setAttribute('aria-pressed', String(items[index].id === selected)); return node; }));
}

// The two fields of a custom role, checked the way the service checks them. Each problem is the copy key of its message.
export function customRoleProblems(name, description) {
  const label = String(name ?? '').trim(), text = String(description ?? '').trim(), problems = {};
  if (!label) problems.roleName = 'roleNameRequired';
  else if (/[\u0000-\u001f\u007f]/.test(label)) problems.roleName = 'roleNameLine';
  else if (label.length > ROLE_NAME_MAX) problems.roleName = 'roleNameLong';
  if (!text) problems.roleDescription = 'roleDescriptionRequired';
  else if (text.length > ROLE_DESCRIPTION_MAX) problems.roleDescription = 'roleDescriptionLong';
  return problems;
}

export function renderRepositoryOffer(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const count = repositorySelection(model.offer).size;
  const folderCount = model.offer.groups.length;
  const folders = t(folderCount === 1 ? 'offerFolderOne' : 'offerFolders', { count: folderCount });
  const location = t(count === 1 ? 'repoLocation' : 'reposLocation', { folders });
  const root = element(document, 'section', { class: 'discovery-view' },
    element(document, 'h2', { text: t(count === 1 ? 'repoFoundOne' : 'reposFound', { count }) }),
    element(document, 'p', { class: 'start-hint', text: [location, t('reposHint')].join(' ') }));
  const search = element(document, 'input', { type: 'search', class: 'start-filter', 'data-start-field': 'filter',
    'aria-label': t('filter'), placeholder: t('filter'), oninput: () => actions.onFilter(search.value) });
  search.value = model.query ?? '';
  root.append(search);
  const list = element(document, 'div', { class: 'discovery-folders' });
  for (const group of filterRepositories(model.offer, model.query)) {
    const original = model.offer.groups.find(item => item.id === group.id);
    const selected = original.repositories.filter(repo => model.selected.has(repo.id)).length;
    const check = tick(document, group.title, selected === original.repositories.length, value => actions.onFolder(group.id, value), { 'data-discovery-folder': group.id });
    check.querySelector?.('input') && (check.querySelector('input').indeterminate = selected > 0 && selected < original.repositories.length);
    const open = model.expanded.has(group.id) || Boolean(model.query);
    const toggle = button(document, '', `expand-${group.id}`, () => actions.onExpand(group.id));
    toggle.replaceChildren(icon(document, open ? 'chevron' : 'chevronRight'));
    toggle.className = `${toggle.className} hierarchy-disclosure`;
    const row = element(document, 'div', { class: 'discovery-folder' }, check, toggle,
      element(document, 'code', { text: pathFolder(group.path) || group.title }), element(document, 'small', { text: t(original.repositories.length === 1 ? 'repositoryOne' : 'repositoryMany', { count: original.repositories.length }) }));
    row.children[1].setAttribute('aria-label', group.title);
    row.children[1].setAttribute('aria-expanded', String(open));
    list.append(row);
    if (open) for (const repo of group.repositories) {
      list.append(element(document, 'div', { class: 'discovery-repository' },
        tick(document, repo.name, model.selected.has(repo.id), value => actions.onRepository(repo.id, value), { 'data-discovery-repository': repo.id }),
        ...repo.worktrees.map(tree => element(document, 'code', { class: 'discovery-worktree', text: [pathFolder(tree.path) || tree.path, tree.branch].filter(Boolean).join(' · ') }))));
    }
  }
  root.append(list, element(document, 'p', { class: 'start-hint', text: t('worktreesHint') }),
    element(document, 'footer', { class: 'dialog-actions' },
      button(document, t('notNow'), 'dismiss-discovery', actions.onDismiss),
      button(document, t('import', { count: model.selected.size }), 'import-repositories', actions.onImport, true)));
  return root;
}

export function renderRunsInPicker(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const clients = connectedChoices(model.clients);
  const picked = clients.find(item => item.id === model.choice?.client);
  // Models and quota shown are those of the chosen account.
  const current = picked ? accountClient(picked, model.choice?.account) ?? picked : picked;
  const accounts = clientAccounts(picked);
  const selectedModel = current?.models.find(item => item.id === model.choice?.model);
  const root = element(document, 'section', { class: 'runs-in-picker', 'data-runs-picker': 'true' });
  const columns = element(document, 'div', { class: 'runs-in-columns', 'data-columns': String(accounts.length ? 4 : 3) });
  const column = (label, items) => element(document, 'div', { class: 'runs-in-column', role: 'group', 'aria-label': label },
    element(document, 'h3', { text: label }), ...items);
  const option = (id, title, note, selected, choose, disabled = false) => {
    const node = button(document, '', id, () => { if (!node.disabled) choose(); });
    node.className = 'runs-in-option'; node.disabled = disabled;
    node.setAttribute('aria-pressed', String(selected));
    // DOM append writes a null child as the text "null", so only real children are passed.
    node.append(...[element(document, 'span', {}, element(document, 'strong', { text: title }), note ? element(document, 'small', { text: note }) : null),
      selected ? element(document, 'span', { 'aria-hidden': 'true', text: '✓' }) : null].filter(Boolean));
    return node;
  };
  columns.append(column(t('agent'), clients.map(shown => {
    const client = shown.id === picked?.id ? current : shown;
    const quota = client.id === 'lyra' ? t('localQuota') : client.quota?.known && Number.isFinite(client.quota.remainingPercent)
      ? t('quota', { label: client.quota.period ?? client.title, percent: client.quota.remainingPercent }) : t('quotaUnknown');
    return option(`runs-client-${client.id}`, CLIENT_KEYS[client.id] ? clientLabel(client.id, model.language) : displayName(client.title, client.id, id => clientLabel(id, model.language)), launchable(client) ? quota : t('scopeUnavailable'), current?.id === client.id,
      () => actions.onChoice(initialRunsIn([shown])), !launchable(client) || !initialRunsIn([shown]));
  })));
  // The Account choice sits next to the agent, and only for a client with two or more accounts.
  if (accounts.length) {
    const active = model.choice?.account ?? 'default';
    columns.append(column(t('account'), accounts.map(account => {
      const known = account.quota?.known && Number.isFinite(account.quota.remainingPercent);
      const note = known ? t('quota', { label: account.quota.period ?? picked.title, percent: account.quota.remainingPercent }) : t('quotaUnknown');
      return option(`runs-account-${account.id}`, account.id === 'default' ? t('accountDefault') : account.label, note, active === account.id,
        () => actions.onChoice(accountChoice(picked, model.choice, account.id)));
    })));
  }
  // "Default" and the model it stands for can share an id; only the first of them reads as chosen, so one row is checked.
  const models = current?.models ?? [];
  const chosenIndex = models.findIndex(item => item.id === selectedModel?.id);
  columns.append(column(t('model'), models.map((item, index) => {
    const choice = { ...model.choice, model: item.id };
    // A model change keeps the selected mode/effort. An incompatible pair needs an explicit new choice.
    return option(`runs-model-${item.id}-${index}`, displayName(item.title, item.id), validRunsIn(choice, clients) ? '' : t('unavailable'), index === chosenIndex,
      () => actions.onChoice(choice));
  })));
  const local = current?.id === 'lyra';
  const values = (local ? ['fast', 'normal', 'thinking'] : [...new Set((current?.models ?? []).flatMap(item => item.efforts))]).filter(value => typeof value === 'string' && value);
  columns.append(column(t(local ? 'mode' : 'effort'), values.map(value => {
    const supported = (local ? selectedModel?.modes : selectedModel?.efforts)?.includes(value);
    const label = effortLabel(value, model.language);
    return option(`runs-${local ? 'mode' : 'effort'}-${value}`, label,
      !supported ? t('unavailable') : '', (local ? model.choice?.mode : model.choice?.effort) === value,
      () => actions.onChoice({ ...model.choice, [local ? 'mode' : 'effort']: value }), !supported);
  })));
  const warning = supervisedClient(current) ? element(document, 'section', { class: 'runs-in-warning', role: 'note', 'data-native-warning': current.id },
    icon(document, 'alert'), element(document, 'p', { text: t('supervisedWarning') }),
    typeof model.automatic === 'boolean' ? element(document, 'p', { text: t('workAutomatically') }) : null,
    typeof model.automatic === 'boolean' ? tick(document, t('automaticLabel'), model.automatic === true, value => actions.onAutomatic?.(value), { 'data-work-automatically': 'true' }) : null) : null;
  root.append(columns);
  if (warning) root.append(warning);
  root.append(element(document, 'footer', { class: 'runs-in-footer' },
    tick(document, t('defaultChoice'), model.useAsDefault === true, actions.onDefault, { 'data-use-default': 'true' }),
    button(document, runsInLabel(model.choice, clients, model.language) || t('unavailable'), 'close-runs-picker', actions.onClose)));
  return root;
}

// Every role a person can pick for a new agent, named.
function roleOptions(document, model, actions) {
  return element(document, 'div', { class: 'start-roles', role: 'group', 'aria-label': startText(model.language, 'role') }, AGENT_ROLES.map(id => {
    const node = button(document, '', `choose-${id}`, () => actions.onRole(id));
    node.className = 'role-option'; node.setAttribute('aria-pressed', String(id === model.role));
    // DOM append writes a null child as the text "null", so only real children are passed.
    node.append(...[element(document, 'span', {}, element(document, 'strong', { text: roleLabel(model.language, id) })),
      id === model.role ? element(document, 'span', { 'aria-hidden': 'true', text: '✓' }) : null].filter(Boolean));
    return node;
  }));
}

// Custom asks for a name and a description. A problem found on Create shows under its field and clears when the field is edited.
function customRoleFields(document, model, actions, t) {
  const problems = model.roleProblems ?? {};
  const note = field => problems[field] ? element(document, 'p', { class: 'field-error', id: `${field}-error`, role: 'alert', 'data-role-error': field,
    text: t(problems[field], { max: field === 'roleName' ? ROLE_NAME_MAX : ROLE_DESCRIPTION_MAX }) }) : null;
  const marked = (control, error) => { if (error) { control.setAttribute('aria-invalid', 'true'); control.setAttribute('aria-describedby', error.getAttribute('id')); } return control; };
  const clear = (control, error) => { if (error) { error.textContent = ''; control.setAttribute('aria-invalid', 'false'); } };
  const nameError = note('roleName'), descriptionError = note('roleDescription');
  const name = marked(element(document, 'input', { name: 'roleName', 'data-start-field': 'roleName', maxlength: ROLE_NAME_MAX, autocomplete: 'off',
    oninput: () => { actions.onRoleName(name.value); clear(name, nameError); } }), nameError);
  name.value = model.roleName ?? '';
  const area = marked(element(document, 'textarea', { name: 'roleDescription', 'data-start-field': 'roleDescription', maxlength: ROLE_DESCRIPTION_MAX, rows: 5,
    oninput: () => { actions.onRoleDescription(area.value); count.textContent = t('roleCount', { count: area.value.length, max: ROLE_DESCRIPTION_MAX }); clear(area, descriptionError); } }), descriptionError);
  area.value = model.roleDescription ?? '';
  const count = element(document, 'small', { class: 'field-count', 'data-role-count': 'true', text: t('roleCount', { count: area.value.length, max: ROLE_DESCRIPTION_MAX }) });
  return element(document, 'div', { class: 'start-custom-role', 'data-custom-role': 'true' },
    element(document, 'label', { class: 'field' }, element(document, 'span', { class: 'field-label', text: t('roleName') }), name), nameError,
    element(document, 'label', { class: 'field' }, element(document, 'span', { class: 'field-label', text: t('roleDescription') }), area),
    element(document, 'div', { class: 'field-meta' }, element(document, 'span', { class: 'field-hint', text: t('roleDescriptionHint') }), count), descriptionError);
}

export function renderAgentForm(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const overseer = model.kind === 'overseer';
  // The Incubator and Genesis are set up from their rows in the conversation list: a root unit with the role already chosen, in no cluster.
  const service = model.service ?? null;
  const root = element(document, 'section', { class: overseer ? 'overseer-view' : 'new-agent-view' },
    element(document, 'h2', { text: overseer ? t('createOverseer') : service ? t('setUpService', { name: roleLabel(model.language, service) }) : !model.cluster || model.clusterChoices?.length > 1 ? t('newAgent') : t('newAgentIn', { name: shownName(model.cluster.title) }) }));
  // Created from the Map with no cluster under it, the agent's cluster is chosen here; the lead it reports to is named.
  // With no cluster at all there is nothing to choose: the agent is a root unit.
  if (!overseer && !service && model.cluster && model.clusterChoices?.length > 1) {
    const select = element(document, 'select', { name: 'clusterId', 'data-start-field': 'clusterId', onchange: () => actions.onCluster?.(select.value) });
    for (const group of model.clusterChoices) {
      const option = element(document, 'option', { value: group.id, text: shownName(group.title) });
      option.value = group.id;
      select.append(option);
    }
    select.value = model.cluster.id;
    root.append(element(document, 'label', { class: 'field start-cluster-field' }, element(document, 'span', { text: t('moveTo') }), select));
  }
  if (!overseer && model.leadName) root.append(element(document, 'p', { class: 'start-hint start-lead', 'data-start-lead': 'true', text: t('reportsToLead', { name: model.leadName }) }));
  if (overseer) {
    root.append(element(document, 'p', { class: 'start-hint', text: t('overseerHint') }),
      element(document, 'div', { class: 'overseer-kinds' }, ...['external', 'local'].map(kind => {
        const node = button(document, '', `overseer-${kind}`, () => actions.onKind(kind));
        node.className = 'overseer-kind'; node.setAttribute('aria-pressed', String(model.agentKind === kind));
        node.append(icon(document, kind === 'local' ? 'genesis' : 'executor'), element(document, 'strong', { text: t(kind) }));
        return node;
      })));
  } else if (!service) {
    root.append(roleOptions(document, model, actions));
    if (model.role === 'custom') root.append(customRoleFields(document, model, actions, t));
  }
  // With no agent connected the picker has nothing to offer, so the field says so and leads to Settings, Agents.
  const none = !(model.clients ?? []).length;
  const runs = button(document, none ? t('noConnectedAgent') : runsInLabel(model.choice, model.clients, model.language) || t('unavailable'), 'open-runs-picker', actions.onPicker);
  runs.disabled = none;
  root.append(element(document, 'label', { class: 'start-runs-field' }, element(document, 'span', { text: t('runsIn') }), runs));
  if (none && actions.onConnect) root.append(button(document, t('connectAgent'), 'connect-agent', actions.onConnect));
  if (overseer) root.append(tick(document, t('fresh'), model.fresh, actions.onFresh, { 'data-start-fresh': 'true' }));
  else if (!service && model.cluster) root.append(element(document, 'p', { class: 'start-hint', text: t(model.cluster.link.kind === 'repository' ? 'agentScope' : model.cluster.link.kind === 'folder' ? 'folderScope' : 'unlinkedScope', { name: shownName(model.cluster.title) }) }));
  const create = button(document, t('create'), 'create-agent', actions.onCreate, true);
  create.disabled = !validRunsIn(model.choice, model.clients);
  root.append(element(document, 'footer', { class: 'dialog-actions' }, button(document, t(overseer ? 'later' : 'cancel'), 'cancel-agent', actions.onCancel), create));
  return root;
}

// The first-start question about one detected account home. The label is suggested from the folder name and can be edited.
export function renderAccountOffer(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const root = element(document, 'section', { class: 'account-offer-view', 'data-account-offer': model.offer.home },
    element(document, 'h2', { text: t('accountOfferTitle', { client: clientLabel(model.offer.client, model.language) }) }),
    element(document, 'p', { class: 'start-hint', text: t('accountOfferBody', { folder: model.folder }) }));
  const name = element(document, 'input', { name: 'label', 'data-start-field': 'label', maxlength: 40, 'aria-label': t('accountOfferName'), oninput: () => actions.onLabel(name.value) });
  name.value = model.label;
  root.append(element(document, 'label', { class: 'field' }, t('accountOfferName'), name),
    element(document, 'footer', { class: 'dialog-actions' }, button(document, t('accountOfferSkip'), 'skip-account', actions.onSkip),
      button(document, t('accountOfferAdd'), 'confirm-account', actions.onConfirm, true)));
  return root;
}

// New project (board 6-02b, 6-02c): a name and a folder. The folder is what makes the project, so Create waits for it. Browse is drawn
// when the app can open a folder picker (`actions.onBrowse`); `model.folderEmpty` says the chosen folder holds nothing yet.
export function renderClusterForm(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const root = element(document, 'section', { class: 'new-cluster-view' }, element(document, 'h2', { text: t('newCluster') }));
  const name = element(document, 'input', { name: 'title', 'data-start-field': 'title', maxlength: 240, oninput: () => actions.onName(name.value) });
  name.value = model.title;
  root.append(element(document, 'label', { class: 'field' }, element(document, 'span', { class: 'field-label', text: t('name') }), name));
  const create = button(document, t('create'), 'create-cluster', actions.onCreate, true);
  const path = element(document, 'input', { name: 'path', 'data-start-field': 'path', placeholder: t('noFolderYet'),
    oninput: () => {
      actions.onPath(path.value);
      create.disabled = !path.value.trim();
      // A folder written here is the project's link; with none written the project has no link.
      const kind = path.value.trim() ? 'folder' : 'none';
      if (model.linkKind !== kind) actions.onLinkKind(kind);
    } });
  path.value = model.path;
  const row = element(document, 'div', { class: 'start-path' }, icon(document, 'folder'), path);
  if (actions.onBrowse) row.append(button(document, t('browse'), 'browse-folder', actions.onBrowse));
  root.append(element(document, 'div', { class: 'field start-folder-field' }, element(document, 'span', { class: 'field-label', text: t('folder') }), row,
    model.path.trim() && model.folderEmpty === true ? element(document, 'p', { class: 'start-hint', text: t('folderEmpty') }) : null));
  create.disabled = !model.path.trim();
  root.append(element(document, 'footer', { class: 'dialog-actions' }, button(document, t('cancel'), 'cancel-cluster', actions.onCancel), create));
  return root;
}

// Dialogs live outside the shell so event refreshes cannot discard a draft or an unconfirmed operation.
export function startDialog(document, { view, render, language, anchor = null, onCancel = null, onClose = null }) {
  const invoker = document.activeElement;
  const dialog = element(document, 'dialog', { class: `start-dialog start-${view}`, 'data-start-dialog': view });
  let busy = false, uncertain = false, placed = false;
  // The form grows when Custom opens its fields. An anchored dialog moves up to stay on screen and never moves back down.
  const keepInView = () => {
    const viewport = document.defaultView, box = dialog.getBoundingClientRect?.(), top = Number.parseFloat(dialog.style.top);
    if (!viewport || !Number.isFinite(box?.height) || !Number.isFinite(top)) return;
    dialog.style.top = `${Math.max(16, Math.min(top, viewport.innerHeight - box.height - 16))}px`;
  };
  const paint = () => {
    const active = document.activeElement;
    const field = active?.getAttribute?.('data-start-field');
    const action = active?.getAttribute?.('data-action');
    const selection = [active?.selectionStart, active?.selectionEnd];
    dialog.replaceChildren(render());
    const heading = dialog.querySelector('h2, h3');
    if (heading) labelDialog(dialog, heading);
    const replacement = field ? dialog.querySelector(`[data-start-field="${field}"]`) : action ? dialog.querySelector(`[data-action="${action}"]`) : null;
    replacement?.focus?.();
    if (field && selection.every(Number.isInteger)) replacement?.setSelectionRange?.(...selection);
    if (placed) keepInView();
  };
  const run = async (action, work) => {
    if (busy) return;
    busy = true;
    dialog.querySelector('[data-start-error]')?.remove();
    const controls = [...dialog.querySelectorAll('button, input, select, textarea')];
    const enabled = controls.filter(node => !node.disabled);
    for (const node of enabled) node.disabled = true;
    const control = dialog.querySelector(`[data-action="${action}"]`);
    const label = control?.textContent ?? '';
    control?.setAttribute('aria-busy', 'true');
    control?.replaceChildren(progressMark(document, label));
    try { await work(); uncertain = false; }
    catch (error) {
      paint();
      uncertain = Boolean(error.operation && (!error.status || error.status >= 500));
      if (uncertain) {
        for (const node of dialog.querySelectorAll('button, input, select, textarea')) if (node.getAttribute('data-action') !== action) node.disabled = true;
      }
      dialog.append(element(document, 'p', { role: 'alert', 'data-start-error': error.code ?? 'request_failed', text: error.code === 'account_label_taken' ? startText(language, 'accountLabelTaken') : error.message || startText(language, 'unavailable') }));
      dialog.querySelector(`[data-action="${action}"]`)?.focus?.();
    } finally { busy = false; if (dialog.isConnected) { for (const node of enabled) node.disabled = false; control?.removeAttribute('aria-busy'); } }
  };
  const close = () => { if (!busy && !uncertain) { if (onCancel) onCancel(); else dialog.close(); } };
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    if (event.key === 'Enter' && event.target?.tagName === 'INPUT' && view !== 'discovery') {
      event.preventDefault(); dialog.querySelector('button.primary')?.click?.();
    }
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button, input, select, textarea')].filter(node => !node.disabled && !node.closest('[hidden]'));
    if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
    else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
  });
  // A click outside the picker closes it, as a menu does.
  if (view === 'picker') dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect?.();
    if (box && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)) close();
  });
  dialog.addEventListener('close', () => {
    dialog.remove(); onClose?.();
    const action = invoker?.getAttribute?.('data-action');
    const target = action ? document.querySelector(`[data-action="${action}"]`) : null;
    (target ?? invoker)?.focus?.();
  });
  paint(); document.body.append(dialog); dialog.showModal();
  if (anchor) {
    const rect = anchor.getBoundingClientRect?.();
    const viewport = document.defaultView;
    if (rect && viewport) {
      dialog.style.margin = '0';
      // The picker opens under its field, edge to edge with it; other anchored dialogs end at their button's right edge.
      const width = view === 'picker' ? Math.max(480, Math.min(rect.width, viewport.innerWidth - 32)) : view === 'agent' ? 400 : 320;
      if (view === 'picker') dialog.style.width = `${width}px`;
      // Without room to the right of the field the picker ends at the field's right edge instead.
      const start = view === 'picker' && rect.left + width <= viewport.innerWidth - 16 ? rect.left : rect.right - width;
      dialog.style.left = `${Math.max(16, Math.min(viewport.innerWidth - width - 16, start))}px`;
      dialog.style.top = `${Math.max(16, Math.min(viewport.innerHeight - dialog.getBoundingClientRect().height - 16, rect.bottom + 8))}px`;
      placed = true;
    }
  }
  dialog.querySelector('input, button')?.focus?.();
  return { dialog, paint, run, get busy() { return busy; }, get uncertain() { return uncertain; } };
}
