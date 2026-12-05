import { createOperation, perform, request } from './api.mjs';
import { cancelSessionRequest, startSession, stopSession } from './actions.mjs';
import { queuedBehindTurn } from './chats.mjs';
import { element, icon } from './components.mjs';
import { clientLabel } from './clusters.mjs';
import { conversationErrorKey, isStaleConversation, openCreatedConversation } from './conversation-dialog.mjs';
import { startText } from './start-copy.mjs';
import { unitDisplayName } from './hierarchy.mjs';
import * as startApi from './start-api.mjs';
import { liveRowText, sessionText } from './session-copy.mjs';
import { renderJoinLine, renderWriterWait } from './copies-view.mjs';
import { roleDescription } from './role-copy.mjs';
import { chatText, groupSessions, renderAnswering, renderBrief, renderDayLine, renderEnded, renderLiveFold, renderPageLine, renderStateLine, renderTurnFold, sessionTimeline, stateLineModel, renderFresh } from './session-chat.mjs';
import { markGone, pageLineIsLast, servedPages } from './served-pages.mjs';
import { awayLine, machineAway } from './devices-view.mjs';
import { fillSetup, placeSetupList, renderSessionSummary, renderSetupBlock, setupChoice, setupModel, setupReady, setupWords } from './session-setup.mjs';

// The conversation's sessions in the app (B21b): the setup block of a session that has not started, the summaries, briefs and folded
// turns of those that did, the state line and its one action. `host` is what the shell lends: drawing again, its notices, the
// machine, opening a created conversation, posting a message and opening Settings.

const LIVE_LINE = new Set(['working', 'waiting', 'stopped', 'failed', 'signedout', 'limit']);

const at = value => { const parsed = Date.parse(value ?? ''); return Number.isFinite(parsed) ? parsed : null; };
const state = app => app.sessionUi ??= { setups: new Map(), open: new Set(), turns: new Map(), signingIn: new Set(), waits: new Map(), change: new Map(), dismissed: new Set(), templates: null, loading: null };

// The bubble of a stopped, failed, signed-out or silent turn is closed for as long as it is the same turn in the same state; Resume stays in the More menu.
const bubbleKey = (unit, live, line) => `${unit.id}|${line.kind}|${live.at ?? live.sessionId ?? ''}`;

export const providerName = language => id => clientLabel(id, language);

// A day line stands before the first message of each day when a conversation holds more than one (board 4-06a): Yesterday, Today, or the date.
const dayKey = value => { const date = new Date(value ?? ''); return Number.isFinite(date.getTime()) ? `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}` : null; };
export function dayLabel(language, value, now = Date.now()) {
  const date = new Date(value ?? ''), key = dayKey(value);
  if (!key) return '';
  if (key === dayKey(now)) return chatText(language, 'today');
  if (key === dayKey(new Date(now).setDate(new Date(now).getDate() - 1))) return chatText(language, 'yesterday');
  return date.toLocaleDateString(language === 'es' ? 'es' : 'en-GB', { day: 'numeric', month: 'short', ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) }).replace('.', '');
}

// Every run of a unit the shell knows: the view's and the inspector's, once each.
export function sessionRuns(app, unitId) {
  const byId = new Map();
  for (const run of [...(app.store.view?.sessions ?? []), ...(app.inspectorData?.unitId === unitId ? app.inspectorData.sessions ?? [] : [])]) if (run?.unitId === unitId && run.launchKind !== 'plan') byId.set(run.id, { ...byId.get(run.id), ...run });
  return [...byId.values()];
}

export function liveOf(app, unit) {
  return unit?.live ?? app.store.indexes.units.get(unit?.id)?.live ?? app.unitList?.catalog?.find(item => item.id === unit?.id)?.live ?? null;
}

// The setup needs the agents of this machine and the presets; both are read once and kept.
function ensureData(app, host, force = false) {
  const ui = state(app);
  // Read once; a failed read is not tried again on every redraw, only when asked (a sign-in, a retry).
  if ((app.startAgents && ui.templates) || ui.loading || ui.tried && !force) return;
  ui.tried = true;
  ui.loading = Promise.all([
    app.startAgents ? null : request(app.api, 'GET', '/settings/agents', { query: { machine: host.machine() } }).then(result => { app.startAgents = result.data; }),
    ui.templates ? null : startApi.getRoleTemplates(app.api).then(result => { ui.templates = result.data.items ?? []; }),
  ]).catch(error => { ui.error = error; }).finally(() => { ui.loading = null; if (!app.disposed && app.startAgents && ui.templates) host.render(); });
}

// The projects, each with the absolute path of its folder on this computer (`folderPath`) when Settings, Projects reports one. That report
// answers the desktop only, so the card of a phone has no path and shows the project's name.
export function projectsWithFolder(app) {
  const links = new Map((app.startProjects?.clusterLinks ?? []).filter(link => link?.clusterId && typeof link.localPath === 'string' && link.localPath).map(link => [link.clusterId, link.localPath]));
  return [...app.store.indexes.groups.values()].filter(group => !group.deleted).map(group => links.has(group.id) ? { ...group, folderPath: links.get(group.id) } : group);
}

function setupFor(app, host, key, { kind = 'agent', unit = null, ordinal = 1, change = false, previous = null }) {
  const ui = state(app);
  ensureData(app, host);
  let model = ui.setups.get(key);
  if (!model || model.ordinal !== ordinal || model.kind !== kind) { model = setupModel({ kind, ordinal, language: app.language, unit, change }); ui.setups.set(key, model); }
  model.language = app.language; model.change = change;
  const preferred = ui.change.get(unit?.id)?.providerId;
  if (preferred && !model.preferredApplied) { model.providerId = preferred; model.modelId = null; model.preferredApplied = true; }
  const overseerText = roleDescription(app.language, ui.templates?.find(item => item.id === 'overseer') ?? null);
  fillSetup(model, { items: app.startAgents?.items ?? [], clients: app.startAgents?.connectedClients ?? [], templates: ui.templates, clusters: projectsWithFolder(app),
    defaultRunsIn: app.startAgents?.defaultRunsIn ?? null, keys: app.startKeys ?? null, previous, overseerText, unit });
  return model;
}

function setupActions(app, host, key, model, start) {
  const repaint = () => host.render();
  return {
    onToggle: field => { model.open = model.open === field ? null : field; model.query = ''; repaint(); },
    onChoose: (field, value) => {
      if (field === 'provider') { model.providerId = value; model.modelId = null; model.othersOpen = false; }
      else if (field === 'model') model.modelId = value;
      else if (field === 'effort') model.effort = value;
      else if (field === 'role') { model.presetId = value; model.instructionsEdited = false; }
      model.open = null; model.query = ''; model.failed = null; model.retained = null; repaint();
      host.focus?.(`[data-setup-field="${field}"]`);
    },
    onSearch: value => { model.query = value; repaint(); host.focus?.(`[data-setup-search="${model.open}"]`, value.length); },
    onOthers: open => { model.othersOpen = open; repaint(); },
    onInstructions: value => { model.instructions = value; model.instructionsEdited = true; model.failed = null; },
    onSignIn: client => signIn(app, host, client),
    onSignInCancel: client => { state(app).signingIn.delete(client); model.signingIn = null; repaint(); },
    onAddProvider: () => host.openSettings('agents'),
    // Folders (board 4-02): the computer's folder picker adds a path; the first is the main one. A card of a conversation that has
    // started keeps them for the next start (PATCH /units/:unitId/folders), a new conversation sends them with it (POST /conversations).
    onAddFolder: () => addFolder(app, host, model),
    // Kept as it was: the card no longer draws Works in, and gui-notices.test.mjs:324 still reads this line of the source.
    onLinkFolder: () => linkFolder(app, host, model),
    onRemoveFolder: (path, { project = false } = {}) => {
      if (project) model.worksId = 'none'; else { model.folders = (model.folders ?? []).filter(item => item !== path); model.foldersChanged = true; }
      model.failed = null; repaint();
    },
    onCancel: () => { state(app).setups.delete(key); state(app).change.delete(model.unitId); repaint(); },
    onStart: () => start(),
  };
}

// The folder picker of this computer, then the link: the folder chosen is linked to this M1ND and becomes where this session
// works. Without a picker (a browser with no desktop bridge) Settings, Projects links one by its path, as before.
export async function linkChosenFolder({ pick, link, choose, fallback }) {
  if (typeof pick !== 'function') { fallback?.(); return { state: 'fallback' }; }
  const folder = await pick();
  if (!folder) return { state: 'cancelled' };
  const cluster = await link(folder);
  choose(cluster);
  return { state: 'linked', cluster };
}

async function linkFolder(app, host, model) {
  model.open = null; model.failed = null; model.linking = true; host.render();
  try {
    const result = await linkChosenFolder({ pick: host.pickFolder, link: folder => host.linkFolder(folder), fallback: () => host.openSettings('projects'),
      choose: cluster => { if (cluster?.id) model.worksId = cluster.id; } });
    if (result.state === 'linked') await host.refreshChoices?.();
  } catch (error) { model.failed = host.errorText(error); }
  model.linking = false;
  if (!app.disposed) host.render();
}

async function addFolder(app, host, model) {
  model.open = null; model.failed = null; model.linking = true; host.render();
  try {
    const pick = host.pickFolder;
    // Without a picker (a browser with no desktop bridge) Settings, Projects links a folder by its path, as before.
    if (typeof pick !== 'function') host.openSettings('projects');
    else {
      const folder = await pick();
      if (typeof folder === 'string' && folder && !(model.folders ?? []).includes(folder)) { model.folders = [...(model.folders ?? []), folder]; model.foldersChanged = true; }
    }
  } catch (error) { model.failed = host.errorText(error); }
  model.linking = false;
  if (!app.disposed) host.render();
}

// POST /conversations with the folders of the card (R7). start-api.mjs keeps a list of the keys it sends and does not know folders, so
// the call is made here through createOperation and request, the same way.
export async function createConversation(api, input, retained = null) {
  const body = {};
  for (const key of ['templateId', 'templateRevision', 'repositoryId', 'agentChoice', 'expectedRepositoryRevision', 'leadId', 'position', 'expectedLayoutRevision', 'instructions', 'folders']) {
    if (Object.hasOwn(input, key) && input[key] !== undefined && !(key === 'instructions' && input[key] === null) && !(key === 'folders' && !input[key]?.length)) body[key] = input[key];
  }
  const operation = retained ?? createOperation({ method: 'POST', path: '/conversations', body });
  try { return { ...await request(api, operation.method, operation.path, { operation }), operation }; }
  catch (error) { if (error && typeof error === 'object' && error.operation == null) error.operation = operation; throw error; }
}

async function signIn(app, host, client) {
  const ui = state(app);
  ui.signingIn.add(client);
  for (const model of ui.setups.values()) model.signingIn = client;
  host.render();
  try { await perform(app.api, { method: 'POST', path: '/settings/accounts/sign-in', body: { client } }); }
  catch (error) { ui.signingIn.delete(client); for (const model of ui.setups.values()) model.signingIn = null; host.note(error); }
  // The provider reports its sign-in once the person finishes it in the window that opened; the list is read again then.
  app.startAgents = null; ensureData(app, host, true);
}

const sameChoice = (left, right) => JSON.stringify([left?.client, left?.model, left?.effort ?? null, left?.mode ?? null, left?.account ?? null]) === JSON.stringify([right?.client, right?.model, right?.effort ?? null, right?.mode ?? null, right?.account ?? null]);

// Start: a draft becomes a conversation, then its first session starts; an agent that has one changes who answers when asked, the
// session it had stops, and the next one starts. A first message goes into the conversation before the session reads it.
async function startFrom(app, host, key, { unit = null, message = null } = {}) {
  const ui = state(app), model = ui.setups.get(key), choice = model ? setupChoice(model) : null;
  if (!model || !choice || model.busy) return;
  model.busy = true; model.failed = null; host.render();
  try {
    let target = unit;
    if (key === 'draft') {
      const preset = choice.preset, cluster = choice.place?.cluster ?? null, template = ui.templates?.find(item => item.id === preset.templateId);
      const created = model.created ?? await createConversation(app.api, { templateId: preset.templateId, templateRevision: preset.revision, repositoryId: cluster?.link?.projectId ?? null,
        agentChoice: choice.runsIn, folders: choice.folders, ...(cluster ? { expectedRepositoryRevision: cluster.revision } : {}),
        instructions: model.instructionsEdited && choice.instructions !== (template?.description ?? null) && choice.instructions !== roleDescription(app.language, template) ? choice.instructions : null }, model.retained);
      model.created = created; model.retained = null;
      target = (await openCreatedConversation(app.api, created.data)).unit;
      app.draftConversation = false;
      await host.selectCreated(created.data);
    } else {
      // The folders of the card go first (R7): the unit it answers with carries the revision the next change needs.
      if (model.kind !== 'overseer' && model.foldersChanged) {
        target = (await patchFolders(app.api, unit, { machine: unit.machine ?? host.machine(), folders: choice.folders })).data ?? unit;
        model.foldersChanged = false;
      }
      const changed = !sameChoice(unit.runsIn, choice.runsIn) || model.kind !== 'overseer' && (choice.instructions ?? null) !== (unit.instructions ?? null) && model.instructionsEdited;
      if (changed) target = (await startApi.setRunsIn(app.api, unit.id, { machine: unit.machine ?? host.machine(), runsIn: choice.runsIn, useAsDefault: false, expectedRevision: target.revision ?? unit.revision,
        ...(model.kind === 'overseer' || !model.instructionsEdited ? {} : { instructions: choice.instructions }) })).data;
      const open = sessionRuns(app, unit.id).filter(run => run.state !== 'stopped');
      for (const run of open) await stopSession(app.api, run.id);
    }
    // A message starts the session by itself: the service starts the agent on it. Without one, this is the start.
    if (message) await host.post(message);
    else await startSession(app.api, target, null, null, null, { runMode: 'chat' });
    ui.setups.delete(key); ui.change.delete(target.id);
    model.busy = false;
    await host.refresh?.(target.id);
  } catch (error) {
    model.busy = false;
    // An answer that never came is sent again with the same request, so nothing is created twice; changed data is read again first.
    const stale = isStaleConversation(error);
    model.retained = !stale && error?.operation && (!error.status || error.status >= 500) ? error.operation : null;
    model.failed = key === 'draft' ? startText(app.language, conversationErrorKey(error)) : host.errorText(error);
    if (stale) await host.refreshChoices?.();
  }
  if (!app.disposed) host.render();
}

export function patchFolders(api, unit, { machine, folders }) {
  return perform(api, { method: 'PATCH', path: '/units/:unitId/folders', params: { unitId: unit.id }, body: { machine, folders, expectedRevision: unit.revision } });
}

// A conversation whose next session is being set up: its first message starts that session.
// Only where the setup is on screen and ready: otherwise the message goes out as any other and waits for the agent.
export function pendingSetup(app, unit) {
  const ui = state(app), model = unit ? ui.setups.get(`unit:${unit.id}`) : null;
  return Boolean(unit && app.mode === 'map' && model && setupReady(model) && !model.busy && (ui.change.has(unit.id) || liveOf(app, unit)?.kind === 'new'));
}
export const startUnitSession = (app, host, unit, message) => startFrom(app, host, `unit:${unit.id}`, { unit, message });

// ---- the agent's conversation: what goes into the transcript and the state line above the message box
export function appendSessions(app, host, { unit, transcript, messages = [], appendMessage, overseer = false }) {
  const ui = state(app), language = app.language;
  const runs = sessionRuns(app, unit.id), sessions = groupSessions(runs, unit), live = liveOf(app, unit);
  const turns = loadTurns(app, host, runs);
  // The pages the agent served, tied to the run that served each (board 10-2): their links are gone once the run has ended.
  const pages = servedPages({ messages, runs, unitId: unit.id });
  const timeline = sessionTimeline({ messages, sessions, turns, joins: app.copiesState?.items.get(unit.id)?.joins ?? [], pages: pages.lines });
  const clients = app.startAgents?.connectedClients ?? [], clusters = [...app.store.indexes.groups.values()];
  const latest = sessions.at(-1) ?? null;
  const now = app.api.now?.() ?? Date.now();
  const days = new Set(messages.map(message => dayKey(message.timestamp || message.date)).filter(Boolean));
  let lastDay = null;
  const dayLine = value => {
    const key = dayKey(value);
    if (days.size > 1 && key && key !== lastDay) transcript.append(renderDayLine(document(app), dayLabel(language, value, now)));
    if (key) lastDay = key;
  };
  // What runs now stands under the messages, except a message sent while it runs, which is queued and stands under it (board 4-03j).
  const elsewhere = runsElsewhere(app, unit, host.machine?.() ?? '');
  let liveShown = false;
  const showLive = () => {
    if (liveShown) return;
    liveShown = true;
    if (live?.kind !== 'working' || elsewhere && machineAway(app.store.view?.machines ?? [], elsewhere)) return;
    // Starting says itself in the state line (4-03b); answering is the agent's bubble with its dots (4-03c); the rest is the folded line.
    if (live.phase === 'starting') return;
    if (live.phase === 'answering' && !live.quiet) transcript.append(renderAnswering(document(app), language, sessionUnitName(unit)));
    else transcript.append(renderLiveFold(document(app), language, { elapsed: at(live.at) === null || live.quiet ? null : now - at(live.at), step: live.phase === 'running' && !live.quiet ? live.step ?? null : null, steps: live.steps ?? 0 }));
  };
  for (const entry of timeline) {
    if (entry.type === 'message') {
      if (queuedBehindTurn(entry.message, live)) showLive();
      dayLine(entry.message.timestamp || entry.message.date); appendMessage(entry.message);
      if (pages.gone.has(entry.message.id)) markGone(transcript.querySelector?.(`[data-message="${entry.message.id}"]`), chatText(language, 'pageGone'), pages.ports.get(entry.message.id));
    } else if (entry.type === 'page') {
      // Resume is offered where the run is the agent's latest and the agent is stopped; an earlier run was resumed or replaced.
      const newest = [...runs].sort((left, right) => String(left.registeredAt ?? '').localeCompare(String(right.registeredAt ?? ''))).at(-1);
      const resumable = entry.page.run.id === newest?.id && live?.kind === 'stopped';
      transcript.append(renderPageLine(document(app), language, { onResume: resumable ? () => stateAction(app, host, unit, live, { id: 'resume' }) : null }));
    }
    else if (entry.type === 'join') transcript.append(renderJoinLine(document(app), entry.join, { language }));
    else if (entry.type === 'ended') transcript.append(renderEnded(document(app), entry.session, language));
    else if (entry.type === 'fresh') { if (entry.at) dayLine(entry.at); transcript.append(renderFresh(document(app), entry.session, language, entry.note, { machine: entry.machine })); }
    else if (entry.type === 'session') {
      if (entry.session.ordinal > 1) dayLine(entry.session.startedAt);
      const key = `summary:${unit.id}:${entry.session.ordinal}`, open = ui.open.has(key);
      transcript.append(renderSessionSummary(document(app), entry.session, { language, open, latest: entry.session === latest, overseer, here: host.machine?.() ?? '',
        words: setupWords(entry.session.setup, { language, clients, clusters, roleName: unit.roleName }),
        onToggle: value => { if (value) ui.open.add(key); else ui.open.delete(key); host.render(); },
        onChange: () => { ui.change.set(unit.id, {}); ui.open.delete(key); host.render(); } }));
    } else if (entry.type === 'brief') {
      const task = app.store.indexes.tasks.get(entry.session.taskId);
      if (!task) continue;
      const key = `brief:${unit.id}:${entry.session.ordinal}`;
      const from = host.unitName(task.fromId) || task.from || '';
      transcript.append(renderBrief(document(app), task, { language, from, at: task.date || entry.session.startedAt, open: ui.open.has(key),
        onToggle: value => { if (value) ui.open.add(key); else ui.open.delete(key); host.render(); } }));
    } else if (entry.type === 'turn') {
      const key = `turn:${entry.turn.id}`;
      transcript.append(renderTurnFold(document(app), entry.turn, { language, open: ui.open.has(key), onFullLog: () => host.openWork(unit),
        onToggle: value => { if (value) ui.open.add(key); else ui.open.delete(key); host.render(); } }));
    }
  }
  // A session whose computer stopped answering shows no live process: what it does there is not known here (B21e).
  showLive();
  // A conversation whose agent never started, or whose person asked to change who answers, ends in the setup of its next session.
  const changing = ui.change.has(unit.id);
  if (live?.kind === 'new' && !sessions.length || changing) {
    const previous = changing ? unit.runsIn : null;
    // The session that ended says so on its own line before the setup of the next one.
    if (changing && latest?.endedAt) transcript.append(renderEnded(document(app), latest, language));
    const ordinal = (latest?.ordinal ?? 0) + 1, key = `unit:${unit.id}`;
    const model = setupFor(app, host, key, { kind: overseer ? 'overseer' : 'agent', unit, ordinal, change: changing, previous });
    transcript.append(renderSetupBlock(document(app), model, setupActions(app, host, key, model, () => startFrom(app, host, key, { unit })),
      { names: setupNames(app, model) }));
  }
  // While the next session is being set up, its setup is what the conversation waits on; the state line steps aside.
  // While the page line is the last line of a stopped agent's conversation, Resume is the one under it (board 10-2) and the stopped line above the field steps aside.
  const pageIsLast = pageLineIsLast({ timeline, runs, live });
  return changing || pageIsLast ? null : stateLine(app, host, unit, live);
}

function setupNames(app, model) {
  const language = app.language, previousModels = app.startAgents?.connectedClients?.find(item => item.id === model.previous?.client)?.models ?? [];
  return { provider: id => providerName(language)(id), model: id => previousModels.find(item => item.id === id)?.title ?? id,
    effort: id => id === 'auto' ? sessionText(language, 'auto') : id };
}

// Where the session runs (B21e): on another computer of this M1ND it is named; when that computer stopped answering, the session
// waits for it as a state line whose one action continues here.
export function runsElsewhere(app, unit, here) {
  const machine = unit?.machine ?? null;
  return machine && here && machine !== here ? machine : null;
}

function stateLine(app, host, unit, live) {
  const here = host.machine?.() ?? '', elsewhere = runsElsewhere(app, unit, here);
  const away = elsewhere ? machineAway(app.store.view?.machines ?? [], elsewhere) : null;
  if (away && live && !['stopped', 'failed', 'new'].includes(live.kind)) {
    return renderStateLine(document(app), awayLine(app.language, { machine: elsewhere, since: away.since, here }), action => stateAction(app, host, unit, live, action));
  }
  // The agent's message waits for the agent writing in its folder (8-1, copies-view.mjs): the line names it and "Stop waiting" lets it go on.
  if (live?.kind === 'waiting-on') return renderWriterWait(document(app), live, { language: app.language, onStop: async () => {
    try { await perform(app.api, { method: 'POST', path: '/units/:unitId/stop-waiting', params: { unitId: unit.id }, body: {} }); await host.refresh?.(unit.id); } catch { /* the line stays until the service says otherwise */ }
    host.render();
  } });
  if (!live || !LIVE_LINE.has(live.kind)) return null;
  // Findings a protocol check kept (9-2b) are the check's own card, not a state line of the conversation.
  if (live.kind === 'waiting' && live.detail === 'findings') return null;
  // A running turn has no bubble on the desktop (4-14b): Stop is the field's Send button. The phone has no such field and keeps the line.
  if (live.kind === 'working' && !live.quiet && app.layout !== 'phone' && live.phase !== 'starting') return null;
  const ui = state(app), language = app.language;
  const alternative = live.kind === 'limit' ? (app.startAgents?.connectedClients ?? []).filter(client => client.connected && client.id !== live.client && client.id !== 'lyra')
    .map(client => ({ id: client.id, title: clientLabel(client.id, language) }))[0] ?? null : null;
  const line = stateLineModel(live, { language, providerName: providerName(language), now: app.api.now?.() ?? Date.now(), alternative, machine: elsewhere,
    signingIn: ui.signingIn.has(live.client), waitingReset: Boolean(live.waitUntil) || ui.waits.has(unit.id), phone: app.layout === 'phone' });
  const key = line ? bubbleKey(unit, live, line) : null;
  if (line?.closable && (ui.dismissed ??= new Set()).has(key)) return null;
  return renderStateLine(document(app), line, action => stateAction(app, host, unit, live, action), { language, onClose: () => { (ui.dismissed ??= new Set()).add(key); host.render(); } });
}

async function stateAction(app, host, unit, live, action) {
  const ui = state(app);
  try {
    if (action.id === 'stop') { const run = sessionRuns(app, unit.id).find(item => item.state !== 'stopped'); if (run) await stopSession(app.api, run.id); }
    else if (action.id === 'stop-start') { if (live.requestId) await cancelSessionRequest(app.api, live.requestId); }
    else if (action.id === 'keep-waiting') {
      await perform(app.api, { method: 'POST', path: '/sessions/:sessionId/keep-waiting', params: { sessionId: live.sessionId }, body: {} });
      await host.refresh?.(unit.id); host.render(); return;
    } else if (action.id === 'go-to-ask') {
      const card = app.root.querySelector('[data-conversation-panel] .ask-card:not([hidden]), [data-conversation-panel] .ask-stack, [data-conversation-panel] .o-perm');
      card?.scrollIntoView?.({ block: 'center' }); card?.querySelector?.('button')?.focus?.();
      return;
    } else if (action.id === 'open-settings') return host.openSettings('agents');
    else if (action.id === 'resume' || action.id === 'retry') await startSession(app.api, unit, null, null, null, { runMode: 'chat' });
    else if (action.id === 'continue-here') {
      // A new session of the same agent starts on this computer; the one on the computer that does not answer stays as it was.
      const here = host.machine?.();
      const moved = (await startApi.setRunsIn(app.api, unit.id, { machine: here, runsIn: unit.runsIn, useAsDefault: false, expectedRevision: unit.revision })).data ?? unit;
      await startSession(app.api, moved, null, null, null, { runMode: 'chat' });
    }
    else if (action.id === 'sign-in') return signIn(app, host, live.client);
    else if (action.id === 'sign-in-cancel') { ui.signingIn.delete(live.client); host.render(); return; }
    else if (action.id === 'wait') {
      // The service keeps the wait (B21c): the session goes on by itself at the reset hour, even with the app closed.
      ui.waits.set(unit.id, true); host.render();
      try { await perform(app.api, { method: 'POST', path: '/units/:unitId/limit-wait', params: { unitId: unit.id }, body: { resetAt: live.resetAt } }); }
      catch (error) { ui.waits.delete(unit.id); throw error; }
      await host.refresh?.(unit.id); host.render(); return;
    } else if (action.id === 'go-on') {
      ui.change.set(unit.id, { providerId: action.value }); state(app).setups.delete(`unit:${unit.id}`); host.render();
      // Going on with another provider ends the wait the service kept.
      if (live.waitUntil || ui.waits.has(unit.id)) { ui.waits.delete(unit.id); perform(app.api, { method: 'DELETE', path: '/units/:unitId/limit-wait', params: { unitId: unit.id }, body: {} }).catch(() => {}); }
      return;
    }
    await host.refresh?.(unit.id);
  } catch (error) { host.note(error); }
  if (!app.disposed) host.render();
}

// The folded process of each turn is read once per run and again while the run is live.
function loadTurns(app, host, runs) {
  const ui = state(app), now = Date.now(), items = [];
  for (const run of runs) {
    const known = ui.turns.get(run.id);
    if (known) items.push(...known.items);
    const stale = !known || run.state !== 'stopped' && now - known.at > 5000;
    if (!stale || known?.loading || app.layout === 'phone' || run.machine && app.store.view?.mind?.machine && run.machine !== app.store.view.mind.machine) continue;
    const record = known ?? { items: [], at: 0 }; record.loading = true; ui.turns.set(run.id, record);
    request(app.api, 'GET', '/sessions/:sessionId/turns', { params: { sessionId: run.id }, query: { limit: 100 } })
      .then(result => { record.items = (result.data.items ?? []).map(item => ({ ...item, sessionId: run.id })); })
      .catch(() => {}).finally(() => { record.loading = false; record.at = Date.now(); if (!app.disposed && record.items.length) host.render(); });
  }
  return items;
}

const document = app => app.root.ownerDocument;

// ---- a new conversation: the chat opens at once with the setup of its first session
function header(app, { role, name, sub }) {
  const doc = document(app);
  return element(doc, 'header', { class: 'o-ch', 'data-conversation-header': role === 'overseer' ? 'overseer-new' : 'draft' },
    element(doc, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(doc, role === 'overseer' ? 'crown' : 'executor')),
    element(doc, 'div', { class: 'o-rt' }, element(doc, 'h2', { class: 'o-cn', text: name }), element(doc, 'p', { class: 'o-cs', text: sub })));
}

function firstComposer(app, host, key, placeholder) {
  const doc = document(app), ui = state(app);
  const input = element(doc, 'input', { class: 'composer', 'data-first-message': key, 'aria-label': placeholder, placeholder });
  input.value = ui.drafts?.get(key) ?? '';
  input.addEventListener('input', () => { (ui.drafts ??= new Map()).set(key, input.value); });
  // The message stays in the box until the setup can start the session.
  const send = () => { const body = input.value.trim(), model = ui.setups.get(key); if (!body || !model || !setupReady(model) || model.busy) return; ui.drafts?.delete(key); return startFrom(app, host, key, { message: body }); };
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault?.(); send(); } });
  return element(doc, 'label', { class: 'field composer-field' }, element(doc, 'span', { class: 'field-label visually-hidden', text: placeholder }),
    element(doc, 'div', { class: 'composer-row' }, input, element(doc, 'button', { type: 'button', class: 'composer-send', 'data-action': 'send-first', 'aria-label': placeholder, onclick: send }, icon(doc, 'send'))));
}

export function draftConversation(app, host) {
  const doc = document(app), language = app.language;
  const model = setupFor(app, host, 'draft', { kind: 'agent', ordinal: 1, unit: app.draftCluster ? { clusterId: app.draftCluster } : null });
  const panel = element(doc, 'section', { class: 'chat-panel agent-conversation ss-draft', 'data-draft-conversation': 'true' });
  const transcript = element(doc, 'div', { class: 'transcript ss-top', 'data-transcript': 'draft' },
    renderSetupBlock(doc, model, setupActions(app, host, 'draft', model, () => startFrom(app, host, 'draft'))));
  panel.append(transcript, firstComposer(app, host, 'draft', sessionText(language, 'firstMessage')));
  return [header(app, { role: 'agent', name: startText(language, 'draftTitle'), sub: sessionText(language, 'notStarted') }), panel];
}

// The words a row and a card show for a lasting state, and the mark kind.
export function liveRow(app, unit) {
  const live = liveOf(app, unit);
  return { live, text: liveRowText(live, app.language, providerName(app.language)) };
}

export function placeSessionLists(app) {
  const panel = app.root.querySelector('[data-conversation-panel]') ?? app.root.querySelector('.chat-panel');
  if (!panel) return;
  // The plan sheet spans the chat and the canvas, from the top of the chat column, as wide as the frame allows.
  const sheet = app.root.querySelector('.ss-sheet'), canvas = app.root.querySelector('[data-canvas-panel]');
  if (sheet && panel.getBoundingClientRect) {
    const chat = panel.getBoundingClientRect(), right = canvas?.getBoundingClientRect?.().right ?? chat.right;
    Object.assign(sheet.style, { left: `${chat.left}px`, top: `${chat.top + 12}px`, width: `${Math.max(320, Math.min(820, right - chat.left - 12))}px`, maxHeight: `${Math.max(240, chat.bottom - chat.top - 24)}px` });
    sheet.setAttribute('data-placed', 'true');
    if (!sheet.contains(app.root.ownerDocument.activeElement)) sheet.querySelector('input, button')?.focus?.();
  }
  placeSetupList(panel);
  // A state line whose title would wrap beside its actions puts the actions on a row of their own.
  for (const line of panel.querySelectorAll?.('.ss-state') ?? []) {
    const title = line.querySelector('.ss-st');
    if (String(line.className).includes(' two') || typeof title?.getBoundingClientRect !== 'function') continue;
    const height = parseFloat(line.ownerDocument.defaultView?.getComputedStyle?.(title)?.lineHeight) || 18;
    if (title && title.getBoundingClientRect().height > height * 1.5) line.className += ' two';
  }
  const transcript = panel.querySelector('.transcript');
  if (transcript?.dataset && panel.querySelector('.ss-pop') && !transcript.dataset.placing) {
    transcript.dataset.placing = 'true';
    transcript.addEventListener('scroll', () => placeSetupList(panel));
  }
}

export const sessionUnitName = unit => unit ? unitDisplayName(unit) : '';
