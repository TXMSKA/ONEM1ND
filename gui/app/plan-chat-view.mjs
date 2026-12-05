// A plan in the group's chat (boards 7-6a to 7-6e and 7-7a, 7-7b; D22, D24, A:Q18, A:Q19). The card is the ask card of the app in its plan shape:
// a title line with the number of tasks, one row for each task (its mark, its name, "agent, state") with its own action, and the card's actions.
// The model is made apart from the drawing so each state can be checked on its own.
import { element, pathIcon } from './components.mjs';
import { protocolTitle } from './protocol-titles.mjs';

const PATHS = { task: 'M4 5h16v14H4zM8 12l3 3 5-6', check: 'M5 12l4.5 4.5L19 7', alert: 'M12 4 2.8 19.5h18.4zM12 10v4M12 17v.01', play: 'M7 5l12 7-12 7z', stop: 'M7 7h10v10H7z', restore: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5' };
const COPY = {
  plan: ['Plan', 'Plan'], one: ['1 task', '1 tarea'], many: ['{count} tasks', '{count} tareas'],
  edit: ['Edit', 'Editar'], start: ['Start', 'Empezar'], stop: ['Stop', 'Detener'], sendBack: ['Send back', 'Devolver'], accept: ['Accept', 'Aceptar'], retry: ['Retry', 'Reintentar'],
  todo: ['To do', 'Por hacer'], running: ['Running', 'En curso'], done: ['Done', 'Hecha'], delivered: ['To review', 'Por revisar'], stalled: ['Stalled', 'Bloqueada'],
  none: ['No protocol matches', 'Ningún protocolo aplica'],
};
export const planChatText = (language, key, values = {}) => COPY[key][language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''));
export const TASK_STATES = Object.freeze(['todo', 'running', 'done', 'delivered', 'stalled']);

// The state of one task as the board draws it. A delivery the person has not accepted is "To review" whatever the run says (A:Q18); a task the
// supervision stopped on (an alert of the run, or a task that failed) is "Stalled" (D22, D24); the rest follow the plan's own task state.
export function taskState(task, { review = false } = {}) {
  if (review && task.state !== 'failed') return 'delivered';
  if (task.state === 'stuck' || task.state === 'failed') return 'stalled';
  if (task.state === 'done') return 'done';
  if (task.state === 'busy') return 'running';
  return 'todo';
}

// `plan` is the plan record, `view` what the plan controller made of it (`planCardModel`: the tasks with their states, the phase), `reviews` the ids of the tasks
// the agents delivered and the person has not accepted, `nameOf` the name an agent goes by. A draft that the planner matched (or whose tasks carry
// protocols) lists the protocols with their ticks (7-7a); one the planner matched with none says so (7-7b); any other draft has the rows of 7-6a.
export function planChatModel({ language = 'en', plan, view, reviews = new Set(), nameOf = id => id, busy = false }) {
  const rows = plan.tasks.map((task, index) => {
    const shown = view?.tasks?.[index] ?? task;
    const state = taskState({ ...task, state: shown.state ?? task.state }, { review: reviews.has(task.id) });
    return { id: task.id, title: task.title, who: nameOf(task.assignment?.unitId ?? task.actorId ?? task.assignment?.client ?? ''), state, failed: (shown.state ?? task.state) === 'failed', protocols: (task.protocols ?? []).map(({ name, on }) => ({ name, title: protocolTitle(name, language), on: on === true })) };
  });
  const draft = !plan.approved;
  const listed = draft && (plan.matched === true || rows.some(row => row.protocols.length));
  return { language, id: plan.id, title: plan.title, draft, running: plan.approved === true, listed, empty: listed && !rows.some(row => row.protocols.length), busy, rows,
    // 7-6c draws Stop on a running plan whose rows have no action of their own; 7-6d and 7-6e draw the row's actions and no card action.
    stop: plan.approved === true && !rows.some(row => ['delivered', 'stalled'].includes(row.state)) };
}

const icon = (document, name, cls = 'icon o-ic') => pathIcon(document, PATHS[name], cls);
function button(document, { label, glyph = null, primary = false, action, onclick, busy = false }) {
  return element(document, 'button', { type: 'button', class: `o-btn${primary ? ' primary' : ''}`, 'data-action': action, disabled: busy ? '' : null, 'aria-busy': busy ? 'true' : null, onclick },
    ...(glyph ? [icon(document, glyph)] : []), element(document, 'span', { text: label }));
}
function mark(document, state) {
  if (state === 'running') return element(document, 'span', { class: 'nx-spin', role: 'status', 'aria-hidden': 'true' });
  if (state === 'done') return icon(document, 'check');
  if (state === 'stalled') return icon(document, 'alert');
  return element(document, 'span', { class: `o-mark ${state === 'delivered' ? 'waiting' : 'idle'}`, 'aria-hidden': 'true' });
}
// The tick of a protocol is the app's checkbox (`input.o-box`): a change keeps it on the plan at once.
function tick(document, { name, label, on, onclick, disabled }) {
  const input = element(document, 'input', { type: 'checkbox', class: 'o-box', 'data-protocol': name, disabled: disabled ? '' : null });
  input.checked = on;
  input.addEventListener('change', () => onclick?.());
  return element(document, 'label', { class: 'o-check nx-tick' }, input, element(document, 'span', { text: label }));
}

export function renderChatPlan(document, model, actions = {}) {
  const t = (key, values) => planChatText(model.language, key, values);
  const root = element(document, 'section', { class: 'ask-card plan-chat', 'data-ask-shape': 'plan', 'data-plan-chat': model.id, 'data-plan-phase': model.running ? 'running' : 'draft', 'data-plan-listed': String(model.listed), title: model.title });
  root.append(element(document, 'div', { class: 'ask-from' }, element(document, 'span', { class: 'ask-fav' }, icon(document, 'task')),
    element(document, 'span', { class: 'ask-who' }, element(document, 'b', { class: 'ask-name', text: t('plan') })),
    element(document, 'span', { class: 'ask-count', style: 'margin-left:auto', text: model.rows.length === 1 ? t('one') : t('many', { count: model.rows.length }) })));
  const box = element(document, 'div', { class: `nx-box plan-chat-rows${model.rows.length > 8 ? ' scrolls nx-scrollbar' : ''}`, 'data-plan-rows': String(model.rows.length) });
  for (const row of model.rows) {
    if (model.listed) {
      box.append(element(document, 'div', { class: 'plan-chat-task', 'data-plan-task': row.id, 'data-task-protocols': String(row.protocols.length) },
        element(document, 'div', { class: 'nx-name' }, element(document, 'b', { text: row.title }), element(document, 'small', { text: row.who })),
        ...row.protocols.map(item => tick(document, { name: item.name, label: item.title ?? item.name, on: item.on, disabled: model.busy, onclick: () => actions.onTick?.(row, item) }))));
      continue;
    }
    const own = [];
    if (row.state === 'delivered') own.push(button(document, { label: t('sendBack'), action: 'plan-send-back', onclick: () => actions.onSendBack?.(row) }), button(document, { label: t('accept'), primary: true, action: 'plan-accept', onclick: () => actions.onAccept?.(row) }));
    if (row.state === 'stalled' && actions.onRetry) own.push(button(document, { label: t('retry'), glyph: 'restore', action: 'plan-retry', busy: model.busy, onclick: () => actions.onRetry?.(row) }));
    box.append(element(document, 'div', { class: `nx-row${own.length > 1 ? ' nx-wrap' : ''}`, 'data-plan-task': row.id, 'data-task-state': row.state },
      element(document, 'span', { class: 'nx-slot' }, mark(document, row.state)),
      element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: row.title }), element(document, 'small', { text: `${row.who}, ${t(row.state).toLowerCase()}` })),
      element(document, 'span', { class: 'nx-end' }, ...own)));
  }
  root.append(box);
  if (model.empty) root.append(element(document, 'p', { class: 'nx-hint', 'data-plan-none': 'true', text: t('none') }));
  const acts = [];
  if (model.draft) acts.push(button(document, { label: t('edit'), action: 'plan-edit', busy: model.busy, onclick: () => actions.onEdit?.() }), button(document, { label: t('start'), glyph: 'play', primary: true, action: 'plan-start', busy: model.busy, onclick: () => actions.onStart?.() }));
  else if (model.stop) acts.push(button(document, { label: t('stop'), glyph: 'stop', action: 'plan-stop', busy: model.busy, onclick: () => actions.onStop?.() }));
  if (acts.length) root.append(element(document, 'div', { class: 'o-acts ask-acts', style: 'justify-content:flex-end;margin-top:0' }, ...acts));
  return root;
}
