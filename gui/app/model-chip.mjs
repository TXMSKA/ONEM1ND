// The model chip of a conversation that has started (board 4-16, Tom 2026-12-02): "GPT-5 · High" in the message field, which opens a
// popover with Provider, Model and Effort. A conversation that has not started shows no chip. The chip stays enabled while the agent
// works: a change made then applies after the turn. A change is one PATCH /units/:unitId/runs-in (R1); the next person message opens a
// session with the new setup, and the transcript shows a centred separator before that message for each item that changed, in the
// order provider, model, effort. The session carries `changedFrom` and `openedBy` (the id of the message).
import { callOffWaiting, cancelSessionRequest, stopSession } from './actions.mjs';
import { request } from './api.mjs';
import { element, pathIcon } from './components.mjs';
import { clientLabel, readable } from './clusters.mjs';
import { finalHook, setFinalHook } from './final-hooks.mjs';
import { effortName, sessionText } from './session-copy.mjs';
import { effortChoices, modelGroups, providerChoices } from './session-setup.mjs';
import { setRunsIn } from './start-api.mjs';

const CHEVRON = 'M6 9l6 6 6-6';
const AGENT = 'M4 5h16v14H4zM7 9l3 3-3 3M13 15h4';
const CHECK = 'M5 12l4.5 4.5L19 7';
const STOP = 'M7 7h10v10H7z';

const t = (ctx, key, values) => sessionText(ctx.language, key, values);

// ---- what the service knows: the providers and their models, the sessions of the unit
const catalogs = new WeakMap();
function catalogFor(ctx, machine) {
  let entry = catalogs.get(ctx.api);
  if (!entry) {
    entry = { data: null, loading: false, failed: false };
    catalogs.set(ctx.api, entry);
  }
  if (!entry.data && !entry.loading && !entry.failed && machine) {
    entry.loading = true;
    request(ctx.api, 'GET', '/settings/agents', { query: { machine } }).then(result => { entry.data = result.data; }, () => { entry.failed = true; })
      .finally(() => { entry.loading = false; if (entry.data) ctx.rerender(); });
  }
  return entry.data;
}
export function resetCatalogs(api) { catalogs.delete(api); sessions.delete(api); }
export function resetModelChip() { local.clear(); closeModelPopover(); }

const sessions = new WeakMap();
function sessionsFor(ctx, unit) {
  let byUnit = sessions.get(ctx.api);
  if (!byUnit) { byUnit = new Map(); sessions.set(ctx.api, byUnit); }
  const signature = `${ctx.session?.id ?? ''}:${ctx.session?.state ?? ''}:${unit.revision ?? ''}`;
  let entry = byUnit.get(unit.id);
  if (!entry) { entry = { items: [], signature: null, loading: false }; byUnit.set(unit.id, entry); }
  if (entry.signature !== signature && !entry.loading) {
    entry.loading = true; entry.signature = signature;
    request(ctx.api, 'GET', '/sessions', { query: { unitId: unit.id, limit: '50' } }).then(result => { entry.items = result.data?.items ?? []; }, () => {})
      .finally(() => { entry.loading = false; ctx.rerender(); });
  }
  const known = new Map(entry.items.map(item => [item.id, item]));
  if (ctx.session?.id) known.set(ctx.session.id, { ...known.get(ctx.session.id), ...ctx.session });
  return [...known.values()];
}

// ---- the unit as the chip shows it: what a change answered with stands until the shell holds a newer unit
const local = new Map();
function effective(unit) {
  const kept = local.get(unit.id);
  return kept && kept.base === unit.revision ? kept.unit : unit;
}

function modelTitle(catalog, runsIn) {
  if (!runsIn?.model) return '';
  const report = (catalog?.connectedClients ?? []).find(item => item.id === runsIn.client);
  const models = (runsIn.account ? report?.accounts?.find(item => item.id === runsIn.account)?.models : report?.models) ?? [];
  return models.find(item => item.id === runsIn.model)?.title ?? readable(runsIn.model);
}
const effortWords = (ctx, effort) => effort === 'auto' ? t(ctx, 'auto') : effortName(ctx.language, effort);
export const chipWords = (ctx, runsIn, catalog) => [modelTitle(catalog, runsIn), runsIn?.effort ? effortWords(ctx, runsIn.effort) : ''].filter(Boolean).join(' · ');

// ---- the popover
let open = null;
export function closeModelPopover() {
  if (!open) return;
  const { node, off } = open; open = null; off();
  node.remove();
}

function nextRunsIn(current, catalog, language, change) {
  const clients = catalog?.connectedClients ?? [];
  const providers = providerChoices({ items: catalog?.items ?? [], clients, language });
  const provider = providers.find(item => item.available && item.client === (change.client ?? current.client) && (item.account ?? null) === (change.client ? null : current.account ?? null))
    ?? providers.find(item => item.available && item.client === (change.client ?? current.client));
  const models = provider?.report?.models ?? [];
  let model = models.find(item => item.id === (change.model ?? (change.client ? null : current.model))) ?? null;
  if (!model) model = modelGroups(models).items[0] ?? models[0] ?? null;
  const efforts = effortChoices(provider, model).map(item => item.id);
  let effort = change.effort ?? current.effort;
  if (!efforts.includes(effort)) effort = efforts.includes(current.effort) ? current.effort : efforts[0] ?? null;
  const local = provider?.client === 'lyra';
  return { client: provider?.client ?? current.client, model: model?.id ?? current.model, effort: local ? null : effort,
    mode: local ? (model?.modes?.includes('normal') ? 'normal' : model?.modes?.[0] ?? null) : null, ...(provider?.account ? { account: provider.account } : {}) };
}
const same = (left, right) => JSON.stringify([left?.client, left?.model, left?.effort ?? null, left?.mode ?? null, left?.account ?? null]) === JSON.stringify([right?.client, right?.model, right?.effort ?? null, right?.mode ?? null, right?.account ?? null]);

async function change(ctx, pop, unit, runsIn) {
  if (pop.busy) return;
  pop.busy = true;
  try {
    const result = await setRunsIn(ctx.api, unit.id, { machine: unit.machine, runsIn, useAsDefault: false, expectedRevision: unit.revision });
    local.set(unit.id, { base: ctx.unit.revision, unit: result.data ?? { ...unit, runsIn } });
    closeModelPopover();
    ctx.rerender();
  } catch (error) {
    pop.busy = false;
    if (error?.code === 'revision_conflict') {
      // The unit is read again; the next try goes out with its revision.
      try { const fresh = await request(ctx.api, 'GET', '/units/:unitId', { params: { unitId: unit.id } }); local.set(unit.id, { base: ctx.unit.revision, unit: fresh.data }); } catch { /* shown below */ }
    }
    const note = pop.node.querySelector('[data-model-error]');
    if (note) { note.textContent = t(ctx, 'chipFailed'); note.removeAttribute('hidden'); }
  }
}

function popover(ctx, chip, unit, catalog) {
  const doc = ctx.document, current = unit.runsIn ?? {};
  const providers = providerChoices({ items: catalog?.items ?? [], clients: catalog?.connectedClients ?? [], language: ctx.language }).filter(item => item.available);
  const shown = providers.find(item => item.client === current.client && (item.account ?? null) === (current.account ?? null)) ?? providers.find(item => item.client === current.client);
  const models = shown?.report?.models ?? [];
  const groups = modelGroups(models);
  const efforts = effortChoices(shown, models.find(item => item.id === current.model));
  const pop = { busy: false, node: null, listOpen: false };
  const choose = patch => { const next = nextRunsIn(current, catalog, ctx.language, patch); if (same(next, current)) closeModelPopover(); else change(ctx, pop, unit, next); };
  const select = element(doc, 'button', { type: 'button', class: 'o-select hv-select', 'data-model-provider': 'true', 'aria-haspopup': 'listbox', 'aria-expanded': 'false' },
    pathIcon(doc, AGENT, 'icon'), element(doc, 'span', { class: 'o-sv', text: clientLabel(current.client, ctx.language) }), pathIcon(doc, CHEVRON, 'o-ic o-chev'));
  const list = element(doc, 'div', { class: 'hv-plist', role: 'listbox', hidden: '' }, ...providers.map(item => element(doc, 'button', { type: 'button', class: 'context-item', role: 'option', 'data-model-option': item.id, 'aria-selected': String(item === shown),
    onclick: () => choose({ client: item.client }) }, element(doc, 'span', { text: item.title }), item === shown ? pathIcon(doc, CHECK, 'icon') : null)));
  select.addEventListener('click', () => {
    const on = list.getAttribute('hidden') !== null;
    if (on) list.removeAttribute('hidden'); else list.setAttribute('hidden', '');
    select.setAttribute('aria-expanded', String(on));
  });
  const modelOption = item => element(doc, 'button', { type: 'button', class: `context-item${item.id === current.model ? ' on' : ''}`, 'data-model-option': item.id, 'aria-pressed': String(item.id === current.model), onclick: () => choose({ model: item.id }) },
    element(doc, 'span', { text: item.title ?? item.id }), item.id === current.model ? pathIcon(doc, CHECK, 'icon') : null);
  const section = (label, ...children) => element(doc, 'div', { class: 'hv-sec' }, element(doc, 'span', { class: 'hv-k', text: label }), ...children);
  const node = element(doc, 'div', { class: 'hv-pop', role: 'dialog', 'aria-label': t(ctx, 'chipLabel'), 'data-model-popover': 'true' },
    section(t(ctx, 'provider'), select, list),
    section(t(ctx, 'model'), element(doc, 'div', { class: 'hv-models' }, ...[...groups.items, ...groups.others].map(modelOption))),
    efforts.length ? section(t(ctx, 'effort'), element(doc, 'div', { class: 'hv-eff', role: 'group' }, ...efforts.map(item => element(doc, 'button', { type: 'button', 'data-model-effort': item.id, 'aria-pressed': String(item.id === current.effort),
      onclick: () => choose({ effort: item.id }) }, item.auto ? t(ctx, 'effortAutoOption') : effortName(ctx.language, item.id))))) : null,
    element(doc, 'p', { class: 'hv-error', role: 'alert', hidden: '', 'data-model-error': 'true' }));
  pop.node = node;
  return pop;
}

function openPopover(ctx, chip, unit) {
  // A second press on the chip closes the popover.
  const toggling = Boolean(open) && chip.getAttribute('aria-expanded') === 'true';
  closeModelPopover();
  if (toggling) { chip.setAttribute('aria-expanded', 'false'); return; }
  const pop = popover(ctx, chip, unit, catalogFor(ctx, unit.machine));
  const doc = ctx.document;
  doc.body.append(pop.node);
  // Its right edge is the message field's, above it.
  const field = chip.closest('.composer-field')?.getBoundingClientRect?.(), rect = pop.node.getBoundingClientRect?.();
  if (field && rect) {
    pop.node.style.left = `${Math.max(8, field.right - rect.width)}px`;
    pop.node.style.top = `${Math.max(8, field.top - rect.height - 8)}px`;
  }
  chip.setAttribute('aria-expanded', 'true');
  const outside = event => { if (!pop.node.contains(event.target) && !chip.contains(event.target)) { closeModelPopover(); chip.setAttribute('aria-expanded', 'false'); } };
  const keys = event => { if (event.key === 'Escape') { event.preventDefault?.(); closeModelPopover(); chip.setAttribute('aria-expanded', 'false'); chip.focus?.(); } };
  doc.addEventListener?.('pointerdown', outside, true); doc.addEventListener?.('keydown', keys, true);
  open = { node: pop.node, off: () => { doc.removeEventListener?.('pointerdown', outside, true); doc.removeEventListener?.('keydown', keys, true); } };
}

// ---- a turn is running (board 4-14b): the field queues, Send is Stop, Enter queues (the field's own Enter), Esc stops
// The session that runs is the one the shell holds or the one the unit's live state names.
const runningId = (unit, session) => session?.id ?? unit?.live?.sessionId ?? null;
// A program that is being started has no session yet: its start request is what Stop cancels (board 4-03b).
const startingRequest = unit => unit?.live?.kind === 'working' && unit.live.phase === 'starting' ? unit.live.requestId ?? null : null;
// A message held for another agent that writes in the folder is queued the same way (board 4-03h): the field draws Queue and Stop.
const waitingOnAgent = unit => unit?.live?.kind === 'waiting-on';
export const isRunning = (unit, session) => Boolean(startingRequest(unit) || waitingOnAgent(unit) || runningId(unit, session) && session?.state !== 'stopped' && (unit?.live?.kind === 'working' || unit?.status === 'working'));

// Where the pointer was last seen, per document, for the field's Esc: it stops its chat only while the pointer is over that chat (or has not been seen).
const pointers = new WeakMap();
export function watchPointer(doc) {
  if (pointers.has(doc) || typeof doc?.addEventListener !== 'function') return;
  pointers.set(doc, null);
  doc.addEventListener('pointermove', event => { pointers.set(doc, { x: event.clientX, y: event.clientY }); }, true);
}
// Whether the pointer is somewhere that is not this field's own chat panel: over the Map, or over another chat.
export function pointerAway(doc, input) {
  const at = pointers.get(doc);
  if (!at || typeof doc.elementFromPoint !== 'function') return false;
  const own = input?.closest?.('[data-conversation-panel]');
  const over = doc.elementFromPoint(at.x, at.y)?.closest?.('[data-conversation-panel]') ?? null;
  return own ? over !== own : false;
}

function runningField(node, ctx) {
  const row = node.querySelector('.composer-row'), input = node.querySelector('.composer'), send = row?.querySelector('.composer-send');
  if (!row || !input || !send) return;
  const words = t(ctx, 'queueMessage'), label = t(ctx, 'stopTurn'), sessionId = runningId(ctx.unit, ctx.session);
  input.setAttribute('placeholder', words); input.setAttribute('aria-label', words);
  const requestId = startingRequest(ctx.unit);
  // While the agent waits for another agent (4-03h) Stop calls the wait off, whatever sessions it had: the agent does not start when the folder frees, its
  // message stays sent and not delivered. With its session open, Stop also ends that session (the service calls the wait off first). An earlier session
  // that is stopped is never sent a Stop. Otherwise, with an open session, Stop stops it.
  const openId = ctx.session && ctx.session.state !== 'stopped' ? ctx.session.id : null;
  const stop = () => (requestId ? cancelSessionRequest(ctx.api, requestId)
    : waitingOnAgent(ctx.unit) ? (openId ? stopSession(ctx.api, openId) : callOffWaiting(ctx.api, ctx.unit.id))
    : sessionId ? stopSession(ctx.api, sessionId) : Promise.resolve()).then(() => ctx.rerender(), () => ctx.rerender());
  // A new button, not the old one: the old one carries the click that sends.
  const button = element(ctx.document, 'button', { type: 'button', class: 'composer-send', 'data-action': 'stop', 'aria-label': label, title: label, onclick: stop }, pathIcon(ctx.document, STOP, 'icon'));
  row.insertBefore(button, send); send.remove();
  // Esc in the field stops its chat only while the pointer is over that chat or has not been seen: over the Map or over another chat it is left to the window (board 4-03j).
  watchPointer(ctx.document);
  input.addEventListener('keydown', event => { if (event.key === 'Escape' && !pointerAway(ctx.document, input)) { event.preventDefault?.(); stop(); } });
}

// ---- the hooks
// The chip goes inside the message field's row, before Send. Nothing is drawn for a conversation that has not started, for an archived
// one (the one that draws it decides) or where there is no agent to change (a group).
function composerHook(node, ctx) {
  const chat = ctx.chat, unit = ctx.unit ? effective(ctx.unit) : null;
  if (chat?.archived || !unit || !node.querySelector) return node;
  const row = node.querySelector('.composer-row');
  if (!row) return node;
  // While a turn runs Send is Stop in every conversation, with the chip or without it (Executor, 2026-12-03; board 4-14b).
  if (isRunning(unit, ctx.session) && !row.querySelector('[data-action="stop"]')) runningField(node, ctx);
  // A conversation whose next session is being set up asks for its first message and draws no chip, as one that has not started (board dv-kit chipFor).
  if (chat?.started !== true || ctx.setup === true || !unit.runsIn || row.querySelector('[data-action="model-chip"]')) return node;
  const words = chipWords(ctx, unit.runsIn, catalogFor(ctx, unit.machine));
  const label = `${t(ctx, 'chipLabel')}: ${words}`;
  const chip = element(ctx.document, 'button', { type: 'button', class: 'hv-chip', 'data-action': 'model-chip', 'aria-label': label, title: label, 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    element(ctx.document, 'span', { text: words }), pathIcon(ctx.document, CHEVRON, 'icon'));
  chip.addEventListener('click', () => openPopover(ctx, chip, unit));
  const send = row.querySelector('.composer-send');
  row.insertBefore(chip, send ?? null);
  return node;
}

// What changed between two sessions, as the words of the separators: provider, then model, then effort.
export function changeWords(ctx, session, catalog) {
  const from = session.changedFrom, setup = session.setup;
  if (!from || !setup) return [];
  const words = [];
  const provider = setup.provider ?? session.client;
  if (from.client && provider && from.client !== provider) words.push(['provider', t(ctx, 'providerChanged', { name: clientLabel(provider, ctx.language) })]);
  if (from.model && setup.model && from.model !== setup.model) words.push(['model', t(ctx, 'modelChanged', { name: modelTitle(catalog, { client: provider, model: setup.model, account: setup.account }) })]);
  const effort = setup.effortMode === 'auto' ? 'auto' : setup.effort;
  if (from.effort && effort && from.effort !== effort) words.push(['effort', t(ctx, 'effortChanged', { name: effortWords(ctx, effort) })]);
  return words;
}

function transcriptHook(node, ctx) {
  const unit = ctx.unit, chat = ctx.chat;
  if (!unit?.id || chat?.started !== true || !node.querySelectorAll) return node;
  const catalog = catalogFor(ctx, unit.machine);
  for (const session of sessionsFor(ctx, effective(unit))) {
    if (!session.changedFrom || !session.openedBy) continue;
    const words = changeWords(ctx, session, catalog);
    if (!words.length) continue;
    const row = [...node.querySelectorAll('[data-message]')].find(item => item.getAttribute('data-message') === session.openedBy);
    const article = row?.closest('article') ?? row;
    const parent = article?.parentNode;
    if (!parent) continue;
    for (const [kind, line] of words) parent.insertBefore(element(ctx.document, 'div', { class: 'hv-sep', role: 'separator', 'data-change': kind, 'data-session': session.id ?? '', text: line }), article);
  }
  return node;
}

function chain(name, fn) {
  const before = finalHook(name);
  setFinalHook(name, (node, ctx) => fn(before ? before(node, ctx) ?? node : node, ctx));
}

chain('composer', composerHook);
chain('transcript', transcriptHook);
