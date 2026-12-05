// Check on a conversation and the protocols it runs (boards 9-1a to 9-1f, 9-2a, 9-2b; D9, A:Q19, A:Q20, E:11.4). The button sits in the header of an agent's conversation;
// Check asks the agent which protocols match what changed (never all of them), the person ticks which run, and the card then shows each protocol's progress and verdict.
// The module registers on the header and transcript hooks (final-hooks.mjs) and keeps what the service says in a state of its own, one for each conversation.
import { createOperation, request } from './api.mjs';
import { element, pathIcon } from './components.mjs';
import { finalHook, setFinalHook } from './final-hooks.mjs';
import { unitDisplayName } from './hierarchy.mjs';
import { protocolTitle } from './protocol-titles.mjs';

const PATHS = { task: 'M4 5h16v14H4zM8 12l3 3 5-6', agent: 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3', check: 'M5 12l4.5 4.5L19 7', alert: 'M12 4 2.8 19.5h18.4zM12 10v4M12 17v.01', play: 'M7 5l12 7-12 7z', stop: 'M7 7h10v10H7z', restore: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5' };
const COPY = {
  check: ['Check', 'Revisar'], analysing: ['Analysing the change', 'Analizando el cambio'], stop: ['Stop', 'Detener'],
  one: ['1 protocol matches', '1 protocolo aplica'], many: ['{count} protocols match', '{count} protocolos aplican'], none: ['No protocol matches this change', 'Ningún protocolo aplica a este cambio'],
  notNow: ['Not now', 'Ahora no'], run: ['Run', 'Ejecutar'], on: ['on', 'en'],
  passed: ['Passed', 'Superada'], step: ['Step {step} of {steps}', 'Paso {step} de {steps}'], waiting: ['Waiting', 'En espera'],
  finding: ['1 finding', '1 hallazgo'], findings: ['{count} findings', '{count} hallazgos'], notFinished: ['Not finished', 'Sin terminar'], open: ['Open', 'Abrir'], runAgain: ['Run again', 'Repetir'],
  failed: ['The check did not go through. Try again.', 'La revisión no se hizo. Inténtalo de nuevo.'],
};
export const checkText = (language, key, values = {}) => COPY[key][language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_all, name) => String(values[name] ?? ''));
const BUSY = ['analysing', 'running'];
const FRESH_MS = 4000;

// One state for each conversation: its checks, newest first, the ticks the person made before Run, the findings opened, and what is being read.
const states = new Map();
const stateOf = unitId => { if (!states.has(unitId)) states.set(unitId, { items: [], loaded: false, busy: false, at: 0, ticks: new Map(), opened: new Set(), tasks: new Map(), acting: false }); return states.get(unitId); };
export const resetChecks = () => states.clear();
export const checkState = stateOf; // the state of one conversation, for the tests that seed it

// The check a conversation shows: the newest one the service keeps (one the person turned down or withdrew is not kept).
export const currentCheck = state => state.items[0] ?? null;
// Check is off while the agent analyses or runs protocols; an offer waiting for the person leaves it on (boards 9-1b, 9-2a against 9-1c to 9-1f).
export const isOpen = check => Boolean(check) && BUSY.includes(check.state);

function load(ctx, unitId, { force = false } = {}) {
  const state = stateOf(unitId), now = Date.now();
  if (!ctx.api || state.busy || !force && state.loaded && now - state.at < FRESH_MS) return;
  state.busy = true; state.at = now;
  request(ctx.api, 'GET', '/checks', { query: { unitId } }).then(async result => {
    // The title of the task a check is for heads its results (9-2): read the conversation's tasks once when one is missing.
    if ((result.data.items ?? []).some(check => check.taskId && !state.tasks.has(check.taskId))) {
      try { for (const task of (await request(ctx.api, 'GET', '/tasks', { query: { unitId, limit: 100 } })).data?.items ?? []) state.tasks.set(task.id, task.title); } catch { /* the results then head with the word Check */ }
    }
    const changed = JSON.stringify(state.items) !== JSON.stringify(result.data.items) || state.tasks.size !== state.shownTasks;
    state.items = result.data.items ?? []; state.loaded = true; state.shownTasks = state.tasks.size;
    if (changed) ctx.rerender?.();
  }).catch(() => { state.loaded = true; }).finally(() => { state.busy = false; });
}
// The service tells the window a check changed (`check.changed`): read it again at once.
export function noteCheckEvent(api, unitId, rerender) {
  if (!unitId) return;
  load({ api, rerender }, unitId, { force: true });
}

async function write(ctx, unitId, path, params, body) {
  const state = stateOf(unitId);
  state.acting = true;
  try { await request(ctx.api, 'POST', path, { operation: createOperation({ method: 'POST', path, params, ...(body === undefined ? {} : { body }) }) }); }
  catch (error) { ctx.toast?.(checkText(ctx.language, 'failed')); }
  finally { state.acting = false; state.at = 0; load(ctx, unitId, { force: true }); ctx.rerender?.(); }
}
// The task a check is for: the unit's task waiting for review, else its newest open one. Its title heads the results (9-2).
async function taskFor(ctx, unitId) {
  const state = stateOf(unitId);
  try {
    const result = await request(ctx.api, 'GET', '/tasks', { query: { unitId, status: 'open,review', limit: 50 } });
    const items = result.data?.items ?? [];
    for (const task of items) state.tasks.set(task.id, task.title);
    return (items.find(task => task.status === 'review') ?? items[0])?.id ?? null;
  } catch { return null; }
}
async function press(ctx, unit) {
  const taskId = await taskFor(ctx, unit.id);
  await write(ctx, unit.id, '/units/:unitId/check', { unitId: unit.id }, { ...(ctx.chat?.id ? { chatId: ctx.chat.id } : {}), ...(taskId ? { taskId } : {}) });
}

// ---- the model and the drawing ------------------------------------------------------------------------------------------------------------------------------
// What one run of the card says: its mark, its state words and, for a protocol with findings or one that did not finish, its action.
export function runView(language, run) {
  const t = (key, values) => checkText(language, key, values);
  if (run.state === 'passed') return { mark: 'check', words: t('passed') };
  if (run.state === 'running') return { mark: 'spin', words: t('step', { step: Math.min((run.step ?? 0) + 1, run.steps), steps: run.steps }), progress: Math.min(100, Math.round(((run.step ?? 0) + 0.8) / Math.max(run.steps, 1) * 100)) }; // the step under way counts for most of itself (9-2a draws 45% on step 2 of 4)
  if (run.state === 'findings') return { mark: 'alert', words: run.findings.length === 1 ? t('finding') : t('findings', { count: run.findings.length }), action: 'open' };
  if (run.state === 'not-finished') return { mark: 'stop', words: t('notFinished'), action: 'run-again' };
  return { mark: 'idle', words: t('waiting') };
}
export function checkModel({ language = 'en', check, unit = null, taskTitle = '', ticked = null, opened = new Set() }) {
  const offered = check.state === 'offered', matches = check.offer?.matches ?? [];
  const on = new Set(ticked ?? matches.filter(match => match.on !== false).map(match => match.name));
  return { language, id: check.id, state: check.state, revision: check.revision, who: unit ? unitDisplayName(unit) : '', machine: unit?.machine ?? '', taskTitle,
    shape: check.state === 'analysing' ? 'analysing' : offered ? 'offer' : check.state === 'done' && !check.runs.length ? 'none' : 'results',
    matches: matches.map(match => ({ name: match.name, title: protocolTitle(match.name, language), why: match.why ?? '', on: on.has(match.name) })), scrolls: matches.length > 8,
    runs: check.runs.map(run => ({ ...run, title: protocolTitle(run.name, language), view: runView(language, run), opened: opened.has(`${check.id}:${run.name}`) })),
    running: check.state === 'running' };
}

const icon = (document, name, cls = 'icon') => pathIcon(document, PATHS[name], cls);
function button(document, { label, glyph = null, primary = false, action, onclick, disabled = false }) {
  return element(document, 'button', { type: 'button', class: `o-btn${primary ? ' primary' : ''}`, 'data-action': action, disabled: disabled ? '' : null, onclick }, ...(glyph ? [icon(document, glyph)] : []), element(document, 'span', { text: label }));
}
function head(document, { icon: name, who, machine = '', language }) {
  return element(document, 'div', { class: 'ask-from' }, element(document, 'span', { class: 'ask-fav', 'aria-hidden': 'true' }, icon(document, name)),
    element(document, 'span', { class: 'ask-who' }, element(document, 'b', { class: 'ask-name', text: who }), ...(machine ? [element(document, 'span', { class: 'ask-on', 'data-ask-machine': machine, text: ` ${checkText(language, 'on')} ${machine}` })] : [])));
}
function mark(document, kind) {
  if (kind === 'spin') return element(document, 'span', { class: 'nx-spin', role: 'status', 'aria-hidden': 'true' });
  if (kind === 'idle') return element(document, 'span', { class: 'o-mark idle', 'aria-hidden': 'true' });
  return icon(document, kind, 'icon o-ic');
}

export function renderCheck(document, model, actions = {}) {
  const t = (key, values) => checkText(model.language, key, values);
  if (model.shape === 'analysing') {
    return element(document, 'div', { class: 'nx-state', role: 'status', 'data-check': model.id, 'data-check-state': 'analysing' }, element(document, 'span', { class: 'nx-spin', 'aria-hidden': 'true' }),
      element(document, 'span', { text: t('analysing') }), button(document, { label: t('stop'), glyph: 'stop', action: 'check-stop', onclick: () => actions.onStop?.() }));
  }
  if (model.shape === 'none') {
    const card = element(document, 'section', { class: 'ask-card check-card', 'data-ask-shape': 'check', 'data-check': model.id, 'data-check-state': 'none' }, head(document, { icon: 'agent', who: model.who, machine: model.machine, language: model.language }));
    card.append(element(document, 'p', { class: 'ask-title', text: t('none') }));
    return card;
  }
  if (model.shape === 'offer') {
    const card = element(document, 'section', { class: 'ask-card check-card', 'data-ask-shape': 'check', 'data-check': model.id, 'data-check-state': 'offered' }, head(document, { icon: 'agent', who: model.who, machine: model.machine, language: model.language }));
    card.append(element(document, 'p', { class: 'ask-title', text: model.matches.length === 1 ? t('one') : t('many', { count: model.matches.length }) }));
    const box = element(document, 'div', { class: `nx-box check-matches${model.scrolls ? ' scrolls nx-scrollbar' : ''}`, 'data-check-matches': String(model.matches.length) });
    for (const match of model.matches) {
      const input = element(document, 'input', { type: 'checkbox', class: 'o-box', 'data-protocol': match.name });
      input.checked = match.on; input.addEventListener('change', () => actions.onTick?.(match));
      box.append(element(document, 'label', { class: 'nx-row' }, input, element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: match.title ?? match.name }), element(document, 'small', { text: match.why }))));
    }
    card.append(box, element(document, 'div', { class: 'o-acts ask-acts' }, button(document, { label: t('notNow'), action: 'check-decline', onclick: () => actions.onDecline?.() }),
      button(document, { label: t('run'), glyph: 'play', primary: true, action: 'check-run', disabled: !model.matches.some(match => match.on), onclick: () => actions.onRun?.() })));
    return card;
  }
  const card = element(document, 'section', { class: 'ask-card check-card', 'data-ask-shape': 'check', 'data-check': model.id, 'data-check-state': model.state }, head(document, { icon: 'task', who: model.taskTitle || t('check'), language: model.language }));
  const box = element(document, 'div', { class: 'nx-box check-runs', 'data-check-runs': String(model.runs.length) });
  for (const run of model.runs) {
    const end = [];
    if (run.view.progress !== undefined) end.push(element(document, 'span', { class: 'nx-prog', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(run.view.progress) }, element(document, 'i', { style: `width:${run.view.progress}%` })));
    if (run.view.action === 'open') end.push(button(document, { label: t('open'), action: 'check-open', onclick: () => actions.onOpen?.(run) }));
    if (run.view.action === 'run-again') end.push(button(document, { label: t('runAgain'), glyph: 'restore', action: 'check-rerun', onclick: () => actions.onRerun?.(run) }));
    box.append(element(document, 'div', { class: 'nx-row', 'data-protocol-run': run.name, 'data-run-state': run.state },
      element(document, 'span', { class: 'nx-slot' }, mark(document, run.view.mark)),
      element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: run.title ?? run.name }), element(document, 'small', { text: run.view.words })),
      element(document, 'span', { class: 'nx-end' }, ...end)));
    // The findings of a protocol the person opened: what the agent observed at each step that failed.
    if (run.opened && run.findings.length) box.append(element(document, 'ul', { class: 'check-findings', 'data-check-findings': run.name }, ...run.findings.map(text => element(document, 'li', { text }))));
  }
  card.append(box);
  return card;
}
// Stop sits under the card while protocols run (9-2a), not inside it.
export function renderCheckStop(document, model, actions = {}) {
  if (!model.running) return null;
  return element(document, 'div', { class: 'check-stop' }, button(document, { label: checkText(model.language, 'stop'), glyph: 'stop', action: 'check-stop', onclick: () => actions.onStop?.() }));
}

// ---- the hooks ----------------------------------------------------------------------------------------------------------------------------------------------
// The header of an agent's conversation: the Check button before History and More. It is off while a check is open (board 9-1b).
function headerHook(node, ctx) {
  const unit = ctx.unit;
  if (!unit || ctx.kind === 'room' || unit.role === 'overseer' || unit.role === 'master' || !ctx.chat?.id || ctx.chat.started !== true) return node;
  const wrap = node.querySelector?.('.o-hbtns');
  if (!wrap || node.querySelector?.('[data-action="check"]')) return node;
  const state = stateOf(unit.id);
  load(ctx, unit.id);
  const open = isOpen(currentCheck(state)) || state.acting;
  const label = checkText(ctx.language, 'check');
  const button = element(ctx.document, 'button', { type: 'button', class: 'o-btn hv-check', 'data-action': 'check', disabled: open ? '' : null, title: label },
    pathIcon(ctx.document, PATHS.task, 'icon'), element(ctx.document, 'span', { text: label }));
  button.addEventListener('click', () => { if (!open) press(ctx, unit); });
  node.insertBefore(button, wrap);
  return node;
}

// The end of the conversation: the state line while the agent analyses, the offer, the progress and the verdicts, as the board draws them.
function transcriptHook(node, ctx) {
  const unit = ctx.unit;
  if (!unit || !ctx.chat?.id || unit.role === 'overseer' || unit.role === 'master') return node;
  const state = stateOf(unit.id);
  load(ctx, unit.id);
  const check = currentCheck(state);
  if (!check) return node;
  const model = checkModel({ language: ctx.language, check, unit, taskTitle: check.taskId ? state.tasks.get(check.taskId) ?? '' : '', ticked: state.ticks.get(check.id) ?? null, opened: state.opened });
  const act = (path, body) => write(ctx, unit.id, path, { checkId: check.id }, body);
  const actions = {
    onStop: () => act('/checks/:checkId/stop'),
    onDecline: () => act('/checks/:checkId/decline'),
    onRun: () => act('/checks/:checkId/run', { names: model.matches.filter(match => match.on).map(match => match.name), expectedRevision: check.revision }),
    onTick: match => { const on = new Set(model.matches.filter(item => item.on).map(item => item.name)); if (on.has(match.name)) on.delete(match.name); else on.add(match.name); state.ticks.set(check.id, on); ctx.rerender?.(); },
    onRerun: run => act('/checks/:checkId/rerun', { name: run.name }),
    onOpen: run => { const key = `${check.id}:${run.name}`; if (state.opened.has(key)) state.opened.delete(key); else state.opened.add(key);
      // Opening the findings is seeing them: the row and the card stop asking for them (the check keeps them).
      if (check.seen !== true) act('/checks/:checkId/seen'); else ctx.rerender?.(); },
  };
  node.append(renderCheck(ctx.document, model, actions));
  const stop = renderCheckStop(ctx.document, model, actions);
  if (stop) node.append(stop);
  return node;
}

// A hook name holds one function: this one runs after whatever was registered before it, on what that one returned.
function chain(name, fn) {
  const before = finalHook(name);
  setFinalHook(name, (node, ctx) => fn(before ? before(node, ctx) ?? node : node, ctx));
}
chain('header', headerHook);
chain('transcript', transcriptHook);
