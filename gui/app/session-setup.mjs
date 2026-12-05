import { element, pathIcon } from './components.mjs';
import { clientLabel } from './clusters.mjs';
import { roleChoices, worksInChoices } from './conversation-dialog.mjs';
import { formatClock } from './i18n.mjs';
import { displayName } from './hierarchy.mjs';
import { lyraGrant, roleLabel } from './start-copy.mjs';
import { roleDescription } from './role-copy.mjs';
import { effortName, sessionText } from './session-copy.mjs';
import { agentsText } from './settings-agents-copy.mjs';

// The setup block that opens each session of a conversation (board 4-01, 4-02): Role, Provider, then Model and Effort in one row,
// then Folders. It is editable until the session starts, then a one-line summary that unfolds. The Overseer's block chooses the
// provider, the model and the effort. This module holds the choices (pure) and the drawing; the calls and the redraws are in
// session-view.mjs.

export const SIGN_IN_CLIENTS = Object.freeze(['claude', 'codex', 'cursor']);
const PATHS = {
  chevron: 'M6 9l6 6 6-6', check: 'M5 12.5l4.5 4.5L19 7', search: 'M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-3.6-3.6',
  agent: 'M4 5h16v14H4zM7 9l3 3-3 3M13 15h4', cpu: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  gauge: 'M4 17a8 8 0 1 1 16 0M12 17l4-5', folder: 'M3 7V4h7l2 3h9v13H3z', play: 'M8 5v14l11-7z', lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z',
  signin: 'M10 17l5-5-5-5M15 12H3M15 4h4v16h-4', key: 'M3 14a4 4 0 1 0 8 0a4 4 0 1 0-8 0M10 11l9-8M16 6l3 3', plus: 'M12 5v14M5 12h14', refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7', spin: 'M12 3a9 9 0 1 1-9 9',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-4 10.5c.8.8 1 1.5 1 2.5h6c0-1 .2-1.7 1-2.5A6 6 0 0 0 12 3', wrench: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-.5-.5-2.5z',
  file: 'M6 3h9l3 3v15H6zM15 3v3h3', pen: 'M4 16 16 4l4 4L8 20H4z', x: 'M6 6l12 12M18 6 6 18', right: 'M9 6l6 6-6 6', stop: 'M7 7h10v10H7z',
  alert: 'M12 4 3 19h18zM12 10v4M12 16h.1', clock: 'M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18',
  hand: 'M8 13V5.5a1.5 1.5 0 0 1 3 0V12M11 11V4a1.5 1.5 0 0 1 3 0v8M14 12V6.5a1.5 1.5 0 0 1 3 0V15c0 4-2.5 6-6 6',
  away: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5v.01M3 3l18 18',
};
export const glyph = (document, name, className = 'ss-ic') => pathIcon(document, PATHS[name], className);

// ---- the providers: Local first as one provider, then every provider registered or detected on this machine
function modelsLine(models, language) {
  // A provider with older releases names its families; one without names its models.
  const grouped = modelGroups(models);
  const names = (grouped.header ? grouped.items : models).map(model => grouped.header ? familyLabel(model).label : model.title ?? model.id);
  const unique = [...new Set(names)];
  if (unique.length <= 3) return unique.join(', ');
  return sessionText(language, 'modelsMore', { list: unique.slice(0, 3).join(', '), count: unique.length - 3 });
}

// A provider that takes an API key offers it as a line of its own right under its subscription (board 4-01a..c): "Claude API, Key saved", or
// "OpenAI API, No key" while none is saved. `keys` is the list of GET /settings/keys (each key with its provider, name and state); with
// none given (the service has no key route, or the list was not read) there is no key line at all.
export const KEY_CLIENTS = Object.freeze(['claude', 'codex']);

export function providerChoices({ items = [], clients = [], language = 'en', signingIn = null, keys = null } = {}) {
  const connected = new Map(clients.filter(client => client?.connected === true && Array.isArray(client.models)).map(client => [client.id, client]));
  const list = [];
  const local = connected.get('lyra'), localModels = local?.models ?? [];
  const grant = lyraGrant(language, items.find(item => item?.id === 'lyra'));
  // Lyra is a row only when it is found, and then it is the last row (board 4-01a..c). Lyra turned off in Settings > Agents > Local is not
  // a provider to start on: it leaves the list until it is turned on.
  const lyraItem = items.find(item => item?.id === 'lyra');
  const lyraShown = lyraItem?.availability !== 'lyra_off' && (lyraItem?.found === true || localModels.length > 0);
  if (lyraShown) list.push({ id: 'lyra', client: 'lyra', account: null, local: true, title: clientLabel('lyra', language), state: localModels.length ? 'ready' : 'missing', available: localModels.length > 0,
    detail: !localModels.length ? grant || sessionText(language, 'localNone') : sessionText(language, 'localLine'),
    models: localModels.length ? modelsLine(localModels, language) : '', report: local ?? null });
  const seen = new Set(['lyra']);
  // The lines of API keys: each saved key of the provider that was not rejected is a line of its own. Its models are what one probe of the
  // program with that key found (`models` of the key, from GET /settings/keys): a key is its own way in, signed in or not. A key list
  // without them (an older service) falls back to the models of the provider's own report. A key with models is ready; one without reads
  // "Key saved" and is not available, and does not hide another key of the provider (the ready ones come first). With no accepted key
  // there is one line: Rejected when the provider's keys were rejected, else No key.
  const keyLine = (id, report) => {
    if (!Array.isArray(keys) || !KEY_CLIENTS.includes(id)) return;
    const own = keys.filter(key => key?.provider === id), accepted = own.filter(key => key.state !== 'rejected');
    const name = clientLabel(id, language);
    if (!accepted.length) {
      const state = own.length ? 'rejected' : 'none';
      list.push({ id: `${id}:key`, client: id, account: null, key: true, name, title: `${name} API`, state, available: false, detail: agentsText(language, state === 'rejected' ? 'rejected' : 'noKey'), models: '', report: null });
      return;
    }
    const rows = accepted.map(key => {
      const models = Array.isArray(key.models) ? key.models : report?.models ?? [], ready = models.length > 0;
      return { id: accepted.length === 1 ? `${id}:key` : `${id}:key:${key.id}`, client: id, account: key.id, key: true, name, title: accepted.length === 1 ? `${name} API` : `${name} API (${key.name ?? key.id})`,
        state: ready ? 'ready' : 'saved', available: ready, detail: agentsText(language, 'keySaved'), models: ready ? modelsLine(models, language) : '',
        report: ready ? { ...(report ?? { id, title: name, connected: true }), models } : null };
    });
    list.push(...rows.filter(row => row.available), ...rows.filter(row => !row.available));
  };
  const entry = (id, report, found) => {
    if (seen.has(id)) return; seen.add(id);
    const title = clientLabel(id, language);
    // A client whose default account is out (ONEM1ND signed out of it) can still carry other accounts: it reports no model of its own.
    const hasDefault = Boolean(report?.models?.length);
    if (hasDefault) list.push({ id, client: id, account: null, title, state: 'ready', available: true, detail: sessionText(language, 'signedIn'), models: modelsLine(report.models, language), report });
    else if (found && SIGN_IN_CLIENTS.includes(id)) {
      const signing = signingIn === id;
      list.push({ id, client: id, account: null, title, state: signing ? 'signing-in' : 'signed-out', available: false, canSignIn: !signing,
        detail: sessionText(language, signing ? 'signingInRow' : 'notSignedIn'), models: '', report: null });
    } else if (found && !report) list.push({ id, client: id, account: null, title, state: 'unsupported', available: false, detail: sessionText(language, 'cannotAnswer'), models: '', report: null });
    for (const account of report?.accounts ?? []) if (account?.connected !== false && Array.isArray(account.models)) {
      list.push({ id: `${id}:${account.id}`, client: id, account: account.id, title: `${title} (${account.label ?? account.id})`, state: 'ready', available: true,
        detail: sessionText(language, 'signedInAs', { name: account.label ?? account.id }), models: modelsLine(account.models, language), report: { ...report, models: account.models } });
    }
    if (list.some(item => item.id === id)) keyLine(id, report);
  };
  // Local models run through Lyra: Ollama is not a provider and has no line here (Tom, 2026-12-03).
  for (const item of items) if (item?.id && item.id !== 'lyra' && item.id !== 'ollama') entry(item.id, connected.get(item.id) ?? null, item.found === true || item.cli?.state === 'connected');
  for (const report of connected.values()) if (report.id !== 'lyra' && report.id !== 'ollama') entry(report.id, report, true);
  // The providers that can answer, then those that need a sign-in, then those that cannot answer here, and Lyra last (board 4-01c).
  // An API key's line keeps the place of its provider, whatever its own state.
  const rank = item => item.local ? 4 : item.key ? rank(list.find(other => other.id === item.client)) : item.state === 'ready' ? 1 : item.state === 'unsupported' ? 3 : 2;
  return list.map((item, index) => ({ item, index })).sort((left, right) => rank(left.item) - rank(right.item) || left.index - right.index).map(({ item }) => item);
}

// ---- the models: the latest of each family first, the others collapsed under "Other models, N", a search over all of them
const versionOf = title => (String(title).match(/\d+(?:\.\d+)*/g) ?? []).map(part => part.split('.').map(Number));
function compareVersions(left, right) {
  const a = versionOf(left).flat(), b = versionOf(right).flat();
  for (let index = 0; index < Math.max(a.length, b.length); index++) if ((a[index] ?? -1) !== (b[index] ?? -1)) return (a[index] ?? -1) - (b[index] ?? -1);
  return 0;
}
// "Opus 5.5" is the family Opus; "GPT-5 mini" the family GPT mini. A name with no version is its own family.
export function familyLabel(model) {
  const title = String(model?.title ?? model?.id ?? '').trim();
  // Only a version stands for the release; a size such as 8B stays part of the name.
  const family = title.replace(/[\s-]+\d+(?:\.\d+)*(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  return { family: family || title, label: family && family !== title ? family : title, versioned: family !== title };
}

// Claude Code takes a family's alias in place of an exact id and runs the newest model of that family at each start (the same three as
// CLAUDE_MODEL_ALIASES in engine/service/native-launch.mjs, which the probe uses to list them). An alias is a row of its own, "Opus", next
// to the exact model "Opus 5.5" it stands for now; a provider whose program has no aliases lists none.
export const MODEL_ALIASES = Object.freeze(['opus', 'sonnet', 'haiku']);
export const isAliasModel = model => MODEL_ALIASES.includes(model?.id);
const aliasOf = (models, model) => models.find(item => isAliasModel(item) && item.id === familyLabel(model).family.toLowerCase()) ?? null;

export function modelGroups(models = [], { query = '', expanded = false, chosen = null } = {}) {
  const needle = query.trim().toLowerCase();
  if (needle) return { search: true, items: models.filter(model => `${model.title} ${model.id}`.toLowerCase().includes(needle)), others: [], header: false, expanded: true };
  const latest = new Map();
  for (const model of models) {
    if (isAliasModel(model)) continue;
    const { family } = familyLabel(model);
    const known = latest.get(family);
    if (!known || compareVersions(model.title ?? model.id, known.title ?? known.id) > 0) latest.set(family, model);
  }
  const first = new Set([...latest.values()].map(model => model.id));
  const families = new Set([...latest.keys()].map(family => family.toLowerCase()));
  // The alias goes right before the latest model of its family; an alias whose family has no other model keeps its own place.
  const items = [];
  for (const model of models) {
    if (isAliasModel(model)) { if (!families.has(model.id)) items.push(model); continue; }
    if (!first.has(model.id)) continue;
    const alias = aliasOf(models, model);
    if (alias && !items.includes(alias)) items.push(alias);
    items.push(model);
  }
  const others = models.filter(model => !isAliasModel(model) && !first.has(model.id));
  return { search: false, items, others, header: others.length > 0, expanded: expanded || others.some(model => model.id === chosen) };
}

// What the Model field and the latest rows read: the family ("Opus") for the latest model of a family when the list has older ones and no
// alias row of its own; the model's own name otherwise ("Opus" for the alias, "Opus 5.5" for the exact model beside it).
export function modelWords(models, grouped, model) {
  const name = familyLabel(model);
  return grouped.header && grouped.items.includes(model) && name.versioned && !aliasOf(models, model) ? name.label : model.title ?? model.id;
}

// ---- the effort: Auto first and default, then the provider's manual levels; none where the provider takes no effort
export const takesEffort = (provider, model) => Boolean(provider && provider.client !== 'lyra' && model?.efforts?.length);
export function effortChoices(provider, model) {
  if (!takesEffort(provider, model)) return [];
  return [{ id: 'auto', auto: true }, ...model.efforts.filter(level => level !== 'auto').map(level => ({ id: level }))];
}

// ---- the model of one setup block
export function setupModel({ kind = 'agent', ordinal = 1, language = 'en', unit = null, change = false } = {}) {
  return { kind, ordinal, language, unitId: unit?.id ?? null, change, providerId: null, modelId: null, effort: 'auto', presetId: null, worksId: null,
    folders: Array.isArray(unit?.folders) ? [...unit.folders] : [], foldersChanged: false,
    instructions: '', instructionsEdited: false, open: null, query: '', othersOpen: false, failed: null, busy: false, previous: null, signingIn: null, lists: null };
}

// Recomputes the lists from what is known now and keeps what the person chose while it is still on offer. `previous` is the setup of
// the session before, which the next one starts from and marks where it changed.
export function fillSetup(model, { items = [], clients = [], templates = null, clusters = [], defaultRunsIn = null, previous = null, overseerText = '', unit = null, keys = null } = {}) {
  const language = model.language;
  const providers = providerChoices({ items, clients, language, signingIn: model.signingIn, keys });
  const presets = templates ? roleChoices(templates, language).filter(item => !item.custom && item.id !== 'overseer') : [];
  const places = worksInChoices(clusters, language).map(item => item.cluster ? item : { ...item, label: sessionText(language, 'worksInNone') });
  model.previous = previous ?? model.previous;
  const base = model.previous ?? defaultRunsIn ?? unit?.runsIn ?? null;
  const fallback = providers.find(item => item.available && !item.local) ?? providers.find(item => item.available) ?? null;
  const wanted = base ? providers.find(item => item.available && item.client === base.client && (item.account ?? null) === (base.account ?? null)) : null;
  if (!providers.some(item => item.id === model.providerId && item.available)) model.providerId = (wanted ?? fallback)?.id ?? null;
  const provider = providers.find(item => item.id === model.providerId) ?? null;
  const models = provider?.report?.models ?? [];
  if (!models.some(item => item.id === model.modelId)) {
    const same = base && provider?.client === base.client ? models.find(item => item.id === base.model) : null;
    model.modelId = (same ?? modelGroups(models).items[0] ?? models[0])?.id ?? null;
  }
  const chosenModel = models.find(item => item.id === model.modelId) ?? null;
  const efforts = effortChoices(provider, chosenModel);
  if (!efforts.some(item => item.id === model.effort)) model.effort = efforts.length ? (base?.effort && efforts.some(item => item.id === base.effort) ? base.effort : 'auto') : null;
  if (model.kind !== 'overseer') {
    const role = unit?.role ?? null;
    if (!presets.some(item => item.id === model.presetId)) model.presetId = (presets.find(item => item.id === role) ?? presets.find(item => item.id === 'executor') ?? presets[0])?.id ?? null;
    // The card has no Works in, but the repository a conversation starts from is chosen as before: its own, else the first one. Folders are the paths (R7).
    if (!places.some(item => item.id === model.worksId)) {
      const own = unit?.clusterId ? places.find(item => item.id === unit.clusterId) : null;
      model.worksId = (own ?? places[0])?.id ?? null;
    }
    if (!model.foldersChanged && Array.isArray(unit?.folders)) model.folders = [...unit.folders];
    const preset = presets.find(item => item.id === model.presetId);
    // The kit's instructions in the interface language (B21c); an agent's own instructions stay as written.
    const template = templates?.find(item => item.id === model.presetId) ?? null;
    if (!model.instructionsEdited) model.instructions = unit?.instructions ?? (template ? roleDescription(language, template) : null) ?? preset?.hint ?? '';
  } else model.instructions = overseerText;
  model.lists = { providers, provider, models, model: chosenModel, efforts, presets, places };
  return model;
}

// What Start sends: the Runs in choice, the preset and the place, and the instructions the person wrote.
export function setupChoice(model) {
  const { provider, model: chosen } = model.lists ?? {};
  if (!provider?.available || !chosen) return null;
  const local = provider.client === 'lyra';
  const runsIn = { client: provider.client, model: chosen.id, effort: local ? null : model.effort ?? chosen.efforts?.[0] ?? null,
    mode: local ? (chosen.modes?.includes('normal') ? 'normal' : chosen.modes?.[0] ?? null) : null, ...(provider.account ? { account: provider.account } : {}) };
  const preset = model.lists.presets.find(item => item.id === model.presetId) ?? null;
  const place = model.lists.places.find(item => item.id === model.worksId) ?? null;
  return { runsIn, preset, place, folders: model.kind === 'overseer' ? [] : [...(model.folders ?? [])], instructions: model.kind === 'overseer' ? null : String(model.instructions ?? '').trim() || null };
}

export const setupReady = model => Boolean(setupChoice(model) && (model.kind === 'overseer' || model.lists.presets.some(item => item.id === model.presetId)));

// ---- drawing
const tick = document => glyph(document, 'check', 'ss-ic ss-tick');

function option(document, { id, title, detail = '', tip = null, selected = false, extra = null, disabled = false, onChoose, kind = '' }) {
  const node = element(document, 'div', { class: `ss-opt${kind ? ` ${kind}` : ''}${detail ? '' : ' one'}`, role: 'option', 'data-option': id, 'aria-selected': String(selected),
    'aria-disabled': disabled ? 'true' : null, title: tip, tabindex: '-1', onclick: event => { if (!disabled && !event.target?.closest?.('button')) onChoose?.(); } },
  element(document, 'span', { class: 'ss-on', text: title }), detail ? element(document, 'span', { class: 'ss-od', text: detail }) : null,
  selected ? tick(document) : null, extra);
  node.addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && !disabled) { event.preventDefault?.(); onChoose?.(); } });
  return node;
}

function searchRow(document, { label, count, value, onSearch, key }) {
  const input = element(document, 'input', { type: 'search', class: 'ss-search-input', 'data-setup-search': key, 'aria-label': label, placeholder: label, autocomplete: 'off' });
  input.value = value ?? '';
  input.addEventListener('input', () => onSearch(input.value));
  return element(document, 'label', { class: 'ss-search' }, glyph(document, 'search'), input, element(document, 'span', { class: 'ss-sc', text: count }));
}

function listFor(document, model, key, actions) {
  const t = (name, values) => sessionText(model.language, name, values);
  const lists = model.lists;
  // The provider list is drawn in the card, under its field, and Model and Effort follow below it (boards 4-01a..c). The model list is in the
  // card too, under the row of Model and Effort, and Folders follows below it (board M4.9); so is the effort list, with its note above it
  // (board M4.11). The Role list opens over the card by the collision rule.
  const flow = key === 'model' || key === 'effort';
  const pop = element(document, 'div', { class: `ss-pop${key === 'provider' || flow ? ' ss-inline' : ''}${flow ? ' ss-flow' : ''}`, 'data-setup-list': key, role: 'presentation' });
  const scroll = element(document, 'div', { class: 'ss-scroll', role: 'listbox', 'aria-label': t(key), 'data-setup-scroll': key, tabindex: '-1' });
  const choose = value => actions.onChoose(key, value);
  if (key === 'provider') {
    for (const item of lists.providers) {
      const extra = item.canSignIn ? element(document, 'button', { type: 'button', class: 'o-btn ss-sm', 'data-action': 'provider-sign-in', 'data-client': item.client,
        onclick: () => actions.onSignIn(item.client) }, glyph(document, 'signin'), t('signIn')) : item.state === 'signing-in' ? element(document, 'button', { type: 'button', class: 'o-btn quiet ss-sm',
        'data-action': 'provider-sign-in-cancel', onclick: () => actions.onSignInCancel(item.client), text: t('cancel') }) : null;
      const row = element(document, 'div', { class: 'ss-pr', role: 'option', 'data-option': item.id, 'data-provider-state': item.state, 'data-provider-key': item.key ? 'true' : null, 'aria-selected': String(item.id === model.providerId),
        'aria-disabled': item.available ? null : 'true', tabindex: '-1', onclick: event => { if (item.available && !event.target?.closest?.('button')) choose(item.id); } },
      element(document, 'span', { class: 'ss-av' }, item.state === 'signing-in' ? glyph(document, 'spin', 'ss-ic ss-spin') : glyph(document, item.key ? 'key' : item.local ? 'cpu' : 'agent')),
      element(document, 'span', { class: 'ss-rt' }, item.key ? element(document, 'span', { class: 'ss-pn' }, `${item.name} `, element(document, 'small', { class: 'ss-api', text: 'API' })) : element(document, 'span', { class: 'ss-pn', text: item.title }), element(document, 'span', { class: 'ss-ps', text: item.detail }),
        item.models ? element(document, 'span', { class: 'ss-pms', text: item.models }) : null),
      item.id === model.providerId ? tick(document) : null, extra);
      row.addEventListener('keydown', event => { if ((event.key === 'Enter' || event.key === ' ') && item.available) { event.preventDefault?.(); choose(item.id); } });
      scroll.append(row);
    }
    // The list ends after the last provider (boards 4-01a..c); adding one is Settings' (and the no-provider screen's own button, 3-1).
    pop.append(scroll);
  } else if (key === 'model') {
    const groups = modelGroups(lists.models, { query: model.query, expanded: model.othersOpen, chosen: model.modelId });
    pop.append(searchRow(document, { key, label: t('searchModels'), value: model.query, onSearch: actions.onSearch,
      count: lists.models.length === 1 ? t('modelCountOne') : t('modelCount', { count: lists.models.length }) }));
    // One line per model (board M4.9). With an alias row beside it a model reads by its own name ("Opus", "Opus 5.5"); without one the family's
    // latest model reads as the family, as the field does, and its exact name is the row's tooltip.
    const modelOption = (item, latest) => {
      const shown = latest ? modelWords(lists.models, groups, item) : item.title ?? item.id;
      return option(document, { id: item.id, title: shown, tip: shown !== (item.title ?? item.id) ? item.title : null, selected: item.id === model.modelId, onChoose: () => choose(item.id) });
    };
    if (groups.search) {
      for (const item of groups.items) scroll.append(modelOption(item, false));
      if (!groups.items.length) scroll.append(element(document, 'p', { class: 'ss-empty', text: t('noMatch') }));
    } else {
      if (groups.header) scroll.append(element(document, 'p', { class: 'ss-gl', title: t('latestFamily'), text: t('latestGroup') }));
      for (const item of groups.items) scroll.append(modelOption(item, groups.header));
      if (groups.others.length) {
        scroll.append(element(document, 'div', { class: 'ss-opt one ss-more', role: 'button', tabindex: '0', 'aria-expanded': String(groups.expanded), 'data-action': 'other-models', 'aria-label': t('otherModels', { count: groups.others.length }),
          onclick: () => actions.onOthers(!groups.expanded) }, element(document, 'span', { class: 'ss-on', text: t('othersGroup') })));
        if (groups.expanded) for (const item of groups.others) scroll.append(modelOption(item, false));
      }
    }
    pop.append(scroll);
  } else if (key === 'effort') {
    // The levels in one list, Auto first (board M4.11); its note is above the list, in the setup (`renderSetupBlock`).
    for (const item of lists.efforts) {
      scroll.append(option(document, { id: item.id, title: item.auto ? t('autoTitle') : item.id === 'xhigh' ? t('xhighOption') : effortName(model.language, item.id),
        selected: item.id === model.effort, onChoose: () => choose(item.id) }));
    }
    pop.append(scroll);
  } else if (key === 'role') {
    const needle = model.query.trim().toLowerCase();
    const shown = lists.presets.filter(item => !needle || String(item.title).toLowerCase().includes(needle));
    pop.append(searchRow(document, { key, label: t('searchPresets'), value: model.query, onSearch: actions.onSearch, count: t('presetCount', { count: lists.presets.length }) }));
    for (const item of shown) scroll.append(option(document, { id: item.id, title: item.title, selected: item.id === model.presetId, onChoose: () => choose(item.id) }));
    if (!shown.length) scroll.append(element(document, 'p', { class: 'ss-empty', text: t('noMatch') }));
    pop.append(scroll);
  }
  // The edges fade only where more rows are behind them.
  scroll.addEventListener('scroll', () => {
    const over = scroll.scrollHeight > scroll.clientHeight + 1;
    scroll.classList.toggle('fade-t', over && scroll.scrollTop > 0);
    scroll.classList.toggle('fade-b', over && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1);
  });
  // The list keeps the keyboard: arrows move between its rows, Escape closes it.
  pop.addEventListener('keydown', event => {
    const rows = [...pop.querySelectorAll('[role="option"]:not([aria-disabled="true"]), .ss-more, .ss-act')];
    const at = rows.indexOf(document.activeElement);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault?.(); rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus?.(); }
    else if (event.key === 'Escape') { event.preventDefault?.(); event.stopPropagation?.(); actions.onToggle(key); }
  });
  return pop;
}

function field(document, model, actions, { key, label, value, iconName = null, wide = false, was = null, disabled = false, listed = true }) {
  const open = model.open === key && !disabled;
  const button = element(document, 'button', { type: 'button', class: `o-select ss-select${open ? ' open' : ''}`, role: 'combobox', 'aria-haspopup': 'listbox', 'aria-expanded': String(open),
    'aria-labelledby': `ss-fl-${model.ordinal}-${key}`, 'data-setup-field': key, 'data-action': `setup-${key}`, onclick: () => actions.onToggle(key) },
  iconName ? glyph(document, iconName) : null, element(document, 'span', { class: 'o-sv', text: value }), glyph(document, 'chevron', 'ss-ic ss-chev'));
  if (disabled) button.disabled = true;
  button.addEventListener('keydown', event => {
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !open && !disabled) { event.preventDefault?.(); actions.onToggle(key); }
    else if (event.key === 'Escape' && open) { event.preventDefault?.(); event.stopPropagation?.(); actions.onToggle(key); }
  });
  return element(document, 'div', { class: `o-field ss-field${wide ? ' wide' : ''}${was ? ' ss-changed' : ''}`, 'data-setup-row': key },
    element(document, 'span', { class: 'o-fl', id: `ss-fl-${model.ordinal}-${key}` }, label, was ? element(document, 'span', { class: 'ss-was', text: sessionText(model.language, 'was', { value: was }) }) : null),
    button, open && listed ? listFor(document, model, key, actions) : null);
}

// The Folders field (board 4-02a..e): a box of the paths, the first one the main folder, each with a remove button, and an Add folder row.
// The box scrolls from the sixth row. A hint under it counts the folders from the seventh.
function foldersField(document, model, actions, project = null) {
  const t = (name, values) => sessionText(model.language, name, values);
  const folders = model.folders ?? [];
  // A conversation under a project works in the project's folder: its absolute path is the Main row (the desktop knows it), and its name
  // stands in when the path is not known (a phone, a folder not on this computer). Removing the row takes the conversation out of the project.
  const projectName = project && typeof project === 'object' ? project.name : project, projectPath = project && typeof project === 'object' ? project.path : null;
  const own = !folders.length && projectName ? [element(document, 'div', { class: 'ss-frow', 'data-folder-project': projectName, ...(projectPath ? { 'data-folder-path': projectPath } : {}) },
    glyph(document, 'folder'), element(document, 'span', { class: 'ss-fname', text: projectPath ?? projectName, title: projectPath ?? projectName }),
    element(document, 'span', { class: 'ss-fend' }, element(document, 'span', { class: 'ss-tag', 'data-folder-main': 'true', text: t('mainFolder') }),
      element(document, 'button', { type: 'button', class: 'o-btn quiet ss-fx', 'data-action': 'remove-folder', 'aria-label': t('removeFolder'), title: t('removeFolder'), onclick: () => actions.onRemoveFolder?.(null, { project: true }) }, glyph(document, 'x'))))] : [];
  const rows = own.concat(folders.map((path, index) => element(document, 'div', { class: 'ss-frow', 'data-folder': path },
    glyph(document, 'folder'), element(document, 'span', { class: 'ss-fname', text: path, title: path }),
    element(document, 'span', { class: 'ss-fend' }, index === 0 ? element(document, 'span', { class: 'ss-tag', 'data-folder-main': 'true', text: t('mainFolder') }) : null,
      element(document, 'button', { type: 'button', class: 'o-btn quiet ss-fx', 'data-action': 'remove-folder', 'aria-label': t('removeFolder'), title: t('removeFolder'), onclick: () => actions.onRemoveFolder?.(path) }, glyph(document, 'x'))))));
  const add = element(document, 'div', { class: 'ss-frow ss-fadd', role: 'button', tabindex: '0', 'data-action': 'add-folder', 'aria-label': t('addFolder'), onclick: () => actions.onAddFolder?.() },
    glyph(document, 'plus'), element(document, 'span', { text: t('addFolder') }));
  add.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault?.(); actions.onAddFolder?.(); } });
  return element(document, 'div', { class: 'o-field ss-field wide', 'data-setup-row': 'folders' },
    element(document, 'span', { class: 'o-fl', id: `ss-fl-${model.ordinal}-folders` }, t('folders')),
    element(document, 'div', { class: `ss-folders${folders.length > 5 ? ' scrolls' : ''}`, role: 'group', 'aria-labelledby': `ss-fl-${model.ordinal}-folders`, 'data-setup-folders': String(folders.length) }, ...rows, add),
    folders.length > 6 ? element(document, 'p', { class: 'ss-hint', text: t('foldersCount', { count: folders.length }) }) : null);
}

// The editable block of a session that has not started. `names` turns a previous choice into words for the "was" marks.
// Role, Provider, Model and Effort in one row, Folders; no note and no Start (the first message starts the session). The block that
// asks for a changed session (`model.change`) keeps its note and its Cancel and Start session N.
export function renderSetupBlock(document, model, actions, { names = {} } = {}) {
  const t = (name, values) => sessionText(model.language, name, values);
  const lists = model.lists ?? { providers: [], models: [], efforts: [], presets: [], places: [] };
  const overseer = model.kind === 'overseer';
  const provider = lists.provider, chosen = lists.model, prev = model.change ? model.previous : null;
  const root = element(document, 'section', { class: 'ss-setup', 'data-session-setup': String(model.ordinal), 'data-setup-kind': model.kind, 'aria-label': overseer ? t('overseerSetup') : t('sessionSetup', { n: model.ordinal }) },
    element(document, 'p', { class: 'ss-title', text: overseer ? t('overseerSetup') : t('sessionSetup', { n: model.ordinal }) }));
  if (model.change) root.append(element(document, 'p', { class: 'ss-note', text: t('setupNoteNext') }));
  const changed = (key, now, before) => prev && before && now !== before ? names[key]?.(before) ?? String(before) : null;
  if (!overseer) {
    const preset = lists.presets.find(item => item.id === model.presetId);
    root.append(field(document, model, actions, { key: 'role', label: t('role'), value: preset?.title ?? '', iconName: 'agent', wide: true, disabled: !lists.presets.length }));
  }
  const noProvider = !provider;
  root.append(field(document, model, actions, { key: 'provider', label: t('provider'), value: provider?.title ?? t(noProvider ? 'noProviderValue' : 'noProvider'), iconName: 'agent', wide: true,
    was: changed('provider', provider?.client, prev?.client), disabled: !lists.providers.length }));
  // With no provider the setup says so whole and offers the one action that adds one; there is no model to choose yet.
  if (noProvider) root.append(element(document, 'p', { class: 'ss-note', 'data-setup-no-provider': 'true', text: t('noProvider') }),
    element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'add-provider', onclick: actions.onAddProvider, text: t('addProviderAction') }));
  const grouped = modelGroups(lists.models);
  const modelField = field(document, model, actions, { key: 'model', label: t('model'), value: chosen ? modelWords(lists.models, grouped, chosen) : '',
    was: changed('model', chosen?.id, prev?.model), disabled: !lists.models.length, listed: false });
  // The open model list is not in its field: it follows the row of Model and Effort, 16 px under it, and what comes next moves down (board M4.9).
  const modelList = model.open === 'model' && lists.models.length ? listFor(document, model, 'model', actions) : null;
  // The effort list is the same, with its note above it (board M4.11).
  const effortList = model.open === 'effort' && lists.efforts.length ? [element(document, 'p', { class: 'ss-effort-note', 'data-setup-note': 'effort', text: t('effortNote') }), listFor(document, model, 'effort', actions)] : [];
  if (!noProvider && lists.efforts.length) {
    root.append(element(document, 'div', { class: 'ss-grid' }, modelField, field(document, model, actions, { key: 'effort', label: t('effort'),
      value: model.effort === 'auto' ? t('auto') : effortName(model.language, model.effort), was: changed('effort', model.effort, prev?.effort), listed: false }), modelList, ...effortList));
  } else if (!noProvider) { modelField.className += ' wide'; root.append(...[modelField, modelList].filter(Boolean)); }
  if (!overseer) { const place = lists.places.find(item => item.id === model.worksId); root.append(foldersField(document, model, actions, place?.cluster ? { name: displayName(place.cluster.title), path: place.cluster.folderPath ?? null } : null)); }
  if (model.failed) root.append(element(document, 'p', { class: 'field-error', role: 'alert', 'data-setup-error': 'true', text: model.failed }));
  if (model.change) {
    const start = element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'start-session', onclick: actions.onStart },
      model.failed ? null : glyph(document, 'play'), model.failed ? t('retry') : t('startSession', { n: model.ordinal }));
    if (!setupReady(model) || model.busy) start.disabled = true;
    root.append(element(document, 'div', { class: 'ss-acts' }, element(document, 'button', { type: 'button', class: 'o-btn quiet', 'data-action': 'cancel-setup', text: t('cancel'), onclick: actions.onCancel }), start));
  }
  return root;
}

// ---- the summary of a started session: one line that unfolds to the whole setup, read only
export function setupWords(setup, { language = 'en', clients = [], clusters = [], roleName = null } = {}) {
  if (!setup) return null;
  const report = clients.find(item => item.id === setup.provider);
  const model = (setup.account ? report?.accounts?.find(item => item.id === setup.account)?.models : report?.models)?.find(item => item.id === setup.model);
  const cluster = clusters.find(item => item.id === setup.worksIn?.clusterId);
  const place = displayName(cluster?.title ?? setup.worksIn?.project ?? '');
  return {
    provider: clientLabel(setup.provider, language),
    model: model?.title ?? setup.model ?? '',
    effort: setup.effortMode === 'auto' ? sessionText(language, 'autoSummary') : setup.effort ? effortName(language, setup.effort) : '',
    effortShort: setup.effortMode === 'auto' ? sessionText(language, 'autoEffort') : setup.effort ? sessionText(language, 'manualEffort', { level: effortName(language, setup.effort) }) : '',
    preset: setup.preset ? roleLabel(language, setup.role ?? setup.preset, roleName ?? setup.roleName) : '',
    place, instructions: setup.instructions ?? '',
  };
}

// `here` is this computer: a session that started on another one says where (B21e).
export function renderSessionSummary(document, session, { language = 'en', words = null, open = false, latest = false, overseer = false, here = '', onToggle, onChange } = {}) {
  const t = (name, values) => sessionText(language, name, values);
  const ended = session.endedAt && session.state === 'stopped';
  const elsewhere = session.machine && here && session.machine !== here ? session.machine : null;
  const title = ended ? t('endedAt', { n: session.ordinal, time: formatClock(language, session.endedAt) })
    : elsewhere ? t('startedAtOn', { n: session.ordinal, time: formatClock(language, session.startedAt), machine: elsewhere }) : t('startedAt', { n: session.ordinal, time: formatClock(language, session.startedAt) });
  const line = words ? [words.provider, words.model, words.effortShort, overseer ? '' : words.preset, words.place && !overseer ? t('worksInPlace', { place: words.place }) : ''].filter(Boolean).join(', ') : '';
  const head = element(document, 'button', { type: 'button', class: 'ss-sum-head', 'aria-expanded': String(open), 'data-action': 'session-summary', 'data-session-ordinal': String(session.ordinal),
    onclick: () => onToggle?.(!open) },
  element(document, 'span', { class: 'ss-sum-i' }, glyph(document, 'agent')),
  element(document, 'span', { class: 'ss-rt' }, element(document, 'span', { class: 'ss-sum-t', text: title }), element(document, 'span', { class: 'ss-sum-s', text: open ? t('readOnly') : line })),
  glyph(document, 'chevron', `ss-ic ss-chev${open ? ' up' : ''}`));
  const root = element(document, 'section', { class: `ss-sum${open ? ' open' : ''}`, 'data-session-summary': String(session.ordinal), 'data-session-id': session.id ?? '' }, head);
  if (open && words) {
    const pair = (label, value, wide = false) => [element(document, 'dt', { class: wide ? 'wide' : null, text: label }), element(document, 'dd', { class: wide ? 'wide' : null, text: value || '—' })];
    root.append(element(document, 'dl', { class: 'ss-dl' }, ...pair(t('provider'), words.provider, true), ...pair(t('model'), words.model), ...(words.effort ? pair(t('effort'), words.effort) : []),
      ...(overseer ? [] : [...pair(t('role'), words.preset), ...pair(t('folders'), words.place || sessionText(language, 'worksInSummary'))])));
    root.append(element(document, 'div', { class: 'ss-ins' }, element(document, 'p', { class: 'ss-dt', text: t('instructions') }),
      element(document, 'p', { class: 'ss-dd', text: words.instructions || t('presetDefault') })));
    if (latest && onChange) root.append(element(document, 'div', { class: 'ss-acts' }, element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'change-who-answers', onclick: onChange },
      glyph(document, 'refresh'), t('changeWho'))));
  }
  return root;
}

// ---- the collision rule of every open list (board base2fix): down when it fits, otherwise the side with more room, height capped
// to that room, scrolling, the chosen item in view. The list spans the setup block and stays inside the transcript, above the state
// line and the message box.
// The chosen item in view, and the edges that fade only where more rows are behind them.
function settleScroll(scroll) {
  const chosen = scroll.querySelector('[aria-selected="true"]');
  if (chosen && chosen.offsetTop + chosen.offsetHeight > scroll.clientHeight) scroll.scrollTop = Math.max(0, chosen.offsetTop - (scroll.clientHeight - chosen.offsetHeight) / 2);
  const over = scroll.scrollHeight > scroll.clientHeight + 1;
  scroll.classList.toggle('fade-t', over && scroll.scrollTop > 0);
  scroll.classList.toggle('fade-b', over && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 1);
}

// The model list is part of the setup (board M4.9): it has no side to open to, the chat scrolls to it. Once per list, so that the person
// can scroll on: the list is whole in the part of the chat that shows, and so is the field it opened from. Where the list and its field
// do not fit together, the list keeps the room that is left and scrolls inside.
const placedFlowLists = new WeakSet();
function placeFlowList(panel, pop) {
  if (placedFlowLists.has(pop)) return { up: false, room: null };
  const block = pop.closest('.ss-setup'), field = block?.querySelector('[data-setup-row="model"]');
  const transcript = pop.closest('.transcript') ?? panel.querySelector('.transcript');
  if (!block || !field || typeof transcript?.getBoundingClientRect !== 'function') return null;
  placedFlowLists.add(pop);
  const scroll = pop.querySelector('.ss-scroll'), shown = transcript.getBoundingClientRect();
  const top = shown.top + 8, bottom = shown.top + transcript.clientHeight - 8;
  if (scroll) scroll.style.maxHeight = '';
  const over = pop.getBoundingClientRect().bottom - field.getBoundingClientRect().top - (bottom - top);
  if (over > 0 && scroll) scroll.style.maxHeight = `${Math.max(48, scroll.getBoundingClientRect().height - over)}px`;
  const gap = pop.getBoundingClientRect().bottom - bottom;
  if (gap > 0) transcript.scrollTop += gap;
  if (scroll) settleScroll(scroll);
  return { up: false, room: bottom - top };
}

export function placeSetupList(panel) {
  const pop = panel?.querySelector?.('.ss-pop');
  if (pop && String(pop.className ?? '').split(/\s+/).includes('ss-flow')) return placeFlowList(panel, pop);
  if (!pop || String(pop.className ?? '').split(/\s+/).includes('ss-inline')) return null;
  const view = panel.ownerDocument?.defaultView;
  const block = pop.closest('.ss-setup'), fieldNode = pop.closest('.ss-field'), select = fieldNode?.querySelector('.ss-select');
  // Model and Effort sit in one row (.ss-grid): their lists are as wide as that row (board M4.9); a field alone in its row keeps its own width.
  const rowNode = pop.closest('.ss-grid') ?? fieldNode;
  const transcript = panel.querySelector('.transcript') ?? panel;
  if (!view || !block || !select || typeof select.getBoundingClientRect !== 'function' || typeof transcript.getBoundingClientRect !== 'function') return null;
  const limits = [...panel.querySelectorAll('.ss-state, .composer-field')].map(node => node.getBoundingClientRect().top).filter(Number.isFinite);
  const floor = (limits.length ? Math.min(...limits) : view.innerHeight) - 8;
  const ceiling = transcript.getBoundingClientRect().top + 8;
  const box = block.getBoundingClientRect(), anchor = select.getBoundingClientRect(), field = fieldNode.getBoundingClientRect(), row = rowNode.getBoundingClientRect();
  const scroll = pop.querySelector('.ss-scroll');
  // The list is as wide as the row of fields it opens from, left-aligned with it (352 px in the card, boards 4-01a..c; M4.9 for Model and Effort).
  Object.assign(pop.style, { position: 'fixed', left: `${row.left}px`, width: `${row.width}px`, top: 'auto', bottom: 'auto', maxHeight: '' });
  if (scroll) scroll.style.maxHeight = '';
  const natural = pop.getBoundingClientRect().height;
  const below = floor - (anchor.bottom + 8), above = field.top - 6 - ceiling;
  const up = natural > below && above > below;
  const room = Math.max(96, up ? above : below);
  if (up) pop.style.bottom = `${view.innerHeight - (field.top - 6)}px`; else pop.style.top = `${anchor.bottom + 8}px`;
  pop.classList.toggle('up', up);
  if (natural > room && scroll) scroll.style.maxHeight = `${Math.max(48, room - (natural - scroll.getBoundingClientRect().height))}px`;
  else if (natural > room) pop.style.maxHeight = `${room}px`;
  if (scroll) settleScroll(scroll);
  return { up, room };
}
