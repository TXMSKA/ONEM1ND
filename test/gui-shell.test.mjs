import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { gzipSync } from 'node:zlib';
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { createApi, createOperation, dispose as disposeApi, request, retryOperation } from "../gui/app/api.mjs";
import { answerApproval, changeTaskStatus, createGroup, createUnit, removeUnit, setUnitAlias, startSession, undoTask } from "../gui/app/actions.mjs";
import { createThread, markMailboxRead, openDirectChat, postMessage } from "../gui/app/chats.mjs";
import { dispose as disposeEmbed, handleParentMessage, publishDirty, publishReady, startEmbedChannel } from "../gui/app/embed.mjs";
import { DICTIONARIES, cardinal, dictionaryKeys, formatClock, formatRecent, formatShortDate, formatShortTime, formatWhen, limitsUsage, text } from "../gui/app/i18n.mjs";
import { encodeHomeQr } from "../gui/app/qr.mjs";
import { canPerform, logout, renderPhone } from "../gui/app/phone.mjs";
import { applyIssueChange, applyServiceBeat, applySyncSnapshot, armExpiry, clearGrant, limitsLabel, noteHomeChange, renderSettings, saveSettings, updateExpiry } from "../gui/app/settings.mjs";
import { activateUnit, buildHierarchy, flattenVisibleHierarchy, revealGroup, toggleGroup } from "../gui/app/hierarchy.mjs";
import { collectPages, createPagedList, loadAll, moveFocus, reloadList, renderWindow, setQuery } from "../gui/app/lists.mjs";
import { flushLayout, graphBounds, queueLayoutPatch, wheelZoom } from "../gui/app/map.mjs";
import { clusterCamera } from "../gui/app/cluster-geometry.mjs";
import { composeCore } from "../engine/service/service.mjs";
import { stopService } from "../engine/service/service.mjs";
import { close as closeStream } from '../gui/app/stream.mjs';
import { checkoutFacts, renderApproval, renderSession, renderUnit, startsFresh } from "../gui/app/inspector.mjs";
import { dispose, knownLanguage, mapButton, mount, navigate, onboardingVisible, presentation, renderBar, renderShell, settleOnboarding, shellLayout } from "../gui/app/main.mjs";
import { applyReset, createStore, loadSnapshot, startCollection, writeCollection } from "../gui/app/state.mjs";
import { ApiError } from "../gui/app/api.mjs";
import { FIXTURE_HOME_KEY, FIXTURE_PHONE_CODE, deterministicUuid } from "./gui-data.mjs";
import { createGuiFixture } from "./gui-fixture.mjs";
import { closeGuiHost, createFolderReopen, startGui } from "../gui/index.mjs";
import { dispose as disposeCoreFixture, makeCoreFixture } from "./core-fixture.mjs";
import { assertVisibleCopy } from "./spanish-register.test.mjs";
import * as startApi from '../gui/app/start-api.mjs';
import { createNativeAdapter } from '../engine/service/adapters.mjs';
import { makePlanFixture } from './service-plans.test.mjs';
import { createPlan, startPlan } from '../engine/service/plans.mjs';
import { createText } from '../engine/service/editors.mjs';
import { callPlanTool, drainRunLaunches, readRun } from '../engine/service/runs.mjs';
import { checkRuns } from '../engine/service/run-supervision.mjs';
import { createHttpServer } from '../engine/service/http.mjs';
import { createEventBus } from '../engine/service/events.mjs';
import { createCredentialStore } from '../engine/service/security.mjs';
import { openLedger } from '../engine/sync/limits.mjs';
import { createChat, postChat } from '../engine/service/chats.mjs';
import { createContext, readContext } from '../engine/service/context.mjs';
import { registerNative } from '../engine/service/adapters.mjs';
import { refreshPlan } from '../gui/app/plan-controller.mjs';
import { element, restoreRunning } from '../gui/app/components.mjs';
import { initialRunsIn, runsInLabel } from '../gui/app/clusters.mjs';
import { AGENT_ROLES } from '../gui/app/start-copy.mjs';
import { displayName, hierarchyIcon, unitDisplayName } from '../gui/app/hierarchy.mjs';
import { renderContext } from '../gui/app/session-work.mjs';
import { conversationRows, renderConversationList } from '../gui/app/conversation-list.mjs';

// Board change (P5): the Map draws an agent only inside a project. A fixture whose canvas must show agents holds them in one project.
const PROJECT_AGENTS = ['project:shop:executor-shop', 'env:web:overlord-web', 'project:blog:executor-shop', 'root:adjutant', 'root:executive', 'root:genesis', 'root:incubator', 'root:captain', 'root:tester', 'root:plain'];
const withProject = (extra = {}) => ({ ...extra, seed: async context => {
  const dir = join(context.tree.user, 'gui', 'groups');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'plants.json'), JSON.stringify({ format: 'hivem1nd-cluster-v1', id: 'plants', chatId: 'plants', title: 'Plants', members: PROJECT_AGENTS, createdAt: '2026-11-01T09:00:00.000Z', deleted: false, parentId: null, link: { kind: 'folder', path: 'C:\plants' } }));
  await extra.seed?.(context);
} });

test('R057 bar modes, waiting copy, destinations and shared buttons match the final controls', () => {
  const { document, root } = createTestDocument(1440);
  const app = { root, layout: 'desktop', mode: 'map', waitingOpen: false, inspectorOpen: true,
    bootReading: true, bootFailed: false, store: { capabilities: [] } };
  const bar = renderBar(app, (key, values) => text('en', key, values), { waiting: 0 });
  const action = name => bar.querySelector(`[data-action="${name}"]`);
  const modes = ['mode-map', 'mode-blueprint', 'mode-document'].map(actionName => action(actionName));
  assert.deepEqual(modes.map(button => button.getAttribute('data-action')), ['mode-map', 'mode-blueprint', 'mode-document']);
  assert.deepEqual(modes.map(button => button.children.at(-1).textContent), ['Map', 'Blueprint', 'Void']);
  assert.equal(action('waiting'), null);
  assert.ok(action('open-phone'));
  // On the Map the bar holds the modes, the waiting count when something waits, the phone and the menu: no bell, no Settings.
  // Waiting, Activity and Settings are menu entries (B21c, board frame 13.21, adds the count).
  assert.ok(action('bar-more'));
  for (const gone of ['open-notifications', 'open-settings']) assert.equal(action(gone), null);
  const mapWithWaiting = renderBar({ ...app, root: createTestDocument(1440).root, language: 'es' }, (key, values) => text('es', key, values), { waiting: 2 });
  assert.ok(mapWithWaiting.querySelector('[data-action="waiting"]'));
  // The Map has no inspector container: its details are the open conversation's Details tab. Other modes keep the toggle.
  assert.equal(action('toggle-inspector'), null);
  // Board change (P1): the bar is the same in Map, Blueprint and Void, so Blueprint has no inspector button either.
  const blueprintBar = renderBar({ ...app, mode: 'blueprint', root: createTestDocument(1440).root }, (key, values) => text('en', key, values), { waiting: 0 });
  assert.equal(blueprintBar.querySelector('[data-action="toggle-inspector"]'), null);
  assert.equal(text('en', 'voidMode'), 'Void');
  assert.equal(text('en', 'waitingOnYouOther', { count: 2 }), 'Pending 2');
  assert.equal(text('es', 'waitingOnYouOther', { count: 2 }), 'Pendientes 2');

  // Board change (P1): the other modes have no bell either; Activity is the menu's entry, as on the Map.
  assert.equal(blueprintBar.querySelector('[data-action="open-notifications"]'), null);
  const withWaiting = renderBar({ ...app, mode: 'blueprint', root: createTestDocument(1440).root, language: 'es' }, (key, values) => text('es', key, values), { waiting: 2 });
  assert.equal(withWaiting.querySelector('[data-action="waiting"]').children.at(-1).textContent, 'Pendientes 2');
  const button = mapButton(app, 'edit', 'Edit', () => {});
  const primary = mapButton(app, 'create', 'Create', () => {}, { class: 'btn primary' });
  const sharedButton = element(document, 'button', { class: 'btn', text: 'Secondary action' });
  assert.equal(button.className, 'btn secondary');
  assert.equal(primary.className, 'btn primary');
  assert.equal(sharedButton.className, 'btn secondary');
});
import { createSettingsOwner } from '../engine/service/settings.mjs';

const PHONE = ["read", "chat.post", "master.read", "approval.answer", "task.accept", "task.send-back"];
const DESKTOP = ["read", "chat.post", "chat.manage", "mailbox.read", "approval.answer", "grant.revoke", "task.status", "task.undo", "unit.create", "unit.connect", "session.start", "session.stop", "layout.write", "settings.write", "home.manage", "editor.read", "editor.write", "comment.write", "proposal.answer", "asset.write", "watch", "viewer.write"];

test("native Blueprint and Void modes show the real app stage, localized connection guidance and bridge stream events", async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const updates = [], events = [], paths = [];
  let status;
  const host = { embeddedUpdate: value => updates.push(value), embeddedEvent: value => events.push(value),
    onEmbeddedStatus(listener) { status = listener; return () => { status = null; }; } };
  const desktop = await bootWithFetch(fixture.desktopUrl, 1440, (url, init) => { paths.push(new URL(url).pathname); return fetch(url, init); }, { hivem1nd: host });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.layout === "desktop", "The native shell did not open.");
  for (const [mode, name] of [["blueprint", "blueprint"], ["document", "void"]]) {
    navigate(desktop.app, mode);
    assert.equal(desktop.root.querySelector("[data-embedded-stage]").getAttribute("data-embedded-stage"), name);
    assert.equal(updates.at(-1).app, name);
    assert.equal(desktop.root.querySelector("[data-editor-column]"), null);
    assert.equal(desktop.root.querySelector("[data-action='toggle-comments']"), null);
    status({ app: name, state: "unavailable" });
    assert.match(desktop.root.querySelector(".embedded-message").querySelector("p").textContent, /Connect to the internet/);
    desktop.app.language = "es"; renderShell(desktop.app);
    assert.match(desktop.root.querySelector(".embedded-message").querySelector("p").textContent, /Conectarse a internet/);
    const before = updates.length; click(desktop.root.querySelector("[data-action='retry-embedded-app']"));
    assert.equal(updates.length, before + 1);
    status({ app: name, state: "ready" });
    assert.equal(desktop.root.querySelector("[data-embedded-state]").getAttribute("data-embedded-state"), "ready");
    desktop.app.language = "en";
  }
  const data = { app: "void", name: "void.files.changed", params: [{ path: "notes.md", kind: "changed", by: "executor" }] };
  await fixture.control.emit("app.bridge", data);
  await waitFor(() => events.length > 0, "The native bridge did not receive the stream event.");
  assert.deepEqual(events.at(-1).envelope.data, data);
  assert.equal(paths.some(path => /\/(?:blueprint\/boards|void\/texts|editors)(?:\/|$)/.test(path)), false);
  navigate(desktop.app, "map"); assert.equal(updates.at(-1).app, null);
});

test('ephemeral app stream events reach the host at the snapshot cursor and while snapshot reads pause', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  let controller, snapshotCursor;
  const forwarded = [], encoder = new TextEncoder();
  const ready = () => {
    if (controller && snapshotCursor) controller.enqueue(encoder.encode(sseFrame('stream.ready', snapshotCursor, { cursor: snapshotCursor, capabilities: DESKTOP })));
  };
  const desktop = await bootWithFetch(fixture.desktopUrl, 1440, async (url, init) => {
    if (new URL(url).pathname === '/api/v1/events') return new Response(new ReadableStream({ start(value) { controller = value; ready(); } }), { headers: { 'content-type': 'text/event-stream' } });
    const response = await fetch(url, init);
    if (new URL(url).pathname === '/api/v1/view') { snapshotCursor = (await response.clone().json()).meta.eventCursor; ready(); }
    return response;
  }, { hivem1nd: { embeddedUpdate() {}, embeddedEvent: event => forwarded.push(event) } });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.layout === 'desktop', 'The native shell did not open.');
  const cursor = desktop.app.store.cursor, separator = cursor.lastIndexOf(':');
  const bus = createEventBus({ startupId: cursor.slice(0, separator) });
  for (let index = 0; index < Number(cursor.slice(separator + 1)); index++) bus.emit({ name: 'unit.changed' });
  bus.subscribe({ stableId: 'ephemeral-native-stream', audience: 'desktop' }, {}, frame => {
    controller.enqueue(encoder.encode(`id: ${frame.id}\nevent: ${frame.name}\ndata: ${JSON.stringify(frame.data)}\n\n`));
  });
  for (const name of ['void.files.changed', 'agents.changed']) bus.emit({ name: 'app.bridge', data: { app: 'void', name, params: [] } });
  await patient(() => forwarded.length === 2, 'Same-cursor app events were dropped.', 2000);
  desktop.app.store.paused = true;
  bus.emit({ name: 'app.bridge', data: { app: 'void', name: 'void.project', params: null } });
  await patient(() => forwarded.length === 3, 'App events were buffered behind a snapshot.', 2000);
  assert.equal(desktop.app.store.cursor, cursor);
  assert.equal(desktop.app.store.buffer.length, 0);
  assert.deepEqual(forwarded.map(event => event.envelope.data.name), ['void.files.changed', 'agents.changed', 'void.project']);
});

test("disposing an API or shell cancels its pending reconnect timer", async t => {
  for (const close of [disposeApi, api => dispose({ api, root: createTestDocument().root })]) {
    const api = createApi({ location: { origin: "http://127.0.0.1:9", hash: "" } });
    let reconnected = false;
    const timer = setTimeout(() => { reconnected = true; }, 0);
    t.after(() => clearTimeout(timer));
    api.live = { stopped: false, timer, controller: new AbortController() };
    api.controllers.add(api.live.controller);
    close(api);
    await delay(0);
    assert.equal(reconnected, false);
    assert.equal(api.live.stopped, true);
    assert.equal(api.live.controller.signal.aborted, true);
    assert.equal(api.controllers.size, 0);
  }
});

test('the browser launcher restores a stopped singleton without losing a draft or duplicating an uncertain send', async t => {
  const fixture = await makeCoreFixture();
  let host;
  let desktop;
  let holdMessageReads = false;
  let releaseMessageReads;
  const messageReads = new Promise(resolve => { releaseMessageReads = resolve; });
  t.after(async () => { releaseMessageReads(); if (desktop) dispose(desktop.app); await host?.stop(); await closeGuiHost(); await disposeCoreFixture(fixture); });
  await writeFile(fixture.paths.configFile, JSON.stringify({ format: 'hivem1nd-service-config-v1', mindPath: fixture.paths.mind, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    machine: fixture.machine, origin: { kind: 'folder', path: join(fixture.root, 'origin') }, stagingPath: fixture.paths.staging, port: 0 }));
  host = await startGui({ mindPath: fixture.paths.mind, env: fixture.env, home: fixture.home, platform: fixture.platform,
    machine: fixture.machine, aclRunner: fixture.store.aclRunner, confineRoot: fixture.root });
  const api = apiFrom(host.url);
  await createUnit(api, { unit: 'overseer', role: 'overseer', scope: 'root', machine: fixture.machine });
  const chat = (await request(api, 'POST', '/chats', { operation: createOperation({ method: 'POST', path: '/chats', body: { members: ['root:overseer'] } }) })).data;
  const sends = [];
  desktop = await bootWithFetch(host.url, 1440, async (input, init) => {
    const response = await fetch(input, init);
    if (init.method === 'POST' && new URL(input).pathname.endsWith('/messages')) {
      sends.push(init.headers['Idempotency-Key']);
      if (sends.length === 1) { await response.arrayBuffer(); throw new Error('The reply was lost after commit.'); }
      releaseMessageReads();
    }
    if (init.method === 'GET' && new URL(input).pathname.endsWith('/messages') && holdMessageReads) await messageReads;
    return response;
  });
  await waitFor(() => desktop.app.recovery && desktop.app.chatList?.catalog?.length, 'The browser bridge did not load.');
  navigate(desktop.app, 'chats');
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: 'chat' }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-composer]'), 'The chat did not open.');
  await desktop.app.activity.get(`chat-load:${chat.id}`).localWork;
  // This case proves replay; a late authoritative read must not confirm the send before that replay.
  holdMessageReads = true;
  closeStream(desktop.app.api.live);
  typeInput(desktop.root.querySelector('[data-composer]'), 'Send exactly once', 0, 17);
  click(desktop.root.querySelector('[data-action="send"]'));
  await waitFor(() => desktop.app.api.uncertain.has(sends[0]), 'The uncertain operation was not retained.');
  typeInput(desktop.root.querySelector('[data-composer]'), 'Keep this next draft', 3, 8);
  const oldToken = desktop.app.api.token;
  const drafts = desktop.app.store.drafts;
  drafts.set('open-resource', { text: 'Retained resource work' });
  desktop.app.store.selected.resourceId = 'open-resource';
  await stopService(host.service, { force: true });
  desktop.app.store.stream = { state: 'reconnecting' }; renderShell(desktop.app);
  click(desktop.root.querySelector('[data-action="retry-service"]'));
  await waitFor(() => desktop.root.querySelector('[data-service-banner="stopped"]'), 'The owned guard did not confirm the stopped service.');
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Keep this next draft');
  await clickAndWait(desktop.root.querySelector('[data-action="recover-service"]'));
  await waitFor(() => desktop.app.api.token !== oldToken && desktop.app.thread.pendingSends.size === 0, 'Recovery did not reconcile the original operation.');
  assert.equal(sends.length, 2);
  assert.equal(sends[0], sends[1]);
  assert.equal(desktop.app.thread.messages.filter(message => message.operationId === sends[0]).length, 1);
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Keep this next draft');
  assert.equal(desktop.app.store.selected.chatId, chat.id);
  assert.equal(desktop.app.store.selected.resourceId, 'open-resource');
  assert.equal(desktop.app.store.drafts === drafts, true);
  const copy = [...desktop.document.querySelectorAll('p, span, button')].map(node => node.textContent).join(' ');
  assert.equal(copy.includes(desktop.app.api.token), false);
  assert.equal(copy.includes(host.service.bootstrap.secret), false);
  assert.equal(desktop.app.embed ?? null, null);
  const recoveredToken = desktop.app.api.token;
  navigate(desktop.app, 'settings');
  await desktop.app.settingsState.pending;
  await waitFor(() => desktop.root.querySelector('[data-action="settings-restart"]')?.disabled === false, 'The local service controls did not load.');
  await clickAndWait(desktop.root.querySelector('[data-action="settings-restart"]'));
  await waitFor(() => desktop.app.api.token !== recoveredToken && !desktop.app.recoveryPending, 'Running restart did not renew the desktop credential.');
  assert.equal(host.service.guard.listening, true);
  assert.equal(desktop.app.store.selected.resourceId, 'open-resource');
  assert.equal(desktop.app.store.drafts === drafts, true);
});

test('reconnection never infers a stopped service from a slow response and Details names the existing launcher', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.layout === 'desktop', 'The desktop did not open.');
  desktop.app.selectedFolder = 'C:\\fixtures\\.m1nd';
  desktop.app.store.stream = { state: 'reconnecting', error: 'timeout' };
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-service-banner="stopped"]'), null);
  assert.match(deepText(desktop.root.querySelector('[data-service-copy]')), /What you do is kept/);
  assert.equal(desktop.root.querySelector('[data-action="retry-service"]').textContent, 'Retry now');
  desktop.app.store.stream = { state: 'error', error: 'reconnect_exhausted' };
  renderShell(desktop.app);
  click(desktop.root.querySelector('[data-action="service-details"]'));
  const details = [...desktop.document.querySelector('[data-service-details]').querySelectorAll('p')].map(node => node.textContent).join(' ');
  assert.match(details, /onem1nd service install --mind-path/);
  assert.equal(details.includes(desktop.app.api.token), false);
  desktop.document.querySelector('[data-service-details]').close();
  desktop.app.language = 'es'; desktop.app.serviceStopped = true; renderShell(desktop.app);
  assert.match(deepText(desktop.root.querySelector('[data-service-copy]')), /El servicio de ONEM1ND se detuvo en/);
  assert.equal(desktop.root.querySelector('[data-action="recover-service"]').textContent, 'Reiniciar');
});

test('phone reconnection requires pairing after restart and never invokes desktop recovery', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  let expired = false;
  let recoveries = 0;
  const phone = await bootWithFetch(fixture.phoneUrl, 390, (input, init) => expired && new URL(input).pathname.endsWith('/events')
    ? Promise.resolve(new Response(JSON.stringify({ error: { code: 'invalid_session' } }), { status: 401, headers: { 'content-type': 'application/json' } }))
    : fetch(input, init), { recovery: { async recoverService() { recoveries++; }, async serviceStatus() { return { state: 'stopped' }; } } });
  t.after(() => dispose(phone.app));
  await waitFor(() => phone.app.layout === 'phone', 'The phone did not pair.');
  closeStream(phone.app.api.live);
  expired = true;
  phone.app.store.stream = { state: 'error' }; renderShell(phone.app);
  click(phone.root.querySelector('[data-action="retry-stream"]'));
  await waitFor(() => phone.app.api.token === null, 'The old phone credential remained active.');
  assert.equal(recoveries, 0);
  assert.equal(phone.root.querySelector('[data-action="recover-service"]'), null);
});

test("English and Spanish use the same copy keys", () => {
  assert.deepEqual(Object.keys(DICTIONARIES.en).sort(), Object.keys(DICTIONARIES.es).sort());
  assert.deepEqual(dictionaryKeys().sort(), Object.keys(DICTIONARIES.es).sort());
  assert.equal(text("en", "map"), "Map");
  assert.equal(text("es", "map"), "Mapa");
  assert.equal(text("es", "hierarchy"), "Jerarquía");
  assert.equal(text("en", "chats"), "Chats");
  assert.equal(text("es", "chats"), "Chats");
  assert.equal(text("es", "waiting"), "Pendientes");
  assert.equal(text("es", "approveAlways"), "Permitir siempre");
  assert.equal(text("es", "sendBack"), "Devolver");
  assert.equal(text("es", "watch"), "Seguir");
  assert.equal(text("es", "document"), "Documento");
  assert.equal(text("en", "boards"), "Boards");
  assert.equal(text("es", "boards"), "Tableros");
  assert.equal(text("en", "texts"), "Texts");
  assert.equal(text("es", "texts"), "Textos");
  assert.equal(text("en", "comments"), "Comments");
  assert.equal(text("es", "comments"), "Comentarios");
  assert.equal(text("es", "focus"), "Concentración");
  assert.equal(text("es", "highContrast"), "Contraste");
  assert.equal(text("en", "highContrast"), "Contrast");
  assert.equal(text("en", "lookNocturne"), "Nocturne");
  assert.equal(text("es", "settings"), "Ajustes");
  assert.equal(text("en", "showMore", { count: 4 }), "Show 4 more");
  assert.equal(text("es", "queued").includes("en cola"), true);
  assert.equal(text("es", "queued").includes("respuesta registrada"), false);
  assert.equal(text("en", "submitted").includes("has not been recorded"), true);
  assert.throws(() => text("en", "missing-key"), /Unknown copy key: missing-key/);
  assert.throws(() => text("es", "missing-key"), /Unknown copy key: missing-key/);
});

async function settingsApp(t, onFetch, options = {}) {
  const fixture = await createGuiFixture({ scenario: "settings", now: new Date().toISOString(), ...options });
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], onFetch);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(".shell"), "The Settings fixture did not start.");
  navigate(desktop.app, "settings");
  await waitFor(() => desktop.app.settingsState?.loaded && !desktop.app.settingsState.loading, "The Settings reports did not load.");
  return { fixture, ...desktop };
}

function changeControl(control, value) {
  control.checked = value;
  for (const handler of control.listeners.get("change") ?? []) handler({ target: control });
}

test("the Settings rail dismisses a device menu and keeps the permissions round trip inside Agents", async t => {
  const { app, root } = await settingsApp(t);
  await app.devicesUi.loading;
  app.devicesUi.data = { items: [{ id: "desk", kind: "computer", name: "Desk", host: true, self: true, state: "online" }] };
  renderShell(app);
  click(root.querySelector("[data-settings-tab='devices']"));
  click(root.querySelector("[data-device-more='desk']"));
  assert.ok(root.querySelector("[data-device-menu='desk']"));
  click(root.querySelector("[data-settings-tab='agents']"));
  assert.equal(app.devicesUi.menu, null);
  assert.equal(root.querySelector("[data-device-menu]"), null);
  const review = () => root.querySelector("[data-settings-section='agents']").querySelector("[data-action='settings-open-permissions']");
  click(review());
  assert.ok(root.querySelector("[data-standing-page]"));
  assert.equal(root.querySelector("[data-settings-tab='agents']").getAttribute("aria-current"), "location");
  click(root.querySelector("[data-action='settings-back-agents']"));
  assert.equal(root.querySelector("[data-standing-page]"), null);
  assert.ok(review());
});

test("Settings rail shows one block, the chosen tab's, and reopening Settings selects Account again", async t => {
  const { app, root } = await settingsApp(t);
  const tab = name => root.querySelector(`[data-settings-tab="${name}"]`);
  const section = name => root.querySelector(`[data-settings-section="${name}"]`);
  const shown = () => root.querySelectorAll("[data-settings-section]").filter(node => node.getAttribute("hidden") === null).map(node => node.getAttribute("data-settings-section"));
  assert.equal(tab("account").getAttribute("aria-current"), "location");
  assert.deepEqual(shown(), ["account"]);
  const account = section("account");
  const appearance = section("appearance");
  const list = root.querySelector("[data-settings-list]");
  list.scrollTop = 40;
  click(tab("appearance"));
  // Board change (P1): the five blocks stay mounted, only the chosen one is shown, and it starts at the top.
  assert.equal(section("account"), account);
  assert.equal(section("appearance"), appearance);
  assert.deepEqual(shown(), ["appearance"]);
  assert.equal(list.scrollTop, 0);
  assert.equal(tab("appearance").getAttribute("aria-current"), "location");
  assert.equal(tab("account").getAttribute("aria-current"), null);
  navigate(app, "map");
  navigate(app, "settings");
  assert.equal(tab("account").getAttribute("aria-current"), "location");
  assert.equal(tab("appearance").getAttribute("aria-current"), null);
});

test("Settings exposes five keyboard rail destinations, own-palette looks and machine-owned read-only reports", async t => {
  const desktop = await settingsApp(t);
  const { root, app } = desktop;
  const railNames = () => root.querySelectorAll("[data-settings-tab]").map(node => nodeText(node).trim());
  assert.deepEqual(railNames(), ["Account", "Devices", "Agents", "Appearance", "Advanced"]);
  assert.equal(root.querySelectorAll(".look-choice").length, 8);
  assert.deepEqual([...root.querySelectorAll(".look-preview")].map((node) => node.getAttribute("data-look")),
    ["modern", "high-contrast", "terminal", "nocturne", "nebula", "txmska", "coffee-cat", "ntk"]);
  assert.equal(root.querySelector("[data-look='high-contrast']").closest("button").getAttribute("aria-label"), "Contrast");
  for (const preview of root.querySelectorAll(".look-choice")) {
    assert.equal(preview.getAttribute("data-look"), null);
    assert.equal(preview.querySelector(".look-preview-panels").children.length, 3);
    assert.equal(preview.querySelector(".look-preview").getAttribute("data-look") !== null, true);
  }
  assert.equal(root.querySelector("[data-origin]"), null);
  assert.equal(root.querySelector("[data-action='relay-coming-soon']"), null);
  // Board change (P1, 2-5): Autostart is the word Off and a Turn on button.
  assert.equal(root.querySelector("[data-start-with-windows]").getAttribute("data-start-with-windows"), "false");
  assert.equal(root.querySelector("[data-action='settings-startup']").textContent, "Turn on");
  click(root.querySelector("[data-look='nebula']").closest("button"));
  await waitFor(() => app.look === "nebula" && app.activity.get("settings")?.phase === "success", "The look did not apply.");
  click(root.querySelector("[data-look='terminal']").closest("button"));
  await waitFor(() => app.look === "terminal" && desktop.document.documentElement.dataset.look === "terminal", "Terminal did not apply.");
  app.language = "es";
  renderShell(app);
  assert.deepEqual(railNames(), ["Cuenta", "Dispositivos", "Agentes", "Apariencia", "Avanzado"]);
  assert.equal(root.querySelector("[data-look='high-contrast']").closest("button").getAttribute("aria-label"), "Contraste");
  app.language = "en";
  renderShell(app);
  const tab = root.querySelector("[data-settings-tab='devices']");
  click(tab);
  for (const handler of tab.listeners.get("keydown") ?? []) handler({ key: "ArrowDown", preventDefault() {} });
  assert.equal(app.settingsState.tab, "agents");
  assert.equal(desktop.document.activeElement, root.querySelector("[data-settings-tab='agents']"));
  assert.equal(root.querySelector("[data-agent='claude']").querySelector("small").textContent, "CLI 2.6.1");
  click(root.querySelector("[data-action='settings-machine']"));
  click(root.querySelector("[data-machine-choice='OFFLINE']"));
  await waitFor(() => app.settingsState.info?.selectedMachine === "OFFLINE" && !app.settingsState.loading, "The offline report did not load.");
  assert.equal(root.querySelectorAll("[data-agent]").length, 1);
  assert.equal(root.querySelector("[data-agent='codex']").querySelector("small").textContent, "CLI 0.150.0");
  assert.equal(root.querySelector("[data-action='settings-scan']").disabled, true);
  assert.equal(root.querySelector("[data-action='settings-mode-codex-auto']").disabled, true);
  assert.match(root.querySelector("[data-settings-readonly]").textContent, /Last report/);
  click(root.querySelector("[data-settings-tab='advanced']"));
  const advanced = root.querySelector("[data-settings-section='advanced']");
  // Board change (P1): Advanced has no Projects.
  assert.equal(advanced.querySelector("[data-disclosure='settings-projects']"), null);
  assert.equal(advanced.querySelector("[data-cluster-link]"), null);
  assert.equal(root.querySelector("[data-action='add-folder']"), null);
  assert.equal(advanced.querySelector("[data-action='settings-startup']").disabled, true);
  assert.equal([...root.querySelectorAll("span")].some(node => node.textContent.includes("offline-staging")), true);
  assert.equal(root.querySelector(".look-choice").disabled, false);
  app.language = "es"; renderShell(app);
  assert.match(root.querySelector("[data-settings-readonly]").textContent, /solo lectura/);
  assertVisibleCopy("es", mountedVisibleCopy(desktop));
});

test("A status line shown in Settings is written again when the language changes", async t => {
  const desktop = await settingsApp(t);
  const { root, app, document } = desktop;
  click(root.querySelector("[data-settings-tab='agents']"));
  click(root.querySelector("[data-action='settings-review-cursor']"));
  await waitFor(() => document.querySelector("[data-settings-review='cursor']"), "The client review did not open.");
  const dialog = document.querySelector("[data-settings-review]");
  changeControl(dialog.querySelector("[data-review-change='git']"), true);
  click(dialog.querySelector("[data-action='settings-apply']"));
  const toast = () => deepText(root.querySelector("[data-settings-toast]"));
  await waitFor(() => app.actionNote, "No status line was shown after Apply.");
  renderShell(app);
  const shown = toast();
  assert.equal(shown, text("en", "settingsConnected"));
  app.language = "es"; renderShell(app);
  assert.equal(toast(), text("es", "settingsConnected"));
  assert.notEqual(toast(), shown);
  app.language = "en"; renderShell(app);
  assert.equal(toast(), shown);
});

test("Settings mode and named app changes are reviewed; Copy and Cancel write no client bytes", async t => {
  const writes = [];
  const desktop = await settingsApp(t, (input, init) => { if (!["GET", "HEAD"].includes(init.method)) writes.push(new URL(input).pathname); });
  const { root, app, document, fixture } = desktop;
  const copies = [];
  desktop.view.navigator = { clipboard: { writeText: async value => copies.push(value) } };
  click(root.querySelector("[data-settings-tab='agents']"));
  click(root.querySelector("[data-action='settings-mode-codex-on-demand']"));
  await waitFor(() => document.querySelector("[data-settings-review='codex']"), "The mode change bypassed review.");
  let dialog = document.querySelector("[data-settings-review]");
  assert.equal(dialog.querySelector("[data-review-change='git']").checked, false);
  assert.equal(dialog.querySelector("[data-action='settings-apply']").textContent, "Apply 2 changes");
  const preview = dialog.querySelector("pre");
  assert.ok(preview);
  click(dialog.querySelector("[data-action='settings-copy']"));
  await waitFor(() => copies.length === 1, "Copy changes did not use the clipboard.");
  assert.equal(copies[0].includes("mcp.json") && copies[0].includes("fixture-relay") && !copies[0].includes("git.commit"), true);
  click(dialog.querySelector("[data-action='settings-review-cancel']"));
  assert.equal(document.querySelector("[data-settings-review]"), null);
  assert.equal(document.activeElement, root.querySelector("[data-action='settings-mode-codex-on-demand']"));
  assert.equal(app.settingsState.agents.items.find(item => item.id === "codex").mode, "auto");
  assert.equal((await readdir(fixture.root, { recursive: true })).some(path => path.endsWith("reviewed-clients.json") || path.endsWith("mcp.json")), false);
  click(root.querySelector("[data-action='settings-app-codex']"));
  await waitFor(() => document.querySelector("[data-settings-review='codex']"), "The named app connection bypassed review.");
  dialog = document.querySelector("[data-settings-review]");
  assert.match(dialog.querySelector("h2").textContent, /Codex app/);
  click(dialog.querySelector("[data-action='settings-review-cancel']"));
  const settingsWrites = writes.filter(path => path.includes("/settings/"));
  assert.equal(settingsWrites.length, 2);
  assert.equal(settingsWrites.every(path => path.endsWith("/preview")), true);
});

test("Settings applies a reviewed selection once after a lost response and revokes the exact optional agent permission", async t => {
  const writes = [];
  const desktop = await settingsApp(t, (input, init) => {
    if (init.body && !["GET", "HEAD"].includes(init.method)) writes.push({ path: new URL(input).pathname, key: headerValue(init.headers, "Idempotency-Key"), body: JSON.parse(init.body) });
  });
  const { root, app, document, fixture } = desktop;
  click(root.querySelector("[data-settings-tab='agents']"));
  click(root.querySelector("[data-action='settings-review-cursor']"));
  await waitFor(() => document.querySelector("[data-settings-review='cursor']"), "The client review did not open.");
  const dialog = document.querySelector("[data-settings-review]");
  changeControl(dialog.querySelector("[data-review-change='git']"), true);
  assert.equal(dialog.querySelector("[data-action='settings-apply']").textContent, "Apply 3 changes");
  fixture.control.setFault({ method: "POST", path: "/api/v1/settings/agents/cursor/apply", dropAfterCommit: true });
  click(dialog.querySelector("[data-action='settings-apply']"));
  await waitFor(() => root.querySelector("[data-action='retry-activity']"), "The unconfirmed Apply did not offer Retry.");
  assert.equal(dialog.querySelector("[data-review-change='git']").checked, true);
  click(root.querySelector("[data-action='retry-activity']"));
  await waitFor(() => !document.querySelector("[data-settings-review]") && app.settingsState.agents.items.find(item => item.id === "cursor").cli.state === "connected", "Apply did not reconcile.");
  const applied = writes.filter(item => item.path.endsWith("cursor/apply"));
  assert.equal(applied.length, 2);
  assert.equal(applied[0].key === applied[1].key, true);
  assert.deepEqual(applied[0].body, applied[1].body);
  assert.equal(app.settingsState.agents.items.find(item => item.id === "cursor").mode, "on-demand");
  assert.equal(root.querySelector("[data-settings-tab='permissions']"), null);
  const permission = app.settingsState.permissions.agentPermissions[0];
  assert.equal(permission.client, "cursor");
  click(root.querySelector("[data-action='settings-open-permissions']"));
  click(root.querySelector(`[data-action='settings-revoke-${permission.id}']`));
  await waitFor(() => app.settingsState.permissions.agentPermissions.length === 0, "The exact agent permission was not revoked.");
  assert.equal(writes.filter(item => item.path.includes("/settings/permissions/")).length, 1);
  const grant = app.settingsState.permissions.unitGrants[0];
  click(root.querySelector(`[data-action='settings-revoke-${grant.grant.id}']`));
  await waitFor(() => writes.some(item => item.path.endsWith(`/approval-grants/${grant.grant.id}`)), "The standing grant was not addressed exactly.");
  assert.equal(writes.find(item => item.path.endsWith(`/approval-grants/${grant.grant.id}`)).path.includes(encodeURIComponent(grant.unitId)), true);
});

test("Settings Content uses discovered items, preserves preferences and retains drafts on revision failure", async t => {
  const desktop = await settingsApp(t);
  const { root, app, fixture } = desktop;
  // Board change (P1): Projects left Advanced, so no linked folder is listed there.
  assert.equal(root.querySelectorAll("[data-cluster-link]").length, 0);
  click(root.querySelector("[data-settings-tab='content']"));
  assert.equal(root.querySelectorAll("[data-content-item]").length, 13);
  changeControl(root.querySelector("[data-content-item='feature:tribunal']"), false);
  typeInput(root.querySelector("[data-preference-instructions]"), "Retained instructions.\nSecond line.", 3, 3);
  click(root.querySelector("[data-action='settings-save-content']"));
  await waitFor(() => !app.settingsState.contentDirty && !app.settingsState.loading && app.activity.get("settings:PATCH:/settings/content")?.phase === "success", "Content did not save.");
  const preferences = await readFile(join(fixture.root, "Cosmic", "onem1nd", "user", "preferences.md"), "utf8");
  assert.equal(preferences.startsWith("Existing user preference."), true);
  assert.match(preferences, /Retained instructions\.\nSecond line\./);
  assert.equal(app.settingsState.content.features.find(item => item.id === "feature:tribunal").included, false);
  typeInput(root.querySelector("[data-preference-instructions]"), "Draft after conflict.", 5, 5);
  fixture.control.setFault({ method: "PATCH", path: "/api/v1/settings/content", status: 409, code: "revision_conflict" });
  click(root.querySelector("[data-action='settings-save-content']"));
  await waitFor(() => app.activity.get("settings:PATCH:/settings/content")?.phase === "error", "The revision conflict was hidden.");
  assert.equal(root.querySelector("[data-preference-instructions]").value, "Draft after conflict.");
  assert.equal(app.settingsState.contentDirty, true);
  assert.equal(await readFile(join(fixture.root, "Cosmic", "onem1nd", "user", "preferences.md"), "utf8"), preferences);
  click(root.querySelector("[data-action='settings-reload-content']"));
  assert.equal(app.settingsState.contentDirty, false);
  assert.equal(root.querySelector("[data-preference-instructions]").value, "Retained instructions.\nSecond line.");
});

test("Settings refuses a stale configuration preview without touching the other selected files", async t => {
  const desktop = await settingsApp(t);
  const { root, document } = desktop;
  click(root.querySelector("[data-settings-tab='agents']"));
  click(root.querySelector("[data-action='settings-review-cursor']"));
  await waitFor(() => document.querySelector("[data-settings-review]"), "The configuration review did not open.");
  const dialog = document.querySelector("[data-settings-review]");
  const files = [...dialog.querySelectorAll("code")].map(node => node.textContent);
  await mkdir(dirname(files[0]), { recursive: true });
  const foreign = '{"mcpServers":{"foreign":{"command":"preserve"}}}\n';
  await writeFile(files[0], foreign);
  click(dialog.querySelector("[data-action='settings-apply']"));
  await waitFor(() => dialog.querySelector("[data-settings-dialog-error]"), "A stale preview was silently applied.");
  assert.match(dialog.querySelector("[data-settings-dialog-error]").textContent, /configuration changed/);
  assert.equal(await readFile(files[0], "utf8"), foreign);
  assert.equal(await readFile(files[1]).then(() => true).catch(() => false), false);
  assert.equal(dialog.querySelector("[data-review-change='git']").checked, false);
  click(dialog.querySelector("[data-action='settings-review-cancel']"));
});

test("Settings retains Content edits typed while an earlier save waits for acknowledgment", async t => {
  let release;
  let saving = false;
  const held = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const desktop = await settingsApp(t, async (input, init) => {
    if (init.method === "PATCH" && new URL(input).pathname.endsWith("/settings/content")) { saving = true; await held; }
  });
  const { root, app } = desktop;
  click(root.querySelector("[data-settings-tab='content']"));
  typeInput(root.querySelector("[data-preference-instructions]"), "First save.", 3, 3);
  click(root.querySelector("[data-action='settings-save-content']"));
  await waitFor(() => saving, "The Content save did not start.");
  typeInput(root.querySelector("[data-preference-instructions]"), "Newer draft.", 5, 5);
  release();
  await waitFor(() => app.activity.get("settings:PATCH:/settings/content")?.phase === "success", "The earlier save did not finish.");
  assert.equal(root.querySelector("[data-preference-instructions]").value, "Newer draft.");
  assert.equal(app.settingsState.content.preferences.additionalInstructions, "First save.");
  assert.equal(app.settingsState.contentDirty, true);
  click(root.querySelector("[data-action='settings-save-content']"));
  await waitFor(() => !app.settingsState.contentDirty && app.activity.get("settings:PATCH:/settings/content")?.phase === "success", "The newer draft did not save against the acknowledged revision.");
  assert.equal(app.settingsState.content.preferences.additionalInstructions, "Newer draft.");
});

test("Settings ignores a late previous-machine response after another selection", async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const desktop = await settingsApp(t, async (input, init) => {
    if (init.method === "GET" && new URL(input).searchParams.get("machine") === "OFFLINE") await held;
  });
  const { root, app } = desktop;
  click(root.querySelector("[data-action='settings-machine']"));
  click(root.querySelector("[data-machine-choice='OFFLINE']"));
  click(root.querySelector("[data-action='settings-machine']"));
  click(root.querySelector("[data-machine-choice='DESKTOP']"));
  await waitFor(() => app.settingsState.info?.selectedMachine === "DESKTOP" && !app.settingsState.loading, "The current-machine report did not load.");
  release();
  await delay(100);
  assert.equal(app.settingsState.machine, "DESKTOP");
  assert.equal(app.settingsState.info.selectedMachine, "DESKTOP");
  // Board change (P1): Projects left Advanced, so the refreshed report lists no linked folder there.
  assert.equal(root.querySelectorAll("[data-cluster-link]").length, 0);
});

test('a superseded Settings refresh waits for the current machine before its continuation runs', async t => {
  const desktop = await settingsApp(t), { app, root } = desktop;
  closeStream(app.api.live);
  let releasePrevious, releaseCurrent;
  const previous = new Promise(resolve => { releasePrevious = resolve; });
  const current = new Promise(resolve => { releaseCurrent = resolve; });
  t.after(() => { releasePrevious(); releaseCurrent(); });
  const state = app.settingsState;
  const reports = new Map([
    ['/api/v1/settings', state.info], ['/api/v1/settings/agents', state.agents],
    ['/api/v1/settings/permissions', state.permissions], ['/api/v1/settings/projects', state.projects],
    ['/api/v1/settings/content', state.content], ['/api/v1/machines', { items: state.machines, total: state.machines.length }],
  ]);
  app.api.fetch = async input => {
    const url = new URL(input), machine = state.machine;
    await (machine === 'OFFLINE' ? previous : current);
    const data = structuredClone(reports.get(url.pathname));
    if (url.pathname === '/api/v1/settings') data.selectedMachine = machine;
    return jsonEnvelope(200, data);
  };
  click(root.querySelector('[data-action="settings-machine"]'));
  click(root.querySelector('[data-machine-choice="OFFLINE"]'));
  const earlier = state.pending;
  let continued = false;
  const continuation = earlier.then(() => { continued = true; });
  click(root.querySelector('[data-action="settings-machine"]'));
  click(root.querySelector('[data-machine-choice="DESKTOP"]'));
  releasePrevious();
  await delay(0);
  assert.equal(continued, false);
  assert.equal(state.loading, true);
  releaseCurrent();
  await Promise.all([state.pending, continuation]);
  assert.equal(continued, true);
  assert.equal(state.loading, false);
  assert.equal(state.info.selectedMachine, 'DESKTOP');
});

test("Settings startup, scan and manual finding target the selected owner with revision checks", async t => {
  const desktop = await settingsApp(t);
  const { root, app, fixture, document } = desktop;
  let releaseFind;
  const findResponse = new Promise(resolve => { releaseFind = resolve; });
  t.after(() => releaseFind());
  const send = app.api.fetch;
  app.api.fetch = async (input, init) => {
    const response = await send(input, init);
    if (init?.method === "POST" && new URL(input).pathname === "/api/v1/settings/agents/find") await findResponse;
    return response;
  };
  click(root.querySelector("[data-action='settings-startup']"));
  await waitFor(() => app.settingsState.info.service.startWithWindows && app.activity.get("settings:PATCH:/settings/service")?.phase === "success", "The machine-local startup setting did not save.");
  click(root.querySelector("[data-settings-tab='agents']"));
  click(root.querySelector("[data-action='settings-scan']"));
  await waitFor(() => app.activity.get("settings:POST:/settings/agents/scan")?.phase === "success", "Scan did not finish.");
  const binary = join(fixture.root, "copilot.exe");
  await writeFile(binary, "Fixture binary, never executed.");
  click(root.querySelector("[data-action='settings-find-copilot']"));
  await waitFor(() => document.querySelector("[data-form='settings-find']"), "Manual finding did not open.");
  const dialog = document.querySelector("[data-form='settings-find']");
  dialog.querySelector("[name='path']").value = binary;
  click(dialog.querySelector("[data-action='confirm-form']"));
  await waitFor(() => app.settingsState.agents.items.find(item => item.id === "copilot").found, "The client discovery event did not arrive before its acknowledgment.");
  assert.equal(document.querySelector("[data-form='settings-find']"), dialog);
  releaseFind();
  await waitFor(() => app.settingsState.agents.items.find(item => item.id === "copilot").found && document.querySelector("[data-form='settings-find']") == null, "The known client path was not found.");
  assert.equal(document.querySelector("[data-form='settings-find']"), null);
});

test("Advanced keeps Restart in the service state row, names the time of a slowdown and lists unreadable records by file", () => {
  const { document } = createTestDocument(1440);
  const restarts = [], opened = [];
  const render = (extra = {}, language = "en") => renderSettings(document, { tab: "advanced", machine: "DESKTOP", localMachine: "DESKTOP", language, canWrite: true,
    service: { state: "running", machine: "DESKTOP", version: "3.0.0", startedAt: "2026-10-21T14:15:00.000Z" }, locations: { mind: "C:/M1ND", staging: "C:/staging" }, ...extra },
  (key, values) => text(language, key, values), { onRestart: () => restarts.push(1), onIssuesOpen: open => opened.push(open) })
    .querySelector("[data-settings-section='advanced']").querySelector("[data-settings-group='service']");
  const retryAt = "2026-10-21T14:40:00.000Z";
  const issues = [{ code: "corrupt_resource", path: "units/shop.json", message: "The state could not be projected." },
    { code: "corrupt_resource", path: "tasks/027-media.md", message: "The task could not be projected." }, { code: "bad_record", path: "odd.txt", message: "Something else went wrong." }];
  const panel = render({ limits: { state: "slowing", retryAt, messages: { used: 50, max: 60 }, syncBytes: { used: 49900000, max: 50000000 } }, issues });
  assert.equal(panel.querySelector("h3").textContent, "Service");
  const restart = panel.querySelector(".settings-line").querySelector("[data-action='settings-restart']");
  assert.equal(restart.children.at(-1).textContent, "Restart");
  assert.equal(restart.getAttribute("aria-label"), "Restart service");
  assert.equal(restart.className.includes("is-secondary"), true);
  assert.equal(restart.disabled, false);
  click(restart);
  assert.equal(restarts.length, 1);
  assert.equal(render({ readOnly: true }).querySelector("[data-action='settings-restart']").disabled, true);
  assert.deepEqual(panel.querySelectorAll(".settings-line").map(line => line.children[0].textContent), ["State", "Version", "Autostart"]);
  const slowing = panel.querySelector("[data-limits='slowing']");
  assert.equal(slowing.querySelector("strong").textContent, `Publishing slows down until ${formatShortTime("en", retryAt)}`);
  assert.equal(slowing.querySelector("[data-limit-usage]").textContent, "49.9 of 50 MB of sync used in this window. Messages still go out.");
  assert.equal(render({ limits: { state: "slowing", retryAt: null, syncBytes: { used: 1, max: 50000000 } } }).querySelector("[data-limits='slowing']").querySelector("strong").textContent, "Publishing slows down");
  const normal = render({ limits: { state: "normal", messages: { used: 3, max: 60 }, syncBytes: { used: 1, max: 50000000 } } });
  assert.equal(normal.querySelector(".settings-notice"), null);
  assert.equal(normal.querySelector("[data-limits='normal']").textContent, limitsUsage("en", { used: 3, max: 60 }, { used: 1, max: 50000000 }));
  const notice = panel.querySelector("[data-issues]");
  assert.equal(notice.querySelector("strong").textContent, "3 records could not be read");
  assert.equal(notice.querySelector("p").textContent, "The rest of the M1ND works.");
  const files = notice.querySelector("[data-issue-files]"), toggle = notice.querySelector("[data-action='settings-issues-toggle']");
  assert.equal(files.getAttribute("hidden") !== null, true);
  assert.equal(toggle.textContent, "Show files");
  click(toggle);
  assert.equal(files.getAttribute("hidden"), null);
  assert.equal(toggle.textContent, "Hide files");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.deepEqual(opened, [true]);
  assert.deepEqual(files.querySelectorAll("code").map(node => node.textContent), ["units/shop.json", "tasks/027-media.md", "odd.txt"]);
  assert.deepEqual(files.querySelectorAll("span").map(node => node.textContent), ["Unit state could not be read", "Task could not be read", "Could not be read"]);
  assert.equal(render({ issues: issues.slice(0, 1) }).querySelector("[data-issues]").querySelector("strong").textContent, "1 record could not be read");
  assert.equal(render({ issues, issuesOpen: true }).querySelector("[data-issue-files]").getAttribute("hidden"), null);
  assert.equal(render().querySelector("[data-issues]"), null);
  const spanish = render({ limits: { state: "slowing", retryAt, syncBytes: { used: 49900000, max: 50000000 } }, issues }, "es");
  assert.equal(spanish.querySelector("h3").textContent, "Servicio");
  assert.deepEqual(spanish.querySelectorAll(".settings-line").map(line => line.children[0].textContent), ["Estado", "Versión", "Autoinicio"]);
  assert.equal(spanish.querySelector(".settings-line").querySelector("[data-action='settings-restart']").children.at(-1).textContent, "Reiniciar");
  assert.equal(spanish.querySelector("[data-limits='slowing']").querySelector("strong").textContent, `La publicación se ralentiza hasta las ${formatShortTime("es", retryAt)}`);
  assert.equal(spanish.querySelector("[data-issues]").querySelector("strong").textContent, "No se pudieron leer 3 registros");
  assert.deepEqual(spanish.querySelector("[data-issue-files]").querySelectorAll("span").map(node => node.textContent),
    ["No se pudo leer el estado de una unidad", "No se pudo leer una tarea", "No se pudo leer"]);
  assertVisibleCopy("es", [["Advanced", nodeText(spanish)]]);
});

test("Settings shows Sync in Account and Locations in Advanced without a Phone disclosure", () => {
  const { document } = createTestDocument(1440);
  const render = (home, language = "en") => renderSettings(document, { tab: "account", machine: "DESKTOP", localMachine: "DESKTOP", language, canWrite: true, canManage: true, home,
    now: Date.parse("2026-10-21T10:00:00.000Z"), locations: { mind: "C:/M1ND", staging: "C:/staging" } }, (key, values) => text(language, key, values), {});
  const panel = render({ enabled: false });
  const spanish = render({ enabled: false }, "es");
  for (const [view, sync, state, signIn, places, folder, staging] of [
    [panel, "Sync", "Signed out", "Sign in", "Locations", "M1ND folder", "Staging"],
    [spanish, "Sincronización", "Sin sesión", "Iniciar sesión", "Ubicaciones", "Carpeta de la M1ND", "Preparación"],
  ]) {
    const account = view.querySelector("[data-settings-section='account']");
    assert.equal(account.querySelector("h3").textContent, sync);
    const card = account.querySelector("[data-relay-state='signed-out']");
    assert.equal(card.closest("details"), null);
    assert.equal(nodeText(card.querySelector(".relay-account-status")).trim(), state);
    const button = card.querySelector("[data-relay-action='sign-in']");
    assert.equal(button.textContent, signIn);
    assert.equal(button.getAttribute("disabled"), null);
    const locations = view.querySelector("[data-settings-section='advanced']").querySelector("[data-settings-group='locations']");
    assert.equal(locations.closest("details"), null);
    assert.equal(locations.querySelector("h3").textContent, places);
    assert.deepEqual(locations.querySelectorAll(".settings-line").map(row => row.children.map(node => node.textContent)),
      [[folder, "C:/M1ND"], [staging, "C:/staging"]]);
  }
  for (const view of [panel, render({ enabled: true, expiresAt: "2026-10-21T22:00:00.000Z", phoneCount: 1 }), spanish]) {
    for (const action of ["open-home", "replace-home", "close-home"]) assert.equal(view.querySelector(`[data-action='${action}']`), null, action);
    assert.equal(view.querySelector("[data-home]"), null);
  }
});

test("Agents offers one Review all notice, shows the permission count beside Review and restores the permissions page", () => {
  const { document } = createTestDocument(1440);
  const reviewed = [];
  const agent = (id, name, changes, extra = {}) => ({ id, name, version: "1.0.0", found: true, mode: "auto", cli: { state: changes ? "changes-needed" : "connected", changes }, app: { name: null, state: "missing" }, ...extra });
  const items = [agent("claude", "Claude Code", 52), agent("codex", "Codex", 52), agent("cursor", "Cursor", 51), agent("opencode", "OpenCode", 0),
    agent("lyra", "Lyra", 0, { found: false, version: null, cli: { state: "missing", changes: 0 } })];
  const render = (extra = {}, language = "en") => renderSettings(document, { tab: "agents", machine: "DESKTOP", localMachine: "DESKTOP", language, canWrite: true, canRevoke: true,
    agents: { items, reportedAt: "2026-10-21T13:31:00.000Z" }, permissions: { unitGrants: [], agentPermissions: [] }, ...extra }, (key, values) => text(language, key, values), { onReviewAll: list => reviewed.push(list.map(item => item.id)), onReview: (item, mode, target) => reviewed.push([item.id, mode, target]), onFind: item => reviewed.push(["find", item.id]) });
  const panel = render();
  assert.deepEqual(panel.querySelectorAll("[data-settings-tab]").map(node => node.getAttribute("data-settings-tab")), ["account", "devices", "agents", "appearance", "advanced"]);
  const notice = panel.querySelector("[data-agents-notice]");
  assert.equal(notice.querySelector("strong").textContent, "3 agents need the M1ND's rules and Relay");
  assert.equal(notice.querySelector("p").textContent, "Up to 52 changes for each: rules, commands and the Relay entry. Each one can be read before applying.");
  click(notice.querySelector("[data-action='settings-review-all']"));
  assert.deepEqual(reviewed.pop(), ["claude", "codex", "cursor"]);
  const same = render({ agents: { items: [agent("claude", "Claude Code", 52), agent("codex", "Codex", 52)] } });
  assert.equal(same.querySelector("[data-agents-notice]").querySelector("p").textContent, "The same 52 changes for each: rules, commands and the Relay entry. Each one can be read before applying.");
  assert.equal(render({ agents: { items: [agent("claude", "Claude Code", 0)] } }).querySelector("[data-agents-notice]"), null);
  const link = panel.querySelector("[data-agent='cursor']").querySelector("[data-action='settings-review-cursor']");
  assert.equal(link.children[0].textContent, "51 changes");
  click(link);
  assert.deepEqual(reviewed.pop(), ["cursor", "auto", "cli"]);
  const missing = panel.querySelector("[data-agent='lyra']");
  assert.equal(missing.className.includes("is-missing"), true);
  assert.equal(missing.querySelector("small").textContent, "Not found on this device");
  const find = missing.querySelector("[data-action='settings-find-lyra']");
  assert.equal(find.textContent, "Find");
  click(find);
  assert.deepEqual(reviewed.pop(), ["find", "lyra"]);
  const connected = panel.querySelector("[data-agent='opencode']");
  assert.equal(connected.querySelector(".settings-connected").textContent, "Connected");
  assert.equal(connected.querySelector("[data-action='settings-review-opencode']"), null);
  // The permissions always allowed are a page of their own (B21c); Agents leads to it with their count.
  const permissionsCard = view => view.querySelector("[data-settings-section='agents']").querySelector("[data-action='settings-open-permissions']").closest(".settings-compact-card");
  assert.equal(permissionsCard(panel).querySelector("small").textContent, "No standing approvals");
  assert.equal(panel.querySelector("[data-permission]"), null);
  const empty = render({ tab: "permissions" });
  assert.deepEqual(empty.querySelector("[data-standing-page]").querySelectorAll("p").map(node => node.textContent).filter(value => value.endsWith("yet.")), ["No standing approvals yet.", "No agent permissions yet."]);
  const grant = { unitId: "root:overseer", grant: { id: "g1", action: "shell", pattern: { command: "npm test" }, grantedAt: "2026-10-21T10:00:00.000Z" } };
  const permissions = { unitGrants: [grant], agentPermissions: [{ id: "p1", client: "codex", actions: ["git.commit"], grantedAt: "2026-10-21T10:00:00.000Z" }] };
  assert.equal(permissionsCard(render({ permissions })).querySelector("small").textContent, "2 permissions");
  assert.equal(permissionsCard(render({ permissions }, "es")).querySelector("small").textContent, "2 permisos");
  const requested = render({ tab: "permissions", permissions });
  assert.ok(requested.querySelector("[data-settings-section='agents']").querySelector("[data-standing-page]"));
  assert.equal(requested.querySelector("[data-settings-tab='agents']").getAttribute("aria-current"), "location");
  assert.equal(nodeText(requested.querySelector("[data-action='settings-back-agents']")).trim(), "Agents");
  assert.deepEqual(requested.querySelectorAll("[data-permission]").map(node => node.getAttribute("data-permission")), ["g1", "p1"]);
  const spanish = render({}, "es");
  assert.equal(spanish.querySelector("[data-agents-notice]").querySelector("strong").textContent, "3 agentes necesitan las reglas de la M1ND y Relay");
  assert.equal(spanish.querySelector("[data-agent='lyra']").querySelector("[data-action='settings-find-lyra']").textContent, "Buscar");
  assert.equal(permissionsCard(spanish).querySelector("small").textContent, "Sin aprobaciones permanentes");
  assertVisibleCopy("es", [["Agents", nodeText(spanish)]]);
});

test("Settings Advanced has no Projects: no folder list, no link button and no disclosure, in either language", () => {
  const { document } = createTestDocument(1440);
  // Board change (P1): Projects left Advanced (frame 2-5). The folder list is not moved anywhere.
  const links = [{ clusterId: "c3", title: "zeta-site", kind: "repository", localPath: "C:\Web\zeta-site", available: true }];
  for (const language of ["en", "es"]) {
    const advanced = renderSettings(document, { tab: "advanced", machine: "DESKTOP", localMachine: "DESKTOP", language, canWrite: true, projects: { clusterLinks: links } },
      (key, values) => text(language, key, values), {}).querySelector("[data-settings-section='advanced']");
    assert.equal(advanced.querySelector("[data-disclosure='settings-projects']"), null);
    assert.equal(advanced.querySelector("[data-settings-page='projects']"), null);
    assert.equal(advanced.querySelector("[data-cluster-link]"), null);
    assert.equal(advanced.querySelector("[data-action='settings-link-folder']"), null);
    assert.ok(advanced.querySelector("[data-disclosure='settings-content']"), "Content stays in Advanced");
  }
});

test("Settings Review all reads every agent that is behind and applies them in Activity, a refusal on one not stopping the others", async t => {
  const writes = [];
  const desktop = await settingsApp(t, (input, init) => { if (init.body && !["GET", "HEAD"].includes(init.method)) writes.push(new URL(input).pathname); }, {
    seed: async ({ tree }) => {
      const file = join(tree.user, "machines", "DESKTOP", "settings.json");
      const report = JSON.parse(await readFile(file, "utf8"));
      report.agents.items = report.agents.items.map(item => ["claude", "codex"].includes(item.id) ? { ...item, cli: { state: "changes-needed", changes: 52 } } : item);
      await writeFile(file, JSON.stringify(report));
    },
  });
  const { root, app, document, fixture } = desktop;
  click(root.querySelector("[data-settings-tab='agents']"));
  const notice = root.querySelector("[data-agents-notice]");
  assert.equal(notice.querySelector("strong").textContent, "3 agents need the M1ND's rules and Relay");
  click(notice.querySelector("[data-action='settings-review-all']"));
  await waitFor(() => document.querySelector("[data-settings-review-all]"), "Review all did not open.");
  const dialog = document.querySelector("[data-settings-review-all]");
  const agents = dialog.querySelectorAll("[data-review-agent]");
  assert.deepEqual(agents.map(node => node.getAttribute("data-review-agent")), ["claude", "codex", "cursor"]);
  assert.deepEqual(agents.map(node => node.getAttribute("open") !== null), [true, false, false]);
  assert.deepEqual(agents.map(node => node.querySelector("summary").children.at(-1).textContent), ["2 changes", "2 changes", "2 changes"]);
  assert.equal(dialog.querySelector("[data-review-change='git']"), null);
  assert.equal(writes.filter(path => path.endsWith("/preview")).length, 3);
  assert.equal(writes.some(path => path.endsWith("/apply")), false);
  fixture.control.setFault({ method: "POST", path: "/api/v1/settings/agents/codex/apply", status: 409, code: "configuration_changed" });
  click(dialog.querySelector("[data-action='settings-apply-all']"));
  assert.equal(document.querySelector("[data-settings-review-all]"), null);
  await waitFor(() => root.querySelector("[data-queue-state='failed']"), "The refused agent did not fail in Activity.");
  assert.deepEqual(root.querySelectorAll("[data-queue-result]").map(node => node.getAttribute("data-queue-result")), ["done", "failed", "done"]);
  assert.deepEqual(writes.filter(path => path.endsWith("/apply")), ["claude", "codex", "cursor"].map(id => `/api/v1/settings/agents/${id}/apply`));
  await waitFor(() => ["claude", "cursor"].every(id => app.settingsState.agents.items.find(item => item.id === id).cli.state === "connected"), "The agents that were accepted did not connect.");
  assert.equal(app.settingsState.agents.items.find(item => item.id === "codex").cli.state, "changes-needed");
  click(root.querySelector("[data-action='queue-retry']"));
  await waitFor(() => root.querySelector("[data-queue-state='done']"), "Retry did not finish the agent that was left.");
  assert.deepEqual(root.querySelectorAll("[data-queue-result]").map(node => node.getAttribute("data-queue-result")), ["done", "done", "done"]);
  assert.equal(writes.filter(path => path.endsWith("/codex/apply")).length, 2);
  assert.equal(writes.filter(path => path.endsWith("/claude/apply") || path.endsWith("/cursor/apply")).length, 2);
  await waitFor(() => !app.settingsState.loading && app.settingsState.agents.items.every(item => !item.found || item.cli.state === "connected"), "Settings did not read the connected agents.");
  assert.equal(root.querySelector("[data-agents-notice]"), null);
});

test("a saved permissions tab opens the permissions page under Agents, and its way back leads to Agents", async t => {
  const { root, app } = await settingsApp(t);
  assert.equal(root.querySelector("[data-standing-page]"), null);
  app.settingsState.tab = "permissions";
  renderShell(app);
  assert.equal(app.settingsState.tab, "permissions");
  const agents = () => root.querySelector("[data-settings-section='agents']");
  assert.ok(agents().querySelector("[data-standing-page]"));
  assert.equal(root.querySelector("[data-settings-tab='agents']").getAttribute("aria-current"), "location");
  renderShell(app);
  assert.notEqual(root.querySelector("[data-standing-page]"), null);
  click(root.querySelector("[data-action='settings-back-agents']"));
  assert.equal(app.settingsState.tab, "agents");
  assert.equal(agents().querySelector("[data-standing-page]"), null);
  assert.ok(agents().querySelector("[data-action='settings-open-permissions']"));
  click(root.querySelector("[data-action='settings-open-permissions']"));
  assert.equal(app.settingsState.tab, "permissions");
});

test("known language prefers the stored viewer language, then a Spanish browser", () => {
  const storage = { getItem: (key) => key === "hivem1nd:language" ? "es" : null }; // Compatibility: browser storage and desktop bridge names remain stable.
  assert.equal(knownLanguage(storage, ["en-US"]), "es");
  assert.equal(knownLanguage({ getItem: () => null }, ["es-AR", "en"]), "es");
  assert.equal(knownLanguage({ getItem: () => "fr" }, ["es-MX"]), "es");
  assert.equal(knownLanguage({ getItem: () => null }, ["en-US", "es"]), "en");
  assert.equal(knownLanguage(null, null), "en");
  assert.equal(knownLanguage({ getItem: () => { throw new Error("private"); } }, ["es"]), "es");
});

test("presentation prefers a viewer override and otherwise uses settings", () => {
  assert.deepEqual(presentation({ look: "high-contrast", language: "es" }, { look: "modern", language: "en" }), {
    look: "high-contrast",
    language: "es",
  });
  assert.deepEqual(presentation({ look: null, language: null }, { look: "high-contrast", language: "es" }), {
    look: "high-contrast",
    language: "es",
  });
  assert.deepEqual(presentation(null, null), { look: "modern", language: "en" });
  assert.deepEqual(presentation({ look: null, language: "en" }, { look: "modern", language: "es" }), {
    look: "modern",
    language: "en",
  });
});

test("phone capabilities select the phone shell and desktop capabilities stay desktop", () => {
  assert.equal(shellLayout(PHONE), "phone");
  assert.equal(shellLayout(DESKTOP), "desktop");
  assert.equal(shellLayout(["viewer.write"]), "desktop");
  assert.equal(shellLayout([]), "unknown");
  assert.equal(shellLayout(DESKTOP, "phone"), "phone");
  assert.equal(shellLayout(PHONE, "desktop"), "phone");
  for (const action of ["read", "chat.post", "master.read", "approval.answer", "task.accept", "task.send-back"]) {
    assert.equal(canPerform(PHONE, action), true, action);
  }
  for (const action of ["chat.manage", "mailbox.read", "unit.create", "unit.connect", "session.start", "session.stop", "layout.write", "settings.write", "home.manage", "grant.revoke", "task.undo", "task.status", "editor.write", "comment.write", "proposal.answer", "asset.write", "watch", "viewer.write"]) {
    assert.equal(canPerform(PHONE, action), false, action);
    assert.equal(canPerform(DESKTOP, action), true, action);
  }
});

test("the shell has no remote assets, no token storage beyond the tab session, and no inline code", async () => {
  const files = ["gui/app/index.html", "gui/app/favicon.svg", "gui/app/main.mjs", "gui/app/i18n.mjs", "gui/app/styles.css", "gui/app/components.mjs", "gui/app/lists.mjs", "gui/app/hierarchy.mjs", "gui/app/map.mjs", "gui/app/map-geometry.mjs", "gui/app/actions.mjs", "gui/app/chats.mjs", "gui/app/chat-media.mjs", "gui/app/inspector.mjs", "gui/app/markup.mjs", "gui/app/settings.mjs", "gui/app/qr.mjs", "gui/app/qr-render.mjs", "gui/app/phone.mjs", "gui/app/embed.mjs", "gui/app/embedded-apps.mjs"];
  const sources = await Promise.all(files.map(async (file) => [file, await readFile(file, "utf8")]));
  for (const [file, source] of sources) {
    if (file !== "gui/app/main.mjs") assert.equal(source.includes("localStorage"), false, file);
    // Decided 2026-10-21: a desktop viewer keeps its session in its own tab, so a reload does not sign it out. The page
    // only hands the tab's storage to the api; nothing else reads or writes it.
    const tabStorage = source.match(/sessionStorage/g) ?? [];
    if (file === "gui/app/main.mjs") assert.deepEqual([tabStorage.length, source.includes("return env.sessionStorage ?? null;")], [1, true], file);
    else assert.equal(tabStorage.length, 0, file);
    assert.equal(source.includes("fonts.googleapis"), false, file);
    assert.equal(source.includes("\u2014"), false, file);
    const remote = source.match(/https?:\/\/[^\s"'`)]+/g) ?? [];
    assert.deepEqual(remote.filter((url) => !["http://www.w3.org/2000/svg", "https://blueprint.txmska.com/files", "https://void.txmska.com/"].includes(url)), [], file);
  }
  const html = sources[0][1];
  assert.match(html, /lang="en"/);
  assert.match(html, /href="\/app\/styles\.css"/);
  assert.equal(html.includes("mark.svg"), false);
  assert.match(html, /rel="icon" href="\/app\/favicon\.svg"/);
  assert.equal(html.includes("data:image"), false);
  const icon = sources[1][1];
  assert.equal(icon.includes("#7b956e"), true);
  assert.ok(Buffer.byteLength(icon) < 2048);
  await assert.rejects(readFile("gui/app/mark.svg"), (error) => error.code === "ENOENT");
  assert.match(html, /src="\/app\/main\.mjs"/);
  assert.equal(/<script(?![^>]*\ssrc=)/.test(html), false);
  assert.equal(html.includes("<style"), false);
  assert.equal(html.includes("session="), false);
  const main = sources[2][1];
  const imports = [...new Set([...main.matchAll(/from "([^"]+)"/g)].map((match) => match[1]))].sort();
  assert.deepEqual(imports, ["./actions.mjs", "./api.mjs", "./chat-media.mjs", "./chats.mjs", "./components.mjs", "./embed.mjs", "./embedded-apps.mjs", "./hierarchy.mjs", "./i18n.mjs", "./inspector.mjs", "./lists.mjs", "./looks.mjs", "./map.mjs", "./phone.mjs", "./settings.mjs", "./sketch.mjs", "./state.mjs", "./stream.mjs", "./widget-access.mjs", "./widget-windows.mjs", "./widgets.mjs"]);
  const css = sources[4][1];
  const highStart = css.indexOf('[data-look="high-contrast"] {');
  const modern = css.slice(css.indexOf("--bg: #191c19"), highStart);
  const high = css.slice(highStart, css.indexOf('[data-look="nebula"] {'));
  assert.match(modern, /--bg:\s*#191c19/);
  assert.match(high, /--bg:\s*#060b05/);
  assert.match(modern, /--accent:\s*#7b956e/);
  assert.match(high, /--accent:\s*#87a17a/);
  assert.match(css, /--bar:\s*52px/);
  assert.match(css, /--footer:\s*32px/);
  assert.match(css, /--side:\s*290px/);
  assert.match(css, /--inspector:\s*366px/);
  assert.match(css, /--radius-panel:\s*20px/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /min-height:\s*0/);
  assert.match(css, /--target:\s*44px/);
});

test("collections page 1, 4, 40, 400 and 1200 rows without stopping early", async () => {
  for (const count of [1, 4, 40, 400, 1200]) {
    const items = numberedUnits(count);
    const { list, calls } = pagedList(items);
    const result = await loadAll(list);
    assert.equal(result.stale, false);
    assert.equal(list.items.length, count);
    assert.equal(list.total, count);
    assert.equal(list.nextCursor, null);
    assert.equal(calls.length, Math.ceil(count / 100));
    assert.equal(list.store.pages.get("units").generation, list.generation);
  }
});

test("a newer query wins while an older fetch is still running", async () => {
  const pending = [];
  const store = createStore();
  const list = createPagedList({ api: {}, store, name: "units", route: "/units" });
  list.delay = 0;
  list.request = (_api, _method, _path, options) => new Promise((resolve, reject) => {
    const entry = { query: options.query.q, resolve, reject };
    options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    pending.push(entry);
  });
  list.scrollTop = 4000;
  const first = setQuery(list, "alpha");
  assert.equal(list.scrollTop, 0);
  await delay(0);
  const second = setQuery(list, "beta");
  await delay(0);
  assert.equal(pending.at(-1).query, "beta");
  pending[0].resolve(page([{ id: "alpha", unit: "alpha" }]));
  pending.at(-1).resolve(page([{ id: "beta", unit: "beta" }]));
  await first;
  await second;
  assert.deepEqual(list.items.map((item) => item.id), ["beta"]);
  assert.equal(list.store.pages.get("units").query, "beta");
});

test("an expired cursor reloads once and an invalid cursor does not retry", async () => {
  const expired = faultList(numberedUnits(150), "cursor_expired");
  expired.list.focusId = "unit-0001";
  await loadAll(expired.list);
  assert.equal(expired.list.items.length, 150);
  assert.equal(expired.list.focusId, "unit-0001");
  assert.equal(expired.calls.filter((query) => query.cursor).length, 2);

  const invalid = faultList(numberedUnits(150), "invalid_cursor");
  await loadAll(invalid.list);
  assert.equal(invalid.list.status, "error");
  assert.equal(invalid.list.error.code, "invalid_cursor");
  assert.equal(invalid.calls.filter((query) => query.cursor).length, 1);
});

test("later collection pages stay available and compact windows stay under 100 rows", async () => {
  const seen = [];
  const page = await collectPages({}, "/chats", {
    limit: 50,
    query: { unitId: "project:shop:executor-shop", listed: "true" },
    request: async (_api, _method, _path, options) => {
      seen.push(options.query.cursor ?? "");
      if (!options.query.cursor) {
        return { data: { items: [{ id: "page-1" }], total: 2, issues: [{ code: "malformed_record", message: "The record could not be read." }], nextCursor: "more" } };
      }
      return { data: { items: [{ id: "page-2" }], total: 2, issues: [], nextCursor: null } };
    },
  });
  assert.deepEqual(seen, ["", "more"]);
  assert.deepEqual(page.items.map((item) => item.id), ["page-1", "page-2"]);
  assert.equal(page.total, 2);
  assert.equal(page.nextCursor, null);
  assert.equal(page.issues[0].code, "malformed_record");

  const host = createTestDocument(1440).document.createElement("div");
  host.clientHeight = 900;
  const list = { scrollTop: 0, rowHeight: 36, height: 900, focusId: null };
  const rows = Array.from({ length: 1200 }, (_, index) => ({ id: `row-${index}`, kind: "editor", text: `Row ${index}`, pos: index + 1, setsize: 1200 }));
  renderWindow(host.ownerDocument, host, list, rows, {});
  const mounted = host.querySelectorAll("[data-row]").length;
  assert.equal(mounted < 100, true);
  assert.equal(mounted > 0, true);
  const spacers = [host.children[0], host.children.at(-1)];
  assert.deepEqual(spacers.map((spacer) => spacer.getAttribute("style")), [null, null]);
  assert.deepEqual(spacers.map((spacer) => spacer.style.height), ["0px", `${(1200 - mounted) * 36}px`]);
  list.scrollTop = 4000;
  const short = rows.slice(0, 6);
  short[5].text = "unit-1200 Out";
  renderWindow(host.ownerDocument, host, list, short, {});
  assert.equal(list.scrollTop, 0);
  assert.match([...host.querySelectorAll("[data-row]")].map((row) => row.textContent).join("\n"), /unit-1200/);

});

test("a stale collection generation cannot overwrite a newer page", () => {
  const store = createStore();
  const first = startCollection(store, "units");
  assert.equal(writeCollection(store, "units", first, { total: 4, status: "ready" }), true);
  const second = startCollection(store, "units");
  assert.equal(writeCollection(store, "units", first, { total: 9 }), false);
  assert.equal(store.pages.get("units").generation, second);
  assert.equal(store.pages.get("units").total, null);
});

test('hierarchy keeps aliases and duplicates in one cluster tree and reveals searched repositories', () => {
  const units = [sample('root:overseer', 'overseer', 'overseer', 'root', null), sample('root:overseer-old', 'overseer-old', 'overseer', 'root', null), sample('project:shop:a', 'same', 'executor', 'project', 'shop'), sample('project:blog:a', 'same', 'executor', 'project', 'blog')];
  const groups = [{ id: 'folder', title: 'Web', parentId: null, link: { kind: 'folder' }, members: [] }, ...Array.from({ length: 20 }, (_, i) => ({ id: 'repo-'+i, title: 'Repo '+i, parentId: 'folder', link: { kind: 'repository' }, members: i === 0 ? ['project:shop:a', 'project:blog:a'] : [] }))];
  const state = { shown: new Map(), collapsed: new Set() }, tree = buildHierarchy(units, [], groups);
  assert.ok(tree.hidden.includes('root:overseer-old'));
  const rows = flattenVisibleHierarchy(tree, state); assert.equal(rows.filter(row => row.kind === 'cluster').length, 7);
  assert.equal(rows.filter(row => row.unit?.unit === 'same').length, 2);
  const before = JSON.stringify([...state.shown]); assert.ok(flattenVisibleHierarchy(tree, state, 'Repo 19').some(row => row.groupId === 'repo-19')); assert.equal(JSON.stringify([...state.shown]), before);
  toggleGroup(state, 'cluster:folder'); assert.equal(flattenVisibleHierarchy(tree, state).filter(row => row.kind === 'cluster').length, 1);
  revealGroup(state, 'cluster:folder', 14); assert.equal(flattenVisibleHierarchy(tree, state).filter(row => row.kind === 'cluster').length, 21);
});

test("a reporting cycle is shown and keyboard focus reaches the final row", () => {
  const cycled = [
    sample("project:loop:a", "a", "executor", "project", "loop", "project:loop:b"),
    sample("project:loop:b", "b", "executor", "project", "loop", "project:loop:a"),
  ];
  const tree = buildHierarchy(cycled);
  assert.ok(tree.cycles.length > 0);
  const rows = flattenVisibleHierarchy(tree, { shown: new Map(), collapsed: new Set() }, "");
  assert.equal(rows.some((row) => row.kind === "issue"), true);

  const list = createPagedList({ api: {}, store: createStore(), name: "units", route: "/units" });
  list.height = 900;
  const many = numberedUnits(1200).map((unit, index) => ({ id: unit.id, kind: "unit", text: unit.unit, depth: 0, pos: index + 1, setsize: 1200 }));
  const host = createHost(900);
  renderWindow(host.ownerDocument, host, list, many, {});
  assert.ok(mounted(host).length < 100);
  moveFocus(list, many, "end");
  renderWindow(host.ownerDocument, host, list, many, {});
  assert.equal(list.focusId, "project:bulk:unit-1200");
  list.height = 581;
  host.clientHeight = 293;
  host.getBoundingClientRect = () => ({ top: 0, bottom: host.clientHeight });
  const Node = host.constructor;
  Node.prototype.getBoundingClientRect = function rect() {
    if (this.getAttribute?.("data-id") === "project:bulk:unit-1200") return { top: 864, bottom: 900 };
    return { top: 0, bottom: 36 };
  };
  const endEvent = { key: "End", target: { getAttribute: () => null }, preventDefault() {} };
  for (const fn of host.listeners.get("keydown")) fn(endEvent);
  assert.equal(list.focusId, "project:bulk:unit-1200");
  assert.ok(list.scrollTop >= (1200 * list.rowHeight) - host.clientHeight);
  assert.equal(mounted(host).some((node) => node.getAttribute("data-id") === list.focusId), true);
  const app = { store: createStore(), layout: "desktop" };
  activateUnit(app, { id: "project:bulk:unit-1200" }, "keyboard");
  assert.equal(app.store.selected.unitId, "project:bulk:unit-1200");
  assert.equal(app.pendingChat, undefined);
  activateUnit(app, { id: "project:shop:executor-shop" }, "double");
  assert.equal(app.pendingCenter, "project:shop:executor-shop");
  assert.equal(app.pendingChat.create, true);
  app.layout = "phone";
  activateUnit(app, { id: "root:master" }, "double");
  assert.equal(app.pendingChat.create, false);
});

function numberedUnits(count) {
  return Array.from({ length: count }, (_item, index) => sample(
    `project:bulk:unit-${String(index + 1).padStart(4, "0")}`,
    `unit-${String(index + 1).padStart(4, "0")}`,
    "executor",
    "project",
    "bulk",
    null,
    "out",
  ));
}

function sample(id, name, role, kind, scopeName, leadId = null, status = "idle") {
  return {
    id,
    unit: name,
    role,
    scope: kind === "root" ? { kind: "root", name: null } : { kind, name: scopeName },
    leadId,
    job: null,
    context: name,
    status,
  };
}

function page(items, total = items.length, nextCursor = null) {
  return { data: { items, total, nextCursor, issues: [] } };
}

function pagedList(items) {
  const calls = [];
  const list = createPagedList({ api: {}, store: createStore(), name: "units", route: "/units" });
  list.request = async (_api, _method, _path, options) => {
    calls.push({ ...options.query });
    const start = Number(options.query.cursor ?? 0);
    const limit = Number(options.query.limit);
    const slice = items.slice(start, start + limit);
    const next = start + limit < items.length ? String(start + limit) : null;
    return page(slice, items.length, next);
  };
  return { list, calls };
}

function faultList(items, code) {
  const calls = [];
  let failed = false;
  const list = createPagedList({ api: {}, store: createStore(), name: "units", route: "/units" });
  list.request = async (_api, _method, _path, options) => {
    calls.push({ ...options.query });
    if (options.query.cursor && !failed) {
      failed = true;
      const status = code === "invalid_cursor" ? 400 : 409;
      throw new ApiError(status, code, "The page cursor failed.");
    }
    const start = Number(options.query.cursor ?? 0);
    const limit = Number(options.query.limit);
    const slice = items.slice(start, start + limit);
    const next = start + limit < items.length ? String(start + limit) : null;
    return page(slice, items.length, next);
  };
  return { list, calls };
}

function createHost(height) {
  function Node(document) {
    this.ownerDocument = document;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {};
    this.clientHeight = 0;
    this.scrollTop = 0;
    this.isConnected = true;
    this.className = "";
    this.textContent = "";
    this.tabIndex = 0;
  }
  Node.prototype.setAttribute = function setAttribute(name, value) { this.attributes.set(name, String(value)); };
  Node.prototype.getAttribute = function getAttribute(name) { return this.attributes.get(name) ?? null; };
  Node.prototype.addEventListener = function addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  };
  Node.prototype.replaceChildren = function replaceChildren(...nodes) {
    this.children = [];
    for (const node of nodes) this.children.push(node);
  };
  Node.prototype.focus = function focus() { this.ownerDocument.activeElement = this; };
  const document = { activeElement: null };
  document.createElement = () => new Node(document);
  const host = new Node(document);
  host.clientHeight = height;
  host.ownerDocument = document;
  return host;
}

function mounted(host) {
  return [...host.children].filter((node) => node.getAttribute?.("data-row") === "true");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("the bounded home QR matches its golden matrices", () => {
  const payload = "http://192.168.1.23:43123/#home=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  assert.equal(qrDigest(encodeHomeQr(payload)), "83549c0a12eb68c8716657575309cb4255bb529bfd795aebb1570b256ec34549");
  assert.equal(qrDigest(encodeHomeQr("x".repeat(106))), "28571cbdad17176449c375be5ff4484c96ab69a72384c1fbe30595e2a902a1f5");
  assert.throws(() => encodeHomeQr("x".repeat(107)), RangeError);
  assert.throws(() => encodeHomeQr("café"), RangeError);
  const expiry = updateExpiry({ enabled: true, expiresAt: "2026-10-10T12:00:01.000Z" }, Date.parse("2026-10-10T12:00:00.000Z"));
  assert.equal(expiry.remainingSeconds, 1);
  assert.equal(expiry.expired, false);
  assert.equal(updateExpiry({ enabled: true, expiresAt: "2026-10-10T12:00:00.000Z" }, Date.parse("2026-10-10T12:00:00.000Z")).expired, true);
});

test("sync snapshots, service beats, and local expiry do not extend a grant", () => {
  const synced = applySyncSnapshot({ incoming: [{ machine: "LAPTOP" }] }, {
    state: "paused",
    pendingChanges: 4,
    limits: { state: "slowing", retryAt: "2099-01-01T00:00:10.000Z", messages: { used: 40, max: 60 }, syncBytes: { used: 8, max: 50 } },
    retryAt: "2099-01-01T00:00:10.000Z",
    error: null,
  });
  assert.equal(synced.state, "paused");
  assert.equal(synced.pendingChanges, 4);
  assert.equal(synced.limits.state, "slowing");
  assert.equal(synced.incoming[0].machine, "LAPTOP");
  assert.equal(limitsLabel("slowing"), "limitsSlowing");
  assert.equal(limitsLabel("paused"), "limitsPaused");
  assert.equal(limitsLabel("normal"), "limitsNormal");
  const service = applyServiceBeat({ machine: "DESKTOP", originKind: "folder" }, { id: "LAPTOP", version: "3.0.1", state: "running", answers: true });
  assert.equal(service.machine, "LAPTOP");
  assert.equal(service.originKind, "folder");
  assert.equal(applyServiceBeat({ machine: "DESKTOP", originKind: "folder" }, "DESKTOP").originKind, "folder");
  const issues = applyIssueChange([], { issue: { path: "a", code: "bad_record", message: "Unreadable" }, resolved: false });
  assert.equal(issues.length, 1);
  assert.equal(applyIssueChange(issues, { issue: issues[0], resolved: true }).length, 0);
  const expiresAt = "2099-01-01T00:00:10.000Z";
  const now = Date.parse("2099-01-01T00:00:00.000Z");
  const state = { home: { enabled: true, expiresAt }, grant: { key: "secret", shortCode: "1234", links: [], qrPayloads: ["payload"] }, tickMs: null };
  let scheduled = null;
  armExpiry(state, now, (fn, ms) => { scheduled = { fn, ms }; return 7; }, () => {});
  assert.equal(scheduled.ms, 10000);
  assert.equal(state.grant.key, "secret");
  state.tickMs = 1000;
  armExpiry(state, now, (fn, ms) => { scheduled = { fn, ms }; return 8; }, () => {});
  assert.equal(scheduled.ms, 1000);
  assert.equal(scheduled.ms <= 10000, true);
  const expired = { home: { enabled: true, expiresAt: "2020-01-01T00:00:00.000Z" }, grant: { key: "secret", shortCode: "1", links: ["http://127.0.0.1"], qrPayloads: ["payload"] } };
  let called = false;
  armExpiry(expired, Date.parse("2020-01-01T00:00:05.000Z"), () => { called = true; return 1; }, () => {});
  assert.equal(called, false);
  assert.equal(expired.grant, null);
});

test("home grants are replaced, expired and kept out of settings storage", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const settingsFile = join(fixture.root, "Cosmic", "onem1nd", "user", "gui", "settings.json");
  const before = await readFile(settingsFile);
  const current = await request(api, "GET", "/settings");
  assert.equal(Object.hasOwn(current.data.home, "key"), false);
  assert.equal(JSON.stringify(current.data).includes(FIXTURE_HOME_KEY), false);
  await assert.rejects(saveSettings(api, "0".repeat(64), { look: "high-contrast" }), (error) => error.code === "revision_conflict");
  assert.deepEqual(await readFile(settingsFile), before);
  const paired = await askAsPhone(fixture);
  assert.equal(paired.state, "approved");
  const phone = apiFrom(`${fixture.origin}/#session=${paired.token}`);
  await assert.rejects(saveSettings(phone, current.data.revision, { language: "es" }), (error) => error.code === "phone_read_only");
  // Home access is opened by the service itself (Add a phone); no route opens it, and it hands out no key, code or link.
  await assert.rejects(request(api, "POST", "/settings/home-network", { operation: createOperation({ method: "POST", path: "/settings/home-network", body: { enabled: true } }) }), (error) => error.status === 404);
  const opened = await fixture.control.openHome(["192.168.1.23", "192.168.1.24"]);
  assert.equal(opened.status, 201);
  assert.deepEqual(opened.data.addresses.map(item => item.origin.split(":").slice(0, 2).join(":")), ["http://192.168.1.23", "http://192.168.1.24"]);
  for (const field of ["key", "shortCode", "links", "qrPayloads"]) assert.equal(Object.hasOwn(opened.data, field), false, field);
  const state = { grant: null, home: null, expectGrant: true, selected: 0 };
  noteHomeChange(state, { reason: "replaced", home: { enabled: true, openedAt: "2026-10-10T13:00:00.000Z", expiresAt: "2026-10-11T01:00:00.000Z", addresses: [], remainingSeconds: 1 } });
  assert.equal(state.grant, null);
  const closed = await fixture.control.closeHome();
  assert.equal(closed.data.enabled, false);
  assert.equal((await askAsPhone(fixture)).status, 409, "a phone cannot ask while home access is closed");
  clearGrant(state);
  const saved = await saveSettings(api, current.data.revision, { language: "es" });
  assert.equal(saved.data.settings.language, "es");
  assert.equal(saved.data.settings.look, "modern");
});

test("a failed home binding leaves no active grant", async (t) => {
  const fixture = await createGuiFixture({ scenario: "home-bind-failure" });
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  await assert.rejects(fixture.control.openHome(["192.168.1.23"]), (error) => error.code === "listener_unavailable");
  const settings = await request(api, "GET", "/settings");
  assert.equal(settings.data.home.enabled, false);
  assert.equal((await askAsPhone(fixture)).status, 409);
});

for (const reason of ["closed", "expired", "replaced"]) test(`a ${reason} home event clears the phone session without closing the desktop viewer`, async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const phone = await bootApp(fixture.phoneUrl, 390, []);
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(phone.app));
  t.after(() => dispose(desktop.app));
  await waitFor(() => phone.root.querySelector(".shell") && desktop.root.querySelector(".shell"), "The viewers did not open.");
  const desktopToken = desktop.app.api.token;
  await fixture.control.emit("home.changed", { reason, home: { enabled: false } });
  await waitFor(() => phone.root.querySelector('[data-phone-state="ended"]'), "The closed phone session did not show reopening guidance.");
  assert.equal(phone.app.api.token, null);
  assert.equal(phone.app.api.live.stopped, true);
  assert.equal(phone.root.querySelector(".shell"), null);
  assert.equal(phone.root.querySelector(".gate")?.querySelector("p")?.textContent, text(phone.app.language, 'phoneAccessEndedBody'));
  assert.equal(phone.root.querySelector('[data-home-code]'), null);
  assert.equal(phone.app.store.view, null);
  assert.equal(phone.app.store.indexes.units.size, 0);
  assert.equal(phone.app.unitList, null);
  assert.equal(phone.app.inputDrafts ?? null, null);
  assert.equal(phone.root.querySelector('[data-action="phone-new-code"]'), null, 'no code to type');
  renderShell(phone.app);
  assert.equal(phone.root.querySelector(".shell"), null);
  assert.equal(desktop.app.api.token, desktopToken);
  assert.ok(desktop.root.querySelector(".shell"));
});

// B21e third correction, item 1: the phone signs in only through the approved pairing. Signed out, the page asks the computer and
// shows the code to compare; it offers nothing to type and takes no key from a link.
test('the signed-out phone page asks the computer and offers no code entry, with or without a key in the link', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  fixture.control.holdPhones?.();
  const origin = new URL(fixture.phoneUrl).origin;
  for (const address of [`${origin}/`, `${origin}/#home=${FIXTURE_HOME_KEY}`, `${origin}/phone`]) {
    const paths = [];
    const phone = await bootWithFetch(address, 390, (input, init) => { paths.push(new URL(input).pathname); return fetch(input, init); });
    t.after(() => dispose(phone.app));
    await waitFor(() => phone.root.querySelector('[data-phone-state]') || phone.root.querySelector('.shell'), `${address}: the phone page did not open.`);
    assert.equal(phone.root.querySelector('[data-home-code]'), null, `${address}: no code to type`);
    assert.equal(phone.root.querySelector('[data-code-entry]'), null, `${address}: no code form`);
    assert.ok(phone.root.querySelector('[data-phone-state="ask"]'), `${address}: the phone asks the computer`);
    assert.equal(paths.includes('/api/v1/auth/home'), false, `${address}: nothing is exchanged`);
    assert.equal(phone.app.api.token, null);
  }
});

test('the approved pairing signs the phone in: it shows the code to compare, then opens once the computer approves', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  fixture.control.holdPhones();
  const phone = await bootWithFetch(fixture.phoneUrl, 390, (input, init) => fetch(input, init));
  t.after(() => dispose(phone.app));
  await waitFor(() => deepText(phone.root).replace(/\s/g, '').includes(FIXTURE_PHONE_CODE), 'The phone did not show the code to compare.');
  assert.equal(phone.app.api.token, null, 'nothing opens before the approval');
  fixture.control.approvePhones();
  await waitFor(() => phone.app.layout === 'phone' && phone.root.querySelector('.shell'), 'The approved phone did not open.');
  assert.equal(phone.app.store.audience, 'phone');
  assert.equal(Date.parse(phone.app.store.expiresAt) > Date.now() - 86400000 * 365, true, 'the access carries when it ends');
  const nav = renderPhone(phone.document, key => text('en', key), ['hierarchy', 'chats', 'waiting'], 'hierarchy', () => undefined, () => null);
  assert.deepEqual([...nav.querySelectorAll('[data-phone-mode]')].map(node => node.getAttribute('data-phone-mode')), ['hierarchy', 'chats', 'waiting']);
});

test('a phone shows computer guidance for push asks and ordinary controls for session.open in both languages', () => {
  const { document } = createTestDocument();
  for (const language of ['en', 'es']) {
    const t = key => text(language, key);
    const push = renderApproval(document, { id: 'push', state: 'pending', display: 'Build', desktopOnly: true }, t, () => assert.fail('Phone push action'), false, false);
    assert.equal(push.querySelectorAll('button').length, 0);
    assert.equal(push.querySelector('[data-computer-required]').textContent, t('phoneComputerRequired'));
    const session = renderApproval(document, { id: 'session', state: 'pending', action: 'session.open', pattern: { client: 'codex', machine: 'DESKTOP' }, desktopOnly: false, alwaysAllowed: false }, t, () => {}, false, false);
    assert.deepEqual(session.querySelectorAll('button').map(button => button.getAttribute('data-action')), ['deny', 'approve']);
  }
});

test('phone chat cards belong to its existing conversation, require a review note and preserve authority when widened', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const requests = [];
  const phone = await bootApp(fixture.phoneUrl, 390, [], (url, init) => requests.push({ path: new URL(url).pathname, method: init.method }));
  t.after(() => dispose(phone.app));
  await waitFor(() => phone.app.chatList?.catalog?.length, 'Phone conversations did not load.');
  const unit = phone.app.unitList.catalog.find(unit => unit.id === 'project:shop:executor-shop');
  phone.app.activeHandlers.onActivate({ id: unit.id, kind: 'unit', unit }, 'double');
  await waitFor(() => phone.root.querySelector('[data-phone-card="review"]'), 'In-place review did not load.');
  assert.equal(phone.app.activeRows.some(row => row.unit?.role === 'master'), false);
  assert.equal(requests.some(item => item.method === 'POST' && item.path === '/api/v1/chats'), false);
  const review = phone.root.querySelector('[data-task="project:shop:029"]');
  assert.equal(review.querySelector('[data-action="accept"]').disabled, false);
  assert.equal(review.querySelector('[data-action="send-back"]').disabled, true);
  typeInput(review.querySelector('[data-note]'), 'Please repeat the checks', 0, 23);
  assert.equal(review.querySelector('[data-action="send-back"]').disabled, false);
  const notReady = phone.root.querySelector('[data-task="project:shop:030"]');
  assert.equal(notReady.querySelector('[data-action="accept"]').disabled, true);
  assert.equal(notReady.querySelector('[data-action="send-back"]').disabled, true);
  phone.view.innerWidth = 1440; renderShell(phone.app);
  assert.equal(phone.root.querySelector('[data-action="approve-always"]'), null);
  assert.equal(phone.root.querySelector('[data-action="undo"]'), null);
  assert.equal(phone.root.querySelector('[data-action="mailbox"]'), null);
  const approval = (await request(phone.app.api, 'GET', '/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ecf')).data;
  await assert.rejects(answerApproval(phone.app.api, approval, 'approve-always'), { code: 'phone_read_only' });
  assert.equal((await request(phone.app.api, 'GET', `/approvals/${approval.id}`)).data.state, 'pending');
});

test("a mounted map persists a drag with the loaded revision and keeps a later in-flight drag", async (t) => {
  const fixture = await createGuiFixture(withProject());
  t.after(() => fixture.close());
  let release = null;
  let held = false;
  const patches = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (_input, init) => {
    if (init?.method !== "PATCH" || !String(init.body ?? "").includes("expectedRevision")) return;
    const body = JSON.parse(init.body);
    if (!body.nodes) return;
    const headers = init.headers ?? {};
    patches.push({ id: headers["Idempotency-Key"], body });
    if (!held) {
      held = true;
      await new Promise((resolve) => { release = resolve; });
    }
  });
  t.after(() => dispose(desktop.app));
  await until(() => desktop.app.mapState?.authoritative?.revision);
  const revision = desktop.app.mapState.authoritative.revision;
  const loaded = await request(desktop.app.api, "GET", "/layout");
  assert.equal(revision, loaded.data.revision);
  const map = desktop.app.mapState;
  // The free canvas draws no card for the person or the Overseer, so the drag moves an agent's card.
  const id = "project:shop:executor-shop";
  const origin = map.positions[id];
  queueLayoutPatch(map, id, { x: origin.x + 20, y: origin.y });
  const saving = flushLayout(map);
  await until(() => patches.length === 1);
  queueLayoutPatch(map, id, { x: origin.x + 40, y: origin.y });
  release();
  await saving;
  await until(() => patches.length === 2);
  assert.equal(patches[0].body.expectedRevision, revision);
  assert.equal(patches[0].body.nodes[id].x, origin.x + 20);
  assert.notEqual(patches[0].id, patches[1].id);
  assert.equal(patches[1].body.nodes[id].x, origin.x + 40);
  const stored = await request(desktop.app.api, "GET", "/layout");
  assert.equal(stored.data.layout.nodes[id].x, origin.x + 40);
  assert.notEqual(stored.data.revision, revision);
  assert.notEqual(patches[1].body.expectedRevision, null);
  assert.notEqual(patches[1].body.expectedRevision, revision);
});

test("phone boot never calls viewer routes and a narrow desktop token stays desktop", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  const phone = await bootApp(fixture.phoneUrl, 390, urls);
  t.after(() => dispose(phone.app));
  await until(() => phone.root.querySelector(".shell")?.getAttribute("data-layout") === "phone");
  // The reset below is applied to the store directly, without the shell's reload of its lists, so the lists finish their first read first.
  await until(() => phone.app.unitList?.catalog?.some((unit) => unit.id === "root:overseer"));
  const beforeReset = urls.length;
  await applyReset(phone.app.store, phone.app.api);
  assert.equal(phone.app.store.paused, false);
  assert.equal(phone.app.store.failure, null);
  assert.equal(urls.slice(beforeReset).some((url) => url.includes("/viewer")), false);
  assert.equal(phone.app.embed ?? null, null);
  assert.equal(phone.view.innerWidth, 390);
  navigate(phone.app, "map");
  navigate(phone.app, "blueprint");
  navigate(phone.app, "settings");
  assert.equal(phone.app.mode, "hierarchy");
  // The phone page (B21e) has two tabs, Chats and Waiting, and no modes: Blueprint, Void and the map stay on the computer.
  assert.equal(phone.root.querySelectorAll(".mode").length, 0);
  assert.equal(phone.root.querySelector("[data-action='new-cluster']"), null);
  assert.equal(phone.root.querySelector("[aria-label='Settings']"), null);
  assert.equal(phone.root.querySelector(".stage"), null);
  assert.equal((phone.root.textContent ?? "").includes("This screen is not ready yet."), false);
  const overseer = phone.app.unitList.catalog.find((unit) => unit.id === "root:overseer");
  phone.app.activeHandlers.onActivate({ id: overseer.id, kind: "unit", unit: overseer }, "double");
  await until(() => phone.app.phoneChatNote === true);
  assert.equal(phone.root.querySelector("[data-phone-chat='required']")?.textContent, "A desktop conversation is required.");
  const executor = phone.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  phone.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await until(() => phone.root.querySelector("[data-composer]") && phone.app.thread?.chat?.members?.includes(executor.id));
  assert.equal(phone.root.querySelector("[data-action='pin']"), null);
  await until(() => phone.app.inspectorData?.unitId === executor.id);
  phone.app.waitingList.height = 20000;
  navigate(phone.app, "waiting");
  // Waiting on the phone lists the asks; a review is answered in the conversation it belongs to (B21e).
  await until(() => phone.root.querySelector("[data-phone-waiting]")?.querySelector("[data-kind='review']"));
  navigate(phone.app, "chats");
  phone.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await until(() => phone.root.querySelector("[data-task='project:shop:029']")?.querySelector("[data-action='accept']"));
  const review = phone.root.querySelector("[data-task='project:shop:029']");
  assert.equal(review?.querySelector("[data-action='accept']")?.disabled, false);
  assert.equal(review?.querySelector("[data-action='send-back']")?.disabled, true);
  typeInput(review.querySelector('[data-note]'), 'Needs another pass', 0, 18);
  assert.equal(review.querySelector('[data-action="send-back"]').disabled, false);
  assert.equal(phone.root.querySelector("[data-task='project:shop:030'] [data-action='accept']")?.disabled ?? true, true, 'a task that is not reviewable cannot be accepted');
  assert.equal(phone.root.querySelector("[data-action='undo']"), null);
  assert.equal(phone.root.querySelector("[data-action='revoke-grant']"), null);
  phone.view.innerWidth = 1440;
  renderShell(phone.app);
  assert.equal(phone.root.querySelector(".shell").getAttribute("data-layout"), "phone");

  const directId = deterministicUuid(["direct-chat", ["project:shop:executor-shop", "root:master"].sort()]);
  const message = createOperation({
    method: "POST",
    path: "/chats/:chatId/messages",
    params: { chatId: directId },
    body: { body: "On my way", subject: "", replyTo: null, attachments: [], priority: "normal" },
  });
  await request(phone.app.api, "POST", message.path, { operation: message });
  await retryOperation(phone.app.api, message);
  const returning = (await request(phone.app.api, "GET", "/tasks/:taskId", { params: { taskId: "project:shop:030" } })).data;
  await assert.rejects(changeTaskStatus(phone.app.api, returning, "open", "Needs another pass"), (error) => error.code === "phone_read_only");
  await changeTaskStatus(phone.app.api, (await request(phone.app.api, "GET", "/tasks/:taskId", { params: { taskId: "project:shop:029" } })).data, "done");
  const mailboxOperation = createOperation({
    method: "POST",
    path: "/mailboxes/:unitId/messages",
    params: { unitId: "root:master" },
    body: { body: "Seen from the phone", subject: "", replyTo: null, attachments: [], priority: "normal" },
  });
  const mailbox = await request(phone.app.api, "POST", mailboxOperation.path, { operation: mailboxOperation });
  await markMailboxRead(phone.app.api, "root:master", [mailbox.data.id]);
  const agentMail = createOperation({
    method: "POST",
    path: "/mailboxes/:unitId/messages",
    params: { unitId: "project:shop:executor-shop" },
    body: { body: "From the phone", subject: "", replyTo: null, attachments: [], priority: "normal" },
  });
  const agentMessage = await request(phone.app.api, "POST", agentMail.path, { operation: agentMail });
  assert.equal(agentMessage.data.body, "From the phone");
  await assert.rejects(markMailboxRead(phone.app.api, "project:shop:executor-shop", [agentMessage.data.id]), (error) => error.code === "phone_read_only");
  const approval = (await request(phone.app.api, "GET", "/approvals/e80a0bf9-8fb4-4d64-9527-04524c9a2ecf")).data;
  await answerApproval(phone.app.api, approval, "approve");
  await delay(200);
  assert.equal(urls.some((url) => url.includes("/viewer")), false);

  const denied = [
    ["POST", "/units", {}],
    ["PUT", "/units/:unitId/lead", { unitId: "root:overseer" }],
    ["POST", "/units/:unitId/session", { unitId: "root:overseer" }],
    ["POST", "/sessions/:sessionId/stop", { sessionId: "00000000-0000-4000-8000-000000000000" }],
    ["PATCH", "/layout", {}],
    ["POST", "/chats", {}],
    ["PATCH", "/chats/:chatId", { chatId: directId }],
    ["PATCH", "/settings", {}],
    ["DELETE", "/units/:unitId/approval-grants/:grantId", { unitId: "project:shop:executor-shop", grantId: "f605f169-8686-4a88-a213-7ca19703fd41" }],
    ["POST", "/tasks/:taskId/undo", { taskId: "project:shop:027" }],
    ["POST", "/editors/register", {}],
    ["POST", "/editors/:resourceId/comments", { resourceId: "missing" }],
    ["POST", "/void/texts/:resourceId/proposals/:proposalId/answer", { resourceId: "missing", proposalId: "missing" }],
    ["POST", "/watch", {}],
    ["PATCH", "/viewer", {}],
    ["POST", "/blueprint/boards", {}],
    ["POST", "/editors/:resourceId/assets", { resourceId: "missing" }],
  ];
  for (const [method, path, params] of denied) {
    const operation = createOperation({ method, path, params, body: {} });
    await assert.rejects(request(phone.app.api, method, operation.path, { operation }), (error) => error.status === 403 && error.code === "phone_read_only", `${method} ${path}`);
  }
  await assert.rejects(request(phone.app.api, "GET", "/viewer"), (error) => error.status === 403 && error.code === "phone_read_only");
  const closed = (await request(phone.app.api, "GET", "/tasks/:taskId", { params: { taskId: "project:shop:026" } })).data;
  await assert.rejects(changeTaskStatus(phone.app.api, closed, "closed"), (error) => error.code === "phone_read_only");

  const desktopUrls = [];
  const desktop = await bootApp(fixture.desktopUrl, 390, desktopUrls);
  t.after(() => dispose(desktop.app));
  await until(() => desktop.root.querySelector(".shell")?.getAttribute("data-layout") === "desktop");
  assert.equal(desktop.view.innerWidth, 390);
  assert.equal(shellLayout(desktop.app.store.capabilities), "desktop");
});

test("embedded viewers accept only their parent and logout is idempotent", async (t) => {
  const parent = fakeParent();
  const other = fakeParent();
  const calls = [];
  const channel = startEmbedChannel({
    embedded: true,
    hostOrigin: "http://127.0.0.1:9",
    viewerId: "viewer-a",
    capabilities: DESKTOP,
  }, {
    patchViewer: async (body) => { calls.push(body); },
    logout: async () => { calls.push("logout"); },
  }, parent.transport);
  const sibling = startEmbedChannel({
    embedded: true,
    hostOrigin: "http://127.0.0.1:9",
    viewerId: "viewer-b",
    capabilities: DESKTOP,
  }, {
    patchViewer: async (body) => { calls.push(["b", body]); },
    logout: async () => { calls.push("logout-b"); },
  }, other.transport);
  publishReady(channel);
  publishDirty(channel, 1);
  assert.deepEqual(parent.parent.sent.data, {
    contract: "hivem1nd-embed-v1", // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    viewerId: "viewer-a",
    type: "dirty",
    value: true,
  });
  assert.equal(parent.parent.sent.origin, "http://127.0.0.1:9");
  publishReady(sibling);
  assert.equal(other.parent.sent.data.viewerId, "viewer-b");
  assert.equal(parent.parent.sent.data.viewerId, "viewer-a");
  const forged = [
    { source: other.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-a", type: "set-look", value: "modern" } }, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    { source: parent.parent, origin: "https://evil.example", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-a", type: "set-look", value: "modern" } }, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    { source: parent.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-b", type: "set-look", value: "modern" } }, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    { source: parent.parent, origin: "http://127.0.0.1:9", data: { contract: "other", viewerId: "viewer-a", type: "set-look", value: "modern" } },
    { source: parent.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-a", type: "set-look", value: "neon" } }, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    { source: parent.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-a", type: "close", value: false } }, // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  ];
  for (const event of forged) await handleParentMessage(channel, event);
  assert.deepEqual(calls, []);
  await handleParentMessage(channel, { source: parent.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-a", type: "set-language", value: "es" } }); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  await handleParentMessage(sibling, { source: other.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-b", type: "set-look", value: "high-contrast" } }); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  assert.deepEqual(calls[0], { language: "es" });
  assert.deepEqual(calls[1], ["b", { look: "high-contrast" }]);
  await handleParentMessage(channel, { source: parent.parent, origin: "http://127.0.0.1:9", data: { contract: "hivem1nd-embed-v1", viewerId: "viewer-a", type: "close", value: null } }); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  assert.equal(calls.at(-1), "logout");
  disposeEmbed(channel);
  publishDirty(channel, false);
  assert.equal(parent.parent.sent.data.type, "dirty");
  assert.equal(parent.parent.sent.data.value, true);

  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const secret = await bootstrapSecret(fixture.root);
  const first = await localViewer(fixture, secret, { look: null, language: null });
  const second = await localViewer(fixture, secret, { look: "modern", language: "en" });
  const left = apiFrom(first.url);
  const right = apiFrom(second.url);
  await request(left, "POST", "/watch", { operation: createOperation({ method: "POST", path: "/watch", body: { unitId: "root:master" } }) });
  assert.equal(fixture.control.watchCount(), 1);
  const patched = await request(left, "PATCH", "/viewer", {
    operation: createOperation({ method: "PATCH", path: "/viewer", body: { look: "high-contrast", language: "es", dirty: true } }),
  });
  assert.equal(patched.data.look, "high-contrast");
  assert.equal(patched.data.dirty, true);
  const untouched = await request(right, "GET", "/viewer");
  assert.equal(untouched.data.viewerId, second.viewerId);
  assert.equal(untouched.data.look, "modern");
  assert.equal(untouched.data.dirty, false);
  const settings = await request(apiFrom(fixture.desktopUrl), "GET", "/settings");
  assert.equal(settings.data.settings.look, "modern");
  assert.equal(settings.data.settings.language, "en");
  const gone = await logout(left);
  assert.equal(gone.status, 204);
  assert.equal(left.token, null);
  assert.equal(fixture.control.watchCount(), 0);
  let fetched = false;
  left.fetch = async () => { fetched = true; throw new Error("logout fetched twice"); };
  assert.equal((await logout(left)).status, 204);
  assert.equal(fetched, false);
  assert.equal((await request(right, "GET", "/viewer")).data.viewerId, second.viewerId);
  await assert.rejects(request(apiFrom(first.url), "POST", "/sessions/none/stop", {
    operation: createOperation({ method: "POST", path: "/sessions/none/stop", body: {} }),
  }), (error) => error.status === 401);
});

test("session, approval and grant outcomes use the contract events", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, urls);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === "project:shop:executor-shop"), "The unit list did not load.");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === executor.id, "The inspector did not open.");
  const overseer = (await request(desktop.app.api, "GET", "/units/:unitId", { params: { unitId: "root:overseer" } })).data;
  const started = await startSession(desktop.app.api, overseer, "cursor", null, null, { runMode: "chat" });
  await waitFor(() => desktop.app.sessionRequestId === started.data.requestId && noteText(desktop) === "The session is queued.", "The session request event did not arrive.");
  await fixture.control.patchSession(started.data.requestId, "failed", "launch_ambiguous");
  const beforeReset = urls.length;
  const firstMark = desktop.app.trackedAt ?? 0;
  await fixture.control.emit("stream.reset", { reason: "service_restarted", cursor: "0" });
  await waitFor(() => (desktop.app.trackedAt ?? 0) > firstMark && noteText(desktop) === text('en', 'launchAmbiguous') && urls.slice(beforeReset).some((url) => url.includes(`/session-requests/${started.data.requestId}`)), "The session request was not reread.");

  const pendingId = "e80a0bf9-8fb4-4d64-9527-04524c9a2ecf";
  const approvalCard = () => desktop.root.querySelector(`.card[data-approval="${pendingId}"]`);
  click(approvalCard()?.querySelector("[data-action='deny']"));
  await waitFor(() => desktop.app.answerId && noteText(desktop) === "Answer queued.", "The queued denial was not shown.");
  assert.notEqual(noteText(desktop), "Approved");
  assert.equal(approvalCard()?.getAttribute("data-approval-state"), "answering");
  const beforeAnswer = urls.length;
  const answerMark = desktop.app.trackedAt ?? 0;
  await fixture.control.emit("stream.reset", { reason: "cursor_expired", cursor: "0" });
  await waitFor(() => (desktop.app.trackedAt ?? 0) > answerMark && urls.slice(beforeAnswer).some((url) => url.includes(`/approvals/${pendingId}/answers/${desktop.app.answerId}`)), "The answer was not reread.");
  await fixture.control.settleAnswer(desktop.app.answerId, "applied");
  await waitFor(() => noteText(desktop) === "Denied" && approvalCard()?.getAttribute("data-approval-state") === "denied", "The denial was labeled as an approval.");
  assert.equal(urls.some((url) => url.includes("/waiting")), true);
  assert.equal(urls.some((url) => url.includes("/approval-grants")), true);

  const grantId = "f605f169-8686-4a88-a213-7ca19703fd41";
  click(desktop.root.querySelector(`[data-grant="${grantId}"]`));
  await waitFor(() => desktop.app.revocationRequestId, "The revocation was not tracked.");
  await fixture.control.settleRevocation(desktop.app.revocationRequestId);
  await waitFor(() => desktop.root.querySelector(`[data-grant="${grantId}"]`) == null && noteText(desktop) === "The grant was revoked.", "The revoked grant stayed in the inspector.");

  const extraId = "11111111-1111-4111-8111-111111111111";
  const sample = desktop.app.inspectorData.approvals[0];
  await fixture.control.emit("approval.requested", { approval: { ...sample, id: extraId, display: "Extra request", state: "pending" } });
  await waitFor(() => desktop.root.querySelector(`[data-approval="${extraId}"]`), "The requested approval did not appear.");
});

test("Enter in the composer sends the message and Shift+Enter does not", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length > 1, "The chat list did not load.");
  navigate(desktop.app, "chats");
  const [first] = desktop.app.chatList.catalog;
  desktop.app.activeHandlers.onActivate({ id: first.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === first.id && desktop.root.querySelector("[data-composer]"), "The chat did not open.");
  const press = (key, shiftKey = false) => { for (const handler of desktop.root.querySelector("[data-composer]").listeners.get("keydown") ?? []) handler({ key, shiftKey, isComposing: false, preventDefault() {} }); };
  typeInput(desktop.root.querySelector("[data-composer]"), "Sent with Enter", 15, 15);
  press("Enter", true);
  assert.equal(desktop.root.querySelector("[data-composer]").value, "Sent with Enter", "Shift+Enter keeps the text");
  press("Enter");
  await waitFor(() => desktop.app.thread?.messages?.some((message) => message.body === "Sent with Enter") && desktop.root.querySelector("[data-composer]")?.value === "", "Enter did not send the message.");
});

test("R13 Send back confirms in its dialog and incoming renders keep chat text and return notes", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length > 1, "The chat list did not load.");
  navigate(desktop.app, "chats");
  const [first, second] = desktop.app.chatList.catalog;
  desktop.app.activeHandlers.onActivate({ id: first.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === first.id && desktop.root.querySelector("[data-composer]"), "The first chat did not open.");
  typeInput(desktop.root.querySelector("[data-composer]"), "Unsent hello", 6, 11);
  await fixture.control.emit("service.changed", { machine: "DESKTOP" });
  await waitFor(() => desktop.root.querySelector("[data-composer]")?.value === "Unsent hello", "The unsent chat text was erased.");
  const restored = desktop.root.querySelector("[data-composer]");
  assert.equal(desktop.document.activeElement, restored);
  assert.equal(restored.selectionStart, 6);
  assert.equal(restored.selectionEnd, 11);
  desktop.app.activeHandlers.onActivate({ id: second.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === second.id && desktop.root.querySelector("[data-composer]")?.value === "", "The second chat reused the first draft.");
  typeInput(desktop.root.querySelector("[data-composer]"), "Second draft", 0, 6);
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-composer]").value, "Second draft");
  desktop.app.activeHandlers.onActivate({ id: first.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === first.id && desktop.root.querySelector("[data-composer]")?.value === "Unsent hello", "The first draft was lost while switching chats.");
  click(desktop.root.querySelector("[data-action='send']"));
  await waitFor(() => desktop.app.thread?.chat?.id === first.id && desktop.root.querySelector("[data-composer]")?.value === "", "The sent chat draft remained.");

  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.root.querySelector("[data-note='project:shop:030']"), "The return note did not appear.");
  typeInput(desktop.root.querySelector("[data-note='project:shop:030']"), "Needs another pass", 6, 13);
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-note='project:shop:030']").value, "Needs another pass");
  assert.equal(desktop.root.querySelector("[data-note='project:shop:030']").selectionStart, 6);
  click(desktop.root.querySelector("[data-task='project:shop:030']")?.querySelector("[data-action='send-back']"));
  const sendBack = desktop.document.querySelector('dialog');
  assert.equal(sendBack.querySelector('h2').textContent, text('en', 'sendBackTaskTitle'));
  assert.equal(desktop.root.querySelector("[data-note='project:shop:030']").value, "Needs another pass");
  click(sendBack.querySelector('button.primary'));
  await waitFor(() => desktop.root.querySelector("[data-note='project:shop:030']")?.value === "", "The sent return note remained.");
});

test("visible sent lines do not acknowledge the recipient and agents have no separate mailbox surface", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, urls);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, "The chat list did not load.");
  navigate(desktop.app, "chats");
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === chat.id && desktop.root.querySelector("[data-composer]"), "The chat did not open.");
  typeInput(desktop.root.querySelector("[data-composer]"), "Visible line", 0, 12);
  click(desktop.root.querySelector("[data-action='send']"));
  await waitFor(() => desktop.app.thread.messages.some(message => message.body === 'Visible line' && !message.pending), 'The send did not settle.');
  assert.equal(desktop.app.thread.messages.find(message => message.body === 'Visible line').read, false);

  const transcript = desktop.root.querySelector(".transcript");
  transcript._scrollHeight = transcript.clientHeight + 80;
  transcript.scrollTop = 0;
  desktop.app.thread.nearBottom = false;
  for (const handler of transcript.listeners.get("scroll") ?? []) handler();
  assert.equal(desktop.app.thread.nearBottom, false);
  await fixture.control.emit("message.created", {
    chatId: chat.id,
    mailboxId: null,
    message: { id: "away-from-bottom", body: "Away from the bottom", timestamp: "2099-01-01T00:00:00.000Z", read: false },
  });
  await waitFor(() => desktop.root.querySelector("[data-new-messages]")?.textContent === "New messages", "A message away from the bottom was treated as visible.");

  const mailboxReads = () => urls.filter((url) => /\/mailboxes\/[^ ?]+\/read/.test(url)).length;
  const beforeReads = mailboxReads();
  assert.equal(desktop.root.querySelector("[data-action='mailbox']"), null);
  assert.equal(desktop.root.querySelector('[data-mailbox-view]'), null);
  assert.equal(mailboxReads(), beforeReads);

  const phoneUrls = [];
  const phone = await bootApp(fixture.phoneUrl, 390, phoneUrls);
  t.after(() => dispose(phone.app));
  await waitFor(() => phone.app.chatList?.catalog?.length, "The phone chat list did not load.");
  click(phone.root.querySelector("[data-phone-mode='chats']"));
  const phoneChat = phone.app.chatList.catalog[0];
  phone.app.activeHandlers.onActivate({ id: phoneChat.id, kind: "chat" }, "double");
  await waitFor(() => phone.root.querySelector('[data-composer]'), 'The phone conversation did not open.');
  assert.equal(phone.root.querySelector('[data-action="mailbox"]'), null);
  assert.equal(phone.root.querySelector('[data-mailbox-view]'), null);
  assert.equal(phone.root.querySelector("[data-action='mark-read']"), null);
  assert.equal(phoneUrls.some((url) => /\/mailboxes\/[^ ?]+\/read/.test(url)), false);
});

test("R13 a review opened from Waiting is answered on its ask card in the agent's conversation, with a toast and quiet Undo", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.asks?.items?.some(item => item.taskId === "project:shop:029"), "The review task did not load.");
  chooseFromBarMenu(desktop, 'waiting');
  const row = () => desktop.root.querySelector("[data-waiting-panel]")?.querySelector("[data-waiting-item='review:project:shop:029']");
  await waitFor(row, "The review row did not appear.");
  click(row());
  // B21a: Waiting opens the conversation of the agent that delivered the task, with that ask in front.
  const card = () => desktop.root.querySelector(".card[data-task='project:shop:029'][data-ask-shape='review']");
  await waitFor(() => desktop.app.inspectorData?.unitId === "project:shop:executor-shop" && card()?.querySelector("[data-action='accept']") && card().getAttribute("hidden") === null, "The review did not open in its conversation.");
  assert.equal(desktop.app.waitingOpen, false);
  click(card().querySelector("[data-action='accept']"));
  await waitFor(() => desktop.app.activity.get("task:project:shop:029")?.phase === "success", "Task acceptance did not settle.");
  assert.equal(deepText(desktop.root.querySelector('[data-map-toast]')).includes(text('en', 'taskAccepted')), true);
  assert.match(desktop.root.querySelector('[data-action="map-undo"]').className, /ghost/);
  assert.equal((await request(desktop.app.api, "GET", "/tasks/project%3Ashop%3A029")).data.status, "done");
  clickAction(desktop.root, 'map-undo');
  await waitFor(() => desktop.app.store.indexes.tasks.get("project:shop:029").status === "review", "Undo did not settle.");
  assert.equal(desktop.app.store.indexes.tasks.get("project:shop:029").status, "review");
});

test("waiting opens from either navigation surface and refreshes without a selected unit", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.waitingList?.status === "ready" || desktop.app.waitingList?.status === "empty", "Waiting did not load.");
  // The desktop opens on the Overseer's conversation; no other agent is selected. The phone below keeps no selection.
  assert.equal(desktop.app.store.selected.unitId, "root:overseer");
  const pending = desktop.app.waitingList.items.find((item) => item.approvalId === "e80a0bf9-8fb4-4d64-9527-04524c9a2ecf");
  assert.ok(pending);
  assert.ok(desktop.root.querySelector("[data-action='waiting']"), "the Map bar counts what waits");
  chooseFromBarMenu(desktop, "waiting");
  const executorRow = () => desktop.root.querySelector("[data-waiting-panel]")?.querySelector("[data-waiting-item][data-unit='project:shop:executor-shop']");
  await waitFor(executorRow, "The waiting list did not open.");
  assert.ok(desktop.root.querySelector(".map"), "the Map stays beside Waiting");
  assert.equal(desktop.root.querySelector("[data-waiting-surface]"), null);
  click(executorRow());
  // B21a: the row opens the conversation, where the permission is the ask card in front.
  await waitFor(() => desktop.app.inspectorData?.unitId === "project:shop:executor-shop" && desktop.root.querySelector(".card[data-approval='e80a0bf9-8fb4-4d64-9527-04524c9a2ecf']")?.querySelector("[data-action='approve']"), "The approval action was not offered.");
  assert.equal(desktop.app.waitingOpen, false);
  navigate(desktop.app, "settings");
  assert.equal(desktop.root.querySelector("[data-settings]") != null, true);
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null);
  navigate(desktop.app, "map");
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null, "any mode change, the Map included, closes Waiting");
  assert.equal(desktop.app.waitingOpen, false);

  desktop.app.embeddedHost = { embeddedUpdate() {} };
  for (const mode of ["settings", "blueprint", "document"]) {
    navigate(desktop.app, mode);
    // Board change (P1): the Settings bar has no Pending button (dv-kit.mjs:207); there Waiting is the menu's entry.
    if (mode === "settings") {
      assert.equal(desktop.root.querySelector("[data-action='waiting']"), null);
      chooseFromBarMenu(desktop, "waiting");
    } else {
      assert.equal(desktop.root.querySelector("[data-action='waiting']").getAttribute("aria-pressed"), "false");
      click(desktop.root.querySelector("[data-action='waiting']"));
    }
    await waitFor(() => desktop.root.querySelector("[data-waiting-panel]"), `Waiting did not open from ${mode}.`);
    assert.equal(desktop.app.mode, "map");
    assert.equal(desktop.app.waitingOpen, true);
    assert.ok(desktop.root.querySelector("[data-action='waiting']"), "back on the Map the bar still counts what waits");
  }

  const phone = await bootApp(fixture.phoneUrl, 390, []);
  t.after(() => dispose(phone.app));
  await waitFor(() => phone.app.waitingList?.items?.some((item) => item.approvalId === pending.approvalId), "The phone waiting list did not load.");
  assert.equal(phone.app.store.selected.unitId, null);
  const before = phone.app.store.view?.counts?.waiting ?? 0;
  const approval = (await request(phone.app.api, "GET", "/approvals/:approvalId", { params: { approvalId: pending.approvalId } })).data;
  const answered = await answerApproval(phone.app.api, approval, "approve");
  await fixture.control.settleAnswer(answered.data.answerId, "applied");
  await waitFor(() => phone.app.store.selected.unitId === null && (phone.app.store.view?.counts?.waiting ?? before) < before, "The waiting total did not refresh without a selected unit.");
  phone.app.waitingList.height = 20000;
  click(phone.root.querySelector("[data-phone-mode='waiting']"));
  await waitFor(() => phone.root.querySelector("[data-phone-waiting]")?.querySelector("[data-kind='review']"), "Phone Waiting did not open its own list.");
  assert.equal(phone.app.store.selected.unitId, null);
  // A row opens the conversation the review belongs to, where it is answered (B21e).
  click(phone.root.querySelector("[data-phone-waiting]").querySelector("[data-kind='review']"));
  await waitFor(() => phone.root.querySelector("[data-phone-card='review']")?.querySelector("[data-action='accept']"), "The phone review action was hidden.");
  assert.equal(phone.root.querySelector("[data-phone-card='review']")?.querySelector("[data-action='undo']"), null);
});

function clickEvent(node, event) {
  const payload = { preventDefault() {}, target: event.target ?? node, offsetX: event.offsetX ?? 0, offsetY: event.offsetY ?? 0 };
  for (const handler of node?.listeners?.get("click") ?? []) handler(payload);
}

function textNodes(node, found = []) {
  if (node?.tag === "#text") found.push(node);
  for (const child of node?.children ?? []) textNodes(child, found);
  return found;
}

// This is the current mounted inventory, not a sweep over arbitrary DOM data.
// Record content and technical commands are exceptions at their owning elements;
// buttons, hints, accessible names and live regions still enter the copy gate.
function mountedVisibleCopy(booted) {
  const { document, app } = booted;
  const ownData = new Set();
  const prefixes = new Set();
  const own = (selector) => { for (const node of document.querySelectorAll(selector)) ownData.add(node); };
  own("[data-message], [data-mailbox-message], [data-mailbox-detail], .comment-text, .comment-author, .bubble-meta, .chat-members, [data-grant-action], [data-grant-pattern], [data-chip], [data-board-target], [data-lead-choice], [data-mailbox-unit]");
  own(".row-unit, .row-chat, .row-group, .row-issue, .row-editor, .unit-card h3");
  // The fixture selector implements single element selectors, so relational
  // exceptions are resolved from each actual record container.
  for (const card of document.querySelectorAll(".unit-card")) {
    for (const node of card.children) {
      if (node.tag === "h3") ownData.add(node);
      if (node.tag === "p") prefixes.add(node);
    }
  }
  for (const facts of document.querySelectorAll("[data-unit-facts]")) {
    facts.children.forEach((node, index) => (index < 6 ? prefixes : ownData).add(node));
  }
  for (const card of document.querySelectorAll("[data-approval], [data-task], [data-task-detail]")) {
    for (const node of card.children) {
      if (node.tag === "h3" || node.tag === "p" && !node.getAttribute("data-requirements") && !node.getAttribute("data-approved-by")) ownData.add(node);
    }
  }
  for (const node of document.querySelectorAll("[data-requirements], [data-approved-by]")) prefixes.add(node);
  for (const node of document.querySelectorAll(".map-label")) {
    if (!String(node.parent?.className).includes("empty-master")) ownData.add(node);
  }
  const entries = [];
  const visit = (node, identity, recordText = false) => {
    if (node.getAttribute?.("aria-hidden") === "true" || node.getAttribute?.("hidden") != null) return;
    if (node.getAttribute?.("data-secret") != null || node.getAttribute?.("data-void") != null || node.getAttribute?.("data-screen") != null) return;
    const action = node.getAttribute?.("data-action");
    const where = action ? `${identity}[data-action=${action}]` : identity;
    let value = node.textContent ?? "";
    if (ownData.has(node) || recordText && node.tag === "#text") value = "";
    if (prefixes.has(node)) value = value.split(": ")[0];
    if (node.getAttribute?.("data-opening-cause") != null && app?.selectedFolder) value = value.replace(app.selectedFolder, "");
    const title = node.getAttribute?.("data-editor-title");
    if (title) value = value.replace(title, "");
    if (value.trim()) entries.push([`${where}.text`, value]);
    for (const name of ["aria-label", "title", "placeholder", "alt"]) {
      const label = node.getAttribute?.(name);
      if (label) entries.push([`${where}.${name}`, label]);
    }
    (node.children ?? []).forEach((child, index) => visit(child, `${where}/${child.tag}[${index}]`, ownData.has(node)));
  };
  visit(document.body, "body");
  return entries;
}

test("mounted copy exceptions belong to records and never hide nearby product labels", () => {
  const { document, root } = createTestDocument(1440);
  const command = document.createElement("p");
  command.setAttribute("data-grant-pattern", "true");
  command.textContent = "printf 'tu mente' --mind-path C:/fixtures/mind/keep";
  root.append(command);
  const content = document.createElement("div");
  content.setAttribute("data-void", "true");
  content.textContent = "Tu mente: vos podés escribir esto.";
  root.append(content);
  const booted = { document, app: {} };
  assertVisibleCopy("es", mountedVisibleCopy(booted));
  const button = document.createElement("button");
  button.setAttribute("data-action", "retry");
  button.textContent = "Revisá tu mente";
  root.append(button);
  assert.throws(() => assertVisibleCopy("es", mountedVisibleCopy(booted)), /data-action=retry/);
  assert.equal(command.textContent, "printf 'tu mente' --mind-path C:/fixtures/mind/keep");
  assert.equal(content.textContent, "Tu mente: vos podés escribir esto.");
});

for (const language of ["en", "es"]) test(`current mounted ${language} states use M1ND and neutral product copy`, async (t) => {
  const fixture = await createGuiFixture({ scenario: language === "es" ? "spanish" : "standard" });
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  const inventory = new Map();
  const capture = (state, booted = desktop) => {
    booted.app.language = language;
    renderShell(booted.app);
    const entries = mountedVisibleCopy(booted);
    assert.ok(entries.length > 3, `${state}: the mounted copy inventory was empty`);
    assertVisibleCopy(language, entries.map(([where, value]) => [`${state} ${where}`, value]));
    inventory.set(state, entries.length);
  };
  capture("Map and Hierarchy");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === executor.id && desktop.app.thread?.messages?.length, "The copy inventory did not open the unit and its chat.");
  const message = desktop.app.thread.messages[0];
  const userContent = "Tu mente: vos podés usar mind y --mind-path C:/fixtures/mind/keep.";
  message.body = userContent;
  capture("Chat, unit, session, approvals and task review");
  assert.equal(message.body, userContent);
  const always = desktop.root.querySelector("[data-action='approve-always']");
  assert.ok(always);
  // Board change (P3, 5-1a): Always is a button of its own, reading "Always" / "Siempre".
  assert.equal(always.textContent, language === "es" ? "Siempre" : "Always");
  chooseFromBarMenu(desktop, 'waiting');
  await waitFor(() => desktop.root.querySelector("[data-waiting-panel]"), "The copy inventory did not open Waiting.");
  capture("Waiting");
  // New cluster is an entry of the canvas menu now.
  chooseFromCanvasMenu(desktop, 'new-cluster');
  await waitFor(() => desktop.document.querySelector("[data-start-dialog='cluster']"), "The copy inventory did not open the unit form.");
  capture("New cluster form");
  desktop.document.querySelector("dialog[open]").close();
  chooseFromBarMenu(desktop, 'waiting');
  const idle = desktop.app.unitList.catalog.find((unit) => unit.id === "root:adjutant");
  desktop.app.activeHandlers.onActivate({ id: idle.id, kind: "unit", unit: idle }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === idle.id && desktop.root.querySelector("[data-action='start-session']"), "The copy inventory did not open an agent that can start.");
  click(desktop.root.querySelector("[data-action='start-session']"));
  await waitFor(() => desktop.document.querySelector("[data-form='session']"), "The copy inventory did not open the session form.");
  capture("Session form");
  desktop.document.querySelector("dialog[open]").close();
  navigate(desktop.app, "settings");
  await waitFor(() => desktop.root.querySelector("[data-settings]"), "The copy inventory did not open Settings.");
  capture("Settings and service");
  const phone = await bootApp(fixture.phoneUrl, 390, []);
  t.after(() => dispose(phone.app));
  await waitFor(() => phone.app.unitList?.catalog?.some((unit) => unit.id === executor.id), "The phone list did not load.");
  capture("Phone Hierarchy", phone);
  const phoneUnit = phone.app.unitList.catalog.find((unit) => unit.id === executor.id);
  phone.app.activeHandlers.onActivate({ id: phoneUnit.id, kind: "unit", unit: phoneUnit }, "double");
  await waitFor(() => phone.app.thread?.messages?.length, "The copy inventory did not open the phone chat.");
  capture("Phone chat", phone);
  navigate(phone.app, "waiting");
  capture("Phone Waiting", phone);
  await fixture.control.emit("home.changed", { reason: "expired", home: { enabled: false } });
  await waitFor(() => phone.root.querySelector('[data-phone-state="ended"]'), "The copy inventory did not end phone access.");
  capture("Phone access ended and pairing", phone);
  // The phone's ask (B21e): the only way a phone signs in, held here at the code to compare.
  fixture.control.holdPhones();
  const asking = await bootWithFetch(fixture.phoneUrl, 390, (input, init) => fetch(input, init));
  t.after(() => dispose(asking.app));
  await waitFor(() => asking.root.querySelector("[data-verification]"), "The copy inventory did not show the phone's ask.");
  capture('Phone pairing', asking);
  const first = await createGuiFixture({ scenario: "first-run" });
  t.after(() => first.close());
  const empty = await bootApp(first.desktopUrl, 1440, []);
  t.after(() => dispose(empty.app));
  capture("Empty M1ND", empty);
  empty.app.bootReading = true;
  capture("Reading M1ND", empty);
  empty.app.bootReading = false;
  empty.app.bootFailed = true;
  empty.app.selectedFolder = "C:/fixtures/mind/keep";
  empty.app.bootError = new ApiError(0, "timeout", text(language, "requestTimeout"));
  capture("Unreadable M1ND", empty);
  assert.equal(inventory.size, 14);
});

test("unit forms use machines, session forms use the stored runtime, and the inspector shows the contract facts", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, urls, async (input, init) => {
    if (!init?.body || (init.method !== "POST" && init.method !== "PUT")) return;
    writes.push({ method: init.method, url: String(input), body: JSON.parse(init.body) });
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === "project:shop:executor-shop"), "The unit list did not load.");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.root.querySelector("[data-session-activity]")?.getAttribute("data-session-activity") === "busy", "The session facts did not load.");
  const session = desktop.root.querySelectorAll("[data-session='20c58b80-4d93-88cd-83b3-39d78f1d9d5d']").find((node) => node.querySelector("[data-session-activity]"));
  assert.equal(session.querySelector("[data-session-quota]").getAttribute("data-session-quota"), "unknown");
  assert.equal(session.querySelector("[data-session-wake]").getAttribute("data-session-wake"), "enabled");
  assert.equal(desktop.root.querySelector("[data-machine='DESKTOP']").getAttribute("data-answers"), "true");
  assert.equal(desktop.root.querySelector("[data-action='start-session']"), null, "a running session offers Stop and no Start");
  assert.ok(desktop.root.querySelector("[data-action='stop-session']"));
  const grant = desktop.root.querySelector("[data-grant-action='process.run']").parent;
  assert.equal(grant.querySelector("[data-grant-action]").getAttribute("data-grant-action"), "process.run");
  assert.equal(grant.querySelector("[data-grant-pattern]").textContent, "command: npm run build, cwd: project:shop");
  assert.equal(grant.querySelector("[data-action='revoke-grant']") == null, false);
  const reviewable = desktop.root.querySelector("[data-task='project:shop:029']");
  assert.equal(reviewable.getAttribute("data-reviewable"), "true");
  assert.equal(reviewable.querySelector("[data-action='accept']").disabled, false);
  // A review is the ask card alone (B21a correction): the old task detail is not drawn under it, and nothing unknown is shown.
  assert.equal(desktop.root.querySelector("[data-task-detail='project:shop:029']"), null);
  const gated = desktop.root.querySelector("[data-task='project:shop:030']");
  assert.equal(gated.getAttribute("data-reviewable"), "false");
  assert.equal(gated.querySelector("[data-action='accept']").disabled, true);
  assert.equal(desktop.root.querySelector("[data-task-detail='project:shop:030']"), null);

  const adjutant = desktop.app.unitList.catalog.find((unit) => unit.id === "root:adjutant");
  desktop.app.activeHandlers.onActivate({ id: adjutant.id, kind: "unit", unit: adjutant }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === "root:adjutant", "The adjutant inspector did not open.");
  const beforeSession = urls.length;
  click(desktop.root.querySelector("[data-action='start-session']"));
  await waitFor(() => desktop.document.querySelector("[data-form='session']"), "The session form did not open.");
  const sessionForm = desktop.document.querySelector("[data-form='session']");
  assert.equal(sessionForm.querySelector("[name='client']"), null);
  typeInput(sessionForm.querySelector("[name='prompt']"), "Check the build", 0, 15);
  click(sessionForm.querySelector("[data-action='confirm-form']"));
  await waitFor(() => urls.slice(beforeSession).some((url) => url.includes("/session-requests/")), "The queued session was not read back.");
  const started = writes.find((item) => item.url.endsWith('/session'));
  assert.deepEqual(Object.keys(started.body).sort(), ["expectedRevision", "prompt", "runMode", "taskId"]);
  assert.equal(started.body.runMode, 'chat');
  assert.equal(started.body.taskId, null);
  assert.equal(started.body.prompt, "Check the build");
  assert.equal(noteText(desktop), "The session is queued.");

  const blog = desktop.app.unitList.catalog.find((unit) => unit.id === "project:blog:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: blog.id, kind: "unit", unit: blog }, "double");
  await waitFor(() => desktop.root.querySelector("[data-machine='OFFLINE']")?.getAttribute("data-answers") === "false", "The silent machine was not shown.");
  assert.equal(desktop.root.querySelector("[data-action='start-session']"), null, "a machine that does not answer offers neither Start nor Stop");
  assert.equal(desktop.root.querySelector("[data-action='stop-session']"), null);
  const notice = desktop.root.querySelector("[data-machine-notice='OFFLINE']");
  assert.equal(notice.querySelector("strong").textContent, "OFFLINE is not answering");
  assert.equal(notice.querySelector("p").textContent, "Executor shop runs there; it starts when OFFLINE is back.");
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-machine-notice='OFFLINE']").querySelector("strong").textContent, "OFFLINE no responde");
  assert.equal(desktop.root.querySelector("[data-machine-notice='OFFLINE']").querySelector("p").textContent, "Executor shop se ejecuta allí; se inicia cuando OFFLINE vuelva.");
});

test('a rejected cluster keeps its name and focus across refresh and retries its original operation', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close()); const writes = []; let reject = true;
  const desktop = await bootWithFetch(fixture.desktopUrl, 1440, async (input, init) => {
    if (init.method === 'POST' && new URL(input).pathname === '/api/v1/clusters') {
      writes.push({ body: init.body, key: init.headers['Idempotency-Key'] });
      if (reject) { reject = false; throw new Error('The request was not confirmed.'); }
    }
    return fetch(input, init);
  }); t.after(() => dispose(desktop.app));
  // The Hierarchy's New cluster button is gone; the Map's own menu on the empty canvas offers it.
  await waitFor(() => desktop.root.querySelector(".map")?.getAttribute("data-canvas") === "free", "The canvas did not draw.");
  const canvas = desktop.root.querySelector(".map");
  for (const handler of canvas.listeners.get("contextmenu") ?? []) handler({ type: "contextmenu", target: canvas, clientX: 900, clientY: 600, preventDefault() {} });
  click(desktop.document.querySelector("[data-action='context-new-cluster']"));
  const dialog = desktop.document.querySelector("[data-start-dialog='cluster']"), name = dialog.querySelector("[name='title']");
  typeInput(name, 'Retained cluster', 3, 8); name.focus(); renderShell(desktop.app);
  assert.equal(name.value, 'Retained cluster'); assert.equal(desktop.document.activeElement, name);
  click(dialog.querySelector("[data-action='create-cluster']"));
  await waitFor(() => dialog.querySelector('[data-start-error]'), 'The rejected cluster did not stay open.');
  assert.equal(dialog.querySelector("[name='title']").value, 'Retained cluster');
  click(dialog.querySelector("[data-action='create-cluster']"));
  await waitFor(() => desktop.app.store.selected.groupId && !desktop.document.querySelector("[data-start-dialog='cluster']"), 'The cluster did not reconcile.');
  assert.equal(writes.length, 2); assert.deepEqual(writes[0], writes[1]);
});

test("unsaved forms share one dirty flag and only a saved draft clears it", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method !== "PATCH" || !init.body) return;
    writes.push({ url: String(input), body: JSON.parse(init.body) });
  });
  t.after(() => dispose(desktop.app));
  const embedMessages = [];
  await waitFor(() => desktop.app.chatList?.catalog?.length > 0 && desktop.app.unitList?.catalog?.some((unit) => unit.id === "project:shop:executor-shop"), "The desktop lists did not load.");
  desktop.app.embed = {
    disposed: false,
    viewer: { embedded: true, hostOrigin: "http://127.0.0.1:9", viewerId: "viewer-dirty", capabilities: DESKTOP },
    transport: { parent: { postMessage(data) { embedMessages.push(data); } } },
  };
  const dirtyPatches = () => writes.filter((item) => item.url.includes("/viewer") && Object.prototype.hasOwnProperty.call(item.body ?? {}, "dirty"));
  const dirtyMessages = () => embedMessages.filter((item) => item.type === "dirty");
  navigate(desktop.app, "chats");
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.root.querySelector("[data-composer]"), "The chat composer did not open.");
  typeInput(desktop.root.querySelector("[data-composer]"), "Hold", 0, 4);
  await waitFor(() => dirtyPatches().some((item) => item.body.dirty === true), "Chat text did not mark the viewer dirty.");
  typeInput(desktop.root.querySelector("[data-composer]"), "Hold!", 0, 5);
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "single");
  await waitFor(() => desktop.root.querySelector("[data-note='project:shop:030']"), "The return note did not appear.");
  typeInput(desktop.root.querySelector("[data-note='project:shop:030']"), "Fix", 0, 3);
  assert.equal(dirtyPatches().filter((item) => item.body.dirty === true).length, 1);
  assert.equal(dirtyMessages().filter((item) => item.value === true).length, 1);
  typeInput(desktop.root.querySelector("[data-note='project:shop:030']"), "", 0, 0);
  // The first chat keeps its draft in its own conversation: it is reopened and cleared there.
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === chat.id && desktop.root.querySelector("[data-composer]")?.value === "Hold!", "The first chat did not come back with its draft.");
  typeInput(desktop.root.querySelector("[data-composer]"), "", 0, 0);
  await waitFor(() => dirtyPatches().some((item) => item.body.dirty === false), "Clearing the last draft did not clear the dirty flag.");
  const phoneUrls = [];
  const phone = await bootApp(fixture.phoneUrl, 390, phoneUrls);
  t.after(() => dispose(phone.app));
  await waitFor(() => phone.app.chatList?.catalog?.length, "The phone chat list did not load.");
  click(phone.root.querySelector("[data-phone-mode='chats']"));
  const phoneChat = phone.app.chatList.catalog[0];
  phone.app.activeHandlers.onActivate({ id: phoneChat.id, kind: "chat" }, "double");
  await waitFor(() => phone.root.querySelector("[data-composer]"), "The phone composer did not open.");
  typeInput(phone.root.querySelector("[data-composer]"), "Local only", 0, 10);
  await delay(40);
  assert.equal(phoneUrls.some((url) => url.includes("/viewer")), false);
  assert.equal(phone.app.inputDrafts.chats.get(phoneChat.id).value, "Local only");
});

test("mounted map circles use translated status and the zoom bar has no pan button", async (t) => {
  const fixture = await createGuiFixture(withProject());
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  // The approved canvas replaces the circles with cards: the Overseer is the main conversation and has no card,
  // and the zoom bar is minus, percentage, plus and Fit.
  await waitFor(() => desktop.root.querySelector("[data-unit-id='project:shop:executor-shop']"), "The canvas cards did not render.");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  const shop = desktop.root.querySelector("[data-unit-id='project:shop:executor-shop']");
  assert.equal(desktop.root.querySelector("[data-unit-id='root:overseer']") == null, true);
  assert.equal(desktop.root.querySelector("[data-unit-id='env:web:overlord-web']")?.getAttribute("data-kind"), "agent");
  assert.equal(shop.getAttribute("data-kind"), "agent");
  assert.equal(shop.querySelector("strong").textContent, unitDisplayName(executor));
  assert.equal(shop.querySelector(".canvas-mark") != null, true);
  assert.equal(desktop.root.querySelector("[data-action='pan']") == null, true);
  assert.deepEqual(desktop.root.querySelector(".map-zoom").children.map((button) => button.getAttribute("data-action")), ["zoom-out", "zoom-reset", "zoom-in", "fit-map"]);
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-action='zoom-in']").getAttribute("aria-label"), text("es", "finalZoomIn"));
  assert.equal(desktop.root.querySelector("[data-action='fit-map']").getAttribute("aria-label"), text("es", "finalFit"));
  desktop.app.mapState.selection = new Set(["project:shop:executor-shop"]);
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-unit-id='project:shop:executor-shop']").getAttribute("aria-pressed"), "true");
});

test("settings and the footer follow sync, service, and issue changes", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(".shell"), "The desktop shell did not appear.");
  navigate(desktop.app, "settings");
  await waitFor(() => desktop.root.querySelector("[data-settings]"), "Settings did not open.");
  const retryAt = "2099-01-01T00:00:10.000Z";
  await fixture.control.emit("sync.changed", {
    state: "paused",
    pendingChanges: 4,
    limits: {
      state: "paused",
      retryAt,
      messages: { used: 61, max: 60, windowSeconds: 60 },
      syncBytes: { used: 12, max: 50000000, windowSeconds: 3600 },
    },
    retryAt,
    error: null,
  });
  await waitFor(() => desktop.root.querySelector("[data-sync='paused']")?.textContent === "Sync is paused", "The paused sync state was not shown.");
  assert.equal(desktop.root.querySelector("[data-pending-changes]")?.textContent, "4 changes waiting");
  assert.equal(desktop.root.querySelector("[data-limits='paused']")?.getAttribute("data-retry-at"), retryAt);
  const limitText = desktop.root.querySelector("[data-limits='paused']").querySelector("strong").textContent;
  assert.equal(limitText, text("en", "limitsPaused", { time: formatShortTime("en", retryAt) }));
  assert.equal(limitText.includes(retryAt), false);
  assert.equal(limitText.includes("T"), false);
  assert.equal(desktop.root.querySelector("[data-limit-usage]")?.textContent, "0 of 50 MB of sync used in this window. Messages still go out.");
  await fixture.control.emit("service.changed", { machine: { id: "LAPTOP", version: "3.0.1", state: "running", answers: true } });
  await waitFor(() => desktop.root.querySelector("[data-service-machine]")?.getAttribute("data-service-machine") === "LAPTOP", "The service machine was not updated.");
  // The unreadable records the fixture already has are listed too; each says which file and why, never the service's English sentence.
  const unreadable = () => desktop.root.querySelector("[data-issue-files]")?.querySelectorAll("li") ?? [];
  const before = unreadable().length;
  await fixture.control.emit("issue.changed", { issue: { path: "units/shop", code: "bad_record", message: "The unit file is unreadable." }, resolved: false });
  await waitFor(() => unreadable().length === before + 1, "The issue was not shown.");
  assert.equal(desktop.root.querySelector("[data-issues]").querySelector("strong").textContent, cardinal("en", "settingsIssues", before + 1));
  const added = unreadable().find((row) => row.querySelector("code").textContent === "units/shop");
  assert.deepEqual(added.querySelectorAll("span").map((node) => node.textContent), ["Could not be read"]);
  assert.equal(/projected|unreadable/.test(nodeText(desktop.root.querySelector("[data-issue-files]"))), false);
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-sync='paused']")?.textContent, "La sincronización está en pausa");
  assert.equal(desktop.root.querySelector("[data-limits='paused']").querySelector("strong").textContent.includes("en pausa"), true);
  assert.equal(desktop.root.querySelector("[data-issues]").querySelector("strong").textContent, cardinal("es", "settingsIssues", before + 1));
  await fixture.control.emit("issue.changed", { issue: { path: "units/shop", code: "bad_record", message: "The unit file is unreadable." }, resolved: true });
  await waitFor(() => unreadable().length === before, "The resolved issue remained.");
  const token = desktop.app.api.token;
  desktop.app.store.stream = { state: "error", error: "reconnect_exhausted" };
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-stream='stopped']")?.textContent, "La conexión en vivo se detuvo.");
  assert.equal(desktop.root.querySelector("[data-action='retry-stream']")?.textContent, "Reintentar");
  assert.equal(desktop.app.api.token, token);
  assert.equal(desktop.root.querySelector("[data-settings]") != null, true);
  desktop.app.language = "en";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-stream='stopped']")?.textContent, "The live connection stopped.");
});

test("a replayed unit event is applied once and the cursor advances", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, urls);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === "root:master"), "The unit list did not load.");
  const unitReads = () => urls.filter((url) => url.includes("/api/v1/units")).length;
  const before = unitReads();
  const current = desktop.app.store.indexes.units.get("root:master");
  const id = await fixture.control.emit("unit.changed", { unit: current });
  await waitFor(() => {
    const list = desktop.app.unitList;
    return unitReads() > before && (list?.status === "ready" || list?.status === "empty") && !list?.nextCursor && desktop.app.store.cursor === id;
  }, "The unit change was not consumed.");
  const after = unitReads();
  await fixture.control.replay(id);
  for (let attempt = 0; attempt < 40; attempt += 1) {
    assert.equal(unitReads(), after);
    assert.equal(desktop.app.store.cursor, id);
    await delay(25);
  }
});

test("action notes use bilingual outcomes and keep wire codes for diagnostics", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.mapState?.onConnect && desktop.app.unitList?.catalog?.some((unit) => unit.id === "root:master"), "The map did not load.");
  desktop.app.mapState.onConnect({ source: "env:web:overlord-web", target: "root:master" });
  click(desktop.document.querySelector("dialog").querySelector(".primary"));
  await waitFor(() => desktop.document.querySelector("[data-dialog-error]")?.textContent === "That connection is not valid.", "The connection note was not translated.");
  assert.equal(desktop.document.querySelector("dialog")?.getAttribute("open") != null, true);
  assert.equal(desktop.document.querySelector("[data-dialog-error]").getAttribute("data-code"), "invalid_lead");
  assert.equal(desktop.document.querySelector("[data-dialog-error]").textContent.includes("root:master"), false);
  click(desktop.document.querySelector("dialog").querySelector("button"));
  await waitFor(() => desktop.document.querySelector("dialog") == null, "Cancel did not close the connection dialog.");

  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.root.querySelector("[data-task='project:shop:030']"), "The task list did not load.");
  // The conversation opens and the details load side by side: the person accepts once nothing is loading any more.
  await waitFor(() => desktop.app.thread?.chat && ![...(desktop.app.activity?.values() ?? [])].some(record => record.phase === "pending"), "The conversation did not finish loading.");
  const missingNoteTask = (await request(desktop.app.api, 'GET', '/tasks/:taskId', { params: { taskId: 'project:shop:030' } })).data;
  await assert.rejects(changeTaskStatus(desktop.app.api, missingNoteTask, 'open', ''), { code: 'note_required' });
  assert.equal(desktop.root.querySelector("[data-task='project:shop:030']").querySelector("[data-action='send-back']").disabled, true);
  click(desktop.root.querySelector("[data-task='project:shop:029']").querySelector("[data-action='accept']"));
  await waitFor(() => deepText(desktop.root.querySelector("[data-map-toast]"))?.includes("Task accepted"), "The accepted task presentation was not shown.");
  assert.match(desktop.root.querySelector("[data-action='map-undo']").className, /ghost/);

  desktop.app.language = "es";
  await waitFor(() => desktop.root.querySelector("[data-task='project:shop:029']")?.querySelector("[data-action='undo']"), "Undo did not appear.");
  click(desktop.root.querySelector("[data-task='project:shop:029']").querySelector("[data-action='undo']"));
  await waitFor(() => noteText(desktop) === "La tarea está en revisión.", "The Spanish task outcome was not shown.").catch((error) => {
    const records = [...desktop.app.activity.entries()].map(([key, record]) => [key, record.phase, record.error?.code ?? null]);
    error.message += ` Note drawn: ${JSON.stringify(noteText(desktop))}; kept: ${JSON.stringify(desktop.app.actionNote)} (${desktop.app.actionTone}, code ${desktop.app.actionCode}, key ${desktop.app.actionKey}, scope ${desktop.app.actionScope}); activity: ${JSON.stringify(records)}.`;
    throw error;
  });

  fixture.control.setFault({ method: "POST", path: "/api/v1/units/root:adjutant/session", status: 422, code: "totally_unknown" });
  desktop.app.language = "en";
  const adjutant = desktop.app.unitList.catalog.find((unit) => unit.id === "root:adjutant");
  desktop.app.activeHandlers.onActivate({ id: adjutant.id, kind: "unit", unit: adjutant }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === "root:adjutant", "The adjutant inspector did not open.");
  click(desktop.root.querySelector("[data-action='start-session']"));
  await waitFor(() => desktop.document.querySelector("[data-form='session']"), "The session form did not open.");
  click(desktop.document.querySelector("[data-form='session']").querySelector("[data-action='confirm-form']"));
  await waitFor(() => noteText(desktop) === "The action failed. Try again.", "An unknown code was shown to the reader.");
  assert.equal(desktop.root.querySelector("[data-action-note]").getAttribute("data-code"), "totally_unknown");
});

test("the task Undo note appears when Undo is pressed while the accept is still reloading", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const gate = { on: false, held: 0, release: null };
  const hold = new Promise((resolve) => { gate.release = resolve; });
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input) => {
    if (gate.on && /\/(waiting|view)(\?|$)/.test(String(input))) { gate.held += 1; await hold; }
  });
  t.after(() => { gate.release(); return dispose(desktop.app); });
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === "project:shop:executor-shop"), "The map did not load.");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.root.querySelector("[data-task='project:shop:029']"), "The task list did not load.");
  await waitFor(() => desktop.app.thread?.chat && ![...(desktop.app.activity?.values() ?? [])].some(record => record.phase === "pending"), "The conversation did not finish loading.");
  gate.on = true;
  click(desktop.root.querySelector("[data-task='project:shop:029']").querySelector("[data-action='accept']"));
  // The accept is written; its waiting list and view reload are held, so its work is still running when Undo is pressed.
  await waitFor(() => gate.held > 0 && desktop.root.querySelector("[data-task='project:shop:029']")?.querySelector("[data-action='undo']"), "Undo did not appear while the accept was finishing.");
  assert.equal(desktop.app.activity.get("task:project:shop:029")?.phase, "pending");
  desktop.app.language = "es";
  click(desktop.root.querySelector("[data-task='project:shop:029']").querySelector("[data-action='undo']"));
  await waitFor(() => desktop.app.activity.get("undo:project:shop:029") && desktop.app.actionNote, "The undo did not answer.");
  const seen = { note: desktop.app.actionNote, tone: desktop.app.actionTone, code: desktop.app.actionCode };
  gate.on = false;
  gate.release();
  await waitFor(() => ![...(desktop.app.activity?.values() ?? [])].some(record => record.phase === "pending"), "The held reloads did not finish.");
  assert.deepEqual(seen, { note: "La tarea está en revisión.", tone: "status", code: "review" });
  await waitFor(() => noteText(desktop) === "La tarea está en revisión.", `The Spanish task outcome was not shown: "${noteText(desktop)}".`);
});

test("counts, clocks, and session facts follow the active language", () => {
  assert.equal(cardinal("en", "unitCount", 1), "1 agent");
  assert.equal(cardinal("en", "unitCount", 0), "0 agents");
  assert.equal(cardinal("es", "unitCount", 1), "1 agente");
  assert.equal(cardinal("es", "issueCount", 1), "1 incidencia");
  assert.equal(cardinal("en", "pendingChanges", 1), "1 change waiting");
  assert.equal(text("en", "nothingToUndo"), "No task change to undo.");
  assert.equal(text("es", "nothingToUndo"), "No hay un cambio de tarea para deshacer.");
  const stamp = "2026-10-10T12:00:00.000Z";
  const clock = formatClock("en", stamp);
  assert.equal(clock, localTime(stamp));
  assert.equal(clock.includes(stamp), false);
  assert.equal(formatWhen("en", stamp).includes(stamp), false);
  assert.equal(/\d:\d{2}:\d{2}/.test(formatWhen("en", stamp)), false);
  assert.equal(/\d:\d{2}:\d{2}/.test(formatWhen("es", stamp)), false);
  assert.equal(formatShortTime("en", stamp).includes(":00:"), false);
  assert.equal(formatShortTime("en", stamp), localTime(stamp));
  assert.equal(formatWhen("en", "not-a-date"), "not-a-date");
  // Phone access that ends at midnight in Buenos Aires reads 00:00 there, not the UTC 03:00.
  const local = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `import { formatClock, formatShortTime, formatWhen } from ${JSON.stringify(new URL("../gui/app/i18n.mjs", import.meta.url).href)};
const at = "2026-10-11T03:00:00.000Z";
console.log(JSON.stringify([formatShortTime("en", at), formatClock("es", at), formatWhen("en", at)]));`], { encoding: "utf8", env: { ...process.env, TZ: "America/Argentina/Buenos_Aires" } }));
  assert.deepEqual(local, ["00:00", "00:00", "Oct 11, 2026, 00:00"]);
  assert.equal(limitsUsage("en", { used: 0, max: 0 }, { used: 0, max: 0 }), "0 of 0 messages and 0 of 0 sync bytes.");
  assert.equal(limitsUsage("en", { used: 1, max: 1 }, { used: 1, max: 1 }), "1 of 1 message and 1 of 1 sync byte.");
  assert.equal(limitsUsage("en", { used: 1, max: 2 }, { used: 1, max: 2 }), "1 of 2 messages and 1 of 2 sync bytes.");
  assert.equal(limitsUsage("en", { used: 12, max: 60 }, { used: 1, max: 50000000 }), "12 of 60 messages and 1 of 50,000,000 sync bytes.");
  assert.equal(limitsUsage("es", { used: 0, max: 0 }, { used: 0, max: 1 }), "0 de 0 mensajes y 0 de 1 byte de sincronización.");
  assert.equal(limitsUsage("es", { used: 1, max: 1 }, { used: 2, max: 60 }), "1 de 1 mensaje y 2 de 60 bytes de sincronización.");
  assert.equal(limitsUsage("es", { used: 2, max: 60 }, { used: 1, max: 1 }), "2 de 60 mensajes y 1 de 1 byte de sincronización.");
  const { document } = createTestDocument();
  const t = (key, variables) => text("en", key, variables);
  const idle = renderSession(document, {
    id: "s1",
    activity: "idle",
    quota: null,
    wake: { enabled: true, pausedReason: "handoff-budget-exhausted" },
  }, t);
  assert.equal(idle.querySelector("[data-session-activity]").textContent, "The session is idle.");
  assert.equal(idle.querySelector("[data-session-wake]").textContent.includes("handoff-budget"), false);
  assert.equal(idle.querySelector("[data-session-wake]").textContent.includes("handoff"), true);
  const busy = renderSession(document, {
    id: "s2",
    activity: "busy",
    wake: { enabled: true, pausedReason: "not-a-known-reason" },
  }, t);
  const mark = busy.querySelector("[data-session-activity]");
  assert.equal(mark.getAttribute("aria-label"), "The session is working.");
  assert.equal(mark.children.some((child) => child.textContent === "The session is working."), true);
  assert.equal(mark.getAttribute("aria-label").includes("busy"), false);
  assert.equal(busy.querySelector("[data-session-wake]").textContent, "Wake is paused.");
  const unit = renderUnit(document, { unit: "shop", date: stamp, context: "Keep this sentence." }, t, "en");
  const dateLine = unit.querySelectorAll("p").find((node) => node.textContent.startsWith("Date"));
  assert.equal(dateLine.textContent.includes(stamp), false);
  assert.equal(unit.querySelectorAll("p").some((node) => node.textContent === "Keep this sentence."), true);
});

test("the shell has one heading, a skip link, and stable live regions", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(".shell"), "The desktop shell did not appear.");
  // The Overseer's conversation opens by itself; the live regions are read once that read has finished.
  await waitFor(() => desktop.root.querySelector("[data-conversation-workspace]") && desktop.root.querySelector(".transcript") && ![...desktop.app.activity.values()].some((record) => record.phase === "pending"), "The opening conversation did not finish loading.");
  const headings = desktop.root.querySelectorAll("h1");
  assert.equal(headings.length, 1);
  assert.equal(headings[0].textContent, "Map");
  assert.equal(desktop.document.title, "Map · ONEM1ND");
  assert.equal(desktop.document.title.includes("\u2014"), false);
  const skip = desktop.root.querySelector("a.skip");
  assert.equal(skip?.getAttribute("href"), "#workspace");
  assert.equal(skip.textContent, "Skip to the workspace");
  assert.equal(desktop.root.querySelector("[id='workspace']") != null, true);
  // The shell has no navigation tabs. The open conversation keeps its own Chat, Work and Details tabs, which replace the Map-mode inspector.
  assert.equal(desktop.root.querySelectorAll("[role='tablist']").every((list) => list.className === "session-tabs"), true);
  assert.equal(desktop.root.querySelectorAll("[role='tab']").every((tab) => tab.parent?.className === "session-tabs"), true);
  assert.equal(desktop.root.querySelector("[data-action='tab-hierarchy']") == null, true);
  const status = desktop.document.querySelector("[data-live='status']");
  const error = desktop.document.querySelector("[data-live='error']");
  assert.equal(status?.parentNode === desktop.document.body, true);
  assert.equal(error?.parentNode === desktop.document.body, true);
  assert.equal(status.getAttribute("aria-live"), "polite");
  assert.equal(error.getAttribute("role"), "alert");
  assert.equal(status.textContent, "");
  assert.equal(status.textContent.includes("Reading the mind."), false);
  status.parent = null;
  error.parent = null;
  for (let pass = 0; pass < 12; pass += 1) renderShell(desktop.app);
  assert.equal(desktop.document.querySelectorAll("[data-live='status']").length, 1);
  assert.equal(desktop.document.querySelectorAll("[data-live='error']").length, 1);
  assert.equal(desktop.document.querySelector("[data-live='status']").parentNode === desktop.document.body, true);
  assert.equal(desktop.document.querySelector("[data-live='status']").textContent, "");
  assert.equal(desktop.document.querySelector("[data-live='status']").textContent.includes("Reading the mind."), false);
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("h1").textContent, "Mapa");
  assert.equal(desktop.document.title, "Mapa · ONEM1ND");
  assert.equal(desktop.document.querySelectorAll("[data-live='status']").length, 1);
  dispose(desktop.app);
  assert.equal(desktop.document.querySelectorAll("[data-live='status']").length, 0);
  assert.equal(desktop.document.querySelectorAll("[data-live='error']").length, 0);
});

test("same-cursor reset and ready open the desktop shell and read the viewer", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  let shared = null;
  let releaseEvents = () => {};
  const eventsReady = new Promise((resolve) => {
    releaseEvents = resolve;
  });
  const booted = await bootWithFetch(fixture.desktopUrl, 1440, async (input, init) => {
    const target = String(input);
    urls.push(target);
    const pathname = new URL(target).pathname;
    if (pathname === "/api/v1/events") return sameCursorStream(eventsReady, () => shared);
    const response = await fetch(input, init);
    if (pathname !== "/api/v1/view") return response;
    const json = await response.json();
    if (!shared) {
      shared = json.meta.eventCursor;
      releaseEvents();
    }
    return new Response(JSON.stringify(json), {
      status: response.status,
      headers: { "content-type": "application/json" },
    });
  });
  t.after(() => dispose(booted.app));
  await waitFor(() => booted.root.querySelector(".shell"), "The desktop shell did not appear.");
  assert.equal(booted.root.querySelector(".shell").getAttribute("data-layout"), "desktop");
  assert.equal(booted.app.store.capabilities.includes("viewer.write"), true);
  assert.equal(urls.some((url) => new URL(url).pathname === "/api/v1/viewer"), true);
});

test("startup shows Retry when stream.ready never arrives", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const urls = [];
  const booted = await bootWithFetch(fixture.desktopUrl, 1440, async (input, init) => {
    const target = String(input);
    urls.push(target);
    if (new URL(target).pathname === "/api/v1/events") {
      return new Response(new ReadableStream({ start() {} }), {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      });
    }
    return fetch(input, init);
  }, { readyBudgetMs: 200 });
  t.after(() => dispose(booted.app));
  await waitFor(() => booted.root.querySelector("[data-boot='failed']"), "Startup did not fail closed.");
  assert.equal(booted.root.querySelector("h2")?.textContent, "The M1ND cannot be read");
  assert.equal(booted.root.querySelector("[data-action='retry-boot']")?.textContent, "Retry");
  assert.equal(booted.document.querySelectorAll("[data-live='status']").length, 1);
  assert.equal(booted.document.querySelectorAll("[data-live='error']").length, 1);
  assert.equal(booted.document.querySelector("[data-live='status']").textContent.includes("Loading."), false);
  assert.equal(booted.document.querySelector("[data-live='status']").textContent.includes("Reading the mind."), false);
  assert.equal(booted.document.querySelector("[data-live='error']").textContent, "The M1ND cannot be read");
  assert.equal(urls.some((url) => new URL(url).pathname === "/api/v1/settings"), true);
  assert.equal(urls.some((url) => new URL(url).pathname === "/api/v1/viewer"), false);
});

test("startup Retry repeats the failed read with the same authorized API", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const token = new URL(fixture.desktopUrl).hash.replace(/^#/, "").split("&").find((part) => part.startsWith("session=")).slice("session=".length);
  const history = { state: null, urls: [], replaceState(_state, _title, url) { this.urls.push(String(url)); } };
  const authorizations = [];
  let views = 0;
  const booted = await bootWithFetch(fixture.desktopUrl, 1440, async (input, init) => {
    const target = String(input);
    if (new URL(target).pathname === "/api/v1/view") {
      views += 1;
      authorizations.push(init?.headers?.Authorization ?? null);
      if (views === 1) {
        return new Response(JSON.stringify({
          error: { code: "unavailable", message: "The service is unavailable.", requestId: "req-boot", details: {}, retryAt: null },
        }), { status: 503, headers: { "content-type": "application/json" } });
      }
    }
    return fetch(input, init);
  }, { history });
  t.after(() => dispose(booted.app));
  const api = booted.app.api;
  await waitFor(() => booted.root.querySelector("[data-boot='failed']"), "The failed startup did not stay recoverable.");
  assert.equal(booted.document.querySelector("[data-live='status']").textContent.includes("Loading."), false);
  assert.equal(booted.document.querySelector("[data-live='status']").textContent.includes("Reading the mind."), false);
  assert.equal(api.token, token);
  assert.equal(history.urls.length, 1);
  assert.equal(history.urls[0].includes(token), false);
  assert.equal(history.urls[0].includes("session="), false);
  click(booted.root.querySelector("[data-action='retry-boot']"));
  await waitFor(() => booted.root.querySelector("[data-boot='ready']"), "Retry did not open the desktop shell.");
  assert.equal(booted.document.querySelector("[data-live='status']").textContent.includes("Loading."), false);
  assert.equal(booted.document.querySelector("[data-live='status']").textContent.includes("Reading the mind."), false);
  assert.equal(booted.document.querySelector("[data-live='error']").textContent.includes("The service is unavailable."), false);
  assert.equal(booted.document.querySelectorAll("[data-live='status']").length, 1);
  assert.equal(booted.document.querySelectorAll("[data-live='error']").length, 1);
  assert.equal(booted.app.api, api);
  assert.equal(booted.app.api.token, token);
  assert.equal(authorizations.length >= 2, true);
  assert.equal(authorizations.every((value) => value === `Bearer ${token}`), true);
  assert.equal(history.urls.length, 1);
});

test("startup Retry shows the opening frame while the read is in progress", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  let views = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  const booted = await bootWithFetch(fixture.desktopUrl, 1440, async (input, init) => {
    const target = String(input);
    if (new URL(target).pathname === "/api/v1/view") {
      views += 1;
      if (views === 1) {
        return new Response(JSON.stringify({
          error: { code: "unavailable", message: "The service is unavailable.", requestId: "req-boot", details: {}, retryAt: null },
        }), { status: 503, headers: { "content-type": "application/json" } });
      }
      await gate;
    }
    return fetch(input, init);
  });
  t.after(() => dispose(booted.app));
  await waitFor(() => booted.root.querySelector("[data-boot='failed']"), "The failed startup did not stay recoverable.");
  click(booted.root.querySelector("[data-action='retry-boot']"));
  assert.equal(booted.root.querySelector("[data-boot]")?.getAttribute("data-boot"), "reading");
  assert.equal(booted.root.querySelector("h2")?.textContent, "Reading the M1ND");
  assert.ok(booted.root.querySelector(".spinner"));
  release();
  await waitFor(() => booted.root.querySelector("[data-boot='ready']"), "Retry did not open the desktop shell.");
});

test("the phone's ask uses a stored or browser language before a viewer exists", async () => {
  const { document, root } = createTestDocument(390);
  const app = await mount(root, {
    location: { origin: "http://127.0.0.1:43123", pathname: "/", search: "", hash: "" },
    history: { replaceState() {} },
    navigator: { languages: ["es-ES", "es"] },
    fetch: async () => new Response("{}", { status: 404, headers: { "content-type": "application/json" } }),
  });
  assert.equal(root.querySelector("h1").textContent, "Pidiendo a la computadora que deje entrar a este teléfono");
  assert.equal(document.documentElement.lang, "es");
  dispose(app);
  const storage = new Map([["hivem1nd:language", "en"]]); // Compatibility: browser storage and desktop bridge names remain stable.
  const english = createTestDocument(390);
  const stored = await mount(english.root, {
    location: { origin: "http://127.0.0.1:43123", pathname: "/", search: "", hash: "" },
    history: { replaceState() {} },
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    navigator: { languages: ["es-ES"] },
    fetch: async () => new Response("{}", { status: 404, headers: { "content-type": "application/json" } }),
  });
  assert.equal(english.root.querySelector("h1").textContent, "Asking the computer to let this phone in");
  assert.equal(english.document.documentElement.lang, "en");
  dispose(stored);
});

test("the opening frame uses a stored or browser language before the read, then the viewer settings", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  const storage = new Map();
  const { document, root } = createTestDocument(1440);
  const url = new URL(fixture.desktopUrl);
  const pending = mount(root, {
    location: url, history: { replaceState() {} },
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    navigator: { languages: ["es-AR", "es"] },
    fetch: async (input, init) => {
      if (new URL(input).pathname === "/api/v1/view") await gate;
      return fetch(input, init);
    },
  });
  assert.equal(root.querySelector("h2").textContent, "Leyendo la M1ND");
  assert.equal(document.documentElement.lang, "es");
  const stored = new Map([["hivem1nd:language", "es"]]); // Compatibility: browser storage and desktop bridge names remain stable.
  const storedRoot = createTestDocument(1440).root;
  const storedBoot = mount(storedRoot, {
    location: url, history: { replaceState() {} },
    storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    navigator: { languages: ["en-US"] },
    fetch: async (input, init) => {
      if (new URL(input).pathname === "/api/v1/view") await gate;
      return fetch(input, init);
    },
  });
  assert.equal(storedRoot.querySelector("h2").textContent, "Leyendo la M1ND");
  release();
  const app = await pending;
  const storedApp = await storedBoot;
  t.after(() => { dispose(app); dispose(storedApp); });
  await patient(() => [app, storedApp].every(mounted => mounted.bootSettled && !mounted.bootReading
    && mounted.store.snapshotReady && mounted.store.viewer), 'The authoritative viewer presentation did not finish.');
  assert.equal(app.language, "en");
  assert.equal(document.documentElement.lang, "en");
  assert.equal(storage.get("hivem1nd:language"), "en"); // Compatibility: browser storage and desktop bridge names remain stable.
  assert.equal(stored.get("hivem1nd:language"), "en"); // Compatibility: browser storage and desktop bridge names remain stable.
});

test("settings do not replace the opening language before the viewer can be read", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  let settled = 0;
  const storage = new Map([["hivem1nd:language", "es"]]); // Compatibility: browser storage and desktop bridge names remain stable.
  const { root } = createTestDocument(1440);
  const pending = mount(root, {
    location: new URL(fixture.desktopUrl), history: { replaceState() {} },
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    navigator: { languages: ["en-US"] },
    fetch: async (input, init) => {
      const path = new URL(input).pathname;
      if (path === "/api/v1/view") await gate;
      const response = await fetch(input, init);
      if (path === "/api/v1/settings") Promise.resolve().then(() => { settled = 1; }).then(() => { settled = 2; });
      return response;
    },
  });
  await patient(() => settled === 2, "The settings read did not finish.");
  assert.equal(root.querySelector("h2").textContent, "Leyendo la M1ND");
  assert.equal(storage.get("hivem1nd:language"), "es"); // Compatibility: browser storage and desktop bridge names remain stable.
  release();
  const app = await pending;
  t.after(() => dispose(app));
});

test("the opening frame shows a stored view, and the shell opens when the view arrives without waiting for settings", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const live = (await request(apiFrom(fixture.desktopUrl), "GET", "/view")).data;
  const liveBoards = (live.editors ?? []).filter((editor) => editor.kind === "blueprint").length;
  const storage = new Map([["hivem1nd:opening-view", JSON.stringify({ counts: { units: 424242, chats: 2 }, groupCount: 1, boardCount: 3 })]]); // Compatibility: browser storage and desktop bridge names remain stable.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  const { root } = createTestDocument(1440);
  const url = new URL(fixture.desktopUrl);
  const store = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  const pending = mount(root, {
    location: url, history: { replaceState() {} }, storage: store,
    fetch: async (input, init) => {
      const path = new URL(input).pathname;
      if (path === "/api/v1/settings" || path === "/api/v1/viewer") await gate;
      return fetch(input, init);
    },
  });
  assert.equal(root.querySelector(".opening-counts").textContent, "424242 units, 1 groups, 2 chats, 3 boards");
  assert.equal(root.querySelector("[data-boot]").getAttribute("data-boot"), "reading");
  // Settings and the viewer are still held back: the shell and its lists are already drawn.
  // The conversation list replaced the Hierarchy side panel.
  await waitFor(() => root.querySelector("[data-boot]")?.getAttribute("data-boot") === "ready" && root.querySelector("[data-conversation-list]"), "The shell did not open when the view arrived.");
  assert.equal(root.querySelector(".opening-counts"), null);
  release();
  const app = await pending;
  t.after(() => dispose(app));
  assert.deepEqual(JSON.parse(storage.get("hivem1nd:opening-view")), { counts: { units: live.counts.units, chats: live.counts.chats }, groupCount: live.groups?.length ?? 0, boardCount: liveBoards }); // Compatibility: browser storage and desktop bridge names remain stable.
});

test("a delayed initial read keeps the desktop frame and skeleton panels visible", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const { document, root } = createTestDocument(1440);
  const url = new URL(fixture.desktopUrl);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const pending = mount(root, {
    location: url, history: { replaceState() {} }, mindPath: join(fixture.root, "Cosmic", "onem1nd"),
    fetch: async (input, init) => {
      if (new URL(input).pathname === "/api/v1/view") await gate;
      return fetch(input, init);
    },
  });
  assert.equal(root.querySelector("[data-boot='reading']") != null, true);
  assert.equal(root.querySelector(".bar") != null, true);
  assert.equal(root.querySelector(".foot") != null, true);
  assert.equal(root.querySelectorAll(".opening-skeleton").length, 14);
  assert.equal(root.querySelector("h2").textContent, "Reading the M1ND");
  assert.equal(document.querySelector("[data-live='status']").textContent, "Reading the M1ND");
  await delay(50);
  assert.equal(root.querySelector("[data-boot='reading']") != null, true);
  release();
  const app = await pending;
  t.after(() => dispose(app));
  assert.equal(root.querySelector("[data-boot='ready']") != null, true);
  assert.equal(root.querySelector(".opening-skeleton"), null);
  assert.equal(document.querySelector("[data-live='status']").textContent, "");
});

test("the initial read ends at 30000 milliseconds with its selected folder and Retry", async (t) => {
  const { document, root } = createTestDocument(1440);
  const selected = "C:\\fixtures\\offline\\.m1nd";
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = mount(root, {
    location: { origin: "http://127.0.0.1:43123", pathname: "/gui/viewer", hash: "#session=fixture-credential" },
    history: { replaceState() {} }, mindPath: selected,
    fetch: async (input, init) => {
      if (new URL(input).pathname === "/api/v1/events") return new Response(new ReadableStream({ start() {} }), { headers: { "content-type": "text/event-stream" } });
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    },
  });
  t.mock.timers.tick(29999);
  assert.equal(root.querySelector("[data-boot='reading']") != null, true);
  t.mock.timers.tick(1);
  const app = await pending;
  t.after(() => dispose(app));
  assert.equal(root.querySelector("[data-boot='failed']") != null, true);
  assert.equal(root.querySelector("[data-opening-cause]").textContent, `${selected} did not answer in 30 s. The drive may be offline, or another program may hold the folder.`);
  assert.equal(root.querySelector("[data-action='retry-boot']").textContent, "Retry");
  assert.equal(root.querySelector("[data-action='choose-folder']").textContent, "Choose folder");
  assert.equal(root.querySelectorAll(".opening-skeleton").length, 14);
  assert.equal(document.querySelector("[data-live='error']").textContent, "The M1ND cannot be read");
  assert.equal(app.api.token != null, true);
  app.language = "es";
  renderShell(app);
  assert.equal(root.querySelector("h2").textContent, "No se puede leer la M1ND");
  assert.equal(root.querySelector("[data-action='choose-folder']").textContent, "Elegir carpeta");
  assert.equal(root.querySelector("[data-opening-cause]").textContent.includes("no respondió en 30 s"), true);
  t.mock.timers.reset();
});

test("an inaccessible-folder cause exposes no credential and choosing another folder retains drafts", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const selected = join(fixture.root, "Cosmic", "onem1nd");
  let handoff = null;
  const booted = await bootWithFetch(fixture.desktopUrl, 1440, async (input, init) => {
    if (new URL(input).pathname === "/api/v1/view") return new Response(JSON.stringify({ error: { code: "folder_unreadable", message: `Access is denied. ${init.headers.Authorization}` } }), { status: 403, headers: { "content-type": "application/json" } });
    return fetch(input, init);
  }, { mindPath: selected, chooseFolder: async (input) => { handoff = input; } });
  t.after(() => dispose(booted.app));
  assert.equal(booted.root.querySelector("[data-opening-cause]").textContent.includes(selected), true);
  assert.equal(booted.root.querySelector("[data-opening-cause]").textContent.includes("Access is denied."), true);
  const token = booted.app.api.token;
  for (const node of booted.document.querySelectorAll("p, h2, [data-live]")) assert.equal(node.textContent.includes(token), false);
  const drafts = new Map([["document", { text: "Keep this draft." }]]);
  booted.app.store.drafts = drafts;
  const api = booted.app.api;
  click(booted.root.querySelector("[data-action='choose-folder']"));
  await delay(0);
  assert.deepEqual(handoff, { mindPath: selected });
  assert.equal(booted.app.api, api);
  assert.equal(api.token, token);
  assert.equal(booted.app.store.drafts, drafts);
  assert.equal(booted.app.disposed, false);
  assert.equal(booted.root.querySelector("[data-boot='failed']") != null, true);
});

test("folder reopening enters Location once without answering or replacing the existing host", async () => {
  const calls = [];
  const session = { currentStep: 8, answer() { throw new Error("The existing setup draft must not be written."); } };
  const wizard = { url: "http://127.0.0.1:43123/#session=fixture-credential" };
  const reopen = createFolderReopen({ mindPath: "C:\\fixtures\\.m1nd", kitPath: resolve(".") }, {
    createSetupSession: async (input) => { calls.push(input); return session; },
    createWizardServer: async (input) => { assert.equal(input.session, session); return wizard; },
  });
  const [first, second] = await Promise.all([reopen(), reopen()]);
  assert.equal(first, wizard);
  assert.equal(second, wizard);
  assert.equal(session.currentStep, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].resume, false);
  assert.equal(calls[0].serviceSetup, true);
});

test("the owned folder handoff protects its authority and preserves the host and checkpoint bytes", async (t) => {
  const fixture = await makeCoreFixture();
  let host;
  t.after(async () => { await host?.stop(); await closeGuiHost(); await disposeCoreFixture(fixture); });
  const origin = join(fixture.root, "gui-origin");
  await mkdir(origin, { recursive: true });
  await writeFile(fixture.paths.configFile, JSON.stringify({ format: "hivem1nd-service-config-v1", mindPath: fixture.paths.mind, machine: fixture.machine, origin: { kind: "folder", path: origin }, stagingPath: fixture.paths.staging, port: 0 })); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  const draft = join(fixture.paths.localDirectory, "setup-draft.json");
  const checkpoint = join(fixture.paths.localDirectory, "setup.json");
  const before = Buffer.from('{"sentinel":"retain the existing setup"}\n');
  await writeFile(draft, before);
  await writeFile(checkpoint, before);
  host = await startGui({ mindPath: fixture.paths.mind, env: fixture.env, home: fixture.home, platform: fixture.platform, machine: fixture.machine, now: () => fixture.clock.now, aclRunner: fixture.store.aclRunner });
  const headers = { Origin: host.origin, Authorization: `Bearer ${host.token}`, "Content-Type": "application/json" };
  const selected = await fetch(`${host.origin}/api/v1/viewer/folder`, { headers });
  assert.equal(selected.status, 200);
  assert.equal((await selected.json()).data.mindPath, fixture.paths.mind);
  const rejected = await fetch(`${host.origin}/api/v1/viewer/folder`, { method: "POST", headers: { ...headers, Origin: "http://127.0.0.1:1" }, body: "{}" });
  assert.equal(rejected.status, 403);
  await rejected.arrayBuffer();
  const opened = await fetch(`${host.origin}/api/v1/viewer/folder`, { method: "POST", headers, body: "{}" });
  assert.equal(opened.status, 200);
  const wizard = new URL((await opened.json()).data.url);
  const credential = new URLSearchParams(wizard.hash.slice(1)).get("session");
  const step = await fetch(`${wizard.origin}/api/v1/step`, { headers: { Origin: wizard.origin, Authorization: `Bearer ${credential}` } });
  assert.equal(step.status, 200);
  assert.equal((await step.json()).data.id, "location");
  assert.equal((await readFile(draft)).equals(before), true);
  assert.equal((await readFile(checkpoint)).equals(before), true);
  assert.equal(host.stopped, false);
  const viewer = await fetch(`${host.origin}/api/v1/viewer`, { headers });
  assert.equal(viewer.status, 200);
  await viewer.arrayBuffer();
});

function onboardingPrepare({ repositories = ['shop'], accounts = [] } = {}) {
  return async fixture => {
    for (const name of repositories) {
      const repository = join(fixture.home, 'Web', name); await mkdir(join(repository, '.git'), { recursive: true });
      await writeFile(join(repository, 'retained.txt'), `Unchanged ${name}.`);
    }
    for (const [folder, file] of accounts) { await mkdir(join(fixture.home, folder), { recursive: true }); await writeFile(join(fixture.home, folder, file), '{}'); }
    return { gitRunner: async (_exe, args, options) => {
      if (args.includes('rev-parse')) return { stdout: args.includes('--show-toplevel') ? `${options.cwd}\n` : `${join(options.cwd, '.git')}\n` };
      if (args.includes('worktree')) return { stdout: `worktree ${options.cwd}\0HEAD ${'a'.repeat(40)}\0branch refs/heads/main\0\0` };
      if (args.includes('config')) return { stdout: '', code: 1 };
      throw new Error('Unexpected Git write or read.');
    } };
  };
}

// A response of the service rewritten on its way to the app: the agents report shows what a computer without a sign-in, or without Lyra, would show.
function rewriteAgents(change) {
  return async (input, init, response) => {
    if (new URL(input).pathname === '/api/v1/settings/agents' && (!init?.method || init.method === 'GET')) {
      const body = await response.json(); change(body.data);
      return new Response(JSON.stringify(body), { status: response.status, headers: { 'content-type': 'application/json' } });
    }
    return response;
  };
}

function recordWrites(writes, next = null) {
  return async (input, init, response) => {
    if (init?.method && init.method !== 'GET') writes.push({ path: new URL(input).pathname, key: init.headers?.['Idempotency-Key'], body: init.body ? JSON.parse(init.body) : null });
    return next ? next(input, init, response) : response;
  };
}

async function reopenDesktop(t, desktop) {
  const address = `http://127.0.0.1:${desktop.core.http.port}`;
  const response = await fetch(`${address}/api/v1/auth/local`, { method: 'POST', headers: { origin: address, authorization: `Bearer ${desktop.core.bootstrap.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ embedded: false, hostOrigin: null, look: null, language: null }) });
  const token = (await response.json()).data.token;
  const again = await bootWithFetch(`${address}/#session=${token}`, 1440, (input, init) => fetch(input, init), {});
  t.after(() => dispose(again.app));
  return again;
}

const noWindows = desktop => desktop.document.querySelectorAll('[data-start-dialog]').length === 0;
const optionState = (desktop, id) => desktop.document.querySelector(`[data-onboarding-option='${id}']`);
async function startFirstOverseer(desktop) {
  await waitFor(() => desktop.document.querySelector('[data-onboarding-pick]'), 'The agent choice did not appear in the conversation.');
  click(desktop.root.querySelector("[data-action='start-overseer']"));
  // The event stream can list and select the new Overseer before Start's own answer arrives; Start is done when it is no longer busy.
  await waitFor(() => desktop.app.unitList?.catalog?.some(unit => unit.id === 'root:overseer') && desktop.app.store.selected.unitId === 'root:overseer'
    && desktop.app.onboarding?.pick?.busy === false, 'The Overseer was not started from the choice.');
}
// The explicit way to the Overseer form, for a person who answered Later in an earlier version; first open itself draws no window.
async function openOverseerDialog(desktop) {
  if (desktop.app.startDialog) return desktop.document.querySelector("[data-start-dialog='overseer']");
  await waitFor(() => desktop.app.onboardingReady === true && desktop.app.startAgents, 'The first open did not settle.');
  desktop.app.overseerOffered = true; renderShell(desktop.app);
  click(desktop.root.querySelector("[data-action='create-overseer']"));
  await waitFor(() => desktop.document.querySelector("[data-start-dialog='overseer']"), 'The Overseer form did not open.');
  return desktop.document.querySelector("[data-start-dialog='overseer']");
}
const offerCard = (desktop, kind) => desktop.document.querySelector(`[data-offer='${kind}']`);

test('first open is one agent choice in the Overseer conversation with no window, and Start creates only the Overseer', async t => {
  const writes = [];
  // Start's answer reaches the app after the event stream has already announced the new Overseer, as it did once on a loaded
  // machine: the Overseer is listed and selected while the answer, and the write it records, are still on their way.
  const late = recordWrites(writes);
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare({ repositories: ['shop', 'cart'] }), afterFetch: async (input, init, response) => {
    if (init?.method === 'POST' && new URL(input).pathname === '/api/v1/overseer') await delay(600);
    return late(input, init, response);
  } });
  await waitFor(() => desktop.document.querySelector('[data-onboarding-pick]'), 'The agent choice did not appear in the conversation.');
  assert.ok(noWindows(desktop), 'No window opens at first open.');
  assert.equal(desktop.root.querySelector("[data-conversation='onboarding:overseer']").getAttribute('aria-selected'), 'true');
  assert.equal(desktop.document.querySelector('.o-pick-t').textContent, 'Agent for the Overseer');
  assert.equal(optionState(desktop, 'codex').getAttribute('aria-checked'), 'true');
  assert.equal(optionState(desktop, 'codex').querySelector('.o-rp').textContent, 'Signed in');
  const baseline = writes.length;
  await startFirstOverseer(desktop);
  assert.equal(writes.slice(0, baseline).length, baseline);
  assert.deepEqual(writes.map(write => write.path).filter(path => path !== '/api/v1/chats'), ['/api/v1/overseer']);
  assert.equal(writes.some(write => write.path.startsWith('/api/v1/settings/')), false, 'No client file or setting is written.');
  assert.equal(desktop.launches.length, 0); assert.ok(noWindows(desktop));
  assert.equal(desktop.app.unitList.catalog.filter(unit => unit.role === 'overseer').length, 1);
  assert.equal(desktop.document.querySelector('[data-onboarding-pick]'), null);
  await waitFor(() => offerCard(desktop, 'repositories'), 'The repositories found were not offered in the conversation.');
  assert.match(offerCard(desktop, 'repositories').querySelector('p').textContent, /^2 repositories were found on this device/);
  assert.ok(noWindows(desktop));
});

test('first open shows the agent choice while reads it does not need are still slow', async t => {
  // The accounts found and the asks answer only after the choice must already be shown; before, the choice waited for both.
  // Each such answer is held until the choice shows, or 5 s at most.
  let page = null; const shown = [];
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare(), onDocument: document => { page = document; }, afterFetch: async (input, init, response) => {
    const path = new URL(input).pathname;
    if ((!init?.method || init.method === 'GET') && ['/api/v1/settings/accounts', '/api/v1/asks'].includes(path)) {
      const seen = await patient(() => page?.querySelector('[data-onboarding-pick]'), 'held', 5000).then(() => true, () => false);
      shown.push(`${path} ${seen ? 'answered after the choice showed' : 'answered with no choice shown after 5 s'}`);
    }
    return response;
  } });
  assert.ok(shown.length >= 2 && shown.every(line => line.includes('after the choice showed')), shown.join('; '));
  await startFirstOverseer(desktop);
});

test('the offer adds a chosen subset once and leaves the rest unimported', async t => {
  const writes = [];
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare({ repositories: ['shop', 'cart'] }), afterFetch: recordWrites(writes) });
  await startFirstOverseer(desktop);
  await waitFor(() => offerCard(desktop, 'repositories'), 'The offer did not appear.');
  click(desktop.root.querySelector("[data-action='offer-choose']"));
  // Board change (P7, P13): Choose opens the chooser, a modal with a row for each folder found; the repositories are listed under a folder once it is opened.
  await waitFor(() => desktop.document.querySelector('[data-offer-chooser]'), 'Choose did not open the chooser.');
  assert.equal(desktop.document.querySelectorAll('[data-offer-repository]').length, 0, 'the repositories wait under their closed folder');
  click(desktop.document.querySelector('[data-offer-row]').querySelector('.nx-chev'));
  await waitFor(() => desktop.document.querySelectorAll('[data-offer-repository]').length === 2, 'Opening the folder did not list the repositories.');
  const boxes = desktop.document.querySelectorAll('[data-offer-repository]');
  assert.equal(desktop.document.querySelector("[data-action='offer-add-selected']").textContent, 'Add 2');
  boxes[0].checked = false; for (const run of boxes[0].listeners.get('change') ?? []) run();
  await waitFor(() => desktop.document.querySelector("[data-action='offer-add-selected']")?.textContent === 'Add 1', 'The count did not follow the selection.');
  await clickAndWait(desktop.document.querySelector("[data-action='offer-add-selected']"));
  await waitFor(() => desktop.document.querySelector("[data-offer-note='repositoryAddedOne']"), 'The answer was not confirmed in the conversation.');
  const answers = writes.filter(write => write.path.endsWith('/answer'));
  assert.equal(answers.length, 1); assert.equal(answers[0].body.confirmed, true); assert.equal(answers[0].body.repositoryIds.length, 1);
  assert.equal(desktop.app.store.indexes.groups.size, 2, 'One folder and one repository were added.');
  assert.equal(offerCard(desktop, 'repositories'), null); assert.equal(desktop.launches.length, 0);
  assert.equal(await readFile(join(desktop.fixture.home, 'Web', 'shop', 'retained.txt'), 'utf8'), 'Unchanged shop.');
  assert.equal(await readFile(join(desktop.fixture.home, 'Web', 'cart', 'retained.txt'), 'utf8'), 'Unchanged cart.');
});

test('Add all imports every repository found with one answer', async t => {
  const writes = [];
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare({ repositories: ['shop', 'cart'] }), afterFetch: recordWrites(writes) });
  await startFirstOverseer(desktop);
  await waitFor(() => offerCard(desktop, 'repositories'), 'The offer did not appear.');
  assert.equal(desktop.root.querySelector("[data-action='offer-add-all']").textContent, 'Add all 2');
  await clickAndWait(desktop.root.querySelector("[data-action='offer-add-all']"));
  // Board change (P13, board 3-2f): "N repositories added in M folders."
  await waitFor(() => desktop.document.querySelector("[data-offer-note='repositoriesAddedIn']"), 'The answer was not confirmed.');
  assert.equal(desktop.document.querySelector("[data-offer-note='repositoriesAddedIn']").textContent, '2 repositories added in 1 folder.');
  const answers = writes.filter(write => write.path.endsWith('/answer'));
  assert.equal(answers.length, 1); assert.equal(answers[0].body.repositoryIds.length, 2);
  assert.equal(desktop.app.store.indexes.groups.size, 3, 'One folder and two repositories were added.');
});

test('Not now is persisted: nothing is imported and the offer stays gone after reopening', async t => {
  const writes = [];
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare(), afterFetch: recordWrites(writes) });
  await startFirstOverseer(desktop);
  await waitFor(() => offerCard(desktop, 'repositories'), 'The offer did not appear.');
  await clickAndWait(desktop.root.querySelector("[data-action='offer-not-now']"));
  await waitFor(() => offerCard(desktop, 'repositories') == null && desktop.app.startProjects.discoveryOffer.dismissed === true, 'The offer stayed after Not now.');
  const answers = writes.filter(write => write.path.endsWith('/answer'));
  assert.equal(answers.length, 1); assert.equal(answers[0].body.confirmed, false); assert.deepEqual(answers[0].body.repositoryIds, []);
  assert.equal(desktop.app.store.indexes.groups.size, 0);
  const again = await reopenDesktop(t, desktop);
  await waitFor(() => again.app.store.selected.unitId === 'root:overseer' && again.app.startProjects?.discoveryOffer, 'The reopened app did not load.');
  await delay(50);
  assert.equal(offerCard(again, 'repositories'), null); assert.equal(again.app.startProjects.discoveryOffer.dismissed, true);
  assert.ok(noWindows(again));
});

test('an offer another window already answered is refused cleanly, refreshed and never imported', async t => {
  const writes = [];
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare(), afterFetch: recordWrites(writes) });
  await startFirstOverseer(desktop);
  await waitFor(() => offerCard(desktop, 'repositories'), 'The offer did not appear.');
  const offer = desktop.app.startProjects.discoveryOffer;
  await startApi.answerRepositoryOffer(desktop.app.api, offer.id, { machine: desktop.app.startProjects.machine, repositoryIds: [], confirmed: false, expectedRevision: offer.revision });
  await clickAndWait(desktop.root.querySelector("[data-action='offer-add-all']"));
  await waitFor(() => desktop.document.querySelector("[data-offer-note='offerStale']"), 'The stale answer was not explained.');
  assert.equal(desktop.app.store.indexes.groups.size, 0, 'A stale offer imports nothing.');
  assert.equal(offerCard(desktop, 'repositories'), null);
  assert.equal(desktop.document.querySelector('[data-offer-error]'), null);
});

test('a failed answer keeps the card, says so and Retry sends the same answer once', async t => {
  const writes = []; let failed = false;
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare(), afterFetch: recordWrites(writes, async (input, init, response) => {
    if (init?.method === 'POST' && new URL(input).pathname.endsWith('/answer') && !failed) { failed = true; await response.arrayBuffer(); return new Response(JSON.stringify({ error: { code: 'service_unavailable', message: 'Unavailable.' } }), { status: 503 }); }
    return response;
  }) });
  await startFirstOverseer(desktop);
  await waitFor(() => offerCard(desktop, 'repositories'), 'The offer did not appear.');
  await clickAndWait(desktop.root.querySelector("[data-action='offer-add-all']"));
  await waitFor(() => desktop.document.querySelector("[data-offer-error='failed']"), 'The failure was not shown on the card.');
  assert.equal(desktop.document.querySelector("[data-offer-error='failed']").textContent, 'The answer was not saved.');
  assert.equal(desktop.app.store.indexes.groups.size, 0);
  await clickAndWait(desktop.root.querySelector("[data-action='offer-retry']"));
  await waitFor(() => desktop.document.querySelector("[data-offer-note='repositoryAddedOne']"), 'Retry did not complete.');
  const answers = writes.filter(write => write.path.endsWith('/answer'));
  assert.equal(answers.length, 2); assert.equal(answers[0].key, answers[1].key); assert.deepEqual(answers[0].body, answers[1].body);
  assert.equal(desktop.app.store.indexes.groups.size, 2);
});

test('an extra account found is offered in the conversation, added or skipped by answer, and a skip persists', async t => {
  const writes = [];
  const desktop = await startCoreDesktop(t, { prepare: onboardingPrepare({ repositories: [], accounts: [['.codex-work', 'auth.json'], ['.claude-old', '.credentials.json']] }), afterFetch: recordWrites(writes) });
  await startFirstOverseer(desktop);
  await waitFor(() => desktop.document.querySelectorAll("[data-offer='account']").length === 2, 'The accounts found were not offered.');
  assert.ok(noWindows(desktop));
  const cards = desktop.document.querySelectorAll("[data-offer='account']");
  const codex = cards.find(card => card.getAttribute('data-offer-home').endsWith('.codex-work'));
  // Board change (P5): the provider is named OpenAI.
  assert.match(codex.querySelector('.o-offer-title').textContent, /OpenAI/);
  await clickAndWait(codex.querySelector("[data-action='account-add']"));
  await waitFor(() => desktop.document.querySelector("[data-offer-note='accountAdded']"), 'The account was not confirmed.');
  assert.equal(writes.filter(write => write.path === '/api/v1/settings/accounts/confirm').length, 1);
  assert.equal(desktop.document.querySelectorAll("[data-offer='account']").length, 1);
  await clickAndWait(desktop.root.querySelector("[data-action='account-skip']"));
  await waitFor(() => desktop.document.querySelectorAll("[data-offer='account']").length === 0, 'The skipped account stayed.');
  assert.equal(writes.filter(write => write.path === '/api/v1/settings/accounts/skip').length, 1);
  const panel = (await request(desktop.app.api, 'GET', '/settings/accounts')).data;
  assert.equal(panel.pending.length, 0); assert.equal(panel.clients.codex.length, 2);
  const again = await reopenDesktop(t, desktop);
  await waitFor(() => again.app.store.selected.unitId === 'root:overseer', 'The reopened app did not load.');
  await delay(50);
  assert.equal(again.document.querySelectorAll("[data-offer='account']").length, 0);
});

test('first open states: no agent found, a signed-out option, Lyra unavailable and the keyboard', async t => {
  const none = await startCoreDesktop(t, { afterFetch: rewriteAgents(data => { data.connectedClients = []; data.items = []; }) });
  // Board change (P13, board 3-1): with no provider found the first open is one centered column: the line "Complete the ONEM1ND setup by connecting a
  // provider." and the button Continue setup, which goes to Settings, Agents. The choice of the Overseer's agent shows only when there is one to choose.
  await waitFor(() => none.document.querySelector('[data-onboarding="no-provider"]'), 'The first open without agents did not appear.');
  assert.equal(none.document.querySelector('[data-onboarding-pick]'), null, 'no choice to make');
  assert.equal(none.document.querySelector('[data-onboarding-empty]').querySelector('.o-noprovider-text').textContent, 'Complete the ONEM1ND setup by connecting a provider.');
  assert.equal(none.root.querySelector("[data-action='start-overseer']"), null); assert.equal(nodeText(none.root.querySelector("[data-action='connect-agent']")).trim(), 'Continue setup');
  assert.ok(noWindows(none));
  const mixed = await startCoreDesktop(t, { afterFetch: rewriteAgents(data => {
    const codex = data.connectedClients[0];
    data.connectedClients.push({ ...structuredClone(codex), id: 'claude', title: 'Claude Code' });
    data.items = [{ id: 'cursor', found: true }, { id: 'lyra', found: false }];
  }) });
  await waitFor(() => mixed.document.querySelector('[data-onboarding-pick]'), 'The choice did not appear.');
  const ids = mixed.document.querySelectorAll('[data-onboarding-option]').map(node => node.getAttribute('data-onboarding-option'));
  assert.deepEqual(ids, ['claude', 'codex', 'cursor', 'lyra']);
  assert.equal(optionState(mixed, 'cursor').querySelector('.o-rp').textContent, 'Not signed in');
  assert.equal(optionState(mixed, 'cursor').getAttribute('aria-disabled'), 'true');
  assert.equal(optionState(mixed, 'lyra').querySelector('.o-rp').textContent, 'Not available on this device');
  assert.equal(optionState(mixed, 'claude').getAttribute('aria-checked'), 'true');
  click(optionState(mixed, 'cursor')); click(optionState(mixed, 'lyra'));
  assert.equal(optionState(mixed, 'claude').getAttribute('aria-checked'), 'true', 'An option that cannot run is never chosen.');
  optionState(mixed, 'claude').focus();
  const group = mixed.document.querySelector("[role='radiogroup']");
  for (const run of group.listeners.get('keydown') ?? []) run({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(optionState(mixed, 'codex').getAttribute('aria-checked'), 'true');
  assert.equal(mixed.document.activeElement?.getAttribute('data-onboarding-option'), 'codex');
  for (const run of mixed.document.querySelector("[role='radiogroup']").listeners.get('keydown') ?? []) run({ key: 'ArrowDown', preventDefault() {} });
  assert.equal(optionState(mixed, 'claude').getAttribute('aria-checked'), 'true', 'The arrows skip options that cannot run and wrap around.');
});

test('a computer that may join an existing network holds the choice and creates nothing', async t => {
  const stored = new Map(), writes = [];
  // B21e (B15): the service's network says a M1ND runs on DESKTOP and this computer has not chosen; Start offers to join it.
  const entry = { paired: false, machine: 'STUDIO', entry: { choice: 'undecided', joinable: [{ machine: 'DESKTOP', relanId: 'relan-1', address: '10.0.0.8', port: 43120 }] }, join: null };
  const network = async (input, init, response) => {
    if (new URL(input).pathname !== '/api/v1/asks') return response;
    const payload = await response.json();
    return new Response(JSON.stringify({ ...payload, data: { ...payload.data, entry } }), { status: response.status, headers: { 'content-type': 'application/json' } });
  };
  const desktop = await startCoreDesktop(t, { storage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) }, afterFetch: recordWrites(writes, network) });
  await waitFor(() => desktop.document.querySelector('[data-onboarding-pick]'), 'The choice did not appear.');
  const baseline = writes.length;
  click(desktop.root.querySelector("[data-action='start-overseer']"));
  await waitFor(() => desktop.document.querySelector('[data-onboarding-held]'), 'The choice was not held.');
  assert.equal(desktop.app.joinCandidate, true, 'the network decides that this computer may join');
  assert.equal(writes.length, baseline, 'Nothing is created or published while create-versus-join is open.');
  await waitFor(() => desktop.document.querySelector('[data-entry="offer"]'), 'The offer to join did not show in the Overseer conversation.');
  assert.match([...desktop.document.querySelector('[data-entry-message]').querySelectorAll('p')].map(node => node.textContent).join(' '), /A M1ND is running on DESKTOP, on this network/);
  assert.ok(desktop.document.querySelector('[data-entry="offer"]').querySelector('[data-action="entry-join"]'), 'Ask to join is offered');
  assert.equal(desktop.app.unitList.catalog.some(unit => unit.role === 'overseer'), false);
  assert.equal(desktop.root.querySelector("[data-action='start-overseer']"), null);
  const held = JSON.parse(stored.get(`hivem1nd:onboarding:${desktop.app.selectedFolder}`));
  assert.equal(held.runsIn.client, 'codex'); assert.equal(held.format, 'onboarding-overseer-v1');
  renderShell(desktop.app);
  assert.ok(desktop.document.querySelector('[data-onboarding-held]'), 'The held choice survives a redraw.');
});

test('an Overseer that already exists is never offered again, and an earlier Later keeps the explicit button', async t => {
  const dismissed = await startCoreDesktop(t, { storage: { getItem: key => key.startsWith('hivem1nd:overseer:') ? 'dismissed' : null, setItem() {} } });
  await waitFor(() => dismissed.app.onboardingReady === true && dismissed.root.querySelector("[data-action='create-overseer']"), 'The explicit button did not stay.');
  assert.equal(dismissed.document.querySelector('[data-onboarding-pick]'), null);
  click(dismissed.root.querySelector("[data-action='create-overseer']"));
  await waitFor(() => dismissed.document.querySelector("[data-start-dialog='overseer']"), 'The explicit creation did not open.');
});

test('the agent choice shows only when no Overseer exists, the reads ended and the viewer may create', () => {
  const missing = discoveryApp([{ id: 'root:overseer', role: 'overseer', unit: 'overseer', removed: false }]);
  Object.assign(missing.app, { mode: 'map', onboardingReady: true });
  assert.equal(onboardingVisible(missing.app), false, 'An Overseer in the list is never offered again.');
  const first = discoveryApp([]);
  Object.assign(first.app, { mode: 'map', onboardingReady: false });
  assert.equal(onboardingVisible(first.app), false, 'Nothing shows before the reads end.');
  first.app.onboardingReady = true; assert.equal(onboardingVisible(first.app), true);
  first.app.store.capabilities = []; assert.equal(onboardingVisible(first.app), false);
  first.app.store.capabilities = ['unit.create']; first.app.startError = new ApiError(503, 'service_unavailable', 'Read again.'); assert.equal(onboardingVisible(first.app), false);
});

function discoveryApp(units) {
  const { document, root } = createTestDocument(1440);
  const app = {
    root, layout: 'desktop', language: 'en', selectedFolder: 'mind', overseerOffered: false, startDialog: null, startError: null,
    startProjects: {}, startAgents: { connectedClients: [{ id: 'codex', connected: true, title: 'Codex', scopeEnforced: true, models: [{ id: 'observed', title: 'Observed', efforts: ['high'] }] }], defaultRunsIn: null },
    startStorage: { getItem: () => null, setItem() {} },
    unitList: { catalog: [] },
    store: { capabilities: ['unit.create'], view: { units, mind: { machine: 'DESKTOP' } }, indexes: { units: new Map(), groups: new Map() }, selected: {}, settings: null },
  };
  return { app, document };
}

test('an undismissed discovery offer stays out of the way when a cluster already exists', () => {
  const app = discoveryApp([{ id: 'root:overseer', role: 'overseer', unit: 'overseer', removed: false }]).app;
  app.store.indexes.groups.set('shop', { id: 'shop', deleted: false, title: 'shop' });
  app.startProjects = { discoveryOffer: { id: 'offer-1', dismissed: false, groups: [{ id: 'web', repositories: [{ id: 'shop', name: 'shop', worktrees: [] }] }] } };
  settleOnboarding(app);
  assert.equal(app.onboardingReady, true); assert.equal(app.startDialog, null);
});

test('a failed start read hides the agent choice and a read that succeeds brings it back', async t => {
  const desktop = await startCoreDesktop(t), { app, root } = desktop;
  closeStream(app.api.live);
  await waitFor(() => desktop.document.querySelector('[data-onboarding-pick]'), 'The choice did not appear.');
  await app.startReportPending;
  let releasePrevious, releaseCurrent;
  const previous = new Promise(resolve => { releasePrevious = resolve; });
  const current = new Promise(resolve => { releaseCurrent = resolve; });
  t.after(() => { releasePrevious(); releaseCurrent(); });
  const reports = new Map([
    ['/api/v1/settings/projects', app.startProjects], ['/api/v1/settings/agents', app.startAgents],
    ['/api/v1/clusters', { items: [], total: 0 }], ['/api/v1/additions', { items: [] }],
  ]);
  let batch = 0;
  app.api.fetch = async input => {
    const url = new URL(input);
    if (url.pathname === '/api/v1/settings/projects') batch++;
    await (batch === 1 ? previous : current);
    return jsonEnvelope(200, structuredClone(reports.get(url.pathname)));
  };
  app.startError = new ApiError(503, 'service_unavailable', 'Read the reports again.'); renderShell(app);
  assert.equal(desktop.document.querySelector('[data-onboarding-pick]'), null, 'A failed read hides the choice.');
  const earlier = clickAndWait(root.querySelector('[data-action="retry-start-reports"]'));
  const later = clickAndWait(root.querySelector('[data-action="retry-start-reports"]'));
  releasePrevious();
  releaseCurrent();
  await Promise.all([earlier, later]);
  assert.ok(desktop.document.querySelector('[data-onboarding-pick]'));
  assert.equal(app.startError, null);
});

test('Start with a lost response replays the same creation once, and a failed creation keeps its choice and says Retry', async t => {
  const writes = []; let drop = true;
  const desktop = await startCoreDesktop(t, { afterFetch: async (input, init, response) => {
    if (init?.method === 'POST' && new URL(input).pathname === '/api/v1/overseer') {
      writes.push({ key: init.headers['Idempotency-Key'], body: init.body });
      if (drop) { drop = false; await response.arrayBuffer(); throw new Error('Reply lost after commit.'); }
    }
    return response;
  } });
  await waitFor(() => desktop.document.querySelector('[data-onboarding-pick]'), 'The choice did not appear.');
  closeStream(desktop.app.api.live);
  const start = desktop.root.querySelector("[data-action='start-overseer']"); click(start); click(start);
  await waitFor(() => desktop.document.querySelector('[data-onboarding-error]'), 'The unconfirmed creation was lost.');
  assert.equal(desktop.root.querySelector("[data-action='start-overseer']").textContent, 'Retry');
  assert.equal(optionState(desktop, 'codex').getAttribute('aria-checked'), 'true');
  click(desktop.root.querySelector("[data-action='start-overseer']"));
  await waitFor(() => writes.length === 2 && desktop.app.store.selected.unitId === 'root:overseer' && desktop.app.unitList.catalog.some(unit => unit.id === 'root:overseer'), 'The actual Overseer was not selected.');
  assert.equal(writes.length, 2); assert.deepEqual(writes[0], writes[1]); assert.equal(desktop.launches.length, 0);
  assert.equal(desktop.app.unitList.catalog.filter(unit => unit.id === 'root:overseer').length, 1);
  const failing = await startCoreDesktop(t, { afterFetch: async (input, init, response) => {
    if (init?.method === 'POST' && new URL(input).pathname === '/api/v1/overseer') return new Response(JSON.stringify({ error: { code: 'machine_unavailable', message: 'The selected machine is unavailable.' } }), { status: 409 });
    return response;
  } });
  await waitFor(() => failing.document.querySelector('[data-onboarding-pick]'), 'The choice did not appear.');
  closeStream(failing.app.api.live);
  failing.root.querySelector("[data-action='start-overseer']").focus(); click(failing.root.querySelector("[data-action='start-overseer']"));
  await waitFor(() => failing.document.querySelector('[data-onboarding-error]'), 'The failure was not visible.');
  assert.equal(optionState(failing, 'codex').getAttribute('aria-checked'), 'true'); assert.equal(failing.app.store.selected.unitId ?? null, null);
  assert.equal(failing.launches.length, 0); assert.ok(noWindows(failing));
  assert.equal(failing.document.activeElement?.getAttribute('data-action'), 'start-overseer');
});

test("manual presentation choices replace only their viewer override and retry without another settings write", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  await request(api, "PATCH", "/viewer", { operation: createOperation({
    method: "PATCH", path: "/viewer", body: { look: "modern", language: "en" },
  }) });
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method === "PATCH") writes.push({ path: new URL(String(input)).pathname, key: headerValue(init.headers, "Idempotency-Key") });
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(".shell"), "The desktop shell did not appear.");
  navigate(desktop.app, "settings");
  await waitFor(() => desktop.root.querySelector("[data-look='high-contrast']"), "Settings did not open.");
  const before = await countNamedEvents(fixture.root, "settings.changed");
  fixture.control.setFault({ method: "PATCH", path: "/api/v1/viewer", dropAfterCommit: true });
  click(desktop.root.querySelector("[data-look='high-contrast']"));
  await waitFor(() => desktop.root.querySelector("[data-action='retry-activity']"), "The lost viewer response did not offer Retry.");
  click(desktop.root.querySelector("[data-action='retry-activity']"));
  await waitFor(() => desktop.app.activity.get("settings")?.phase === "success", "The viewer retry did not finish.");
  assert.equal(desktop.app.look, "high-contrast");
  assert.equal(desktop.app.language, "en");
  const viewerWrites = writes.filter(item => item.path === "/api/v1/viewer");
  assert.equal(viewerWrites.length, 2);
  assert.equal(viewerWrites[0].key, viewerWrites[1].key);
  assert.equal(writes.filter(item => item.path === "/api/v1/settings").length, 1);
  assert.equal(await countNamedEvents(fixture.root, "settings.changed"), before + 1);
  let viewer = (await request(api, "GET", "/viewer")).data;
  assert.equal(viewer.look, null);
  assert.equal(viewer.language, "en");
  click(desktop.root.querySelector("[data-language='es']"));
  await waitFor(() => desktop.app.language === "es" && desktop.app.activity.get("settings")?.phase === "success", "The language override was not replaced.");
  viewer = (await request(api, "GET", "/viewer")).data;
  assert.equal(viewer.language, null);
  assert.equal(desktop.document.documentElement.lang, "es");
});

test("a lost settings or home response retries the same mutation", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    const target = String(input);
    if (!init?.body || (init.method !== "PATCH" && init.method !== "POST")) return;
    if (!target.includes("/settings")) return;
    writes.push({
      method: init.method,
      path: new URL(target).pathname,
      key: headerValue(init.headers, "Idempotency-Key"),
      body: JSON.parse(init.body),
    });
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(".shell"), "The desktop shell did not appear.");
  navigate(desktop.app, "settings");
  await waitFor(() => desktop.root.querySelector("[data-look='high-contrast']"), "Settings did not open.");
  const settingsBefore = await countNamedEvents(fixture.root, "settings.changed");
  fixture.control.setFault({ method: "PATCH", path: "/api/v1/settings", dropAfterCommit: true });
  click(desktop.root.querySelector("[data-look='high-contrast']"));
  await waitFor(() => desktop.root.querySelector("[data-action='retry-activity']"), "The lost settings response did not offer Retry.");
  click(desktop.root.querySelector("[data-language='es']"));
  await waitFor(() => desktop.root.querySelector("[data-language='es']")?.getAttribute("aria-pressed") === "true", "The later language choice did not settle.");
  assert.equal(desktop.app.actionKey === "settings" && desktop.app.actionTone === "error", false);
  assert.equal(desktop.document.querySelector("[data-live='error']").textContent.includes("The action failed."), false);
  const settingsWrites = writes.filter((item) => item.path === "/api/v1/settings");
  assert.equal(settingsWrites.length, 3);
  assert.equal(settingsWrites[0].key, settingsWrites[1].key);
  assert.equal(settingsWrites[0].body.look, "high-contrast");
  assert.equal(settingsWrites[0].body.expectedRevision, settingsWrites[1].body.expectedRevision);
  assert.equal(settingsWrites[2].key === settingsWrites[0].key, false);
  assert.equal(settingsWrites[2].body.language, "es");
  assert.equal(settingsWrites[2].body.expectedRevision === settingsWrites[0].body.expectedRevision, false);
  assert.equal(await countNamedEvents(fixture.root, "settings.changed"), settingsBefore + 2);
});

test("a resolved action clears only its own error and navigation drops stale announcements", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === "project:shop:executor-shop"), "The unit list did not load.");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.root.querySelector("[data-task='project:shop:029']"), "The task list did not load.");
  fixture.control.setFault({ method: "POST", path: "/api/v1/tasks/project:shop:029/status", status: 503, code: "service_unavailable" });
  click(desktop.root.querySelector("[data-task='project:shop:029']").querySelector("[data-action='accept']"));
  await waitFor(() => desktop.app.activity.get("task:project:shop:029")?.phase === "error", "The task failure was not kept.");
  const taskFailure = desktop.app.activity.get("task:project:shop:029");

  navigate(desktop.app, "settings");
  await waitFor(() => desktop.root.querySelector("[data-look='high-contrast']"), "Settings did not open.");
  fixture.control.setFault({ method: "PATCH", path: "/api/v1/settings", status: 503, code: "service_unavailable" });
  click(desktop.root.querySelector("[data-look='high-contrast']"));
  await waitFor(() => desktop.app.activity.get("settings")?.phase === "error", "The settings failure was not shown.");
  assert.equal(taskFailure.phase, "error");
  desktop.app.embeddedHost = { embeddedUpdate() {} };
  navigate(desktop.app, "document");
  assert.equal(desktop.root.querySelector("[data-activity='task:project:shop:029']"), null);
  assert.equal(desktop.document.querySelector("[data-live='error']").textContent.includes("The action failed."), false);
  assert.equal(desktop.document.querySelectorAll("[data-live='status']").length, 1);
  assert.equal(desktop.document.querySelectorAll("[data-live='error']").length, 1);
  navigate(desktop.app, "settings");
  click(desktop.root.querySelector("[data-action='retry-activity'][data-activity='settings']"));
  await waitFor(() => desktop.app.activity.get("settings")?.phase === "success", "The settings retry did not finish.");
  assert.equal(desktop.app.actionKey === "settings" && desktop.app.actionTone === "error", false);
  assert.equal(desktop.document.querySelector("[data-live='error']").textContent.includes("The action failed."), false);
  assert.equal(desktop.app.activity.get("task:project:shop:029").phase, "error");

  navigate(desktop.app, "blueprint");
  assert.equal(desktop.root.querySelector("[data-activity='task:project:shop:029']"), null);
  assert.equal(desktop.document.querySelector("[data-live='error']").textContent.includes("The action failed."), false);
  assert.equal(desktop.document.querySelectorAll("[data-live='status']").length, 1);
  assert.equal(desktop.document.querySelectorAll("[data-live='error']").length, 1);
  assert.equal(desktop.app.activity.get("task:project:shop:029").phase, "error");
  navigate(desktop.app, "map");
  assert.equal(desktop.root.querySelector("[data-activity='task:project:shop:029']") != null, true);

  navigate(desktop.app, "chats");
  await waitFor(() => desktop.app.chatList?.catalog?.length, "The chat list did not load.");
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === chat.id && desktop.root.querySelector("[data-composer]"), "The chat did not open.");
  fixture.control.setFault({ method: "POST", path: `/api/v1/chats/${chat.id}/messages`, status: 503, code: "timeout" });
  typeInput(desktop.root.querySelector("[data-composer]"), "Retry me", 0, 8);
  click(desktop.root.querySelector("[data-action='send']"));
  await waitFor(() => desktop.root.querySelector("[data-action-note]")?.getAttribute("data-code") === "timeout", "The chat failure was not announced.");
  assert.equal(desktop.document.querySelector("[data-live='error']").textContent.length > 0, true);
  click(desktop.root.querySelector("[data-action='retry-message']"));
  await waitFor(() => [...desktop.root.querySelectorAll("[data-message]")].some((node) => nodeText(node).includes("Retry me") && node.getAttribute("data-pending") == null), "The retried chat was not delivered.");
  assert.notEqual(desktop.app.actionKey, `chat:${chat.id}`);
  assert.notEqual(desktop.root.querySelector("[data-action-note]")?.getAttribute("data-code"), "timeout");
  assert.equal(desktop.document.querySelector("[data-live='error']").textContent.includes("timed out"), false);
  assert.equal(desktop.app.activity.get("task:project:shop:029").phase, "error");
  assert.equal(desktop.document.querySelectorAll("[data-live='status']").length, 1);
  assert.equal(desktop.document.querySelectorAll("[data-live='error']").length, 1);
});

test("a failed connection stays open and retries the same targets", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    const target = String(input);
    if (init?.method !== "PUT" || !target.includes("/lead")) return;
    writes.push({
      path: decodeURIComponent(new URL(target).pathname),
      key: headerValue(init.headers, "Idempotency-Key"),
      body: JSON.parse(init.body),
    });
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.mapState?.onConnect && desktop.app.unitList?.catalog?.length, "The map did not offer a connection.");
  const units = desktop.app.unitList.catalog;
  const master = units.find((unit) => unit.role === "master");
  const target = units.find((unit) => unit.role !== "master" && unit.leadId && unit.revision);
  const source = units.find((unit) => unit.id === target.leadId);
  desktop.app.mapState.onConnect({ source: source.id, target: master.id });
  await waitFor(() => desktop.document.querySelector("dialog")?.getAttribute("open") != null, "The connection dialog did not open.");
  click(desktop.document.querySelector("button.primary"));
  await waitFor(() => desktop.document.querySelector("[data-dialog-error]")?.textContent.includes("not valid"), "A rejected connection did not reopen with its failure note.");
  assert.equal(desktop.document.querySelector("dialog").getAttribute("open") != null, true);
  assert.equal(desktop.document.querySelector("[data-dialog-error]").getAttribute("data-code"), "invalid_lead");
  assert.equal(desktop.app.mapState.pendingConnect, null);
  assert.equal(desktop.root.querySelector("[data-pending-edge]"), null);
  assert.equal(desktop.app.mapState.selection.has(master.id), true);
  assert.equal(writes.length, 0);
  click(desktop.document.querySelector("dialog").querySelector("button"));
  await waitFor(() => desktop.document.querySelector("dialog") == null, "Cancel did not close the dialog.");

  desktop.app.mapState.onConnect({ source: source.id, target: target.id });
  await waitFor(() => desktop.document.querySelector("button.primary"), "The connection dialog did not return.");
  fixture.control.setFault({ method: "PUT", path: `/api/v1/units/${target.id}/lead`, dropAfterCommit: true });
  click(desktop.document.querySelector("button.primary"));
  await waitFor(() => desktop.document.querySelector("[data-dialog-error]")?.textContent.includes("not known yet"), "An unknown connection result did not reopen for retry.");
  assert.equal(desktop.document.querySelector("dialog").getAttribute("open") != null, true);
  assert.equal(desktop.app.mapState.selection.has(target.id), true);
  const retry = desktop.document.querySelector("dialog").querySelector("button.primary");
  assert.equal(retry.textContent, "Retry");
  click(retry);
  await waitFor(() => desktop.document.querySelector("dialog") == null, "A resolved connection did not close.");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].path, writes[1].path);
  assert.equal(writes[0].key, writes[1].key);
  assert.deepEqual(writes[0].body, writes[1].body);
});

test("personal folders, zones and chats select one group and deletion offers only ten seconds of Undo", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const members = ["project:shop:executor-shop", "env:web:overlord-web", "project:blog:executor-shop"];
  const before = (await request(api, "GET", "/units")).data.items.map((unit) => [unit.id, unit.leadId]);
  const direct = (await request(api, "GET", "/chats", { query: { listed: "true" } })).data.items.filter((chat) => chat.kind === "direct").map((chat) => chat.id);
  const group = (await createGroup(api, "Checkout launch", members)).data;
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  // The Hierarchy's folder row is gone: the cluster's chat is a row of the conversation list and opens the cluster.
  await waitFor(() => desktop.root.querySelector(`[data-conversation="chat:${group.chatId}"]`), "The cluster chat was not listed.");
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId}"]`));
  await waitFor(() => desktop.app.thread?.chat?.id === group.chatId, "The folder did not select its linked chat.");
  assert.equal(desktop.app.store.selected.groupId, group.id);
  // A group of several agents is a room (B21d): its header, and a message box that says who answers before sending.
  assert.equal(desktop.root.querySelector(`[data-room-header="${group.id}"]`) != null, true);
  assert.equal(desktop.root.querySelector("[data-composer]").getAttribute("aria-label"), "Message Checkout launch...");
  assert.equal(desktop.root.querySelector("[data-answers]").getAttribute("data-answers"), "leader");
  navigate(desktop.app, "chats");
  desktop.app.activeHandlers.onActivate({ id: group.chatId, kind: "chat" }, "single");
  assert.equal(desktop.app.store.selected.groupId, group.id);
  // Board change (P3, 4-15): the header pair, More included, is there only for a conversation that has started (the same for a room, kind 'room').
  desktop.app.thread.chat.started = true; renderShell(desktop.app);
  // Board change (P13 follow-up, 7-5): the group menu is Rename, Move, Archive, Delete. Archive moves the group to Archived at once, with Undo (the old "Delete room");
  // Delete is for good and asks first (test\gui-conversation-menu.test.mjs, gui-wired-panels.test.mjs).
  clickAction(desktop.root, "room-more");
  assert.deepEqual(desktop.document.querySelector("[data-context-menu]").querySelectorAll("[data-action]").map(node => node.getAttribute("data-action").replace("context-", "")).filter(id => !["room-compact", "start-over"].includes(id)), ["room-rename", "room-move", "room-archive", "room-delete"]);
  clickAction(desktop.document, "context-room-archive");
  await waitFor(() => !desktop.app.store.indexes.groups.has(group.id) && desktop.root.querySelector("[data-action='map-undo']"), "The archive did not offer Undo.");
  const archived = (await request(api, "GET", "/chats", { query: { archived: "true" } })).data.items;
  assert.equal(archived.some((chat) => chat.id === group.id && chat.archived), true);
  const undoKey = desktop.app.mapToast.key;
  clickAction(desktop.root, "map-undo");
  await waitFor(() => desktop.app.store.indexes.groups.has(group.id), "Undo did not restore the group.");
  await waitFor(() => desktop.app.activity.get(undoKey)?.phase === "success", "Undo did not finish.");
  // Undo runs in Activity and selects the cluster again when it is back.
  await waitFor(() => desktop.app.store.selected.groupId === group.id && desktop.app.thread?.chat, "Undo did not select the cluster again.");
  desktop.app.thread.chat.started = true; renderShell(desktop.app);
  clickAction(desktop.root, "room-more");
  clickAction(desktop.document, "context-room-archive");
  await waitFor(() => desktop.root.querySelector("[data-action='map-undo']"), "The second archive did not offer Undo.");
  await fixture.control.advance(10001);
  const originalClock = desktop.app.api.now;
  desktop.app.api.now = () => originalClock() + 10001;
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-action='map-undo']"), null);
  const remaining = (await request(api, "GET", "/chats", { query: { listed: "true" } })).data.items;
  assert.equal(direct.every((id) => remaining.some((chat) => chat.id === id)), true);
  assert.deepEqual((await request(api, "GET", "/units")).data.items.map((unit) => [unit.id, unit.leadId]), before);
});

test('a new empty cluster has one chat and no agent or reporting change until New agent is confirmed', async t => {
  const desktop = await startCoreDesktop(t); click(desktop.document.querySelector("[data-action='cancel-agent']"));
  // New cluster moved from the Hierarchy heading to the Map's own menu.
  await waitFor(() => desktop.root.querySelector(".map")?.getAttribute("data-canvas") === "free", "The canvas did not draw.");
  const canvas = desktop.root.querySelector(".map");
  for (const handler of canvas.listeners.get("contextmenu") ?? []) handler({ type: "contextmenu", target: canvas, clientX: 900, clientY: 600, preventDefault() {} });
  click(desktop.document.querySelector("[data-action='context-new-cluster']")); const dialog = desktop.document.querySelector("[data-start-dialog='cluster']");
  typeInput(dialog.querySelector("[name='title']"), 'Planning', 0, 8); click(dialog.querySelector("[data-action='create-cluster']"));
  await waitFor(() => desktop.app.store.selected.groupId, 'The cluster was not created.');
  const id = desktop.app.store.selected.groupId; assert.equal(desktop.app.store.indexes.groups.get(id).members.length, 0);
  await waitFor(() => desktop.root.querySelector('[data-composer]'), 'The cluster composer did not open.');
  assert.equal(desktop.root.querySelector('[data-composer]').getAttribute('aria-label'), 'Message Planning');
  newAgentOfGroup(desktop.root);
  await waitFor(() => desktop.document.querySelector("[data-start-dialog='agent']"), 'The agent choices did not open.');
  const agent = desktop.document.querySelector("[data-start-dialog='agent']");
  assert.equal(agent.querySelector("[name='unit']"), null); assert.equal(agent.querySelector("[name='machine']"), null);
  click(agent.querySelector("[data-action='create-agent']"));
  await waitFor(() => desktop.app.unitList.catalog.some(unit => unit.clusterId === id), 'The derived agent was not created.');
  assert.equal(desktop.launches.length, 0); assert.equal((await request(desktop.app.api, 'GET', '/settings/agents')).data.defaultRunsIn, null);
});

test("R13 connection closes the dialog, draws immediately and Undo restores the recorded lead", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method !== "PUT" || !String(input).endsWith("/lead")) return;
    writes.push(JSON.parse(init.body));
    if (writes.length === 1) await gate;
  });
  t.after(() => release());
  t.after(() => dispose(desktop.app));
  const target = desktop.app.unitList.catalog.find((unit) => unit.id === "project:blog:executor-shop");
  const source = desktop.app.unitList.catalog.find((unit) => unit.id === "env:web:overlord-web");
  const group = (await createGroup(apiFrom(fixture.desktopUrl), "Keep membership", [target.id])).data;
  desktop.app.mapState.onConnect({ source: source.id, target: target.id });
  let dialog = desktop.document.querySelector("dialog");
  assert.match(dialog.querySelector("p").textContent, /Executor shop will report to Overlord web/);
  // Board change (P8): the word is Projects.
  assert.match(dialog.querySelector("p").textContent, /Projects and chats do not change/);
  click(dialog.querySelector("button"));
  assert.equal(writes.length, 0);
  assert.equal(desktop.app.unitList.catalog.find((unit) => unit.id === target.id).leadId, target.leadId);
  desktop.app.mapState.onConnect({ source: source.id, target: target.id });
  dialog = desktop.document.querySelector("dialog");
  click(dialog.querySelector("button.primary"));
  await waitFor(() => writes.length === 1, "The connection was not submitted.");
  assert.equal(writes[0].leadId, source.id);
  assert.equal(desktop.document.querySelector("dialog") == null, true);
  // The circle Map drew a pending edge here; the free canvas draws connections from their records (B09/B10), not a pending lead line.
  assert.equal(desktop.root.querySelector("[data-action='map-undo']") == null, true);
  assert.equal(desktop.app.unitList.catalog.find((unit) => unit.id === target.id).leadId, target.leadId);
  release();
  await waitFor(() => desktop.root.querySelector("[data-action='map-undo']") && desktop.document.querySelector("dialog") == null
    && desktop.app.unitList.catalog.find(unit => unit.id === target.id)?.leadId === source.id, "The committed connection did not offer Undo.");
  assert.equal(desktop.app.unitList.catalog.find((unit) => unit.id === target.id).leadId, source.id);
  const undoKey = desktop.app.mapToast.key;
  clickAction(desktop.root, "map-undo");
  await waitFor(() => ["success", "error"].includes(desktop.app.activity.get(undoKey)?.phase)
    && desktop.app.unitList.catalog.find(unit => unit.id === target.id)?.leadId === target.leadId, "Undo did not settle.");
  assert.equal(desktop.app.activity.get(undoKey).error?.code ?? null, null);
  assert.equal(writes.length, 2);
  assert.equal(desktop.app.unitList.catalog.find((unit) => unit.id === target.id)?.leadId, target.leadId);
  assert.equal(writes[1].leadId, target.leadId);
  assert.deepEqual((await request(apiFrom(fixture.desktopUrl), "GET", "/groups")).data.items.find((item) => item.id === group.id).members, [target.id]);
});

test("alias keyboard, menu, cancel, conflicts and Undo preserve the recorded previous alias", async (t) => {
  const fixture = await createGuiFixture(withProject());
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const id = "project:blog:executor-shop";
  const original = (await request(api, "GET", "/units/:unitId", { params: { unitId: id } })).data;
  await setUnitAlias(api, original, "Previous blog");
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method === "PATCH" && String(input).endsWith("/alias")) writes.push(JSON.parse(init.body));
  });
  t.after(() => dispose(desktop.app));
  const unit = desktop.app.unitList.catalog.find((item) => item.id === id);
  desktop.app.activeHandlers.onActivate({ id, kind: "unit", unit }, "double");
  await waitFor(() => desktop.app.thread?.chat?.members?.includes(id), "The unit chat did not open.");
  assert.equal(desktop.root.querySelector("[data-alias-input]") == null, true);
  // F2 on a Hierarchy row is gone with the Hierarchy; renaming starts from the agent's menu.
  clickAction(desktop.root, "rename-unit");
  let input = desktop.root.querySelector("[data-alias-input]");
  assert.equal(desktop.document.activeElement, input);
  typeInput(input, "Canceled", 0, 8);
  for (const handler of input.listeners.get("keydown")) handler({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(desktop.app.aliasEdit, null);
  assert.equal(writes.length, 0);
  clickAction(desktop.root, "rename-unit");
  input = desktop.root.querySelector("[data-alias-input]");
  typeInput(input, "Blog", 0, 4);
  const current = (await request(api, "GET", "/units/:unitId", { params: { unitId: id } })).data;
  await setUnitAlias(api, current, "Elsewhere");
  for (const handler of input.listeners.get("keydown")) handler({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  await waitFor(() => desktop.app.aliasEdit?.error && !desktop.app.aliasEdit.saving, "The alias conflict did not retain the draft.");
  assert.equal(desktop.app.aliasEdit.value, "Blog");
  assert.equal(desktop.root.querySelector("[data-action='map-undo']"), null);
  input = desktop.root.querySelector("[data-alias-input]");
  desktop.app.aliasEdit.value = "An older input event";
  input.value = "Blog";
  for (const handler of input.listeners.get("keydown")) handler({ key: "Enter", preventDefault() {}, stopPropagation() {} });
  await waitFor(() => !desktop.app.aliasEdit && desktop.root.querySelector("[data-action='map-undo']") && desktop.app.unitList.catalog.find((item) => item.id === id)?.alias === "Blog", "The alias retry did not commit.");
  const renamed = desktop.app.unitList.catalog.find((item) => item.id === id);
  assert.equal(renamed.alias, "Blog");
  assert.equal(renamed.id, id);
  assert.equal(renamed.leadId, original.leadId);
  // The conversation row, the canvas card and the conversation header all carry the alias.
  assert.equal(desktop.root.querySelector(`[data-conversation="${id}"]`).querySelector(".o-rn").textContent, unitDisplayName(renamed));
  assert.equal(desktop.root.querySelector(`[data-unit-id="${id}"]`).querySelector("strong").textContent, unitDisplayName(renamed));
  assert.equal(desktop.root.querySelector(`[data-conversation-header="${id}"]`).querySelector("h2").textContent, unitDisplayName(renamed));
  assert.equal(unitDisplayName(renamed).includes("Blog"), true);
  clickAction(desktop.root, "map-undo");
  await waitFor(() => desktop.app.unitList.catalog.find((item) => item.id === id)?.alias === "Elsewhere", "Undo did not restore the authoritative previous alias.");
  assert.equal(writes.at(-1).alias, "Elsewhere");
  assert.notEqual(writes.at(-1).expectedRevision, writes[0].expectedRevision);
});

test("selection actions count canonical recipients and Message all creates no personal group", async (t) => {
  const fixture = await createGuiFixture(withProject());
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  const ids = ["project:shop:executor-shop", "env:web:overlord-web", "project:blog:executor-shop"];
  desktop.app.mapState.selection = new Set(["root:master", ...ids]);
  desktop.app.mapState.onSelection([...desktop.app.mapState.selection]);
  // Board change (P5, 7-2c): the bar over the Map says how many agents are picked and has Message, Move and Delete.
  assert.equal(desktop.root.querySelector("[data-selection-count]").getAttribute("data-selection-count"), "3");
  assert.equal(nodeText(desktop.root.querySelector("[data-action='canvas-message']")), "Message");
  assert.equal(desktop.root.querySelector("[data-action='save-group']"), null);
  clickAction(desktop.root, "canvas-message");
  await waitFor(() => desktop.app.thread?.chat?.members?.length === 4, "Message all did not open all three recipients.");
  assert.deepEqual(new Set(desktop.app.thread.chat.members), new Set(["root:master", ...ids]));
  assert.equal((await request(apiFrom(fixture.desktopUrl), "GET", "/groups")).data.total, 2, "the project the fixture holds and the group Message all made (board change P18b: two agents or more make a group with its record)");
  desktop.app.mapState.selection = new Set(ids);
  desktop.app.mapState.onSelection(ids);
  desktop.app.language = "es"; desktop.app.store.viewer = { ...desktop.app.store.viewer, language: "es" };
  renderShell(desktop.app);
  assert.equal(nodeText(desktop.root.querySelector("[data-action='canvas-message']")), "Mensaje");
  desktop.app.mapState.selection.clear(); renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-selection-count]"), null, "the bar leaves with the selection");
});

test('Runs in remains a draft until Create and the default is initially unchecked', async t => {
  const desktop = await startCoreDesktop(t); const dialog = await openOverseerDialog(desktop);
  click(dialog.querySelector("[data-action='open-runs-picker']")); const picker = desktop.document.querySelector("[data-start-dialog='picker']");
  assert.ok(picker); assert.equal(picker.querySelector('[data-use-default]').checked, false);
  click(picker.querySelector("[data-action='close-runs-picker']")); click(dialog.querySelector("[data-action='cancel-agent']"));
  assert.equal(desktop.app.unitList.catalog.length, 0); assert.equal(desktop.launches.length, 0);
  assert.equal((await request(desktop.app.api, 'GET', '/settings/agents')).data.defaultRunsIn, null);
});

test('an explicit unit Runs in change survives picker redraws and persists only on Save', async t => {
  const desktop = await startCoreDesktop(t);
  await openOverseerDialog(desktop);
  click(desktop.document.querySelector('[data-action="create-agent"]'));
  await waitFor(() => desktop.app.unitList.catalog.some(unit => unit.id === 'root:overseer'), 'The Overseer was not created.');
  await waitFor(() => desktop.root.querySelector('[data-action="change-runs-in"]'), 'The stored choice control was not mounted.');
  const before = desktop.app.unitList.catalog.find(unit => unit.id === 'root:overseer');
  click(desktop.root.querySelector('[data-action="change-runs-in"]'));
  await waitFor(() => desktop.document.querySelector('[data-start-dialog="picker"]'), 'The unit picker did not open.');
  const report = (await request(desktop.app.api, 'GET', '/settings/agents')).data;
  const effort = report.connectedClients[0].models[0].efforts.find(value => value !== before.runsIn.effort);
  const picker = desktop.document.querySelector('[data-start-dialog="picker"]');
  click(picker.querySelector(`[data-action="runs-effort-${effort}"]`));
  assert.equal((await request(desktop.app.api, 'GET', '/units/:unitId', { params: { unitId: before.id } })).data.runsIn.effort, before.runsIn.effort);
  assert.ok(picker.querySelector('[data-action="save-runs-in"]')); assert.equal(picker.querySelector('[data-use-default]').checked, false);
  click(picker.querySelector('[data-action="save-runs-in"]'));
  await waitFor(() => desktop.app.unitList.catalog.find(unit => unit.id === before.id)?.runsIn.effort === effort, 'The explicit choice was not stored.').catch(async error => {
    const stored = (await request(desktop.app.api, 'GET', '/units/:unitId', { params: { unitId: before.id } })).data;
    throw new Error(`${error.message} ${JSON.stringify({ code: desktop.document.querySelector('[data-start-error]')?.getAttribute('data-start-error'), expected: effort, actual: desktop.app.unitList.catalog.find(unit => unit.id === before.id)?.runsIn.effort, stored: stored.runsIn.effort, dialogs: desktop.document.querySelectorAll('[data-start-dialog]').map(node => node.getAttribute('data-start-dialog')) })}`);
  });
  assert.equal((await request(desktop.app.api, 'GET', '/settings/agents')).data.defaultRunsIn, null);
  assert.equal(desktop.launches.length, 0);
});

// A real core with supervised Claude Code and Cursor beside Codex, and a log of every request the shell makes.
async function supervisedDesktop(t) {
  const calls = [];
  const supervised = Object.fromEntries([['claude', 'Claude Code'], ['cursor', 'Cursor']].map(([id, title]) => [id,
    createNativeAdapter(id, { fixture: true, models: ['observed'], efforts: ['high', 'xhigh'],
      describe: async () => ({ id, title, connected: true, scopeEnforced: false, boundary: 'supervised',
        models: [{ id: 'observed', title: 'Observed', efforts: ['high', 'xhigh'], modes: [] }], quota: { remainingPercent: null, period: null, known: false }, context: { known: false, compact: false } }) })]));
  const codex = createNativeAdapter('codex', { fixture: true, models: ['observed'], efforts: ['high', 'xhigh'], transcript: ['{"id":1,"result":{"thread":{"id":"owned"}}}'] });
  const desktop = await startCoreDesktop(t, { prepare: async () => ({ adapters: { codex, ...supervised } }),
    afterFetch: async (input, init, result) => { calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(init.body) : null }); return result; } });
  t.after(() => Promise.all(Object.values(supervised).map(adapter => adapter.close())));
  return { ...desktop, calls };
}
const nodeText = node => [node.textContent, ...(node.children ?? []).map(nodeText)].filter(Boolean).join(' ');
const permissionWrites = calls => calls.filter(call => call.method === 'POST' && call.path.endsWith('/settings/permissions'));
const SUPERVISED_COPY = {
  en: ['ONEM1ND cannot confine this agent on Windows. Inside its folders it works without asking; outside them, in the M1ND or with Git it asks.',
    'Ask first: it asks before every file change and command, inside its folders too.'],
  es: ['ONEM1ND no puede confinar a este agente en Windows. Dentro de sus carpetas trabaja sin consultar; fuera de ellas, en la M1ND o con Git consulta.',
    'Preguntar antes: consulta antes de cada cambio de archivos y de cada comando, también dentro de sus carpetas.'],
};
async function chooseSupervised(desktop, { automatic, client = 'claude', language = 'en' }) {
  await openOverseerDialog(desktop);
  desktop.app.language = language;
  desktop.app.startDialog.model.language = language;
  desktop.app.startDialog.paint();
  const dialog = desktop.document.querySelector("[data-start-dialog='overseer']");
  click(dialog.querySelector("[data-action='open-runs-picker']"));
  const picker = desktop.document.querySelector("[data-start-dialog='picker']");
  assert.equal(picker.querySelector('[data-native-warning]'), null, 'Codex is chosen first and shows no warning');
  const choice = picker.querySelector(`[data-action="runs-client-${client}"]`);
  assert.equal(choice.disabled, false, 'the connected supervised client is selectable');
  click(choice);
  const banner = picker.querySelector('[data-native-warning]');
  assert.ok(banner, 'the warning appears when the supervised client is chosen');
  assert.equal(banner.getAttribute('data-native-warning'), client);
  assert.ok(nodeText(banner).includes(SUPERVISED_COPY[language][0]));
  const box = picker.querySelector('[data-work-automatically]');
  assert.equal(box.checked, false, 'unchecked by default');
  assert.ok(nodeText(banner).includes(SUPERVISED_COPY[language][1]));
  if (automatic) changeControl(box, true);
  assert.equal(desktop.document.querySelectorAll('.dialog').length, 0, 'no confirmation dialog opens');
  click(picker.querySelector('[data-action="close-runs-picker"]'));
  desktop.app.language = 'en'; renderShell(desktop.app);
  return dialog;
}

test('Claude Code and Cursor show the bilingual warning; Ask first creates the exact grant after Create and Settings can revoke it', async t => {
  for (const client of ['claude', 'cursor']) for (const language of ['en', 'es']) await t.test(`${client} ${language}`, async t => {
  const desktop = await supervisedDesktop(t);
  const dialog = await chooseSupervised(desktop, { automatic: true, client, language });
  assert.equal(permissionWrites(desktop.calls).length, 0, 'choosing the box changes nothing until the agent is saved');
  click(dialog.querySelector("[data-action='create-agent']"));
  await patient(() => desktop.app.unitList.catalog.some(unit => unit.id === 'root:overseer'), 'The agent was not created.');
  await patient(() => permissionWrites(desktop.calls).length === 1, 'The Ask first grant was not created.');
  const writes = desktop.calls.filter(call => call.method !== 'GET');
  assert.ok(writes.findIndex(call => call.path.endsWith('/overseer')) < writes.findIndex(call => call.path.endsWith('/settings/permissions')), 'the grant follows the agent');
  const body = permissionWrites(desktop.calls)[0].body;
  assert.deepEqual({ ...body, expectedRevision: undefined }, { machine: body.machine, unitId: 'root:overseer', client, action: 'native.ask-first', expectedRevision: undefined });
  const listed = (await request(desktop.app.api, 'GET', '/settings/permissions')).data.agentPermissions;
  assert.deepEqual(listed.map(item => [item.unitId, item.client, item.actions]), [['root:overseer', client, ['native.ask-first']]]);
  await patient(() => desktop.root.querySelector('[data-native-mode="supervised"]'), 'The inspector did not say that the agent asks first.');
  const mode = desktop.root.querySelector('[data-native-mode]');
  assert.equal(mode.getAttribute('data-native-mode'), 'supervised'); assert.equal(mode.textContent, 'Asks first');
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-native-mode]').textContent, 'Consulta antes');
  desktop.app.language = 'en'; renderShell(desktop.app);
  // Settings, Agents, Permissions lists the grant with Revoke, which applies to the next operation in a running session.
  navigate(desktop.app, 'settings'); await desktop.app.settingsState.pending; await patient(() => desktop.app.settingsState?.loaded && !desktop.app.settingsState.loading, 'Settings did not load.');
  click(desktop.root.querySelector('[data-action="settings-tab-agents"]'));
  click(desktop.root.querySelector('[data-action="settings-open-permissions"]'));
  await patient(() => desktop.root.querySelector(`[data-permission="${listed[0].id}"]`), 'The grant is not listed in Permissions.');
  const row = desktop.root.querySelector(`[data-permission="${listed[0].id}"]`);
  assert.ok(nodeText(row).includes('root:overseer')); assert.ok(nodeText(row).includes(`Asks first in ${client === 'claude' ? 'Claude' : 'Cursor'}`));
  assert.ok(nodeText(desktop.root).includes('Revoking lets the agent work inside its folders without asking, also in a session that is already running.'));
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.ok(nodeText(desktop.root).includes('Al revocarlo, el agente trabaja dentro de sus carpetas sin consultar, también en una sesión en ejecución.'));
  desktop.app.language = 'en'; renderShell(desktop.app);
  const revoke = desktop.root.querySelector(`[data-permission="${listed[0].id}"]`).querySelector('[data-action="settings-revoke-' + listed[0].id + '"]');
  assert.ok(revoke, 'the grant has a Revoke button');
  click(revoke);
  await patient(() => desktop.calls.some(call => call.method === 'DELETE' && call.path.endsWith(`/settings/permissions/${listed[0].id}`)), 'Revoke was not requested.');
  await patient(() => desktop.app.settingsState.permissions?.agentPermissions.length === 0, 'The grant was not revoked.');
  assert.deepEqual((await request(desktop.app.api, 'GET', '/settings/permissions')).data.agentPermissions, []);
  });
});

test('leaving Ask first unchecked creates no grant, the inspector says it works in its folders, and a confined client shows nothing', async t => {
  for (const client of ['claude', 'cursor']) await t.test(client, async t => {
  const desktop = await supervisedDesktop(t);
  const dialog = await chooseSupervised(desktop, { automatic: false, client });
  click(dialog.querySelector("[data-action='create-agent']"));
  await patient(() => desktop.app.unitList.catalog.some(unit => unit.id === 'root:overseer'), 'The agent was not created.');
  await patient(() => desktop.root.querySelector('[data-native-mode]'), 'The inspector did not say how the agent works.');
  assert.equal(permissionWrites(desktop.calls).length, 0);
  assert.equal(desktop.root.querySelector('[data-native-mode]').getAttribute('data-native-mode'), 'automatic');
  assert.equal(desktop.root.querySelector('[data-native-mode]').textContent, 'Works in its folders, not confined');
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-native-mode]').textContent, 'Trabaja en sus carpetas, sin confinamiento');
  assert.deepEqual((await request(desktop.app.api, 'GET', '/settings/permissions')).data.agentPermissions, []);
  // The same agent moved to Codex shows no native line at all.
  click(desktop.root.querySelector('[data-action="change-runs-in"]'));
  await patient(() => desktop.document.querySelector('[data-start-dialog="picker"]'), 'The unit picker did not open.');
  const picker = desktop.document.querySelector('[data-start-dialog="picker"]');
  assert.equal(picker.querySelector('[data-work-automatically]').checked, false);
  click(picker.querySelector('[data-action="runs-client-codex"]'));
  assert.equal(picker.querySelector('[data-native-warning]'), null);
  click(picker.querySelector('[data-action="save-runs-in"]'));
  await patient(() => desktop.app.unitList.catalog.find(unit => unit.id === 'root:overseer')?.runsIn.client === 'codex', 'Codex was not stored.');
  await patient(() => !desktop.root.querySelector('[data-native-mode]'), 'A confined agent still shows a native line.');
  assert.equal(permissionWrites(desktop.calls).length, 0);
  });
});

test('the change Runs in picker shows an existing grant checked and unchecking it revokes the grant on Save', async t => {
  const desktop = await supervisedDesktop(t);
  const dialog = await chooseSupervised(desktop, { automatic: true });
  click(dialog.querySelector("[data-action='create-agent']"));
  await patient(() => permissionWrites(desktop.calls).length === 1 && desktop.root.querySelector('[data-native-mode="supervised"]'), 'The grant was not created.');
  click(desktop.root.querySelector('[data-action="change-runs-in"]'));
  await patient(() => desktop.document.querySelector('[data-start-dialog="picker"]'), 'The unit picker did not open.');
  const picker = desktop.document.querySelector('[data-start-dialog="picker"]');
  const box = picker.querySelector('[data-work-automatically]');
  assert.equal(box.checked, true, 'the existing grant is shown');
  changeControl(box, false);
  click(picker.querySelector('[data-action="runs-effort-xhigh"]'));
  click(picker.querySelector('[data-action="save-runs-in"]'));
  await patient(() => desktop.calls.some(call => call.method === 'DELETE' && call.path.includes('/settings/permissions/')), 'The grant was not revoked.');
  await patient(() => desktop.root.querySelector('[data-native-mode="automatic"]'), 'The inspector still says Asks first.');
  assert.deepEqual((await request(desktop.app.api, 'GET', '/settings/permissions')).data.agentPermissions, []);
  assert.equal(permissionWrites(desktop.calls).length, 1, 'no second grant');
});

test("failure causes and empty lists name the resource and its next step", async (t) => {
  assert.equal(text("en", "requestTimeout"), "The request timed out.");
  assert.equal(text("es", "requestTimeout"), "La solicitud agotó el tiempo.");
  assert.equal(text("en", "requestLimited"), "The request limit was reached.");
  assert.equal(text("es", "commentHintText"), "Seleccionar texto y escribir el comentario.");
  assert.throws(() => text("en", "emptyList"), /Unknown copy key: emptyList/);
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(".shell"), "The desktop shell did not appear.");

  navigate(desktop.app, "settings");
  await waitFor(() => desktop.root.querySelector("[data-look='high-contrast']"), "Settings did not open.");
  fixture.control.setFault({ method: "PATCH", path: "/api/v1/settings", status: 503, code: "timeout" });
  click(desktop.root.querySelector("[data-look='high-contrast']"));
  await waitFor(() => desktop.app.activity.get("settings")?.error?.code === "timeout", "The timeout was not recorded.");
  const timeoutText = desktop.root.querySelector("[data-activity='settings']")?.textContent ?? "";
  assert.equal(timeoutText.includes("The request timed out."), true);
  assert.equal(timeoutText.includes("Try again."), true);
  assert.equal(desktop.root.querySelector("[data-action='retry-activity']") != null, true);

  fixture.control.setFault({ method: "PATCH", path: "/api/v1/settings", status: 503, code: "service_unavailable" });
  click(desktop.root.querySelector("[data-action='retry-activity']"));
  await waitFor(() => desktop.app.activity.get("settings")?.error?.code === "service_unavailable", "The unavailable cause was not recorded.");
  const unavailableText = desktop.root.querySelector("[data-activity='settings']")?.textContent ?? "";
  assert.equal(unavailableText.includes("The service is unavailable."), true);
  assert.equal(unavailableText.includes("Try again."), true);

  fixture.control.setFault({ method: "PATCH", path: "/api/v1/settings", status: 429, code: "request_rate_limited" });
  click(desktop.root.querySelector("[data-action='retry-activity']"));
  await waitFor(() => desktop.app.activity.get("settings")?.error?.code === "request_rate_limited", "The limit cause was not recorded.");
  const limitedText = desktop.root.querySelector("[data-activity='settings']")?.textContent ?? "";
  assert.equal(limitedText.includes("The request limit was reached."), true);
  assert.equal(limitedText.includes("Try again."), true);
  assert.equal(limitedText.includes("Wait and try again."), false);

  navigate(desktop.app, "map");
  await waitFor(() => desktop.app.unitList && desktop.app.unitList.status !== "loading", "The unit list did not settle.");
  if (desktop.app.store.view) desktop.app.store.view.issues = [];
  desktop.app.unitList.issues = [];
  // The search that finds nothing is the conversation list's now; it names the cause and offers Clear search.
  desktop.app.conversationList.query = "zzzz-no-match";
  renderShell(desktop.app);
  // Board change (P2, 4-13a): the empty search says "No matches." and nothing else.
  assert.equal(desktop.root.querySelector("[data-empty='conversations']")?.textContent, "No matches.");
  assert.equal(desktop.root.querySelector("[data-action='clear-search']"), null);
  desktop.app.conversationList.query = "";
  renderShell(desktop.app);

  chooseFromBarMenu(desktop, 'waiting');
  await waitFor(() => desktop.app.waitingList && desktop.app.waitingList.status !== "loading" && desktop.root.querySelector("[data-waiting-panel]"), "Waiting did not open.");
  desktop.app.waitingList.items = [];
  desktop.app.waitingList.total = 0;
  desktop.app.waitingList.status = "empty";
  // B21a: Waiting lists the asks; with none it says so and where asks appear.
  desktop.app.asks = { items: [], total: 0, conversations: 0, byUnit: {}, recent: [] };
  renderShell(desktop.app);
  const waiting = desktop.root.querySelector("[data-waiting-panel]");
  assert.equal(waiting.querySelector("[data-empty='waiting']")?.textContent, "Nothing waits on you.");
  assert.equal(waiting.querySelector("[data-empty-next='waiting']")?.textContent, "Asks from agents appear here and in their conversation.");
  assert.equal(waiting.querySelector("[data-action='show-map']"), null, "the Map is already beside the panel");
  assert.equal([...desktop.root.querySelectorAll("p")].some((node) => node.textContent.includes("Nothing to show yet.")), false);

  desktop.app.waitingOpen = false;
  navigate(desktop.app, "chats");
  await waitFor(() => desktop.app.chatList?.catalog?.length, "The chat list did not load.");
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.root.querySelector("[data-composer]"), "The composer did not open.");
  await waitFor(() => desktop.app.activity.get(`chat-load:${chat.id}`)?.phase === "success", "The conversation did not finish loading.");
  desktop.app.thread.messages = [];
  desktop.app.thread.total = 0;
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-empty='chat']")?.textContent, "No messages yet. Write one below.");

  assert.equal(desktop.root.querySelector("[data-action='mailbox']"), null);
  assert.equal(desktop.root.querySelector('[data-mailbox-view]'), null);
});

test("the GUI import graph stays inside its ownership table", async () => {
  const plan = await readFile("docs/3.0/plan-gui.md", "utf8");
  const section = plan.split("## File ownership")[1].split("\n## ")[0];
  const owned = new Set([...section.matchAll(/`((?:gui\/app|test)\/[^`]+)`/g)].map((match) => match[1]));
  const integration = await readFile('docs/3.0/integration.md', 'utf8');
  assert.match(integration.split('#### T046.')[1].split('#### T047.')[0], /`gui\/app\/find-worker\.mjs`, new isolated regex worker/);
  owned.add('gui/app/embedded-apps.mjs');
  owned.add('gui/app/looks.mjs');
  // The sketch widget of the chat (boards 4-07a, 4-07b, P21).
  owned.add('gui/app/sketch.mjs');
  // The widget modules (task 074): the chat, the floating layer and the request for the internet, and what they share.
  for (const name of ['widgets', 'widget-chrome', 'widget-windows', 'widget-access', 'widget-window']) owned.add(`gui/app/${name}.mjs`);
  assert.equal(owned.has("gui/app/phone.mjs"), true);
  assert.equal(owned.has("gui/app/embed.mjs"), true);
  assert.equal(owned.has("test/gui-fixture.mjs"), true);
  const seen = new Set();
  async function walk(file) {
    const rel = relative(process.cwd(), file).replaceAll("\\", "/");
    if (seen.has(rel)) return;
    seen.add(rel);
    assert.equal(owned.has(rel), true, rel);
    const source = await readFile(file, "utf8");
    const audited = source;
    assert.equal(audited.includes("import("), false, rel);
    const specifiers = [...source.matchAll(/from "([^"]+)"/g)].map((match) => match[1]);
    for (const specifier of specifiers) {
      assert.equal(specifier.startsWith(".") || specifier.startsWith("node:"), true, specifier);
      assert.equal(/engine|cli|features|https?:|node_modules/.test(specifier), false, specifier);
      if (specifier.startsWith("node:")) {
        assert.equal(rel.startsWith("gui/"), false, specifier);
        continue;
      }
      await walk(resolve(file, "..", specifier));
    }
  }
  await walk(resolve("gui/app/main.mjs"));
  await walk(resolve("test/gui-fixture.mjs"));
  await walk(resolve("test/gui-data.mjs"));
});

function qrDigest(matrix) {
  const text = matrix.map((row) => row.map((cell) => (cell ? "1" : "0")).join("")).join("\n");
  return createHash("sha256").update(text).digest("hex");
}

function decodeHomeQrPath(commands) {
  const matrix = Array.from({ length: 37 }, () => Array(37).fill(false));
  for (const match of commands.matchAll(/M(\d+) (\d+)h1v1h-1z/g)) matrix[Number(match[2]) - 4][Number(match[1]) - 4] = true;
  // Read the version-5 function regions and unmask the byte-mode data from the rendered SVG.
  const reserved = (x, y) => x === 6 || y === 6 || (x <= 8 && y <= 8) || (x >= 29 && y <= 8)
    || (x <= 8 && y >= 29) || (x >= 28 && x <= 32 && y >= 28 && y <= 32);
  const bits = [];
  let upward = true;
  for (let right = 36; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let step = 0; step < 37; step++) {
      const y = upward ? 36 - step : step;
      for (const x of [right, right - 1]) if (!reserved(x, y)) bits.push(Number(matrix[y][x] !== ((x + y) % 2 === 0)));
    }
    upward = !upward;
  }
  let position = 0;
  const read = size => { let value = 0; while (size--) value = value * 2 + bits[position++]; return value; };
  assert.equal(read(4), 4);
  const length = read(8);
  return new TextDecoder().decode(Uint8Array.from({ length }, () => read(8)));
}

function apiFrom(url) {
  const parsed = new URL(url);
  return createApi({
    location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash },
    history: { replaceState() {} },
    fetch: globalThis.fetch.bind(globalThis),
  });
}

async function askAsPhone(fixture) {
  const home = new URL(fixture.phoneUrl).origin;
  const post = async body => {
    const response = await fetch(`${home}/api/v1/auth/phone`, { method: "POST", headers: { "Content-Type": "application/json", Origin: home }, body: JSON.stringify(body) });
    return { status: response.status, json: await response.json() };
  };
  const asked = await post({ action: "ask" });
  if (asked.status !== 201) return { status: asked.status, code: asked.json.error?.code };
  const answer = await post({ action: "poll", id: asked.json.data.id, poll: asked.json.data.poll });
  return { status: answer.status, ...answer.json.data };
}

function jsonEnvelope(status, data) {
  const body = JSON.stringify({
    contract: "hivem1nd-gui-v3", // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    data,
    meta: { requestId: "req", readAt: "2026-10-10T12:00:00.000Z", eventCursor: "0", sync: "local" },
  });
  return { status, ok: status >= 200 && status < 300, headers: { get() { return null; } }, text: async () => body };
}

function noteText(booted) {
  return booted.root.querySelector("[data-action-note]")?.textContent ?? "";
}

function typeInput(node, value, start, end) {
  node.value = value;
  node.selectionStart = start;
  node.selectionEnd = end;
  node.focus();
  for (const handler of node.listeners?.get("input") ?? []) handler();
}

function click(node) {
  for (const handler of node?.listeners?.get("click") ?? []) handler({ preventDefault() {}, target: node });
}

// The desktop Map's bar holds the modes, the phone and the menu: Waiting and Activity are entries of that menu.
function chooseFromBarMenu(desktop, entry) {
  click(desktop.root.querySelector("[data-action='bar-more']"));
  const item = desktop.document.querySelector('[data-context-menu]')?.querySelector(`[data-action='context-${entry}']`);
  assert.ok(item, `The bar menu has no ${entry} entry.`);
  click(item);
}

// Cards picked on the canvas: the Map holds the selection and tells the shell.
function selectOnCanvas(desktop, units) {
  desktop.app.mapState.selection = new Set(units.map(unit => unit.id));
  desktop.app.mapState.onSelection([...desktop.app.mapState.selection]);
}

// The canvas has its own menu: a right click on empty ground lists New cluster.
function chooseFromCanvasMenu(desktop, entry) {
  desktop.app.mapState.onContextMenu({ kind: 'map', x: 40, y: 40 });
  const item = desktop.document.querySelector('[data-context-menu]')?.querySelector(`[data-action='context-${entry}']`);
  assert.ok(item, `The canvas menu has no ${entry} entry.`);
  click(item);
}

// A library row waits in a folded folder until the folders above it are opened, so a test opens them as a person would before it presses the row.
function clickAndWait(node) {
  return Promise.all([...(node?.listeners?.get("click") ?? [])].map(handler => handler({ preventDefault() {}, target: node })));
}

function clickAction(root, action) {
  const node = root.querySelector(`[data-action='${action}']`);
  const event = { target: node, preventDefault() {} };
  let current = node;
  while (current) {
    for (const handler of current.listeners?.get("click") ?? []) handler(event);
    current = current.parent;
  }
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") return headers.get(name) ?? headers.get(name.toLowerCase());
  return headers[name] ?? headers[name.toLowerCase()] ?? null;
}

async function countNamedEvents(root, name) {
  const entries = await readdir(root, { recursive: true });
  const hit = entries.find((entry) => String(entry).endsWith("event-ledger.json"));
  if (!hit) return 0;
  const ledger = JSON.parse(await readFile(join(root, String(hit)), "utf8"));
  return ledger.records.filter((record) => record.name === name).length;
}

function columnIndex(column, node) {
  let current = node;
  while (current && current.parent !== column) current = current.parent;
  return column.children.indexOf(current);
}

async function waitFor(check, label) {
  await patient(check, label);
}

// The ceiling is patient because the whole suite shares a loaded machine; every wait still ends on its condition.
async function patient(check, label, limit = 30000) {
  for (const deadline = Date.now() + limit; Date.now() < deadline; await delay(25)) if (check()) return;
  throw new Error(label);
}

async function until(check) {
  await patient(check, "The phone shell did not reach the expected state.");
}

function sseFrame(name, id, data) {
  const envelope = {
    contract: "hivem1nd-events-v3", // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    at: "2026-10-11T12:00:00.000Z",
    machine: "QA",
    source: { kind: "service", id: "fixture", unitId: "root:master" },
    data,
  };
  return `id: ${id}\nevent: ${name}\ndata: ${JSON.stringify(envelope)}\n\n`;
}

function sameCursorStream(eventsReady, cursor) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      await eventsReady;
      const id = cursor();
      const reset = sseFrame("stream.reset", id, { reason: "service_restarted", cursor: id });
      const ready = sseFrame("stream.ready", id, {
        cursor: id,
        readAt: "2026-10-11T12:00:00.000Z",
        capabilities: DESKTOP,
      });
      controller.enqueue(encoder.encode(reset + ready));
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
  });
}

async function bootWithFetch(url, width, fetchImpl, extras = {}, onDocument = null) {
  const { document, root, view } = createTestDocument(width);
  onDocument?.(document);
  const parsed = new URL(url);
  const app = await mount(root, {
    location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash },
    history: { replaceState() {} },
    fetch: fetchImpl,
    ...extras,
  });
  return { app, root, view, document };
}

async function startCoreDesktop(t, { afterFetch = null, storage = null, width = 1440, prepare = null, onDocument = null } = {}) {
  const fixture = await makeCoreFixture();
  const origin = join(fixture.root, 'origin'); await mkdir(origin, { recursive: true });
  const adapter = createNativeAdapter('codex', { fixture: true, models: ['observed'], efforts: ['high', 'xhigh'], transcript: ['{"id":1,"result":{"thread":{"id":"owned"}}}'] });
  const launches = [], original = adapter.create.bind(adapter); adapter.create = async input => { launches.push(input); return original(input); };
  const prepared = await prepare?.(fixture) ?? {};
  const core = await composeCore({ store: fixture.store, paths: { ...fixture.paths, origin }, now: () => fixture.clock.now,
    homeDir: fixture.home, env: fixture.env, projects: [], adapters: { codex: adapter }, probeAgents: async () => ({}), ...prepared });
  const address = `http://127.0.0.1:${core.http.port}`;
  const response = await fetch(`${address}/api/v1/auth/local`, { method: 'POST', headers: { origin: address, authorization: `Bearer ${core.bootstrap.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ embedded: false, hostOrigin: null, look: null, language: null }) });
  assert.equal(response.status, 201);
  const token = (await response.json()).data.token;
  const desktop = await bootWithFetch(`${address}/#session=${token}`, width, async (input, init) => {
    const result = await fetch(input, init); return afterFetch ? afterFetch(input, init, result) : result;
  }, { storage }, onDocument);
  t.after(async () => { dispose(desktop.app); await core.http.close(); await adapter.close(); await disposeCoreFixture(fixture); });
  return { ...desktop, launches, core, fixture };
}

async function bootApp(url, width, urls, onFetch) {
  const { document, root, view } = createTestDocument(width);
  const parsed = new URL(url);
  const app = await mount(root, {
    location: { origin: parsed.origin, pathname: parsed.pathname, search: parsed.search, hash: parsed.hash },
    history: { replaceState() {} },
    fetch: async (input, init) => {
      urls.push(String(input));
      if (onFetch) await onFetch(input, init);
      return fetch(input, init);
    },
  });
  // These tests drive slow requests with mocked timers, so the notice shows at once; its five second wait has its own test.
  app.slowNoticeAfterS = 0;
  if (parsed.hash || parsed.pathname === "/phone") {
    await waitFor(() => app.bootSettled && !app.bootReading, "The application did not finish its initial read.");
  }
  return { app, root, view, document };
}

function fakeParent() {
  const parent = { sent: null, postMessage(data, origin) { this.sent = { data, origin }; } };
  return { parent, transport: { parent, addEventListener() {}, removeEventListener() {} } };
}

async function bootstrapSecret(root) {
  const entries = await readdir(root, { recursive: true });
  const hit = entries.find((entry) => String(entry).endsWith("bootstrap.json"));
  return JSON.parse(await readFile(join(root, hit), "utf8")).secret;
}

async function localViewer(fixture, secret, viewer) {
  const response = await fetch(`${fixture.origin}/api/v1/auth/local`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: fixture.origin, Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ embedded: true, hostOrigin: "http://127.0.0.1:9", look: viewer.look, language: viewer.language }),
  });
  const json = await response.json();
  assert.equal(response.status, 201);
  return json.data;
}

function localTime(stamp) {
  return new Intl.DateTimeFormat("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(stamp));
}

// The test document keeps each node's own text; a notice (B21c) holds its words in children, so its whole text is gathered.
function deepText(node) { return node ? String(node.textContent ?? '') + (node.children ?? []).map(deepText).join('') : node; }

function createTestDocument(width = 390) {
  const document = {
    documentElement: null,
    body: null,
    activeElement: null,
    defaultView: null,
    createElement(tag) { return make(tag, null); },
    createElementNS(namespace, tag) { return make(tag, namespace); },
    createTextNode(value) { return make("#text", null, String(value)); },
    createDocumentFragment() { return make("#fragment", null); },
  };
  const view = {
    parent: null,
    innerWidth: width,
    innerHeight: 844,
    getComputedStyle() { return { getPropertyValue: (name) => ({ "--text": "#f5f1f6", "--accent": "#bdcd79", "--waiting": "#e6c06f", "--card": "#211a27" })[name] ?? "" }; },
    btoa, URL, setTimeout, clearTimeout,
    listeners: new Map(),
    addEventListener(type, handler) {
      const list = this.listeners.get(type) ?? [];
      list.push(handler);
      this.listeners.set(type, list);
    },
    removeEventListener() {},
    requestAnimationFrame() { return 0; },
    postMessage() {},
  };
  document.defaultView = view;
  function make(tag, namespace, text = "") {
    const node = {
      tag,
      tagName: tag.startsWith("#") ? "" : String(tag).toUpperCase(),
      namespace,
      children: [],
      get childNodes() { return this.children; },
      attributes: new Map(),
      listeners: new Map(),
      className: "",
      textContent: text,
      value: "",
      disabled: false,
      tabIndex: 0,
      scrollTop: 0,
      clientWidth: width,
      clientHeight: 640,
      get offsetHeight() {
        if (Number.isFinite(this._offsetHeight)) return this._offsetHeight;
        if (this.getAttribute?.("data-message")) return 48;
        return 0;
      },
      get offsetTop() {
        if (Number.isFinite(this._offsetTop)) return this._offsetTop;
        const parent = this.parent;
        if (!parent?.children) return 0;
        let top = 0;
        for (const child of parent.children) {
          if (child === this) return top;
          top += child.offsetHeight || 0;
        }
        return 0;
      },
      get scrollHeight() {
        if (Number.isFinite(this._scrollHeight)) return this._scrollHeight;
        return (this.children ?? []).reduce((sum, child) => sum + (child.offsetHeight || 0), 0);
      },
      isConnected: true,
      style: {},
      dataset: {},
      contentWindow: tag === "iframe" ? {} : null,
      getContext() { return { measureText: (value) => ({ width: String(value).length * 8 }) }; },
      set src(url) {
        this._src = url;
        if (tag !== "iframe") return;
        const frame = this;
        Promise.resolve().then(async () => {
          const html = await (await fetch(url)).text();
          const scriptUrl = html.match(/<script type="module" src="([^"]+)"/)[1];
          const script = await (await fetch(scriptUrl)).text();
          const prior = globalThis.document;
          globalThis.document = document;
          try {
            const parent = { postMessage(data) { for (const handler of view.listeners.get("message") ?? []) handler({ source: frame.contentWindow, data }); } };
            await new Function("parent", `return (async () => { ${script} })()`)(parent);
          } finally { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; }
        });
      },
      ownerDocument: document,
      setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === "class") this.className = String(value);
        if (name.startsWith("data-")) {
          const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          this.dataset[key] = String(value);
        }
      },
      getAttribute(name) { return this.attributes.get(name) ?? null; },
      insertBefore(kid, reference) {
        kid.parent = this; kid.parentNode = this;
        const at = reference ? this.children.indexOf(reference) : -1;
        if (at < 0) this.children.push(kid); else this.children.splice(at, 0, kid);
        return kid;
      },
      append(...kids) { for (const kid of kids) this.appendChild(kid && typeof kid === "object" ? kid : document.createTextNode(String(kid))); },
      appendChild(kid) {
        if (kid == null) return;
        kid.parent = this;
        kid.parentNode = this;
        this.children.push(kid);
      },
      replaceChildren(...kids) {
        this.children = [];
        this.append(...kids);
      },
      addEventListener(type, handler) {
        const list = this.listeners.get(type) ?? [];
        list.push(handler);
        this.listeners.set(type, list);
      },
      removeEventListener() {},
      querySelector(selector) { return find(this, selector, false); },
      querySelectorAll(selector) { return find(this, selector, true); },
      focus() { this.ownerDocument.activeElement = this; },
      setSelectionRange(start, end, direction = "none") {
        this.selectionStart = start;
        this.selectionEnd = end;
        this.selectionDirection = direction;
      },
      contains(node) {
        let current = node;
        while (current) {
          if (current === this) return true;
          current = current.parent;
        }
        return false;
      },
      showModal() { this.setAttribute("open", ""); },
      close() {
        this.removeAttribute("open");
        for (const handler of this.listeners.get("close") ?? []) handler();
      },
      remove() {
        const parent = this.parentNode ?? this.parent;
        if (!parent?.children) return;
        parent.children = parent.children.filter((child) => child !== this);
        this.parent = null;
        this.parentNode = null;
      },
      removeAttribute(name) {
        this.attributes.delete(name);
        if (name.startsWith("data-")) {
          const key = name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
          delete this.dataset[key];
        }
      },
      closest(selector) {
        let current = this;
        while (current) {
          if (selectorMatches(current, selector)) return current;
          current = current.parent;
        }
        return null;
      },
      getBoundingClientRect() { return { left: 0, top: 0, width, height: 700 }; },
    };
    // A failed assertion prints its node with depth 1000 and getters; links back up the tree would print the whole document,
    // which once exhausted the machine's memory. Only the node's own subtree stays enumerable.
    for (const key of ["parent", "parentNode", "ownerDocument", "listeners"]) {
      Object.defineProperty(node, key, { value: node[key] ?? null, writable: true, enumerable: false, configurable: true });
    }
    return node;
  }
  function find(node, selector, all) {
    const found = [];
    const visit = (current) => {
      for (const child of current.children ?? []) {
        if (selectorMatches(child, selector)) found.push(child);
        visit(child);
      }
    };
    visit(node);
    return all ? found : (found[0] ?? null);
  }
  document.documentElement = make("html");
  document.body = make("body");
  document.documentElement.append(document.body);
  const root = make("div");
  document.body.append(root);
  document.querySelector = (selector) => find(document.documentElement, selector, false);
  document.querySelectorAll = (selector) => find(document.documentElement, selector, true);
  return { document, root, view };
}

function selectorMatches(node, selector) {
  return selector.split(",").some((part) => selectorPart(node, part.trim()));
}

function selectorPart(node, selector) {
  if (!node || node.tag === "#text") return false;
  let rest = selector;
  if (/^[A-Za-z]/.test(rest)) {
    const tag = /^[A-Za-z][\w-]*/.exec(rest)[0];
    if (node.tag !== tag) return false;
    rest = rest.slice(tag.length);
  }
  while (rest.startsWith(".")) {
    const name = /^[\w-]+/.exec(rest.slice(1))?.[0];
    if (!name || !String(node.className ?? "").split(/\s+/).includes(name)) return false;
    rest = rest.slice(1 + name.length);
  }
  while (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end < 0) return false;
    const body = rest.slice(1, end);
    const eq = body.indexOf("=");
    const name = eq === -1 ? body : body.slice(0, eq);
    const expected = eq === -1 ? null : body.slice(eq + 1).replace(/^["']|["']$/g, "");
    const actual = node.getAttribute?.(name);
    if (actual == null || (expected != null && actual !== expected)) return false;
    rest = rest.slice(end + 1);
  }
  return rest.length === 0;
}

test("unit removal acts at once without a modal, retries the same write and restores visibility with Undo", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const id = "project:blog:executor-shop";
  const group = (await createGroup(api, "Shared work", [id, "project:shop:executor-shop"])).data;
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], (input, init) => {
    if (init?.method === "DELETE" && String(input).includes("/units/")) writes.push({ key: init.headers["Idempotency-Key"], body: init.body });
  });
  t.after(() => dispose(desktop.app));
  const choose = () => { desktop.app.mapState.selection = new Set([id]); desktop.app.mapState.onSelection([id]); };
  choose();
  // Removing archives the agent and Undo brings it back, so no modal asks first (B21c): the removal runs in Activity at once.
  fixture.control.setFault({ method: "DELETE", path: `/api/v1/units/${id}`, dropAfterCommit: true });
  clickAction(desktop.root, "remove-unit");
  assert.equal(desktop.document.querySelector("dialog[open], [data-remove-unit]"), null);
  // The unconfirmed removal fails in Activity, and its Retry replays the same write.
  await waitFor(() => desktop.root.querySelector("[data-queue-state='failed']"), "The unconfirmed removal did not wait in Activity.");
  click(desktop.root.querySelector("[data-action='queue-retry']"));
  await waitFor(() => desktop.root.querySelector("[data-action='map-undo']"), "The replayed removal did not offer Undo.");
  assert.equal(writes.length, 2);
  assert.equal(writes[0].key, writes[1].key);
  assert.equal(writes[0].body, writes[1].body);
  assert.match(deepText(desktop.root.querySelector("[data-map-toast]")), /Archived/);
  // The dialog closes once the service confirms; the lists catch up behind it.
  await waitFor(() => !desktop.app.unitList.catalog.some((unit) => unit.id === id) && desktop.app.store.indexes.groups.get(group.id)?.members.length === 1, "The lists did not catch up with the removal.");
  assert.deepEqual(desktop.app.store.indexes.groups.get(group.id).members, ["project:shop:executor-shop"]);
  assert.equal((await request(api, "GET", "/units", { query: { archived: "true" } })).data.items[0].id, id);
  const undoKey = desktop.app.mapToast.key;
  clickAction(desktop.root, "map-undo");
  await waitFor(() => ["success", "error"].includes(desktop.app.activity.get(undoKey)?.phase), "Undo did not finish.");
  assert.equal(desktop.app.activity.get(undoKey)?.phase, "success", `${desktop.app.activity.get(undoKey)?.error?.message} ${desktop.app.activity.get(undoKey)?.error?.details?.path}`);
  await waitFor(() => desktop.app.unitList.catalog.some((unit) => unit.id === id), "Undo did not restore the unit.");
  await waitFor(() => desktop.app.store.indexes.groups.get(group.id)?.members.includes(id), "Undo did not restore group membership.");
  assert.equal((await request(api, "GET", "/units/:unitId", { params: { unitId: id } })).data.sessionIds.length, 0);
});

test("a unit remains visible while stop acknowledgment is pending and Undo does not restart its session", async (t) => {
  let release, entered;
  const waiting = new Promise((resolve) => { entered = resolve; });
  const fixture = await createGuiFixture({ stopNative: () => { entered(); return new Promise((resolve) => { release = resolve; }); } });
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  const id = "project:shop:executor-shop";
  const unit = desktop.app.unitList.catalog.find((unit) => unit.id === id);
  desktop.app.mapState.selection = new Set([id]);
  desktop.app.mapState.onSelection([id]);
  clickAction(desktop.root, "remove-unit");
  assert.equal(desktop.document.querySelector("dialog[open], [data-remove-unit]"), null, "no modal before a removal that Undo reverses");
  const api = apiFrom(fixture.desktopUrl);
  await waiting;
  assert.equal((await request(api, "GET", "/units/:unitId", { params: { unitId: id } })).data.removed, false);
  release({ acknowledged: true });
  await waitFor(() => desktop.root.querySelector("[data-action='map-undo']"), "Acknowledged removal did not commit.");
  await waitFor(() => !desktop.app.unitList.catalog.some((unit) => unit.id === id), "The list did not catch up with the removal.");
  clickAction(desktop.root, "map-undo");
  await waitFor(() => desktop.app.unitList.catalog.some((unit) => unit.id === id), "Undo did not restore the stopped unit.");
  assert.equal((await request(api, "GET", "/units/:unitId", { params: { unitId: id } })).data.sessionIds.length, 0);
});

test('the Executor form defaults to one task, rejects an empty task, and cancels a kept-open chat start', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const writes = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method === 'POST' && init.body) writes.push({ url: String(input), body: JSON.parse(init.body) });
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length, 'The units did not load.');
  const operation = createOperation({ method: 'POST', path: '/units', body: { unit: 'executor-session', role: 'executor', scope: { kind: 'project', name: 'shop' }, machine: 'DESKTOP', leadId: null, job: null, model: null } });
  const unit = (await request(desktop.app.api, 'POST', '/units', { operation })).data;
  await waitFor(() => desktop.app.unitList?.catalog?.some((item) => item.id === unit.id), 'The new unit did not load.');
  desktop.app.activeHandlers.onActivate({ id: unit.id, kind: 'unit', unit }, 'double');
  await waitFor(() => desktop.app.inspectorData?.unitId === unit.id, 'The unit inspector did not load.');
  click(desktop.root.querySelector('[data-action="start-session"]'));
  await waitFor(() => desktop.document.querySelector('[data-form="session"]'), 'The session form did not open.');
  const form = desktop.document.querySelector('[data-form="session"]');
  const modes = form.querySelectorAll('[name="runMode"]');
  assert.equal(modes.find((item) => item.checked).value, 'task');
  click(form.querySelector('[data-action="confirm-form"]'));
  assert.equal(form.querySelector('[data-field-error="prompt"]').textContent, text('en', 'taskRequired'));
  assert.equal(writes.some((item) => item.url.endsWith('/session')), false);
  for (const mode of modes) mode.checked = mode.value === 'chat';
  click(form.querySelector('[data-action="confirm-form"]'));
  await waitFor(() => desktop.app.sessionRequestId && desktop.root.querySelector('[data-action="cancel-start"]'), 'The start did not stay tracked.');
  const started = writes.find((item) => item.url.endsWith('/session'));
  assert.equal(started.body.runMode, 'chat');
  assert.equal(started.body.taskId, null);
  assert.equal(started.body.prompt, null);
  const requestId = desktop.app.sessionRequestId;
  click(desktop.root.querySelector('[data-action="cancel-start"]'));
  await waitFor(() => desktop.app.sessionRequest?.state === 'canceled', 'The canceled start was not acknowledged.');
  assert.equal(desktop.app.sessionRequestId, requestId);
  assert.equal(writes.filter((item) => item.url.endsWith('/session')).length, 1);
});

test('Work keeps Stop apart from authored chat and retains the composer and thread', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length, 'The units did not load.');
  const unit = desktop.app.unitList.catalog.find((item) => item.id === 'project:shop:executor-shop');
  desktop.app.activeHandlers.onActivate({ id: unit.id, kind: 'unit', unit }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-action="session-work"]'), 'The session tabs did not open.');
  await waitFor(() => desktop.app.thread?.chat?.kind === 'direct' && desktop.app.thread.chat.members.includes(unit.id), 'The agent chat did not open.');
  const chatId = desktop.app.thread.chat.id;
  assert.equal(desktop.root.querySelector('[data-action="stop-step"]'), null);
  typeInput(desktop.root.querySelector('[data-composer]'), 'Keep this draft', 2, 5);
  click(desktop.root.querySelector('[data-action="session-work"]'));
  await waitFor(() => desktop.root.querySelector('[data-session-work]'), 'Work did not open.');
  assert.ok(desktop.root.querySelector('[data-action="stop-step"]'));
  assert.equal(desktop.root.querySelector('.transcript'), null);
  assert.equal(desktop.app.thread.chat.id, chatId);
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Keep this draft');
  click(desktop.root.querySelector('[data-action="session-chat"]'));
  assert.equal(desktop.app.thread.chat.id, chatId);
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Keep this draft');
});

test('two optimistic sends leave the composer free and preserve text typed while either settles', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const calls = [];
  const gates = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method !== 'POST' || !new URL(input).pathname.endsWith('/messages') || !String(input).includes('/chats/')) return;
    calls.push({ body: JSON.parse(init.body), key: init.headers['Idempotency-Key'] });
    await new Promise((resolve) => gates.push(resolve));
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, 'The chats did not load.');
  navigate(desktop.app, 'chats');
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: 'chat' }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-composer]'), 'The composer did not open.');
  for (const body of ['First draft', 'Second draft']) {
    typeInput(desktop.root.querySelector('[data-composer]'), body, 0, body.length);
    click(desktop.root.querySelector('[data-action="send"]'));
    assert.equal(desktop.root.querySelector('[data-composer]').value, '');
    assert.equal(Boolean(desktop.root.querySelector('[data-action="send"]').disabled), false);
  }
  await waitFor(() => calls.length === 2, 'The independent sends did not start.');
  assert.notEqual(calls[0].key, calls[1].key);
  assert.equal(desktop.root.querySelectorAll('[data-send-state="sending"]').length, 2);
  assert.equal(desktop.app.thread.pendingSends.size, 2);
  typeInput(desktop.root.querySelector('[data-composer]'), 'Third draft', 2, 5);
  gates[1]();
  await waitFor(() => desktop.app.thread.pendingSends.size === 1, 'The second send did not settle.');
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Third draft');
  gates[0]();
  await waitFor(() => desktop.app.thread.pendingSends.size === 0, 'The first send did not settle.');
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Third draft');
  assert.equal(desktop.root.querySelector('[data-composer]').selectionStart, 2);
  const own = desktop.app.thread.messages.filter((message) => calls.some((call) => call.key === message.operationId));
  assert.equal(own.length, 2);
  assert.equal(new Set(own.map((message) => message.id)).size, 2);
  const message = own[0];
  const members = chat.members.filter((id) => id !== 'root:master');
  assert.equal(message.delivery.state, 'stored');
  assert.ok(desktop.root.querySelector('[data-send-state="storedReceipt"]'));
  for (const unitId of members) await fixture.control.acknowledgeChat(chat.id, message.id, unitId);
  await waitFor(() => message.delivery.state === 'delivered', 'The recipient submissions did not update delivery.');
  assert.ok(desktop.root.querySelector('[data-send-state="deliveredReceipt"]').textContent.includes('Delivered'));
  for (const unitId of members) await fixture.control.acknowledgeChat(chat.id, message.id, unitId, { read: true });
  await waitFor(() => message.delivery.state === 'read', 'The recipient reads did not update delivery.');
  desktop.app.language = 'es';
  renderShell(desktop.app);
  assert.ok(desktop.root.querySelector('[data-send-state="readReceipt"]').textContent.includes('Leído'));
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Third draft');
});

test('an unconfirmed row retries its own payload once while preserving the next composer draft', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const calls = [];
  let release;
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method !== 'POST' || !new URL(input).pathname.endsWith('/messages') || !String(input).includes('/chats/')) return;
    calls.push({ body: init.body, key: init.headers['Idempotency-Key'] });
    if (calls.length > 1) await new Promise((resolve) => { release = resolve; });
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, 'The chats did not load.');
  navigate(desktop.app, 'chats');
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: 'chat' }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-composer]'), 'The composer did not open.');
  fixture.control.setFault({ method: 'POST', path: `/api/v1/chats/${chat.id}/messages`, status: 503, code: 'timeout' });
  typeInput(desktop.root.querySelector('[data-composer]'), 'Original message', 0, 16);
  click(desktop.root.querySelector('[data-action="send"]'));
  await waitFor(() => desktop.root.querySelector('[data-send-state="notConfirmed"]'), 'The unconfirmed line did not appear.');
  assert.equal(desktop.root.querySelector('[data-send-state="notConfirmed"]').textContent, 'Not confirmed: the service did not answer in 10 s.');
  typeInput(desktop.root.querySelector('[data-composer]'), 'Next draft', 0, 10);
  const retry = desktop.root.querySelector('[data-action="retry-message"]');
  assert.equal(retry.getAttribute('title'), 'Retry sends the same message once; it is never sent twice');
  click(retry);
  click(retry);
  await waitFor(() => calls.length === 2, 'Retry did not start.');
  assert.deepEqual(calls[1], calls[0]);
  release();
  await waitFor(() => desktop.app.thread.pendingSends.size === 0, 'The retry did not settle.');
  assert.equal(calls.length, 2);
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Next draft');
  assert.equal(desktop.app.thread.messages.filter((message) => message.operationId === calls[0].key).length, 1);
});

test('reconnection resumes an uncertain send under its original identity and retains the next draft', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const calls = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method !== 'POST' || !new URL(input).pathname.endsWith('/messages') || !String(input).includes('/chats/')) return;
    calls.push({ body: init.body, key: init.headers['Idempotency-Key'] });
    if (calls.length === 1) throw new Error('Connection lost');
  });
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, 'The chats did not load.');
  navigate(desktop.app, 'chats');
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: 'chat' }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-composer]'), 'The composer did not open.');
  typeInput(desktop.root.querySelector('[data-composer]'), 'Resume once', 0, 11);
  click(desktop.root.querySelector('[data-action="send"]'));
  await waitFor(() => desktop.app.api.uncertain.has(calls[0]?.key), 'The uncertain send was not retained.');
  typeInput(desktop.root.querySelector('[data-composer]'), 'Unsent draft', 0, 12);
  await fixture.control.emit('stream.ready', { capabilities: desktop.app.store.capabilities, readAt: '2026-10-13T00:00:00.000Z' });
  await waitFor(() => desktop.app.thread.pendingSends.size === 0, 'Reconnection did not reconcile the send.');
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Unsent draft');
  assert.equal(desktop.app.thread.chat.id, chat.id);
  assert.equal(desktop.app.api.uncertain.has(calls[0].key), false);
  assert.equal(desktop.app.thread.messages.filter((message) => message.operationId === calls[0].key).length, 1);
});

for (const end of ['Cancel', 'timeout']) test(`ordinary waiting reports elapsed time and ${end} preserves a committed operation and drafts`, async (t) => {
  t.after(() => t.mock.timers.reset());
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, 'The chats did not load.');
  navigate(desktop.app, 'chats');
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: 'chat' }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-composer]'), 'The composer did not open.');
  typeInput(desktop.root.querySelector('[data-composer]'), 'Unsent text', 0, 11);
  navigate(desktop.app, 'settings');
  await waitFor(() => desktop.root.querySelector('[data-look="high-contrast"]'), 'Settings did not open.');
  const fetchRequest = desktop.app.api.fetch;
  const commits = new Map();
  const requests = [];
  let finish;
  let now = 1000;
  desktop.app.api.now = () => now;
  desktop.app.api.fetch = async (input, init) => {
    if (init.method !== 'PATCH' || !new URL(input).pathname.endsWith('/settings')) return fetchRequest(input, init);
    const key = init.headers['Idempotency-Key'];
    requests.push(key);
    const data = commits.get(key) ?? { settings: { ...desktop.app.store.settings.settings, look: 'high-contrast' }, revision: 'b'.repeat(64) };
    commits.set(key, data);
    const payload = JSON.stringify({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: key, readAt: '2026-10-13T00:00:00.000Z', eventCursor: 'fixture:1', sync: 'local' } }); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    if (requests.length > 1) return new Response(payload, { status: 200 });
    return new Response(new ReadableStream({ start(controller) { finish = () => { controller.enqueue(new TextEncoder().encode(payload)); controller.close(); }; } }), { status: 200 });
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  click(desktop.root.querySelector('[data-look="high-contrast"]'));
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  const notice = desktop.root.querySelector('[data-activity="settings"]');
  assert.match(notice.querySelector('strong').textContent, /Taking longer than usual/);
  assert.equal(notice.querySelector('p'), null);
  const region = notice.parent;
  assert.equal(region.getAttribute('data-overlay'), 'true');
  assert.equal(String(region.className).includes('notice-area'), true);
  assert.equal(region.parent.className.includes('shell'), true);
  now += 12000;
  t.mock.timers.tick(12000);
  assert.match(desktop.root.querySelector('[data-activity="settings"]').querySelector('p').textContent, /12 s/);
  assert.ok(desktop.root.querySelector('[data-action="cancel-activity"]'));
  if (end === 'Cancel') click(desktop.root.querySelector('[data-action="cancel-activity"]'));
  else {
    now += 18000;
    t.mock.timers.tick(18000);
  }
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  assert.equal(desktop.app.activity.get('settings').phase, 'error');
  assert.equal(desktop.root.querySelector('[data-action="cancel-activity"]'), null);
  assert.ok(desktop.root.querySelector('[data-action="retry-activity"]'));
  assert.equal(commits.size, 1);
  assert.equal(desktop.app.inputDrafts.chats.get(chat.id).value, 'Unsent text');
  if (end === 'Cancel') {
    click(desktop.root.querySelector('[data-action="retry-activity"]'));
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    assert.equal(requests.length, 1);
    finish();
  } else click(desktop.root.querySelector('[data-action="retry-activity"]'));
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
  assert.equal(desktop.app.activity.get('settings').phase, 'success');
  assert.equal(commits.size, 1);
  if (end === 'timeout') {
    assert.equal(requests.length, 2);
    assert.equal(requests[0], requests[1]);
  }
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.notice-area \{[^}]*position:\s*absolute/);
  t.mock.timers.reset();
});

async function assertAbsent(root, secret) {
  const entries = await readdir(root, { recursive: true });
  for (const entry of entries) {
    const file = join(root, entry);
    let body = "";
    try {
      body = await readFile(file, "utf8");
    } catch {
      continue;
    }
    assert.equal(body.includes(secret), false, String(entry));
  }
}

function changeSelect(node, value) {
  node.value = value;
  for (const handler of node.listeners.get("change") ?? []) handler({ target: node, currentTarget: node });
}

async function openedDesktop(t, onFetch) {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], onFetch); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.layout === "desktop", "The desktop shell did not open.");
  return { ...desktop, fixture };
}

test('R9 plan cards use the chat scroll area and the Overseer notice wraps its actions', async () => {
  const { document } = createTestDocument(720);
  const styles = await readFile('gui/app/styles.css', 'utf8');
  const notice = renderContext(document, { session: { id: 'overseer' }, context: { percent: 80, generationId: 'g1', dismissed: false } }, 'en', () => {});
  assert.equal(notice.querySelector('.context-notice').querySelectorAll('button').length, 3);
  assert.match(styles, /\.chat-panel\.has-plans \.transcript \{ max-height: none; overflow: visible; \}/);
  assert.match(styles, /\.context-notice \.action-row \{ display: flex; flex-wrap: wrap;/);
  assert.match(styles, /\.context-notice \.action-row \.btn \{ min-width: 0; flex: 1 1 96px;/);
});

test('R10 Runs in never renders a null model or effort as a label', () => {
  // Board change (P5): clientLabel names the provider, whatever title the service sends.
  assert.equal(runsInLabel({ client: 'codex', model: null, effort: 'high', mode: null }, [{ id: 'codex', title: 'Codex', models: [] }]), 'OpenAI, High');
});

test('a repository plan stalls ten minutes after its last confirmed step', async () => {
  const { stallPast } = await import('./visual/cases/start-board.mjs');
  const now = Date.parse('2026-10-16T12:00:00.000Z');
  const at = new Date(now).toISOString();
  assert.equal(stallPast({ phase: 'execution', lastStepAt: at }, now), 601000);
  assert.equal(stallPast({ phase: 'planning', lastStepAt: at }, now), 1801000);
  const source = await readFile(new URL('./visual/cases/start-board.mjs', import.meta.url), 'utf8');
  assert.match(source, /mode: 'execution'/);
  assert.match(source, /data-action="stop-step"/);
});

test('the slow notice keeps Cancel inside the card', async () => {
  const css = await readFile('gui/app/styles.css', 'utf8');
  assert.match(css, /\.slow-notice \{[^}]*max-width:\s*100%/);
  assert.match(css, /\.slow-notice \{[^}]*box-sizing:\s*border-box/);
  assert.match(css, /\.slow-notice > div \{[^}]*min-width:\s*0/);
  assert.match(css, /\.slow-notice \.btn \{[^}]*flex:\s*0 0 auto/);
});

test('the cluster inspector keeps the composer and does not stretch Start a plan', async () => {
  const css = await readFile('gui/app/styles.css', 'utf8');
  assert.match(css, /\.shell\[data-layout="desktop"\]\[data-mode="map"\] \.inspector \{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.inspector-body > \.chat-panel:not\(\.agent-conversation\) \{[^}]*overflow:\s*hidden/);
  assert.match(css, /\.inspector-body > \.chat-panel:not\(\.agent-conversation\) > \.transcript \{[^}]*overflow:\s*auto/);
  assert.match(css, /\.transcript > \.btn \{[^}]*align-self:\s*start/);
  assert.match(css, /\.transcript > \.btn \{[^}]*height:\s*auto/);
});

test('the Overseer subtitle stacks under the name inside the hierarchy row', async () => {
  const css = await readFile('gui/app/styles.css', 'utf8');
  assert.match(css, /\.list \.row-unit \.group-title:has\(\.hierarchy-sub\) \{[^}]*flex-direction:\s*column/);
  assert.match(css, /\.list \.row-unit \.group-title:has\(\.hierarchy-sub\) \.hierarchy-sub \{[^}]*margin-left:\s*0/);
  assert.match(css, /\.list \.row-unit \.group-title:has\(\.hierarchy-sub\) \.unit-name,\s*\n\.list \.row-unit \.group-title:has\(\.hierarchy-sub\) \.hierarchy-sub \{[^}]*text-overflow:\s*ellipsis/);
});

test('R10 look controls and placeholders use themed contrast tokens', async () => {
  const css = await readFile('gui/app/styles.css', 'utf8');
  assert.match(css, /--focus: 2px solid var\(--accent\)/);
  assert.match(css, /\.look-preview-radio \{ border-color: var\(--ring\) !important;/);
  // Themed through the webkit rules: a standard scrollbar-color would switch Chromium to its own bars with arrow buttons.
  assert.match(css, /\*::-webkit-scrollbar-thumb \{[^}]*background: var\(--line2\)/);
  assert.doesNotMatch(css, /scrollbar-color: var/);
  assert.match(css, /\*::-webkit-scrollbar-button \{[^}]*display:\s*none/);
  assert.match(css, /input::placeholder, textarea::placeholder \{ color: var\(--mute\); opacity: 1;/);
  assert.match(css, /\.settings-panel input\[type="checkbox"\].*appearance: none/);
  assert.match(css, /\[data-look="txmska"\][\s\S]*?--ring: #a855f7/);
});

test('R13 session progress names the failed client and offers Retry only after failure', async t => {
  const desktop = await openedDesktop(t), selected = desktop.app.unitList.catalog.find(unit => unit.id === 'project:shop:executor-shop');
  desktop.app.mode = 'map';
  desktop.app.store.selected.unitId = selected.id;
  desktop.app.sessionRequest = { requestId: 'start-r13', unitId: selected.id, state: 'starting', client: 'claude-code', machine: 'DESKTOP' };
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelectorAll('[data-start-step]').length, 3);
  assert.equal(desktop.root.querySelector('[data-action="retry-session"]'), null);
  assert.ok(desktop.root.querySelector('[data-action="cancel-start"]'));
  desktop.app.sessionRequest = { ...desktop.app.sessionRequest, state: 'failed', error: { code: 'launch_failed', step: 'launch' } };
  renderShell(desktop.app);
  const progress = desktop.root.querySelector('[data-session-progress]');
  assert.match(progress.querySelector('[role="alert"]').textContent, /Claude Code could not start at launch/);
  assert.ok(progress.querySelector('[data-action="retry-session"]'));
  assert.equal(progress.querySelector('[data-action="cancel-start"]'), null);
});

test('older messages load by scrolling to the top, never from a button, and only once a cursor exists', async t => {
  const desktop = await openedDesktop(t);
  const selected = desktop.app.unitList.catalog.find(unit => unit.id === 'project:shop:executor-shop');
  desktop.app.mode = 'map';
  desktop.app.store.selected.unitId = selected.id;
  desktop.app.thread = { chat: { id: 'chat-empty', title: 'Shop', kind: 'direct', members: ['root:master', selected.id], pinned: true, listed: true }, messages: [], total: 0, nearBottom: true };
  renderShell(desktop.app);
  const top = () => { const host = desktop.root.querySelector('.transcript'); host.scrollTop = 400; for (const handler of host.listeners.get('scroll') ?? []) handler(); host.scrollTop = 0; for (const handler of host.listeners.get('scroll') ?? []) handler(); };
  top();
  assert.equal(desktop.app.thread.loadingOlder ?? false, false);
  desktop.app.thread.nextCursor = 'older-1';
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-action="older"]'), null);
  top();
  assert.equal(desktop.app.thread.loadingOlder, true);
});

test('ask cards scroll with the conversation, after its messages and above the composer, in one scroll area', async t => {
  const desktop = await openedDesktop(t);
  const selected = desktop.app.unitList.catalog.find(unit => unit.id === 'project:shop:executor-shop');
  desktop.app.mode = 'map';
  desktop.app.store.selected.unitId = selected.id;
  desktop.app.inspectorData = { unitId: selected.id, approvals: [{ id: 'approval-ask', state: 'pending', action: 'git.commit', display: 'Commit the cart', alwaysAllowed: true }], tasks: [], sessions: [], grants: [], waiting: [] };
  renderShell(desktop.app);
  const card = desktop.root.querySelector('[data-approval="approval-ask"]');
  assert.ok(card);
  const transcript = desktop.root.querySelector('.transcript');
  let parent = card, inside = false;
  while (parent) {
    if (parent === transcript) inside = true;
    parent = parent.parentNode ?? parent.parent ?? null;
  }
  assert.equal(inside, true, 'the ask card scrolls with the conversation');
  const panel = desktop.root.querySelector('.chat-panel');
  const kids = [...panel.children];
  const field = panel.querySelector('.field');
  if (field) assert.ok(kids.indexOf(transcript) < kids.indexOf(field), 'the conversation, with its asks, sits above the composer');
  assert.equal([...panel.children].some(node => node.classList?.contains?.('action-cards')), false, 'no second scroll area beside the conversation');
});

test('background loads do not announce a slow request', async t => {
  const desktop = await openedDesktop(t);
  // The Overseer's conversation opens by itself first; the background loads below are measured once it has.
  await waitFor(() => ![...(desktop.app.activity?.values() ?? [])].some(record => record.phase === 'pending'), 'The opening conversation did not finish loading.');
  desktop.app.mode = 'map';
  if (!desktop.app.activity) desktop.app.activity = new Map();
  desktop.app.activity.set('chat-load:shop', { key: 'chat-load:shop', phase: 'pending', scope: 'unit', label: 'Loading the conversation', elapsed: 0 });
  desktop.app.activity.set('inspector:shop', { key: 'inspector:shop', phase: 'pending', scope: 'unit', label: 'Loading details', elapsed: 0 });
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('.slow-notice'), null);
  assert.equal(desktop.root.querySelector('.notice-area'), null);
  desktop.app.activity.set('older:shop', { key: 'older:shop', phase: 'pending', scope: 'unit', label: 'Loading earlier messages', elapsed: 2 });
  renderShell(desktop.app);
  assert.ok(desktop.root.querySelector('.slow-notice'));
});

test('a session that never names its step says nothing was started', async t => {
  const desktop = await openedDesktop(t), selected = desktop.app.unitList.catalog.find(unit => unit.id === 'project:shop:executor-shop');
  desktop.app.mode = 'map';
  desktop.app.store.selected.unitId = selected.id;
  desktop.app.sessionRequest = { requestId: 'start-unnamed', unitId: selected.id, state: 'failed', client: 'codex', machine: 'DESKTOP', error: { code: 'launch_failed', step: 'The session is starting.' } };
  renderShell(desktop.app);
  const alert = desktop.root.querySelector('[data-session-progress]').querySelector('[role="alert"]');
  assert.equal(alert.textContent.includes('The session is starting'), false);
  assert.match(alert.textContent, /OpenAI did not answer in 30 seconds\./);
  assert.match(alert.textContent, /Nothing was started\. It may still be updating; try again, or choose another client\./);
  desktop.app.language = 'es';
  renderShell(desktop.app);
  const spanish = desktop.root.querySelector('[data-session-progress]').querySelector('[role="alert"]').textContent;
  assert.equal(spanish.includes('La sesión está iniciando'), false);
  assert.match(spanish, /OpenAI no respondió en 30 segundos\./);
  assert.match(spanish, /No se inició nada\./);
});

function accessibilityRules(css) {
  return [...css.replaceAll("\r\n", "\n").matchAll(/([^{}]+)\{([^{}]+)\}/g)].map(([, selectors, body]) => ({
    selectors: selectors.trim().split(",").map(value => value.trim()),
    values: Object.fromEntries([...body.matchAll(/([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()])),
  }));
}

function accessibilityPalette(rules, look) {
  return Object.assign({}, ...rules.filter(rule => rule.selectors.includes(":root")).map(rule => rule.values),
    ...rules.filter(rule => rule.selectors.includes(`[data-look="${look}"]`)).map(rule => rule.values));
}

function accessibilityColor(value) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return [...value.slice(1).matchAll(/../g)].map(part => parseInt(part[0], 16)).concat(1);
  assert.match(value, /^rgba\([\d.,\s]+\)$/);
  return value.match(/[\d.]+/g).map(Number);
}

function accessibilityComposite(foreground, background) {
  return foreground.slice(0, 3).map((value, index) => value * foreground[3] + background[index] * (1 - foreground[3])).concat(1);
}

function accessibilityLuminance(color) {
  return color.slice(0, 3).map(channel => channel / 255)
    .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

function accessibilityRatio(foreground, background) {
  const a = accessibilityLuminance(foreground), b = accessibilityLuminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function accessibilityMatrix(rules) {
  const rows = [];
  for (const look of ["modern", "high-contrast", "nebula", "txmska", "coffee-cat", "ntk"]) {
    const palette = accessibilityPalette(rules, look);
    const base = ["bg", "panel", "card", "card2", "ground", "me"].map(name => [name, accessibilityColor(palette[`--${name}`])]);
    const surfaces = base.concat(["accent-soft", "waiting-soft", "ring-soft", "error-soft"].flatMap(name =>
      base.filter(([surface]) => ["panel", "card", "card2"].includes(surface))
        .map(([surface, background]) => [`${name}/${surface}`, accessibilityComposite(accessibilityColor(palette[`--${name}`]), background)])));
    surfaces.push(["focus-black", [0, 0, 0, 1]]);
    for (const [surface, background] of surfaces) {
      for (const role of ["mute", "body", "text"]) {
        const raw = surface === "focus-black" && role !== "mute" ? role === "body" ? "#d8d4cc" : "#f1efe9" : palette[`--${role}`];
        const foreground = accessibilityComposite(accessibilityColor(raw), background);
        rows.push({ look, role, surface, raw, background, foreground, ratio: accessibilityRatio(foreground, background) });
      }
    }
  }
  return rows;
}

function accessibilityControlMatrix(rules) {
  const rows = [];
  for (const look of ["modern", "high-contrast", "nebula", "txmska", "coffee-cat", "ntk"]) {
    const palette = accessibilityPalette(rules, look);
    for (const indicator of ["ring", "accent"]) for (const surface of ["panel", "ground"]) {
      const raw = palette[`--${indicator}`], background = accessibilityColor(palette[`--${surface}`]);
      const foreground = accessibilityComposite(accessibilityColor(raw), background);
      rows.push({ look, indicator, surface, raw, background, foreground, ratio: accessibilityRatio(foreground, background) });
    }
  }
  return rows;
}

function accessibilityEvidenceRow(row) {
  const rgb = color => color.slice(0, 3).map(value => value.toFixed(6)).join(", ");
  return `| ${row.look} | ${row.role} | ${row.surface} | ${row.raw} | ${rgb(row.background)} | ${rgb(row.foreground)} | ${row.ratio.toFixed(6)} |`;
}

function accessibilityControlEvidenceRow(row) {
  const rgb = color => color.slice(0, 3).map(value => value.toFixed(6)).join(", ");
  return `| ${row.look} | ${row.indicator} | ${row.surface} | ${row.raw} | ${rgb(row.background)} | ${rgb(row.foreground)} | ${row.ratio.toFixed(6)} |`;
}

test("T062 measures exact six-look text and alpha surfaces and retains its evidence", async () => {
  const css = await readFile(new URL("../gui/app/styles.css", import.meta.url), "utf8");
  const rules = accessibilityRules(css);
  const evidence = await readFile(new URL("./gui-browser.md", import.meta.url), "utf8");
  const rows = accessibilityMatrix(rules);
  assert.equal(rows.length, 342);
  for (const row of rows) {
    assert.ok(row.ratio >= 4.5, `${row.look} ${row.role} ${row.surface}: ${row.ratio}`);
    assert.ok(evidence.includes(accessibilityEvidenceRow(row)), `Missing measured pair: ${row.look} ${row.role} ${row.surface}`);
  }
  const controls = accessibilityControlMatrix(rules);
  assert.equal(controls.length, 24);
  const controlEvidence = await readFile(new URL("./gui-browser.md", import.meta.url), "utf8");
  for (const row of controls) {
    assert.ok(row.ratio >= 3, `${row.look} ${row.indicator}/${row.surface}: ${row.ratio}`);
    assert.ok(controlEvidence.includes(accessibilityControlEvidenceRow(row)), `Missing non-text pair: ${row.look} ${row.indicator}/${row.surface}`);
  }
  for (const selector of [".settings-panel .btn:disabled"]) {
    assert.equal(rules.find(rule => rule.selectors.includes(selector)).values.opacity, "1", selector);
  }
  for (const look of ["modern", "high-contrast", "terminal", "nocturne", "nebula", "txmska", "coffee-cat", "ntk"]) {
    const own = accessibilityPalette(rules, look);
    for (const parent of ["modern", "high-contrast", "terminal", "nocturne", "nebula", "txmska", "coffee-cat", "ntk"]) {
      const nested = Object.assign({}, accessibilityPalette(rules, parent),
        ...rules.filter(rule => rule.selectors.includes(":where(.look-preview)")).map(rule => rule.values),
        ...rules.filter(rule => rule.selectors.includes(`[data-look="${look}"]`)).map(rule => rule.values));
      for (const token of Object.keys(own).filter(key => key.startsWith("--"))) assert.equal(nested[token], own[token], `${parent}/${look}/${token}`);
    }
  }
});

test("provenance links keep 4.5:1 on their surfaces in every look", async () => {
  const rules = accessibilityRules(await readFile(new URL("../gui/app/styles.css", import.meta.url), "utf8"));
  const value = (selector, property) => rules.filter(rule => rule.selectors.includes(selector)).map(rule => rule.values[property]).filter(Boolean).at(-1);
  for (const look of ["modern", "high-contrast", "nebula", "txmska", "coffee-cat", "ntk"]) {
    const palette = accessibilityPalette(rules, look);
    const resolve = raw => accessibilityColor(raw.replace(/^var\((--[\w-]+)\)$/, (_, name) => palette[name]));
    for (const [selector, surface] of [[".add-content-row .add-origin", ".add-content-row"]]) {
      const background = resolve(value(surface, "background"));
      const foreground = accessibilityComposite(resolve(value(`[data-look="${look}"] ${selector}`, "color") ?? value(selector, "color")), background);
      const ratio = accessibilityRatio(foreground, background);
      assert.ok(ratio >= 4.5, `${look} ${selector}: ${ratio.toFixed(2)}`);
    }
  }
});

test("Settings fits the look previews to the width its section has", async () => {
  const rules = accessibilityRules(await readFile(new URL("../gui/app/styles.css", import.meta.url), "utf8"));
  const looks = rules.find(rule => rule.selectors.includes(".settings-looks")).values;
  // Eight looks sit in two full rows of four; the previews shrink with the section instead of leaving an orphan row.
  assert.equal(looks["grid-template-columns"], "repeat(4, minmax(0, 166px))");
  assert.equal(looks["max-width"], "700px");
});

test("T062 retains local faces, minimum hit geometry, zoom reflow and status shapes", async () => {
  const css = await readFile(new URL("../gui/app/styles.css", import.meta.url), "utf8");
  const rules = accessibilityRules(css);
  const declaration = selector => Object.assign({}, ...rules.filter(rule => rule.selectors.includes(selector)).map(rule => rule.values));
  assert.equal(declaration("button")["min-inline-size"], "32px");
  assert.equal(declaration("button")["min-block-size"], "32px");
  for (const selector of ["a[href]", "summary", "textarea", '[contenteditable="true"]']) {
    assert.equal(declaration(selector)["min-inline-size"], "32px");
    assert.equal(declaration(selector)["min-block-size"], "32px");
  }
  for (const [selector, width, height] of [[".icon-button", 36, 36], [".map-handle", 44, 44]]) {
    assert.equal(parseFloat(declaration(selector).width), width, selector);
    assert.equal(parseFloat(declaration(selector).height), height, selector);
    assert.ok(width >= 32 && height >= 32, selector);
  }
  for (const selector of [".segmented .segment", ".settings-content-item", ".settings-change label"]) {
    assert.equal(declaration(selector)["min-height"], "32px", selector);
  }
  assert.equal(declaration(".phone-gate")["overflow-y"], "auto");
  assert.match(css, /\.settings-looks \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); max-width: none; \}/);
  assert.equal(css.includes(".phone-code-"), false, "no code entry is styled");
  assert.match(css, /prefers-reduced-motion: reduce[\s\S]*animation: none !important/);
  assert.equal(declaration(":root")["--qr-dark"], "#000000");
  assert.equal(declaration(":root")["--qr-light"], "#ffffff");
  assert.match(declaration('.status-dot[data-status="waiting"]')["box-shadow"], /2px/);
  assert.match(declaration(".status-dot")["box-shadow"], /1\.5px/);
  assert.equal(declaration('.status-dot[data-status="working"]')["box-shadow"], "none");
  for (const sheet of [css, await readFile(new URL("../gui/styles.css", import.meta.url), "utf8")]) {
    const faces = [...sheet.matchAll(/@font-face\s*\{([^}]+)\}/g)].map(([, body]) => body);
    assert.equal(faces.length, 4);
    for (const [weight, style, filename] of [[400, "normal", "atkinson-400.woff2"], [400, "italic", "atkinson-400-italic.woff2"],
      [700, "normal", "atkinson-700.woff2"], [700, "italic", "atkinson-700-italic.woff2"]]) {
      const face = faces.find(body => body.includes(`url("./${filename}")`));
      assert.ok(face);
      assert.ok(face.includes(`font-weight: ${weight}`) && face.includes(`font-style: ${style}`));
      assert.ok(face.includes('font-family: "Atkinson Hyperlegible"') && face.includes("font-display: swap"));
    }
  }
});

test("T062 keeps keyboard control identity, skips to the workspace and announces each outcome once", async t => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length, "The desktop did not load.");
  const { app, root, document } = desktop;
  for (const language of ["en", "es"]) for (const look of ["modern", "high-contrast", "nebula", "txmska", "coffee-cat", "ntk"]) {
    app.language = language; app.look = look; renderShell(app);
    click(root.querySelector("a.skip"));
    assert.equal(document.activeElement, root.querySelector("[id='workspace']"));
    assert.equal(document.activeElement.getAttribute("tabindex"), "-1");
    const mode = root.querySelector("[data-action='mode-map']"); mode.focus();
    renderShell(app);
    assert.equal(document.activeElement, root.querySelector("[data-action='mode-map']"));
    // The Hierarchy and Chats tabs are gone; the conversation list's New conversation keeps its identity across a redraw.
    const create = root.querySelector("[data-action='new-conversation']"); create.focus(); renderShell(app);
    assert.equal(document.activeElement, root.querySelector("[data-action='new-conversation']"));
    for (const button of root.querySelectorAll("button")) {
      const copy = node => node.getAttribute?.("aria-hidden") === "true" ? "" : `${node.textContent ?? ""} ${(node.children ?? []).map(copy).join(" ")}`;
      assert.ok((button.getAttribute("aria-label") || copy(button)).trim(), "An icon control has no accessible name.");
    }
    assert.equal(root.querySelectorAll("h1").length, 1);
  }
  // The opening conversation loads its details in the background: the live region is read once nothing is pending.
  await waitFor(() => ![...(app.activity?.values() ?? [])].some(record => record.phase === "pending"), "A background load stayed pending.");
  renderShell(app);
  const status = document.querySelector("[data-live='status']");
  let value = status.textContent, writes = 0;
  Object.defineProperty(status, "textContent", { configurable: true, get: () => value, set: next => { writes++; value = next; } });
  app.actionNote = "A measured action completed."; app.actionTone = "status"; app.actionScope = "unit";
  renderShell(app);
  assert.equal(writes, 1);
  assert.equal(status.getAttribute("aria-atomic"), "true");
  for (let index = 0; index < 10; index++) renderShell(app);
  assert.equal(writes, 1);
  app.actionNote = "A second action completed."; renderShell(app);
  assert.equal(writes, 2);
  app.actionNote = null; renderShell(app);
  assert.equal(status.textContent, "");
  const pending = { phase: "pending", key: "measured-action", label: "Measuring", scope: "unit", elapsed: 3 };
  app.activity ??= new Map();
  app.activity.set(pending.key, pending); renderShell(app);
  const pendingCopy = status.textContent, pendingWrites = writes;
  assert.ok(pendingCopy.includes("3 s"));
  pending.elapsed = 4; renderShell(app);
  assert.equal(writes, pendingWrites);
  assert.equal(status.textContent, pendingCopy);
  app.activity.delete(pending.key);
  app.actionNote = "A second action completed."; renderShell(app);
  assert.equal(writes, pendingWrites + 1);
  assert.equal(status.textContent, app.actionNote);
});

test("T062 dialogs wrap enabled visible controls, close on Escape and restore a replaced invoker", async () => {
  const { element, showDialog, announce } = await import("../gui/app/components.mjs");
  const { document, root } = createTestDocument();
  const invoker = element(document, "button", { "data-action": "open-dialog", text: "Open" });
  root.append(invoker); invoker.focus();
  const dialog = showDialog(document, { title: "Measured dialog", body: "Retained copy", cancel: "Cancel", confirm: "Confirm", onConfirm() {} });
  const hidden = element(document, "div", { hidden: "" }, element(document, "input", {}));
  const closed = element(document, "details", {}, element(document, "summary", { text: "Details" }), element(document, "input", {}));
  dialog.append(hidden, closed);
  const buttons = dialog.querySelectorAll("button");
  const key = (key, shiftKey = false) => { let prevented = false; for (const listener of dialog.listeners.get("keydown") ?? []) listener({ key, shiftKey, preventDefault() { prevented = true; } }); return prevented; };
  buttons[0].focus(); assert.equal(key("Tab", true), true);
  assert.equal(document.activeElement, closed.querySelector("summary"));
  assert.equal(key("Tab"), true); assert.equal(document.activeElement, buttons[0]);
  buttons[1].disabled = true;
  const replacement = element(document, "button", { "data-action": "open-dialog", text: "Open" });
  root.replaceChildren(replacement);
  assert.equal(key("Escape"), true);
  assert.equal(document.activeElement, replacement);
  announce(root, "Changed once");
  const region = root.querySelector("[data-announce]");
  let value = region.textContent, writes = 0;
  Object.defineProperty(region, "textContent", { get: () => value, set: next => { value = next; writes++; } });
  announce(root, "Changed once"); assert.equal(writes, 0);
  announce(root, "Changed again"); assert.equal(writes, 1);
});

test("T062 Settings focus survives report redraws and a disabled preview cannot choose a look", async t => {
  const { app, root, document } = await settingsApp(t);
  const startup = root.querySelector("[data-action='settings-startup']"); startup.focus();
  renderShell(app);
  assert.equal(document.activeElement, root.querySelector("[data-action='settings-startup']"));
  root.querySelector("[data-language='es']").focus(); renderShell(app);
  assert.equal(document.activeElement, root.querySelector("[data-language='es']"));
  click(root.querySelector("[data-action='settings-machine']"));
  const menu = root.querySelector(".settings-machine-menu");
  for (const listener of menu.listeners.get("keydown") ?? []) listener({ key: "End", preventDefault() {} });
  assert.equal(document.activeElement, menu.querySelectorAll("button").at(-1));
  for (const listener of menu.listeners.get("keydown") ?? []) listener({ key: "Escape", preventDefault() {} });
  assert.equal(document.activeElement, root.querySelector("[data-action='settings-machine']"));
  const { renderLookPreview } = await import("../gui/app/settings.mjs");
  let chosen = 0;
  const button = renderLookPreview(document, { id: "coffee-cat", label: "Toxic" }, false, () => { chosen++; });
  button.disabled = true;
  click(button.querySelector(".look-preview"));
  assert.equal(chosen, 0);
});

test("T062 phone navigation retains focus after redraw", async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const phone = await bootApp(fixture.phoneUrl, 390, []); t.after(() => dispose(phone.app));
  await waitFor(() => phone.root.querySelector(".phone-nav"), "The phone did not load.");
  const button = phone.root.querySelector("[data-phone-mode='waiting']"); button.focus(); click(button);
  assert.equal(phone.document.activeElement, phone.root.querySelector("[data-phone-mode='waiting']"));
});

test('T091 Enter submits the cluster choice and Escape restores its replaced invoker', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  // New cluster is opened from the Map's menu, whose item is the replaced invoker; Escape returns focus to the canvas.
  await waitFor(() => desktop.root.querySelector(".map")?.getAttribute("data-canvas") === "free", "The canvas did not draw.");
  const canvas = desktop.root.querySelector(".map");
  for (const handler of canvas.listeners.get("contextmenu") ?? []) handler({ type: "contextmenu", target: canvas, clientX: 900, clientY: 600, preventDefault() {} });
  const opener = desktop.document.querySelector("[data-action='context-new-cluster']"); opener.focus(); click(opener);
  const dialog = desktop.document.querySelector("[data-start-dialog='cluster']"), create = dialog.querySelector("[data-action='create-cluster']");
  create.click = () => click(create);
  let prevented = false;
  for (const handler of dialog.listeners.get('keydown') ?? []) handler({ key: 'Enter', target: dialog.querySelector("[name='title']"), preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  await waitFor(() => dialog.querySelector('[data-start-error]'), 'The required cluster name was not checked.');
  renderShell(desktop.app);
  for (const handler of dialog.listeners.get('keydown') ?? []) handler({ key: 'Escape', preventDefault() {} });
  assert.equal(desktop.document.activeElement === desktop.root.querySelector("[data-action='canvas']"), true);
});

test("T062 the phone's ask has one heading, its code and a status line, before and after the computer answers", async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  fixture.control.holdPhones();
  const phone = await bootApp(new URL(fixture.phoneUrl).origin, 390, []); t.after(() => dispose(phone.app));
  await waitFor(() => phone.root.querySelector("[data-verification]"), "The phone did not show its code.");
  assert.equal(phone.root.querySelectorAll("h1").length, 1);
  assert.equal(phone.root.querySelector('[data-phone-pairing]').getAttribute('data-phone-pairing'), 'waiting');
  assert.equal(phone.root.querySelector('.ph-wait').getAttribute('role'), 'status');
  click(phone.root.querySelector('[data-action="phone-pair-cancel"]'));
  await waitFor(() => phone.root.querySelector('[data-phone-pair-end="cancelled"]'), "Cancel did not end the ask.");
  assert.equal(phone.root.querySelectorAll("h1").length, 1);
  assert.ok(phone.root.querySelector('[data-action="phone-pair-again"]'));
});

test('T094 shared Add retains its dialog, check, selection and focus across shell and Content entry points', async t => {
  const { app, root, document } = await settingsApp(t);
  for (const language of ['en', 'es']) for (const look of ['modern', 'high-contrast', 'nebula', 'txmska', 'coffee-cat', 'ntk']) {
    app.language = language; app.look = look; renderShell(app);
    // Board change (P1): Add is no longer in the bar (dv-kit.mjs:207); its entry is Settings, Advanced, Content.
    assert.equal(root.querySelector('[data-action="add-to-mind"]'), null);
    const add = root.querySelector('[data-action="add-content"]'); add.focus(); click(add);
    const dialog = document.querySelector('.add-dialog'); assert.ok(dialog);
    click(root.querySelector('[data-action="add-content"]'));
    assert.equal(document.querySelectorAll('.add-dialog').length, 1);
    click(dialog.querySelector('[data-action="add-cancel"]'));
    assert.equal(document.activeElement, root.querySelector('[data-action="add-content"]'));
  }
  click(root.querySelector('[data-action="settings-tab-content"]'));
  const contentAdd = root.querySelector('[data-action="add-content"]'); contentAdd.focus(); click(contentAdd);
  const originalMode = app.mode, originalTab = app.settingsState.tab;
  const dialog = document.querySelector('.add-dialog'), input = dialog.querySelector('[id="add-link"]');
  const replace = dialog.replaceChildren.bind(dialog);
  dialog.replaceChildren = (...nodes) => { if (dialog.contains(document.activeElement)) document.activeElement = document.body; replace(...nodes); };
  typeInput(input, 'https://github.com/acme/example', 10, 18);
  for (const handler of input.listeners.get('keydown') ?? []) handler({ key: 'Enter', preventDefault() {} });
  await waitFor(() => app.addController.model.preview?.state === 'ready', 'The Add preview did not load.');
  assert.equal(document.activeElement, dialog.querySelector('[id="add-link"]'));
  assert.equal(document.activeElement.selectionStart, 10); assert.equal(document.activeElement.selectionEnd, 18);
  const candidate = app.addController.model.preview.candidates.find(item => item.kind === 'skill');
  changeControl(dialog.querySelector(`[data-candidate-id="${candidate.id}"]`).querySelector('input'), true);
  click(dialog.querySelector('[data-action="add-continue"]'));
  await waitFor(() => dialog.getAttribute('data-add-stage') === 'check', 'The Add check did not open.');
  assert.equal(app.mode, originalMode); assert.equal(app.settingsState.tab, originalTab);
  const beforeDraft = { value: 'Keep this document draft' }; app.store.drafts.set('retained-document', beforeDraft);
  click(dialog.querySelector('[data-action="add-back"]')); click(dialog.querySelector('[data-action="add-cancel"]'));
  click(root.querySelector('[data-action="add-content"]'));
  await waitFor(() => !app.addController.model.busy, 'The retained preview was not reconciled.');
  assert.deepEqual(app.addController.model.selected, [candidate.id]);
  assert.equal(app.store.drafts.get('retained-document'), beforeDraft);
  assert.equal(app.addController.model.link, 'https://github.com/acme/example');
  click(document.querySelector('.add-dialog').querySelector('[data-action="add-cancel"]'));
});

test('T094 actual-core Add selects one repository cluster, creates only an explicitly chosen agent and manages Content and links', async t => {
  const desktop = await startCoreDesktop(t), { app, root, document, core, fixture, launches } = desktop;
  await waitFor(() => app.bootSettled && app.startProjects, 'The actual core did not open.');
  app.startDialog?.dialog.close();
  const chunks = [];
  for (const [relative, content] of [['LICENSE', 'MIT License\n'], ['NOTICE', 'Keep this notice\n'], ['package.json', '{"name":"landing-site","license":"MIT"}'], ['skills/pdf/SKILL.md', '---\nname: pdf\nruntime: none\n---\nPDF skill\n'], ['docs/guide.md', '# Guide\n']]) {
    const data = Buffer.from(content), header = Buffer.alloc(512);
    header.write(`package/${relative}`, 0, 100); header.write('0000644\0', 100); header.write('0000000\0', 108); header.write('0000000\0', 116);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124); header.write('00000000000\0', 136); header.fill(32, 148, 156); header[156] = 48; header.write('ustar\0', 257);
    header.write([...header].reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    chunks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  const archive = gzipSync(Buffer.concat([...chunks, Buffer.alloc(1024)])), owner = core.runtime.settingsOwner;
  let pin = 'a'.repeat(40);
  owner.additionLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  owner.additionTransport = async url => ({ status: 200, bytes: url.pathname.includes('/commits/')
    ? Buffer.from(JSON.stringify({ sha: pin, commit: { committer: { date: '2026-10-01T00:00:00.000Z' } } })) : archive });
  owner.additionRunner = async (_command, _args, _options, input) => Buffer.from(createHash('sha1').update(`blob ${input.length}\0`).update(input).digest('hex') + '\n');
  const waitForAddition = (check, label) => waitFor(check, label).catch(error => {
    const model = app.addController?.model;
    error.message += ` (errorCode=${model?.errorCode ?? 'none'}, stage=${model?.stage ?? 'none'}, busy=${model?.busy ?? 'none'})`;
    throw error;
  });
  const inspect = async () => {
    // Board change (P1): Add is not in the bar; Settings, Advanced, Content has its button.
    if (app.mode === 'map') { navigate(app, 'settings'); await app.settingsState.pending; }
    await waitFor(() => app.settingsState?.loaded && !app.settingsState.loading && root.querySelector('[data-action="add-content"]')?.disabled === false, 'The Content Add button did not open.');
    click(root.querySelector('[data-action="add-content"]'));
    // Reopening can revalidate the retained preview before another inspection is accepted.
    await waitForAddition(() => {
      const input = document.querySelector('[id="add-link"]');
      return input && !input.disabled && input.getAttribute('disabled') === null
        && !app.addController.model.busy && !app.addController.state.operation;
    }, 'The actual source input did not become ready.');
    const previousPreviewId = app.addController.model.preview?.id;
    const input = document.querySelector('[id="add-link"]'); typeInput(input, 'https://github.com/acme/landing-site', 0, 0);
    for (const handler of input.listeners.get('keydown') ?? []) handler({ key: 'Enter', preventDefault() {} });
    await waitForAddition(() => !app.addController.model.busy && app.addController.model.preview?.id !== previousPreviewId
      && app.addController.model.preview?.state === 'ready', 'The actual source check did not finish.');
  };
  const choose = kind => {
    const candidate = app.addController.model.preview.candidates.find(item => item.kind === kind);
    changeControl(document.querySelector(`[data-candidate-id="${candidate.id}"]`).querySelector('input'), true);
  };
  const check = async () => { await clickAndWait(document.querySelector('[data-action="add-continue"]')); await waitForAddition(() => !app.addController.model.busy && app.addController.model.stage === 'check', 'The immutable check did not open.'); };
  await inspect(); choose('repository'); await check(); await clickAndWait(document.querySelector('[data-action="add-confirm"]'));
  await waitFor(() => app.store.selected.groupId && !document.querySelector('.add-dialog'), 'The accepted repository was not selected.').catch(() => {
    throw new Error(`Repository acceptance: ${app.addController.model.errorCode ?? app.addController.model.preview?.state}, reports: ${app.startError?.code ?? 'ready'}`);
  });
  navigate(app, 'map');
  const clusterId = app.store.selected.groupId, cluster = app.store.indexes.groups.get(clusterId);
  assert.equal(cluster.link.projectId, 'landing-site'); assert.deepEqual(cluster.members, []); assert.equal(launches.length, 0);
  assert.equal(app.store.indexes.groups.size, 1); assert.equal(app.unitList.catalog.length, 0);
  // The project's own chat is a group chat: its provenance and its New agent are on the Members tab.
  await waitFor(() => root.querySelector('[data-room-header]'), 'The project chat did not open.');
  clickAction(root, 'room-members');
  await waitFor(() => root.querySelector('[data-cluster-origin]'), 'Repository provenance was not displayed.');
  assert.match(root.querySelector('[data-cluster-origin]').querySelector('p').textContent, /aaaaaaa/);
  clickAction(root, 'room-add-agent');
  const agentDialog = document.querySelector('[data-start-dialog="agent"]'); assert.ok(agentDialog);
  assert.equal(agentDialog.querySelector('[data-action="choose-executor"]').getAttribute('aria-pressed'), 'true');
  assert.equal(agentDialog.querySelectorAll('[data-action="choose-overlord"]').length, 1);
  await clickAndWait(agentDialog.querySelector('[data-action="create-agent"]'));
  await waitFor(() => !app.startDialog && app.unitList.catalog.length === 1, 'The explicit first agent was not created.');
  assert.equal(launches.length, 0);
  const draft = { value: 'Retain editor work' }; app.store.drafts.set('document-draft', draft);
  await inspect(); choose('skill'); choose('docs'); await check();
  const { scopeAddition } = await import('../gui/app/add-controller.mjs');
  for (const id of app.addController.model.selected) scopeAddition(app.addController, id, 'group', clusterId, true);
  await clickAndWait(document.querySelector('[data-action="add-confirm"]'));
  await waitForAddition(() => app.store.additions.report?.items.length === 3 && !document.querySelector('.add-dialog'), 'Content was not accepted.');
  navigate(app, 'settings'); await app.settingsState.pending; await waitFor(() => app.settingsState?.loaded && !app.settingsState.loading, 'Content reports did not load.');
  click(root.querySelector('[data-action="settings-tab-content"]'));
  await waitFor(() => root.querySelectorAll('[data-addition-id]').length === 2, 'Imported Content was not placed beside kit items.');
  const pdf = app.settingsState.content.features.find(item => item.title === 'pdf');
  assert.equal(pdf.unitCount, 1); assert.equal(pdf.included, true);
  typeInput(root.querySelector('[data-preference-instructions]'), 'Retain these preferences', 3, 8);
  pin = 'b'.repeat(40);
  await clickAndWait(root.querySelector(`[data-addition-id="${pdf.additionId}"]`).querySelector('.add-origin'));
  await waitFor(() => app.addController.model.preview?.state === 'ready', 'Origin did not check for updates.');
  assert.equal(app.addController.model.preview.pin.value, pin);
  assert.equal(app.settingsState.content.features.find(item => item.title === 'pdf').pin.value, 'a'.repeat(40));
  await clickAndWait(document.querySelector('[data-action="add-continue"]')); await waitFor(() => app.addController.model.stage === 'check', 'The update check did not open.');
  await clickAndWait(document.querySelector('[data-action="add-confirm"]'));
  await waitFor(() => app.settingsState.content.features.find(item => item.title === 'pdf')?.pin.value === pin, 'The explicit update did not replace the pin.');
  assert.equal(app.settingsState.contentDraft.preferences.additionalInstructions, 'Retain these preferences');
  assert.equal(app.settingsState.contentDraft.features.find(item => item.title === 'pdf').pin.value, pin);
  assert.equal(await readFile(join(fixture.paths.mind, 'user/features/pdf/NOTICE'), 'utf8'), 'Keep this notice\n');
  click(root.querySelector(`[data-addition-id="${pdf.additionId}"]`).querySelector('[data-action="remove-addition"]'));
  await clickAndWait(document.querySelector('.dialog').querySelector('.primary'));
  await waitFor(() => !document.querySelector('.dialog') && !app.settingsState.content.features.some(item => item.title === 'pdf'), 'The confirmed Remove did not remove Content.');
  await clickAndWait(root.querySelector('[data-action="map-undo"]'));
  await waitFor(() => app.settingsState.content.features.some(item => item.title === 'pdf'), 'Content Undo did not restore it.');
  assert.equal(app.store.drafts.get('document-draft'), draft);
  // Board change (P1): Projects left Advanced, so a link is no longer unlinked from Settings.
  assert.equal(root.querySelector('[data-action="settings-tab-projects"]'), null);
  assert.equal(root.querySelector(`[data-cluster-link="${clusterId}"]`), null);
});

test('T093 actual-core lead chat mounts its plan, Work milestones, retained draft, warning and one Waiting pointer', async t => {
  const state = await makePlanFixture(t);
  state.context.ledger = openLedger({ store: state.store, paths: state.context.paths, now: state.context.now, machine: state.machine });
  await postChat(state.context, state.cluster.chatId, { body: 'Build the requested cart.' });
  state.input.expectedChatRevision = (await import('../engine/service/projection.mjs').then(module => module.readDetail(state.context, 'chats', state.cluster.chatId))).revision;
  const plan = await createPlan(state.context, state.input);
  const credentials = createCredentialStore({ now: state.context.now });
  state.context.settingsOwner = createSettingsOwner({ ...state.context, probeAgents: async () => ({}) });
  const server = await createHttpServer({ ...state.context, credentials }); state.context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, fetch, { clock: state.context.now });
  t.after(async () => { dispose(desktop.app); await server.close(); });
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.activeHandlers, 'The actual core tree did not load.').catch(() => { throw new Error(`Core boot: ${desktop.app.bootError?.code ?? desktop.app.store.failure?.code ?? desktop.app.layout}`); });
  desktop.app.startDialog?.dialog.close();
  desktop.app.activeHandlers.onActivate({ kind: 'cluster', groupId: state.cluster.id }, 'single');
  await waitFor(() => desktop.root.querySelector('.plan-card'), 'The plan did not attach to the lead chat.');
  assert.ok(desktop.root.querySelector('[data-action="run-plan"]'));
  assert.ok(desktop.root.querySelector('[data-action="edit-assignment"]'));
  const started = await startPlan(state.context, plan.id, { confirmed: true, expectedRevision: plan.revision }); await drainRunLaunches(state.context);
  await refreshPlan(desktop.app.planController, plan.id, started.runId);
  let run = await readRun(state.context, started.runId);
  const actor = { ...state.context, principal: { audience: 'agent', unitId: state.units[0].id, sessionId: run.attempts[0].sessionId } };
  await callPlanTool(actor, 'plan_step', { runId: run.id, attemptId: run.attempts[0].id, eventId: 'read-board', step: 'plan', state: 'started', requestId: crypto.randomUUID() });
  await loadSnapshot(desktop.app.store, desktop.app.api);
  const unit = desktop.app.store.indexes.units.get(state.units[0].id);
  desktop.app.activeHandlers.onActivate({ kind: 'unit', id: unit.id, unit }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-action="session-work"]'), 'The actual session tabs did not open.');
  await waitFor(() => desktop.app.thread?.chat?.kind === 'direct' && desktop.app.thread.chat.members.includes(unit.id), 'The agent chat did not open.');
  assert.ok(desktop.root.querySelector('[data-started-with]'));
  assert.equal(desktop.root.querySelector('[data-started-with]').getAttribute('open'), null);
  typeInput(desktop.root.querySelector('[data-composer]'), 'Keep the illustration', 2, 8);
  const messageIds = desktop.app.thread.messages.map(message => message.id);
  click(desktop.root.querySelector('[data-action="session-work"]'));
  await waitFor(() => desktop.root.querySelector('[data-work-sequence]'), 'Verified Work milestones were not loaded.');
  const beforeSteps = desktop.root.querySelectorAll('[data-work-sequence]').length;
  await callPlanTool(actor, 'plan_step', { runId: run.id, attemptId: run.attempts[0].id, eventId: 'edit-files', step: 'edit', state: 'started', requestId: crypto.randomUUID() });
  await waitFor(() => desktop.root.querySelectorAll('[data-work-sequence]').length > beforeSteps, 'The live Work cursor did not advance after a verified event.');
  assert.equal(desktop.root.querySelector('.transcript'), null);
  assert.equal(desktop.root.querySelector('[data-composer]').value, 'Keep the illustration');
  click(desktop.root.querySelector('[data-action="session-chat"]'));
  assert.deepEqual(desktop.app.thread.messages.map(message => message.id), messageIds);
  assert.equal(desktop.root.querySelector('[data-action="mailbox"]'), null);
  state.clock.now += 30 * 60000;
  state.context.runDelivery = async () => ({ state: 'submitted' });
  await checkRuns(state.context);
  await refreshPlan(desktop.app.planController, plan.id, run.id);
  await loadSnapshot(desktop.app.store, desktop.app.api);
  const waiting = desktop.app.store.view.waiting.filter(item => item.runId === run.id);
  assert.equal(waiting.length, 1); assert.equal(waiting[0].actions[0], 'stop_step');
  desktop.app.activeHandlers.onActivate({ kind: 'cluster', groupId: state.cluster.id }, 'single');
  await waitFor(() => desktop.root.querySelector('[data-action="retry-task"]'), 'The actual planning stall did not reach the card.');
  const problem = desktop.root.querySelector('.plan-problem').textContent;
  assert.match(problem, /30 minutes/);
  assert.ok(desktop.root.querySelector('[data-action="stop-step"]'));
  run = await readRun(state.context, run.id);
  assert.equal(run.state, 'open');
});

test('T093 actual-core Overseer context uses live telemetry and Compact, Clear and Close preserve messages and drafts', async t => {
  const fixture = await makeCoreFixture(); t.after(() => disposeCoreFixture(fixture));
  const now = () => fixture.clock.now, unitId = 'root:overseer', meter = { used: 180, capacity: 1000, unit: 'tokens' };
  const context = { ...fixture, now, principal: { audience: 'desktop', unitId: 'root:master' }, ownedPids: new Set([5151]), adapters: {} };
  await mkdir(join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(join(fixture.paths.mind, 'user', 'state', 'overseer.md'), 'unit: overseer\nunit-id: root:overseer\nrole: overseer\nstate: in\nmachine: DESKTOP\nfresh: true\n\nReady.\n');
  await writeFile(join(fixture.paths.mind, 'rules.md'), 'Current M1ND rules.');
  context.adapters.codex = { client: 'codex', capabilities: { create: true, stop: true }, confirm: async () => true,
    readContext: async () => meter, contextBusy: async () => false, checkpointContext: async () => ({ messages: [{ role: 'user', content: 'Decision' }] }),
    summarizeContext: async () => 'Keep the decision.', prepareContext: async () => ({ acknowledged: true }), commitContext: async () => { meter.used = 20; return true; } };
  const session = await registerNative(context, { client: 'codex', unitId, nativeSessionId: 'fixture-context', launchKind: 'cli', runMode: 'chat' });
  const journal = join(fixture.paths.localDirectory, 'session-starts', 'owned.json'); await mkdir(dirname(journal), { recursive: true });
  await writeFile(journal, JSON.stringify({ requestId: crypto.randomUUID(), sessionId: session.sessionId, unitId, client: 'codex', pid: 5151, phase: 'registered', createAttempted: true }));
  context.ledger = openLedger({ store: fixture.store, paths: fixture.paths, now, machine: fixture.machine });
  const { chat } = await createChat(context, { members: [unitId] }); await postChat(context, chat.id, { body: 'Keep authored history.' });
  await createContext(context, session, context.adapters.codex);
  context.settingsOwner = createSettingsOwner({ ...context, probeAgents: async () => ({}) });
  const credentials = createCredentialStore({ now }), server = await createHttpServer({ ...context, credentials }); context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, fetch, { clock: now });
  t.after(async () => { dispose(desktop.app); await server.close(); });
  await waitFor(() => desktop.app.unitList?.catalog?.length, 'The actual Overseer did not load.').catch(() => { throw new Error(`Context boot: ${desktop.app.bootError?.code ?? desktop.app.store.failure?.code ?? desktop.app.layout}`); });
  const unit = desktop.app.unitList.catalog.find(unit => unit.id === unitId);
  desktop.app.activeHandlers.onActivate({ kind: 'unit', id: unitId, unit }, 'double');
  await waitFor(() => desktop.root.querySelector('[role="meter"]')?.getAttribute('aria-valuenow') === '18', 'The actual context telemetry did not load.');
  assert.equal(desktop.root.querySelector('[data-context-notice]'), null);
  typeInput(desktop.root.querySelector('[data-composer]'), 'Keep next draft', 3, 7);
  const view = desktop.app.store.sessionViews.get(session.sessionId), generation = view.context.generationId;
  meter.used = 820; await readContext(context, session.sessionId);
  await waitFor(() => desktop.root.querySelector('[data-context-notice]'), 'The 80 percent notice did not open.');
  click(desktop.root.querySelector('[data-action="context-dismiss"]'));
  await waitFor(() => view.context.dismissed && !view.pending && view.context.operation?.state === 'applied', 'Close did not dismiss the current generation.');
  assert.equal(view.context.generationId, generation);
  for (const action of ['compact', 'clear']) {
    const before = view.context.generationId;
    await import('../gui/app/session-work.mjs').then(module => module.changeContext(desktop.app.api, view, action, () => renderShell(desktop.app)));
    await fixture.store.contextJobs?.get(session.sessionId);
    await waitFor(() => view.context.generationId !== before, 'The actual context generation did not reconcile.');
    assert.equal(desktop.root.querySelector('[data-composer]').value, 'Keep next draft');
    assert.equal(desktop.app.thread.messages.some(message => message.body === 'Keep authored history.'), true);
  }
});

async function startEmptyClusterDesktop(t, { texts = [] } = {}) {
  const state = await makePlanFixture(t, { task: false });
  state.context.ledger = openLedger({ store: state.store, paths: state.context.paths, now: state.context.now, machine: state.machine });
  const localPath = join(state.paths.localDirectory, 'shop'); await mkdir(localPath, { recursive: true });
  state.context.projects = [{ name: 'shop', localPath }];
  for (const [file, document] of texts) await createText(state.context, { project: 'shop', path: file, document });
  const credentials = createCredentialStore({ now: state.context.now });
  state.context.settingsOwner = createSettingsOwner({ ...state.context, probeAgents: async () => ({}) });
  const server = await createHttpServer({ ...state.context, credentials }); state.context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const calls = [];
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(init.body) : null });
    return fetch(input, init);
  }, { clock: state.context.now });
  // The project watchers must stop before the fixture folder is removed, so the test closes them itself and the hook only covers a failure.
  let closed = false;
  const close = async () => { if (closed) return; closed = true; dispose(desktop.app); await server.close(); };
  t.after(close);
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.activeHandlers, 'The actual core tree did not load.');
  desktop.app.startDialog?.dialog.close();
  desktop.app.activeHandlers.onActivate({ kind: 'cluster', groupId: state.cluster.id }, 'single');
  await waitFor(() => desktop.root.querySelector('[data-action="start-plan"]'), 'The cluster chat did not open.');
  click(desktop.root.querySelector('[data-action="start-plan"]'));
  await waitFor(() => desktop.root.querySelector('[data-plan-draft]'), 'The empty plan draft did not open.');
  return { ...desktop, state, calls, close };
}
const draftRows = root => [...root.querySelectorAll('[data-edit-task]')];
const rowTitle = row => row.querySelector('input');

test('a cluster without any task opens an empty draft whose added rows become the new tasks of the plan, then Run confirms them', async t => {
  const { root, app, document, state, calls, close } = await startEmptyClusterDesktop(t);
  const save = () => root.querySelector('[data-action="save-plan"]');
  assert.ok(root.querySelector('[data-plan-empty]')); assert.equal(root.querySelector('[data-plan-empty]').textContent, 'No tasks yet: write the first one, or take them from a Void text.');
  assert.equal(draftRows(root).length, 1); assert.equal(save().disabled, true);
  assert.ok(root.querySelector('[data-action="plan-from-void"]')); assert.equal(root.querySelector('[data-action="remove-plan-task"]'), null);
  assert.equal(draftRows(root)[0].querySelector('select').value, state.units[0].id);
  typeInput(rowTitle(draftRows(root)[0]), 'Build the cart', 14, 14);
  click(root.querySelector('[data-action="add-plan-task"]'));
  await waitFor(() => draftRows(root).length === 2, 'The added row did not appear.');
  assert.equal(rowTitle(draftRows(root)[0]).value, 'Build the cart'); assert.equal(save().disabled, true);
  typeInput(rowTitle(draftRows(root)[1]), 'Test the cart', 13, 13);
  assert.equal(save().disabled, false);
  assert.equal(root.querySelectorAll('[data-action="remove-plan-task"]').length, 2);
  click(save());
  await waitFor(() => !app.planDraft && root.querySelector('[data-action="run-plan"]'), 'The saved plan card did not appear.');
  const created = calls.find(call => call.method === 'POST' && call.path === '/api/v1/plans');
  assert.deepEqual(created.body.tasks.map(task => Object.keys(task).sort()), [['assignment', 'title'], ['assignment', 'title']]);
  assert.deepEqual(created.body.tasks.map(task => task.title), ['Build the cart', 'Test the cart']);
  assert.deepEqual(created.body.tasks.map(task => task.assignment.unitId), [state.units[0].id, state.units[0].id]);
  assert.deepEqual((await readdir(join(state.paths.mind, 'user', 'tasks'))).sort(), ['001-build-the-cart.md', '002-test-the-cart.md']);
  assert.equal(state.launches.length, 0);
  click(root.querySelector('[data-action="run-plan"]'));
  await waitFor(() => document.querySelector('.dialog'), 'The Run confirmation did not open.');
  assert.equal(calls.some(call => call.path.endsWith('/run')), false);
  await clickAndWait(document.querySelector('.dialog').querySelector('.primary'));
  await waitFor(() => calls.some(call => call.method === 'POST' && call.path.endsWith('/run')), 'Run was not sent.');
  await drainRunLaunches(state.context);
  assert.deepEqual(JSON.parse(state.launches[0].bootstrap).plan.tasks.map(task => task.id), ['root:001', 'root:002']);
  await close();
});

test('choosing a Void text fills the empty draft from its top-level list items and level-two headings', async t => {
  const document = { title: 'Cart', rev: 0, pages: [
    { k: 'Intro', en: '# Cart\n\nIgnored preface.\n\n- Build the cart page\n\n  Show the lines and the totals.\n\n  Keep the layout.\n- [ ] Test the cart\n  - nested stays in the body', es: 'Texto' },
    { k: 'Pay', en: '## Take payment\n\nCard payment only.\n\n```\n- not a task\n## nor this\n```\n\n### Details stay in the body\n\n1. Send the receipt' }] };
  const { root, app, document: dom, state, calls, close } = await startEmptyClusterDesktop(t, { texts: [['docs/cart.json', document]] });
  click(root.querySelector('[data-action="plan-from-void"]'));
  await waitFor(() => dom.querySelector('[data-action="plan-void-text"]'), 'The Void texts were not listed.');
  assert.equal(dom.querySelectorAll('[data-action="plan-void-text"]').length, 1);
  assert.equal(dom.querySelector('[data-action="plan-void-text"]').textContent, 'Cart');
  click(dom.querySelector('[data-action="plan-void-text"]'));
  await waitFor(() => draftRows(root).length === 4, 'The rows were not filled from the text.');
  assert.deepEqual(draftRows(root).map(row => rowTitle(row).value), ['Build the cart page', 'Test the cart', 'Take payment', 'Send the receipt']);
  assert.equal(root.querySelector('[data-plan-empty]'), null); assert.equal(root.querySelector('[data-action="save-plan"]').disabled, false);
  assert.deepEqual(app.planDraft.draft.tasks.map(task => task.body), ['Show the lines and the totals.\n\nKeep the layout.', '- nested stays in the body',
    'Card payment only.\n\n```\n- not a task\n## nor this\n```\n\n### Details stay in the body', '']);
  click(draftRows(root)[1].querySelector('[data-action="remove-plan-task"]'));
  await waitFor(() => draftRows(root).length === 3, 'A row was not removed.');
  click(root.querySelector('[data-action="save-plan"]'));
  await waitFor(() => !app.planDraft && root.querySelector('[data-action="run-plan"]'), 'The saved plan card did not appear.');
  const created = calls.find(call => call.method === 'POST' && call.path === '/api/v1/plans');
  assert.deepEqual(created.body.tasks.map(task => task.title), ['Build the cart page', 'Take payment', 'Send the receipt']);
  assert.deepEqual(created.body.tasks.map(task => 'body' in task), [true, true, false]);
  assert.deepEqual((await readdir(join(state.paths.mind, 'user', 'tasks'))).sort(), ['001-build-the-cart-page.md', '002-take-payment.md', '003-send-the-receipt.md']);
  assert.equal(state.launches.length, 0);
  await close();
});

test('a cluster with open tasks keeps the draft built from them, without the empty-draft controls', async t => {
  const state = await makePlanFixture(t);
  const credentials = createCredentialStore({ now: state.context.now });
  state.context.settingsOwner = createSettingsOwner({ ...state.context, probeAgents: async () => ({}) });
  const server = await createHttpServer({ ...state.context, credentials }); state.context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, fetch, { clock: state.context.now });
  t.after(async () => { dispose(desktop.app); await server.close(); });
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.activeHandlers, 'The actual core tree did not load.');
  desktop.app.startDialog?.dialog.close();
  desktop.app.activeHandlers.onActivate({ kind: 'cluster', groupId: state.cluster.id }, 'single');
  await waitFor(() => desktop.root.querySelector('[data-action="start-plan"]'), 'The cluster chat did not open.');
  click(desktop.root.querySelector('[data-action="start-plan"]'));
  await waitFor(() => desktop.root.querySelector('[data-plan-draft]'), 'The draft did not open.');
  assert.deepEqual(draftRows(desktop.root).map(row => row.getAttribute('data-edit-task')), [state.taskId]);
  assert.equal(desktop.root.querySelector('[data-plan-empty]'), null); assert.equal(desktop.root.querySelector('[data-action="add-plan-task"]'), null);
  assert.equal(desktop.root.querySelector('[data-action="plan-from-void"]'), null); assert.equal(desktop.root.querySelector('[data-action="save-plan"]').disabled, false);
});

// The seeded shop executor has one live session on this machine. Registering the same native session as a started
// (command line) session lets the service report where it runs; a stopped status closes it.
const SHOP_SESSION = '20c58b80-4d93-88cd-83b3-39d78f1d9d5d';
function seedCheckout({ reading = null, stopped = false } = {}) {
  return async ({ tree, local }) => {
    const directory = join(tree.user, 'relay', 'sessions');
    for (const name of await readdir(directory)) {
      const record = JSON.parse(await readFile(join(directory, name), 'utf8'));
      if (record.sessionId !== SHOP_SESSION) continue;
      const registrationId = deterministicUuid(['checkout-registration']);
      await writeFile(join(directory, `${registrationId}.json`), JSON.stringify({ ...record, registrationId, launchKind: 'cli' }));
    }
    if (reading) {
      await mkdir(join(local, 'sessions', SHOP_SESSION), { recursive: true });
      await writeFile(join(local, 'sessions', SHOP_SESSION, 'checkout.json'), JSON.stringify({ format: 'hivem1nd-session-checkout-v1', sessionId: SHOP_SESSION, ...reading })); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
    }
    if (stopped) {
      await mkdir(join(tree.user, 'relay', 'session-status', SHOP_SESSION), { recursive: true });
      await writeFile(join(tree.user, 'relay', 'session-status', SHOP_SESSION, 'closed.json'), JSON.stringify({ format: 'hivem1nd-session-status-v1', // Compatibility: stored schemas and wire contracts retain their existing identifiers.
        sessionId: SHOP_SESSION, state: 'stopped', machine: 'DESKTOP', at: '2026-10-10T11:59:00.000Z', reason: 'native-acknowledged' }));
    }
  };
}

async function openShopExecutor(t, options, urls = []) {
  const fixture = await createGuiFixture(options); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, urls); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some(unit => unit.id === 'project:shop:executor-shop'), 'The unit list did not load.');
  const executor = desktop.app.unitList.catalog.find(unit => unit.id === 'project:shop:executor-shop');
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: 'unit', unit: executor }, 'double');
  await waitFor(() => desktop.root.querySelector("[data-details-section='detailsWaiting']"), 'The inspector details did not appear.');
  const facts = () => Object.fromEntries(desktop.root.querySelectorAll('[data-unit-facts]')[0].children
    .map(node => [node.textContent.split(': ')[0], { text: node.textContent.split(': ').slice(1).join(': '), title: node.getAttribute('title') }]));
  return { fixture, desktop, facts };
}

test('the agent inspector names the folder and branch a started session works in, marks a worktree and follows the language', async t => {
  const reading = { path: 'C:/Users/dev/Web/shop-worktree', kind: 'worktree', repositoryId: deterministicUuid(['repository']), branch: 'review', head: 'a'.repeat(40), detached: false, observedAt: '2026-10-10T11:58:00.000Z' };
  const urls = [];
  const { desktop, facts } = await openShopExecutor(t, { seed: seedCheckout({ reading }) }, urls);
  await waitFor(() => facts()['Works in'], 'The folder row did not appear.');
  assert.deepEqual(facts()['Works in'], { text: 'shop-worktree · Worktree', title: 'C:/Users/dev/Web/shop-worktree' });
  assert.equal(facts().Branch.text, 'review');
  assert.equal(Object.keys(facts()).indexOf('Works in'), Object.keys(facts()).indexOf('Runs in') + 1);
  assert.equal(Object.keys(facts()).indexOf('Branch'), Object.keys(facts()).indexOf('Works in') + 1);
  assert.equal(urls.filter(url => url.endsWith(`/sessions/${SHOP_SESSION}/checkout`)).length, 1, 'One read serves every render.');
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.equal(facts()['Trabaja en'].text, 'shop-worktree · Worktree');
  assert.equal(facts().Rama.text, 'review');
  assertVisibleCopy('es', desktop.root.querySelectorAll('[data-unit-facts]')[0].children.map(node => ['facts', node.textContent.split(': ')[0]]));
});

test('a manual session and a session that never ran here are not guessed', async t => {
  const manual = await openShopExecutor(t, {});
  await waitFor(() => manual.facts()['Works in'], 'The folder row did not appear.');
  assert.equal(manual.facts()['Works in'].text, 'Not known');
  assert.equal(manual.facts().Branch, undefined, 'a branch nobody knows is not a row');
  assert.equal(manual.facts()['Works in'].title, 'This session was started outside M1ND, so its folder is not recorded.');
  manual.desktop.app.language = 'es'; renderShell(manual.desktop.app);
  assert.equal(manual.facts()['Trabaja en'].text, 'Sin determinar');
  assert.equal(manual.facts()['Trabaja en'].title, 'Esta sesión se inició fuera de M1ND, por lo que no se registra su carpeta.');
  const blog = manual.desktop.app.unitList.catalog.find(unit => unit.id === 'project:blog:executor-shop');
  manual.desktop.app.activeHandlers.onActivate({ id: blog.id, kind: 'unit', unit: blog }, 'double');
  await waitFor(() => manual.desktop.app.inspectorData?.unitId === blog.id, 'The second inspector did not load.');
  assert.equal(manual.facts()['Trabaja en'], undefined, 'A stopped session of another machine shows nothing.');
});

test('a stopped session keeps its last reading marked with the time it was last seen', async t => {
  const reading = { path: 'C:/Users/dev/Web/shop', kind: 'repository', repositoryId: deterministicUuid(['repository']), branch: 'main', head: 'c'.repeat(40), detached: false, observedAt: '2026-10-10T11:58:00.000Z' };
  const { facts } = await openShopExecutor(t, { seed: seedCheckout({ reading, stopped: true }) });
  await waitFor(() => facts()['Works in'], 'The last reading did not appear.');
  const seen = formatWhen('en', reading.observedAt);
  assert.deepEqual(facts()['Works in'], { text: `shop · Last seen ${seen}`, title: reading.path });
  assert.equal(facts().Branch.text, `main · Last seen ${seen}`);
});

test('the folder and branch rows cover a detached head, a plain folder, a private folder and a failed read in both languages', () => {
  const base = { sessionId: 'session', repositoryId: null, branch: null, head: null, detached: false, observedAt: '2026-10-10T11:58:00.000Z', live: true };
  const session = { id: 'session', machine: 'DESKTOP', state: 'registered' };
  const rows = (language, entry, extra = {}) => checkoutFacts((key, values) => text(language, key, values), language, { session: { ...session, ...extra }, local: 'DESKTOP', entry });
  const detached = { ...base, path: 'C:/Web/shop', kind: 'repository', head: 'b'.repeat(40), detached: true };
  assert.deepEqual(rows('en', { data: detached }), [['worksIn', 'shop', 'C:/Web/shop'], ['branch', 'Detached at bbbbbbb', null]]);
  assert.deepEqual(rows('es', { data: detached }), [['worksIn', 'shop', 'C:/Web/shop'], ['branch', 'Desacoplada en bbbbbbb', null]]);
  assert.deepEqual(rows('en', { data: { ...base, path: 'C:/Notes', kind: 'folder' } }), [['worksIn', 'Notes', 'C:/Notes']], 'A folder without Git has no branch to show.');
  assert.deepEqual(rows('en', { data: { ...base, path: 'C:/Local/sessions/8c2f', kind: 'private' } }), [['worksIn', 'Private folder', 'C:/Local/sessions/8c2f']]);
  assert.deepEqual(rows('en', { error: new Error('offline') }).map(row => row.slice(0, 2)), [['worksIn', 'Not known']], 'an unknown branch is not a row');
  assert.deepEqual(rows('en', { data: { ...base, path: 'C:/Web/shop', kind: 'repository' } }), [['worksIn', 'shop', 'C:/Web/shop']], 'a repository without a branch name shows none');
  // A unit of the root scope works in every cluster: an unknown folder is not "Not known" for it, and a known one is still named.
  const rootRows = (language, entry) => checkoutFacts((key, values) => text(language, key, values), language, { session, local: 'DESKTOP', entry, root: true });
  assert.deepEqual(rootRows('en', { error: new Error('offline') }), [['worksIn', 'Every cluster', null]]);
  assert.deepEqual(rootRows('es', { data: { sessionId: 'session', known: false, reason: 'manual' } }), [['worksIn', 'Todos los clústeres', null]]);
  assert.deepEqual(rootRows('en', { data: detached })[0], ['worksIn', 'shop', 'C:/Web/shop']);
  assert.deepEqual(rows('en', { error: new Error('offline') }, { state: 'stopped' }), []);
  assert.deepEqual(rows('en', undefined), [], 'Nothing is shown before the first answer.');
  assert.deepEqual(checkoutFacts(key => key, 'en', { session: null, local: 'DESKTOP' }), []);
  assert.equal(rows('en', { data: { sessionId: 'session', known: false, reason: 'other_machine' } })[0][2], 'Another device runs this session.');
  assert.equal(rows('es', { data: { sessionId: 'session', known: false, reason: 'git_unavailable' } })[0][2], 'Git no respondió para esta carpeta.');
  assert.equal(rows('en', undefined, { machine: 'LAPTOP' })[0][2], 'Another device runs this session.', 'No request is made for another machine.');
  for (const key of ['worksIn', 'branch', 'worktree', 'detachedAt', 'notKnown', 'lastSeen']) {
    assert.ok(text('en', key, { head: 'x', time: 'y' }).length > 0 && text('es', key, { head: 'x', time: 'y' }).length > 0);
  }
  assert.equal(text('en', 'worksIn'), 'Works in'); assert.equal(text('es', 'worksIn'), 'Trabaja en');
  assert.equal(text('en', 'lastSeen', { time: 'T' }), 'Last seen T'); assert.equal(text('es', 'lastSeen', { time: 'T' }), 'Visto por última vez T');
});

test('the folder rows are read again on a session change, not on every work event inside 15 seconds', async t => {
  const reading = { path: 'C:/Users/dev/Web/shop', kind: 'repository', repositoryId: deterministicUuid(['repository']), branch: 'main', head: 'a'.repeat(40), detached: false, observedAt: '2026-10-10T11:58:00.000Z' };
  const urls = [], seed = seedCheckout({ reading });
  let local;
  const { fixture, desktop, facts } = await openShopExecutor(t, { seed: async context => { local = context.local; await seed(context); } }, urls);
  const reads = () => urls.filter(url => url.endsWith(`/sessions/${SHOP_SESSION}/checkout`)).length;
  await waitFor(() => facts().Branch?.text === 'main', 'The first reading did not appear.');
  assert.equal(reads(), 1);
  await writeFile(join(local, 'sessions', SHOP_SESSION, 'checkout.json'), JSON.stringify({ format: 'hivem1nd-session-checkout-v1', sessionId: SHOP_SESSION, ...reading, branch: 'later' })); // Compatibility: stored schemas and wire contracts retain their existing identifiers.
  const cursor = desktop.app.store.cursor;
  await fixture.control.emit('session.work', { sessionId: SHOP_SESSION, sequence: 1 });
  await waitFor(() => desktop.app.store.cursor !== cursor, 'The work event was not consumed.');
  assert.equal(reads(), 1, 'A work event inside the window reads nothing.');
  assert.equal(facts().Branch.text, 'main');
  await fixture.control.emit('session.changed', { session: { id: SHOP_SESSION, unitId: 'project:shop:executor-shop', state: 'registered' } });
  await waitFor(() => facts().Branch?.text === 'later', 'The session change did not refresh the branch.');
  assert.equal(reads(), 2);
  assert.ok(desktop.app.checkoutTimer, 'A live session is read again on a timer.');
});

test('Stop the step on an ordinary session uses its own route, shows progress and its outcome, and the session stays', async t => {
  const fixture = await makeCoreFixture(); t.after(() => disposeCoreFixture(fixture));
  const now = () => fixture.clock.now, unitId = 'root:overseer', meter = { used: 180, capacity: 1000, unit: 'tokens' };
  const context = { ...fixture, now, principal: { audience: 'desktop', unitId: 'root:master' }, ownedPids: new Set([5151]), adapters: {} };
  await mkdir(join(fixture.paths.mind, 'user', 'state'), { recursive: true });
  await writeFile(join(fixture.paths.mind, 'user', 'state', 'overseer.md'), 'unit: overseer\nunit-id: root:overseer\nrole: overseer\nstate: in\nmachine: DESKTOP\nfresh: true\n\nReady.\n');
  await writeFile(join(fixture.paths.mind, 'rules.md'), 'Current M1ND rules.');
  const interrupts = []; let release, answer = { acknowledged: true }; const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  context.adapters.codex = { client: 'codex', capabilities: { create: true, stop: true }, confirm: async () => true,
    readContext: async () => meter, contextBusy: async () => false, checkpointContext: async () => ({ messages: [{ role: 'user', content: 'Decision' }] }),
    summarizeContext: async () => 'Keep the decision.', prepareContext: async () => ({ acknowledged: true }), commitContext: async () => true,
    interruptTurn: async input => { interrupts.push(input); await gate; return answer; } };
  const session = await registerNative(context, { client: 'codex', unitId, nativeSessionId: 'fixture-step', launchKind: 'cli', runMode: 'chat' });
  const journal = join(fixture.paths.localDirectory, 'session-starts', 'owned.json'); await mkdir(dirname(journal), { recursive: true });
  await writeFile(journal, JSON.stringify({ requestId: crypto.randomUUID(), sessionId: session.sessionId, unitId, client: 'codex', pid: 5151, phase: 'registered', createAttempted: true, nativeSessionId: 'fixture-step' }));
  context.ledger = openLedger({ store: fixture.store, paths: fixture.paths, now, machine: fixture.machine });
  const { chat } = await createChat(context, { members: [unitId] }); await postChat(context, chat.id, { body: 'Keep authored history.' });
  await createContext(context, session, context.adapters.codex);
  context.settingsOwner = createSettingsOwner({ ...context, probeAgents: async () => ({}) });
  const credentials = createCredentialStore({ now }), server = await createHttpServer({ ...context, credentials }); context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const calls = [];
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(init.body) : null }); return fetch(input, init);
  }, { clock: now });
  t.after(async () => { dispose(desktop.app); await server.close(); });
  await patient(() => desktop.app.unitList?.catalog?.length, 'The actual Overseer did not load.');
  desktop.app.startDialog?.dialog.close();
  desktop.app.activeHandlers.onActivate({ kind: 'unit', id: unitId, unit: desktop.app.unitList.catalog.find(unit => unit.id === unitId) }, 'double');
  await patient(() => desktop.root.querySelector('[data-action="session-work"]'), 'The session tabs did not open.');
  click(desktop.root.querySelector('[data-action="session-work"]'));
  await patient(() => desktop.root.querySelector('[data-session-work]'), 'Work did not open.');
  const stop = () => desktop.root.querySelector('[data-action="stop-step"]');
  assert.equal(stop().getAttribute('aria-busy'), null);
  click(stop());
  await patient(() => stop().getAttribute('aria-busy') === 'true', 'The button did not show progress.');
  await patient(() => interrupts.length === 1, 'The native step was not asked to stop.');
  assert.notEqual(stop().getAttribute('disabled'), null, 'the button cannot be pressed twice');
  click(stop());
  release();
  await patient(() => desktop.root.querySelector('[data-stop-outcome="stopped"]'), 'The Work tab did not show the outcome.');
  assert.equal(desktop.root.querySelector('[data-stop-outcome]').textContent, 'The step was stopped. The session stays open.');
  assert.equal(stop().getAttribute('aria-busy'), null);
  const stopped = calls.filter(call => call.method === 'POST' && call.path === `/api/v1/sessions/${session.sessionId}/stop-step`);
  assert.equal(stopped.length, 1); assert.deepEqual(stopped[0].body, {});
  assert.deepEqual(interrupts[0].nativeSessionId, 'fixture-step');
  assert.equal(calls.some(call => call.path.includes('/runs/')), false, 'an ordinary session never uses the plan control');
  assert.equal(calls.some(call => call.method === 'POST' && call.path.endsWith('/stop')), false, 'the session itself is not stopped');
  assert.notEqual((await request(desktop.app.api, 'GET', '/sessions')).data.items.find(item => item.id === session.sessionId).state, 'stopped');
  answer = { acknowledged: true, idle: true };
  click(stop());
  await patient(() => desktop.root.querySelector('[data-stop-outcome="idle"]'), 'The idle outcome was not shown.');
  assert.equal(desktop.root.querySelector('[data-stop-outcome]').textContent, 'Nothing was running, so there was no step to stop.');
  answer = { acknowledged: false };
  click(stop());
  await patient(() => desktop.root.querySelector('[data-stop-outcome="failed"]'), 'The failed outcome was not shown.');
  assert.equal(desktop.root.querySelector('[data-stop-outcome]').textContent, 'The agent did not confirm that the step stopped. It may still be working.');
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-stop-outcome]').textContent, 'El agente no confirmó que el paso se detuviera. Puede seguir trabajando.');
});

test('Stop the step on a plan attempt keeps the plan control and never calls the session route', async t => {
  const state = await makePlanFixture(t);
  let stepStops = 0;
  const parent = new (await import('node:events')).EventEmitter(), identity = crypto.randomUUID();
  state.nativeOptions.planProcessHandle = { identity, verify: async () => true, onExit: listener => { parent.on('exit', listener); return () => parent.off('exit', listener); },
    cleanup: async () => ({ closed: true, identity }), stop: async () => { parent.emit('exit'); return { acknowledged: true }; }, stopStep: async () => { stepStops += 1; return { acknowledged: true }; } };
  state.context.ledger = openLedger({ store: state.store, paths: state.context.paths, now: state.context.now, machine: state.machine });
  await postChat(state.context, state.cluster.chatId, { body: 'Build the requested cart.' });
  state.input.expectedChatRevision = (await import('../engine/service/projection.mjs').then(module => module.readDetail(state.context, 'chats', state.cluster.chatId))).revision;
  const plan = await createPlan(state.context, state.input);
  const credentials = createCredentialStore({ now: state.context.now });
  state.context.settingsOwner = createSettingsOwner({ ...state.context, probeAgents: async () => ({}) });
  const server = await createHttpServer({ ...state.context, credentials }); state.context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const calls = [];
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, async (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(init.body) : null }); return fetch(input, init);
  }, { clock: state.context.now });
  t.after(async () => { dispose(desktop.app); await server.close(); });
  await patient(() => desktop.app.unitList?.catalog?.length && desktop.app.activeHandlers, 'The actual core tree did not load.');
  desktop.app.startDialog?.dialog.close();
  desktop.app.activeHandlers.onActivate({ kind: 'cluster', groupId: state.cluster.id }, 'single');
  await patient(() => desktop.root.querySelector('.plan-card'), 'The plan did not attach to the lead chat.');
  const started = await startPlan(state.context, plan.id, { confirmed: true, expectedRevision: plan.revision }); await drainRunLaunches(state.context);
  await refreshPlan(desktop.app.planController, plan.id, started.runId);
  const run = await readRun(state.context, started.runId);
  await loadSnapshot(desktop.app.store, desktop.app.api);
  const unit = desktop.app.store.indexes.units.get(state.units[0].id);
  desktop.app.activeHandlers.onActivate({ kind: 'unit', id: unit.id, unit }, 'double');
  await patient(() => desktop.root.querySelector('[data-action="session-work"]'), 'The actual session tabs did not open.');
  click(desktop.root.querySelector('[data-action="session-work"]'));
  await patient(() => desktop.root.querySelector('[data-session-work]'), 'Work did not open.');
  click(desktop.root.querySelector('[data-action="stop-step"]'));
  await patient(() => desktop.root.querySelector('[data-stop-outcome="stopped"]'), 'The plan step stop did not report.');
  const control = calls.filter(call => call.method === 'POST' && call.path === `/api/v1/runs/${run.id}/control`);
  assert.equal(control.length, 1); assert.equal(control[0].body.action, 'stop_step'); assert.equal(control[0].body.attemptId, run.attempts[0].id);
  assert.equal(stepStops, 1, 'the plan handle was asked to stop the step');
  assert.equal(calls.some(call => call.path.endsWith('/stop-step')), false, 'a plan attempt never uses the session route');
});

function documentOrder(root) {
  const list = [];
  const visit = node => { list.push(node); for (const child of node.children ?? []) visit(child); };
  visit(root);
  return list;
}

test('every agent inspector keeps the header, tabs, facts, and composer in separate blocks', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.chatList?.catalog?.length, 'The unit list did not load.');
  const sessionUnits = new Set((desktop.app.store.view?.sessions ?? []).map(session => session.unitId));
  const idle = desktop.app.unitList.catalog.find(unit => unit.role !== 'master' && !unit.removed && !sessionUnits.has(unit.id));
  assert.ok(idle, 'An executor that has not started is required.');
  desktop.app.activeHandlers.onActivate({ id: idle.id, kind: 'unit', unit: idle }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-unit-facts]') && desktop.root.querySelector('[data-action="session-chat"]') && desktop.root.querySelector('[data-action="session-work"]'), 'The idle agent inspector did not gain tabs and facts.');
  const body = desktop.root.querySelector('.agent-inspector');
  assert.ok(body);
  const heading = body.querySelector('[data-conversation-header]');
  const facts = body.querySelector('[data-unit-facts]');
  const tabs = body.querySelector('.session-tabs');
  assert.equal(facts.className.includes('agent-facts'), true);
  assert.equal(facts.closest('.transcript'), null);
  assert.equal(body.querySelector(':scope > h2, h2')?.textContent === 'Nothing selected', false);
  // The facts are in the Details tab, after the tabs and apart from the conversation.
  const order = documentOrder(body);
  assert.ok(order.indexOf(heading) < order.indexOf(tabs) && order.indexOf(tabs) < order.indexOf(facts));
  assert.ok(facts.closest('[data-agent-details]'));
  click(desktop.root.querySelector('[data-action="session-work"]'));
  await waitFor(() => desktop.root.querySelector('[data-unit-work]'), 'Work did not open for an agent that has not started.');
  assert.equal([...desktop.root.querySelector('[data-unit-work]').children].some(node => node.textContent === 'Not started'), true);
  assert.equal(desktop.root.querySelector('.transcript'), null);
  click(desktop.root.querySelector('[data-action="session-chat"]'));
  const direct = desktop.app.chatList.catalog.find(chat => chat.kind === 'direct');
  assert.ok(direct);
  desktop.app.store.selected.unitId = null;
  desktop.app.mapState?.selection?.clear();
  navigate(desktop.app, 'chats');
  desktop.app.activeHandlers.onActivate({ id: direct.id, kind: 'chat' }, 'double');
  await waitFor(() => desktop.root.querySelector('[data-conversation-header]') && desktop.root.querySelector('[data-composer]'), 'Opening a direct chat did not show the agent.');
  assert.equal([...desktop.root.querySelectorAll('h2')].some(node => node.textContent === 'Nothing selected'), false);
  const column = desktop.root.querySelector('.agent-conversation');
  const transcript = column.querySelector('.transcript');
  const composer = column.querySelector('[data-composer]');
  const chatFacts = desktop.root.querySelector('[data-unit-facts]');
  assert.equal(transcript.contains(composer), false);
  assert.equal(transcript.contains(chatFacts), false);
  // The facts are in the Details tab, hidden while the chat is shown.
  assert.notEqual(chatFacts.closest('[data-agent-details]')?.getAttribute('hidden'), null);
  const chatOrder = documentOrder(column);
  assert.ok(chatOrder.indexOf(transcript) < chatOrder.indexOf(composer));
  const started = transcript.querySelector('[data-started-with]');
  if (started) assert.equal(transcript.children[0], started);
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.inspector-body\.agent-inspector > \.chat-panel\.agent-conversation \{[^}]*overflow:\s*hidden/);
});

test('a slow chat load shows one notice above the composer', async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.root.querySelector('.map'), 'The map did not open.');
  let release = () => {};
  const gate = new Promise(resolve => { release = resolve; });
  t.after(() => release());
  const fetchRequest = desktop.app.api.fetch;
  desktop.app.api.fetch = (input, init) => String(input).includes('/messages') ? gate.then(() => fetchRequest(input, init)) : fetchRequest(input, init);
  const executor = desktop.app.unitList.catalog.find(unit => unit.role === 'executor' && !unit.removed);
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: 'unit', unit: executor }, 'double');
  // An agent with no direct chat yet: while its messages are read, the transcript says so with one loading line.
  await patient(() => desktop.root.querySelector("[data-loading='chat']"), "The loading line did not appear in the conversation.").catch(() => {
    throw new Error(JSON.stringify({
      keys: [...(desktop.app.activity?.keys() ?? [])],
      pending: desktop.app.pendingChat, opening: desktop.app.chatOpening,
      selected: desktop.app.store.selected.unitId, thread: desktop.app.thread?.chat?.kind ?? null,
    }));
  });
  assert.equal(desktop.root.querySelector('.transcript').querySelectorAll('[data-loading="chat"]').length, 1);
  const region = desktop.root.querySelector('[data-activity-region]');
  const keys = [...(region?.children ?? [])].map(node => node.getAttribute('data-activity')).filter(Boolean);
  assert.equal(keys.some(key => key.startsWith('open-chat:') || key.startsWith('direct:')), false);
  assert.ok(keys.filter(key => key.startsWith('chat-load:')).length <= 1);
  const texts = [];
  const visit = node => { if (node.textContent) texts.push(node.textContent); for (const child of node.children ?? []) visit(child); };
  if (region) visit(region);
  assert.equal(texts.some(text => /\b0 s\b/.test(text)), false);
  release();
});

test("an agent with no conversation offers the composer and its first message opens the conversation", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length, "The agents did not load.");
  const chats = (await request(api, "GET", "/chats", { query: { listed: "true" } })).data.items;
  const talked = new Set(chats.filter((chat) => chat.kind === "direct").flatMap((chat) => chat.members));
  const quiet = desktop.app.unitList.catalog.find((unit) => unit.role !== "master" && !talked.has(unit.id));
  assert.ok(quiet, "the fixture has an agent with no conversation");
  desktop.app.mapState.selection = new Set([quiet.id]);
  desktop.app.mapState.onSelection([quiet.id]);
  await waitFor(() => desktop.root.querySelector(`[data-first-message="${quiet.id}"]`), "The first-message composer did not appear.");
  assert.equal(desktop.root.querySelector("[data-composer]"), null, "no open conversation is announced before the first message");
  typeInput(desktop.root.querySelector(`[data-first-message="${quiet.id}"]`), "Hello from the first message", 0, 0);
  click(desktop.root.querySelector('[data-action="send-first"]'));
  await waitFor(() => desktop.app.thread?.chat?.kind === "direct" && desktop.app.thread.chat.members.includes(quiet.id), "The conversation did not open.");
  let posted = false;
  for (let attempt = 0; attempt < 100 && !posted; attempt += 1) {
    const items = (await request(api, "GET", `/chats/${encodeURIComponent(desktop.app.thread.chat.id)}/messages`)).data.items ?? [];
    posted = items.some((message) => message.body === "Hello from the first message");
    if (!posted) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(posted, true, "The first message was not posted.");
});

// Opens the New agent dialog of a fresh cluster in the fixture app and records every agent creation the app sends.
async function openNewAgent(t) {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const group = (await createGroup(apiFrom(fixture.desktopUrl), 'Ideas', ['project:shop:executor-shop'])).data;
  const sent = [];
  const desktop = await bootApp(fixture.desktopUrl, 1440, [], async (input, init) => {
    if (init?.method === 'POST' && String(input).endsWith(`/clusters/${group.id}/agents`)) sent.push(JSON.parse(init.body));
  });
  t.after(() => dispose(desktop.app));
  desktop.app.startDialog?.dialog.close();
  // A cluster is a conversation of the list: its chat row opens it.
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`));
  await waitFor(() => desktop.root.querySelector(`[data-room-header="${group.id}"]`), 'The cluster did not open.');
  newAgentOfGroup(desktop.root);
  await waitFor(() => desktop.document.querySelector("[data-start-dialog='agent']"), 'The agent choices did not open.');
  return { ...desktop, fixture, group, sent, dialog: desktop.document.querySelector("[data-start-dialog='agent']") };
}

test('the mounted New agent dialog offers every preset and Custom, and a preset is sent without a name or description', async (t) => {
  const { app, root, document, dialog, sent, group } = await openNewAgent(t);
  for (const id of AGENT_ROLES) assert.ok(dialog.querySelector(`[data-action="choose-${id}"]`), id);
  assert.equal(dialog.querySelector('[data-action="choose-executor"]').getAttribute('aria-pressed'), 'true');
  assert.equal(dialog.querySelector('[data-custom-role]'), null);
  click(dialog.querySelector('[data-action="choose-code-reviewer"]'));
  assert.equal(dialog.querySelector('[data-action="choose-code-reviewer"]').getAttribute('aria-pressed'), 'true');
  assert.equal(dialog.querySelector('[data-action="choose-executor"]').getAttribute('aria-pressed'), 'false');
  assert.equal(dialog.querySelector('[data-custom-role]'), null);
  await clickAndWait(dialog.querySelector('[data-action="create-agent"]'));
  await waitFor(() => !app.startDialog && app.unitList.catalog.some(unit => unit.role === 'code-reviewer'), 'The preset agent was not created.');
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0]).sort(), ['expectedRevision', 'machine', 'role', 'runsIn', 'useAsDefault']);
  assert.equal(sent[0].role, 'code-reviewer');
  const made = app.unitList.catalog.find(unit => unit.role === 'code-reviewer');
  assert.equal(made.roleName, null);
  await waitFor(() => root.querySelector(`[data-unit-id="${made.id}"]`), 'The new agent did not reach the Map.');
  // The canvas card names the role on its runtime line; the Details of the conversation say it in the Role line.
  const node = root.querySelector(`[data-unit-id="${made.id}"]`);
  // Board change (P5): the line under the name is the provider; the role and the model are in its title.
  assert.match(node.querySelector('.canvas-title').querySelector('small').getAttribute('title'), /^Code reviewer(,|$)/);
  assert.ok(root.querySelectorAll('p').some(node => node.textContent === 'Role: Code reviewer'));
});

test('the mounted Custom role is checked inline, sent with its name and description, and shown as that name everywhere', async (t) => {
  const { app, root, document, dialog, sent, group } = await openNewAgent(t);
  const description = 'Cuts the release.\nChecks the notes before every tag.';
  click(dialog.querySelector('[data-action="choose-custom"]'));
  const name = () => dialog.querySelector('[data-start-field="roleName"]'), area = () => dialog.querySelector('[data-start-field="roleDescription"]');
  assert.ok(name() && area());
  assert.equal(name().getAttribute('maxlength'), '60'); assert.equal(area().getAttribute('maxlength'), '4000');
  assert.equal(dialog.querySelector('[data-role-count]').textContent, '0 of 4000');
  // Nothing typed: both problems show under their fields, focus goes to the first and nothing is sent.
  click(dialog.querySelector('[data-action="create-agent"]'));
  assert.deepEqual(dialog.querySelectorAll('[data-role-error]').map(node => node.getAttribute('data-role-error')), ['roleName', 'roleDescription']);
  assert.equal(document.activeElement, name());
  assert.equal(name().getAttribute('aria-invalid'), 'true');
  assert.equal(sent.length, 0); assert.equal(app.startDialog?.dialog, dialog);
  // Editing a field clears only its own message.
  typeInput(name(), 'n'.repeat(60), 60, 60);
  assert.equal(dialog.querySelector('[data-role-error="roleName"]').textContent, '');
  assert.notEqual(dialog.querySelector('[data-role-error="roleDescription"]').textContent, '');
  typeInput(area(), description, 5, 5);
  assert.equal(dialog.querySelector('[data-role-error="roleDescription"]').textContent, '');
  assert.equal(dialog.querySelector('[data-role-count]').textContent, `${description.length} of 4000`);
  // The values survive switching to a preset and back.
  click(dialog.querySelector('[data-action="choose-qa"]'));
  assert.equal(dialog.querySelector('[data-custom-role]'), null);
  click(dialog.querySelector('[data-action="choose-custom"]'));
  assert.equal(name().value, 'n'.repeat(60)); assert.equal(area().value, description);
  // A name over the limit cannot be typed in a browser, but a pasted value is still checked before it is sent.
  typeInput(name(), 'n'.repeat(61), 61, 61);
  click(dialog.querySelector('[data-action="create-agent"]'));
  assert.equal(dialog.querySelector('[data-role-error="roleName"]').textContent, 'The name can have up to 60 characters.');
  assert.equal(sent.length, 0);
  typeInput(name(), '  Release captain ', 18, 18);
  await clickAndWait(dialog.querySelector('[data-action="create-agent"]'));
  await waitFor(() => !app.startDialog && sent.length === 1 && app.unitList.catalog.some(unit => unit.role === 'custom'), 'The custom agent was not created.');
  assert.deepEqual({ ...sent[0], runsIn: undefined, expectedRevision: undefined, machine: undefined },
    { role: 'custom', roleName: 'Release captain', roleDescription: description, useAsDefault: false, runsIn: undefined, expectedRevision: undefined, machine: undefined });
  assert.ok(sent[0].runsIn && sent[0].expectedRevision && sent[0].machine);
  const made = app.unitList.catalog.find(unit => unit.role === 'custom');
  assert.equal(made.roleName, 'Release captain'); assert.equal(made.roleDescription, description);
  await waitFor(() => app.store.indexes.groups.get(group.id).members.includes(made.id), 'The cluster did not take its new agent.');
  await waitFor(() => root.querySelector(`[data-unit-id="${made.id}"]`), 'The new agent did not reach the Map.');
  const node = root.querySelector(`[data-unit-id="${made.id}"]`);
  assert.match(node.querySelector('.canvas-title').querySelector('small').getAttribute('title'), /^Release captain(,|$)/);
  assert.ok(root.querySelectorAll('p').some(node => node.textContent === 'Role: Release captain'));
});

test('the canvas card names a custom or preset role on its runtime line and a role the app does not know stays a plain agent', async (t) => {
  const fixture = await createGuiFixture(withProject({ seed: async ({ tree }) => {
    const state = (unit, role, extra = []) => [`unit: ${unit}`, `unit-id: root:${unit}`, `role: ${role}`, ...extra, 'state: in', 'machine: DESKTOP',
      `runs-in: ${JSON.stringify({ client: 'cursor', model: 'fixture-model', effort: 'high', mode: null })}`, 'date: 2026-10-10 09:00', '', 'Ready.', ''].join('\n');
    await mkdir(join(tree.user, 'state'), { recursive: true });
    await writeFile(join(tree.user, 'state', 'captain.md'), state('captain', 'custom', ['role-name: Release captain', `role-description: ${JSON.stringify('Cuts the release.\nChecks the notes.')}`]));
    await writeFile(join(tree.user, 'state', 'tester.md'), state('tester', 'qa'));
    await writeFile(join(tree.user, 'state', 'plain.md'), state('plain', 'executor'));
  } }));
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some(unit => unit.id === 'root:captain'), 'The seeded units did not load.');
  const captain = desktop.app.unitList.catalog.find(unit => unit.id === 'root:captain');
  assert.equal(captain.role, 'custom'); assert.equal(captain.roleName, 'Release captain'); assert.equal(captain.roleDescription, 'Cuts the release.\nChecks the notes.');
  assert.equal(desktop.app.unitList.catalog.find(unit => unit.id === 'root:tester').roleName, null);
  await waitFor(() => desktop.root.querySelector('[data-unit-id="root:captain"]'), 'The canvas did not draw the custom role.');
  // The card's runtime line starts with the role: its name for Custom, the preset's name, and Executor for a plain agent.
  const runtime = id => desktop.root.querySelector(`[data-unit-id="${id}"]`).querySelector('.canvas-title').querySelector('small').getAttribute('title');
  assert.match(runtime('root:captain'), /^Release captain(,|$)/);
  assert.match(runtime('root:tester'), /^QA(,|$)/);
  assert.match(runtime('root:plain'), /^Executor(,|$)/);
  // The Spanish names come from the same table.
  desktop.app.language = 'es'; renderShell(desktop.app);
  assert.match(runtime('root:tester'), /^QA(,|$)/);
  assert.match(runtime('root:captain'), /^Release captain(,|$)/);
  // The inspector says it in the Role line, and a role the app does not know is a plain agent, never its id.
  const english = (key, values) => text('en', key, values);
  const line = unit => renderUnit(desktop.document, unit, english, 'en').querySelectorAll('p').find(node => node.textContent.startsWith('Role')).textContent;
  assert.equal(line(captain), 'Role: Release captain');
  assert.equal(line({ unit: 'a', role: 'custom', roleName: null }), 'Role: Custom');
  assert.equal(line({ unit: 'a', role: 'product-manager' }), 'Role: Product manager');
  assert.equal(line({ unit: 'a', role: 'wizard' }), 'Role: Agent');
  assert.equal(line({ unit: 'a', role: 'constructor' }), 'Role: Agent');
  assert.equal(line({ unit: 'a', role: 'agent' }), 'Role: Agent');
  assert.equal(line({ unit: 'a' }), 'Role: Unknown');
  assert.equal(renderUnit(desktop.document, { unit: 'a', role: 'wizard' }, (key, values) => text('es', key, values), 'es').querySelectorAll('p').find(node => node.textContent.startsWith('Rol')).textContent, 'Rol: Agente');
  // An agent led by the person names the person in the inspector's language.
  const leadLine = (language, leadId) => renderUnit(desktop.document, { unit: 'a', leadId }, (key, values) => text(language, key, values), language).querySelectorAll('p').find(node => node.textContent.startsWith(text(language, 'lead'))).textContent;
  assert.equal(leadLine('es', 'root:master'), `Líder: ${text('es', 'person')}`);
  assert.equal(leadLine('es', 'root:person'), `Líder: ${text('es', 'person')}`);
  assert.equal(leadLine('en', 'root:master'), 'Lead: You');
  assert.equal(leadLine('es', 'env:web:overlord-web'), 'Líder: Overlord web');
});

test("a task changed elsewhere updates the inspector's copy of it", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === "project:shop:executor-shop"), "The unit list did not load.");
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === executor.id && desktop.app.inspectorData.tasks?.some((task) => task.status === "open"), "The inspector did not list an open task.");
  const open = desktop.app.inspectorData.tasks.find((task) => task.status === "open");
  const path = `/tasks/${encodeURIComponent(open.id)}/status`;
  await request(desktop.app.api, "POST", path, { operation: createOperation({ method: "POST", path, body: { status: "review", expectedRevision: open.revision } }) });
  await waitFor(() => desktop.app.inspectorData.tasks.find((task) => task.id === open.id)?.status === "review", "The inspector kept the old task.");
});

test("an older waiting answer arriving last does not undo a newer one", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  const taskId = "project:shop:029";
  const review = (await request(desktop.app.api, "GET", "/waiting")).data.items.find((item) => item.taskId === taskId);
  await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === review.unitId), "The unit list did not load.");
  const reviewer = desktop.app.unitList.catalog.find((unit) => unit.id === review.unitId);
  desktop.app.activeHandlers.onActivate({ id: reviewer.id, kind: "unit", unit: reviewer }, "double");
  const waits = () => desktop.app.inspectorData?.waiting?.some((item) => item.taskId === taskId);
  await waitFor(() => desktop.app.inspectorData?.unitId === reviewer.id && waits(), "The inspector did not list the review as waiting.");
  // The answer to the first task change is held until the second one has been answered.
  const fetch = desktop.app.api.fetch;
  let held = false, answered = 0, release;
  const gate = new Promise((resolve) => { release = resolve; });
  desktop.app.api.fetch = async (url, options) => {
    const response = await fetch(url, options);
    if (String(url).includes("/waiting?unitId=")) { if (!held) { held = true; await gate; } else answered += 1; }
    return response;
  };
  const ready = (await request(desktop.app.api, "GET", `/tasks/${encodeURIComponent(taskId)}`)).data;
  const accepted = (await changeTaskStatus(desktop.app.api, ready.task ?? ready, "done")).data.task;
  await waitFor(() => held, "The first waiting request did not start.");
  const before = desktop.app.inspectorData.waiting;
  await undoTask(desktop.app.api, accepted);
  await waitFor(() => answered > 0 && desktop.app.inspectorData.waiting !== before && waits(), "The task back in review did not wait again.");
  release();
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(waits(), true, "the older answer arriving last does not remove it");
});

test("a full inspector load answered after a task change keeps the newer task and waiting items", async (t) => {
  const taskId = "project:shop:029";
  // The reviewer's inspector waits on the review; the executor's inspector lists the task itself.
  for (const side of ["reviewer", "executor"]) await t.test(side, async (t) => {
    const fixture = await createGuiFixture();
    t.after(() => fixture.close());
    const desktop = await bootApp(fixture.desktopUrl, 1440, []);
    t.after(() => dispose(desktop.app));
    const review = (await request(desktop.app.api, "GET", "/waiting")).data.items.find((item) => item.taskId === taskId);
    const unitId = side === "reviewer" ? review.unitId : "project:shop:executor-shop";
    await waitFor(() => desktop.app.unitList?.catalog?.some((unit) => unit.id === unitId), "The unit list did not load.");
    const unit = desktop.app.unitList.catalog.find((item) => item.id === unitId);
    const waits = () => desktop.app.inspectorData?.waiting?.some((item) => item.taskId === taskId);
    const status = () => desktop.app.inspectorData?.tasks?.find((task) => task.id === taskId)?.status;
    const current = () => side === "reviewer" ? waits() : status() === "review";
    desktop.app.activeHandlers.onActivate({ id: unit.id, kind: "unit", unit }, "double");
    await waitFor(() => desktop.app.inspectorData?.unitId === unit.id && current(), "The inspector did not show the task in review.");
    // The next full load is held until the task has changed and its own refresh has run.
    const fetch = desktop.app.api.fetch;
    let held = false, release;
    const gate = new Promise((resolve) => { release = resolve; });
    desktop.app.api.fetch = async (url, options) => {
      const response = await fetch(url, options);
      if (String(url).includes("/tasks?unitId=") && !held) { held = true; await gate; }
      return response;
    };
    const ticket = desktop.app.inspectorTicket;
    desktop.app.activeHandlers.onActivate({ id: unit.id, kind: "unit", unit }, "double");
    await waitFor(() => held && desktop.app.inspectorTicket > ticket, "The full load did not start.");
    const ready = (await request(desktop.app.api, "GET", `/tasks/${encodeURIComponent(taskId)}`)).data;
    await changeTaskStatus(desktop.app.api, ready.task ?? ready, "done");
    await waitFor(() => desktop.app.store.indexes.tasks.get(taskId)?.status === "done", "The task change did not arrive.");
    release();
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(current(), false, "the older full load does not bring back the task in review");
    if (side === "executor") assert.equal(status(), "done");
  });
});

test("a phone ask that cannot reach the computer says so and offers to ask again", async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const origin = new URL(fixture.phoneUrl).origin;
  const phone = await bootWithFetch(`${origin}/`, 390, async () => { throw new TypeError("fetch failed"); }); t.after(() => dispose(phone.app));
  await waitFor(() => phone.root.querySelector('[data-phone-pair-end="failed"]'), "The ask did not report the failure.");
  assert.ok(phone.root.querySelector('[data-action="phone-pair-again"]'));
  assert.equal(phone.app.api.token, null);
});

test("the older messages of a long conversation can be reached, not only loaded", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, "The chat list did not load.");
  const chat = desktop.app.chatList.catalog[0];
  const path = `/chats/${encodeURIComponent(chat.id)}/messages`;
  for (let index = 1; index <= 100; index += 1) {
    const body = `Line ${String(index).padStart(3, "0")}`;
    await request(api, "POST", path, { operation: createOperation({ method: "POST", path, body: { body, subject: "", replyTo: null, attachments: [], priority: "normal" } }) });
  }
  navigate(desktop.app, "chats");
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.app.thread?.chat?.id === chat.id && desktop.root.querySelector("[data-composer]"), "The chat did not open.");
  await waitFor(() => desktop.app.thread.messages.length >= 40 && desktop.root.querySelector(".bubble"), "The messages did not load.");
  const first = () => desktop.app.thread.messages.find((message) => message.body === "Line 001")?.id;
  const visible = () => [...desktop.root.querySelectorAll("[data-message]")].map((node) => node.getAttribute("data-message"));
  for (let attempt = 0; attempt < 12 && !visible().includes(first()); attempt += 1) {
    // Reaching the top of the conversation loads the earlier messages.
    const host = desktop.root.querySelector(".transcript");
    if (!host || !(desktop.app.thread.nextCursor || (desktop.app.thread.windowStart ?? 0) > 0)) break;
    host.scrollTop = 400;
    for (const handler of host.listeners.get("scroll") ?? []) handler();
    host.scrollTop = 0;
    for (const handler of host.listeners.get("scroll") ?? []) handler();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.ok(visible().includes(first()), "the first message of the conversation stays out of reach");
});

test("Waiting lists one row per conversation, its first ask with the count behind it", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.asks?.items?.length, "Waiting did not load.");
  chooseFromBarMenu(desktop, 'waiting');
  await waitFor(() => desktop.root.querySelector("[data-waiting-panel]")?.querySelector(".ask-waiting"), "The waiting list did not open.");
  // B21a: a conversation shows one ask at a time, so Waiting has one row for it however many wait behind.
  const sample = desktop.app.asks.items[0];
  const many = Array.from({ length: 100 }, (_, index) => ({ ...sample, id: `${sample.id}-${index}`, position: index + 1, count: 100, behind: index ? 0 : 99 }));
  desktop.app.asks = { ...desktop.app.asks, items: [...many, { ...sample, id: "other", unitId: "project:other:qa-other", position: 1, count: 1, behind: 0 }], total: 101 };
  renderShell(desktop.app);
  const surface = desktop.root.querySelector("[data-waiting-panel]");
  assert.equal(surface.querySelectorAll("[data-waiting-item]").length, 2, "one row per conversation");
  assert.equal(surface.querySelector(".ask-wb").textContent, "99 behind");
  assert.equal(surface.querySelector(".ask-ws").textContent, "101 asks in 2 conversations, oldest first");
});

test("an element's inline style is set through the object model, which the content policy allows", () => {
  const document = createTestDocument(1440).document;
  const node = element(document, "span", { class: "spinner", style: "width:15px;height:15px" });
  assert.equal(node.getAttribute("style"), null, "a style attribute would be blocked by style-src 'self'");
  assert.equal(node.style.cssText, "width:15px;height:15px");
});

test("a chat message shows its pictures as a carousel with its buttons, and the composer sends a picture and a link", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.chatList?.catalog?.length, "The chat list did not load.");
  const chat = desktop.app.chatList.catalog[0];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const assets = `/chats/${encodeURIComponent(chat.id)}/assets`;
  const upload = async () => (await request(api, "POST", assets, { operation: createOperation({ method: "POST", path: assets, body: { contentType: "image/png", bytesBase64: png.toString("base64") } }) })).data.id;
  const [first, second] = [await upload(), await upload()];
  const path = `/chats/${encodeURIComponent(chat.id)}/messages`;
  await request(api, "POST", path, { operation: createOperation({ method: "POST", path, body: { body: "The checkout screens", subject: "", replyTo: null, priority: "normal",
    attachments: [{ kind: "image", path: first, label: "Checkout" }, { kind: "image", path: second }, { kind: "link", path: "https://example.com/pr/1", label: "Pull request" }, { kind: "task", path: "project:shop:029" }] } }) });
  navigate(desktop.app, "chats");
  desktop.app.activeHandlers.onActivate({ id: chat.id, kind: "chat" }, "double");
  await waitFor(() => desktop.root.querySelector("[data-gallery-stage]")?.querySelector("img"), "The picture did not load.");
  const gallery = desktop.root.querySelector("[data-gallery]");
  assert.equal(gallery.getAttribute("data-gallery"), "2");
  const picture = gallery.querySelector("[data-gallery-stage]").querySelector("img");
  assert.match(picture.getAttribute("src"), /^blob:/);
  assert.equal(picture.getAttribute("alt"), "Checkout");
  assert.equal(gallery.querySelector("[data-gallery-strip]").querySelectorAll("[data-gallery-index]").length, 2);
  click(gallery.querySelector("[data-gallery-view='grid']"));
  assert.ok(desktop.root.querySelector("[data-gallery-grid]"), "the grid replaces the carousel");
  const link = desktop.root.querySelector("[data-chat-action='link']");
  assert.deepEqual([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel"), link.children.at(-1).textContent], ["https://example.com/pr/1", "_blank", "noopener noreferrer", "Pull request"]);
  assert.ok(desktop.root.querySelector("[data-chat-action='task']"));

  click(desktop.root.querySelector("[data-action='attach']"));
  await waitFor(() => desktop.document.querySelector("[data-attach-dialog]"), "The attach dialog did not open.");
  let dialog = desktop.document.querySelector("[data-attach-dialog]");
  dialog.querySelector("[data-attach-link]").value = "https://example.com/spec";
  click(dialog.querySelector("[data-action='attach-link']"));
  await waitFor(() => desktop.root.querySelector("[data-composer-parts='1']"), "The link did not join the composer.");
  click(desktop.root.querySelector("[data-action='attach']"));
  await waitFor(() => desktop.document.querySelector("[data-attach-dialog]"), "The attach dialog did not open again.");
  dialog = desktop.document.querySelector("[data-attach-dialog]");
  const input = dialog.querySelector("[data-attach-images]");
  input.files = [new File([png], "shot.png", { type: "image/png" })];
  for (const handler of input.listeners.get("change") ?? []) handler({});
  await waitFor(() => desktop.app.thread.parts?.length === 2 && desktop.app.thread.parts.every((part) => part.path), "The picture did not upload.");
  click(desktop.root.querySelector("[data-action='send']"));
  await waitFor(() => desktop.app.thread.messages.some((message) => !message.pending && message.attachments?.length === 2 && message.fromId === "root:master"), "The parts were not sent.");
  const sent = desktop.app.thread.messages.find((message) => !message.pending && message.attachments?.length === 2);
  assert.deepEqual(sent.attachments.map((part) => part.kind), ["link", "image"]);
  assert.equal(sent.body, "");
  assert.equal(desktop.root.querySelector("[data-composer-parts]"), null, "the composer is empty after sending");
  await waitFor(() => desktop.root.querySelectorAll("[data-gallery]").length === 2, "The sent picture did not show.");
});

async function startMenuDesktop(t) {
  let desktop, server;
  t.after(async () => {
    if (desktop?.app) dispose(desktop.app);
    if (server) await server.close();
  });
  const state = await makePlanFixture(t, { count: 2, task: false });
  state.context.ledger = openLedger({ store: state.store, paths: state.context.paths, now: state.context.now, machine: state.machine });
  state.context.projects = [];
  const credentials = createCredentialStore({ now: state.context.now });
  state.context.settingsOwner = createSettingsOwner({ ...state.context, probeAgents: async () => ({}) });
  server = await createHttpServer({ ...state.context, credentials }); state.context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const calls = [];
  desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, (input, init) => {
    calls.push({ method: init?.method ?? 'GET', path: new URL(String(input)).pathname, body: init?.body ? JSON.parse(init.body) : null });
    return fetch(input, init);
  }, { clock: state.context.now });
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.activeHandlers && desktop.app.mapState, 'The actual core tree did not load.');
  desktop.app.startDialog?.dialog.close();
  return { ...desktop, state, calls };
}

test('agents selected on the canvas are deleted in one background job, and Undo brings them back', async t => {
  const desktop = await startMenuDesktop(t), { root, app, document, state, calls } = desktop;
  const [first, second] = state.units;
  selectOnCanvas(desktop, [first, second]);
  assert.equal(root.querySelector('[data-selection-count]')?.getAttribute('data-selection-count'), '2');
  // Board change (P5, 7-2c): a pick on the Map is the bar over it (Message, Move, Delete), not a panel in the middle column.
  click(root.querySelector('[data-action="canvas-delete"]'));
  const dialog = document.querySelector('[data-delete-many]');
  assert.equal(dialog.getAttribute('data-delete-many'), '2');
  dialog.querySelector('.primary').listeners.get('click')[0]();
  // The dialog closes at once and both agents leave the screen; the job runs in Activity.
  await waitFor(() => !document.querySelector('[data-delete-many]'), 'The dialog did not close at once.');
  assert.equal(app.unitList.catalog.filter(unit => [first.id, second.id].includes(unit.id) && !unit.removed).length, 0);
  await waitFor(() => root.querySelector("[data-action='map-undo']"), 'The deletions did not finish.');
  assert.equal(calls.filter(call => call.method === 'DELETE' && call.path.includes('/units/')).length, 2);
  const job = app.queue.items.find(item => item.kind === 'delete');
  assert.equal(job.state, 'done'); assert.deepEqual(job.progress, { done: 2, total: 2 });
  // Activity, reached from the bar's menu, lists the job.
  chooseFromBarMenu(desktop, 'activity');
  assert.ok(root.querySelector('[data-queue-panel]').querySelector(`[data-queue-item="${job.id}"]`));
  root.querySelector('[data-action="close-queue"]').listeners.get('click')[0]();
  root.querySelector("[data-action='map-undo']").listeners.get('click')[0]();
  await waitFor(() => app.queue.items.some(item => item.kind === 'undo' && item.state === 'done'), 'Undo did not run in Activity.');
  await waitFor(() => [first.id, second.id].every(id => app.unitList.catalog.some(unit => unit.id === id && !unit.removed)), 'Undo did not bring the agents back.');
});

test('a canvas selection starts empty, the Map marks it, and the bar over the Map offers what fits what was selected', async t => {
  const desktop = await startMenuDesktop(t), { root, app, state } = desktop;
  const [first, second] = state.units;
  const panel = () => root.querySelector('[data-selection-count]');
  const actions = () => panel().querySelectorAll('[data-action]').map(node => node.getAttribute('data-action'));
  assert.equal(panel(), null, 'nothing is selected yet');
  // One card opens its conversation; it is not a selection.
  selectOnCanvas(desktop, [first]);
  assert.equal(panel(), null);
  assert.equal(app.store.selected.unitId, first.id);
  selectOnCanvas(desktop, [first, second]);
  // Board change (P5, 7-2c): the pick is the bar over the Map; the middle column keeps the open conversation and has no selection panel.
  assert.equal(panel().getAttribute('data-selection-count'), '2');
  assert.equal(root.querySelector(`[data-unit-id='${second.id}']`).getAttribute('aria-pressed'), 'true', 'the Map marks a selected agent');
  assert.equal(nodeText(panel().querySelector('span')), '2 selected');
  assert.deepEqual(actions(), ['canvas-message', 'canvas-move', 'canvas-delete'], 'agents can be messaged as a group, moved to a project and deleted');
  assert.equal(root.querySelector('.selection-inspector'), null, 'the middle column has no panel of the pick');
  assert.equal(root.querySelector('[data-action="message-all"]'), null);
  // The delete button asks once for everything selected.
  click(panel().querySelector('[data-action="canvas-delete"]'));
  assert.equal(app.root.ownerDocument.querySelector('[data-delete-many]').getAttribute('data-delete-many'), '2');
  app.root.ownerDocument.querySelector('[data-delete-many]').querySelector('button').listeners.get('click')[0]();
  app.mapState.selection.clear(); renderShell(app);
  assert.equal(panel(), null, 'the bar leaves with the selection');
  // Spanish.
  app.language = 'es'; app.store.viewer = { ...app.store.viewer, language: 'es' }; renderShell(app);
  selectOnCanvas(desktop, [first, second]);
  assert.equal(nodeText(panel().querySelector('span')), '2 seleccionados');
  assertVisibleCopy('es', [['selection bar', panel().textContent]]);
});

test('agents selected together on the canvas are moved to one cluster in one job, and messaged as a group', async t => {
  const desktop = await startMenuDesktop(t), { root, app, document, state } = desktop;
  const [first, second] = state.units, machine = app.store.settings?.service?.machine ?? app.store.view?.mind?.machine;
  const other = (await fetch(`${app.api.location.origin}/api/v1/clusters`, { method: 'POST', headers: { authorization: `Bearer ${app.api.token}`, 'content-type': 'application/json', origin: app.api.location.origin, 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ title: 'Elsewhere', parentId: null, link: { kind: 'none' }, machine, confirmed: true }) }).then(response => response.json())).data;
  await waitFor(() => app.store.indexes.groups.get(other.id), 'The second cluster did not load.');
  selectOnCanvas(desktop, [first, second]);
  click(root.querySelector('[data-selection-count]').querySelector('[data-action="canvas-move"]'));
  const form = document.querySelector('[data-form="move-agent"]');
  assert.equal(form.querySelector('h2').textContent, 'Move 2 agents');
  const choices = form.querySelector('select').children.map(option => option.value);
  assert.ok(choices.includes(other.id) && !choices.includes(state.cluster.id), 'the cluster that holds all of them is not offered');
  form.querySelector('select').value = other.id;
  await clickAndWait(form.querySelector('[data-action="confirm-form"]'));
  await waitFor(() => app.queue.items.some(item => item.kind === 'move' && item.state === 'done'), 'The move did not finish.');
  assert.equal(app.queue.items.filter(item => item.kind === 'move').length, 1, 'one job for all of them');
  assert.equal(app.queue.items.find(item => item.kind === 'move').label, 'Move 2 agents to Elsewhere');
  await waitFor(() => [first.id, second.id].every(id => app.store.indexes.groups.get(other.id)?.members.includes(id) && !app.store.indexes.groups.get(state.cluster.id)?.members.includes(id)), 'The cluster members did not change.');
  // Messaging them as a group clears the selection and opens one chat with both.
  app.mapState.selection.clear(); selectOnCanvas(desktop, [first, second]);
  click(root.querySelector('[data-selection-count]').querySelector('[data-action="canvas-message"]'));
  await waitFor(() => app.thread?.chat?.members?.includes(first.id) && app.thread.chat.members.includes(second.id), 'The group chat did not open.');
  assert.equal(app.mapState.selection.size, 0);
  assert.equal(root.querySelector('[data-selection-count]'), null);
});

test('the Map follows its stage while it shows the fitted view, and a stage too small to fit leaves the view as it is', async t => {
  const fixture = await createGuiFixture(withProject()); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  const { app, root, document } = desktop, observers = [];
  desktop.view.ResizeObserver = class { constructor(callback) { this.callback = callback; observers.push(this); } observe(host) { this.host = host; } disconnect() { this.disconnected = true; } };
  renderShell(app);
  const observer = observers.at(-1), host = observer.host, map = app.mapState;
  assert.equal(host, root.querySelector('.map'));
  assert.equal(map.autoFit, true, 'the first fit follows the stage');
  const stage = { left: 0, top: 0, width: 1000, height: 640 };
  host.getBoundingClientRect = () => stage;
  observer.callback();
  assert.deepEqual(map.view, clusterCamera(graphBounds(map), stage, 48, 1.15), 'a new size fits the graph again');
  const fitted = map.view;
  observer.callback();
  assert.equal(map.view, fitted, 'the same size fits nothing again');
  host.getBoundingClientRect = () => ({ ...stage, width: 80, height: 80 });
  observer.callback();
  assert.equal(map.view, fitted, 'a stage under 96 px is left alone');
  // The Fit item of the Map menu does not throw on a stage that small either.
  map.onContextMenu({ kind: 'map', x: 5, y: 5 });
  [...document.querySelector('[data-context-menu]').children].find(child => child.getAttribute('data-action') === 'context-fit').listeners.get('click')[0]();
  assert.equal(map.view, fitted);
  // Once the person zooms, the Map stays where it is.
  host.getBoundingClientRect = () => stage;
  wheelZoom(map, { clientX: 100, clientY: 100, deltaY: -1, preventDefault() {} }, stage);
  const zoomed = map.view;
  host.getBoundingClientRect = () => ({ ...stage, width: 1200 });
  observer.callback();
  assert.equal(map.view, zoomed);
  // A new drawing has a new stage: the old observer is let go and the new one watches it. A stage that starts at another size than the
  // one it replaces is fitted to, while the view is the fitted one.
  map.autoFit = true;
  renderShell(app);
  const next = observers.at(-1);
  assert.equal(observer.disconnected, true);
  assert.equal(next.host, root.querySelector('.map'));
  assert.notEqual(next, observer);
  next.callback();
  assert.deepEqual(map.view, clusterCamera(graphBounds(map), next.host.getBoundingClientRect(), 48, 1.15));
  const settled = map.view;
  next.callback();
  assert.equal(map.view, settled, 'the same stage is not fitted twice');
  // Leaving the Map lets go of the observer too.
  dispose(app);
  assert.equal(next.disconnected, true);
});

test('Genesis and Incubator are conversation rows: a unit that exists opens its chat, one that does not offers to be set up, and the Map has no Services pills', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  const { app, root } = desktop;
  assert.equal(root.querySelector('.map-services'), null);
  assert.equal(root.querySelector("[data-action='map-services']"), null);
  assert.equal(app.mapState.onServices, undefined);
  const rowOf = id => app.activeRows.find(row => row.id === id);
  assert.ok(rowOf('root:incubator') && rowOf('root:genesis'), 'a service that exists is an ordinary conversation row');
  assert.equal(app.activeRows.some(row => row.kind === 'service'), false);
  app.activeHandlers.onActivate(rowOf('root:incubator'), 'double');
  await waitFor(() => app.inspectorData?.unitId === 'root:incubator' && app.store.selected.unitId === 'root:incubator', 'The Incubator did not open.');
  assert.equal(app.thread?.chat?.members?.includes('root:incubator') ?? true, true);
  // A service nobody set up shows its name and a muted line, at the end of the list.
  for (const shown of [app.unitList.catalog.find(unit => unit.id === 'root:genesis'), app.store.indexes.units.get('root:genesis')]) if (shown) shown.removed = true;
  renderShell(app);
  assert.equal(app.activeRows.at(-1).id, 'service:genesis', 'the offer comes after the existing rows');
  assert.ok(rowOf('root:incubator'));
  const row = root.querySelector("[data-service-row='genesis']");
  assert.ok(row);
  assert.equal(row.querySelector('.o-rn').textContent, 'Genesis');
  assert.equal(row.querySelector('.o-rp').textContent, 'Not set up');
  assert.equal(row.getAttribute('aria-disabled'), null);
  app.language = 'es'; renderShell(app);
  assert.equal(root.querySelector("[data-service-row='genesis']").querySelector('.o-rp').textContent, 'Sin configurar');
});

test('New conversation opens the chat with the setup of its first session: the first repository is chosen, the others and none are offered', async t => {
  const desktop = await startMenuDesktop(t), { app, root, document, state } = desktop, machine = app.store.settings?.service?.machine ?? app.store.view?.mind?.machine;
  const other = (await fetch(`${app.api.location.origin}/api/v1/clusters`, { method: 'POST', headers: { authorization: `Bearer ${app.api.token}`, 'content-type': 'application/json', origin: app.api.location.origin, 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ title: 'Elsewhere', parentId: null, link: { kind: 'none' }, machine, confirmed: true }) }).then(response => response.json())).data;
  await waitFor(() => app.store.indexes.groups.get(other.id), 'The second cluster did not load.');
  const repository = app.store.indexes.groups.get(state.cluster.id);
  app.store.indexes.groups.set(repository.id, { ...repository, link: { kind: 'repository', projectId: 'shop' } });
  click(root.querySelector("[data-action='new-conversation']"));
  await waitFor(() => document.querySelector('[data-draft-conversation]') && app.sessionUi?.setups.get('draft')?.lists?.presets.length, 'New conversation did not open its setup in the chat.');
  const model = app.sessionUi.setups.get('draft');
  assert.equal(document.querySelectorAll('[data-start-dialog]').length, 0, 'no window opens');
  assert.equal(document.querySelector("[data-conversation-header='draft']").querySelector('h2').textContent, 'New conversation');
  // Before the Overseer exists its row keeps the selection; the new conversation's row is listed after it.
  assert.ok(root.querySelector("[data-conversation='draft:new']"));
  if (!root.querySelector("[data-conversation='onboarding:overseer']")) assert.equal(root.querySelector("[data-conversation='draft:new']").getAttribute('aria-selected'), 'true');
  assert.deepEqual(model.lists.places.map(item => item.id), [repository.id, 'none'], 'a repository is offered, a cluster with none is not');
  assert.equal(model.worksId, repository.id, 'the first repository is chosen');
  // Board change (P3, 4-01e): the card has Role, Provider, Model and Effort as selects and a Folders box; Works in is gone.
  assert.deepEqual(['role', 'provider', 'model', 'effort'].map(field => Boolean(document.querySelector(`[data-setup-field='${field}']`))), [true, true, true, true]);
  assert.ok(document.querySelector("[data-setup-row='folders']"));
  assert.equal(document.querySelector("[data-setup-field='works']"), null);
  assert.equal(model.lists.presets.some(item => item.id === 'custom'), false, 'a role of one\'s own is Blank with its instructions');
  const another = root.querySelectorAll('[data-conversation]').find(node => !/^(draft:|onboarding:|service:)/.test(node.getAttribute('data-conversation')));
  if (another) { click(another); assert.equal(document.querySelector('[data-draft-conversation]'), null, 'another conversation closes the new one'); }
});

test('New conversation with no repository makes a root agent and its direct chat in one request, starts its first session and selects that chat', async t => {
  const desktop = await startCoreDesktop(t), { app, root, document } = desktop;
  app.startDialog?.dialog.close();
  assert.equal(app.store.indexes.groups.size, 0, 'there is no cluster');
  click(root.querySelector("[data-action='new-conversation']"));
  await waitFor(() => app.sessionUi?.setups.get('draft')?.lists?.presets.length && document.querySelector("[data-first-message='draft']"), 'New conversation did not open its setup.');
  assert.equal(app.sessionUi.setups.get('draft').worksId, 'none');
  // Board change (P3, 4-01e): the card has no Start; the first message starts the session.
  assert.equal(document.querySelector("[data-action='start-session']"), null);
  typeInput(document.querySelector("[data-first-message='draft']"), 'Start here', 0, 0);
  const posts = []; const send = app.api.fetch; app.api.fetch = (input, init) => { if (init?.method === 'POST') posts.push(new URL(String(input)).pathname); return send(input, init); };
  click(document.querySelector("[data-action='send-first']"));
  click(document.querySelector("[data-action='send-first']"));
  await waitFor(() => app.thread?.chat && app.unitList.catalog.some(unit => /^root:executor-[0-9a-f]{32}$/.test(unit.id)), 'The conversation was not created.');
  const unit = app.unitList.catalog.find(item => /^root:executor-[0-9a-f]{32}$/.test(item.id));
  await waitFor(() => !app.draftConversation && app.store.selected.unitId === unit.id, 'The new conversation was not selected.');
  assert.equal(app.thread.chat.kind, 'direct'); assert.deepEqual([...app.thread.chat.members].sort(), ['root:master', unit.id].sort());
  assert.equal(app.store.selected.chatId, app.thread.chat.id);
  assert.equal(posts.filter(path => path.endsWith('/conversations')).length, 1, 'a double click sends one request');
  // Board change (P3, 4-01e): the first message starts the session by itself, so it is a message that goes out, not a session request.
  await waitFor(() => posts.some(path => path.endsWith('/messages')), 'The first message was not sent.');
  const stored = (await request(app.api, 'GET', '/units/:unitId', { params: { unitId: unit.id } })).data;
  assert.equal(stored.role, 'executor'); assert.equal(stored.clusterId ?? null, null, 'it belongs to no cluster'); assert.equal(stored.runsIn.client, 'codex');
});

test('New conversation: the card has no instructions box, and the first message sends the chosen role with the request', async t => {
  const desktop = await startCoreDesktop(t), { app, root, document } = desktop;
  app.startDialog?.dialog.close();
  click(root.querySelector("[data-action='new-conversation']"));
  await waitFor(() => app.sessionUi?.setups.get('draft')?.lists?.presets.length && document.querySelector("[data-first-message='draft']"), 'New conversation did not open its setup.');
  const model = app.sessionUi.setups.get('draft');
  // Board change (P3, 4-01e): there is no Instructions box; the role's own instructions go with the request.
  assert.equal(document.querySelector('[data-setup-instructions]'), null);
  const bodies = []; const send = app.api.fetch; app.api.fetch = (input, init) => { if (init?.method === 'POST' && String(input).endsWith('/conversations')) bodies.push(JSON.parse(init.body)); return send(input, init); };
  typeInput(document.querySelector("[data-first-message='draft']"), 'Cut the release and write its notes.', 36, 36);
  click(document.querySelector("[data-action='send-first']"));
  await waitFor(() => bodies.length && app.unitList.catalog.some(unit => /^root:/.test(unit.id) && unit.role !== 'overseer' && unit.role !== 'master'), 'The agent was not created.');
  assert.equal(bodies[0].templateId, model.presetId);
});

test('a service that is not set up opens the new agent form with its role chosen from its conversation row, and creates a root unit of that role', async t => {
  const desktop = await startCoreDesktop(t), { app, root, document } = desktop;
  click(document.querySelector("[data-action='cancel-agent']"));
  await waitFor(() => app.unitList?.status && root.querySelector("[data-service-row='incubator']"), 'The services did not show.');
  assert.deepEqual(app.activeRows.slice(-2).map(row => row.id), ['service:incubator', 'service:genesis']);
  click(root.querySelector("[data-service-row='incubator']"));
  await waitFor(() => document.querySelector("[data-start-dialog='agent']"), 'The form did not open.');
  const dialog = document.querySelector("[data-start-dialog='agent']");
  assert.equal(dialog.querySelector('h2').textContent, 'Set up Incubator');
  assert.equal(dialog.querySelectorAll('button').filter(node => node.getAttribute('data-action')?.startsWith('choose-')).length, 0, 'the role is not asked: it is the row\'s');
  assert.ok(dialog.querySelector("[data-action='open-runs-picker']"));
  click(dialog.querySelector("[data-action='create-agent']"));
  await waitFor(() => app.unitList.catalog.some(unit => unit.id === 'root:incubator'), 'The Incubator was not created.');
  await waitFor(() => !document.querySelector("[data-start-dialog='agent']"), 'The runtime choice did not finish saving.');
  const unit = (await request(app.api, 'GET', '/units/:unitId', { params: { unitId: 'root:incubator' } })).data;
  assert.equal(unit.role, 'incubator');
  assert.equal(unit.runsIn.client, 'codex', 'where it runs is set right after it is created');
  assert.equal(unit.clusterId ?? null, null, 'it belongs to no cluster');
  await waitFor(() => !root.querySelector("[data-service-row='incubator']") && app.activeRows.some(row => row.id === 'root:incubator'), 'The row did not become the unit.');
  assert.equal(root.querySelector("[data-service-row='genesis']") != null, true);
});

test('a selected cluster keeps its whole name and shows its branch in its summary and in its Details', async t => {
  const { root, app, state } = await startMenuDesktop(t);
  const group = app.store.indexes.groups.get(state.cluster.id);
  const cluster = { ...group, title: 'E pet', link: { ...group.link, kind: 'repository' } };
  app.store.indexes.groups.set(cluster.id, cluster);
  app.clusterGit ??= new Map(); app.clusterGit.set(cluster.id, { revision: cluster.revision, git: { branch: 'checkpoint/scout-2026-10-12' } });
  renderShell(app);
  // A cluster is a conversation of the list: its chat row opens it.
  click(root.querySelector(`[data-conversation="chat:${cluster.chatId ?? cluster.id}"]`));
  await waitFor(() => root.querySelector(`[data-room-header="${cluster.id}"]`) && app.clusterFacts?.id === cluster.id && !app.clusterFacts.loading, 'The cluster did not open.');
  // Board change (P13 follow-up): the name is the group header's; the branch is on the Members tab, in the summary and in the facts.
  assert.equal(root.querySelector(`[data-room-header="${cluster.id}"]`).querySelector('h2').textContent, 'E pet');
  click(root.querySelector("[data-action='room-members']"));
  assert.match(root.querySelector('[data-cluster-summary]').textContent, /checkpoint\/scout-2026-10-12/);
  assert.ok(root.querySelector('[data-cluster-details]').querySelectorAll('.fact').some(node => node.querySelector('code')?.textContent === 'checkpoint/scout-2026-10-12'), 'the Details tab has the branch fact');
});

test('a cluster with a cluster inside it is deleted with it, the inner one first', async t => {
  const { app, document, state, calls } = await startMenuDesktop(t);
  const parent = state.cluster;
  const machine = app.store.settings?.service?.machine ?? app.store.view?.mind?.machine;
  const inner = (await fetch(`${app.api.location.origin}/api/v1/clusters`, { method: 'POST', headers: { authorization: `Bearer ${app.api.token}`, 'content-type': 'application/json', origin: app.api.location.origin, 'idempotency-key': crypto.randomUUID() },
    body: JSON.stringify({ title: 'Inner', parentId: parent.id, link: { kind: 'none' }, machine, confirmed: true }) }).then(response => response.json())).data;
  await waitFor(() => app.store.indexes.groups.get(inner.id), 'The inner cluster did not load.');
  app.mapState.onContextMenu({ kind: 'cluster', id: parent.id, x: 10, y: 10 });
  [...document.querySelector('[data-context-menu]').children].find(child => child.getAttribute('data-action') === 'context-delete').listeners.get('click')[0]();
  const dialog = [...document.querySelectorAll('.dialog')].at(-1);
  // Board change (P8): the word is project, and Delete is the primary button, not the danger one: a deleted project can be restored.
  assert.match(dialog.querySelector('p').textContent, /also deletes the project inside it/);
  assert.ok(!/danger/.test(dialog.querySelector('.primary').className), "Delete of a project is the board's primary button");
  dialog.querySelector('.primary').listeners.get('click')[0]();
  await waitFor(() => app.queue.items.some(item => item.kind === 'delete' && item.state === 'done'), 'The tree deletion did not finish.');
  const deletes = calls.filter(call => call.method === 'DELETE' && call.path.startsWith('/api/v1/clusters/')).map(call => call.path.split('/').at(-1));
  assert.deepEqual(deletes, [inner.id, parent.id]);
});

test('the right-click menu of an agent and of a cluster lists only what the state allows, on the Map, and every entry opens its action', async t => {
  const { root, app, document, state, calls } = await startMenuDesktop(t);
  const menu = () => document.querySelector('[data-context-menu]');
  const actions = () => [...menu().children].filter(item => item.getAttribute('data-action')).map(item => item.getAttribute('data-action').replace('context-', ''));
  const choose = async id => { const item = [...menu().children].find(child => child.getAttribute('data-action') === `context-${id}`); item.listeners.get('click')[0](); await delay(0); };
  const member = state.units[1], clusterId = state.cluster.id;
  const openMenu = target => { app.mapState.onContextMenu({ ...target, x: 30, y: 40 }); return actions(); };

  assert.deepEqual(openMenu({ kind: 'unit', id: member.id }), ['open', 'start', 'rename', 'connect', 'new-report', 'details', 'take-out', 'delete'], 'with one cluster there is nowhere to move an agent to');
  // Board change (P8): every menu has the canvas menu's look; no entry opens filled, so none is the primary one.
  assert.equal(menu().getAttribute('data-canvas-menu'), 'true');
  assert.ok(!menu().children.some(child => child.className.includes('is-primary')), 'no entry opens filled');
  assert.equal(menu().getAttribute('aria-label'), `Actions for ${displayName(member.unit)}`);
  assert.match(menu().style.left, /px$/, 'the menu is placed');
  app.store.indexes.groups.set('other', { id: 'other', title: 'Elsewhere', parentId: null, members: [], link: { kind: 'none' }, revision: 'x', chatId: 'chat-other' });
  assert.ok(openMenu({ kind: 'unit', id: member.id }).includes('move'), 'a second cluster makes Move to cluster possible');
  await choose('move');
  await waitFor(() => document.querySelector('[data-form="move-agent"]'), 'Move to cluster did not open.');
  assert.equal(document.querySelector('[data-form="move-agent"]').querySelector('select').value, 'other');
  document.querySelector('[data-form="move-agent"]').querySelector('[data-action="cancel-form"]').listeners.get('click')[0]();
  app.store.indexes.groups.delete('other');

  // Rename, Details, Connect and Start open the same places the inspector opens.
  openMenu({ kind: 'unit', id: member.id }); await choose('rename');
  assert.equal(app.aliasEdit?.id, member.id);
  app.aliasEdit = null;
  openMenu({ kind: 'unit', id: member.id }); await choose('details');
  assert.equal(app.store.selected.unitId, member.id);
  await waitFor(() => document.querySelector(`[data-disclosure="agent-controls:${member.id}"]`)?.getAttribute('open') !== null, 'Details did not open.');
  openMenu({ kind: 'unit', id: member.id }); await choose('connect');
  await waitFor(() => document.querySelector('[data-form="selection-lead"]'), 'Connect to did not ask for a lead.');
  document.querySelector('[data-form="selection-lead"]').querySelector('[data-action="cancel-form"]').listeners.get('click')[0]();
  openMenu({ kind: 'unit', id: member.id }); await choose('start');
  await waitFor(() => document.querySelector('[data-form="session"]'), 'Start did not open the session form.');
  document.querySelector('[data-form="session"]').querySelector('[data-action="cancel-form"]').listeners.get('click')[0]();

  // Remove takes the agent out of its cluster and nothing else.
  openMenu({ kind: 'unit', id: member.id }); await choose('take-out');
  await waitFor(() => document.querySelector('.dialog'), 'Remove did not ask for confirmation.');
  // Board change (P5): the word is Take out.
  assert.match(document.querySelector('.dialog').querySelector('h2').textContent, /Take .* out of Planning\?/);
  await clickAndWait(document.querySelector('.dialog').querySelector('.primary'));
  await waitFor(() => calls.some(call => call.method === 'PATCH' && call.path === `/api/v1/groups/${clusterId}`), 'Remove did not reach the service.');
  const patched = calls.find(call => call.method === 'PATCH' && call.path === `/api/v1/groups/${clusterId}`);
  assert.deepEqual(patched.body.members, state.units.filter(unit => unit.id !== member.id).map(unit => unit.id));

  // A project: rename in place, add an agent, fold on the Map and delete (board 6-03a; its name opens its panel, so there is no Open).
  assert.deepEqual(openMenu({ kind: 'cluster', id: clusterId }), ['rename', 'add-agent', 'collapse', 'delete']);
  await choose('collapse');
  await waitFor(() => !app.mapState.inFlight && !app.mapState.refreshing && app.mapState.pendingGroups.size === 0, 'The collapsed Map cluster did not finish saving.');
  assert.equal(app.mapState.saved.groups[`cluster:${clusterId}`].collapsed, true);
  assert.equal(openMenu({ kind: 'cluster', id: clusterId }).includes('collapse'), true);
  assert.equal(nodeText([...menu().children].find(child => child.getAttribute('data-action') === 'context-collapse')), 'Unfold');
  await choose('collapse');
  await waitFor(() => !app.mapState.inFlight && !app.mapState.refreshing && app.mapState.pendingGroups.size === 0, 'The expanded Map cluster did not finish saving.');
  assert.equal(app.mapState.saved.groups[`cluster:${clusterId}`].collapsed, false);
  // Board change (P1, 6-03b): the project is renamed where its name stands, by an input over the name; Enter saves.
  openMenu({ kind: 'cluster', id: clusterId }); await choose('rename');
  await waitFor(() => root.querySelector('[data-project-rename]'), 'Rename did not open in place.');
  const field = root.querySelector('[data-project-rename]');
  assert.equal(field.value, 'Planning');
  typeInput(field, 'Shipping', 8, 8);
  for (const handler of field.listeners.get('keydown') ?? []) handler({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  await waitFor(() => calls.some(call => call.method === 'PATCH' && call.body?.title === 'Shipping'), 'Rename did not reach the service.');
  // Board change (P1, 6-04): Add agent is the project's panel in the middle column, not a window.
  openMenu({ kind: 'cluster', id: clusterId }); await choose('add-agent');
  await waitFor(() => app.addAgent?.clusterId === clusterId && root.querySelector('[data-add-agent-panel]'), 'Add agent did not open its panel.');
  assert.equal(app.startDialog ?? null, null, 'no window opens');
  assert.deepEqual(root.querySelectorAll('.session-tab').map(node => node.textContent), ['New', 'Existing']);
  app.addAgent = null; renderShell(app);

  // The empty Map has its own menu, and a connection dropped on empty space offers a new agent that reports to its source.
  const mapItems = openMenu({ kind: 'map', groupId: null });
  assert.ok(['new-agent', 'new-cluster', 'fit'].every(id => mapItems.includes(id)), mapItems.join());
  assert.equal(menu().getAttribute('aria-label'), 'Map actions');
  await choose('fit');
  app.mapState.onConnectDrop({ source: member.id, x: 50, y: 60, groupId: null });
  assert.deepEqual(actions(), ['new-overlord', 'new-executor', 'new-custom']);
  assert.match(menu().querySelector('[data-context-title]').textContent, /reporting to/);
  await choose('new-overlord');
  await waitFor(() => app.startDialog, 'New Overlord did not open its form.');
  assert.equal(app.startDialog.model.role, 'overlord');
  assert.equal(app.startDialog.model.leadId, member.id);
  assert.ok(app.startDialog.dialog.querySelector('[data-start-lead]'), 'the form names the lead');
  app.startDialog.dialog.close();
  // Delete archives the agent, which Undo brings back, so it acts at once without a modal (B21c), as the inspector does.
  openMenu({ kind: 'unit', id: member.id }); await choose('delete');
  assert.equal(document.querySelector('[data-remove-unit], dialog[open]'), null, 'Delete asks nothing first');
  await waitFor(() => calls.some(call => call.method === 'DELETE' && call.path.includes('/units/')), 'Delete did not reach the service.');
  openMenu({ kind: 'cluster', id: clusterId }); await choose('delete');
  await waitFor(() => [...document.querySelectorAll('.dialog')].some(dialog => /^Delete .*\?$/.test(dialog.querySelector('h2')?.textContent ?? '')), 'Delete did not ask for confirmation.');
});

// Board 6-02a and package P8: every menu the app opens has the canvas menu's look: the board's marks, 4 px in and between the entries, entries
// 36 px high (final-map.css, data-canvas-menu), no entry filled; opened with the pointer the menu holds the focus itself, with the keyboard the
// first entry does.
test('every menu the app opens has the canvas menu look: the board marks, no entry filled, the focus by how it was opened', async t => {
  const { root, app, document, state } = await startMenuDesktop(t);
  const EDIT = 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', TRASH = 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', COLLAPSE = 'M6 15l6-6 6 6';
  const menu = () => document.querySelector('[data-context-menu]');
  const items = () => [...menu().children].filter(child => child.getAttribute('data-action'));
  const id = item => item.getAttribute('data-action').replace('context-', '');
  const mark = name => items().find(item => id(item) === name)?.querySelector('path')?.getAttribute('d');
  const looks = where => {
    assert.equal(menu().getAttribute('data-canvas-menu'), 'true', `${where}: the canvas menu look`);
    assert.ok(!items().some(item => item.className.includes('is-primary')), `${where}: no entry is filled`);
  };
  const clusterId = state.cluster.id, member = state.units[1];

  // The project menu, opened with the pointer: the board's marks, and the menu itself holds the focus.
  app.mapState.onContextMenu({ kind: 'cluster', id: clusterId, x: 30, y: 40, pointer: true });
  looks('project menu');
  assert.deepEqual(items().map(id), ['rename', 'add-agent', 'collapse', 'delete']);
  assert.deepEqual([mark('rename'), mark('collapse'), mark('delete')], [EDIT, COLLAPSE, TRASH]);
  assert.equal(menu().getAttribute('tabindex'), '-1');
  assert.equal(document.activeElement, menu(), 'opened with the pointer, the menu holds the focus');
  // The same menu opened from the keyboard: the first entry has the focus, as before.
  app.mapState.onContextMenu({ kind: 'cluster', id: clusterId, x: 30, y: 40, pointer: false });
  looks('project menu from the keyboard');
  assert.equal(menu().getAttribute('tabindex'), null);
  assert.equal(document.activeElement, items()[0], 'opened with the keyboard, the first entry has the focus');

  // The card menu (an agent), the menu of the Map's empty space and the one a dropped connection opens.
  app.mapState.onContextMenu({ kind: 'unit', id: member.id, x: 30, y: 40, pointer: true });
  looks('card menu');
  assert.equal(document.activeElement, menu());
  app.mapState.onContextMenu({ kind: 'map', groupId: null, x: 30, y: 40, pointer: true });
  looks('map menu');
  app.mapState.onConnectDrop({ source: member.id, x: 50, y: 60, groupId: null });
  looks('drop menu');

  // The bar's menu follows the last input the window saw.
  app.inputMode = 'pointer';
  click(root.querySelector('[data-action="bar-more"]'));
  looks('bar menu');
  assert.equal(document.activeElement, menu(), 'a pointer press before it: the menu holds the focus');
  app.inputMode = 'keyboard';
  click(root.querySelector('[data-action="bar-more"]'));
  looks('bar menu from the keyboard');
  assert.equal(document.activeElement, items()[0]);
});

test('the conversation list says it is loading only while it has no rows to show, and says it once', async t => {
  const { app, root } = await startMenuDesktop(t);
  app.unitList.status = 'loading';
  renderShell(app);
  assert.ok(app.activeRows.length > 0);
  assert.equal(root.querySelector("[data-empty='conversations']"), null, 'rows are drawn, so a reload behind them says nothing');
  app.unitList.catalog = []; app.unitList.items = [];
  if (app.chatList) { app.chatList.catalog = []; app.chatList.items = []; }
  app.store.indexes.units.clear(); app.store.indexes.groups.clear(); app.store.indexes.chats.clear();
  renderShell(app);
  assert.equal(app.activeRows.length, 0);
  assert.equal(root.querySelectorAll("[data-empty='conversations']").length, 1);
  assert.equal(root.querySelector("[data-empty='conversations']").textContent, text('en', 'loadingList'));
});

test('a redraw waits while the person scrolls, once, and happens when the scrolling stops', async t => {
  const { app, root } = await startMenuDesktop(t);
  const before = root.querySelector('[data-conversation-list]');
  for (const handler of root.listeners.get('wheel')) handler({ type: 'wheel' });
  renderShell(app); renderShell(app);
  assert.equal(root.querySelector('[data-conversation-list]'), before, 'the list is not replaced under a scroll');
  assert.ok(app.scrollRedraw, 'one redraw waits');
  await waitFor(() => root.querySelector('[data-conversation-list]') !== before, 'The redraw did not happen once the scrolling stopped.');
  assert.equal(app.scrollRedraw, null);
});

test('a button that starts an action shows a loader while it runs, again after a redraw, and is released when it ends', async () => {
  const { document, root } = createTestDocument(1440);
  let finish;
  const work = new Promise(resolve => { finish = resolve; });
  const button = element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'load-demo', text: 'Load', onclick: () => work });
  root.append(button);
  click(button);
  assert.equal(button.getAttribute('data-busy'), 'true');
  assert.equal(button.getAttribute('aria-busy'), 'true');
  assert.equal(button.disabled, true);
  // The shell draws again: the new button for the same action shows the same loader.
  const twin = element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'load-demo', text: 'Load', onclick: () => work });
  root.replaceChildren(twin);
  restoreRunning(root);
  assert.equal(twin.getAttribute('data-busy'), 'true');
  assert.equal(twin.disabled, true);
  finish();
  await delay(0);
  assert.equal(button.getAttribute('data-busy'), null);
  assert.equal(button.disabled, false);
  // A button that was disabled before stays disabled afterwards.
  const off = element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'off-demo', text: 'Off', onclick: () => Promise.resolve() });
  off.disabled = true;
  click(off);
  await delay(0);
  assert.equal(off.disabled, true);
});

test('the same failure is one notice with one Retry, the sentence reads whole and slow requests are one notice', async t => {
  const desktop = await openedDesktop(t);
  desktop.app.mode = 'map';
  desktop.app.language = 'es';
  const timeout = new ApiError(0, 'timeout', 'The request timed out.');
  desktop.app.activity = new Map([
    ['chat-load:a', { key: 'chat-load:a', phase: 'error', scope: 'unit', action: 'Cargando la conversación.', label: 'Cargando la conversación.', error: timeout, retry: () => Promise.resolve() }],
    ['inspector:b', { key: 'inspector:b', phase: 'error', scope: 'unit', action: 'Cargando overseer.', label: 'Cargando overseer.', error: timeout, retry: () => Promise.resolve() }],
    ['older:c', { key: 'older:c', phase: 'pending', scope: 'unit', label: 'Mensajes anteriores', elapsed: 3 }],
    ['older:d', { key: 'older:d', phase: 'pending', scope: 'unit', label: 'Mensajes anteriores', elapsed: 5 }],
  ]);
  renderShell(desktop.app);
  const region = desktop.root.querySelector('[data-activity-region]');
  assert.equal(region.querySelectorAll('[data-action="retry-activity"]').length, 1);
  assert.equal(region.querySelectorAll('.notice-error').length, 1);
  assert.equal(region.querySelectorAll('.slow-notice').length, 1);
  assert.equal(region.querySelectorAll('[data-action="cancel-activity"]').length, 1);
  assert.match(deepText(region.querySelector('[data-activity-count]').children[0]), /^2 solicitudes fallaron\. La solicitud agotó el tiempo\./);
  desktop.app.activity.delete('inspector:b');
  renderShell(desktop.app);
  const single = deepText(desktop.root.querySelector('[data-activity-count]').children[0]);
  assert.equal(single.includes('. falló'), false);
  assert.match(single, /^Cargando la conversación falló\. /);
});

test('an Overseer that holds state does not say it starts fresh', () => {
  assert.equal(startsFresh({ role: 'overseer', fresh: true }), true);
  assert.equal(startsFresh({ role: 'overseer', fresh: true, unread: 363 }), false);
  assert.equal(startsFresh({ role: 'overseer', fresh: true, sessionIds: ['s1'] }), false);
  assert.equal(startsFresh({ role: 'overseer', fresh: false }), false);
  assert.equal(startsFresh({ role: 'executor', fresh: true }), false);
});

test('an unread conversation says it could not be read instead of saying it has no messages', async t => {
  const desktop = await openedDesktop(t);
  desktop.app.mode = 'map';
  const chat = desktop.app.chatList.catalog[0];
  desktop.app.thread = createThread(chat);
  desktop.app.store.selected.chatId = chat.id;
  desktop.app.activity = new Map([[`chat-load:${chat.id}`, { key: `chat-load:${chat.id}`, phase: 'error', scope: 'unit', label: 'Loading', error: new ApiError(0, 'timeout', 'x'), retry() {} }]]);
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-empty="chat"]'), null);
  assert.ok(desktop.root.querySelector('[data-empty="unread"]'));
  desktop.app.activity.set(`chat-load:${chat.id}`, { key: `chat-load:${chat.id}`, phase: 'pending', scope: 'unit', label: 'Loading', elapsed: 0 });
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('[data-empty="chat"]'), null);
  assert.ok(desktop.root.querySelector('[data-loading="chat"]').className.includes('skeleton-chat'), 'the conversation shows the messages to come');
});

test('the conversation keeps its scroll position, in its transcript and in its Details, when the shell draws again', async t => {
  const { app, root } = await openedDesktop(t);
  await waitFor(() => app.thread && root.querySelector('.transcript') && root.querySelector('.agent-details'), 'The conversation did not open.');
  // The transcript's place is the thread's; the Details keep theirs through the shell's own retention.
  app.thread.nearBottom = false; app.thread.scrollTop = 180;
  for (const selector of ['.transcript', '.agent-details']) root.querySelector(selector).scrollTop = 180;
  renderShell(app);
  for (const selector of ['.transcript', '.agent-details']) assert.equal(root.querySelector(selector).scrollTop, 180, selector);
});

test('the Overseer, a project executor and a conversation with each are created through the calls the interface makes', async t => {
  const desktop = await startCoreDesktop(t), { app } = desktop;
  app.startDialog?.dialog.close();
  const machine = app.store.settings?.service?.machine ?? app.store.view?.mind?.machine;
  const agents = (await request(app.api, 'GET', '/settings/agents', { query: { machine } })).data;
  const runsIn = initialRunsIn(agents.connectedClients, agents.defaultRunsIn, null);
  assert.ok(runsIn, 'a connected client offers a runtime');
  // The Overseer and its first message.
  const overseer = await startApi.createOverseer(app.api, { machine, runsIn, fresh: true, expectedRevision: null });
  assert.equal(overseer.data.id, 'root:overseer');
  const overseerChat = await openDirectChat(app.api, [overseer.data.id]);
  const overseerThread = createThread(overseerChat.data);
  await postMessage(app.api, overseerThread, { body: 'Hello Overseer' });
  assert.ok(overseerThread.messages.some(message => message.body === 'Hello Overseer'));
  // A cluster, its executor and the first message to it.
  const cluster = await startApi.createCluster(app.api, { title: 'Shop', parentId: null, link: { kind: 'none' }, machine });
  const executor = await startApi.createClusterAgent(app.api, cluster.data.id, { machine, role: 'executor', roleName: '', roleDescription: '', runsIn, useAsDefault: false, expectedRevision: cluster.data.revision });
  assert.equal(executor.data.role, 'executor');
  const executorChat = await openDirectChat(app.api, [executor.data.id]);
  const executorThread = createThread(executorChat.data);
  await postMessage(app.api, executorThread, { body: 'Hello executor' });
  assert.ok(executorThread.messages.some(message => message.body === 'Hello executor'));
  // The same chat is found again, not created twice.
  const again = await openDirectChat(app.api, [executor.data.id]);
  assert.equal(again.data.id, executorChat.data.id);
  // Removing the executor takes it out of the list of units without a reload of the page.
  reloadList(app.unitList);
  await waitFor(() => app.unitList.status === 'ready' && app.unitList.catalog.some(unit => unit.id === executor.data.id), 'The new executor did not join the list of units.');
  await removeUnit(app.api, executor.data);
  reloadList(app.unitList);
  await waitFor(() => app.unitList.status !== 'loading' && !app.unitList.catalog.some(unit => unit.id === executor.data.id), 'The removed executor stayed in the list of units.');
});

test('a tab whose service stopped says so and how to open it again instead of a slow drive', async t => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const { root } = createTestDocument(1440);
  const url = new URL(fixture.desktopUrl);
  const app = await mount(root, {
    location: url, history: { replaceState() {} }, mindPath: 'C:\Minds\Shop',
    fetch: async () => { throw new TypeError('Failed to fetch'); },
  });
  t.after(() => dispose(app));
  await waitFor(() => app.bootStopped === true, 'The stopped service was not recognised.');
  assert.equal(root.querySelector('.opening-failure').children[1].textContent, 'The service stopped');
  const cause = root.querySelector('[data-opening-cause]').textContent;
  assert.match(cause, /onem1nd service install --mind-path "C:\Minds\Shop"/);
  assert.equal(cause.includes('30 s'), false);
});

test('the agent menu offers to remove the agent and removes it at once, with Undo in its toast', async t => {
  const desktop = await openedDesktop(t);
  desktop.app.mode = 'map';
  // An agent with no session running, so the removal does not wait for a stop.
  const executor = desktop.app.unitList.catalog.find(unit => unit.id === 'project:blog:executor-shop');
  desktop.app.mapState.selection = new Set([executor.id]);
  desktop.app.mapState.onSelection([executor.id]);
  // Board change (P3, 4-15): the header's More is there only for a conversation that has started.
  await waitFor(() => desktop.app.thread?.chat, 'The conversation did not open.');
  desktop.app.thread.chat.started = true;
  renderShell(desktop.app);
  click(desktop.root.querySelector('[data-action="agent-more"]'));
  // Board change (P13, board 4-11a): the menu is Rename, Pin, Move, Archive, Delete. The old Remove is the last of them, Delete; Archive makes the
  // same call (the service has one route that takes an agent out of the lists and keeps Undo: `DELETE /units/:unitId`). test\gui-conversation-menu.test.mjs
  // asserts the five items, the Move list and each call.
  const remove = desktop.document.querySelector('[data-action="context-agent-delete"]');
  assert.ok(remove, 'the agent menu has a Delete button');
  assert.ok(desktop.document.querySelector('[data-action="context-agent-archive"]'), 'and an Archive button');
  // Board change (P8): the entry carries the board's mark, so its word is a child of the button, not its own text.
  assert.match(nodeText(remove), /^Delete$/);
  // The conversation menu has the canvas menu's look and the board's marks (4-11a): rename is the pencil, the removal the bin.
  const conversationMenu = desktop.document.querySelector('[data-context-menu]');
  assert.equal(conversationMenu.getAttribute('data-canvas-menu'), 'true');
  assert.equal(remove.querySelector('path').getAttribute('d'), 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13');
  const rename = conversationMenu.querySelector('[data-action="context-agent-rename"]');
  if (rename) assert.equal(rename.querySelector('path').getAttribute('d'), 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4');
  // Board change (P13 follow-up): Delete is for good and asks first (test/gui-conversation-menu.test.mjs); Archive is the removal with Undo, so this test archives.
  click(desktop.document.querySelector('[data-action="context-agent-archive"]'));
  assert.equal(desktop.document.querySelector('[data-remove-unit], dialog[open]'), null, 'no modal: the agent goes to Archived and Undo brings it back');
  await waitFor(() => desktop.root.querySelector('[data-action="map-undo"]'), 'The removal did not offer Undo.');
  assert.match(deepText(desktop.root.querySelector('[data-map-toast]')), /Archived/);
});

test('a request is called slow only after five seconds; before that the button loader is enough', async t => {
  const desktop = await openedDesktop(t);
  desktop.app.slowNoticeAfterS = undefined;
  desktop.app.mode = 'map';
  if (!desktop.app.activity) desktop.app.activity = new Map();
  desktop.app.activity.set('older:shop', { key: 'older:shop', phase: 'pending', scope: 'unit', label: 'Loading earlier messages', elapsed: 4 });
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector('.slow-notice'), null, 'four seconds is not slow');
  desktop.app.activity.get('older:shop').elapsed = 5;
  renderShell(desktop.app);
  assert.ok(desktop.root.querySelector('.slow-notice'), 'five seconds is');
});

test('a failure notice can be closed without retrying', async t => {
  const desktop = await openedDesktop(t);
  desktop.app.mode = 'map';
  if (!desktop.app.activity) desktop.app.activity = new Map();
  desktop.app.activity.set('older:shop', { key: 'older:shop', phase: 'error', scope: 'unit', label: 'Loading earlier messages', error: { code: 'timeout' } });
  renderShell(desktop.app);
  const close = desktop.root.querySelector('[data-action="dismiss-activity"]');
  assert.ok(close, 'the failure has a close button');
  click(close);
  assert.equal(desktop.root.querySelector('[data-action="dismiss-activity"]'), null);
  assert.equal(desktop.app.activity.has('older:shop'), false);
});

function unitOf(app, id) { return app.unitList.catalog.find(unit => unit.id === id); }

// Board change (P13 follow-up, 7-3d): a group's New agent is the button of its Members tab; the project's own chat opens as a group chat with the tabs Chat, Work, Members.
function newAgentOfGroup(root) { clickAction(root, 'room-members'); clickAction(root, 'room-add-agent'); }

// A window keydown, as the browser sends it to every listener the shell attached to the window.
function pressKey(desktop, key, target = { tagName: "BODY" }) {
  for (const handler of desktop.view.listeners.get("keydown") ?? []) handler({ key, target, preventDefault() {} });
}

test("Waiting opens in the inspector column beside the Map; a row names the ask, who asked and how long ago, and opens its conversation", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.asks?.items?.some((item) => item.taskId === "project:shop:029"), "The review task did not load.");
  chooseFromBarMenu(desktop, 'waiting');
  await waitFor(() => desktop.root.querySelector("[data-waiting-panel]")?.querySelector(".ask-waiting"), "The Waiting panel did not open.");
  assert.ok(desktop.root.querySelector(".inspector-body").querySelector("[data-waiting-panel]"), "Waiting is in the inspector column");
  assert.ok(desktop.root.querySelector("[data-canvas-panel]").querySelector(".map"), "the canvas panel keeps the Map");
  assert.equal(desktop.root.querySelector("[data-waiting-surface]"), null);
  assert.equal(desktop.root.querySelector("[data-waiting-panel]").querySelector(".ask-wt").textContent, "Pending");
  // B21a: a row is the first ask of a conversation: what is asked, who asked on which machine, and how long ago.
  const review = desktop.app.asks.items.find((item) => item.taskId === "project:shop:029");
  Object.assign(review, { title: "Media to disk and webp" });
  renderShell(desktop.app);
  const row = () => desktop.root.querySelector("[data-waiting-panel]").querySelector("[data-waiting-item='review:project:shop:029']");
  assert.equal(row().querySelector(".ask-in").textContent, "Media to disk and webp");
  assert.match(row().querySelector(".ask-is").textContent, /, (now|\d+ (min|h))$/);
  Object.assign(review, { title: "" });
  renderShell(desktop.app);
  assert.equal(row().querySelector(".ask-in").textContent, "Task 029", "a review with no title at all still names itself");
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-waiting-panel]").querySelector(".ask-wt").textContent, "Pendientes");
  assert.equal(row().querySelector(".ask-in").textContent, "Tarea 029");
  click(row());
  await waitFor(() => desktop.app.inspectorData?.unitId === "project:shop:executor-shop", "The review did not open its conversation.");
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null, "the row opens the conversation in place of Waiting");
});

test("Waiting closes with the Map button, with Escape unless a dialog is open, and when something else is picked", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.waitingList?.items?.length, "The lists did not load.");
  const open = () => chooseFromBarMenu(desktop, 'waiting');
  open();
  assert.ok(desktop.root.querySelector("[data-waiting-panel]"));
  click(desktop.root.querySelector("[data-action='mode-map']"));
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null, "the Map button closes Waiting");
  open();
  const dialog = desktop.document.createElement("dialog");
  dialog.setAttribute("open", "");
  desktop.document.body.append(dialog);
  pressKey(desktop, "Escape");
  assert.ok(desktop.root.querySelector("[data-waiting-panel]"), "Escape belongs to the dialog while one is open");
  dialog.remove();
  pressKey(desktop, "Enter");
  assert.ok(desktop.root.querySelector("[data-waiting-panel]"));
  pressKey(desktop, "Escape");
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null, "Escape closes Waiting");
  assert.equal(desktop.app.waitingOpen, false);
  open();
  click(desktop.root.querySelector("[data-action='waiting-close']"));
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null, "the close button closes it too");
  open();
  const executor = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: executor.id, kind: "unit", unit: executor }, "single");
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null, "picking an agent shows the agent");
});

// B21e, b5-phone-add: the phone button takes the Devices rail destination and opens the pairing address.
test("the phone button selects Devices in Settings and opens pairing without the old 12-hour grant panel", async (t) => {
  const operations = [];
  const desktop = await startCoreDesktop(t, {
    prepare: () => ({ interfaces: () => [{ name: 'Ethernet', address: '10.0.0.8', netmask: '255.255.255.0', internal: false }],
      listen: async address => ({ address: address.address, netmask: address.netmask, port: 4210, close: async () => {} }) }),
    afterFetch: (input, init, result) => {
      if (init?.method && init.method !== 'GET') {
        operations.push({ method: init.method, path: new URL(input).pathname, body: init.body ? JSON.parse(init.body) : null });
      }
      return result;
    },
  });
  await waitFor(() => desktop.app.bootSettled && !desktop.app.bootReading, "The application did not finish its initial read.");
  const button = desktop.root.querySelector("[data-action='open-phone']");
  assert.equal(button.getAttribute("aria-label"), "Add a phone");
  assert.equal(button.getAttribute("aria-pressed"), null, "the button is not a panel toggle");
  click(button);
  assert.equal(desktop.app.mode, "settings");
  await waitFor(() => desktop.root.querySelector("[data-pairing='open']"), "Add a phone did not open the pairing.");
  assert.ok(desktop.root.querySelector("[data-devices-page]"));
  assert.equal(desktop.root.querySelector("[data-settings-tab='devices']")?.getAttribute("aria-current"), "location");
  assert.equal(desktop.root.querySelector("[data-pairing='open']").getAttribute("aria-label"), "Add a phone");
  assert.equal(desktop.root.querySelector("[data-pairing-address]").getAttribute("data-pairing-address"), "http://10.0.0.8:4210/phone");
  await waitFor(() => operations.some(operation => operation.path === "/api/v1/relay-plus"), "Account did not read its status.");
  assert.deepEqual(operations.sort((a, b) => a.path.localeCompare(b.path)), [
    { method: "POST", path: "/api/v1/devices/pairing", body: { open: true } },
    { method: "POST", path: "/api/v1/relay-plus", body: { action: "status" } },
  ], "opening pairing changes only the phone grant while Account reads its status");
  assert.equal(desktop.root.querySelector("[data-phone-panel]"), null);
  assert.equal(desktop.document.querySelector("[data-phone-panel]"), null);
  const css = await readFile("gui/app/styles.css", "utf8");
  assert.doesNotMatch(css, /\.phone-panel/);
  const { text: copyOf } = await import("../gui/app/i18n.mjs");
  for (const key of ["phoneOpenTwelve", "phoneAccessCloses", "phoneScan", "phoneCopyLink", "phoneLinkCopied", "phoneAccessClosed", "phoneOpenUntil", "noGrantSecret", "finalPhoneHint", "settingsCloseAccess", "settingsOpenPhone", "homeReplace", "homeReplaceBody", "openingHome", "closingHome"]) {
    assert.throws(() => copyOf("en", key), undefined, `${key} is gone`);
  }
  // The bar menu below 1180 px offers the same: Add a phone opens the pairing in Ajustes.
  navigate(desktop.app, "map");
  desktop.app.devicesUi = null;
  desktop.view.innerWidth = 1024; renderShell(desktop.app);
  chooseFromBarMenu(desktop, "phone");
  assert.equal(desktop.app.mode, "settings");
  await waitFor(() => desktop.root.querySelector("[data-pairing='open']"), "The bar menu's phone entry did not open the pairing.");
});

test("the Runs in choice is one line of 13 px bold text with its chevron inside the button, section headings share one style, and Waiting rows are 8 px tall with 4 px between them", async () => {
  const css = await readFile("gui/app/styles.css", "utf8");
  for (const part of [/font-size: 13px;/, /font-weight: 700;/, /white-space: nowrap;/, /text-overflow: ellipsis;/, /overflow: hidden;/, /position: relative;/]) assert.match(css, new RegExp(String.raw`\.runs-in-choice \{[^}]*${part.source}`));
  assert.match(css, /\.runs-in-choice::after \{[^}]*position: absolute;[^}]*right: 12px;/, "the chevron stays inside the button at the right");
  assert.match(css, /\.my-groups-heading \{[^}]*font-size: 11\.5px;[^}]*letter-spacing: 0\.08em;[^}]*text-transform: uppercase;/);
  assert.match(css, /\.my-groups-heading:focus-visible \{[^}]*outline: var\(--focus\);/);
  assert.match(css, /\.waiting-panel-list \{[^}]*gap: 4px;/);
  assert.match(css, /\.waiting-row \{[^}]*padding: 8px 12px;/);
});

test("Escape closes only the topmost open layer: Activity, then Waiting", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1024, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.waitingList?.items?.length, "The lists did not load.");
  const has = (selector) => desktop.root.querySelector(selector) != null;
  chooseFromBarMenu(desktop, 'waiting');
  chooseFromBarMenu(desktop, 'activity');
  assert.deepEqual([has("[data-waiting-panel]"), has("[data-queue-panel]")], [true, true]);
  pressKey(desktop, "Escape");
  assert.deepEqual([has("[data-waiting-panel]"), has("[data-queue-panel]")], [true, false], "Activity goes first");
  pressKey(desktop, "Escape");
  assert.equal(has("[data-waiting-panel]"), false, "then Waiting");
  pressKey(desktop, "Escape");
  assert.equal(desktop.app.mode, "map");
  // A dialog keeps Escape for itself.
  desktop.app.queuePanelOpen = true;
  renderShell(desktop.app);
  const dialog = desktop.document.createElement("dialog");
  dialog.setAttribute("open", "");
  desktop.document.body.append(dialog);
  pressKey(desktop, "Escape");
  assert.ok(has("[data-queue-panel]"));
  dialog.remove();
  pressKey(desktop, "Escape");
  assert.equal(has("[data-queue-panel]"), false);
});

test("at 1024 px the Map bar holds the modes, the phone and the menu, whose entries are Waiting, Activity, the phone and Settings; Details is the conversation's third tab", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1024, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.waitingList?.items?.length, "The lists did not load.");
  const menu = () => desktop.document.querySelector("[data-context-menu]");
  const more = () => desktop.root.querySelector("[data-action='bar-more']");
  const entries = () => menu().querySelectorAll("button").map((button) => [button.getAttribute("data-action"), button.children.at(-1).textContent]);
  assert.equal(more().getAttribute("aria-label"), "More");
  assert.ok(desktop.root.querySelector("[data-action='waiting']"), "the waiting count stays in the bar");
  assert.deepEqual(["[data-action='open-notifications']", ".add-button"].map(selector => desktop.root.querySelector(`.bar ${selector}`)), [null, null], "no bell, no Add in the bar");
  click(more());
  assert.deepEqual(entries().map(([action]) => action), ["context-waiting", "context-activity", "context-phone", "context-settings"]);
  assert.match(menu().querySelector('[data-action="context-waiting"]').getAttribute("aria-label"), /^Pending \d+$/);
  assert.match(entries()[0][1], /^\d+$/);
  assert.equal(entries()[2][1], "Pair");
  click(desktop.document.querySelector("[data-action='context-phone']"));
  assert.deepEqual([desktop.app.mode, desktop.app.settingsState?.tab], ["settings", "devices"], "the phone entry opens Ajustes, Folder and devices");
  navigate(desktop.app, "map");
  click(more());
  click(desktop.document.querySelector("[data-action='context-activity']"));
  assert.ok(desktop.root.querySelector("[data-queue-panel]"));
  click(more());
  click(desktop.document.querySelector("[data-action='context-settings']"));
  assert.equal(desktop.app.mode, "settings");
  navigate(desktop.app, "map");
  pressKey(desktop, "Escape");
  assert.equal(desktop.root.querySelector("[data-queue-panel]"), null, "Activity was still open and goes first");
  click(more());
  click(desktop.document.querySelector("[data-action='context-waiting']"));
  assert.ok(desktop.root.querySelector("[data-waiting-panel]"), "the waiting entry opens Waiting beside the Map");
  assert.ok(desktop.root.querySelector("[data-canvas-panel]").querySelector(".map"));
  // The wordmark is split so only its 1 takes the accent; together it still reads ONEM1ND.
  const wordmark = (node) => node.textContent || (node.children ?? []).map(wordmark).join("");
  assert.equal(wordmark(desktop.root.querySelector(".brand-name")), "ONEM1ND");
  assert.equal(desktop.root.querySelector(".brand-one").textContent, "1");
  // Details is the third tab of the open conversation: it shows the facts and keeps the conversation behind it.
  desktop.app.waitingOpen = false; renderShell(desktop.app);
  const details = () => desktop.root.querySelector("[data-agent-details]");
  assert.notEqual(details().getAttribute("hidden"), null, "the conversation is shown first");
  click(desktop.root.querySelector("[data-action='session-details']"));
  assert.equal(details().getAttribute("hidden"), null, "Details opens in the conversation's column");
  assert.ok(desktop.root.querySelector("[data-canvas-panel]").querySelector(".map"), "the Map stays beside it");
});

test("opening a Waiting row from a selected cluster clears the cluster and opens the conversation of the agent the ask belongs to", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const group = (await createGroup(apiFrom(fixture.desktopUrl), "Checkout launch", ["project:shop:executor-shop"])).data;
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.asks?.items?.some((item) => item.taskId === "project:shop:029") && desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`), "The lists did not load.");
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`));
  await waitFor(() => desktop.app.store.selected.groupId === group.id, "The cluster was not selected.");
  chooseFromBarMenu(desktop, 'waiting');
  const row = () => desktop.root.querySelector("[data-waiting-panel]")?.querySelector("[data-waiting-item='review:project:shop:029']");
  await waitFor(row, "The review row did not appear.");
  assert.equal(desktop.root.querySelector(`[data-cluster-inspector="${group.id}"]`), null, "Waiting takes the place of the cluster in the inspector");
  click(row());
  assert.equal(desktop.app.store.selected.groupId, null);
  assert.equal(desktop.app.waitingOpen, false);
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null);
  await waitFor(() => desktop.app.inspectorData?.unitId === "project:shop:executor-shop" && desktop.root.querySelector("[data-conversation-header]"), "The agent of the task did not open.");
  assert.equal(desktop.root.querySelector(`[data-cluster-inspector="${group.id}"]`), null, "the agent shows, not the cluster");
  assert.equal(desktop.app.store.selected.unitId, "project:shop:executor-shop");
  assert.equal(desktop.app.openTaskId, "project:shop:029");
});

test("a date with no time reads as its own day, and the time of a last message follows how old it is", () => {
  assert.equal(formatShortDate("en", "2026-10-19"), "Oct 19");
  assert.equal(formatShortDate("es", "2026-10-19"), "19 oct");
  assert.equal(formatShortDate("en", ""), "");
  assert.equal(formatShortDate("en", "not a date"), "");
  const now = new Date(2026, 9, 21, 12, 0).getTime();
  const at = (day, hour, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
  assert.equal(formatRecent("en", at(21, 9, 5), now), formatShortTime("en", at(21, 9, 5)), "today: the hour");
  assert.equal(formatRecent("en", at(20, 23, 59), now), "Tue", "yesterday: the weekday");
  assert.equal(formatRecent("en", at(15, 8), now), "Thu", "six days ago: still the weekday");
  assert.equal(formatRecent("en", at(14, 8), now), "Oct 14", "a week ago: the date");
  assert.equal(formatRecent("es", at(20, 8), now), "mar");
  assert.equal(formatRecent("es", at(1, 8), now), "1 oct");
  assert.equal(formatRecent("en", "", now), "");
});

test("Conversation list: the Overseer first, then the pinned, then the newest, with the unread count in a badge", () => {
  const { document } = createTestDocument(1440);
  const stamp = (ms) => new Date(Date.UTC(2026, 10, 10, 12) - ms).toISOString();
  const chat = (id, title, extra = {}) => ({ id, title, kind: "group", members: ["root:master"], listed: true, pinned: false, unread: 0, lastMessage: null, ...extra });
  const said = (body, ms) => ({ id: `m-${ms}`, body, timestamp: stamp(ms) });
  const overseer = { id: "root:overseer", unit: "overseer", role: "overseer", scope: { kind: "root" } };
  const chats = [
    chat("older", "older talk", { lastMessage: said("An old line", 3 * 86400000) }),
    chat("newest", "newest talk", { unread: 3, lastMessage: said("Line one\nline two", 60000) }),
    chat("quiet", "quiet talk"),
    chat("pinned", "pinned talk", { pinned: true }),
  ];
  const draw = (language) => renderConversationList(document, { state: { query: "", scrollTop: 0, focusId: null, height: 560 }, rows: conversationRows({ units: [overseer], chats, language }), language,
    selectedUnitId: null, selectedChatId: null, canCreate: true, onCreate() {}, onSelect() {}, onSearch() {}, status: "ready", onRetry() {}, archived: false, onArchive() {} });
  assert.deepEqual(conversationRows({ units: [overseer], chats, language: "en" }).map((row) => row.id), ["root:overseer", "chat:pinned", "chat:newest", "chat:older", "chat:quiet"]);
  const list = draw("en");
  const rowOf = (id) => list.querySelector(`[data-conversation='${id}']`);
  assert.deepEqual(list.querySelectorAll("[data-conversation]").map((node) => node.getAttribute("data-conversation")), ["root:overseer", "chat:pinned", "chat:newest", "chat:older", "chat:quiet"]);
  const newest = rowOf("chat:newest");
  assert.equal(newest.querySelector(".o-rn").textContent, "Newest talk");
  assert.equal(newest.querySelector(".o-rp").textContent, "Line one line two", "the last message on one line");
  assert.equal(newest.querySelector(".o-badge").textContent, "3", "the unread count is a badge");
  assert.equal(newest.querySelector(".o-badge").getAttribute("aria-label"), text("en", "unreadCount", { count: 3 }));
  assert.equal(rowOf("chat:older").querySelector(".o-badge"), null);
  assert.equal(rowOf("chat:older").querySelector(".o-rp").textContent, "An old line");
  assert.equal(rowOf("chat:pinned").querySelector(".o-rp").textContent, "");
  assert.equal(rowOf("root:overseer").querySelector(".o-rn").textContent, "Overseer");
  // Spanish keeps the same order and the same badge.
  const spanish = draw("es");
  assert.equal(spanish.querySelector("[data-conversation='chat:newest']").querySelector(".o-badge").getAttribute("aria-label"), text("es", "unreadCount", { count: 3 }));
  assert.equal(spanish.querySelector("[data-action='new-conversation']").children.at(-1).textContent, text("es", "newConversation"));
});

test("an agent's empty chat says what a first message does, and a cluster keeps its own empty line", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const group = (await createGroup(apiFrom(fixture.desktopUrl), "Checkout launch", ["project:shop:executor-shop"])).data;
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`), "The lists did not load.");
  const adjutant = desktop.app.unitList.catalog.find((unit) => unit.id === "root:adjutant");
  desktop.app.activeHandlers.onActivate({ id: adjutant.id, kind: "unit", unit: adjutant }, "double");
  await waitFor(() => desktop.app.thread?.chat?.kind === "direct" && desktop.root.querySelector("[data-composer]"), "The agent conversation did not open.");
  await waitFor(() => [...desktop.app.activity.keys()].filter((key) => key.startsWith("chat-load:")).every((key) => desktop.app.activity.get(key).phase !== "pending"), "The conversation did not finish loading.");
  desktop.app.thread.messages = [];
  desktop.app.thread.total = 0;
  renderShell(desktop.app);
  const empty = desktop.root.querySelector("[data-empty='chat']");
  assert.ok(empty.className.includes("empty-chat"));
  assert.equal(empty.querySelector("strong").textContent, "No messages yet");
  assert.equal(empty.querySelector("p").textContent, "A message reaches the agent at its next step.");
  assert.ok(empty.querySelector("svg"), "a glyph above the title");
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(desktop.root.querySelector("[data-empty='chat']").querySelector("strong").textContent, "Todavía no hay mensajes");
  assert.equal(desktop.root.querySelector("[data-empty='chat']").querySelector("p").textContent, "Un mensaje llega al agente en su siguiente paso.");
  desktop.app.language = "en";
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`));
  await waitFor(() => desktop.app.thread?.chat?.id === group.chatId && desktop.root.querySelector("[data-composer]"), "The cluster conversation did not open.");
  await waitFor(() => [...desktop.app.activity.keys()].filter((key) => key.startsWith("chat-load:")).every((key) => desktop.app.activity.get(key).phase !== "pending"), "The cluster conversation did not finish loading.");
  desktop.app.thread.messages = [];
  desktop.app.thread.total = 0;
  renderShell(desktop.app);
  const own = desktop.root.querySelector("[data-empty='chat']");
  assert.equal(own.tag, "p");
  assert.equal(own.textContent, "No messages yet. Write one below.");
  assert.ok(desktop.root.querySelector("[data-action='start-plan']"), "the cluster keeps its Choose who plans button");
});

test("a selected cluster has Chat, Work and Members; Members holds its kind, path and repositories and never the conversation", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const empty = async (title) => (await startApi.createCluster(api, { title, parentId: null, link: { kind: "none" }, machine: "DESKTOP" })).data;
  const folder = await empty("Unity");
  const repository = await empty("E pet");
  const loose = await empty("Ideas");
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(`[data-conversation="chat:${folder.chatId ?? folder.id}"]`), "The clusters did not load.");
  click(desktop.root.querySelector(`[data-conversation="chat:${folder.chatId ?? folder.id}"]`));
  await waitFor(() => desktop.app.store.selected.groupId === folder.id && desktop.app.thread?.chat?.id === folder.chatId && desktop.root.querySelector("[data-composer]"), "The cluster did not open on its chat.");
  const groups = desktop.app.store.indexes.groups;
  groups.get(folder.id).link = { kind: "folder", folderId: folder.id };
  groups.get(repository.id).parentId = folder.id;
  renderShell(desktop.app);
  // Board change (P13 follow-up, 7-2d, 7-3): a project's own chat opens as a group chat with the tabs Chat, Work and Members; its facts are on Members.
  assert.deepEqual(desktop.root.querySelectorAll(".session-tab").map((tab) => tab.textContent), ["Chat", "Work", "Members"]);
  assert.equal(desktop.root.querySelector("[data-action='room-chat']").getAttribute("aria-selected"), "true", "a cluster opens on its chat");
  assert.ok(desktop.root.querySelector("[data-composer]"));
  assert.equal(desktop.root.querySelector(`[data-cluster-details="${folder.id}"]`), null);
  click(desktop.root.querySelector("[data-action='room-work']"));
  assert.ok(desktop.root.querySelector("[data-unit-work]"), "no lead, so the Not started line");
  assert.equal(desktop.root.querySelector("[data-unit-work]").children.some((node) => node.textContent === "Not started"), true);
  click(desktop.root.querySelector("[data-action='room-members']"));
  assert.equal(desktop.root.querySelector("[data-cluster-summary]").textContent, "Folder, 1 repository, no agents");
  const details = desktop.root.querySelector(`[data-cluster-details="${folder.id}"]`);
  assert.ok(details);
  assert.equal(desktop.root.querySelector(".transcript"), null, "Members does not show the conversation");
  const facts = details.querySelectorAll(".fact").map((fact) => fact.children.map((child) => child.textContent));
  assert.deepEqual(facts, [["Kind", "Folder"], ["Path", "Not on this device"], ["Repositories", "E pet"]]);
  assert.ok(details.querySelector("[data-folder-missing]"));
  assert.equal(nodeText(desktop.root.querySelector("[data-action='room-add-agent']")).trim(), "Add agent");
  click(desktop.root.querySelector("[data-action='room-chat']"));
  assert.ok(desktop.root.querySelector("[data-composer]"), "back on Chat");
  click(desktop.root.querySelector(`[data-conversation="chat:${loose.chatId ?? loose.id}"]`));
  await waitFor(() => desktop.app.store.selected.groupId === loose.id && desktop.root.querySelector(`[data-room-header="${loose.id}"]`), "The unlinked cluster did not open.");
  click(desktop.root.querySelector("[data-action='room-members']"));
  assert.equal(desktop.root.querySelector("[data-cluster-summary]").textContent, "Not linked, no agents");
  const unlinked = desktop.root.querySelector(`[data-cluster-details="${loose.id}"]`);
  assert.equal(unlinked.querySelector("[data-action='link-folder']").textContent, "Folder");
  assert.equal(unlinked.querySelector("[data-action='cluster-changes']"), null);
  assert.equal(desktop.root.querySelector(".transcript"), null);
});

test("an agent's Details names where it works, folds its session, shows the model as a name and never the default body", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.unitList?.catalog?.length, "The units did not load.");
  const overseer = desktop.app.unitList.catalog.find((unit) => unit.id === "root:overseer");
  desktop.app.activeHandlers.onActivate({ id: overseer.id, kind: "unit", unit: overseer }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === overseer.id && desktop.root.querySelector("[data-details-section='detailsSession']"), "The agent details did not load.");
  const facts = () => Object.fromEntries(desktop.root.querySelector("[data-agent-details]").querySelectorAll(".fact").map((fact) => [fact.children[0].textContent.replace(/: $/, ""), fact.children[1].textContent]));
  assert.equal(facts()["Works in"], "Every cluster");
  assert.equal(facts().Scope, undefined, "there is no separate Scope line");
  assert.equal(facts()["Reports to"], undefined, "the Overseer reports to no one");
  const session = desktop.root.querySelector("[data-details-section='detailsSession']");
  assert.equal(session.tag, "details");
  assert.equal(session.getAttribute("open"), null, "the session is folded");
  assert.match(session.querySelector("summary").children[1].textContent, /^Session on /);
  assert.ok(["Running", "Not started", "Unavailable"].includes(session.querySelector("summary").children[2].textContent));
  desktop.app.language = "es";
  renderShell(desktop.app);
  assert.equal(facts()["Trabaja en"], "Todos los clústeres");
  assert.match(desktop.root.querySelector("[data-details-section='detailsSession']").querySelector("summary").children[1].textContent, /^Sesión en /);
  const shop = desktop.app.unitList.catalog.find((unit) => unit.id === "project:shop:executor-shop");
  desktop.app.activeHandlers.onActivate({ id: shop.id, kind: "unit", unit: shop }, "double");
  await waitFor(() => desktop.app.inspectorData?.unitId === shop.id && desktop.root.querySelector("[data-details-section='detailsSession']"), "The executor details did not load.");
  assert.equal(facts()["Trabaja en"] != null, true, "a project scope or a started session names where it works");
  assert.equal(facts()["Reporta a"] != null, true, "an agent below an Overlord or a cluster keeps its Reports to line");
  assert.equal(facts().Modelo, "Strong", "the model reads as a name");
  assert.equal(desktop.root.querySelector("[data-action='change-runs-in']").textContent.startsWith("Se ejecuta en"), false, "the card title says Run, the button only the choice");
  assert.match(desktop.root.querySelector("[data-action='change-runs-in']").getAttribute("aria-label"), /^Se ejecuta en: /);
});

test("the body every new agent starts with is not shown as a fact, and another body still is", () => {
  const { document } = createTestDocument(1440);
  const t = (key, values) => text("en", key, values);
  const unit = (context) => renderUnit(document, { unit: "ready", scope: { kind: "root" }, context }, t, "en");
  assert.equal(unit("Ready.").querySelector(".unit-context"), null);
  assert.equal(unit("Ready.\n").querySelector(".unit-context"), null);
  assert.equal(unit("Waiting on the release.").querySelector(".unit-context").textContent, "Waiting on the release.");
  const works = (scope) => renderUnit(document, { unit: "ready", scope }, t, "en").querySelector("[data-unit-facts]").children.map((node) => node.textContent);
  assert.ok(works({ kind: "root" }).includes("Works in: Every cluster"));
  assert.ok(works({ kind: "project", name: "shop" }).includes("Works in: shop"));
  assert.equal(works({ kind: "root" }).some((line) => line.startsWith("Scope")), false);
});

test("a question in Waiting opens its conversation instead of a card, and an ask names the agent and the day", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.waitingList?.items?.some((item) => item.kind === "question") && desktop.app.unitList?.catalog?.length, "The lists did not load.");
  chooseFromBarMenu(desktop, 'waiting');
  await waitFor(() => desktop.root.querySelector("[data-waiting-panel]") && desktop.app.waitingList.status === "ready", "The Waiting panel did not open.");
  const asked = desktop.app.waitingList.items.find((item) => item.kind === "question");
  Object.assign(asked, { since: "2026-10-19" });
  renderShell(desktop.app);
  const row = desktop.root.querySelector("[data-waiting-panel]").querySelector(`[data-waiting-item='${asked.id}']`);
  assert.match(row.querySelector(".ask-is").textContent, /^Overseer/);
  click(row);
  assert.equal(desktop.app.waitingOpen, false, "a question opens the conversation, which the inspector shows");
  assert.equal(desktop.app.store.selected.unitId, asked.unitId);
  assert.equal(desktop.root.querySelector("[data-waiting-panel]"), null);
});

test("a cluster's Work tab shows the work of the lead that has a session", async (t) => {
  const fixture = await createGuiFixture();
  t.after(() => fixture.close());
  const group = (await createGroup(apiFrom(fixture.desktopUrl), "Checkout launch", ["project:shop:executor-shop"])).data;
  const desktop = await bootApp(fixture.desktopUrl, 1440, []);
  t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`) && desktop.app.store.view?.sessions?.some((session) => session.unitId === "project:shop:executor-shop"), "The cluster and its session did not load.");
  click(desktop.root.querySelector(`[data-conversation="chat:${group.chatId ?? group.id}"]`));
  await waitFor(() => desktop.app.store.selected.groupId === group.id && desktop.root.querySelector("[data-action='room-work']"), "The cluster did not open.");
  // Board change (P13 follow-up): the tabs are Chat, Work, Members; the summary and the agents are on Members.
  click(desktop.root.querySelector("[data-action='room-work']"));
  await waitFor(() => desktop.root.querySelector("[data-session-work]"), "The lead's work did not show.");
  assert.equal(desktop.root.querySelector("[data-unit-work]"), null, "a lead with a session is not Not started");
  assert.ok(desktop.root.querySelector("[data-action='stop-step']"));
  click(desktop.root.querySelector("[data-action='room-members']"));
  assert.equal(desktop.root.querySelector("[data-cluster-summary]").textContent, "Not linked, 1 agent");
  const agent = desktop.root.querySelector("[data-room-member='project:shop:executor-shop']");
  assert.equal(agent.querySelector(".rm-member-n").children[0].textContent, "Executor shop");
});

test('B06 desktop opens the Overseer between the conversation list and live canvas and retains drafts across selection', async t => {
  const fixture = await createGuiFixture(withProject()); t.after(() => fixture.close());
  let connection = null;
  const desktop = await bootWithFetch(fixture.desktopUrl, 1024, async (input, init) => {
    const response = await fetch(input, init);
    if (new URL(input).pathname === '/api/v1/view' && connection) {
      const payload = await response.json();
      payload.data.canvas = { cards: [], groups: [], connections: [connection] };
      return new Response(JSON.stringify(payload), { status: response.status, headers: response.headers });
    }
    return response;
  }); t.after(() => dispose(desktop.app));
  const { app, root } = desktop;
  await waitFor(() => app.thread?.chat && app.store.selected.unitId === 'root:overseer', 'The Overseer conversation did not open.');
  assert.ok(root.querySelector('[data-conversation-workspace]'));
  assert.ok(root.querySelector('[data-conversation-list]'));
  assert.ok(root.querySelector('[data-conversation-panel]'));
  assert.ok(root.querySelector('[data-canvas-panel]'));
  assert.equal(root.querySelector('.inspector'), null);
  assert.equal(root.querySelector('[data-action="tab-hierarchy"]'), null);
  assert.equal(root.querySelector('[data-action="toggle-inspector"]'), null);
  assert.equal(app.mapState.store, app.store);
  assert.equal(root.querySelector('[data-unit-id="root:overseer"]'), null);
  assert.ok(root.querySelector('[data-conversation="root:overseer"]'));
  assert.ok(app.activeRows.some(row => row.unit?.role === 'genesis'));
  const original = app.thread;
  const transcript = root.querySelector('.transcript');
  transcript._scrollHeight = 1800; transcript.scrollTop = 200;
  typeInput(root.querySelector('[data-composer]'), 'Keep the Overseer draft', 3, 8);
  const other = app.activeRows.find(row => row.unit?.role === 'executor');
  app.activeHandlers.onActivate(other);
  await waitFor(() => app.thread?.chat && app.store.selected.unitId === other.unit.id, 'The other conversation did not open.');
  app.activeHandlers.onActivate(app.activeRows.find(row => row.unit?.role === 'overseer'));
  await waitFor(() => app.thread === original && root.querySelector('[data-composer]')?.value === 'Keep the Overseer draft', 'The draft was not retained.');
  assert.equal(original.scrollTop, 200);
  assert.equal(original.nearBottom, false);
  assert.equal(root.querySelector('[data-composer]').selectionStart, 3);
  assert.equal(root.querySelector('[data-composer]').selectionEnd, 8);
  root.querySelector('[data-conversation="root:overseer"]').focus();
  renderShell(app);
  assert.equal(desktop.document.activeElement.getAttribute('data-conversation'), 'root:overseer');
  app.language = 'es'; renderShell(app);
  assert.equal(root.querySelector('[data-action="new-conversation"]').children.at(-1).textContent, 'Nueva conversación');
  assert.equal(root.querySelector('[data-composer]').getAttribute('placeholder'), 'Mensaje para el Overseer');
  await fixture.control.emit('view.changed', {});
  await patient(() => app.thread === original && root.querySelector('[data-composer]')?.value === 'Keep the Overseer draft', 'A live view update lost the draft.', 2000);
  const agents = [...app.store.indexes.units.values()].filter(unit => unit.role === 'executor').slice(0, 2);
  connection = { id: 'shell-handoff', from: `agent:${agents[0].id}`, to: `agent:${agents[1].id}`, kind: 'handoff' };
  await fixture.control.emit('message.created', { message: { id: 'shell-delivery', fromId: agents[0].id, recipientIds: [agents[1].id], channel: 'message', body: 'A real stream event' } });
  await patient(() => app.mapState.canvasActivity.pulses.size > 0, 'The shell did not forward the service event to the canvas.', 2000);
  assert.ok(root.querySelector('[data-message-id="shell-delivery"]'));
});

test('B06 the conversation list renders empty, one, several and 1200 rows with bounded DOM and full keyboard reach', () => {
  const { document, root } = createTestDocument(1024);
  for (const count of [0, 1, 5, 1200]) {
    const units = Array.from({ length: count }, (_, index) => ({ id: `root:worker-${index}`, unit: `worker-${index}`, role: index ? 'executor' : 'overseer' }));
    const rows = conversationRows({ units }), state = { query: '', scrollTop: 0, height: 0, focusId: null };
    let chosen = null;
    const panel = renderConversationList(document, { state, rows, language: 'en', canCreate: true, onSelect: row => { chosen = row; }, onSearch() {} });
    root.replaceChildren(panel);
    assert.equal(panel.querySelector('[data-conversation-rows]').getAttribute('data-conversation-rows'), String(count));
    assert.ok(panel.querySelectorAll('[data-conversation]').length <= 28);
    const host = panel.querySelector('[data-conversation-rows]');
    for (const key of ['End', 'Enter']) for (const handler of host.listeners.get('keydown') ?? []) handler({ key, preventDefault() {} });
    assert.equal(chosen?.id, rows.at(-1)?.id);
    if (count) assert.equal(panel.querySelectorAll('[data-conversation]').at(-1).getAttribute('aria-posinset'), String(count));
    if (count === 1200) {
      host.scrollTop = 0;
      for (const handler of host.listeners.get('scroll') ?? []) handler();
      assert.equal(document.activeElement, host);
    }
  }
});

test('B06 a phone credential keeps its restricted navigation in a wide viewport', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const phone = await bootApp(fixture.phoneUrl, 1440, []); t.after(() => dispose(phone.app));
  assert.equal(phone.app.layout, 'phone');
  assert.equal(phone.root.querySelector('[data-conversation-workspace]'), null);
  assert.ok(phone.root.querySelector('[data-phone]'));
  assert.equal(phone.root.querySelector('[data-action="new-conversation"]'), null);
});

test('B06 archived conversations remain reachable after an agent is removed', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl), id = 'project:blog:executor-shop';
  const chat = (await openDirectChat(api, [id])).data;
  const unit = (await request(api, 'GET', `/units/${encodeURIComponent(id)}`)).data;
  await removeUnit(api, unit);
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  await clickAndWait(desktop.root.querySelector('[data-action="archived-chats"]'));
  await waitFor(() => desktop.app.activeRows.some(row => row.chat?.id === chat.id), 'The archived conversation did not reach the list.');
  const row = desktop.app.activeRows.find(row => row.chat?.id === chat.id);
  assert.ok(row);
  assert.equal(desktop.root.querySelector('[data-action="archived-chats"]').getAttribute('aria-pressed'), 'true');
  desktop.app.activeHandlers.onActivate(row);
  await waitFor(() => desktop.app.thread?.chat?.id === chat.id, 'The archived conversation did not open.');
  assert.ok(desktop.root.querySelector('[data-chat]'));
  await clickAndWait(desktop.root.querySelector('[data-action="archived-chats"]'));
  assert.ok(desktop.app.activeRows.some(row => row.unit?.role === 'overseer'));
});

test('B06 a group conversation clears the previous agent and its private controls', async t => {
  const fixture = await createGuiFixture(); t.after(() => fixture.close());
  const api = apiFrom(fixture.desktopUrl);
  const operation = createOperation({ method: 'POST', path: '/chats', body: { members: ['project:shop:executor-shop', 'project:blog:executor-shop'], title: 'Cart team' } });
  const chat = (await request(api, 'POST', '/chats', { operation })).data;
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  await waitFor(() => desktop.app.thread?.chat && desktop.app.store.selected.unitId === 'root:overseer', 'The opening conversation did not load.');
  desktop.app.activeHandlers.onActivate(desktop.app.activeRows.find(row => row.chat?.id === chat.id));
  await waitFor(() => desktop.app.thread?.chat?.id === chat.id, 'The group conversation did not open.');
  assert.equal(desktop.app.store.selected.unitId, null);
  assert.equal(desktop.root.querySelector('[data-conversation-header]'), null);
  assert.equal(desktop.root.querySelector('[data-action="agent-more"]'), null);
  // Board change (P13 follow-up, 7-2d, 7-3a): a group chat is shown as a group: its header names it and it has the tabs Chat, Work, Members.
  assert.equal(desktop.root.querySelector('.rm-title').textContent, 'Cart team');
  assert.deepEqual(desktop.root.querySelectorAll('[data-room-tab]').map(node => node.getAttribute('data-room-tab')), ['chat', 'work', 'members']);
});

test("Settings, Agents names what is true: not found offers Find, found and not signed in offers Sign in (task 146)", () => {
  const { document } = createTestDocument(1440);
  const acted = [];
  const agent = (id, name, found, state = found ? "connected" : "missing") => ({ id, name, version: found ? "1.0.0" : null, found, mode: "auto", cli: { state, changes: state === "changes-needed" ? 1 : 0 }, app: { name: null, state: "missing" } });
  const render = language => renderSettings(document, { tab: "agents", machine: "DESKTOP", localMachine: "DESKTOP", language, canWrite: true,
    agents: { items: [agent("claude", "Claude Code", true, "changes-needed"), agent("codex", "Codex", false), agent("cursor", "Cursor", true)], connectedClients: [{ id: "cursor", title: "Cursor", connected: true, models: [] }], reportedAt: "2026-10-21T13:31:00.000Z" },
    permissions: { unitGrants: [], agentPermissions: [] } }, (key, values) => text(language, key, values),
  { onFind: item => acted.push(["find", item.id]), onProviderSignIn: id => acted.push(["sign-in", id]) });
  for (const [language, signedOut, notFound, signIn, find] of /* Board change (P13 follow-up): Settings, Agents says the board's words (P12): "Signed out", "Not found". */ [["en", "Signed out", "Not found", "Sign in", "Find"], ["es", "Sin sesión", "No encontrado", "Iniciar sesión", "Buscar"]]) {
    const view = render(language);
    const row = id => view.querySelector("[data-settings-section='agents']").querySelectorAll(".settings-summary-row").find(item => item.querySelector(`[data-action='settings-agent-connect-${id}']`) || item.querySelector(`[data-action='settings-agent-disconnect-${id}']`));
    const state = item => nodeText(item.children[2]).trim();
    assert.equal(state(row("claude")), signedOut, language);
    assert.equal(nodeText(row("claude").querySelector("[data-action='settings-agent-connect-claude']")).trim(), signIn);
    assert.equal(state(row("codex")), notFound, language);
    assert.equal(nodeText(row("codex").querySelector("[data-action='settings-agent-connect-codex']")).trim(), find);
    click(row("codex").querySelector("[data-action='settings-agent-connect-codex']"));
    click(row("claude").querySelector("[data-action='settings-agent-connect-claude']"));
  }
  assert.deepEqual(acted, [["find", "codex"], ["sign-in", "claude"], ["find", "codex"], ["sign-in", "claude"]]);
});

// N6: "Accept" in a room's Work tab sends the status the service takes.
test('the room Work tab accepts a delivery', async t => {
  // A room has two agents or more.
  const state = await makePlanFixture(t, { count: 2 });
  state.context.ledger = openLedger({ store: state.store, paths: state.context.paths, now: state.context.now, machine: state.machine });
  await postChat(state.context, state.cluster.chatId, { body: 'Build the requested cart.' });
  state.input.expectedChatRevision = (await import('../engine/service/projection.mjs').then(module => module.readDetail(state.context, 'chats', state.cluster.chatId))).revision;
  const plan = await createPlan(state.context, state.input);
  const credentials = createCredentialStore({ now: state.context.now });
  state.context.settingsOwner = createSettingsOwner({ ...state.context, probeAgents: async () => ({}) });
  const server = await createHttpServer({ ...state.context, credentials }); state.context.bus = server.bus;
  const token = credentials.issue({ audience: 'desktop', capabilities: DESKTOP.filter(capability => capability !== 'viewer.write') }).token;
  const desktop = await bootWithFetch(`http://127.0.0.1:${server.port}/#session=${token}`, 1440, fetch, { clock: state.context.now });
  t.after(async () => { dispose(desktop.app); await server.close(); });
  await waitFor(() => desktop.app.unitList?.catalog?.length && desktop.app.activeHandlers, 'The actual core tree did not load.');
  desktop.app.startDialog?.dialog.close();
  const started = await startPlan(state.context, plan.id, { confirmed: true, expectedRevision: plan.revision }); await drainRunLaunches(state.context);
  const run = await readRun(state.context, started.runId);
  const actor = { ...state.context, principal: { audience: 'agent', unitId: state.units[0].id, sessionId: run.attempts[0].sessionId } };
  // The agent delivers its task: it waits for the person's review.
  const { changeStatus, loadTask } = await import('../engine/service/tasks.mjs');
  const opened = await loadTask(state.context, state.taskId);
  await changeStatus(actor, state.taskId, { status: 'review', expectedRevision: opened.revision, note: 'Delivered.' });
  await loadSnapshot(desktop.app.store, desktop.app.api);
  await refreshPlan(desktop.app.planController, plan.id, run.id);
  desktop.app.activeHandlers.onActivate({ kind: 'cluster', groupId: state.cluster.id }, 'single');
  await waitFor(() => desktop.root.querySelector('[data-action="room-work"]'), 'The room tabs did not open.');
  click(desktop.root.querySelector('[data-action="room-work"]'));
  await waitFor(() => desktop.root.querySelector('[data-action="room-review-accept"]'), 'The delivery did not appear in Work.');
  const review = [...desktop.app.store.indexes.tasks.values()].find(task => task.status === 'review');
  click(desktop.root.querySelector('[data-action="room-review-accept"]'));
  let status = review.status;
  for (const deadline = Date.now() + 20000; status !== 'done' && Date.now() < deadline; await delay(50)) status = (await loadTask(state.context, review.id)).status;
  assert.equal(status, 'done');
});

test("Lyra with its grant pending or revoked says so wherever Settings shows it, never Ready", () => {
  const { document } = createTestDocument(1440);
  const lyra = availability => ({ id: "lyra", name: "Lyra", version: null, found: true, mode: "on-demand", availability, cli: { state: "missing", changes: 0 }, app: { name: "Lyra", state: "available" } });
  const render = (availability, language) => renderSettings(document, { tab: "agents", machine: "DESKTOP", localMachine: "DESKTOP", language, canWrite: true, canRevoke: true,
    agents: { items: [lyra(availability)], reportedAt: "2026-11-29T13:31:00.000Z" }, permissions: { unitGrants: [], agentPermissions: [] } }, (key, values) => text(language, key, values), {});
  for (const [availability, en, es] of [["lyra_pending", "Pending", "Pendiente"], ["lyra_revoked", "Revoked", "Revocado"]]) {
    for (const [language, word] of [["en", en], ["es", es]]) {
      const view = render(availability, language);
      const summary = view.querySelectorAll(".settings-summary-row").find(row => row.querySelector("strong").textContent === "Lyra");
      assert.equal(summary.children[2].textContent, word, `${availability} ${language} summary`);
      assert.equal(summary.children[2].className, "", "it is not drawn as connected");
      const row = view.querySelector("[data-agent='lyra']");
      assert.equal(nodeText(row.querySelector(".settings-agent-cli")).trim(), word, `${availability} ${language} list`);
      assert.equal(row.querySelector("[data-action='settings-review-lyra']"), null);
    }
  }
});

test('a final hook gets toast(spec) and a kind on header and conversationMenu, for an agent and for a room', async t => {
  const { finalHook, setFinalHook } = await import('../gui/app/final-hooks.mjs');
  const kept = { header: finalHook('header'), menu: finalHook('conversationMenu') };
  t.after(() => { setFinalHook('header', kept.header); setFinalHook('conversationMenu', kept.menu); });
  const headers = [], menus = [];
  setFinalHook('header', (node, ctx) => { headers.push(ctx); return node; });
  setFinalHook('conversationMenu', (items, ctx) => { menus.push(ctx); return items; });
  const fixture = await createGuiFixture(withProject()); t.after(() => fixture.close());
  const desktop = await bootApp(fixture.desktopUrl, 1440, []); t.after(() => dispose(desktop.app));
  const { app, root } = desktop;
  await waitFor(() => headers.some(ctx => ctx.kind === 'agent'), 'The agent header did not reach the hook.');
  const agent = headers.find(ctx => ctx.kind === 'agent');
  assert.equal(typeof agent.toast, 'function');
  // Board change (P13, board 4-02e): the context also carries openFolder(path), which the folder chip's menu calls.
  assert.deepEqual(Object.keys(agent).sort(), ['api', 'chat', 'document', 'kind', 'language', 'openFolder', 'rerender', 'session', 'toast', 'unit']);
  // toast(spec) is the app's own result toast: its words, a second line, and an Undo that runs the given function.
  let undone = 0;
  agent.toast({ title: 'Seed catalogue restored.', detail: 'Added 40 species.', undo: async () => { undone += 1; } });
  const shown = root.querySelector('[data-map-toast]');
  assert.ok(shown, 'the toast is drawn at once');
  assert.match(nodeText(shown), /Seed catalogue restored\./);
  assert.match(nodeText(shown), /Added 40 species\./);
  click(root.querySelector('[data-action="map-undo"]'));
  await waitFor(() => undone === 1, 'Undo did not run the given function.');
  agent.toast({ title: 'Plain.' });
  assert.equal(root.querySelector('[data-map-toast]').querySelector('[data-action="map-undo"]'), null, 'no undo, no Undo button');
  // A string is the title (P2 says "<name> restored." this way): the same toast, no detail, no Undo.
  agent.toast('Builder restored.');
  const named = root.querySelectorAll('[data-map-toast]').at(-1);
  assert.match(nodeText(named), /Builder restored./);
  assert.equal(named.querySelector('[data-action="map-undo"]'), null, 'a string has no Undo');
  // The agent's More menu goes through the hook with kind 'agent'.
  if (root.querySelector('[data-action="agent-more"]')) { click(root.querySelector('[data-action="agent-more"]')); assert.ok(menus.some(ctx => ctx.kind === 'agent')); }
  // A room: its header and its More menu carry kind 'room', no unit and no session.
  const members = ['project:shop:executor-shop', 'env:web:overlord-web', 'project:blog:executor-shop'];
  const group = (await createGroup(apiFrom(fixture.desktopUrl), 'Checkout launch', members)).data;
  await waitFor(() => root.querySelector(`[data-conversation="chat:${group.chatId}"]`), 'The room was not listed.');
  click(root.querySelector(`[data-conversation="chat:${group.chatId}"]`));
  await waitFor(() => headers.some(ctx => ctx.kind === 'room'), 'The room header did not reach the hook.');
  const room = headers.findLast(ctx => ctx.kind === 'room');
  assert.equal(room.unit, null); assert.equal(room.session, null); assert.equal(typeof room.toast, 'function');
  clickAction(root, 'room-more');
  if (!menus.some(ctx => ctx.kind === 'room')) { app.thread.chat.started = true; renderShell(app); clickAction(root, 'room-more'); }
  assert.ok(menus.some(ctx => ctx.kind === 'room' && ctx.unit === null), 'the room More menu went through the hook');
});
