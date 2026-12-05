import { request } from './api.mjs';
import { element, icon } from './components.mjs';
import { clientLabel, validRunsIn } from './clusters.mjs';
import { displayName } from './hierarchy.mjs';
import { collectPages } from './lists.mjs';
import { agentOptions } from './start-api.mjs';
import { AGENT_ROLES, ROLE_DESCRIPTION_MAX, ROLE_NAME_MAX, roleLabel, startText } from './start-copy.mjs';

// New conversation (B08): Role, Agent and Works in. This module holds what can be decided without the service (the choices, the request,
// the keyboard of the lists) and the drawing; the dialog window, the calls and the redraws are in main.mjs.

// Services are set up from their own rows; they are not roles of a new conversation.
const NOT_OFFERED = new Set(['overseer', 'adjutant', 'executive', 'incubator', 'genesis', 'master', 'custom']);
const STALE = Object.freeze(['revision_conflict', 'template_changed']);
const AGENT_CODES = Object.freeze(['agent_choice_required', 'machine_unavailable', 'unsupported_launch_choice']);

// The roles of the list: Blank first, the presets the service holds in the order people know them, any other role it lists, and Custom last.
export function roleChoices(templates = [], language = 'en') {
  const byId = new Map(templates.map(item => [item.id, item]));
  const entry = template => {
    const known = AGENT_ROLES.includes(template.id);
    return { id: template.id, templateId: template.id, revision: template.revision, role: template.role,
      title: known ? roleLabel(language, template.id) : template.title };
  };
  const items = [];
  const blank = byId.get('blank');
  if (blank) items.push({ id: 'blank', templateId: 'blank', revision: blank.revision, role: blank.role, title: startText(language, 'blank') });
  for (const id of AGENT_ROLES) if (id !== 'custom' && byId.has(id)) items.push(entry(byId.get(id)));
  items.push(...templates.filter(item => item.id !== 'blank' && !AGENT_ROLES.includes(item.id) && !NOT_OFFERED.has(item.id) && !NOT_OFFERED.has(item.role))
    .sort((left, right) => String(left.title).localeCompare(String(right.title), language)).map(entry));
  items.push({ id: 'custom', custom: true, title: roleLabel(language, 'custom') });
  return items;
}

// The Overseer's agent first, when it can run here, then every agent that is connected and can be confined.
export function agentChoices({ clients = [], items = [], overseer = null, machine = null, language = 'en' } = {}) {
  const list = [];
  const runsIn = overseer?.runsIn;
  if (runsIn && (!machine || !overseer.machine || overseer.machine === machine) && validRunsIn(runsIn, clients)) {
    list.push({ id: 'same', label: startText(language, 'sameAsOverseer', { agent: clientLabel(runsIn.client, language) }), value: 'same-as-overseer' });
  }
  for (const option of agentOptions({ clients, items, language })) if (option.available) list.push({ id: option.id, label: option.title, value: option.choice });
  return list;
}

// The repositories that are added, then None. A cluster with no repository behind it cannot hold a conversation made here.
export function worksInChoices(clusters = [], language = 'en') {
  const repositories = clusters.filter(cluster => cluster && !cluster.deleted && cluster.link?.kind === 'repository' && cluster.link.projectId);
  repositories.sort((left, right) => Number(Boolean(left.parentId)) - Number(Boolean(right.parentId)) || String(left.title).localeCompare(String(right.title), language));
  return [...repositories.map(cluster => ({ id: cluster.id, label: displayName(cluster.title), cluster })), { id: 'none', label: startText(language, 'worksInNone'), cluster: null }];
}

export function newConversationModel(language = 'en') {
  return { language, inputs: {}, templates: [], rolesStatus: 'loading', roleItems: [], roleId: null, roleName: '', roleDescription: '', roleProblems: {},
    agentItems: [], agentId: null, worksItems: [], worksId: null, open: null, active: 0, failed: false };
}

// Recomputes every list from what is known now and keeps what the person chose while it is still on offer.
export function fillConversationModel(model, inputs = {}) {
  model.inputs = { ...model.inputs, ...inputs };
  const { templates, clusters = [], clients = [], items = [], overseer = null, machine = null, role = null, preferred = null } = model.inputs;
  if (templates) { model.templates = templates; model.rolesStatus = 'ready'; }
  model.roleItems = model.rolesStatus === 'ready' ? roleChoices(model.templates, model.language) : [];
  model.agentItems = agentChoices({ clients, items, overseer, machine, language: model.language });
  model.worksItems = worksInChoices(clusters, model.language);
  const keep = (id, list, fallback) => list.some(item => item.id === id) ? id : fallback;
  model.roleId = keep(model.roleId, model.roleItems, keep(role ?? 'executor', model.roleItems, model.roleItems[0]?.id ?? null));
  model.agentId = keep(model.agentId, model.agentItems, model.agentItems[0]?.id ?? null);
  model.worksId = keep(model.worksId, model.worksItems, keep(preferred, model.worksItems, model.worksItems[0].id));
  return model;
}

export const selectedRole = model => model.roleItems.find(item => item.id === model.roleId) ?? null;
export const selectedAgent = model => model.agentItems.find(item => item.id === model.agentId) ?? null;
export const selectedWorks = model => model.worksItems.find(item => item.id === model.worksId) ?? null;

// What Create is ready for: a role, an agent and a place. Custom is made from its own name and description.
export function conversationReady(model) {
  return model.rolesStatus === 'ready' && Boolean(selectedRole(model) && selectedAgent(model) && selectedWorks(model));
}

// The body of the one request that makes the unit and its direct chat; null for Custom, which has no template.
export function conversationRequest(model) {
  const role = selectedRole(model), agent = selectedAgent(model), works = selectedWorks(model);
  if (!role || role.custom || !agent || !works) return null;
  const body = { templateId: role.templateId, templateRevision: role.revision, repositoryId: works.cluster?.link.projectId ?? null, agentChoice: agent.value };
  if (works.cluster) body.expectedRepositoryRevision = works.cluster.revision;
  return body;
}

export const isStaleConversation = error => STALE.includes(error?.code);

// The sentence for a failure: the data changed, the agent is not usable, the service did not answer, or the request was refused.
export function conversationErrorKey(error) {
  if (isStaleConversation(error)) return 'conversationStale';
  if (AGENT_CODES.includes(error?.code)) return 'conversationAgent';
  if ((!error?.status || error.status >= 500) && error?.operation) return 'conversationUnreachable';
  return 'conversationFailed';
}

// The created unit and its direct chat, read back from the service. The chat the service named must be the direct chat of that unit; a chat
// of a cluster that holds the unit is not it. A unit made without a chat (Custom) has the first direct chat it already has, or none.
const isDirectChat = (chat, unitId) => chat?.kind === 'direct' && chat.members?.length === 2 && chat.members.includes(unitId) && chat.members.includes('root:master');

export async function openCreatedConversation(api, result) {
  const unitId = result?.unitId ?? result?.id;
  const unit = (await request(api, 'GET', '/units/:unitId', { params: { unitId } })).data;
  let chat = null;
  if (result?.chatId) {
    chat = (await request(api, 'GET', '/chats/:chatId', { params: { chatId: result.chatId } })).data;
    if (!isDirectChat(chat, unit.id)) throw Object.assign(new Error('The created chat is not the direct chat of the unit.'), { code: 'conversation_mismatch' });
  } else {
    const [listed, hidden] = await Promise.all(['true', 'false'].map(visible => collectPages(api, '/chats', { query: { unitId: unit.id, listed: visible }, limit: 50 })));
    chat = [...listed.items, ...hidden.items].find(item => isDirectChat(item, unit.id)) ?? null;
  }
  return { unit, chat };
}

const tickMark = document => { const mark = icon(document, 'check'); mark.setAttribute('class', 'o-ic o-tick'); return mark; };

// A list of options in the window, under its field. The focus stays on the list; the marked option follows the arrows without drawing again.
function optionMenu(document, { key, items, selectedId, active, labelId, onChoose, onActive, onClose }) {
  const menu = element(document, 'div', { class: 'o-menu', role: 'listbox', id: `o-menu-${key}`, tabindex: '-1', 'aria-labelledby': labelId, 'data-conversation-menu': key, 'data-action': `${key}-options` });
  let current = Math.min(Math.max(active, 0), Math.max(items.length - 1, 0));
  const rows = items.map((item, index) => element(document, 'div', { class: 'o-mi', role: 'option', id: `o-opt-${key}-${index}`, 'aria-selected': String(item.id === selectedId),
    'data-option': item.id, 'data-active': String(index === current), onclick: () => onChoose(item.id) }, element(document, 'span', { text: item.label }), item.id === selectedId ? tickMark(document) : null));
  menu.append(...rows);
  menu.setAttribute('aria-activedescendant', rows[current]?.getAttribute('id') ?? '');
  const move = next => {
    current = Math.min(Math.max(next, 0), rows.length - 1);
    rows.forEach((row, index) => row.setAttribute('data-active', String(index === current)));
    menu.setAttribute('aria-activedescendant', rows[current].getAttribute('id'));
    rows[current].scrollIntoView?.({ block: 'nearest' });
    onActive(current);
  };
  let typed = '', last = 0;
  menu.addEventListener('keydown', event => {
    const key = event.key;
    let handled = true;
    if (key === 'ArrowDown') move(current + 1);
    else if (key === 'ArrowUp') move(current - 1);
    else if (key === 'PageDown') move(current + 8);
    else if (key === 'PageUp') move(current - 8);
    else if (key === 'Home') move(0);
    else if (key === 'End') move(rows.length - 1);
    else if (key === 'Enter' || key === ' ') { if (items[current]) onChoose(items[current].id); }
    else if (key === 'Escape' || key === 'Tab') onClose();
    else if (typeof key === 'string' && key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      typed = now - last > 700 ? key.toLowerCase() : typed + key.toLowerCase();
      last = now;
      const order = typed.length > 1 ? items.map((_, index) => (current + index) % items.length) : items.map((_, index) => (current + 1 + index) % items.length);
      const found = order.find(index => String(items[index].label).toLowerCase().startsWith(typed));
      if (found !== undefined) move(found);
    } else handled = false;
    // A key the list handles never reaches the dialog: its Escape would close the window with the list.
    if (handled) { event.preventDefault?.(); event.stopPropagation?.(); }
  });
  return menu;
}

function selectField(document, model, actions, { key, label, value, iconName = null, disabled = false, items, selectedId, hint = null, extra = [] }) {
  const open = model.open === key && !disabled;
  const chevron = icon(document, 'chevron'); chevron.setAttribute('class', 'o-ic o-chev');
  const lead = iconName ? icon(document, iconName) : null; lead?.setAttribute('class', 'o-ic');
  const button = element(document, 'button', { type: 'button', class: `o-select${open ? ' open' : ''}`, role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': String(open),
    'aria-labelledby': `o-fl-${key}`, 'aria-controls': open ? `o-menu-${key}` : null, 'data-conversation-field': key, 'data-action': `${key}-select`, onclick: () => actions.onToggle(key) },
  lead, element(document, 'span', { class: 'o-sv', text: value }), chevron);
  if (disabled) button.disabled = true;
  button.addEventListener('keydown', event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault?.(); if (!disabled && !open) actions.onToggle(key); } });
  return element(document, 'div', { class: 'o-field', 'data-conversation-row': key }, element(document, 'span', { class: 'o-fl', id: `o-fl-${key}`, text: label }), button,
    open ? optionMenu(document, { key, items, selectedId, active: model.active, labelId: `o-fl-${key}`, onChoose: id => actions.onChoose(key, id), onActive: index => actions.onActive(index), onClose: () => actions.onClose() }) : null,
    hint ? element(document, 'span', { class: 'o-fh', id: `o-fh-${key}`, text: hint }) : null, ...extra);
}

// Custom asks for a name and a description. A problem found on Create shows under its field and clears when the field is edited.
function customFields(document, model, actions, t) {
  const problems = model.roleProblems ?? {};
  const note = field => element(document, 'p', { class: 'field-error', id: `${field}-error`, role: 'alert', 'data-role-error': field,
    text: problems[field] ? t(problems[field], { max: field === 'roleName' ? ROLE_NAME_MAX : ROLE_DESCRIPTION_MAX }) : '' });
  const nameError = note('roleName'), descriptionError = note('roleDescription');
  const clear = (control, error) => { error.textContent = ''; control.setAttribute('aria-invalid', 'false'); };
  const name = element(document, 'input', { class: 'o-input', name: 'roleName', 'data-start-field': 'roleName', maxlength: ROLE_NAME_MAX, autocomplete: 'off', 'aria-label': t('roleName'),
    'aria-invalid': problems.roleName ? 'true' : null, 'aria-describedby': problems.roleName ? 'roleName-error' : null, oninput: () => { actions.onRoleName(name.value); clear(name, nameError); } });
  name.value = model.roleName ?? '';
  const count = element(document, 'small', { class: 'o-fh', 'data-role-count': 'true', text: t('roleCount', { count: String(model.roleDescription ?? '').length, max: ROLE_DESCRIPTION_MAX }) });
  const area = element(document, 'textarea', { class: 'o-input', name: 'roleDescription', 'data-start-field': 'roleDescription', maxlength: ROLE_DESCRIPTION_MAX, rows: 4, 'aria-label': t('roleDescription'),
    'aria-invalid': problems.roleDescription ? 'true' : null, 'aria-describedby': problems.roleDescription ? 'roleDescription-error' : null,
    oninput: () => { actions.onRoleDescription(area.value); count.textContent = t('roleCount', { count: area.value.length, max: ROLE_DESCRIPTION_MAX }); clear(area, descriptionError); } });
  area.value = model.roleDescription ?? '';
  return element(document, 'div', { class: 'o-field', 'data-custom-role': 'true' },
    element(document, 'span', { class: 'o-fl', text: t('roleName') }), name, nameError,
    element(document, 'span', { class: 'o-fl', text: t('roleDescription') }), area, count, descriptionError);
}

export function renderConversationDialog(document, model, actions) {
  const t = (key, values) => startText(model.language, key, values);
  const role = selectedRole(model), agent = selectedAgent(model), works = selectedWorks(model);
  const reading = model.rolesStatus === 'loading', failed = model.rolesStatus === 'error';
  const root = element(document, 'section', { class: 'o-dlg', 'data-conversation-dialog': 'true' }, element(document, 'h2', { class: 'o-dt', text: t('newConversation') }));
  const roleExtra = [];
  if (failed) roleExtra.push(element(document, 'p', { class: 'field-error', role: 'alert', 'data-roles-error': 'true', text: t('rolesFailed') }),
    element(document, 'div', { class: 'o-acts' }, element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'retry-roles', text: t('retry'), onclick: actions.onRetryRoles })));
  root.append(selectField(document, model, actions, { key: 'role', label: t('role'), value: reading ? t('rolesReading') : failed ? t('rolesFailed') : role?.title ?? '', disabled: reading || failed,
    items: model.roleItems.map(item => ({ id: item.id, label: item.title })), selectedId: model.roleId, extra: roleExtra }));
  if (role?.custom) root.append(customFields(document, model, actions, t));
  const noAgent = !model.agentItems.length;
  root.append(selectField(document, model, actions, { key: 'agent', label: t('agent'), value: noAgent ? t('noAgentValue') : agent?.label ?? '', disabled: noAgent,
    items: model.agentItems, selectedId: model.agentId, hint: noAgent ? t('noConnectedAgent') : null,
    extra: noAgent && actions.onConnect ? [element(document, 'div', { class: 'o-acts' }, element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'connect-agent', text: t('connectAgent'), onclick: actions.onConnect }))] : [] }));
  const onlyNone = model.worksItems.length === 1;
  root.append(selectField(document, model, actions, { key: 'works', label: t('worksIn'), value: works?.label ?? '', iconName: works?.cluster ? 'folder' : null, disabled: onlyNone,
    items: model.worksItems, selectedId: model.worksId, hint: onlyNone ? t('noRepositoryHint') : works && !works.cluster ? t('worksInNoneHint') : null }));
  const create = element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'create-conversation', text: model.failed ? t('retry') : t('create'), onclick: actions.onCreate });
  if (!conversationReady(model)) create.disabled = true;
  root.append(element(document, 'div', { class: 'o-acts' }, element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'cancel-conversation', text: t('cancel'), onclick: actions.onCancel }), create));
  return root;
}

// The list opens under its field, as wide as the field, as tall as the window allows, and scrolls to the marked option.
export function placeMenu(dialog) {
  const menu = dialog.querySelector?.('[data-conversation-menu]');
  if (!menu) return;
  const anchor = dialog.querySelector(`[data-conversation-field="${menu.getAttribute('data-conversation-menu')}"]`);
  const view = dialog.ownerDocument?.defaultView, box = anchor?.getBoundingClientRect?.();
  if (!view || !box) return;
  const below = view.innerHeight - box.bottom - 6 - 16, above = box.top - 6 - 16, up = below < 180 && above > below;
  const room = Math.max(96, Math.min(up ? above : below, 480));
  Object.assign(menu.style, { position: 'fixed', left: `${box.left}px`, width: `${box.width}px`, maxHeight: `${room}px`,
    top: up ? 'auto' : `${box.bottom + 6}px`, bottom: up ? `${view.innerHeight - box.top + 6}px` : 'auto' });
  const marked = menu.querySelector('[aria-selected="true"]');
  if (marked && Number.isFinite(marked.offsetTop)) menu.scrollTop = Math.max(0, marked.offsetTop - (menu.clientHeight - marked.offsetHeight) / 2);
}
