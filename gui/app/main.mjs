import {
  answerApproval,
  canAccept,
  canSendBack,
  changeTaskStatus,
  connectUnits,
  deleteBoard,
  removeUnit,
  setUnitAlias,
  undoChange,
  revokeGrant,
  startSession,
  stopSession,
  undoTask,
} from "./actions.mjs";
import {
  applyMessageRead,
  authoredMessages,
  canMarkMailbox,
  createThread,
  incomingMessage,
  loadMailboxMessage,
  loadMessages,
  manageChat,
  markMailboxRead,
  measureVisible,
  messageWindow,
  MESSAGE_WINDOW,
  findDirectChat,
  openDirectChat,
  openGroupChat,
  postMessage,
  retryMessage,
  retainThreadViewport,
  sentLineState,
  queuedBehindTurn,
  postVisibleReads,
  updateNearBottom,
  uploadChatImage,
} from "./chats.mjs";
import { IMAGE_MAX_BYTES, IMAGE_TYPES, appendMessageText, galleryState, messageParts, plainLine, previewLine, renderActions, renderAttachDialog, renderConsole, renderGallery, renderPendingParts, renderShots } from "./chat-media.mjs";
import { openSketches, renderSketch, sketchBoard, sketchName, sketchText, sketchWords } from "./sketch.mjs";
import { disposeWidgets, inlineWidget, parkWidgets, restoreWidgets, sentFromWidget } from "./widgets.mjs";
import { createWidgetLayer, floatingParts } from "./widget-windows.mjs";
import { reconcileAccess, renderFileCard, saveWidgetFile } from "./widget-access.mjs";
import { ApiError, clearCredentials, createApi, createOperation, dispose as disposeApi, fetchAsset, forgetSession, operationId, perform, request } from "./api.mjs";
import { applyLookTokens } from "./looks.mjs";
import { clusterGlyph, element, icon, labelDialog, labeledField, pathIcon, progressMark, restoreRunning, restoreScrollTop, runAction, showDialog, showError, skeletonMark } from "./components.mjs";
import { activateUnit, buildHierarchy, closeContextMenu, collapseNewClusters, displayName, flattenVisibleHierarchy, hierarchyDisclosure, hierarchyIcon, listedWorktrees, openContextMenu, pathFolder, readableIdentity, revealGroup, toggleGroup, unitDisplayName, unitRoleName, unitsForTree, upperFirst } from "./hierarchy.mjs";
import { checkoutFacts, openTaskDetail, renderApproval, renderGrants, renderMachine, renderSession, renderTask, renderUnit, renderWaiting, requestBrief } from "./inspector.mjs";
import { cardinal, formatClock, formatNumber, formatRecent, formatShortDate, formatShortTime, lookError, text } from "./i18n.mjs";
import { collectPages, createPagedList, loadAll, loadNext, reloadList, renderWindow, setQuery } from "./lists.mjs";
import { adoptInitialLayout, applyCanvasEvent, applyRemoteLayout, centerUnit, createMap, keepLocalPosition, renderMap, retrySavedLayout, settlePositions, useIncomingPosition } from "./map.mjs";
import { conversationRows, renderConversationList } from './conversation-list.mjs';
import { addressedTo, alsoReadIn, answerLine, insertMention, isRoom, mentionChoices, mentionQuery, mentionsIn, placeMentionPicker, renderAlsoRead, renderAnswerLine, renderMentionPicker, renderPassLine, renderProviderOffer, renderReadBy, renderRoomHeader,
  renderRoomMembers, renderTeamCard, renderRoomTabs, renderRoomWork, renderSegments, roomAsks, roomLeader, roomListRows, roomMembers, roomText } from './room-view.mjs';
import { renderConversationHeader, renderWorkspace as renderConversationWorkspace } from './workspace.mjs';
import { dispose as disposeEmbed, publishDirty, publishReady, startEmbedChannel } from "./embed.mjs";
import { disposeEmbeddedApps, embeddedName, embeddedOpenMode, forwardEmbeddedEvent, openBrowserApp, renderEmbeddedApp, startEmbeddedApps, syncEmbeddedApp } from "./embedded-apps.mjs";
import { logout } from "./phone.mjs";
import { createSettingsAccount } from './settings-account.mjs';
import { applyAgent, applyIssueChange, applyServiceBeat, applySettingsRead, applySyncSnapshot, armExpiry, clearGrant, LOOK_IDS, noteHomeChange, previewAgent, renderClientReview, renderReviewAll, renderSettings, saveSettings } from "./settings.mjs";
import { acceptStreamEvent, createStore, isAfterCursor, loadResource, loadSnapshot } from "./state.mjs";
import { close as closeStream, resetCredentials, synchronize } from "./stream.mjs";
import * as startApi from './start-api.mjs';
import { STALE_CODES, agentOptions, defaultSelection, holdChoice, joinPending, readHeldChoice, releaseHeldChoice, renderFirstOpen, renderOffers } from './start-api.mjs';
import { roleLabel, startText } from './start-copy.mjs';
import { conversationErrorKey, conversationReady, conversationRequest, fillConversationModel, isStaleConversation, newConversationModel, openCreatedConversation, placeMenu, renderConversationDialog, selectedAgent, selectedRole, selectedWorks } from './conversation-dialog.mjs';
import { acceptedRepositoryCluster, catalogLabel, clientLabel, clusterLead, customRoleProblems, initialRunsIn, repositorySelection, renderAgentForm, renderClusterForm, renderRunsInPicker, runsInLabel, startDialog, supervisedClient } from './clusters.mjs';
import { renderAgentHeader, renderCluster, renderClusterChanges, renderClusterDetails } from './inspector.mjs';
import { renderProjectPanel } from './project-panel.mjs';
import { foldersNote, renderAgentFolders, renderPendingPanel } from './agent-details.mjs';
import { fitMap, flyToCluster, isCollapsed, toggleCollapsed } from './map.mjs';
import { changeContext, createSessionView, loadSessionView, loadTranscriptPage, renderContext, renderSessionTabs, renderSessionWork, renderStartedWith } from './session-work.mjs';
import { appendSessions, draftConversation, liveOf, patchFolders as startSessionFolders, pendingSetup, placeSessionLists, startUnitSession } from './session-view.mjs';
import { liveRowText, sessionText } from './session-copy.mjs';
import { PLAN_TASK_LIMIT, controlPlan, createPlanController, loadChatPlans, planBranch, planCardModel, refreshPlan, renderControlledPlan, runPlan, savePlanDraft, tasksFromVoidText } from './plan-controller.mjs';
import { planChatModel, renderChatPlan } from './plan-chat-view.mjs';
import { createAddController, openAdd, disposeAdd } from './add-controller.mjs';
import { addText } from './add-view.mjs';
import { getAdditions, removeAddition } from './add-api.mjs';
import { createQueue } from './queue.mjs';
import { encodeHomeQr } from './qr.mjs';
import { renderQr } from './qr-render.mjs';
import { askStack, askText, clockText, conflictTitle, renderAskRecord, renderConflictAsk, renderJoinAsk, renderNativeAsk, renderWaitingAsks } from './ask-card.mjs';
import { renderCopiesOffer, renderCopyConflict, renderGitOffer } from './copies-view.mjs';
import { bannerToast, confirmIrreversible, liveToasts, noticeText, pickBanner, renderToast, resultUntil, systemNotice, trayCounts } from './notices.mjs';
import { listText } from './list-copy.mjs';
import { renderSweepPanel, sweepCount, sweepText } from './stop-all-view.mjs';
import { computerOnly, phoneNote, phoneText, phoneWaitingRows, renderComputerOnly, renderPhoneBar, renderPhoneHeader, renderPhoneOffline, renderPhonePairing, renderPhoneTabs, renderPhoneWaiting } from './phone-view.mjs';
import { applyFinal, finalHook } from './final-hooks.mjs';
import { fillSetup, renderSetupBlock, setupChoice, setupModel, setupReady } from './session-setup.mjs';
import './history-view.mjs';
import { noteCheckEvent } from './checks-view.mjs';
import './model-chip.mjs';
import { settingsDevices, awayLine, deviceText, entryStep, hostTakenToast, machineAway, machinePreview, notAnsweringText, putOutSpec, renderJoinEnded, renderJoinImporting, renderJoinOffer, renderJoinRecord, renderJoinWaiting, runsOnText } from './devices-view.mjs';

// A hook point (final-hooks.mjs): with no hook registered the node comes back as it was, and no context is built. A hook receives
// the document, the language, the api, the unit, chat and session in view (null when there is none), rerender(), toast(spec) and,
// on 'header' and 'conversationMenu', kind: 'agent' or 'room', and openFolder(path), which shows a folder in the computer's explorer.
// toast(spec) shows the app's own result toast (the one of showMapToast, bottom right, leaves after 6 s):
//   spec = { title: string, detail?: string, undo?: async (record) => void, until?: number }, or just the title as a string
//   title is its words, detail a second line, undo (when given) adds an Undo button that runs it for 10 s, until is an epoch time in
//   ms that shortens the stay. The shell is drawn again at once.
function finalHooked(app, name, node, view = {}) {
  if (!finalHook(name)) return node;
  const unit = 'unit' in view ? view.unit : inspectorAgent(app);
  const chat = 'chat' in view ? view.chat : app.thread?.chat;
  const session = 'session' in view ? view.session : unit ? sessionForUnit(app, unit.id) : null;
  const toast = given => {
    const spec = typeof given === 'string' ? { title: given } : given;
    showMapToast(app, String(spec?.title ?? spec?.label ?? ''), typeof spec?.undo === 'function' ? spec.undo : null, typeof spec?.until === 'number' ? spec.until : null, typeof spec?.detail === 'string' ? spec.detail : '');
    if (!app.disposed) renderShell(app);
  };
  // openFolder(path) shows a folder in the computer's file explorer through the desktop host (the folder chip's menu, board 4-02e);
  // it answers false when the window has no host that can.
  const openFolder = path => { try { return typeof app.embeddedHost?.openFolder === 'function' ? app.embeddedHost.openFolder(path) : false; } catch { return false; } };
  return applyFinal(name, node, { document: app.root.ownerDocument, language: app.language, api: app.api, unit: unit ?? null, chat: chat ?? null, session: session ?? null, rerender: () => renderShell(app), toast, openFolder,
    ...(view.kind ? { kind: view.kind } : {}), ...(view.setup ? { setup: true } : {}) });
}

const DESKTOP_MODES = ["map", "blueprint", "document"];
// Pixels from the top of a conversation at which its earlier messages start loading.
const OLDER_EDGE = 120;
const BAR_MODES = ["map", "blueprint", "document"];
// The clock of the board's Pending button and the three dots of its menu (dv-kit.mjs, P.clock and P.more).
const MORE_GLYPH = "M5 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0M17 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0";
const PENDING_GLYPH = "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 7v5l3 2";
// The marks of the board's Map menus (dv-kit.mjs P.open, P.info, P.trash, P.edit, P.chevup, P.move, P.stop, P.right) that the shared icon set lacks.
const MENU_PATHS = { open: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6", info: "M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 8v.01", trash: "M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13",
  edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4", pin: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7", chevup: "M6 15l6-6 6 6", chevdown: "M6 9l6 6 6-6", move: "M4 12h13M13 8l4 4-4 4M20 5v14", stop: "M7 7h10v10H7z", right: "M9 6l6 6-6 6",
  archive: "M4 5h16v4H4zM6 9v10h12V9M10 13h4", check: "M5 12l4.5 4.5L19 7", folder: "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", chats: "M5 5h14v11H10l-5 4z" };
// The phone has two tabs, Chats and Waiting (B21e); the Hierarchy and the map stay on the computer.
const PHONE_MODES = ['chats', 'waiting'];
const RECOVERY_COPY = {
  reconnecting: ['Reconnecting to the service. What you do is kept and sent when it answers.', 'Reconectando con el servicio. Las acciones se conservan y se envían cuando responde.'],
  reconnectingTitle: ['Reconnecting to the service', 'Reconectando con el servicio'],
  reconnectingDetail: ['What you do is kept and sent when it answers.', 'Las acciones se conservan y se envían cuando responde.'],
  retry: ['Retry now', 'Reintentar ahora'],
  stopped: ['The ONEM1ND service stopped on {machine}.', 'El servicio de ONEM1ND se detuvo en {machine}.'],
  stoppedTitle: ['The ONEM1ND service stopped on {machine}', 'El servicio de ONEM1ND se detuvo en {machine}'],
  stoppedDetail: ['Nothing runs until it starts again. Messages written now are kept and sent then.', 'Nada se ejecuta hasta que vuelva a iniciar. Los mensajes escritos ahora se conservan y se envían entonces.'],
  unavailableTitle: ['The service connection could not be restored', 'No se pudo restablecer la conexión con el servicio'],
  unavailableDetail: ['The work is kept. Details says how to start it again.', 'El trabajo se conserva. Detalles indica cómo volver a iniciarlo.'],
  details: ['Details', 'Detalles'],
  restart: ['Restart', 'Reiniciar'],
  instructions: ['Reopen ONEM1ND on this device, or run: {command}', 'Volver a abrir ONEM1ND en este dispositivo o ejecutar: {command}'],
  unavailable: ['The service connection could not be restored. Your work is kept.', 'No se pudo restablecer la conexión con el servicio. El trabajo se conserva.'],
};

function recoveryText(app, key, variables = {}) {
  return RECOVERY_COPY[key][app.language === 'es' ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(variables[name] ?? ''));
}

async function loadRecoveryBridge(app) {
  if (app.recovery || app.store.audience === 'phone') return;
  try {
    const result = await request(app.api, 'GET', '/viewer/recovery');
    if (!result.data.origin || !result.data.token) return;
    const origin = new URL(result.data.origin);
    if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || !origin.port || origin.href !== `${origin.origin}/`) return;
    const token = result.data.token;
    const call = async (path, method = 'GET') => {
      const response = await app.api.fetch(`${origin.origin}${path}`, { method, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json',
          ...(typeof document === 'undefined' ? { Origin: app.api.location.origin } : {}) }, ...(method === 'POST' ? { body: '{}' } : {}) });
      const body = await response.json();
      if (!response.ok) throw new ApiError(response.status, body.error?.code ?? 'service_unavailable', recoveryText(app, 'unavailable'));
      return body;
    };
    app.recovery = { serviceStatus: () => call('/status'), recoverService: () => call('/recover', 'POST') };
  } catch { /* Hosts without a recovery bridge keep the existing launcher instructions. */ }
}

function startServiceStream(app) {
  return synchronize(app.api, app.store, {
    cursor: () => app.store.cursor,
    onEvent: event => onStream(app, event),
    reauthenticate: () => app.layout !== 'phone' && app.recovery ? recoverSession(app) : false,
    onState: state => {
      if (state.state === 'reconnecting' || state.error === 'reconnect_exhausted') verifyServiceStatus(app);
      if (!app.disposed && !app.bootFailed && app.layout !== 'unknown') renderShell(app);
    },
  });
}

async function verifyServiceStatus(app) {
  if (!app.recovery || app.checkingService || app.recoveryPending || app.disposed) return;
  app.checkingService = true;
  try {
    const result = await app.recovery.serviceStatus();
    if (app.disposed) return;
    app.serviceStopped = result.state === 'stopped';
    if (app.serviceStopped) closeStream(app.api.live);
  } catch (error) { app.recoveryError = error; }
  finally { app.checkingService = false; if (!app.disposed) renderShell(app); }
}

async function recoverSession(app) {
  if (!app.recovery || app.layout === 'phone' || app.disposed) return false;
  if (app.recoveryPending) return app.recoveryPending;
  app.recoveryPending = (async () => {
    captureInputs(app);
    try {
      const session = await app.recovery.recoverService();
      if (app.disposed) return false;
      resetCredentials(app.api, app.store, session);
      app.serviceStopped = false;
      app.recoveryError = null;
      app.bootFailed = false;
      app.bootReading = false;
      disposeEmbed(app.embed); app.embed = null;
      clearGrant(homeState(app));
      await loadSnapshot(app.store, app.api);
      await loadPresentation(app, { keepShell: true });
      startOwnEmbed(app);
      startServiceStream(app);
      return true;
    } catch (error) {
      app.recoveryError = error;
      if (!app.disposed) renderShell(app);
      return false;
    }
  })().finally(() => { app.recoveryPending = null; if (!app.disposed) renderShell(app); });
  return app.recoveryPending;
}

const OPENING_COPY = {
  reading: ["Reading the M1ND", "Leyendo la M1ND"],
  failure: ["The M1ND cannot be read", "No se puede leer la M1ND"],
  chooseFolder: ["Choose folder", "Elegir carpeta"],
  noUnits: ["No units yet", "Todavía no hay unidades"],
  first: ["The Overseer comes first; create it from the inspector.", "Crear primero el Overseer desde el inspector."],
  empty: ["Your M1ND is empty", "La M1ND está vacía"],
  coordinates: ["The Overseer coordinates every other unit. Create it first; then add Overlords and Executors from the Map.", "El Overseer coordina las demás unidades. Crearlo primero y agregar después Overlords y Executors desde el Mapa."],
  create: ["Overseer", "Overseer"],
  timeout: ["{path} did not answer in 30 s. The drive may be offline, or another program may hold the folder.", "{path} no respondió en 30 s. La unidad puede estar desconectada o la carpeta puede estar bloqueada por otro programa."],
  counts: ["{units} units, {groups} groups, {chats} chats, {boards} boards", "{units} unidades, {groups} grupos, {chats} chats, {boards} tableros"],
  connecting: ["Connecting to the service", "Conectando con el servicio"],
  read: ["Reading", "Leyendo"],
  notRead: ["M1ND not read", "M1ND sin leer"],
  stoppedTitle: ["The service stopped", "El servicio se detuvo"],
  stopped: ["ONEM1ND is not answering on this device. Reopen ONEM1ND, or run: {command}", "ONEM1ND no responde en este dispositivo. Volver a abrir ONEM1ND o ejecutar: {command}"],
};

function openingText(app, key, variables = {}) {
  return OPENING_COPY[key][app.language === "es" ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(variables[name] ?? ""));
}

const SEND_COPY = {
  sending: ["Sending", "Enviando"],
  deliveredReceipt: ["Delivered {time}", "Entregado {time}"],
  queuedReceipt: ["Queued", "En cola"],
  readReceipt: ["Read {time}", "Leído {time}"],
  storedReceipt: ["Sent, awaiting delivery", "Enviado, pendiente de entrega"],
  notConfirmed: ["Not confirmed: the service did not answer in 10 s.", "Sin confirmar: el servicio no respondió en 10 s."],
  retryHint: ["Retry sends the same message once; it is never sent twice", "Reintentar envía el mismo mensaje una sola vez, sin duplicarlo"],
  takingLonger: ["Taking longer than usual", "Está tardando más de lo habitual"],
  waiting: ["The service has not answered for {seconds} s. It stops waiting at 30 s and offers Retry.", "El servicio no respondió durante {seconds} s. La espera termina a los 30 s y permite reintentar."],
};

function sendText(app, key, variables = {}) {
  return SEND_COPY[key][app.language === "es" ? 1 : 0].replace(/\{(\w+)\}/g, (_, name) => String(variables[name] ?? ""));
}

export function presentation(viewer, settings) {
  return {
    look: viewer?.look ?? settings?.look ?? "modern",
    language: viewer?.language ?? settings?.language ?? "en",
  };
}

// The opening and pairing frames render before /settings and /viewer answer. A language this viewer
// already kept is used; otherwise the browser's first language, Spanish when that is es-*.
export function knownLanguage(storage, languages) {
  let stored = null;
  try { stored = storage?.getItem?.("hivem1nd:language") ?? null; } catch { stored = null; } // Compatibility: retain persisted viewer preferences and the preload bridge identity.
  if (stored === "es" || stored === "en") return stored;
  const first = String(Array.isArray(languages) ? languages[0] ?? "" : "").toLowerCase();
  return first.startsWith("es") ? "es" : "en";
}

function browserLanguages(env, document) {
  const languages = env?.navigator?.languages ?? document?.defaultView?.navigator?.languages;
  return Array.isArray(languages) ? languages : [];
}

function knownLook(app, look) {
  return LOOK_IDS.includes(look) || (app.importedLooks ?? []).some((item) => item.id === look);
}

function paintLookTokens(app) {
  const root = app.root?.ownerDocument?.documentElement;
  if (!root) return;
  const imported = (app.importedLooks ?? []).find((item) => item.id === app.look);
  applyLookTokens(root, imported?.tokens ?? null);
}

function applyChoice(app, choice) {
  app.look = knownLook(app, choice.look) ? choice.look : "modern";
  app.language = choice.language === "es" ? "es" : "en";
  paintLookTokens(app);
  try { app.startStorage?.setItem("hivem1nd:language", app.language); } catch { /* Storage can be unavailable in a private viewer. */ } // Compatibility: retain persisted viewer preferences and the preload bridge identity.
}

export function shellLayout(capabilities, audience) {
  if (audience === "phone") return "phone";
  if (!capabilities?.length) return "unknown";
  const names = new Set(capabilities);
  return names.has("viewer.write") || names.has("layout.write") ? "desktop" : "phone";
}

// The tab's own storage, when the browser allows it.
function tabStorage(env) {
  try { return env.sessionStorage ?? null; } catch { return null; }
}

export async function mount(root, env = globalThis) {
  const document = root.ownerDocument;
  const api = createApi({
    location: env.location ?? globalThis.location,
    history: env.history ?? globalThis.history,
    fetch: env.fetch,
    clock: env.clock,
    storage: tabStorage(env),
  });
  const store = createStore();
  const app = {
    root,
    api,
    store,
    mode: "map",
    tab: "hierarchy",
    look: "modern",
    language: "en",
    layout: "unknown",
    inspectorOpen: false,
    sync: "local",
    disposed: false,
    hierarchy: { shown: new Map(), collapsed: new Set() },
    restoreSearch: false,
    bootReading: Boolean(api.token),
    selectedFolder: env.mindPath ?? new URLSearchParams(api.location.search ?? "").get("mind") ?? "",
    chooseFolder: env.chooseFolder ?? null,
    embeddedHost: env.hivem1nd ?? globalThis.hivem1nd ?? null,
    openExternalApp: env.openExternalApp ?? null,
    startStorage: env.storage ?? viewStorage(document),
    recovery: env.recovery ?? ((env.hivem1nd ?? globalThis.hivem1nd)?.recoverService ? (env.hivem1nd ?? globalThis.hivem1nd) : null), // Compatibility: retain persisted viewer preferences and the preload bridge identity.
  };
  startEmbeddedApps(app, () => renderShell(app));
  // Slow actions run here in the background, one after another; their notices and the bell's list draw from it.
  app.queue = createQueue({ now: () => api.now(), onChange: () => {
    // While deletions run, the lists are read once at the end instead of after every change they announce: each read
    // rebuilt the whole view and made the next deletion wait for it.
    store.deferViewRefresh = deletionRunning(app);
    if (app.disposed || app.layout === 'unknown') return;
    if (app.rendering) queueMicrotask(() => { if (!app.disposed) renderShell(app); }); else renderShell(app);
  } });
  const view = root.ownerDocument.defaultView;
  // The last input decides how a menu opens (openFinalMenu): a pointer press, or a key.
  view?.addEventListener?.("pointerdown", () => { app.inputMode = "pointer"; }, true);
  view?.addEventListener?.("keydown", () => { app.inputMode = "keyboard"; }, true);
  // Where the pointer is, for Esc: it stops the run of the chat under it (board 4-03j).
  view?.addEventListener?.("pointermove", (event) => { app.pointerAt = { x: event.clientX, y: event.clientY }; }, true);
  view?.addEventListener?.("keydown", (event) => onEscapeKey(app, event));
  view?.addEventListener?.("keydown", (event) => onPickKey(app, event));
  root.addEventListener("click", (event) => closeBarPanels(app, event));
  root.addEventListener("keydown", (event) => {
    if (event.key !== "F2" || app.layout === "phone" || event.target?.closest?.("input, textarea")) return;
    const row = app.activeRows?.find((item) => item.id === event.target?.closest?.("[data-id]")?.getAttribute("data-id"));
    const id = row?.unit?.id ?? app.store.selected.unitId;
    if (id && !app.aliasEdit) { event.preventDefault?.(); beginAlias(app, id, row?.id); }
  });
  // A wheel, a touch drag or a scroll the shell did not cause itself marks the person as scrolling. A redraw sets the
  // scroll positions back, which fires scroll events of its own just after it.
  const scrolling = (event) => {
    if (document.hidden || (event.type === "scroll" && scrollClock() - (app.paintedAt ?? 0) < 150)) return;
    app.scrollingUntil = scrollClock() + SCROLL_QUIET_MS;
  };
  for (const type of ["wheel", "touchmove", "scroll"]) root.addEventListener?.(type, scrolling, { capture: true, passive: true });
  app.language = knownLanguage(app.startStorage, browserLanguages(env, document));
  restoreOpeningView(app);
  renderStatus(app, "loading");
  if (!api.token) {
    renderSignedOut(app);
    return app;
  }
  return bootSession(app, null, env);
}

async function bootSession(app, credential, env = {}) {
  if (credential) {
    app.api.token = credential.token;
    app.store.capabilities = credential.capabilities ?? [];
    app.store.audience = credential.audience ?? null;
    app.store.expiresAt = credential.expiresAt ?? null;
    app.store.signedOut = null;
  }
  if (app.store.audience === "phone") {
    app.phoneEnded = false;
    clearTimeout(app.phoneExpiryTimer);
    const remaining = Date.parse(app.store.expiresAt) - (app.api.homeReadAt ?? app.api.now());
    if (Number.isFinite(remaining)) {
      app.phoneExpiryTimer = setTimeout(() => { endPhoneAccess(app); renderSignedOut(app); }, Math.max(0, remaining));
      app.phoneExpiryTimer.unref?.();
    }
    app.mode = "hierarchy";
    app.tab = "chats";
  }
  if (Number.isFinite(env.readyBudgetMs)) app.readyBudgetMs = env.readyBudgetMs;
  return runBoot(app);
}

async function runBoot(app) {
  if (app.disposed || app.bootRetrying) return app;
  app.bootRetrying = true;
  app.bootFailed = false;
  app.bootStopped = false;
  app.bootSettled = false;
  app.bootReading = true;
  app.bootError = null;
  if (!app.selectedFolder && app.store.audience !== "phone") {
    request(app.api, "GET", "/viewer/folder", { deadlineMs: 30000 }).then((result) => {
      app.selectedFolder = result.data.mindPath;
      if (!app.disposed && app.bootFailed) renderShell(app);
    }).catch(() => {});
  }
  loadRecoveryBridge(app);
  startServiceStream(app);
  try {
    await loadSnapshot(app.store, { ...app.api, deadlineMs: 30000 });
    rememberOpeningView(app);
    if (!app.disposed && !app.bootFailed && app.bootReading && app.layout !== "phone") renderShell(app);
    if (app.disposed || app.bootFailed) return app;
    if (!app.disposed && !app.store.capabilities?.length) armBootDeadline(app, app.readyBudgetMs);
    // The first view is enough to draw the shell, the Map and the lists. Settings, the viewer, the lists and the folder
    // reports then arrive in parallel and each fills its own part; a slow or failed one never takes the screen back.
    const early = shellLayout(app.store.capabilities, app.store.audience) === "desktop";
    if (early) {
      app.layout = "desktop";
      app.store.audience ??= app.layout;
      createLists(app);
      app.bootReading = false;
      app.bootSettled = true;
      clearTimeout(app.readyTimer);
      app.readyTimer = null;
      publish(app);
    }
    const presentation = loadPresentation(app).catch((error) => {
      if (!early || error?.status === 401) throw error;
      app.presentationError = error;
      retryPresentation(app, 1);
    });
    if (!early) await presentation;
    if (app.disposed || app.bootFailed) return app;
    // The capabilities come with the stream's ready event, and that event reads the presentation again. When it arrived after the
    // first view, the boot waited for its own presentation read, which the newer one can replace before it sets the layout: the layout
    // then follows the capabilities already known, so the lists and the first open's reports are not skipped (B16, the first open
    // that never showed its agent choice). If they are still unknown, the ready event catches the first open up (see firstOpenMissed).
    if (app.layout === 'unknown') {
      app.layout = shellLayout(app.store.capabilities, app.store.audience);
      if (app.layout !== 'unknown') app.store.audience ??= app.layout;
    }
    app.firstOpenMissed = app.layout === 'unknown';
    const lists = early ? loadListData(app) : loadLists(app);
    const reports = app.layout === 'desktop' ? loadStartReports(app) : Promise.resolve();
    // The first open needs only the presentation, the agents (is there an Overseer) and the start reports (which agent can run it).
    // A slow read it does not need (the asks, the waiting list, the accounts found) never holds the agent choice back.
    if (app.layout === 'desktop') Promise.all([presentation, app.unitListLoad, reports]).then(() => { if (!app.disposed && !app.bootFailed) settleOnboarding(app); }, () => {});
    await Promise.all([presentation, lists, reports]);
    if (app.disposed || app.bootFailed) return app;
    // The accounts found are offered in the Overseer's conversation, after the one agent choice; nothing opens a window.
    if (app.layout === 'desktop') await loadAccountOffers(app);
    settleOnboarding(app);
    startOwnEmbed(app);
  } catch (error) {
    if (!app.disposed) {
      if (error?.status === 401) forgetSession(app.api);
      app.bootFailed = true;
      clearTimeout(app.readyTimer);
      renderFailure(app, error);
    }
  } finally {
    app.bootRetrying = false;
  }
  return app;
}

function resumeBoot(app) {
  if (app.disposed || app.bootRetrying || !app.api?.token || app.api.closed) return;
  app.bootFailed = false;
  app.bootError = null;
  renderStatus(app, "loading");
  return runBoot(app);
}

function armBootDeadline(app, budgetMs) {
  clearTimeout(app.readyTimer);
  const budget = Number.isFinite(budgetMs) ? budgetMs : 30000;
  const timer = setTimeout(() => {
    if (app.disposed || app.bootSettled || app.bootFailed || app.layout !== "unknown" || app.store.capabilities?.length) return;
    app.bootFailed = true;
    renderFailure(app, new ApiError(0, "timeout", "The event stream timed out."));
  }, budget);
  timer.unref?.();
  app.readyTimer = timer;
}

function startOwnEmbed(app) {
  if (app.embed || app.disposed) return;
  const viewer = app.store.viewer;
  if (app.store.audience === "phone" || !viewer?.embedded || !viewer.hostOrigin) return;
  if (!app.store.capabilities.includes("viewer.write")) return;
  const transport = app.root.ownerDocument.defaultView;
  app.embed = startEmbedChannel({
    ...viewer,
    capabilities: app.store.capabilities,
  }, {
    patchViewer: (body) => patchOwnViewer(app, body),
    logout: () => logoutOwnViewer(app),
  }, transport);
  publishReady(app.embed);
}

async function patchOwnViewer(app, body, retained = null) {
  const operation = retained ?? createOperation({ method: "PATCH", path: "/viewer", body });
  const result = await request(app.api, "PATCH", "/viewer", { operation });
  app.store.viewer = { ...app.store.viewer, ...result.data };
  applyChoice(app, presentation(app.store.viewer, app.store.settings?.settings));
  if (!app.disposed) renderShell(app);
  return result;
}

async function logoutOwnViewer(app) {
  disposeEmbed(app.embed);
  app.embed = null;
  if (app.homeState?.expiryTimer != null) clearTimeout(app.homeState.expiryTimer);
  if (app.homeState) {
    app.homeState.expiryTimer = null;
    clearGrant(app.homeState);
  }
  app.settingsAccount?.dispose();
  if (app.devicesUi) stopDevicePolling(app.devicesUi);
  await logout(app.api);
  app.disposed = true;
  disposeEmbeddedApps(app);
  renderSignedOut(app);
}

export function navigate(app, mode, section = "account") {
  if (app.bootReading || app.bootFailed) return;
  if (openBrowserApp(app, mode)) return;
  if (app.layout === "phone") {
    if (!PHONE_MODES.includes(mode)) return;
    if (mode === "waiting") {
      app.mode = "waiting";
      if (app.waitingList) reloadList(app.waitingList);
    }
    else {
      app.tab = mode;
      app.mode = "hierarchy";
    }
    renderShell(app);
    return;
  }
  const allowed = [...DESKTOP_MODES, "settings", "hierarchy", "chats"];
  if (!allowed.includes(mode)) return;
  if (mode === "settings") {
    const state = settingsState(app);
    state.tab = ["projects", "content"].includes(section) ? "advanced" : section;
    state.scrollTo = section;
  } else if (app.mode === "settings") {
    app.settingsAccount?.suspend();
    if (app.devicesUi) stopDevicePolling(app.devicesUi);
  }
  if (mode === "hierarchy" || mode === "chats") {
    app.tab = mode;
    if (app.mode === "settings") app.mode = "map";
  }
  else {
    app.mode = mode;
    // Waiting lives beside the Map, so any mode, the Map included, takes its panel away.
    app.waitingOpen = false;
  }
  if (mode !== "settings" && app.homeState?.grant) clearGrant(app.homeState);
  renderShell(app);
}

// Drawing the shell replaces the lists and the conversation, which stops a scroll in progress. While the person scrolls,
// a redraw waits until the scrolling has been still for a moment, and only one waits.
const SCROLL_QUIET_MS = 250;
// Time as the screen lives it, which keeps running when the app's clock is held still.
const scrollClock = () => globalThis.performance?.now?.() ?? Date.now();

function closePageMenus(app) {
  if (app.devicesUi) { app.devicesUi.menu = null; app.devicesUi.addOpen = false; }
  if (app.settingsState) app.settingsState.machineMenu = false;
  closeContextMenu(app.root.ownerDocument);
}

export function renderShell(app) {
  if (app.actionNote && app.actionBuild) app.actionNote = app.actionBuild(app.language);
  const wait = (app.scrollingUntil ?? 0) - scrollClock();
  if (wait > 0) {
    if (!app.scrollRedraw) app.scrollRedraw = setTimeout(() => { app.scrollRedraw = null; if (!app.disposed) renderShell(app); }, wait + 10);
    return;
  }
  app.rendering = true;
  try {
    paintShell(app);
  } finally {
    app.rendering = false;
    // A long redraw still counts from its end, so the scroll positions it sets back are not taken for the person's.
    app.paintedAt = scrollClock();
  }
}

function paintShell(app) {
  if (app.mode !== "settings" || app.layout === "phone") app.settingsAccount?.suspend();
  // Each widget frame a chat draws is marked with this pass; the ones left unmarked after the swap belong to messages no longer shown.
  app.widgetPass = (app.widgetPass ?? 0) + 1;
  captureInputs(app);
  if (!app.api.token && (app.layout === 'phone' || !app.recovery)) {
    if (app.store.audience === 'phone') endPhoneAccess(app);
    renderSignedOut(app);
    return;
  }
  const document = app.root.ownerDocument;
  const menuPage = [app.layout, app.mode, app.tab, app.language].join("/");
  if (app.menuPage !== menuPage) {
    closePageMenus(app);
    app.menuPage = menuPage;
  }
  document.documentElement.lang = app.language;
  document.documentElement.dataset.look = app.look;
  document.documentElement.dataset.mode = app.mode;
  paintLookTokens(app);
  const t = (key, variables) => text(app.language, key, variables);
  const view = app.store.view;
  const counts = { ...view?.counts, waiting: app.asks?.total ?? app.asks?.items?.length ?? view?.counts?.waiting ?? 0 };
  const opening = app.layout !== "phone" && (app.bootReading || app.bootFailed);
  const empty = !opening && emptyMind(app);
  const shell = element(document, "div", { class: `shell${opening ? " shell-opening" : empty ? " shell-empty" : ""}`, "data-layout": app.layout === "phone" ? "phone" : "desktop", "data-mode": app.mode, "data-tab": app.tab, "data-boot": opening ? app.bootFailed ? "failed" : "reading" : "ready" });
  const heading = viewTitle(app, t);
  document.title = `${heading} · ONEM1ND`;
  const workspace = renderWorkspace(app, t, view, counts);
  workspace.setAttribute("id", "workspace");
  workspace.setAttribute("tabindex", "-1");
  if (app.layout === 'phone') shell.append(element(document, 'div', { class: 'phone-status' }, element(document, 'span', { text: formatClock(app.language, app.api.now()) }), 'ONEM1ND'));
  shell.append(
    element(document, "a", { class: "skip", href: "#workspace", text: t("skipToContent"), onclick: () => app.root.querySelector("[id='workspace']")?.focus() }),
    element(document, "h1", { class: "sr", text: heading }),
    app.layout === 'phone' ? phoneTop(app, t, counts) : renderBar(app, t, counts),
    workspace,
  );
  if (app.layout !== 'phone') shell.append(opening ? openingFooter(app) : renderFooter(app, t));
  if (app.layout === "phone") { const nav = renderPhoneNav(app, t); if (nav) shell.append(nav); }
  const scrolled = captureScrolls(app.root);
  const widgetMaps = widgetEntries(app);
  // The frames of widgets are parked on the page while the shell is swapped, so replacing it does not destroy them.
  parkWidgets(document, widgetMaps);
  app.root.replaceChildren(shell);
  restoreWidgets(widgetMaps, app.widgetPass);
  ensureWidgetLayer(app);
  restoreScrolls(app.root, scrolled);
  if (app.mode === "settings" && app.settingsState?.scrollTo) {
    moveSettingsView(app, app.settingsState.scrollTo);
    app.settingsState.scrollTo = null;
  }
  restoreRunning(app.root);
  const conversation = app.root.querySelector('.transcript');
  if (conversation && app.thread) restoreScrollTop(conversation, app.thread.nearBottom ? conversation.scrollHeight ?? 0 : app.thread.scrollTop ?? 0);
  const work = app.root.querySelector('[data-session-work]');
  if (work) restoreScrollTop(work, app.store.sessionViews.get(work.getAttribute('data-session-work'))?.scrollTop ?? 0);
  if (app.startDialog?.model && app.startDialog.model.language !== app.language) {
    app.startDialog.model.language = app.language; app.startDialog.paint();
  }
  if (app.addController && app.addController.model.language !== app.language) {
    app.addController.model.language = app.language; app.addController.paint();
  }
  syncLiveRegions(app);
  paintActivity(app, shell);
  paintQueue(app, shell);
  paintServiceBanner(app, shell);
  watchWindow(app);
  watchHost(app);
  syncSystemNotice(app);
  restoreInputFocus(app);
  finishList(app);
  finishMap(app);
  placeProjectEdit(app);
  placeSessionLists(app);
  if (app.layout !== 'phone') { const panel = app.root.querySelector?.('[data-room-panel]'); if (panel) placeMentionPicker(panel); }
  if (app.aliasEdit?.focus && app.layout !== 'phone' && app.mode === 'map') {
    const input = app.root.querySelector?.(`[data-alias-input="${app.aliasEdit.id}"]`);
    if (input) { input.focus?.(); input.setSelectionRange?.(input.value.length, input.value.length); app.aliasEdit.focus = false; }
  }
  syncChatReads(app);
  armHomeExpiry(app);
  syncEmbeddedApp(app);
}

// Every drawing replaces the whole shell. The panels that scroll keep where they were, so reading a long panel is not
// interrupted by a retry, a refresh or a message arriving.
const SCROLLING = ['.panel.side', '.panel.stage', '.panel.inspector', '.inspector-body', '.agent-controls', '.agent-details', '.chat-panel', '.settings-scroll', '.workspace-settings', '.transcript', '.session-work'];

function captureScrolls(root) {
  const saved = [];
  for (const selector of SCROLLING) {
    const node = root.querySelector?.(selector);
    if (node && node.scrollTop > 0) saved.push([selector, node.scrollTop]);
  }
  return saved;
}

function restoreScrolls(root, saved) {
  for (const [selector, top] of saved) {
    const node = root.querySelector?.(selector);
    if (node) restoreScrollTop(node, top);
  }
}

function inputDrafts(app) {
  if (!app.inputDrafts) {
    app.inputDrafts = { chats: new Map(), notes: new Map(), fields: new Map(), disclosures: new Map(), focus: null };
  }
  return app.inputDrafts;
}

function aggregateDirty(app) {
  if ([...(app.chatThreads?.values() ?? [])].some((thread) => thread.pendingSends.size)) return true;
  const drafts = inputDrafts(app);
  for (const name of ["chats", "notes"]) {
    for (const value of drafts[name]?.values() ?? []) {
      const text = typeof value === "string" ? value : value?.value;
      if (text) return true;
    }
  }
  return false;
}

function syncViewerDirty(app) {
  if (!(app.store.capabilities ?? []).includes("viewer.write")) return null;
  const dirty = aggregateDirty(app);
  if (app.embed && app.embedDirty !== dirty) {
    app.embedDirty = dirty;
    publishDirty(app.embed, dirty);
  }
  if (app.viewerDirty === dirty) return app.viewerPatch ?? null;
  app.viewerDirty = dirty;
  const operation = createOperation({ method: "PATCH", path: "/viewer", body: { dirty } });
  app.viewerPatch = request(app.api, "PATCH", "/viewer", { operation }).catch((error) => {
    if (!app.disposed) noteAction(app, error);
  });
  return app.viewerPatch;
}

function fieldDraft(node) {
  const value = node?.value ?? "";
  const start = Number.isInteger(node?.selectionStart) ? node.selectionStart : value.length;
  const end = Number.isInteger(node?.selectionEnd) ? node.selectionEnd : value.length;
  return { value, start, end };
}

function keepId(...parts) {
  return parts.map((part) => encodeURIComponent(String(part))).join("|");
}

function keepParts(key) {
  return String(key).split("|").map((part) => decodeURIComponent(part));
}

function captureInputs(app) {
  const drafts = inputDrafts(app);
  if (!drafts.fields) drafts.fields = new Map();
  const active = app.root.ownerDocument?.activeElement;
  let focused = null;
  for (const node of app.root.querySelectorAll?.("[data-keep]") ?? []) {
    const key = node.getAttribute?.("data-keep");
    if (!key) continue;
    const draft = fieldDraft(node);
    if (keepParts(key)[0] === "home") drafts.fields.set(key, draft);
    if (node === active) focused = { kind: "field", id: key, start: draft.start, end: draft.end };
  }
  if (!focused) {
    const action = app.root.contains(active) && active?.getAttribute?.("data-action");
    if (action) focused = { kind: "action", id: action };
  }
  drafts.focus = focused;
  if (!drafts.disclosures) drafts.disclosures = new Map();
  for (const node of app.root.querySelectorAll?.("[data-disclosure]") ?? []) {
    const key = node.getAttribute?.("data-disclosure");
    if (key) drafts.disclosures.set(key, node.getAttribute?.("open") != null || node.open === true);
  }
}

function clearInputDraft(app, kind, id) {
  const drafts = inputDrafts(app);
  const key = keepId(kind, id);
  const bucket = kind === "chat" ? drafts.chats : drafts.notes;
  bucket.delete(id);
  drafts.fields?.delete(key);
  if (drafts.focus?.id === key) drafts.focus = null;
  syncViewerDirty(app);
}

function restoreInputFocus(app) {
  const drafts = inputDrafts(app);
  for (const [key, draft] of drafts.fields ?? []) {
    const node = app.root.querySelector?.(`[data-keep="${key}"]`);
    if (!node || !("value" in node)) continue;
    if (node.value !== draft.value) node.value = draft.value;
  }
  const focus = drafts.focus;
  if (!focus?.id) return;
  if (focus.kind === "action") {
    const control = [...app.root.querySelectorAll("[data-action]")].find(node => node.getAttribute("data-action") === focus.id && !node.disabled);
    (control ?? app.root.querySelector("[id='workspace']"))?.focus?.();
    return;
  }
  const node = app.root.querySelector?.(`[data-keep="${focus.id}"]`);
  if (!node) return;
  revealAncestors(node);
  node.focus?.();
  if (typeof node.setSelectionRange === "function") node.setSelectionRange(focus.start, focus.end);
}

function revealAncestors(node) {
  let current = node?.parentNode ?? node?.parent ?? null;
  while (current) {
    if (String(current.tagName ?? current.tag ?? "").toLowerCase() === "details") {
      current.open = true;
      current.setAttribute?.("open", "");
    }
    current = current.parentNode ?? current.parent ?? null;
  }
}

function trackDisclosure(app, node, key) {
  node.setAttribute("data-disclosure", key);
  if (inputDrafts(app).disclosures?.get(key) === true) {
    node.open = true;
    node.setAttribute("open", "");
  }
  return node;
}

// The widget frames of every conversation read so far, kept per message and widget in the conversation's own state.
function widgetEntries(app) {
  const maps = new Set();
  for (const thread of [app.thread, ...(app.chatThreads?.values() ?? [])]) if (thread?.widgets) maps.add(thread.widgets);
  return [...maps];
}

// What a widget sends is the person's own message in the widget's conversation, tagged with the widget it came from. A draft
// being typed stays: posting clears the composer, and an answer from a widget is not what the person was writing.
function sendFromWidget(app, thread, item, body) {
  const chatId = thread.chat.id;
  const draft = thread.composer;
  const task = postMessage(app.api, thread, { body, attachments: [{ kind: 'widget-answer', path: item.assetId }] });
  thread.composer = draft;
  if (!app.disposed) renderShell(app);
  task.then(() => {
    syncViewerDirty(app);
    clearMatchedError(app, `chat:${chatId}`);
    if (!app.disposed) renderShell(app);
  }).catch((error) => noteAction(app, error, `chat:${chatId}`));
}

// The sketch a person sends (boards 4-07a to 4-07c): the board or the text is made in the agent's project, attached to the agent, and the
// person's message "Sketch: <name>" names it. Nothing is made when the agent is not in a project.
async function sendSketch(app, thread, unit, offer, draft, offerId = null) {
  const scope = unit?.scope;
  if (!scope || scope.kind !== "project") throw new ApiError(409, "project_required", sketchWords(app.language, "sketchNoProject"));
  const name = sketchName(offer.label, sketchWords(app.language, "sketchWidget"));
  const requestId = crypto.randomUUID();
  const screen = draft.mode !== "text";
  const made = screen
    ? await perform(app.api, { method: "POST", path: "/blueprint/boards", body: { project: scope.name, document: sketchBoard({ name, strokes: draft.strokes, ids: () => crypto.randomUUID(), requestId, size: draft.size }), attached: [unit.id] } })
    : await (async () => {
      const document = sketchText({ name, text: draft.text, language: app.language, requestId });
      return perform(app.api, { method: "POST", path: "/void/texts", body: { project: scope.name, document, path: `docs/${document.id}.json`, attached: [unit.id] } });
    })();
  const id = made.data?.id;
  const task = postMessage(app.api, thread, { body: sketchWords(app.language, "sketchMessage", { name }), attachments: [{ kind: screen ? "sketch-board" : "sketch-text", path: id, label: name, ...(offerId ? { offer: offerId } : {}) }] });
  await task;
  syncViewerDirty(app);
}

// The floating widgets live in one layer over the whole window, built once outside the shell that is drawn again and again.
// It is fed only the widgets of messages the stream brings while the app is open; history never opens a window.
function ensureWidgetLayer(app) {
  const document = app.root.ownerDocument;
  const view = document.defaultView;
  if (app.widgetLayer) { app.widgetLayer.relabel(); return; }
  if (!document.body?.append || !view) return;
  const t = (key) => text(app.language, key);
  try {
    app.widgetLayer = createWidgetLayer(document, {
      window: view, api: app.api, t, language: () => app.language,
      onSend: (body, item) => {
        const thread = widgetThread(app, item.chatId);
        if (thread) sendFromWidget(app, thread, item, body);
      },
      workArea: () => {
        const box = app.root.querySelector?.("#workspace")?.getBoundingClientRect?.();
        return box && box.width > 0 ? { left: box.left, top: box.top, right: box.right, bottom: box.bottom } : null;
      },
      desktop: () => (app.embeddedHost ?? view.hivem1nd)?.widgets ?? null,
      // A credential that cannot change settings (the phone) sees the request and the dialog with their controls off.
      readOnly: () => !app.store.capabilities.includes("settings.write"),
      storage: () => viewStorage(document),
    });
    document.body.append(app.widgetLayer.element);
    app.widgetLayer.restore();
  } catch (error) {
    app.widgetLayer = null;
    app.widgetLayerFailed = error;
  }
}

// The conversation a widget answers in: the one read already, or an empty one for a chat that has not been opened yet.
function widgetThread(app, chatId) {
  app.chatThreads ??= new Map();
  const known = app.chatThreads.get(chatId) ?? (app.thread?.chat?.id === chatId ? app.thread : null);
  if (known) return known;
  const chat = app.store.indexes.chats.get(chatId);
  if (!chat) return null;
  const thread = createThread(chat);
  app.chatThreads.set(chatId, thread);
  return thread;
}

export function dispose(app) {
  if (app?.addController) disposeAdd(app.addController);
  if (app.mapState) { app.mapState.disposed = true; app.mapState.flight = null; }
  stopWatchingMap(app);
  app.startDialog?.dialog?.close();
  if (!app || app.disposed) return;
  app.disposed = true;
  try { app.noticeOff?.(); } catch { /* the host is gone */ }
  disposeWidgets(widgetEntries(app));
  app.widgetLayer?.dispose();
  app.widgetLayer = null;
  disposeEmbeddedApps(app);
  clearTimeout(app.workClock);
  clearTimeout(app.checkoutTimer);
  clearTimeout(app.readyTimer);
  clearTimeout(app.phoneExpiryTimer);
  clearTimeout(app.phonePairTimer);
  clearTimeout(app.phonePairDeadline);
  clearTimeout(app.mapToastTimer);
  clearTimeout(app.scrollRedraw);
  for (const record of app.activity?.values() ?? []) record.cancel?.();
  closeStream(app.api.live);
  for (const list of [app.unitList, app.chatList, app.waitingList]) {
    if (!list) continue;
    list.controller?.abort();
    if (list.timer) clearTimeout(list.timer);
    list.timer = null;
  }
  if (app.homeState?.expiryTimer != null) clearTimeout(app.homeState.expiryTimer);
  if (app.homeState) {
    app.homeState.expiryTimer = null;
    clearGrant(app.homeState);
  }
  app.settingsAccount?.dispose();
  if (app.devicesUi) stopDevicePolling(app.devicesUi);
  app.settingsState?.dialog?.close();
  disposeEmbed(app.embed);
  app.liveStatus?.remove?.();
  app.liveError?.remove?.();
  app.liveStatus = null;
  app.liveError = null;
  disposeApi(app.api);
}

async function onStream(app, event) {
  if (app.disposed || app.bootFailed) return;
  // A check of a conversation changed (the agent answered Check or reported a step): read it again and draw it (boards 9-1, 9-2).
  if (event?.name === 'check.changed') noteCheckEvent(app.api, dataOf(event).unitId, () => { if (!app.disposed) renderShell(app); });
  if (event?.name === 'app.bridge') {
    const mode = embeddedOpenMode(app, event);
    if (mode) navigate(app, mode);
    forwardEmbeddedEvent(app, event);
    return;
  }
  const result = await acceptStreamEvent(app.store, app.api, event);
  if (app.disposed || result?.dropped) return;
  if (app.layout !== 'phone' && ['message.created', 'notification.changed'].includes(event?.name)) applyCanvasEvent(ensureMap(app), event);
  if (app.layout !== 'phone' && ['plan.changed', 'run.changed', 'run.log', 'session.work', 'session.context', 'stream.reset'].includes(event?.name)) {
    const controller = plansForApp(app);
    for (const plan of app.store.indexes.plans.values()) controller.plans.set(plan.id, plan);
    for (const run of app.store.indexes.runs.values()) controller.runs.set(run.id, run);
    const data = dataOf(event);
    if (data.planId) await refreshPlan(controller, data.planId).catch(error => noteAction(app, error));
    if (data.runId) {
      const run = (await request(app.api, 'GET', `/runs/${encodeURIComponent(data.runId)}`)).data;
      controller.runs.set(run.id, run); await refreshPlan(controller, run.planId, run.id);
    }
    for (const view of app.store.sessionViews.values()) {
      if (view.workStale && view.tab === 'work') { view.workStale = false; await loadSessionView(app.api, view); }
      if (view.contextStale) { view.contextStale = false; await loadSessionView(app.api, view, { context: true }); }
    }
  }
  // The index holds the new task; the cards and the waiting record keep their own copies, so they take it too.
  if (event?.name === "task.changed") {
    const task = app.store.indexes.tasks.get(dataOf(event).task?.id);
    if (task) replaceTask(app, task);
    if (app.waitingList) reloadList(app.waitingList).catch(() => {});
    // The inspector keeps its own waiting items for its unit; a task change can add or remove one.
    refreshInspectorWaiting(app);
  }
  if (['unit.unread', 'message.read', 'message.created'].includes(event?.name) && app.unitList) {
    for (const unit of app.unitList.catalog ?? []) { const current = app.store.indexes.units.get(unit.id); if (current) unit.unread = current.unread; }
  }
  if (event?.name === "home.changed") {
    const data = dataOf(event);
    noteHome(app, data, event.id);
    if (app.store.audience === "phone" && data.home?.enabled === false) {
      result?.consume?.();
      endPhoneAccess(app);
      renderSignedOut(app);
      return;
    }
  }
  // A copy joined, or a conflict asked: the line of the open conversation is read again.
  if (["unit.changed", "ask.changed", "stream.reset"].includes(event?.name) && app.store.selected.unitId) loadCopies(app, app.store.selected.unitId, { force: true });
  if (event?.name === "sync.changed") noteSync(app, dataOf(event));
  if (event?.name === "service.changed") noteService(app, dataOf(event));
  if (event?.name === "issue.changed") noteIssue(app, dataOf(event));
  if (event?.name === "machine.settings.changed" && dataOf(event).machine === app.settingsState?.machine
    || event?.name === "settings.content.changed" && app.settingsState) loadSettingsSections(app);
  if (app.layout === 'desktop' && ['cluster.changed', 'machine.settings.changed', 'additions.changed', 'stream.reset'].includes(event?.name) && !deletionRunning(app)) {
    await loadStartReports(app);
    if (app.settingsState && event?.name === 'additions.changed') await loadSettingsSections(app);
    const cluster = app.store.indexes.groups.get(app.store.selected.groupId);
    if (cluster) await loadClusterFacts(app, cluster);
  }
  if (event?.name === "viewer.changed") {
    await loadPresentation(app, { keepShell: true });
    result?.consume?.();
    return;
  }
  if (event?.name === "stream.ready" || event?.name === "settings.changed") {
    await loadPresentation(app);
    if (app.firstOpenMissed && app.layout === 'desktop' && !app.disposed && !app.bootFailed) {
      app.firstOpenMissed = false;
      Promise.all([loadStartReports(app), loadAccountOffers(app)]).then(() => { if (!app.disposed && !app.bootFailed) settleOnboarding(app); }, () => {});
    }
    if (event?.name === "stream.ready") { await recheckTracked(app); retryTransient(app); }
    result?.consume?.();
    return;
  }
  // The service started again while this window was open (the stream's cursor was of an earlier run): what it found cut is offered (board 11-4).
  if (event?.name === "stream.reset") { if (dataOf(event).reason === 'service_restarted') app.restartSeen = true; await recheckTracked(app); await loadStopAll(app); }
  if (event?.name === "unit.changed" || event?.name === "view.changed") {
    if (!deletionRunning(app)) {
      if (app.unitList) await reloadList(app.unitList);
      if (event?.name === "view.changed" && app.waitingList) await reloadList(app.waitingList);
      if (event?.name === "view.changed" && app.thread?.chat) await loadMessages(app.api, app.thread);
    }
    if (event?.name === "unit.changed" && dataOf(event).unit?.removed) {
      const id = dataOf(event).unit.id;
      if (app.pendingChat?.unitId === id) app.pendingChat = null;
      app.mapState?.selection.delete(id);
      if (app.store.selected.unitId === id) app.store.selected.unitId = null;
      if (app.thread?.chat?.kind === "direct" && app.thread.chat.members.includes(id)) app.thread = null;
    }
  }
  if (event?.name === "chat.changed") {
    if (app.chatList && !deletionRunning(app)) await reloadList(app.chatList);
    const changed = dataOf(event).chat;
    if (changed?.id === app.thread?.chat?.id) app.thread.chat = app.store.indexes.chats.get(changed.id) ?? changed;
  }
  if (event?.name === "group.changed") {
    if (app.mapState) app.mapState.selectedGroupId = app.store.selected.groupId;
    if (dataOf(event).group?.deleted && app.thread?.chat?.id === dataOf(event).group.chatId) app.thread = null;
    if (app.chatList && !deletionRunning(app)) await reloadList(app.chatList);
  }
  if (event?.name === "layout.changed" && app.mapState) applyRemoteLayout(app.mapState, event);
  if (event?.name === "session.request.changed") noteSessionRequest(app, dataOf(event));
  if (event?.name === "session.changed") noteSession(app, dataOf(event));
  if (["session.changed", "session.work", "session.context"].includes(event?.name)) refreshCheckout(app, app.store.selected.unitId, event.name === "session.changed");
  if (event?.name === "approval.requested" || event?.name === "approval.answered") await noteApproval(app, dataOf(event));
  // Every ask waits in one queue per conversation (B21a); what changes one reloads the queue, an answer its record lines.
  if (["ask.changed", "ask.recorded", "approval.requested", "approval.answered", "task.changed", "run.alert", "view.changed"].includes(event?.name)) scheduleAsks(app, ["ask.recorded", "approval.answered", "task.changed"].includes(event.name));
  if (event?.name === "approval.grant.changed") await noteGrant(app, dataOf(event));
  // What a widget package may reach changed (here or on another page or the phone): what is stored is read and every frame that shows it is told.
  if (event?.name === "widget.access.changed") void reconcileAccess(app.api, [dataOf(event).hash]);
  if (event?.name === "message.read") {
    const data = dataOf(event);
    applyMessageRead(app.chatThreads?.get(data.chatId) ?? app.thread, data);
    const thread = app.chatThreads?.get(data.chatId) ?? app.thread;
    if (thread?.chat?.id === data.chatId && data.readerId !== "root:master" && !data.deliveries) await loadMessages(app.api, thread);
  }
  if (event?.name === "message.created") {
    const data = dataOf(event);
    const thread = app.chatThreads?.get(data.chatId) ?? (app.thread?.chat?.id === data.chatId ? app.thread : null);
    const host = app.root.querySelector?.(".transcript");
    if (host && thread === app.thread) updateNearBottom(thread, host);
    // A widget that floats opens when its message arrives, in any conversation; messages read from history never come here.
    if (data.message?.attachments) app.widgetLayer?.arrive(data.chatId, floatingParts(messageParts(data.message.attachments)));
    if (thread) {
      if (data.message) incomingMessage(thread, data.message);
      else await loadMessages(app.api, thread);
    }
    if (data.message?.operationId) app.api.uncertain.delete(data.message.operationId);
  }
  if (event?.name === "notification.changed") {
    const data = dataOf(event);
    const thread = app.chatThreads?.get(data.chatId) ?? (app.thread?.chat?.id === data.chatId ? app.thread : null);
    if (thread && data.message) incomingMessage(thread, data.message, true);
  }
  // A room's rounds move with its messages (B21d).
  if (['room.changed', 'message.created'].includes(event?.name) && app.rooms?.has(dataOf(event)?.chatId ?? event.chatId)) await loadRoom(app, dataOf(event)?.chatId ?? event.chatId);
  if (event?.name === "sync.conflict") noteSyncConflict(app, dataOf(event));
  if (app.layout !== "unknown") renderShell(app);
  result?.consume?.();
}

function noteSyncConflict(app, data) {
  app.syncConflict = {
    copyPath: String(data?.copyPath ?? ""),
    winnerMachine: String(data?.winnerMachine ?? ""),
  };
  showOutcome(app, (language) => text(language, "syncConflict", { path: app.syncConflict.copyPath || text(language, "unknown") }), "sync_conflict", "error");
}

async function loadPresentation(app, options = {}) {
  const ticket = (app.presentationTicket ?? 0) + 1;
  app.presentationTicket = ticket;
  const previousLook = app.look;
  const previousLanguage = app.language;
  const previousLayout = app.layout;
  const settings = await request(app.api, "GET", "/settings");
  if (app.disposed || ticket !== app.presentationTicket) return;
  app.store.settings = settings.data;
  if (Array.isArray(settings.data.looks)) app.importedLooks = settings.data.looks;
  app.selectedFolder = settings.data.locations?.mind ?? app.selectedFolder;
  app.store.readAt = settings.meta.readAt;
  app.sync = settings.meta.sync;
  const viewerReadable = app.store.capabilities.includes("viewer.write");
  if (viewerReadable) {
    const viewer = await request(app.api, "GET", "/viewer");
    if (app.disposed || ticket !== app.presentationTicket) return;
    app.store.viewer = viewer.data;
    app.store.readAt = viewer.meta.readAt;
    app.sync = viewer.meta.sync;
  }
  if (ticket !== app.presentationTicket) return;
  // The viewer's language wins, and it is unknown until the snapshot says this session can read it.
  // Settings alone must not replace the language chosen before the read.
  if (viewerReadable || app.store.capabilities.length) applyChoice(app, presentation(app.store.viewer, app.store.settings?.settings));
  app.layout = shellLayout(app.store.capabilities, app.store.audience);
  app.store.audience ??= app.layout;
  const home = homeState(app);
  applySettingsRead(home, app.store.settings);
  app.store.settings.home = home.home;
  if (app.layout !== "unknown" && app.store.snapshotReady) {
    app.bootReading = false;
    app.bootSettled = true;
    clearTimeout(app.readyTimer);
    app.readyTimer = null;
  }
  if (app.disposed || app.bootFailed) return;
  startOwnEmbed(app);
  const samePresentation = app.look === previousLook && app.language === previousLanguage && app.layout === previousLayout;
  if (options.keepShell && samePresentation && app.layout !== "unknown") return;
  publish(app);
}

function publish(app) {
  if (app.disposed || app.bootFailed) return;
  if (app.layout === "unknown") {
    renderStatus(app, "loadingView");
    return;
  }
  const document = app.root.ownerDocument;
  document.documentElement.lang = app.language;
  document.documentElement.dataset.look = app.look;
  document.documentElement.dataset.mode = app.mode;
  paintLookTokens(app);
  renderShell(app);
}

export function renderBar(app, t, counts) {
  const document = app.root.ownerDocument;
  const modes = element(document, "div", { class: "modes", role: "toolbar" });
  {
    for (const mode of BAR_MODES.filter(mode => app.layout !== "phone" || mode !== "map")) {
      modes.append(element(document, "button", {
        type: "button",
        class: "mode",
        "data-action": `mode-${mode}`,
        "aria-pressed": String(app.mode === mode),
        onclick: () => navigate(app, mode),
        "aria-label": t(mode === "document" ? "voidMode" : mode),
      }, icon(document, mode), element(document, "span", { class: app.layout === "phone" ? "sr" : "", text: t(mode === "document" ? "voidMode" : mode) })));
    }
  }
  const waiting = element(document, "button", {
    type: "button",
    class: "pill",
    "data-action": "waiting",
    "aria-pressed": String(app.mode === "map" && app.waitingOpen === true || app.mode === "waiting"),
    "aria-label": cardinal(app.language, "waitingOnYou", counts.waiting ?? 0),
    onclick: () => openWaiting(app),
  }, pathIcon(document, PENDING_GLYPH), element(document, "span", { class: "pill-count", "aria-hidden": "true", text: formatNumber(app.language, counts.waiting ?? 0) }),
  element(document, "span", { class: "pill-label", text: cardinal(app.language, "waitingOnYou", counts.waiting ?? 0) }));
  const settings = element(document, "button", {
    type: "button",
    class: "icon-button",
    "data-action": "open-settings",
    "aria-pressed": String(app.mode === "settings"),
    "aria-label": t("settings"),
    onclick: () => navigate(app, "settings"),
  }, icon(document, "settings"));
  const phone = element(document, "button", {
    type: "button", class: "icon-button", "data-action": "open-phone",
    "aria-label": deviceText(app.language, "pairCardTitle"), onclick: () => openPhonePairing(app),
  }, icon(document, "phone"));
  // The menu holds what the bar does not: Pending, Activity, Details, the phone and Settings (the board's bar menu, frame 11-4c).
  const more = element(document, "button", {
    type: "button", class: "icon-button bar-more", "data-action": "bar-more", "aria-haspopup": "menu",
    "aria-label": t("finalMore"), title: t("finalMore"), onclick: (event) => openBarMenu(app, event.currentTarget ?? event.target?.closest?.("button"), counts),
  }, pathIcon(document, MORE_GLYPH));
  const bar = element(document, "header", { class: "bar" }, app.layout === 'phone' ? brand(document).querySelector('.mark') : brand(document), modes);
  if (app.layout === 'phone') bar.append(element(document, 'h2', { 'data-phone-title': 'true', text: viewTitle(app, t) }));
  // The final desktop bar (board dv-kit.mjs:84-88 and :207), the same in Map, Blueprint and Void: the mark, the modes, "Pending N" only
  // when something waits, the phone and the menu. In Settings it is the phone, the pressed Settings icon and the menu, with no count.
  // Activity, Details and Settings are menu entries; Add to the M1ND is in Settings, Advanced, Content.
  if (app.layout === "phone") {
    if (counts.waiting) bar.append(waiting);
  } else if (app.mode === "settings") bar.append(phone, settings, more);
  else bar.append(...(counts.waiting > 0 ? [waiting] : []), phone, more);
  return finalHooked(app, 'bar', bar);
}

// The side panel opens as a drawer from a button on the stage, which each mode draws in its own stage.
function catalogToggle(app, t, name) {
  const document = app.root.ownerDocument;
  return element(document, "button", {
    type: "button",
    class: "btn panel-toggle stage-toggle",
    "data-action": "toggle-catalog",
    "aria-pressed": String(app.catalogOpen === true),
    onclick: () => {
      app.catalogOpen = app.catalogOpen !== true;
      renderShell(app);
    },
  }, icon(document, { hierarchy: "hierarchy", boards: "blueprint", texts: "pen" }[name]), t(name));
}

function openBarMenu(app, anchor, counts = {}) {
  const t = (key, values) => text(app.language, key, values);
  const openJobs = app.queue?.open.length ?? 0;
  const box = anchor?.getBoundingClientRect?.() ?? { right: 0, bottom: 0 };
  const items = [
    // Map shows Details in the conversation's third tab, so the entry is the drawer's below 987 px; Blueprint and Void have no bar button for it.
    { id: "details", glyph: "inspector", label: t("details"), show: app.mode !== "map" && app.mode !== "settings" || windowAtMost(app, SIDE_DRAWER_WIDTH), run: () => toggleInspector(app, true) },
    { id: "waiting", glyph: "waiting", label: t("pendingMenu"), badge: counts.waiting > 0 ? formatNumber(app.language, counts.waiting) : null, accessibleLabel: cardinal(app.language, "waitingOnYou", counts.waiting ?? 0), run: () => openWaiting(app) },
    { id: "activity", glyph: "bell", label: t("queueTitle"), badge: openJobs > 0 ? formatNumber(app.language, openJobs) : null, accessibleLabel: openJobs ? t("queueOpen", { count: openJobs }) : null, run: () => { app.queuePanelOpen = true; renderShell(app); } },
    { id: "phone", glyph: "phone", label: deviceText(app.language, "pairTitle"), run: () => openPhonePairing(app) },
    { id: "settings", glyph: "settings", show: app.mode !== "settings", label: t("settings"), run: () => navigate(app, "settings") },
    ...sweepMenuItems(app),
  ].filter((item) => item.show !== false);
  // The bar's menu is 252 px wide at the right edge, 4 px under the bar (board 11-4c, 11-4d, 11-4e); a narrow window keeps the menu beside its button.
  const wide = (app.root.ownerDocument.defaultView?.innerWidth ?? 0) > 520;
  openFinalMenu(app, { x: box.right - 220, y: box.bottom + (wide ? 4 : 6), items, label: t("finalMore"), ...(wide ? { fixedWidth: 252 } : {}) });
}

// The sessions running on this computer, for Stop all; a stop that was not resumed yet offers Resume all.
function runningHere(app) {
  const machine = startMachine(app);
  return [...app.store.indexes.units.values()].filter(unit => ['working', 'ready', 'waiting'].includes(unit.live?.kind) && (!machine || !unit.machine || unit.machine === machine)).length;
}

function sweepMenuItems(app) {
  if (app.layout === 'phone' || !app.store.capabilities.includes('session.stop')) return [];
  const running = runningHere(app), record = app.stopAll;
  const waiting = record?.stoppedAt && !record.resumedAt ? (record.sessions ?? []).filter(item => item.state === 'stopped').length : 0;
  return [
    { id: "stop-all", glyph: "stop", label: sweepText(app.language, 'menuStop'), hint: sweepCount(app.language, 'menuWorking', running), show: running > 0, danger: false, run: () => stopAllSessions(app) },
    { id: "resume-all", glyph: "play", label: sweepText(app.language, 'menuResume'), hint: sweepCount(app.language, 'menuStopped', waiting), show: waiting > 0 && running === 0, run: () => { app.sweep = { open: true, phase: 'stopped' }; renderShell(app); } },
  ];
}

async function loadStopAll(app) {
  if (app.layout === 'phone' || !app.store.capabilities.includes('session.stop')) return;
  try { app.stopAll = (await request(app.api, 'GET', '/stop-all')).data; } catch { /* the menu offers what the view shows */ }
}

async function stopAllSessions(app) {
  app.sweep = { open: true, phase: 'stopped', busy: true }; renderShell(app);
  try {
    app.stopAll = (await perform(app.api, { method: 'POST', path: '/stop-all', body: {} })).data;
    app.sweep = { open: true, phase: 'stopped', busy: false };
  } catch (error) { app.sweep = null; noteAction(app, error); }
  if (!app.disposed) renderShell(app);
}

async function resumeAllSessions(app) {
  if (!app.sweep) return;
  app.sweep.busy = true; renderShell(app);
  try {
    app.stopAll = (await perform(app.api, { method: 'POST', path: '/stop-all/resume', body: {} })).data;
    app.sweep = { open: true, phase: 'resuming', busy: false };
    const resumed = (app.stopAll.resumed ?? []).filter(item => ['resumed', 'repeating'].includes(item.state)).length;
    showMapToast(app, sweepText(app.language, resumed === 1 ? 'resumedToastOne' : 'resumedToast', { count: resumed }), null);
  } catch (error) { app.sweep.busy = false; noteAction(app, error); }
  if (!app.disposed) renderShell(app);
}

function sweepPanel(app) {
  const record = app.stopAll ?? { sessions: [] }, nameOf = id => { const unit = unitById(app, id); return unit ? unitDisplayName(unit) : readableIdentity(id, text(app.language, 'person')); };
  return renderSweepPanel(app.root.ownerDocument, record, { language: app.language, phase: app.sweep.phase, busy: Boolean(app.sweep.busy), nameOf,
    iconOf: id => ({ overseer: 'crown', overlord: 'lead' })[unitById(app, id)?.role] ?? 'agent',
    onOpen: id => { const unit = unitById(app, id); app.sweep = null; if (unit) openUnitFromMenu(app, unit); else renderShell(app); }, onResume: () => resumeAllSessions(app), onClose: () => { app.sweep = null; renderShell(app); } });
}

function toggleInspector(app, open = !app.inspectorOpen) {
  if (app.layout !== 'phone' && app.mode === 'map') {
    const agent = inspectorAgent(app);
    if (agent) {
      const view = sessionViewFor(app, sessionForUnit(app, agent.id)) ?? unitConversation(app, agent.id);
      selectSessionTab(app, view, open ? 'details' : 'chat');
    }
    return;
  }
  app.inspectorOpen = open;
  renderShell(app);
  refitBesideDrawer(app);
}

// A drawer over the Map covers part of it. While the view is still the fitted one, the graph is fitted again to what stays in sight.
function refitBesideDrawer(app) {
  const map = app.mapState, host = app.root.querySelector?.(".map");
  if (app.mode !== "map" || !map?.autoFit || !host || !windowAtMost(app, INSPECTOR_DRAWER_WIDTH)) return;
  const rect = host.getBoundingClientRect();
  const covered = app.inspectorOpen ? app.root.querySelector(".inspector")?.getBoundingClientRect().width ?? 0 : 0;
  // A drawer that covers the whole Map leaves nothing to fit to.
  if (rect.width - covered > 96 && rect.height > 96) fitMap(map, { left: rect.left, top: rect.top, width: rect.width - covered, height: rect.height });
}

function retainConversationViewport(app) {
  retainThreadViewport(app.thread, app.root.querySelector('.transcript'), app.root.querySelector('[data-composer]'));
}

function selectOpeningConversation(app) {
  if (app.openingConversationSelected || app.store.selected.unitId || app.store.selected.chatId || app.store.selected.groupId) return;
  const overseer = [...app.store.indexes.units.values()].find(unit => unit.role === 'overseer' && !unit.removed);
  if (!overseer) return;
  app.openingConversationSelected = true;
  app.store.selected.unitId = overseer.id;
  app.pendingChat = { unitId: overseer.id, create: app.store.capabilities.includes('chat.manage') };
}

function selectConversation(app, row) {
  app.addAgent = null;
  if (row.kind === 'draft') { renderShell(app); return; }
  app.draftConversation = false;
  // The Overseer that is not started yet has no conversation: its row brings the agent choice back in place of whatever was open.
  if (row.kind === 'provisional') {
    Object.assign(app.store.selected, { unitId: null, chatId: null, groupId: null }); app.thread = null; app.pendingChat = null;
    renderShell(app); return;
  }
  // A service nobody set up yet is a row that opens its set-up form; it selects nothing.
  if (row.kind === 'service') {
    if (serviceSetupAllowed(app)) openStartAgent(app, null, false, { service: row.role, anchor: null });
    return;
  }
  captureInputs(app);
  retainConversationViewport(app);
  app.openingConversationSelected = true;
  app.waitingOpen = false;
  app.projectPanelId = null;
  app.store.selected.groupId = null;
  app.pendingChat = null;
  // A cluster's chat opens as the cluster, with its facts and plans; a cluster row from the old list shape does the same.
  const groupId = row.groupId ?? (row.chat ? [...app.store.indexes.groups.values()].find(group => !group.deleted && (group.id === row.chat.id || group.chatId === row.chat.id))?.id : null);
  if (groupId && app.store.indexes.groups.get(groupId)) return selectGroup(app, groupId);
  if (row.chat) return showChat(app, row.chat);
  if (!row.unit) return;
  app.thread = null;
  app.store.selected.chatId = null;
  app.store.selected.unitId = row.unit.id;
  if (app.mapState) app.mapState.selection = app.keepMapSelection ?? new Set(row.unit.role === 'overseer' ? [] : [row.unit.id]);
  app.pendingChat = { unitId: row.unit.id, create: app.store.capabilities.includes('chat.manage') };
  loadInspector(app, row.unit.id);
  // The phone opens the agent's conversation at once (B21e): its list and its chat share the screen.
  if (app.layout === 'phone') takePendingChat(app);
  renderShell(app);
}

// Archived is offered when something is archived (board 3-1): one read of the archived chats, kept for five seconds. Until it answers there is no button.
function archivedKnown(app) {
  const probe = app.archivedProbe ??= { count: null, at: 0, busy: false };
  if (!probe.busy && (probe.count === null || Date.now() - probe.at > 5000) && app.api) {
    probe.busy = true;
    request(app.api, 'GET', '/chats', { query: { archived: 'true', limit: '1' } }).then(result => {
      const count = Number(result.data?.total ?? result.data?.items?.length ?? 0), changed = (count > 0) !== (probe.count > 0);
      probe.count = count;
      if (changed && !app.disposed) renderShell(app);
    }, () => {}).finally(() => { probe.busy = false; probe.at = Date.now(); });
  }
  return (probe.count ?? 0) > 0;
}

function desktopConversations(app) {
  const state = app.conversationList ??= { query: '', scrollTop: 0, focusId: null, height: 0 };
  const units = [...new Map([...(app.unitList?.catalog ?? []), ...app.store.indexes.units.values()].map(unit => [unit.id, unit])).values()];
  const chats = [...new Map([...(app.chatList?.catalog ?? []), ...app.store.indexes.chats.values()].map(chat => [chat.id, chat])).values()];
  // Until the units are known a missing service does not mean it is not set up.
  // The first open with no provider (board 3-1) lists the Overseer alone: Incubator and Genesis wait for a provider too.
  const loaded = (Boolean(app.unitList?.catalog?.length) || app.unitList?.status === 'ready' || app.unitList?.status === 'empty') && !(onboardingVisible(app) && !pickOptions(app).length);
  const rows = conversationRows({ units, chats, query: state.query, language: app.language, archived: Boolean(app.archivedChats), offerServices: loaded, asks: app.asks?.byUnit });
  // Before the Overseer exists its row stands first in the list, selected, with the agent choice in its conversation.
  const provisional = onboardingVisible(app);
  const entryWait = provisional && onboardingState(app).pick.held ? entryStep(app.entry) : null;
  if (provisional) rows.unshift({ id: 'onboarding:overseer', kind: 'provisional', unit: { id: 'onboarding:overseer', role: 'overseer' }, title: startText(app.language, 'overseer'),
    preview: entryWait?.step === 'waiting' ? deviceText(app.language, 'waitRow', { host: entryWait.host }) : startText(app.language, 'notStarted'), unread: 0 });
  // A new conversation is in the list, selected, while its first session is being set up (B21b).
  if (app.draftConversation) rows.push({ id: 'draft:new', kind: 'draft', unit: { id: 'draft:new', role: 'executor' }, title: startText(app.language, 'draftTitle'), preview: startText(app.language, 'notStarted'), unread: 0 });
  for (const row of rows) if (row.kind === 'unit') row.live = liveOf(app, row.unit);
  // An agent that runs on another computer of this M1ND names it on its row; one whose computer stopped answering says so (B21e).
  const here = startMachine(app), beats = app.store.view?.machines ?? [];
  for (const row of rows) if (row.kind === 'unit' && row.unit?.machine && here && row.unit.machine !== here) { row.elsewhere = row.unit.machine; row.away = Boolean(machineAway(beats, row.unit.machine)); }
  // A room is a row with its agents under it (B21d); its agents are not rows of their own. On the phone it is one row (B21e).
  const selectedRoomChat = app.store.indexes.groups.get(app.store.selected.groupId)?.chatId ?? app.store.selected.chatId;
  const roomed = roomListRows(rows, { clusters: [...app.store.indexes.groups.values()], units, selectedUnitId: app.store.selected.unitId, selectedChatId: selectedRoomChat,
    opened: app.openRooms ?? new Set(), language: app.language, live: unit => liveOf(app, unit), asks: app.asks?.byUnit, phone: app.layout === 'phone' });
  rows.splice(0, rows.length, ...roomed);
  // The new conversation's row comes into view once, when it opens.
  if (app.draftConversation && !app.draftShown) { state.scrollTop = Math.max(0, rows.length * 56 - (state.height || 560)); app.draftShown = true; }
  if (!app.draftConversation) app.draftShown = false;
  app.activeRows = rows;
  // A row given by id only is looked up; a cluster row from the old list shape carries a groupId and goes straight on.
  app.activeHandlers = { onActivate: row => selectConversation(app, row.chat || row.unit || row.groupId || row.id === undefined ? row : rows.find(item => item.chat?.id === row.id) ?? row) };
  return finalHooked(app, 'list', renderConversationList(app.root.ownerDocument, { state, rows, language: app.language,
    selectedUnitId: provisional ? 'onboarding:overseer' : app.draftConversation ? 'draft:new' : app.store.selected.unitId, selectedChatId: app.draftConversation ? null : app.store.selected.chatId,
    selectedGroupId: app.draftConversation ? null : app.store.selected.groupId, canSetUp: serviceSetupAllowed(app), phone: app.layout === 'phone',
    onProject: name => { const group = [...app.store.indexes.groups.values()].find(item => !item.deleted && displayName(item.title) === name); if (group) openProject(app, group); },
    hasArchived: archivedKnown(app),
    onToggleRoom: row => { app.openRooms ??= new Set(); if (app.openRooms.has(row.room.id)) app.openRooms.delete(row.room.id); else app.openRooms.add(row.room.id); renderShell(app); },
    canCreate: app.store.capabilities.includes('unit.create'), onCreate: () => openNewConversation(app),
    onSelect: row => selectConversation(app, row), onSearch: () => renderShell(app),
    archived: Boolean(app.archivedChats), onArchive: () => {
      app.archivedChats = !app.archivedChats;
      state.query = ''; state.scrollTop = 0;
      app.chatList.filters = app.archivedChats ? { archived: 'true' } : { listed: 'true' };
      renderShell(app);
      return reloadList(app.chatList);
    },
    status: [app.unitList, app.chatList].some(list => list?.status === 'error') ? 'error' : app.unitList?.status ?? 'ready',
    onRetry: () => Promise.all([app.unitList, app.chatList].filter(Boolean).map(list => reloadList(list))) }));
}

function renderWorkspace(app, t, view, counts) {
  if (app.layout === 'phone') return phoneWorkspace(app, t, view, counts);
  if (app.layout !== "phone" && (app.bootReading || app.bootFailed)) return openingWorkspace(app, t);
  const document = app.root.ownerDocument;
  const embedded = embeddedName(app.mode);
  if (app.layout !== "phone" && app.mode === "settings") return element(document, "div", { class: "workspace workspace-settings" }, settingsSurface(app, document, t));
  const desktopMap = app.layout !== 'phone' && app.mode === 'map';
  if (desktopMap) selectOpeningConversation(app);
  const tabs = element(document, "div", { class: "tabs" });
  for (const tab of ["hierarchy", "chats"]) {
    tabs.append(element(document, "button", {
      type: "button",
      class: "tab",
      "data-action": `tab-${tab}`,
      "aria-pressed": String(app.tab === tab),
      onclick: () => navigate(app, tab),
    }, icon(document, tab), t(tab)));
  }
  const issueItems = view?.issues ?? app.unitList?.issues ?? [];
  const collection = desktopMap ? null : renderCollection(app, t);
  const phoneTitle = app.mode === "waiting"
    ? t("waiting")
    : app.tab === "chats"
      ? (app.thread?.chat?.title || t("chats"))
      : t("chats");
  let side;
  if (app.layout === "phone") {
    const issues = trackDisclosure(app, element(document, "details", { class: "phone-issues", "data-phone-issues": "true" }), "phone-issues");
    issues.append(element(document, "summary", { text: cardinal(app.language, "issueCount", issueItems.length) }));
    for (const issue of issueItems) issues.append(element(document, "p", { class: "issue", text: issue.message }));
    if (!issueItems.length) issues.append(emptyIssues(app, document, t));
    // The issues line shows only when there is something to read.
    side = element(document, "aside", { class: "panel side" },
      element(document, "h2", { "data-phone-title": "true", text: phoneTitle }),
      issueItems.length ? issues : null,
      collection,
    );
  } else {
    const issues = element(document, "section", { class: "summary" }, element(document, "h2", { text: t("issuesTitle") }));
    for (const issue of issueItems) issues.append(element(document, "p", { class: "issue", text: issue.message }));
    if (!issueItems.length) issues.append(emptyIssues(app, document, t));
    side = element(document, "aside", { class: `panel side${app.catalogOpen ? " is-open" : ""}` }, tabs, collection);
  }
  const selected = app.store.indexes.units.get(app.store.selected.unitId)
    ?? app.unitList?.catalog?.find((unit) => unit.id === app.store.selected.unitId)
    ?? null;
  const stageTitle = app.layout === "phone" ? phoneTitle : t(app.mode);
  const stage = element(document, "section", { class: "panel stage" },
    element(document, "h2", { "data-stage-title": "true", text: stageTitle }),
  );
  if (embedded) {
    stage.setAttribute("data-embedded-stage", embedded);
    stage.querySelector("[data-stage-title]")?.setAttribute("class", "sr");
  }
  if (app.mode === "settings") {
    stage.append(settingsSurface(app, document, t));
  } else if (app.mode === "map") {
    ensureMap(app);
    stage.append(element(document, "div", { class: "map" }));
  } else if (embeddedName(app.mode)) {
    stage.append(renderEmbeddedApp(app, t));
  } else if (app.layout === "phone" && app.mode === "waiting") {
    stage.append(renderWaitingSurface(app, t));
  } else if (app.layout === "phone" && app.tab === "chats") {
    stage.append(chatPanel(app, t));
    if (app.phoneChatNote) stage.append(element(document, "p", { "data-phone-chat": "required", text: t("desktopChatRequired") }));
    if (selected && app.inspectorData?.unitId === selected.id) {
      const host = element(document, "div", { class: "phone-cards", "data-phone-cards": "true" });
      for (const approval of app.inspectorData.approvals ?? []) {
        const card = renderWaitingRecord(app, t, { kind: 'approval', approval });
        card.setAttribute('data-phone-card', 'approval');
        host.append(card);
      }
      for (const task of (app.inspectorData.tasks ?? []).filter(task => task.status === 'review')) {
        const card = renderWaitingRecord(app, t, { kind: 'review', task });
        card.setAttribute('data-phone-card', 'review');
        host.append(card);
      }
      host.append(element(document, 'p', { class: 'field-hint', text: t('phoneComputerRequired') }));
      stage.querySelector('.transcript')?.append(host);
    }
  } else {
    stage.append(element(document, "p", { text: app.store.mode === "paged" ? t("viewTooLarge") : t("later") }));
  }
  const group = app.store.indexes.groups.get(app.store.selected.groupId);
  const selection = [...(app.mapState?.selection ?? [])].map((id) => unitById(app, id)).filter((unit) => unit && unit.role !== "master");
  const inspectorBody = element(document, "div", { class: "inspector-body" });
  if (outcomeVisible(app) && app.actionScope !== "editor" && !noticeSaysNote(app)) {
    inspectorBody.append(element(document, "p", {
      class: "action-note",
      "data-action-note": "true",
      "data-code": app.actionCode ?? "",
      "data-request": app.sessionRequestId ?? "",
      "data-answer": app.answerId ?? "",
      text: app.actionNote,
    }));
  }
  if (app.syncConflict) {
    inspectorBody.append(element(document, "p", {
      class: "action-note",
      "data-sync-conflict": "true",
      text: t("syncConflict", { path: app.syncConflict.copyPath || t("unknown") }),
    }));
  }
  // Rows picked in the Hierarchy are the inspector's subject, instead of the agent or cluster that was open before the pick.
  const pick = app.layout !== "phone" ? pickedTargets(app) : null;
  if (desktopMap && app.sweep?.open) {
    // Stop all and resume all take the middle column while they are open (B21c).
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(sweepPanel(app));
  } else if (desktopMap && app.addAgent && !app.waitingOpen) {
    // Add agent (board 6-04): the project's panel, a new agent or one that is not in a project yet.
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(...addAgentPanel(app));
  } else if (desktopMap && app.draftConversation && !app.waitingOpen) {
    // A new conversation opens at once with the setup of its first session (B21b).
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(...draftConversation(app, sessionHost(app)));
  } else if (desktopMap && onboardingVisible(app)) {
    inspectorBody.append(renderOnboardingPick(app));
  } else if (app.layout !== "phone" && app.waitingOpen) {
    inspectorBody.append(renderWaitingPanel(app, t));
  } else if (!desktopMap && pick && pick.units.length + pick.clusters.length > 1) {
    inspectorBody.append(pickInspector(app, t, pick));
  } else if (app.layout !== "phone" && group && !group.deleted && app.projectPanelId === group.id) {
    // The project's panel (board 6-08a to 6-08e), opened by the project's name: its folder, its agents, its boards and texts.
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(projectPanel(app, group));
  } else if (app.layout !== "phone" && group && !group.deleted && (isRoom(group, roomUnits(app)) || group.chatId)) {
    // A room (B21d), and a project's own chat (a group chat under its project): its header, then Chat, Work and Members.
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(roomHeader(app, group), roomPanel(app, t, group));
  } else if (app.layout !== "phone" && desktopMap && !app.store.selected.unitId && app.thread?.chat && groupOfChat(app, app.thread.chat)) {
    // A group chat made by Message all is a room (board 7-2d, 7-3a), with its name ready in the header. The service gives it its group record (P18b);
    // a chat from before has none until it is opened, and is drawn from its members meanwhile.
    const made = groupOfChat(app, app.thread.chat);
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(roomHeader(app, made), roomPanel(app, t, made));
  } else if (app.layout !== "phone" && group && !group.deleted) {
    inspectorBody.className += ' agent-inspector';
    inspectorBody.append(clusterInspector(app, group), clusterPanel(app, t, group));
  } else if (app.layout !== "phone" && !desktopMap && selection.length > 1) {
    // Several cards picked on the canvas: the middle column offers Message all until the canvas has its own selection bar.
    inspectorBody.append(selectionInspector(app, t, selection));
  } else {
    const agent = inspectorAgent(app);
    if (agent) {
      inspectorBody.className += ' agent-inspector';
      const conversationHeader = desktopMap ? finalHooked(app, 'header', renderConversationHeader(document, { unit: { ...agent, live: liveOf(app, agent) }, session: sessionForUnit(app, agent.id), language: app.language,
        place: displayName(app.store.indexes.groups.get(agent.clusterId)?.title ?? (agent.scope?.kind === 'project' ? agent.scope.name : '')),
        runsOn: agent.machine && agent.machine !== startMachine(app) ? agent.machine : '',
        waiting: (view?.waiting ?? []).some(item => item.unitId === agent.id && item.state === 'pending' && (item.kind === 'approval' || item.approvalId)),
        onMore: () => openAgentMore(app, agent) }), { unit: agent, kind: 'agent' }) : renderAgentHeader(document, agent, sessionForUnit(app, agent.id), app.language, () => openAgentMore(app, agent));
      inspectorBody.append(conversationHeader);
      // Without the Hierarchy row, Rename edits the alias under the conversation header.
      if (desktopMap && app.aliasEdit?.id === agent.id) { const error = renameInHeader(app, conversationHeader, agent); if (error) inspectorBody.append(error); }
      const review = renderInspector(app, t, agent);
      const progress = review.querySelector('[data-session-progress]');
      if (progress) {
        progress.remove();
        inspectorBody.append(progress);
      }
      const panel = chatPanel(app, t);
      if (desktopMap && agent.role === 'overseer') attachOnboardingOffers(app, panel);
      const details = agentDetails(app, t, agent, review, panel);
      const tab = panel.getAttribute('data-agent-tab');
      if (desktopMap && app.thread?.chat?.archived === true) {
        // An archived conversation shows its header, its messages and the Restore bar: no tabs and no Details block (board 4-12d).
        panel.querySelector('.session-tabs')?.remove();
      } else {
        // Details is the third tab: while it is open the conversation is hidden, not removed, so a draft and the scroll stay.
        if (tab === 'details') {
          for (const part of [...panel.children]) if (!part.matches?.('.session-tabs')) part.setAttribute('hidden', '');
        } else details.setAttribute('hidden', '');
        const tabs = panel.querySelector('.session-tabs');
        if (tabs && typeof panel.insertBefore === 'function' && tabs.nextSibling) panel.insertBefore(details, tabs.nextSibling); else panel.append(details);
      }
      inspectorBody.append(panel);
    } else {
      const heading = element(document, "h2", { text: selected ? unitDisplayName(selected) : t("nothingSelected") });
      if (selected) heading.replaceChildren(unitNameNode(document, selected), element(document, "span", { class: "unit-state", text: t(statusKey(selected.status)) }));
      if (selected && app.layout !== 'phone') {
        inspectorBody.append(renderAgentHeader(document, selected, sessionForUnit(app, selected.id), app.language, () => openAgentMore(app, selected)));
        const actions = trackDisclosure(app, element(document, 'details', { class: 'agent-controls' }, element(document, 'summary', { text: t('details') }), actionControls(app, t, selected)), `agent-controls:${selected.id}`);
        inspectorBody.append(actions);
      } else inspectorBody.append(...(selected ? [heading] : []), actionControls(app, t, selected));
      if (app.layout !== "phone") {
        if (!selected && !app.thread?.chat) inspectorBody.append(emptySelection(app, t));
        inspectorBody.append(chatPanel(app, t), renderInspector(app, t, selected));
      }
    }
  }
  dropRepeatedNotices(inspectorBody);
  if (desktopMap) return renderConversationWorkspace(document, { list: desktopConversations(app), conversation: inspectorBody, language: app.language });
  // As a drawer the inspector has a header of its own with the way to close it; beside the Map the stylesheet hides that header.
  const inspector = element(document, "aside", {
    class: `panel inspector${app.inspectorOpen ? " is-open" : ""}`,
  }, app.layout === "phone" ? null : element(document, "header", { class: "inspector-drawer-head" },
    element(document, "h2", { text: t(app.waitingOpen ? "waiting" : "details") }),
    element(document, "button", { type: "button", class: "icon-button", "data-action": "close-inspector", "aria-label": t("closeInspector"), title: t("closeInspector"), onclick: () => toggleInspector(app, false) }, icon(document, "close"))), inspectorBody);
  const phoneHierarchy = app.layout === "phone" && app.mode !== "waiting" && app.tab !== "chats";
  const showSide = app.layout !== "phone" || app.mode !== "waiting";
  return element(document, "div", { class: embedded ? `workspace workspace-embedded${app.inspectorOpen ? " has-inspector" : ""}` : "workspace" },
    !embedded && showSide ? side : null, phoneHierarchy ? null : stage, !embedded || app.inspectorOpen ? inspector : null);
}

// The failed requests this panel shows as notices, by cause.
function failedCauses(app) {
  const here = noteScope(app);
  const causes = new Set();
  for (const record of app.activity?.values() ?? []) if (record.phase === "error" && (record.scope ?? here) === here) causes.add(String(record.error?.code ?? "unknown"));
  return causes;
}

// The note of the last failure is not said again when the notice of that same request is already on screen.
function noticeSaysNote(app) {
  if (app.actionTone !== "error" || !app.actionKey) return false;
  const record = app.activity?.get(app.actionKey);
  return record?.phase === "error" && (record.scope ?? noteScope(app)) === noteScope(app);
}

// The cause the person can act on: a slow service says so; any other failure keeps the connection sentence.
function startErrorText(app) {
  const code = app.startError?.code;
  return code && Object.hasOwn(ACTION_COPY, code) && code !== 'service_unavailable' ? actionText(app.language, code) : startText(app.language, 'unavailable');
}

// The same sentence is never said twice in one panel: the later note with the same words goes.
function dropRepeatedNotices(container) {
  const seen = new Set();
  for (const node of [...(container.children ?? [])]) {
    const mark = String(node.className ?? '');
    if (!/(?:action-note|notice)/.test(mark) && node.getAttribute?.('role') !== 'alert') continue;
    const words = String(node.querySelector?.('p')?.textContent ?? node.textContent ?? '').trim();
    if (!words) continue;
    if (seen.has(words)) node.remove(); else seen.add(words);
  }
}

function skeletonPanel(document, name, sizes) {
  const panel = element(document, "aside", { class: `panel ${name} opening-skeletons`, "aria-hidden": "true" });
  for (const [width, height = 14] of sizes) {
    const block = element(document, "div", { class: "opening-skeleton" });
    block.style.width = `${width}px`;
    block.style.height = `${height}px`;
    panel.append(block);
  }
  return panel;
}

function finiteCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= 1_000_000 ? Math.trunc(number) : null;
}

function openingViewRecord(view) {
  const units = finiteCount(view?.counts?.units);
  const chats = finiteCount(view?.counts?.chats);
  if (units == null || chats == null) return null;
  const groups = finiteCount(Number.isInteger(view.groupCount) ? view.groupCount : view.groups?.length ?? 0);
  const boards = finiteCount(Number.isInteger(view.boardCount) ? view.boardCount : (view.editors ?? []).filter((editor) => editor.kind === "blueprint").length);
  if (groups == null || boards == null) return null;
  return { counts: { units, chats }, groupCount: groups, boardCount: boards };
}

function rememberOpeningView(app) {
  const record = openingViewRecord(app.store.view);
  if (!record) return;
  try { app.startStorage?.setItem("hivem1nd:opening-view", JSON.stringify(record)); } catch { /* Storage can be unavailable in a private viewer. */ } // Compatibility: retain persisted viewer preferences and the preload bridge identity.
}

function restoreOpeningView(app) {
  if (app.store.view?.counts) return;
  let parsed = null;
  try { parsed = JSON.parse(app.startStorage?.getItem?.("hivem1nd:opening-view") ?? "null"); } catch { parsed = null; } // Compatibility: retain persisted viewer preferences and the preload bridge identity.
  const record = openingViewRecord(parsed);
  if (record) app.store.view = record;
}

function openingWorkspace(app, t) {
  const document = app.root.ownerDocument;
  const failed = app.bootFailed;
  const content = element(document, "div", { class: `opening-content${failed ? " opening-failure" : ""}` });
  if (failed) {
    content.append(element(document, "div", { class: "opening-error-icon" }, icon(document, "alert")));
    const path = app.selectedFolder || "M1ND";
    // A stopped service is said to be stopped, with how to open it again; only a service that is up but slow reads as a slow drive.
    content.append(element(document, "h2", { text: openingText(app, app.bootStopped ? "stoppedTitle" : "failure") }));
    const command = `onem1nd service install${app.selectedFolder ? ` --mind-path "${String(app.selectedFolder).replace(/[\p{Cc}"]/gu, "")}"` : ""}`;
    const cause = app.bootStopped ? openingText(app, "stopped", { command })
      : app.bootError?.code === "timeout" ? openingText(app, "timeout", { path }) : `${path}: ${safeOpeningCause(app)}`;
    content.append(element(document, "p", { "data-opening-cause": "true", text: cause }));
    const actions = element(document, "div", { class: "opening-actions" },
      element(document, "button", { type: "button", class: "btn primary", "data-action": "retry-boot", text: t("retry"), onclick: () => resumeBoot(app) }),
      element(document, "button", { type: "button", class: "btn", "data-action": "choose-folder", text: openingText(app, "chooseFolder"), onclick: () => chooseOpeningFolder(app) }),
    );
    content.append(actions);
  } else {
    content.append(element(document, "span", { class: "spinner", "aria-hidden": "true" }));
    content.append(element(document, "h2", { text: openingText(app, "reading") }));
    const record = openingViewRecord(app.store.view);
    if (record) content.append(element(document, "p", { class: "opening-counts", text: openingText(app, "counts", { units: record.counts.units, groups: record.groupCount, chats: record.counts.chats, boards: record.boardCount }) }));
  }
  return element(document, "div", { class: "workspace workspace-opening" },
    skeletonPanel(document, "side", [[200, 30], [230, 34], ...[150, 190, 120, 170, 140, 180, 110].map((width) => [width])]),
    element(document, "section", { class: "panel stage opening-stage", "aria-busy": String(!failed) }, content),
    skeletonPanel(document, "inspector", [[220, 38], [300, 70], ...[260, 200, 240].map((width) => [width, 44])]),
  );
}

function safeOpeningCause(app) {
  let cause = String(app.bootError?.message || text(app.language, "unavailable"));
  if (app.api.token) cause = cause.split(app.api.token).join("[redacted]");
  return cause.replace(/Bearer\s+\S+|(?:session|home|token|secret|password)=[^\s&]+/gi, "[redacted]");
}

function openingFooter(app) {
  const document = app.root.ownerDocument;
  const machine = app.store.settings?.service?.machine;
  return element(document, "footer", { class: "foot" },
    element(document, "span", { text: machine ? text(app.language, "serviceRunning", { machine }) : openingText(app, "connecting") }),
    element(document, "span", { text: openingText(app, app.bootFailed ? "notRead" : "read") }),
  );
}

async function chooseOpeningFolder(app) {
  if (app.folderChoosing) return;
  app.folderChoosing = true;
  try {
    if (app.chooseFolder) await app.chooseFolder({ mindPath: app.selectedFolder });
    else {
      // A second setup window keeps the current host, credential and drafts alive.
      const window = app.root.ownerDocument.defaultView?.open?.("", "_blank");
      if (!window) throw new ApiError(0, "folder_unavailable", text(app.language, "folderUnavailable"));
      try {
        window.opener = null;
        const result = await request(app.api, "POST", "/viewer/folder", { body: {} });
        const target = new URL(result.data.url);
        if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || target.pathname !== "/" || target.username || target.password || target.search) throw new ApiError(0, "invalid_url", text(app.language, "folderUnavailable"));
        window.location.replace(target.href);
      } catch (error) {
        window.close();
        throw error;
      }
    }
  } catch (error) {
    app.bootError = error;
    renderFailure(app, error);
  } finally {
    app.folderChoosing = false;
  }
}

function emptyMind(app) {
  if (app.layout !== "desktop" || !app.store.snapshotReady || !app.store.capabilities.includes("unit.create")) return false;
  const units = app.unitList?.catalog ?? [...app.store.indexes.units.values()];
  return units.length === 1 && units[0].id === "root:master";
}

// Settings and the viewer are not needed to show the shell; when they are slow or fail they are asked again a few times.
function retryPresentation(app, attempt) {
  if (attempt > 4) return;
  const timer = setTimeout(() => {
    if (app.disposed || !app.presentationError) return;
    loadPresentation(app, { keepShell: true }).then(() => { app.presentationError = null; }, (error) => {
      if (error?.status !== 401) retryPresentation(app, attempt + 1);
    });
  }, 3000 * attempt);
  timer.unref?.();
}

function createLists(app) {
  app.unitList = createPagedList({ api: app.api, store: app.store, name: "units", route: "/units" });
  app.chatList = createPagedList({ api: app.api, store: app.store, name: "chats", route: "/chats", filters: { listed: "true" }, rowHeight: 48 });
  app.waitingList = createPagedList({ api: app.api, store: app.store, name: "waiting", route: "/waiting" });
  const refresh = () => {
    if (!app.disposed && app.layout !== "unknown") renderShell(app);
  };
  // An open Attach agents picker also lists agents that arrive after it opened.
  app.unitList.onUpdate = () => { refresh(); app.attachRepaint?.(); };
  app.chatList.onUpdate = refresh;
  app.waitingList.onUpdate = refresh;
}

// Each list fills as its pages arrive; the three load side by side and a failed one only marks itself.
async function loadListData(app) {
  const unitList = app.unitList, chatList = app.chatList, waitingList = app.waitingList;
  const placement = request(app.api, "GET", "/layout").then((layout) => {
    if (app.disposed) return;
    app.store.layout = layout.data;
    if (app.layout !== "unknown") renderShell(app);
  }, () => {
    // Placement still runs when the layout route is unavailable.
  });
  // The agents' first read is kept apart: the first open settles on it without waiting for the other lists (runBoot).
  app.unitListLoad = loadAll(unitList);
  await Promise.all([placement, app.unitListLoad, loadAll(chatList), loadAll(waitingList), loadAsks(app), loadStopAll(app)]);
}

// ---- The ask (task 070, B21a): every pending ask in one contract, one at a time per conversation, each answer leaving its record line.
function scheduleAsks(app, records = false) {
  if (app.disposed) return;
  app.asksRecords ||= records;
  if (app.asksTimer) return;
  app.asksTimer = setTimeout(() => {
    app.asksTimer = null;
    const withRecords = app.asksRecords; app.asksRecords = false;
    loadAsks(app);
    if (withRecords && app.store.selected.unitId) loadAskRecords(app, app.store.selected.unitId);
  }, 120);
  app.asksTimer.unref?.();
}

function loadAsks(app) {
  if (app.disposed || app.api?.closed) return Promise.resolve();
  const ticket = app.asksTicket = (app.asksTicket ?? 0) + 1;
  return request(app.api, "GET", "/asks").then((result) => {
    if (app.disposed || ticket !== app.asksTicket) return;
    app.asks = result.data;
    if (app.layout !== "unknown") renderShell(app);
  }).catch(() => {});
}

function loadAskRecords(app, unitId) {
  const unit = unitId ? unitById(app, unitId) : null;
  if (!unit || app.disposed || app.api?.closed) return Promise.resolve();
  const project = unit.scope?.kind === "project" ? unit.scope.name : "";
  return request(app.api, "GET", "/ask-records", { query: { ...(project ? { project } : {}), unitId: unit.id, limit: "20" } }).then((result) => {
    if (app.disposed) return;
    (app.askRecords ??= new Map()).set(unit.id, result.data?.items ?? []);
    if (app.layout !== "unknown") renderShell(app);
  }).catch(() => {});
}

// The joins of the copy a conversation's agent works in (board 8-3, 8-4): read when the conversation shows, and again when the service
// says a unit or an ask changed. A read that changes nothing draws nothing.
function loadCopies(app, unitId, { force = false } = {}) {
  if (!unitId || app.layout === "phone" || app.disposed || app.api?.closed) return;
  const state = app.copiesState ??= { items: new Map(), busy: new Set(), at: new Map() };
  const now = Date.now();
  if (state.busy.has(unitId) || !force && now - (state.at.get(unitId) ?? 0) < 4000) return;
  state.busy.add(unitId); state.at.set(unitId, now);
  request(app.api, "GET", "/work-copies", { query: { unitId } }).then((result) => {
    const changed = JSON.stringify(state.items.get(unitId) ?? null) !== JSON.stringify(result.data);
    state.items.set(unitId, result.data);
    if (changed && !app.disposed && app.layout !== "unknown") renderShell(app);
  }).catch(() => {}).finally(() => state.busy.delete(unitId));
}

const askQueueOf = (app, unitId) => (app.asks?.items ?? []).filter((item) => item.unitId === unitId);
const askMatches = (item, id) => item.id === id || item.approvalId === id || item.taskId === id || item.askId === id || item.enrollmentId === id;

// Who asks, on which machine, when, and where the ask stands in its conversation's queue.
function askMeta(app, unitId, id) {
  const queued = askQueueOf(app, unitId).find((item) => askMatches(item, id));
  const unit = unitById(app, unitId);
  return { language: app.language, who: unit ? unitDisplayName(unit) : "", machine: queued?.machine ?? unit?.machine ?? "", time: clockText(app.language, queued?.since),
    position: queued?.position, count: queued?.count };
}

function askWrite(app, key, path, params, body, after) {
  return settle(app, key, text(app.language, "answering"), async () => {
    const operation = createOperation({ method: "POST", path, params, body });
    await request(app.api, "POST", path, { operation });
    await after?.();
  });
}

function answerNativeAsk(app, item, body) {
  return askWrite(app, `ask:${item.askId}`, "/asks/:askId/answer", { askId: item.askId }, body, async () => {
    app.askState?.delete(item.askId);
    await loadAsks(app);
    loadAskRecords(app, item.unitId);
  });
}

const controlNativeAsk = (app, item, action) => askWrite(app, `ask:${item.askId}`, `/asks/:askId/${action}`, { askId: item.askId }, {}, () => loadAsks(app));

// A join request keeps its own route; the service writes its record line.
const answerJoin = (app, item, decision) => askWrite(app, `ask:${item.id}`, "/relan", {}, { action: decision, id: item.enrollmentId, binding: item.binding }, async () => {
  await loadAsks(app);
  loadAskRecords(app, item.unitId);
});

// A phone asking to connect (B21e): the approval names the code the person saw; the service writes its record line.
const answerPhoneAsk = (app, item, decision) => askWrite(app, `ask:${item.id}`, "/devices/phone-requests/:requestId/answer", { requestId: item.phoneRequestId },
  { decision, ...(decision === 'approve' ? { binding: item.binding } : {}) }, async () => {
    await loadAsks(app);
    loadAskRecords(app, item.unitId);
    if (devicesState(app).data) loadDevices(app);
  });

// The asks the service keeps itself (choose, type, read) and the join requests, as cards for one conversation. The pending ones
// go into the queue; a reading in progress, stopped or done stays as its card.
function nativeAskCards(app, unit, phone) {
  const document = app.root.ownerDocument;
  const states = app.askState ??= new Map();
  const who = unitDisplayName(unit);
  const pending = [], shown = [];
  for (const item of askQueueOf(app, unit.id)) {
    if (item.kind === "join" || item.kind === "phone") {
      pending.push({ id: item.id, node: renderJoinAsk(document, item, { language: app.language, phone, busy: activityPending(app, `ask:${item.id}`),
        onAnswer: (decision) => item.kind === "phone" ? answerPhoneAsk(app, item, decision) : answerJoin(app, item, decision) }) });
    } else if (item.kind === "ask" && item.shape === "conflict" && item.source === "copy") {
      // A copy joined into its folder where both agents changed a file (8-4a, 8-4b): one row per file, each answered on its own.
      pending.push({ id: item.askId, conflict: true, node: renderCopyConflict(document, item, { language: app.language, phone, copyName: who, busy: activityPending(app, `ask:${item.askId}`),
        nameOf: (id) => { const other = unitById(app, id); return other ? unitDisplayName(other) : displayName(String(id).split(":").at(-1)); },
        onAnswer: (body) => answerNativeAsk(app, item, body) }) });
    } else if (item.kind === "ask" && item.shape === "offer") {
      // What the service offers about folders and Git (8-2a, 8-5, the Offer of 12-4).
      const names = (id) => { const other = unitById(app, id); return other ? unitDisplayName(other) : displayName(String(id).split(":").at(-1)); };
      const answer = (body) => answerNativeAsk(app, item, body);
      pending.push({ id: item.askId, node: item.offer === "copies" ? renderCopiesOffer(document, item, { language: app.language, phone, nameOf: names, busy: activityPending(app, `ask:${item.askId}`), onAnswer: answer })
        : renderGitOffer(document, item, { language: app.language, phone, busy: activityPending(app, `ask:${item.askId}`), onAnswer: answer }) });
    } else if (item.kind === "ask" && item.shape === "conflict") {
      const state = states.get(item.askId) ?? {};
      states.set(item.askId, state);
      pending.push({ id: item.askId, conflict: true, node: renderConflictAsk(document, item, { language: app.language, who, state, phone, busy: activityPending(app, `ask:${item.askId}`),
        onAnswer: (body) => answerNativeAsk(app, item, body), onChange: () => renderShell(app) }) });
    } else if (item.kind === "ask") {
      const state = states.get(item.askId) ?? {};
      states.set(item.askId, state);
      pending.push({ id: item.askId, node: renderNativeAsk(document, item, { language: app.language, who, state, phone, busy: activityPending(app, `ask:${item.askId}`),
        onAnswer: (body) => answerNativeAsk(app, item, body), onChange: () => renderShell(app) }) });
    }
  }
  // The Git offer after the answer: while winget runs, installed, or failed with Not now and Retry (8-2b, 8-2c).
  for (const item of (app.asks?.recent ?? []).filter((entry) => entry.unitId === unit.id && entry.shape === "offer" && entry.offer === "git" && ["installing", "installed", "failed"].includes(entry.state))) {
    shown.push(renderGitOffer(document, item, { language: app.language, phone, busy: activityPending(app, `ask:${item.askId}`), onAnswer: (body) => answerNativeAsk(app, item, body) }));
  }
  for (const item of (app.asks?.recent ?? []).filter((entry) => entry.unitId === unit.id && entry.shape === "pick" && ["reading", "stopped", "done"].includes(entry.state))) {
    shown.push(renderNativeAsk(document, item, { language: app.language, who, phone, busy: activityPending(app, `ask:${item.askId}`),
      onStop: () => controlNativeAsk(app, item, "stop"), onRetry: () => controlNativeAsk(app, item, "retry") }));
  }
  return { pending, shown };
}

// One ask at a time: the first in the conversation's queue shows, the rest wait hidden behind it and are counted under it.
function queueAskEntries(app, unit, entries, host) {
  const document = app.root.ownerDocument;
  const order = askQueueOf(app, unit.id);
  // The ask opened from Waiting comes first; the rest keep the conversation's order.
  const focus = app.askFocus?.unitId === unit.id ? app.askFocus.id : null;
  const rank = (entry) => { if (focus && entry.id === focus) return -1; const index = order.findIndex((item) => askMatches(item, entry.id)); return index < 0 ? order.length : index; };
  entries.sort((left, right) => rank(left) - rank(right));
  entries.forEach((entry, index) => {
    if (index === 0) host.append(askStack(document, entry.node, entries.length - 1, app.language, { conflicts: entries.slice(1).every(item => item.conflict) }), ...(entry.extra ?? []));
    else for (const node of [entry.node, ...(entry.extra ?? [])]) {
      node.setAttribute("hidden", "");
      node.className = `${node.className ?? ""} ask-queued`.trim();
      host.append(node);
    }
  });
}

async function loadLists(app) {
  createLists(app);
  await loadListData(app);
}

function openWaiting(app) {
  if (app.layout === "phone") {
    navigate(app, "waiting");
    return;
  }
  app.waitingOpen = !(app.mode === "map" && app.waitingOpen === true);
  if (app.waitingOpen) { app.mode = "map"; app.waitingRecord = null; }
  if (app.waitingOpen && app.waitingList) reloadList(app.waitingList);
  // Where the inspector is a drawer, Waiting lives in it, so it opens with it.
  if (app.waitingOpen && windowAtMost(app, INSPECTOR_DRAWER_WIDTH)) app.inspectorOpen = true;
  if (!app.disposed) renderShell(app);
}

// The bar's phone button: one way to pair a phone (B21e). It opens Ajustes, Folder and devices, with Add a device, A phone chosen,
// as board frame b5-phone-add draws it: the pairing opens with its address and code to scan.
function openPhonePairing(app) {
  const ui = devicesState(app);
  ui.addOpen = false; ui.menu = null; ui.hint = false;
  navigate(app, "settings", "devices");
  if (app.store.capabilities.includes("home.manage")) devicesWrite(app, "devices:pairing", "POST", "/devices/pairing", {}, { open: true });
}

function renderWaitingSurface(app, t) {
  const document = app.root.ownerDocument;
  const list = app.waitingList;
  const surface = element(document, "section", { class: "waiting-surface", "data-waiting-surface": "true" });
  const search = element(document, "input", {
    class: "search",
    type: "search",
    "data-waiting-search": "true",
    "aria-label": t("search"),
    placeholder: t("search"),
  });
  search.value = list?.query ?? "";
  search.addEventListener("input", () => {
    if (list) setQuery(list, search.value);
  });
  const total = list?.total ?? 0;
  surface.append(search, element(document, "p", {
    "data-waiting-total": String(total),
    text: cardinal(app.language, "waitingCount", total),
  }));
  if (!list) {
    surface.append(skeletonMark(document, t("loadingList")));
    return surface;
  }
  // A refresh under items already shown keeps them; the loading rows are only for an empty list.
  if (list.status === "loading" && !(list.items ?? []).length) surface.append(skeletonMark(document, t("loadingList"), "rows", { "data-list-progress": "true" }));
  if (list.status === "error") {
    surface.append(element(document, "p", { text: t("listError") }));
    surface.append(element(document, "button", {
      type: "button",
      class: "btn",
      "data-action": "retry-list",
      text: t("retry"),
      onclick: () => reloadList(list),
    }));
  }
  const items = list.items ?? [];
  if (!items.length && list.status !== "loading") {
    const emptyText = (key) => t(app.layout === "phone" && key === "emptyWaitingNext" ? "phoneNavHint" : key);
    surface.append(renderWaiting(document, [], emptyText, (item) => openWaitingItem(app, item), showMapButton(app, document, t)));
  } else if (items.length) {
    // Every loaded item shows; the cards have no fixed height for a scroll window, so more come a page at a time.
    surface.append(renderWaiting(document, items, t, (item) => openWaitingItem(app, item)));
    if (list.nextCursor) surface.append(element(document, "button", { type: "button", class: "btn", "data-action": "waiting-more",
      text: t("showMore", { count: Math.max(0, total - items.length) }),
      onclick: () => loadNext(list).then(() => { if (!app.disposed) renderShell(app); }).catch((error) => noteAction(app, error)) }));
  }
  surface.append(renderWaitingRecord(app, t));
  return surface;
}

function waitingTitle(t, item) {
  return item.title || (item.taskId ? upperFirst(t("waitingTask", { number: String(item.taskId).split(":").at(-1) })) : t("unknown"));
}

// Waiting (B21a, frames 11.24 to 11.26): one row per conversation, its first ask, oldest first, with how many wait behind it; a row
// opens the conversation where the ask is answered.
function renderWaitingPanel(app, t) {
  const document = app.root.ownerDocument;
  const count = app.store.view?.counts?.waiting ?? app.waitingList?.total ?? 0;
  const title = cardinal(app.language, "waitingOnYou", count);
  const panel = element(document, "section", { class: "waiting-panel", "data-waiting-panel": "true", "aria-label": title });
  if (!app.asks) {
    if (!app.asksTicket) loadAsks(app);
    panel.append(skeletonMark(document, t("loadingList"), "rows", { "data-list-progress": "true" }));
    return panel;
  }
  const items = (app.asks.items ?? []).map((item) => ({ ...item, machine: item.machine ?? unitById(app, item.unitId)?.machine ?? "" }));
  // When every ask that waits is a permission, the panel is the board's (5-2b to 5-2d): one card for each, answered where it stands. The
  // records are read once (`/approvals`); until they are here, and for any other kind of ask, the list below stands.
  const pending = pendingCards(app, items);
  if (pending) return pending;
  panel.append(renderWaitingAsks(document, { items, total: app.asks.total ?? items.length, language: app.language, now: app.api.now(),
    nameOf: (id) => { const unit = unitById(app, id); return unit ? unitDisplayName(unit) : id ? readableIdentity(id, t("person")) : ""; },
    titleOf: (item) => askRowTitle(app, t, item), onOpen: (item) => openAskItem(app, item),
    onClose: () => { app.waitingOpen = false; renderShell(app); }, closeLabel: t("close") }));
  return panel;
}

function pendingCards(app, items) {
  if (app.layout === 'phone' || !items.length || !items.every(item => item.kind === 'approval' && item.approvalId && (item.state ?? 'pending') === 'pending')) return null;
  const records = new Map((app.pendingApprovals ?? []).map(record => [record.id, record]));
  if (!items.every(item => records.has(item.approvalId))) {
    if (!app.pendingApprovalsLoading) {
      app.pendingApprovalsLoading = true;
      collectPages(app.api, '/approvals', { query: { state: 'pending' }, limit: 50 }).then(result => { app.pendingApprovals = result.items; }, () => {})
        .finally(() => { app.pendingApprovalsLoading = false; if (!app.disposed && app.waitingOpen) renderShell(app); });
    }
    return null;
  }
  const t = (key, values) => text(app.language, key, values);
  return renderPendingPanel(app.root.ownerDocument, { language: app.language, text: t, items: items.map(item => {
    const approval = records.get(item.approvalId), unit = unitById(app, item.unitId);
    return { approval, who: unit ? unitDisplayName(unit) : readableIdentity(item.unitId ?? '', t('person')), machine: item.machine && item.machine !== startMachine(app) ? item.machine : '',
      busy: activityPending(app, `approval:${approval.id}`), allowAlways: app.store.audience !== 'phone' };
  }) }, { onClose: () => { app.waitingOpen = false; renderShell(app); }, onAnswer: (approval, decision) => answerSelected(app, approval, decision) });
}

function askRowTitle(app, t, item) {
  if (item.kind === "join") return askText(app.language, "joinTitle", { machine: item.machine ?? item.title });
  if (item.kind === "phone") return askText(app.language, "phoneTitle");
  if (item.kind === "ask" && item.shape === "pick") return askText(app.language, (item.items ?? []).length === 1 ? "readTitleOne" : "readTitle", { count: (item.items ?? []).length });
  if (item.kind === "ask" && item.shape === "conflict") return conflictTitle(app.language, item);
  if (item.kind === "approval") return [t(APPROVAL_TITLES[item.action] ?? "permissionAsk"), item.display].filter(Boolean).join(": ");
  return waitingTitle(t, item);
}
const APPROVAL_TITLES = Object.freeze({ "process.run": "permissionRunCommand", "file.write": "permissionWrite", "network.request": "permissionNetwork", "session.open": "permissionSession",
  "git.commit": "permissionCommit", "git.push": "permissionPush", "plan.message.extend": "permissionExtend" });

// A row opens the conversation the ask belongs to; a plan's run opens its cluster, as before.
function openAskItem(app, item) {
  if (!item) return;
  if (item.kind === "plan" || !item.unitId) { openWaitingItem(app, item); return; }
  // A review is answered in the conversation of the agent that delivered the task.
  const ownerId = item.kind === "review" ? app.store.indexes.tasks.get(item.taskId)?.toId ?? item.unitId : item.unitId;
  const unit = unitById(app, ownerId);
  app.askFocus = { unitId: ownerId, id: item.taskId ?? item.approvalId ?? item.askId ?? item.id };
  // A cluster left selected would keep its own inspector over the agent.
  app.store.selected.groupId = null;
  app.waitingOpen = false;
  app.waitingRecord = null;
  if (item.taskId) app.openTaskId = item.taskId;
  if (unit) openUnitFromMenu(app, unit);
  else openWaitingItem(app, item);
}

// Open task: Waiting makes way for the agent the task belongs to, with the task in its inspector.
function openWaitingTask(app, record) {
  const unit = unitById(app, record.item?.unitId ?? record.task.toId);
  app.waitingOpen = false;
  app.waitingRecord = null;
  app.openTaskId = record.task.id;
  if (unit) openUnitFromMenu(app, unit);
  else renderShell(app);
}

function openWaitingItem(app, item) {
  if (!item) return;
  if (item.kind === 'plan' && item.planId && app.layout !== 'phone') {
    const plan = app.store.indexes.plans.get(item.planId);
    app.waitingOpen = false; app.mode = 'map';
    if (plan) selectGroup(app, plan.clusterId);
    if (item.approvalId) settle(app, `waiting:${item.id}`, text(app.language, 'loadingList'), async () => {
      const result = await request(app.api, 'GET', `/approvals/${encodeURIComponent(item.approvalId)}`);
      app.waitingRecord = { kind: 'approval', approval: result.data, item };
    });
    return;
  }
  if (item.unitId) {
    app.store.selected.unitId = item.unitId;
    // A cluster left selected would keep its own inspector over the agent.
    app.store.selected.groupId = null;
  }
  const label = text(app.language, "loadingDetails", { name: item.title || item.id });
  if (item.approvalId) {
    settle(app, `waiting:${item.id}`, label, async () => {
      const result = await request(app.api, "GET", "/approvals/:approvalId", { params: { approvalId: item.approvalId } });
      app.waitingRecord = { kind: "approval", approval: result.data, item };
    });
    return;
  }
  if (item.taskId) {
    settle(app, `waiting:${item.id}`, label, async () => {
      const result = await request(app.api, "GET", "/tasks/:taskId", { params: { taskId: item.taskId } });
      app.waitingRecord = { kind: "review", task: result.data, item };
    });
    return;
  }
  if (item.chatId) {
    // These open a conversation, which the inspector shows once Waiting is out of its way.
    if (app.layout !== "phone") app.waitingOpen = false;
    settle(app, `waiting:${item.id}`, label, async () => {
      const result = await request(app.api, "GET", "/chats/:chatId", { params: { chatId: item.chatId } });
      app.waitingRecord = { kind: "chat", chat: result.data, item };
      if (app.layout === "phone") app.mode = "hierarchy";
      app.tab = "chats";
      await showChat(app, result.data);
    });
    return;
  }
  if (item.messageId) {
    settle(app, `waiting:${item.id}`, label, async () => {
      const result = await loadMailboxMessage(app.api, "root:master", item.messageId);
      app.waitingRecord = { kind: "message", message: result.data, item };
    });
    return;
  }
  app.waitingRecord = { kind: "question", item };
  if (app.layout === "phone") app.mode = "hierarchy";
  else app.waitingOpen = false;
  if (item.unitId) openExistingDirect(app, item.unitId);
  else if (!app.disposed) renderShell(app);
}

// `compact` is the record opened in the Waiting panel: a review there is the short card with Open task.
function renderWaitingRecord(app, t, record = app.waitingRecord, compact = false) {
  const document = app.root.ownerDocument;
  const block = element(document, "div", { "data-waiting-record": record?.kind ?? "" });
  if (!record) return block;
  const extension = record.item?.extension ?? app.waitingList?.items?.find(item => item.approvalId === record.approval?.id)?.extension;
  if (extension) block.append(element(document, 'p', { 'data-plan-extension': 'true', text: startText(app.language, 'extension', { count: extension.count, task: extension.taskId ?? '' }) }),
    element(document, 'p', { 'data-extension-reason': 'true', text: extension.reason }));
  const caps = app.store.capabilities ?? [];
  if (record.kind === "approval" && record.approval && caps.includes("approval.answer")) {
    block.append(approvalCard(app, t, record.approval));
    return block;
  }
  if (record.kind === "review" && record.task && (caps.includes("task.status") || caps.includes("task.accept") || caps.includes("task.send-back"))) {
    const phone = app.store.audience === "phone";
    const noteDraft = inputDrafts(app).notes.get(record.task.id);
    const taskBusy = activityPending(app, `task:${record.task.id}`) || activityPending(app, `undo:${record.task.id}`);
    block.append(renderTask(document, record.task, t, (item, status, note) => status === "open" ? confirmSendBack(app, item, note) : setTaskStatus(app, item, status, note), !phone && caps.includes("task.undo") ? (item) => undoSelected(app, item) : null, noteDraft?.value ?? "", (value, start, end) => {
      inputDrafts(app).notes.set(record.task.id, { value, start: Number.isInteger(start) ? start : value.length, end: Number.isInteger(end) ? end : value.length });
      syncViewerDirty(app);
    }, phone ? canAccept(record.task) : canSendBack(record.task), taskBusy, compact ? { request: requestBrief(record.task.request), onOpen: () => openWaitingTask(app, record),
      noteShown: noteDraft != null, onReveal: () => inputDrafts(app).notes.set(record.task.id, { value: "", start: 0, end: 0 }) } : null, { language: app.language }));
    return block;
  }
  if (record.kind === "message" && record.message) {
    block.append(element(document, "article", { "data-mailbox-detail": record.message.id, text: record.message.body || record.message.subject || "" }));
    if (canMarkMailbox(app.store.audience, caps, "root:master")) {
      block.append(element(document, "button", {
        type: "button",
        class: "btn",
        "data-action": "mark-read",
        text: t("markRead"),
        onclick: () => settle(app, `read:${record.message.id}`, text(app.language, "working"), async (action) => {
          await markMailboxRead(app.api, "root:master", [record.message.id], action.operation);
          await refreshWaiting(app);
        }),
      }));
    }
    return block;
  }
  block.append(element(document, "p", { text: record.item?.title || record.approval?.display || record.task?.title || "" }));
  return block;
}

function renderCollection(app, t) {
  const document = app.root.ownerDocument;
  const list = app.tab === "chats" ? app.chatList : app.unitList;
  const block = element(document, "div", { class: "list-block" });
  if (!list) {
    block.append(skeletonMark(document, t("loadingList")));
    return block;
  }
  if (app.layout === "phone") list.rowHeight = 44;
  const search = element(document, "input", {
    class: "search",
    type: "search",
    value: list.query,
    placeholder: t("search"),
    "aria-label": t("search"),
    oninput: (event) => {
      app.restoreSearch = true;
      setQuery(list, event.target.value);
    },
  });
  const rows = collectionRows(app, t, list);
  // The list is only "loading" for the person while it has nothing to show. Rows already drawn stay, and a reload behind them says nothing.
  const showing = rows.some((row) => row.unit || row.kind === "cluster" || row.kind === "chat");
  const loading = list.status === "loading" || list.status === "idle", waiting = loading && !showing;
  const status = list.status === "error" ? t("listError") : waiting ? "" : list.status === "empty" ? (list.query ? t("emptySearch") : emptyCollectionText(t, list.name)) : t("listTotal", { count: formatNumber(app.language, list.total ?? rows.length) });
  // A list that shows rows says its count only to assistive technology; the board shows the rows, not a count.
  const total = element(document, "p", { class: `list-total${list.status === "ready" || (loading && showing) ? " visually-hidden" : ""}`, "data-total": String(list.total ?? ""), "data-list-status": list.status, text: status });
  // One mark carries the loading text, so the sentence is never written twice; it shows the rows to come.
  const skeleton = waiting ? skeletonMark(document, t("loadingList"), "rows", { "data-list-progress": "true" }) : null;
  if (list.status === "error") {
    total.append(element(document, "button", {
      type: "button",
      class: "btn",
      "data-action": "retry-list",
      text: t("retry"),
      onclick: () => reloadList(list),
    }));
  }
  const host = element(document, "div", { class: "list", role: "listbox", "aria-label": t(app.tab), "data-collection": "true", "aria-busy": list.status === "loading" ? "true" : null });
  if (app.tab === "hierarchy") {
    host.addEventListener("contextmenu", (event) => hierarchyMenu(app, event));
    host.addEventListener("keydown", (event) => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) hierarchyMenu(app, event);
      else if (app.layout !== "phone" && (event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === "a") { event.preventDefault?.(); pickEverything(app); }
      else if (app.layout !== "phone" && (event.key === "Delete" || event.key === "Backspace")) { event.preventDefault?.(); deletePicked(app, event.target?.closest?.("[data-id]")?.getAttribute?.("data-id")); }
      else if (event.key === "Escape" && app.hierarchySelection?.size) { app.hierarchySelection.clear(); renderShell(app); }
    });
  }
  const handlers = {
    selectedId: app.tab === "chats" ? app.store.selected.chatId : app.store.selected.groupId ? `cluster:${app.store.selected.groupId}` : app.store.selected.unitId,
    ...(app.tab === "hierarchy" && app.layout !== "phone" ? {
      isSelected: (row) => app.hierarchySelection?.size ? app.hierarchySelection.has(row.id) : row.id === (app.store.selected.groupId ? `cluster:${app.store.selected.groupId}` : app.store.selected.unitId),
      onPick: (row, how) => pickRow(app, row, how),
    } : {}),
    onActivate: (row, kind) => {
      // A plain click ends a multiple pick, and what it opens takes the inspector from Waiting.
      if (app.hierarchySelection?.size) app.hierarchySelection.clear();
      if (row.kind !== "heading" && row.kind !== "service" && row.kind !== "quiet") app.waitingOpen = false;
      if (row.kind === "cluster") {
        if (kind === 'single' && app.lastClusterClick?.id === row.groupId && app.api.now() - app.lastClusterClick.at < 500) kind = 'double';
        app.lastClusterClick = kind === 'single' ? { id: row.groupId, at: app.api.now() } : null;
        if (kind === 'double') openCluster(app, row.groupId);
        selectGroup(app, row.groupId);
        if (kind === 'double') app.pendingClusterFlight = row.groupId;
        else toggleGroup(app.hierarchy, row.id);
      } else if (row.kind === 'worktree') {
        selectGroup(app, row.groupId);
        if (kind === 'double') app.pendingClusterFlight = row.groupId;
      } else if (row.kind === 'service') {
        if (serviceSetupAllowed(app)) openStartAgent(app, null, false, { service: row.role, anchor: null });
      } else if (row.kind === "quiet") {
        app.quietChatsOpen = app.quietChatsOpen !== true;
      } else if (row.kind === "chat") {
        app.store.selected.chatId = row.id;
      } else if (row.unit) {
        if (app.layout !== "phone") {
          if (kind === "single" && app.lastUnitClick?.id === row.unit.id && app.api.now() - app.lastUnitClick.at < 500) kind = "double";
          app.lastUnitClick = kind === "single" ? { id: row.unit.id, at: app.api.now() } : null;
        }
        activateUnit(app, row.unit, kind);
        if (app.layout !== "phone" && app.tab === "hierarchy") app.pendingChat = { unitId: row.unit.id, create: true };
        if (app.layout === "phone") takePendingChat(app);
        loadInspector(app, row.unit.id);
      }
      if (row.kind === "chat") {
        const chat = app.chatList?.catalog?.find((item) => item.id === row.id) ?? app.chatList?.items?.find((item) => item.id === row.id);
        if (chat) showChat(app, chat);
      }
      renderShell(app);
    },
    onReveal: (groupId, count) => {
      revealGroup(app.hierarchy, groupId, count);
      renderShell(app);
    },
  };
  app.activeList = list;
  app.activeRows = rows;
  app.activeHandlers = handlers;
  // With no cluster yet, the hint sits under the Clusters heading at the top, not at the foot of the panel.
  const noClusters = app.tab === 'hierarchy' && ![...app.store.indexes.groups.values()].some(group => !group.deleted)
    ? element(document, 'p', { class: 'start-hint empty-clusters', text: startText(app.language, 'noClusters') }) : null;
  // The bar floats over the foot of the list, so the rows do not move under the pointer when it appears.
  const bar = app.tab === "hierarchy" && app.layout !== "phone" ? pickBar(app) : null;
  if (bar) host.setAttribute("class", "list has-pick-bar");
  block.append(search, total, ...(skeleton ? [skeleton] : []), host, ...(bar ? [bar] : []));
  if (noClusters) block.append(noClusters);
  if (app.tab === "chats" && app.layout !== "phone") {
    block.append(element(document, "button", { type: "button", class: "btn", "data-action": "archived-chats", "aria-pressed": String(Boolean(app.archivedChats)), text: t("finalArchived"), onclick: () => {
      app.archivedChats = !app.archivedChats;
      list.filters = app.archivedChats ? { archived: "true" } : { listed: "true" };
      reloadList(list);
    } }));
  }
  if (list.status === "empty" && list.query) block.append(clearSearchButton(document, t, list));
  if (list.status === "empty" && !list.query) {
    const next = emptyCollectionAction(app, document, t, list);
    if (next) block.append(next);
  }
  return block;
}

function emptyIssues(app, document, t) {
  const block = element(document, "div");
  block.append(element(document, "p", { "data-empty": "issues", text: t("emptyIssues") }));
  if (app.unitList) {
    block.append(element(document, "button", {
      type: "button",
      class: "btn",
      "data-action": "refresh-issues",
      text: t("refreshList"),
      onclick: () => reloadList(app.unitList),
    }));
  }
  return block;
}

function showMapButton(app, document, t) {
  return element(document, "button", {
    type: "button",
    class: "btn",
    "data-action": "show-map",
    text: t(app.layout === "phone" ? "chats" : "showMap"),
    onclick: () => navigate(app, "hierarchy"),
  });
}

function clearSearchButton(document, t, list) {
  return element(document, "button", {
    type: "button",
    class: "btn",
    "data-action": "clear-search",
    text: t("clearSearch"),
    onclick: () => setQuery(list, ""),
  });
}

function emptyCollectionText(t, name) {
  if (name === "chats") return t("emptyChats");
  if (name === "waiting") return t("emptyWaiting");
  if (name === "units") return t("emptyUnits");
  return t("emptyCollection");
}

function emptyCollectionAction(app, document, t, list) {
  if (list.name === "units" || (list.name !== "chats" && list.name !== "waiting")) {
    return element(document, "button", {
      type: "button",
      class: "btn",
      "data-action": "refresh-list",
      text: t("refreshList"),
      onclick: () => reloadList(list),
    });
  }
  return showMapButton(app, document, t);
}

function onEscapeKey(app, event) {
  if (event.key !== 'Escape' || app.layout === 'phone' || event.defaultPrevented) return;
  if (event.target?.closest?.('[data-context-menu]') || app.root.ownerDocument.querySelector?.('dialog[open]')) return;
  let opener = null;
  if (app.queuePanelOpen) { app.queuePanelOpen = false; opener = 'open-notifications'; }
  else if (app.waitingOpen) app.waitingOpen = false;
  else if (app.inspectorOpen && app.mode === 'map' && windowAtMost(app, INSPECTOR_DRAWER_WIDTH)) { app.inspectorOpen = false; opener = 'toggle-inspector'; }
  else if (app.catalogOpen && windowAtMost(app, SIDE_DRAWER_WIDTH)) { app.catalogOpen = false; opener = 'toggle-catalog'; }
  else { stopChatUnderPointer(app, event); return; }
  event.preventDefault?.();
  renderShell(app);
  if (opener === 'toggle-inspector') refitBesideDrawer(app);
  restoreInvoker(app, opener);
}

// Esc with nothing open to close stops the run of the chat panel the pointer is over, as that chat's own Stop does (a start being made is cancelled,
// as in its field); with the pointer over no chat it does nothing, and so it does while the focus is in a text field of another chat (board 4-03j).
export function stopChatUnderPointer(app, event) {
  const document = app.root.ownerDocument, at = app.pointerAt;
  if (!at || typeof document.elementFromPoint !== 'function') return false;
  const panel = document.elementFromPoint(at.x, at.y)?.closest?.('[data-conversation-panel]');
  if (!panel) return false;
  const active = document.activeElement, editable = active && (['INPUT', 'TEXTAREA'].includes(active.tagName) || active.isContentEditable === true);
  if (editable && !panel.contains(active) && active.closest?.('[data-conversation-panel]')) return false;
  const stop = panel.querySelector('[data-action="stop"]');
  if (!stop || stop.disabled) return false;
  event.preventDefault?.();
  stop.click();
  return true;
}

// A click anywhere but on the Activity panel and the button that opens it closes the panel.
function closeBarPanels(app, event) {
  if (app.layout === 'phone') return;
  const inside = selector => Boolean(event.target?.closest?.(selector));
  const queue = app.queuePanelOpen && !inside("[data-queue-panel], [data-action='open-notifications'], [data-action='open-queue']");
  if (queue) { app.queuePanelOpen = false; renderShell(app); }
}

// The stylesheet turns the inspector into a drawer below this width, and the side panels below the next one.
const INSPECTOR_DRAWER_WIDTH = 1180;
const SIDE_DRAWER_WIDTH = 987;

function windowAtMost(app, width) {
  const view = app.root.ownerDocument.defaultView;
  if (typeof view?.matchMedia === 'function') return view.matchMedia(`(max-width: ${width}px)`).matches;
  return (view?.innerWidth ?? Infinity) <= width;
}

// Ctrl or Cmd+A, Delete and Escape (which ends a pick) work on the Map screen wherever the focus is, unless it is in a field or a dialog:
// the rows are drawn again after a click, so the focus does not stay on the list.
function onPickKey(app, event) {
  if (app.layout === 'phone' || app.mode !== 'map' || event.defaultPrevented) return;
  const target = event.target;
  if (target?.closest?.('input, textarea, select, [contenteditable="true"], dialog, [data-context-menu]') || app.root.ownerDocument.querySelector?.('dialog[open]')) return;
  if (target?.closest?.('.map-host, [data-map-host], .map') ) return;
  if ((event.ctrlKey || event.metaKey) && String(event.key).toLowerCase() === 'a' && app.tab === 'hierarchy') {
    event.preventDefault?.();
    pickEverything(app);
  } else if (event.key === 'Escape' && app.hierarchySelection?.size) {
    app.hierarchySelection.clear();
    renderShell(app);
  } else if (event.key === 'Delete') {
    if (app.hierarchySelection?.size) { event.preventDefault?.(); deletePicked(app); return; }
    const units = [...(app.mapState?.selection ?? [])];
    if (units.length || app.store.selected.groupId) { event.preventDefault?.(); app.mapState?.onDelete?.({ units, cluster: units.length ? null : app.store.selected.groupId }); }
  }
}

function viewStorage(document) {
  try { return document.defaultView?.localStorage ?? null; } catch { return null; }
}

function startMachine(app) { return app.store.settings?.service?.machine ?? app.store.view?.mind?.machine; }

async function openSharedAdd(app, update = null) {
  if (app.layout === 'phone' || app.startDialog || !app.store.capabilities.includes('settings.write')) return;
  if (update && !update.source) {
    try {
      const report = (await getAdditions(app.api, startMachine(app))).data;
      app.store.additions.report = report;
      const accepted = report.items.find(item => item.id === update.additionId);
      if (!accepted) throw new ApiError(404, 'addition_not_found', addText(app.language, 'error_addition_not_found'));
      update = accepted;
    } catch (error) { noteAction(app, error); renderShell(app); return; }
  }
  app.addController ??= createAddController(app.api, { state: app.store.additions, onAccepted: async result => {
    await loadStartReports(app);
    if (app.settingsState) await loadSettingsSections(app);
    const repository = result.items.find(item => item.kind === 'repository');
    if (repository) {
      const cluster = acceptedRepositoryCluster([...app.store.indexes.groups.values()], repository);
      if (cluster) { navigate(app, 'map'); selectGroup(app, cluster.id); revealAcceptedCluster(app, cluster); }
    }
    const item = result.items[0];
    showMapToast(app, repository ? addText(app.language, 'repoAdded', { project: repository.title }) : addText(app.language, item.unitCount === 1 ? 'addedOne' : 'addedMany', { name: item.title, count: item.unitCount }));
    renderShell(app);
  } });
  openAdd(app.addController, app.root.ownerDocument, { language: app.language, machine: startMachine(app), update });
}

function revealAcceptedCluster(app, cluster) {
  const seen = new Set(); let current = cluster;
  while (current && !seen.has(current.id)) {
    seen.add(current.id); app.hierarchy.collapsed.delete(`cluster:${current.id}`);
    const parent = app.store.indexes.groups.get(current.parentId);
    if (parent) revealGroup(app.hierarchy, `cluster:${parent.id}`, app.store.indexes.groups.size);
    current = parent;
  }
  app.pendingClusterFlight = cluster.id;
  renderShell(app);
}

function confirmRemoveAddition(app, item) {
  let retained = null;
  confirmModal(app.root.ownerDocument, { title: addText(app.language, 'removeTitle', { name: item.title }),
    body: addText(app.language, 'removeContent'), confirm: addText(app.language, 'remove'), cancel: addText(app.language, 'cancel'), retry: addText(app.language, 'retry'),
    onConfirm: async () => {
      try {
        const result = await removeAddition(app.api, startMachine(app), item.additionId, item.revision, retained);
        await loadStartReports(app); await loadSettingsSections(app);
        showMapToast(app, addText(app.language, 'removeTitle', { name: item.title }), async record => {
          await undoChange(app.api, result.data.changeId, record.operation); await loadStartReports(app); await loadSettingsSections(app);
        }, result.data.undoUntil); renderShell(app);
      } catch (error) { retained = error.operation ?? retained; throw error; }
    } });
}

function unconfirmedStartOperation(error) { return !error.status || error.status >= 500 ? error.operation ?? null : null; }

// The four reports are heavy to build. Calls that arrive while they load are folded into one more load after it, instead of
// each starting its own set: a deletion and the change it announces used to read everything twice at the same time.
function loadStartReports(app) {
  if (app.layout === 'phone' || app.disposed) return Promise.resolve();
  if (app.startReportFlight) { app.startReportFlight.again = true; return app.startReportFlight.promise; }
  const flight = { again: false, promise: null };
  flight.promise = (async () => {
    try {
      do {
        flight.again = false;
        const machine = startMachine(app), ticket = (app.startReportTicket ?? 0) + 1;
        app.startReportTicket = ticket;
        await readStartReports(app, machine, ticket);
      } while (flight.again && !app.disposed);
    } finally { if (app.startReportFlight === flight) app.startReportFlight = null; }
  })();
  app.startReportFlight = flight;
  app.startReportPending = flight.promise;
  return flight.promise;
}

async function readStartReports(app, machine, ticket) {
  try {
    const [projects, agents, clusters, additions, keys] = await Promise.all([
      request(app.api, 'GET', '/settings/projects', { query: { machine } }),
      request(app.api, 'GET', '/settings/agents', { query: { machine } }),
      collectPages(app.api, '/clusters', { limit: 200 }),
      app.store.capabilities.includes('settings.write') ? getAdditions(app.api, machine) : Promise.resolve({ data: { items: [] } }),
      // The saved API keys give the setup card its key lines (board 4-01); a service without the route (404) gives none: `null`.
      request(app.api, 'GET', '/settings/keys', { query: { machine } }).then(result => result.data?.items ?? [], () => null),
    ]);
    if (app.disposed || ticket !== app.startReportTicket) return;
    app.startProjects = projects.data; app.startAgents = agents.data; app.startKeys = keys; app.startPermissionsStale = true;
    app.store.additions.report = additions.data;
    app.store.indexes.groups = new Map(clusters.items.map(cluster => [cluster.id, cluster]));
    app.startError = null;
    if (app.store.selected.groupId && !app.store.indexes.groups.has(app.store.selected.groupId)) app.store.selected.groupId = null;
    renderShell(app);
  } catch (error) {
    if (app.disposed || ticket !== app.startReportTicket) return;
    app.startError = error;
  }
}

// The agent inspector says whether a Claude Code or Cursor agent asks first or works automatically. That needs the permissions report,
// which is read only when such an agent is shown, so the cluster reports above never wait for it.
function refreshPermissions(app) {
  if (app.permissionsLoading || app.layout === 'phone' || app.disposed) return;
  app.permissionsLoading = true; app.startPermissionsStale = false;
  request(app.api, 'GET', '/settings/permissions', { query: { machine: startMachine(app) } })
    .then(result => { app.startPermissions = result.data; app.permissionsFailedAt = 0; }, () => { app.permissionsFailedAt = Date.now(); })
    .finally(() => { app.permissionsLoading = false; if (!app.disposed) renderShell(app); });
}

function rememberOverseerOffer(app) {
  app.overseerOffered = true;
  try { app.startStorage?.setItem(`hivem1nd:overseer:${app.selectedFolder}`, 'dismissed'); } catch { /* Storage can be unavailable in a private viewer. */ } // Compatibility: retain persisted viewer preferences and the preload bridge identity.
}

function overseerListed(units) {
  return Array.isArray(units) && units.some(unit => unit && unit.removed !== true && (unit.id === 'root:overseer' || unit.role === 'overseer'));
}

function overseerExists(app) {
  const view = app.store.view;
  return overseerListed(view?.units) || overseerListed(view?.allUnits) || overseerListed(app.unitList?.catalog) || overseerListed([...(app.store.indexes?.units?.values?.() ?? [])]);
}

function mindHasClusters(app) {
  return [...(app.store.indexes?.groups?.values?.() ?? [])].some(group => group && group.deleted !== true);
}

// First open and the offers after it live in the conversation of the Overseer. Nothing opens a window: the agent choice stands where the
// Overseer's first message will be, and what discovery found is offered as action cards under that conversation, one answer at a time.
function onboardingState(app) {
  return app.onboarding ??= { pick: { selected: null, busy: false, error: null, retained: null, held: false },
    repository: { mode: 'summary', selected: null, busy: false, error: null, retained: null, last: null }, accounts: new Map(), accountOffers: [], notes: [] };
}

// A person who answered Later in an earlier version keeps that answer; the explicit Create your Overseer button stays for them.
function overseerDismissed(app) {
  let dismissed = app.overseerOffered === true;
  try { dismissed ||= app.startStorage?.getItem(`hivem1nd:overseer:${app.selectedFolder}`) === 'dismissed'; } catch { /* In-memory dismissal still applies. */ } // Compatibility: retain persisted viewer preferences and the preload bridge identity.
  return dismissed;
}

// The agent choice shows once the reads of the first open have ended and there is no Overseer in this M1ND.
export function onboardingVisible(app) {
  return app.layout !== 'phone' && app.mode === 'map' && app.onboardingReady === true && !app.disposed && app.store.capabilities.includes('unit.create')
    && Boolean(app.startAgents) && !app.startError && !overseerExists(app) && !overseerDismissed(app) && !app.waitingOpen
    && !app.store.selected.unitId && !app.store.selected.chatId && !app.store.selected.groupId && !app.thread?.chat
    && !(app.mapState?.selection?.size > 0) && !['loading', 'idle', 'error'].includes(app.unitList?.status);
}

function pickOptions(app) {
  return agentOptions({ clients: app.startAgents?.connectedClients ?? [], items: app.startAgents?.items ?? [], language: app.language });
}

function pickSelection(app, options) {
  const pick = onboardingState(app).pick;
  if (!options.some(option => option.id === pick.selected && option.available)) pick.selected = defaultSelection(options, app.startAgents?.defaultRunsIn);
  return pick.selected;
}

function startFailure(app, error) {
  const code = error?.code;
  return code && Object.hasOwn(ACTION_COPY, code) && code !== 'service_unavailable' ? actionText(app.language, code) : startText(app.language, 'startFailed');
}

// First open with no provider found (board 3-1): the conversation column holds one centered line and one button, and the setup goes on in
// Settings, Agents. A computer with a provider keeps the choice of the Overseer's agent below.
function renderNoProvider(app) {
  const document = app.root.ownerDocument;
  return element(document, 'section', { class: 'o-panel o-chat o-noprovider', 'data-onboarding': 'no-provider', 'data-onboarding-empty': 'true' },
    element(document, 'div', { class: 'o-noprovider-body' },
      element(document, 'span', { class: 'o-av o-noprovider-mark', 'aria-hidden': 'true' }, icon(document, 'settings')),
      element(document, 'p', { class: 'o-noprovider-text', text: text(app.language, 'setupNeedsProvider') }),
      element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'connect-agent', onclick: () => navigate(app, 'settings', 'agents') }, element(document, 'span', { text: text(app.language, 'setupContinue') }))));
}

function renderOnboardingPick(app) {
  const options = pickOptions(app), pick = onboardingState(app).pick, selected = pickSelection(app, options);
  if (!options.length) return renderNoProvider(app);
  pick.held ||= Boolean(readHeldChoice(app.startStorage, app.selectedFolder));
  const root = renderFirstOpen(app.root.ownerDocument, { language: app.language, options, selected, busy: pick.busy, held: pick.held, error: pick.error ? startFailure(app, pick.error) : null }, {
    onSelect: (id, keyboard = false) => {
      if (pick.selected !== id) { pick.selected = id; pick.retained = null; pick.error = null; }
      renderShell(app);
      // An arrow moves the choice and the focus with it, the way a radio group does.
      if (keyboard) app.root.querySelector(`[data-onboarding-option="${id}"]`)?.focus?.();
    },
    onStart: () => startOverseer(app),
    onConnect: () => { navigate(app, 'settings', 'agents'); },
  });
  // After Start, on a computer that found a M1ND on the network (B21e, B15): the offer, the request with its code, its end.
  // It goes on in the same conversation, under the held choice, and the conversation shows its end.
  const entry = entryNode(app), transcript = root.querySelector?.('.o-tr');
  if (entry && transcript) {
    transcript.className += ' has-entry';
    transcript.append(entry);
    queueMicrotask(() => { transcript.scrollTop = transcript.scrollHeight ?? 0; });
  } else if (entry) root.append(entry);
  return root;
}

// ---- the first open of a computer that may join a M1ND on its network (B21e, B15). The service's network says whether a M1ND
// runs nearby; Start then chooses create when none does, or holds the agent choice and offers to join in the Overseer's
// conversation. Joining asks the member; both computers show one code; the answer is given there.
const ENTRY_POLL_MS = 3000;

async function readEntry(app) {
  if (app.layout === 'phone' || app.disposed || !app.store.capabilities.includes('home.manage')) return null;
  // The asks list carries the entry of this computer when its service has a network; reading it writes nothing and draws nothing.
  try { const result = await request(app.api, 'GET', '/asks'); app.asks = result.data; } catch { /* the asks read before stay */ }
  app.entry = app.asks?.entry ?? null;
  const step = entryStep(app.entry).step;
  app.joinCandidate = ['offer', 'waiting', 'importing', 'ended'].includes(step);
  return app.entry;
}

function entryNode(app) {
  if (!app.entry || !onboardingState(app).pick.held) return null;
  const document = app.root.ownerDocument, step = entryStep(app.entry), language = app.language, busy = app.entryBusy === true;
  const self = app.entry.machine ?? startMachine(app);
  if (step.step === 'offer') return renderJoinOffer(document, { language, host: step.host, at: app.entryOfferedAt ?? null, busy, onJoin: () => askToJoin(app, step), onCreate: () => startOwnMind(app) });
  if (step.step === 'waiting') {
    return element(document, 'div', { class: 'dv-entry', 'data-entry': 'waiting' },
      renderJoinOffer(document, { language, host: step.host, at: app.entryOfferedAt ?? step.since }).firstChild,
      renderJoinRecord(document, { language, host: step.host, self, askedAt: step.since, answeredAt: step.since }),
      renderJoinWaiting(document, { language, host: step.host, self, verification: step.verification, since: step.since, expiresAt: step.expiresAt, busy, onCancel: () => entryAction(app, { action: 'cancel-join' }) }));
  }
  if (step.step === 'importing') return renderJoinImporting(document, { language, host: step.host });
  if (step.step === 'ended') return renderJoinEnded(document, { language, host: step.host, phase: step.phase, busy, onAgain: () => askToJoin(app, entryStep({ ...app.entry, join: null })), onCreate: () => startOwnMind(app) });
  return null;
}

async function entryAction(app, body) {
  app.entryBusy = true; renderShell(app);
  try { app.entry = (await perform(app.api, { method: 'POST', path: '/relan', body })).data ?? app.entry; await readEntry(app); }
  catch (error) { noteAction(app, error); }
  app.entryBusy = false;
  pollEntry(app);
  if (!app.disposed) renderShell(app);
}

// Ask to join: this computer chooses join, then asks the member it found; the code appears on both computers.
async function askToJoin(app, step) {
  const found = step?.host ? step : entryStep(app.entry);
  if (app.entry?.entry?.choice !== 'join') await entryAction(app, { action: 'choose', choice: 'join' });
  await entryAction(app, { action: 'request-join', ...(found.relanId ? { relanId: found.relanId } : {}), ...(found.address ? { host: found.address } : {}) });
}

// Start a new M1ND: this computer creates its own network, and the Overseer is created with the held choice.
async function startOwnMind(app) {
  await entryAction(app, { action: 'choose', choice: 'create' });
  if (app.entry?.entry?.choice !== 'create') return;
  const pick = onboardingState(app).pick;
  app.joinCandidate = false; pick.held = false;
  releaseHeldChoice(app.startStorage, app.selectedFolder);
  await startOverseer(app);
}

// While a request waits or the M1ND is being received, the network is read again; once joined the lists are read again.
function pollEntry(app) {
  clearTimeout(app.entryTimer);
  const step = entryStep(app.entry).step;
  if (!['waiting', 'importing'].includes(step) || app.disposed) return;
  app.entryTimer = setTimeout(async () => {
    const before = entryStep(app.entry).step;
    await readEntry(app);
    const after = entryStep(app.entry).step;
    if (before !== after && after === 'none' && app.entry?.paired) {
      onboardingState(app).pick.held = false; app.joinCandidate = false;
      if (app.unitList) await reloadList(app.unitList).catch(() => {});
      if (!overseerExists(app)) { releaseHeldChoice(app.startStorage, app.selectedFolder); await startOverseer(app); }
    }
    if (!app.disposed) renderShell(app);
    pollEntry(app);
  }, ENTRY_POLL_MS);
  app.entryTimer.unref?.();
}

// Start creates the Overseer through the same owner and runtime checks as any other agent. On a computer that may join a M1ND that
// already exists (app.joinCandidate, set by the entry flow), the choice is only held here, and nothing is created or published.
async function startOverseer(app) {
  const pick = onboardingState(app).pick, option = pickOptions(app).find(item => item.id === pick.selected);
  if (pick.busy || pick.held || pick.checking || !option?.available) return;
  // An Overseer that appeared meanwhile is never started again, whoever owns it.
  if (overseerExists(app)) { renderShell(app); return; }
  // The first open chooses how this computer enters a M1ND: create when none runs nearby, otherwise the offer to join.
  // Start answers at once: the choice shows busy while the network is read, as it does while the Overseer is created.
  pick.checking = true; pick.busy = true; pick.error = null; renderShell(app);
  let step;
  try { step = entryStep(await readEntry(app)).step; } finally { pick.checking = false; }
  if (step === 'create') {
    try { app.entry = (await perform(app.api, { method: 'POST', path: '/relan', body: { action: 'choose', choice: 'create' } })).data ?? app.entry; }
    catch (error) { pick.busy = false; pick.error = error; renderShell(app); return; }
  }
  if (joinPending(app)) {
    pick.busy = false;
    holdChoice(app.startStorage, app.selectedFolder, option.choice);
    app.entryOfferedAt ??= new Date(app.api.now?.() ?? Date.now()).toISOString();
    pick.held = true; renderShell(app); pollEntry(app); return;
  }
  // Still busy since Start: the creation goes on without drawing again, so the focus stays on the choice.
  try {
    const result = await startApi.createOverseer(app.api, { machine: startMachine(app), runsIn: option.choice, fresh: true, expectedRevision: null }, pick.retained);
    const unit = result.data;
    pick.busy = false; pick.retained = null;
    rememberOverseerOffer(app); releaseHeldChoice(app.startStorage, app.selectedFolder);
    app.store.indexes.units.set(unit.id, unit); app.store.selected.unitId = unit.id; app.store.selected.groupId = null; app.store.selected.chatId = null;
    app.openingConversationSelected = true; app.thread = null;
    app.pendingChat = { unitId: unit.id, create: app.store.capabilities.includes('chat.manage') };
    if (app.unitList) await reloadList(app.unitList);
    await Promise.all([loadStartReports(app), loadAccountOffers(app)]);
    await loadInspector(app, unit.id); renderShell(app);
  } catch (error) {
    if (app.disposed) return;
    pick.busy = false; pick.error = error ?? new Error('start');
    pick.retained = unconfirmedStartOperation(error) ?? pick.retained;
    renderShell(app);
  }
}

// What the sessions of a conversation borrow from the shell (B21b): drawing again, notices, the machine, opening what was created.
function sessionHost(app) {
  return app.sessionHost ??= {
    render: () => { if (!app.disposed) renderShell(app); },
    note: error => noteAction(app, error),
    errorText: error => actionText(app.language, error?.code),
    machine: () => startMachine(app),
    selectCreated: data => selectCreatedConversation(app, data),
    refreshChoices: () => loadStartReports(app).catch(() => {}),
    post: async body => { if (app.thread?.chat) await postMessage(app.api, app.thread, { body }); },
    refresh: async unitId => { if (!app.disposed && unitId) await Promise.resolve(loadInspector(app, unitId)).catch(() => {}); },
    openSettings: tab => { navigate(app, 'settings', tab === 'general' ? 'appearance' : tab); },
    get pickFolder() { const host = app.folderPicker ?? app.embeddedHost; return typeof host?.browseFolder === 'function' ? () => host.browseFolder() : null; },
    linkFolder: folder => linkPickedFolder(app, folder),
    openWork: unit => { const view = sessionViewFor(app, sessionForUnit(app, unit.id)); if (view) selectSessionTab(app, view, 'work'); },
    unitName: id => { const unit = unitById(app, id); return unit ? unitDisplayName(unit) : ''; },
    focus: (selector, caret = null) => { const node = app.root.querySelector(selector); node?.focus?.(); if (caret !== null) node?.setSelectionRange?.(caret, caret); },
  };
}

// A folder chosen in the computer's picker is linked to this M1ND: as a repository when it is one, otherwise as a folder.
async function linkPickedFolder(app, folder) {
  const machine = startMachine(app);
  const linkAs = async kind => {
    const report = (await request(app.api, 'GET', '/settings/projects', { query: { machine } })).data;
    return (await startApi.createClusterLink(app.api, { machine, kind, path: folder, expectedReportRevision: report.revision })).data.link;
  };
  let link;
  try { link = await linkAs('repository'); } catch (error) { if (error?.status !== 422) throw error; link = await linkAs('folder'); }
  const title = String(folder).split(/[\\/]/).filter(Boolean).at(-1) ?? String(folder);
  const operation = createOperation({ method: 'POST', path: '/clusters', body: { title, parentId: null, link, machine, confirmed: true } });
  const result = await request(app.api, 'POST', '/clusters', { operation });
  await loadStartReports(app);
  return result.data;
}

// The accounts found on this machine that wait for an answer. They are read once the first open ends and again after each answer.
export async function loadAccountOffers(app) {
  if (app.disposed || app.layout === 'phone' || !app.store.capabilities.includes('settings.write')) return;
  const state = onboardingState(app);
  try { state.accountOffers = (await startApi.getAccountOffers(app.api)).data?.pending ?? []; } catch { return; }
  for (const key of [...state.accounts.keys()]) if (!state.accountOffers.some(offer => offer.home === key)) state.accounts.delete(key);
}

// Called when the reads of the first open have ended: the agent choice or the offers can now be drawn.
export function settleOnboarding(app) {
  if (app.disposed || app.layout === 'phone') return;
  app.onboardingReady = true;
  if (app.api) renderShell(app);
}

function repositoryOfferVisible(app) {
  const offer = app.startProjects?.discoveryOffer;
  return Boolean(offer && !offer.dismissed && !app.answeredOffers?.has(offer.id) && repositorySelection(offer).size && !mindHasClusters(app));
}

function addNote(app, key, values = {}) {
  const state = onboardingState(app);
  state.notes = [...state.notes, { key, values }].slice(-3);
}

async function answerRepositories(app, confirmed, ids) {
  const state = onboardingState(app).repository, offer = app.startProjects?.discoveryOffer;
  if (!offer || state.busy) return;
  state.busy = true; state.error = null; state.last = { confirmed, ids }; renderShell(app);
  try {
    await startApi.answerRepositoryOffer(app.api, offer.id, { machine: startMachine(app), repositoryIds: confirmed ? ids : [], confirmed, expectedRevision: offer.revision }, state.retained);
    state.retained = null; state.mode = 'summary'; state.selected = null; state.last = null;
    app.answeredOffers ??= new Set(); app.answeredOffers.add(offer.id);
    if (confirmed) {
      // "N repositories added in M folders." (board 3-2f): the folders are those the added repositories were found in.
      const picked = new Set(ids), folders = (offer.groups ?? []).filter(group => (group.repositories ?? []).some(item => picked.has(item.id))).length;
      addNote(app, ids.length === 1 ? 'repositoryAddedOne' : 'repositoriesAddedIn', { count: ids.length, folders: startText(app.language, folders === 1 ? 'offerFolderOne' : 'offerFolders', { count: folders }) });
    }
    state.busy = false;
    await loadStartReports(app);
  } catch (error) {
    if (app.disposed) return;
    state.busy = false;
    if (STALE_CODES.includes(error?.code)) {
      state.retained = null; state.mode = 'summary'; state.selected = null; state.last = null; addNote(app, 'offerStale');
      await loadStartReports(app).catch(() => {});
    } else { state.error = 'failed'; state.retained = unconfirmedStartOperation(error); }
  }
  renderShell(app);
}

async function answerAccount(app, offer, action) {
  const state = onboardingState(app), card = state.accounts.get(offer.home) ?? { busy: false, error: null, retained: null, action };
  if (card.busy) return;
  state.accounts.set(offer.home, card);
  card.busy = true; card.error = null; card.action = action; renderShell(app);
  try {
    await startApi.answerAccountOffer(app.api, action, { client: offer.client, home: offer.home, label: offer.label }, card.retained);
    state.accounts.delete(offer.home);
    addNote(app, action === 'confirm' ? 'accountAdded' : 'accountSkipped', { name: offer.label });
    await Promise.all([loadAccountOffers(app), loadStartReports(app)]);
  } catch (error) {
    if (app.disposed) return;
    card.busy = false;
    if (STALE_CODES.includes(error?.code)) { state.accounts.delete(offer.home); addNote(app, 'offerStale'); await loadAccountOffers(app); }
    else { card.error = 'failed'; card.retained = unconfirmedStartOperation(error); }
  }
  renderShell(app);
}

// The offers of the Overseer's conversation, placed under its transcript.
function attachOnboardingOffers(app, panel) {
  const state = onboardingState(app), transcript = panel.querySelector?.('.transcript');
  if (!transcript || typeof panel.insertBefore !== 'function') return;
  const offer = app.startProjects?.discoveryOffer, repository = state.repository;
  const showRepository = repositoryOfferVisible(app);
  const choose = () => { repository.mode = 'choose'; repository.selected ??= new Set(repositorySelection(offer)); renderShell(app); };
  const block = renderOffers(app.root.ownerDocument, { language: app.language, notes: state.notes,
    repository: showRepository ? { offer, mode: repository.mode, selected: repository.selected ?? new Set(), busy: repository.busy, error: repository.error } : repository.error ? { offer: null, error: repository.error } : null,
    accounts: state.accountOffers.map(item => ({ offer: item, busy: state.accounts.get(item.home)?.busy === true, error: state.accounts.get(item.home)?.error ?? null })) }, {
    repository: {
      onAddAll: () => answerRepositories(app, true, [...repositorySelection(offer)]), onChoose: choose, onDismiss: () => answerRepositories(app, false, []),
      onToggle: (id, value) => { repository.selected ??= new Set(); if (value) repository.selected.add(id); else repository.selected.delete(id); renderShell(app); },
      onAddSelected: () => answerRepositories(app, true, [...(repository.selected ?? [])]), onBack: () => { repository.mode = 'summary'; renderShell(app); },
      onRetry: () => repository.last && answerRepositories(app, repository.last.confirmed, repository.last.ids),
    },
    account: item => ({ onAdd: () => answerAccount(app, item, 'confirm'), onSkip: () => answerAccount(app, item, 'skip'), onRetry: () => answerAccount(app, item, state.accounts.get(item.home)?.action ?? 'confirm') }),
  });
  if (block) panel.insertBefore(block, transcript.nextSibling ?? null);
  // An Overseer with no message yet opens with the approved greeting (key moments, offer), not with an empty notice above its offers.
  const empty = transcript.querySelector?.('[data-empty="chat"]');
  if (empty && app.onboardingReady) {
    const document = app.root.ownerDocument;
    const greeting = element(document, 'article', { class: 'bubble', 'data-from': 'root:overseer', 'data-own': 'false', 'data-greeting': 'overseer' },
      element(document, 'p', { class: 'bubble-meta' }, element(document, 'strong', { class: 'bubble-from', text: startText(app.language, 'overseer') })),
      element(document, 'p', { text: startText(app.language, 'overseerGreeting') }));
    if (typeof empty.replaceWith === 'function') empty.replaceWith(greeting);
    else if (typeof transcript.insertBefore === 'function') { transcript.insertBefore(greeting, empty); empty.remove?.(); }
  }
}

function openRunsPicker(app, model, onChange, anchor = null) {
  let picker;
  picker = startDialog(app.root.ownerDocument, { view: 'picker', language: app.language, anchor,
    render: () => {
      const view = renderRunsInPicker(app.root.ownerDocument, model, {
        onChoice: choice => { model.choice = choice; onChange?.(); picker.paint(); },
        onDefault: value => { model.useAsDefault = value; }, onAutomatic: value => { model.automatic = value; }, onClose: () => picker.dialog.close(),
      });
      if (model.onSave) view.append(mapButton(app, 'save-runs-in', text(app.language, 'save'), () => model.onSave(picker)));
      return view;
    } });
  return picker;
}

// From the Map a new agent can come with its role chosen, the lead it reports to, and, when no cluster is implied, the
// clusters to choose from.
async function openStartAgent(app, cluster, overseer = false, options = {}) {
  if (app.startDialog || app.layout === 'phone') return;
  // The form needs only the connected agents. They are read on their own, so a folder report that is slow or failed
  // never keeps a new agent from being created; the rest of the reports load beside it.
  if (!app.startAgents) {
    try { app.startAgents = (await request(app.api, 'GET', '/settings/agents', { query: { machine: startMachine(app) } })).data; }
    catch (error) { noteAction(app, error, 'start-agents'); return; }
    loadStartReports(app);
  }
  if (app.disposed || app.startDialog) return;
  // New conversation names no cluster: every cluster is offered with the first chosen, and with none the agent is a root unit.
  let choices = options.clusterChoices ?? null;
  if (!cluster && !overseer && !options.service && !choices) {
    choices = [...app.store.indexes.groups.values()].filter(group => !group.deleted);
    cluster = choices[0] ?? null;
    if (!choices.length) choices = null;
  }
  const clients = app.startAgents?.connectedClients ?? [], preferred = app.startAgents?.defaultRunsIn;
  const model = { language: app.language, kind: overseer ? 'overseer' : 'agent', agentKind: preferred?.client === 'lyra' ? 'local' : 'external',
    cluster, service: options.service ?? null, role: options.service ?? options.role ?? 'executor', roleName: '', roleDescription: '', roleProblems: {}, clients,
    clusterChoices: choices, leadId: options.leadId ?? null, leadName: options.leadId ? unitDisplayName(unitById(app, options.leadId) ?? { unit: options.leadId }) : '', choice: initialRunsIn(clients, preferred, overseer ? preferred?.client === 'lyra' ? 'local' : 'external' : null), fresh: true, useAsDefault: false,
    automatic: false };
  const anchor = options.anchor === undefined ? app.root.querySelector('[data-action="new-agent"]') : options.anchor;
  let flow, retained = null, created = null, defaultOperation = null, granted = false, grantOperation = null;
  const cancel = () => { if (flow.busy || flow.uncertain) return; if (overseer) rememberOverseerOffer(app); flow.dialog.close(); };
  // A custom role is checked before anything is sent; the problems show under their fields and the first one takes focus.
  const roleReady = () => {
    if (overseer || model.role !== 'custom') return true;
    model.roleProblems = customRoleProblems(model.roleName, model.roleDescription);
    const first = Object.keys(model.roleProblems)[0];
    if (!first) return true;
    flow.paint(); flow.dialog.querySelector(`[data-start-field="${first}"]`)?.focus?.();
    return false;
  };
  flow = startDialog(app.root.ownerDocument, { view: overseer ? 'overseer' : 'agent', language: app.language, anchor: overseer ? null : anchor,
    onCancel: cancel, onClose: () => { if (app.startDialog === flow) app.startDialog = null; }, render: () => renderAgentForm(app.root.ownerDocument, model, {
      onKind: kind => { model.agentKind = kind; model.choice = initialRunsIn(clients, null, kind); flow.paint(); },
      onRole: role => {
        model.role = role; model.roleProblems = {}; flow.paint();
        // The Custom fields open below a long list; they are brought into view.
        if (role === 'custom') flow.dialog.querySelector('[data-custom-role]')?.scrollIntoView?.({ block: 'nearest' });
      },
      onFresh: value => { model.fresh = value; },
      onCluster: id => { const next = model.clusterChoices?.find(group => group.id === id); if (next) { model.cluster = next; retained = null; flow.paint(); } },
      onRoleName: value => { model.roleName = value; delete model.roleProblems.roleName; },
      onRoleDescription: value => { model.roleDescription = value; delete model.roleProblems.roleDescription; },
      onPicker: () => openRunsPicker(app, model, () => { model.agentKind = model.choice?.client === 'lyra' ? 'local' : 'external'; flow.paint(); }, flow.dialog.querySelector('[data-action="open-runs-picker"]')),
      onConnect: () => { flow.dialog.close(); navigate(app, 'settings', 'agents'); },
      onCancel: cancel,
      onCreate: () => roleReady() && flow.run('create-agent', async () => {
        let result;
        try {
          result = created ?? (overseer ? await startApi.createOverseer(app.api, { machine: startMachine(app), runsIn: model.choice, fresh: model.fresh, expectedRevision: null }, retained)
            : model.service ? await startApi.createService(app.api, { machine: startMachine(app), role: model.service }, retained)
            : !model.cluster ? await createRootAgent(app, model, retained)
            : await startApi.createClusterAgent(app.api, model.cluster.id, { machine: startMachine(app), role: model.role, roleName: model.roleName.trim(), roleDescription: model.roleDescription.trim(), runsIn: model.choice, useAsDefault: model.useAsDefault, leadId: model.leadId, expectedRevision: model.cluster.revision }, retained));
          created = result;
          // The service, or an agent in no cluster, is created first and told where it runs right after, as the unit write takes no choice of runtime.
          if (model.service || !overseer && !model.cluster) {
            try { result = await startApi.setRunsIn(app.api, result.data.id, { machine: startMachine(app), runsIn: model.choice, useAsDefault: model.useAsDefault, expectedRevision: result.data.revision }, defaultOperation); }
            catch (error) { defaultOperation = unconfirmedStartOperation(error); throw error; }
          }
          if (overseer && model.useAsDefault) {
            try { result = await startApi.setRunsIn(app.api, result.data.id, { machine: startMachine(app), runsIn: result.data.runsIn, useAsDefault: true, expectedRevision: result.data.revision }, defaultOperation); }
            catch (error) { defaultOperation = unconfirmedStartOperation(error); throw error; }
          }
          // Work automatically is a grant for this agent, made only after the agent exists.
          if (model.automatic === true && !granted && supervisedClient(clients.find(client => client.id === result.data.runsIn?.client))) {
            try { await setAutomaticWork(app, result.data, true, grantOperation); granted = true; }
            catch (error) { grantOperation = unconfirmedStartOperation(error); throw error; }
          }
        } catch (error) { if (!created) retained = unconfirmedStartOperation(error); throw error; }
        const unit = result.data;
        if (overseer) rememberOverseerOffer(app);
        flow.dialog.close(); app.store.indexes.units.set(unit.id, unit); app.store.selected.unitId = unit.id; app.store.selected.groupId = null;
        if (app.unitList) await reloadList(app.unitList);
        await loadStartReports(app); ensureMap(app).selection = new Set([unit.id]); app.pendingCenter = unit.id;
        await loadInspector(app, unit.id); renderShell(app);
      }),
    }) });
  flow.model = model; app.startDialog = flow;
}

function overseerUnit(app) {
  return [...(app.unitList?.catalog ?? []), ...(app.store.indexes?.units?.values?.() ?? [])].find(unit => unit && unit.removed !== true && unit.role === 'overseer') ?? null;
}

// New conversation: Role, Agent and Works in. Create sends one request that makes the unit and its direct chat and selects that chat. A role
// with no template (Custom) makes the unit with its own name and description first; its chat opens the way an agent's chat always did.
// New conversation (B21b): the chat opens at once with the setup of its first session; the dialog's fields moved into it. The
// canvas still opens the dialog at a place (options.position), since a new card there needs its spot.
async function openNewConversation(app, options = {}) {
  if (app.startDialog || app.layout === 'phone') return;
  if (!options.position && app.mode === 'map') {
    captureInputs(app); retainConversationViewport(app);
    app.draftConversation = true; app.draftCluster = options.cluster?.id ?? null; app.waitingOpen = false; app.thread = null; app.pendingChat = null;
    Object.assign(app.store.selected, { unitId: null, chatId: null, groupId: null });
    renderShell(app);
    app.root.querySelector('[data-session-setup] [data-setup-field="provider"]')?.focus?.();
    return;
  }
  if (!app.startAgents) {
    try { app.startAgents = (await request(app.api, 'GET', '/settings/agents', { query: { machine: startMachine(app) } })).data; }
    catch (error) { noteAction(app, error, 'start-agents'); return; }
    loadStartReports(app);
  }
  if (app.disposed || app.startDialog) return;
  const language = app.language, model = newConversationModel(language), document = app.root.ownerDocument, view = document.defaultView;
  const inputs = () => ({ clusters: [...app.store.indexes.groups.values()], clients: app.startAgents?.connectedClients ?? [], items: app.startAgents?.items ?? [], overseer: overseerUnit(app), machine: startMachine(app) });
  fillConversationModel(model, { ...inputs(), role: options.role ?? null, preferred: options.cluster?.id ?? null });
  const lists = { role: () => [model.roleItems.map(item => ({ id: item.id, label: item.title })), model.roleId], agent: () => [model.agentItems, model.agentId], works: () => [model.worksItems, model.worksId] };
  let flow, retained = null, created = null;
  const custom = { unit: null, operation: null, runsOperation: null, runsSet: false };
  const repaint = () => { flow.paint(); placeMenu(flow.dialog); };
  const focusField = key => flow.dialog.querySelector(`[data-conversation-field="${key}"]`)?.focus?.();
  const closeMenu = (focus = true) => { const key = model.open; model.open = null; repaint(); if (focus && key) focusField(key); };
  const openMenu = key => {
    const [items, selected] = lists[key]();
    model.open = key; model.active = Math.max(0, items.findIndex(item => item.id === selected));
    repaint(); flow.dialog.querySelector('[data-conversation-menu]')?.focus?.();
  };
  const loadTemplates = async () => {
    model.rolesStatus = 'loading'; fillConversationModel(model); if (flow) repaint();
    try { fillConversationModel(model, { ...inputs(), templates: (await startApi.getRoleTemplates(app.api)).data.items }); }
    catch { model.rolesStatus = 'error'; fillConversationModel(model); }
    if (app.disposed || app.startDialog !== flow) return;
    repaint();
    if (!touched) focusField('role');
  };
  // Stale data is read again before the person is asked to create once more: the roles, the repositories and the agents.
  const refreshChoices = async () => {
    await loadStartReports(app).catch(() => {});
    try { app.startAgents = (await request(app.api, 'GET', '/settings/agents', { query: { machine: startMachine(app) } })).data; } catch { /* The agents already read stay. */ }
    let templates;
    try { templates = (await startApi.getRoleTemplates(app.api)).data.items; } catch { /* The roles already read stay. */ }
    fillConversationModel(model, { ...inputs(), ...(templates ? { templates } : {}) });
  };
  // The first field takes the focus once the roles are read, unless the person already moved it.
  let touched = false;
  // A changed choice is a new request. A Custom unit made before a later step failed is not reused for another choice:
  // the next Create makes the agent the dialog now shows (QA 2, M1).
  const edited = () => {
    model.failed = false; retained = null;
    if (!created && custom.unit && !custom.runsSet) Object.assign(custom, { unit: null, operation: null, runsOperation: null, runsSet: false });
  };
  const onResize = () => placeMenu(flow.dialog);
  const problems = () => {
    model.roleProblems = customRoleProblems(model.roleName, model.roleDescription);
    const first = Object.keys(model.roleProblems)[0];
    if (!first) return false;
    flow.paint(); flow.dialog.querySelector(`[data-start-field="${first}"]`)?.focus?.();
    return true;
  };
  const create = () => {
    if (!conversationReady(model) || selectedRole(model).custom && problems()) return;
    return flow.run('create-conversation', async () => {
      try {
        created ??= selectedRole(model).custom ? await createCustomConversation(app, model, custom) : await startApi.createConversation(app.api, { ...conversationRequest(model), ...(options.position ? { position: options.position } : {}) }, retained);
      } catch (error) {
        model.failed = true;
        retained = unconfirmedStartOperation(error);
        if (isStaleConversation(error)) { retained = null; await refreshChoices(); }
        throw Object.assign(new Error(startText(language, conversationErrorKey(error))), { code: error?.code, status: error?.status, operation: error?.operation });
      }
      flow.dialog.close();
      // The conversation exists once creation answered. If opening it then fails, the shell says so in its notice area
      // (the dialog is gone), and the new conversation stays in the list to open again (QA 2, M2).
      try { await selectCreatedConversation(app, created.data); }
      catch (error) { if (!app.disposed) { noteAction(app, error); renderShell(app); } }
    });
  };
  flow = startDialog(document, { view: 'conversation', language, anchor: null,
    onCancel: () => { if (!flow.busy && !flow.uncertain) flow.dialog.close(); },
    onClose: () => { view?.removeEventListener('resize', onResize); if (app.startDialog === flow) app.startDialog = null; },
    render: () => renderConversationDialog(document, model, {
      onToggle: key => model.open === key ? closeMenu() : openMenu(key),
      onChoose: (key, id) => {
        if (key === 'role') { model.roleId = id; model.roleProblems = {}; } else if (key === 'agent') model.agentId = id; else model.worksId = id;
        edited(); closeMenu();
        if (key === 'role' && selectedRole(model)?.custom) flow.dialog.querySelector('[data-custom-role]')?.scrollIntoView?.({ block: 'nearest' });
      },
      onActive: index => { model.active = index; },
      onClose: () => closeMenu(),
      onRoleName: value => { model.roleName = value; delete model.roleProblems.roleName; },
      onRoleDescription: value => { model.roleDescription = value; delete model.roleProblems.roleDescription; },
      onRetryRoles: () => loadTemplates(),
      onConnect: () => { flow.dialog.close(); navigate(app, 'settings', 'agents'); },
      onCancel: () => { if (!flow.busy && !flow.uncertain) flow.dialog.close(); },
      onCreate: create,
    }) });
  for (const name of ['keydown', 'pointerdown']) flow.dialog.addEventListener(name, () => { touched = true; });
  flow.dialog.addEventListener('click', event => { if (model.open && !event.target?.closest?.('.o-menu, .o-select')) closeMenu(false); });
  view?.addEventListener('resize', onResize);
  flow.model = model; app.startDialog = flow;
  if (model.rolesStatus !== 'ready') loadTemplates();
}

// Custom has no template: the unit is made from its own name and description in the cluster, or at the root, and told where it runs right after.
async function createCustomConversation(app, model, state) {
  const machine = startMachine(app), agent = selectedAgent(model), works = selectedWorks(model);
  const runsIn = agent.value === 'same-as-overseer' ? overseerUnit(app).runsIn : agent.value;
  const spec = { role: 'custom', roleName: model.roleName.trim(), roleDescription: model.roleDescription.trim() };
  if (!state.unit) {
    try {
      state.unit = works.cluster
        ? await startApi.createClusterAgent(app.api, works.cluster.id, { machine, ...spec, runsIn, useAsDefault: false, expectedRevision: works.cluster.revision }, state.operation)
        : await createRootAgent(app, { ...spec, leadId: null }, state.operation);
    } catch (error) { state.operation = unconfirmedStartOperation(error); throw error; }
  }
  if (!works.cluster && !state.runsSet) {
    try { state.unit = await startApi.setRunsIn(app.api, state.unit.data.id, { machine, runsIn, useAsDefault: false, expectedRevision: state.unit.data.revision }, state.runsOperation); state.runsSet = true; }
    catch (error) { state.runsOperation = unconfirmedStartOperation(error); throw error; }
  }
  return { data: { unitId: state.unit.data.id } };
}

// The new conversation is the one on screen: its real direct chat when it has one, otherwise the unit, whose chat opens with it.
async function selectCreatedConversation(app, result) {
  const { unit, chat } = await openCreatedConversation(app.api, result);
  app.store.indexes.units.set(unit.id, unit);
  await Promise.all([app.unitList && reloadList(app.unitList), app.chatList && reloadList(app.chatList)]);
  await loadStartReports(app);
  app.openingConversationSelected = true; app.waitingOpen = false;
  ensureMap(app).selection = new Set([unit.id]); app.pendingCenter = unit.id;
  if (chat) { app.store.selected.groupId = null; await showChat(app, chat); }
  else {
    Object.assign(app.store.selected, { unitId: unit.id, chatId: null, groupId: null }); app.thread = null;
    app.pendingChat = { unitId: unit.id, create: app.store.capabilities.includes('chat.manage') };
    await loadInspector(app, unit.id);
  }
  if (!app.disposed) renderShell(app);
}

// An agent made with no cluster to put it in is a unit of the root scope, named after its role and numbered when that name is taken.
function createRootAgent(app, model, retained) {
  const base = model.role === 'custom' ? model.roleName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'custom' : model.role;
  const taken = new Set([...(app.unitList?.catalog ?? []), ...app.store.indexes.units.values()].map(unit => unit.id));
  let unit = base;
  for (let number = 2; taken.has(`root:${unit}`); number += 1) unit = `${base}-${number}`;
  const custom = model.role === 'custom' ? { roleName: model.roleName.trim(), roleDescription: model.roleDescription.trim() } : {};
  const operation = retained ?? createOperation({ method: 'POST', path: '/units', body: { unit, role: model.role, scope: { kind: 'root' }, machine: startMachine(app), ...(model.leadId ? { leadId: model.leadId } : {}), ...custom } });
  return request(app.api, operation.method, operation.path, { operation }).then(result => ({ ...result, operation }), error => { if (error && typeof error === 'object' && error.operation == null) error.operation = operation; throw error; });
}

function automaticGrant(report, unit) {
  return (report?.agentPermissions ?? []).find(item => item.unitId === unit.id && item.client === unit.runsIn?.client && item.actions?.includes('native.ask-first')) ?? null;
}

// Work automatically is one grant for one agent and its client. It is made, or taken back, through Settings, Permissions.
async function setAutomaticWork(app, unit, wanted, retained = null) {
  try { return await changeAutomaticWork(app, unit, wanted, retained); } finally { app.startPermissionsStale = true; }
}

async function changeAutomaticWork(app, unit, wanted, retained) {
  if (retained) return retained.method === 'DELETE' ? startApi.revokeAutomaticWork(app.api, null, null, retained) : startApi.grantAutomaticWork(app.api, null, retained);
  const machine = startMachine(app);
  const report = (await request(app.api, 'GET', '/settings/permissions', { query: { machine } })).data, present = automaticGrant(report, unit);
  if (wanted && !present) return startApi.grantAutomaticWork(app.api, { machine, unitId: unit.id, client: unit.runsIn.client, expectedRevision: report.revision });
  if (!wanted && present) return startApi.revokeAutomaticWork(app.api, present.id, { machine, expectedRevision: report.revision });
  return null;
}


async function openUnitRunsIn(app, unit) {
  const [report, permissions] = await Promise.all([request(app.api, 'GET', '/settings/agents', { query: { machine: unit.machine } }),
    request(app.api, 'GET', '/settings/permissions', { query: { machine: unit.machine } }).catch(() => null)]);
  if (app.disposed) return;
  const model = { language: app.language, clients: report.data.connectedClients ?? [], choice: unit.runsIn, useAsDefault: false, automatic: Boolean(automaticGrant(permissions?.data, unit)) };
  model.onSave = picker => picker.run('save-runs-in', async () => {
    let result = model.saved;
    try { result ??= await startApi.setRunsIn(app.api, unit.id, { machine: unit.machine, runsIn: model.choice, useAsDefault: model.useAsDefault, expectedRevision: unit.revision }, model.operation); }
    catch (error) { model.operation = unconfirmedStartOperation(error); throw error; }
    model.saved = result;
    if (supervisedClient(model.clients.find(client => client.id === result.data.runsIn?.client))) {
      try { await setAutomaticWork(app, result.data, model.automatic === true, model.grantOperation); model.grantOperation = null; }
      catch (error) { model.grantOperation = unconfirmedStartOperation(error); throw error; }
    }
    picker.dialog.close(); app.store.indexes.units.set(unit.id, result.data); await reloadList(app.unitList); await loadStartReports(app);
  });
  openRunsPicker(app, model, null, app.root.querySelector('[data-action="change-runs-in"]'));
}

function openStartCluster(app) {
  if (app.startDialog || app.layout === 'phone') return;
  const model = { language: app.language, title: '', path: '', linkKind: 'none' };
  let flow, linkOperation = null, operation = null, verifiedLink = null;
  flow = startDialog(app.root.ownerDocument, { view: 'cluster', language: app.language,
    onClose: () => { if (app.startDialog === flow) app.startDialog = null; }, render: () => renderClusterForm(app.root.ownerDocument, model, {
      onName: value => { model.title = value; }, onPath: value => { if (model.path !== value) verifiedLink = null; model.path = value; },
      onLinkKind: kind => { if (model.linkKind !== kind) verifiedLink = null; model.linkKind = kind; flow.paint(); }, onCancel: () => { if (!flow.busy) flow.dialog.close(); },
      // Browse is offered only when this computer has a folder picker; a host that can say whether the folder is empty does (board 6-02c).
      ...(sessionHost(app).pickFolder ? { onBrowse: async () => {
        try {
          const picked = await sessionHost(app).pickFolder();
          if (typeof picked !== 'string' || !picked) return;
          if (model.path !== picked) verifiedLink = null;
          model.path = picked; model.linkKind = 'folder';
          const host = app.folderPicker ?? app.embeddedHost;
          model.folderEmpty = typeof host?.folderIsEmpty === 'function' ? await host.folderIsEmpty(picked) === true : undefined;
          if (!model.title.trim()) model.title = picked.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
          flow.paint();
        } catch (error) { noteAction(app, error); }
      } } : {}),
      onCreate: () => flow.run('create-cluster', async () => {
        const machine = startMachine(app);
        try {
          if (!model.title.trim()) throw new ApiError(422, 'invalid_title', startText(app.language, 'name'));
          if (model.linkKind !== 'none' && !verifiedLink) {
            const report = (await request(app.api, 'GET', '/settings/projects', { query: { machine } })).data;
            const result = await startApi.createClusterLink(app.api, { machine, kind: model.linkKind, path: model.path, expectedReportRevision: report.revision }, linkOperation);
            verifiedLink = result.data.link;
          }
          const result = await startApi.createCluster(app.api, { title: model.title.trim(), parentId: null, link: verifiedLink ?? { kind: 'none' }, machine }, operation);
          flow.dialog.close(); await loadStartReports(app); selectGroup(app, result.data.id);
          const created = result.data;
          showMapToast(app, text(app.language, 'p1ProjectCreated', { name: created.title }), async () => { enqueueDeletion(app, { units: [], clusters: [created.id] }); }); renderShell(app);
        } catch (error) { if (error.operation?.path === '/cluster-links') linkOperation = unconfirmedStartOperation(error); else operation = unconfirmedStartOperation(error); throw error; }
      }),
    }) });
  flow.model = model; app.startDialog = flow;
}

function openClusterLink(app, cluster, machine = startMachine(app)) {
  let operation = null, mapping = null, mapOperation = null;
  openChoiceForm(app, 'cluster-link', startText(app.language, 'linkFolder'), form => {
    appendInput(form.ownerDocument, form, 'path', startText(app.language, 'folder'), '');
  }, async form => {
    try {
      if (!mapping) {
        const report = (await request(app.api, 'GET', '/settings/projects', { query: { machine } })).data;
        mapping = (await startApi.createClusterLink(app.api, { machine, kind: 'folder', path: fieldValue(form, 'path'), expectedReportRevision: report.revision }, mapOperation)).data.link;
      }
      const input = cluster ? { machine, link: mapping, expectedRevision: cluster.revision }
        : { title: fieldValue(form, 'path').split(/[\\/]/).filter(Boolean).at(-1), parentId: null, link: mapping, machine, confirmed: true };
      operation ??= createOperation({ method: cluster ? 'PATCH' : 'POST', path: cluster ? '/clusters/:clusterId' : '/clusters', params: cluster ? { clusterId: cluster.id } : undefined, body: input });
      const result = await request(app.api, operation.method, operation.path, { operation });
      await loadStartReports(app); await loadSettingsSections(app); selectGroup(app, result.data.id); return true;
    } catch (error) { if (error.operation?.path === '/cluster-links') mapOperation = unconfirmedStartOperation(error); throw error; }
  }, 'link-folder');
}

function removeStartLink(app, link, machine) {
  const cluster = app.store.indexes.groups.get(link.clusterId);
  if (!cluster) return;
  let retained = null;
  confirmModal(app.root.ownerDocument, { title: startText(app.language, 'removeLink') + ': ' + displayName(link.title),
    body: startText(app.language, 'removeHint'), confirm: startText(app.language, 'removeLink'), cancel: startText(app.language, 'cancel'), retry: startText(app.language, 'retry'),
    // The dialog closes at once; removing the link runs in the background, in Activity.
    onConfirm: () => {
      app.queue.add({ label: text(app.language, 'jobRemoveLink', { name: displayName(link.title) }), kind: 'unlink',
        run: async () => {
          try { return await startApi.removeClusterLink(app.api, cluster.id, { machine, expectedRevision: cluster.revision }, retained); }
          catch (error) { retained = error.operation ?? retained; throw error; }
        },
        onDone: async (result) => {
          // Undo is offered as soon as the service confirms; the reports catch up behind it.
          showMapToast(app, startText(app.language, 'removeLink'), () => { enqueueUndo(app, displayName(link.title), [result.data.changeId], () => loadSettingsSections(app)); });
          renderShell(app);
          await loadStartReports(app); await loadSettingsSections(app);
        } });
    } });
}

async function loadClusterFacts(app, cluster) {
  const ticket = (app.clusterFactsTicket ?? 0) + 1; app.clusterFactsTicket = ticket;
  app.clusterFacts = { id: cluster.id, loading: true };
  try {
    const git = cluster.link?.kind === 'repository' ? (await startApi.getClusterGit(app.api, cluster.id, startMachine(app))).data : null;
    if (ticket === app.clusterFactsTicket) {
      app.clusterFacts = { id: cluster.id, git };
      app.clusterGit ??= new Map(); app.clusterGit.set(cluster.id, { revision: cluster.revision, git });
    }
  } catch (error) { if (ticket === app.clusterFactsTicket) app.clusterFacts = { id: cluster.id, error }; }
  if (!app.disposed) renderShell(app);
}

function clusterModel(app, cluster) {
  const facts = app.clusterFacts?.id === cluster.id ? app.clusterFacts : {};
  return { language: app.language, cluster, git: facts.git ?? app.clusterGit?.get(cluster.id)?.git, error: facts.error?.message,
    units: app.unitList?.catalog ?? [], children: [...app.store.indexes.groups.values()].filter(group => !group.deleted && group.parentId === cluster.id),
    link: app.startProjects?.clusterLinks?.find(item => item.clusterId === cluster.id),
    loading: !app.startProjects && !app.startError, unreadable: Boolean(app.startError),
    addition: app.store.additions.report?.items.find(item => item.kind === 'repository' && item.projectId === cluster.link?.projectId) };
}

function clusterActions(app, cluster) {
  return {
    onUpdate: item => openSharedAdd(app, item),
    onNewAgent: () => openStartAgent(app, cluster), onLink: () => openClusterLink(app, cluster),
    onMore: () => removeStartCluster(app, cluster), onChanges: () => showClusterChanges(app, cluster),
    // The plan draft opens in the chat, so the chat tab comes forward with it.
    onChoosePlanner: () => { unitConversation(app, cluster.id).tab = 'chat'; openPlanDraft(app, cluster).catch(error => noteAction(app, error)); },
    onEditor: () => settle(app, `editor:${cluster.id}`, startText(app.language, 'editorAction'), async record => {
      const result = await startApi.openClusterEditor(app.api, cluster.id, startMachine(app), record.operation); return result;
    }),
  };
}

// The project's panel in the middle column. The folder is changed through the desktop's folder picker when this computer has one, and by
// typing its path otherwise; the board draws no remove on the folder (6-08), so there is no onUnlink.
// The project's name opens the project's panel (the list's heading, the Map's frame title, a notice for the project); its own chat is a row under it.
function openProject(app, group) {
  selectGroup(app, group.id);
  app.projectPanelId = group.id;
  renderShell(app);
}

function projectPanel(app, cluster) {
  const document = app.root.ownerDocument;
  app.projectTab ??= new Map();
  const model = { ...clusterModel(app, cluster), editors: [...app.store.indexes.editors.values()], tab: app.projectTab.get(cluster.id) ?? 'agents' };
  return renderProjectPanel(document, model, {
    onChange: () => changeProjectFolder(app, cluster),
    onNewAgent: () => openStartAgent(app, cluster),
    onOpenAgent: unit => openUnitFromMenu(app, unit),
    onOpenResource: item => navigate(app, item.kind === 'blueprint' ? 'blueprint' : 'document'),
    onMore: () => removeStartCluster(app, cluster),
    onTab: key => app.projectTab.set(cluster.id, key),
  });
}

async function changeProjectFolder(app, cluster) {
  const pick = sessionHost(app).pickFolder;
  if (!pick) return openClusterLink(app, cluster);
  let picked = null;
  try { picked = await pick(); } catch { return; }
  if (typeof picked !== 'string' || !picked || app.disposed) return;
  const machine = startMachine(app);
  await settle(app, `project-folder:${cluster.id}`, startText(app.language, 'linkFolder'), async () => {
    const report = (await request(app.api, 'GET', '/settings/projects', { query: { machine } })).data;
    const link = (await startApi.createClusterLink(app.api, { machine, kind: 'folder', path: picked, expectedReportRevision: report.revision })).data.link;
    const current = app.store.indexes.groups.get(cluster.id) ?? cluster;
    const operation = createOperation({ method: 'PATCH', path: '/clusters/:clusterId', params: { clusterId: cluster.id }, body: { machine, link, expectedRevision: current.revision } });
    await request(app.api, operation.method, operation.path, { operation });
    await loadStartReports(app); await loadSettingsSections(app);
  });
  if (!app.disposed) renderShell(app);
}

function clusterInspector(app, cluster) {
  return renderCluster(app.root.ownerDocument, clusterModel(app, cluster), clusterActions(app, cluster));
}

// ---- Picking several rows and deleting them -------------------------------------------------------------------
// The Hierarchy keeps the picked rows by their row ids: an agent's id, or cluster:<id>. Ctrl or Cmd toggles a row, Shift picks
// the range from the last picked row, Ctrl+A picks every agent and cluster, and Delete deletes what is picked.
function pickable(row) { return Boolean(row && (row.unit && row.unit.role !== 'master' || row.kind === 'cluster')); }

function pickRow(app, row, { toggle = false, range = false } = {}) {
  if (!pickable(row)) return false;
  const picked = app.hierarchySelection ??= new Set();
  // A pick starts empty. The row that is open is only where the first Shift range begins; it is not picked by that.
  if (!picked.size) app.hierarchyAnchor = null;
  const open = app.store.selected.groupId ? `cluster:${app.store.selected.groupId}` : app.store.selected.unitId;
  const anchor = app.hierarchyAnchor ?? (open && app.activeRows?.some(item => item.id === open && pickable(item)) ? open : null);
  if (range && anchor) {
    const rows = (app.activeRows ?? []).filter(pickable), from = rows.findIndex(item => item.id === anchor), to = rows.findIndex(item => item.id === row.id);
    if (from >= 0 && to >= 0) for (const item of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) picked.add(item.id);
    else picked.add(row.id);
  } else if (picked.has(row.id) && toggle) picked.delete(row.id);
  else picked.add(row.id);
  app.hierarchyAnchor = range ? anchor ?? row.id : row.id;
  renderShell(app);
  return true;
}

function pickEverything(app) {
  const picked = app.hierarchySelection ??= new Set();
  for (const group of app.store.indexes.groups.values()) if (!group.deleted) picked.add(`cluster:${group.id}`);
  for (const unit of app.unitList?.catalog ?? []) if (!unit.removed && unit.role !== 'master') picked.add(unit.id);
  renderShell(app);
}

function pickedTargets(app) {
  const units = [], clusters = [];
  for (const id of app.hierarchySelection ?? []) {
    if (id.startsWith('cluster:')) { if (app.store.indexes.groups.get(id.slice(8))) clusters.push(id.slice(8)); }
    else if (unitById(app, id)) units.push(id);
  }
  return { units, clusters };
}

// Delete with several rows picked asks once for all of them; with one row, it opens that row's own Delete.
function deletePicked(app, focusedId = null) {
  if (!app.store.capabilities?.includes('unit.create') && !app.store.capabilities?.includes('chat.manage')) return;
  const { units, clusters } = pickedTargets(app);
  if (units.length + clusters.length > 1) return confirmDeleteMany(app, units, clusters);
  const only = units[0] ?? (clusters[0] ? `cluster:${clusters[0]}` : focusedId);
  if (!only) return;
  if (only.startsWith('cluster:')) { const cluster = app.store.indexes.groups.get(only.slice(8)); if (cluster) removeStartCluster(app, cluster); }
  else { const unit = unitById(app, only); if (unit && unit.role !== 'master') removeSelectedUnit(app, unit); }
}

function confirmDeleteMany(app, units, clusters) {
  const inside = new Set(clusters.flatMap(id => clusterSubtree(app, id)));
  const count = units.length + inside.size;
  const dialog = confirmModal(app.root.ownerDocument, { title: text(app.language, 'deleteManyTitle', { count }),
    body: text(app.language, 'deleteManyBody', { what: deletionSummary(app, units.length, inside.size) }),
    confirm: text(app.language, 'delete'), cancel: text(app.language, 'cancel'),
    onConfirm: () => { enqueueDeletion(app, { units, clusters }); } });
  dialog.setAttribute('data-delete-many', String(count));
}

function deletionSummary(app, units, clusters) {
  const parts = [units ? text(app.language, units === 1 ? 'deleteManyAgent' : 'deleteManyAgents', { count: units }) : '',
    clusters ? text(app.language, clusters === 1 ? 'deleteManyCluster' : 'deleteManyClusters', { count: clusters }) : ''].filter(Boolean);
  const joined = parts.length === 2 ? text(app.language, 'deleteManyAnd', { first: parts[0], second: parts[1] }) : parts[0] ?? '';
  return joined.charAt(0).toLocaleUpperCase() + joined.slice(1);
}

// A bar over the Hierarchy says how many rows are picked and deletes them.
function pickBar(app) {
  const document = app.root.ownerDocument, { units, clusters } = pickedTargets(app), count = units.length + clusters.length;
  if (count < 2) return null;
  return element(document, 'div', { class: 'pick-bar', 'data-pick-bar': String(count) },
    element(document, 'span', { text: text(app.language, 'finalSelection', { count }) }),
    element(document, 'button', { type: 'button', class: 'btn danger', 'data-action': 'delete-picked', text: text(app.language, 'delete'), 'aria-label': text(app.language, 'menuDeleteSelected', { count }), onclick: () => confirmDeleteMany(app, units, clusters) }),
    element(document, 'button', { type: 'button', class: 'btn quiet', 'data-action': 'clear-picked', 'aria-label': text(app.language, 'clearSelection'), text: '×', onclick: () => { app.hierarchySelection.clear(); renderShell(app); } }));
}

function removeStartCluster(app, cluster) {
  const tree = clusterSubtree(app, cluster.id), inside = tree.length - 1, name = displayName(cluster.title);
  // The board's confirmation (6-03d) names what stops with the project and what stays: the agents that are working, and the folder.
  const inTree = new Set(tree), units = app.unitList?.catalog?.length ? app.unitList.catalog : [...app.store.indexes.units.values()];
  const running = units.filter(unit => unit && !unit.removed && unit.role !== 'master' && (inTree.has(unit.clusterId) || tree.some(id => app.store.indexes.groups.get(id)?.members?.includes(unit.id))) && liveOf(app, unit)?.kind === 'working');
  const parts = [];
  if (running.length === 1) {
    const step = liveOf(app, running[0])?.detail;
    parts.push(step && !/^[a-z]+-[a-z-]+$/.test(step) ? text(app.language, 'p1DeleteRunningOne', { name: unitDisplayName(running[0]), step }) : text(app.language, 'p1DeleteWorkingOne', { name: unitDisplayName(running[0]) }));
  } else if (running.length > 1) parts.push(text(app.language, 'p1DeleteWorkingMany', { count: running.length }));
  if (inside) parts.push(text(app.language, inside === 1 ? 'deleteTreeBodyOne' : 'deleteTreeBody', { count: inside }));
  const link = app.startProjects?.clusterLinks?.find(item => item.clusterId === cluster.id), folder = link?.path ?? link?.localPath ?? cluster.link?.path ?? '';
  if (folder && cluster.link?.kind !== 'none') parts.push(text(app.language, 'p1DeleteFolderStays', { path: folder }));
  confirmModal(app.root.ownerDocument, { title: text(app.language, 'p1DeleteProjectTitle', { name }),
    body: parts.length ? parts.join(' ') : startText(app.language, 'removeHint'),
    confirm: text(app.language, 'delete'), cancel: startText(app.language, 'cancel'),
    // A deleted project can be restored, so Delete is the board's primary button (6-03d), not the danger colour kept for what cannot be undone.
    danger: false,
    // The dialog closes at once; the deletion runs in the background, in Activity.
    onConfirm: () => { enqueueDeletion(app, { units: [], clusters: [cluster.id] }); } });
}

// A cluster and every cluster inside it, the innermost first, so each one is empty when it is deleted.
function clusterSubtree(app, id) {
  const groups = [...app.store.indexes.groups.values()].filter(group => !group.deleted);
  const order = [], seen = new Set();
  const visit = (current) => {
    if (seen.has(current)) return;
    seen.add(current);
    for (const child of groups.filter(group => group.parentId === current)) visit(child.id);
    order.push(current);
  };
  visit(id);
  return order;
}

// Agents first, then the clusters with the ones inside them, innermost first. Each step keeps its own operation, so a retry
// replays a write the service may already have applied instead of sending a second one.
function enqueueDeletion(app, { units = [], clusters = [] }) {
  const clusterIds = [], seen = new Set();
  for (const id of clusters) for (const inner of clusterSubtree(app, id)) if (!seen.has(inner)) { seen.add(inner); clusterIds.push(inner); }
  // An outer cluster waits for every cluster inside it, wherever it was picked.
  clusterIds.sort((left, right) => clusterDepth(app, right) - clusterDepth(app, left));
  // An agent goes before its lead, so a lead is never left with reports when its turn comes.
  const leadDepth = (id) => { let depth = 0, current = unitById(app, id); const seen = new Set(); while (current?.leadId && !seen.has(current.id)) { seen.add(current.id); depth += 1; current = unitById(app, current.leadId); } return depth; };
  const unitIds = units.filter(id => unitById(app, id) && unitById(app, id).role !== 'master').sort((left, right) => leadDepth(right) - leadDepth(left));
  const total = unitIds.length + clusterIds.length;
  if (!total) return null;
  const names = { units: unitIds.map(id => unitDisplayName(unitById(app, id))), clusters: clusterIds.map(id => displayName(app.store.indexes.groups.get(id)?.title ?? id)) };
  const label = total === 1 ? (unitIds.length ? text(app.language, 'jobRemoveAgent', { name: names.units[0] }) : text(app.language, 'jobDeleteCluster', { name: names.clusters[0] }))
    : clusters.length === 1 && !unitIds.length ? text(app.language, 'jobDeleteTree', { name: displayName(app.store.indexes.groups.get(clusters[0])?.title ?? ''), count: clusterIds.length - 1 })
      : text(app.language, 'jobDeleteMany', { count: total });
  // What is being deleted leaves the screen now; a failure brings it back from the service.
  hideDeleted(app, unitIds, clusterIds);
  const steps = [...unitIds.map(id => ({ kind: 'unit', id })), ...clusterIds.map(id => ({ kind: 'cluster', id }))];
  const changes = [];
  return app.queue.add({ label, steps: total > 1 ? total : null, kind: 'delete',
    run: async (report) => {
      // One item that cannot be deleted does not stop the others; the job fails at the end with the first reason, and
      // Retry asks again only for what is left.
      let failure = null;
      for (const step of steps) {
        if (step.done) continue;
        try {
          step.result = step.kind === 'unit' ? await deleteUnitStep(app, step) : await deleteClusterStep(app, step);
          step.done = true;
          if (step.result?.data?.changeId) changes.push(step.result.data.changeId);
        } catch (error) { failure ??= error; }
        report(steps.filter(item => item.done).length, total);
      }
      if (failure) {
        // What could not be deleted comes back on screen as the service has it.
        afterDeletion(app).catch(() => {});
        throw failure;
      }
      return { changes };
    },
    onDone: async () => {
      // Undo is offered as soon as the service confirms; the lists catch up behind it. Undoing one item selects it again.
      const undoName = total === 1 ? (names.units[0] ?? names.clusters[0]) : text(app.language, 'deletedMany', { count: total });
      const reselect = total !== 1 ? null : unitIds.length ? () => { app.store.selected.unitId = unitIds[0]; app.mapState?.onSelection([unitIds[0]]); focusUnitRow(app, unitIds[0]); }
        : () => selectGroup(app, clusterIds[0]);
      showMapToast(app, total === 1 && unitIds.length ? `${names.units[0]} · ${removalText(app, 'archived')}` : undoName,
        () => { enqueueUndo(app, undoName, [...changes].reverse(), reselect); });
      renderShell(app);
      await afterDeletion(app);
    } });
}

function clusterDepth(app, id) {
  let depth = 0, current = app.store.indexes.groups.get(id);
  const seen = new Set();
  while (current?.parentId && !seen.has(current.id)) { seen.add(current.id); depth += 1; current = app.store.indexes.groups.get(current.parentId); }
  return depth;
}

function hideDeleted(app, unitIds, clusterIds) {
  for (const id of unitIds) {
    for (const shown of [app.unitList?.catalog?.find(item => item.id === id), app.store.indexes.units.get(id)]) if (shown) shown.removed = true;
    app.mapState?.selection.delete(id);
    if (app.pendingChat?.unitId === id) app.pendingChat = null;
    if (app.store.selected.unitId === id) app.store.selected.unitId = null;
    if (app.thread?.chat?.kind === 'direct' && app.thread.chat.members.includes(id)) app.thread = null;
  }
  for (const id of clusterIds) {
    const shown = app.store.indexes.groups.get(id);
    if (shown) app.store.indexes.groups.set(id, { ...shown, deleted: true, deleting: true });
    if (app.store.selected.groupId === id) app.store.selected.groupId = null;
  }
  app.hierarchySelection?.clear();
  renderShell(app);
}

async function deleteUnitStep(app, step) {
  const unit = unitById(app, step.id) ?? { id: step.id, revision: step.revision };
  step.revision ??= unit.revision;
  try { return await removeUnit(app.api, { id: step.id, revision: step.revision }, step.operation); }
  catch (error) { step.operation = error.operation ?? step.operation; throw error; }
}

async function deleteClusterStep(app, step) {
  const machine = startMachine(app);
  if (!step.operation) {
    const current = app.store.indexes.groups.get(step.id);
    step.operation = createOperation({ method: 'DELETE', path: '/clusters/:clusterId', params: { clusterId: step.id }, body: { machine, confirmed: true, expectedRevision: current?.revision ?? null } });
  }
  try { return await request(app.api, 'DELETE', step.operation.path, { operation: step.operation }); }
  catch (error) {
    // The cluster changed since it was listed (the one inside it was just deleted, for one): read it again and ask once more.
    if (['cluster_changed', 'revision_conflict'].includes(error?.code) && !step.reread) {
      step.reread = true;
      const fresh = (await request(app.api, 'GET', '/clusters/:clusterId', { params: { clusterId: step.id }, query: { machine } })).data;
      step.operation = createOperation({ method: 'DELETE', path: '/clusters/:clusterId', params: { clusterId: step.id }, body: { machine, confirmed: true, expectedRevision: fresh.revision } });
      return request(app.api, 'DELETE', step.operation.path, { operation: step.operation });
    }
    if (error?.code === 'cluster_not_found') return null;
    throw error;
  }
}

async function afterDeletion(app) {
  await loadSnapshot(app.store, app.api).catch(() => {});
  if (app.unitList) await reloadList(app.unitList).catch(() => {});
  if (app.chatList) await reloadList(app.chatList).catch(() => {});
  await loadStartReports(app);
  if (!app.disposed) renderShell(app);
}

function enqueueUndo(app, name, changeIds, after = null) {
  if (!changeIds.length) return;
  const operations = new Map();
  app.queue.add({ label: text(app.language, 'jobUndo', { name }), steps: changeIds.length > 1 ? changeIds.length : null, kind: 'undo',
    run: async (report) => {
      for (const [index, changeId] of changeIds.entries()) {
        if (operations.get(changeId) === 'done') continue;
        try { await undoChange(app.api, changeId, operations.get(changeId) ?? null); }
        catch (error) { if (error.operation) operations.set(changeId, error.operation); throw error; }
        operations.set(changeId, 'done');
        report(index + 1, changeIds.length);
      }
    },
    onDone: async () => { await afterDeletion(app); await after?.(); } });
}

function showClusterChanges(app, cluster) {
  settle(app, `changes:${cluster.id}`, startText(app.language, 'changes'), async () => {
    const changes = await collectPages(app.api, `/clusters/${encodeURIComponent(cluster.id)}/changes`, { query: { machine: startMachine(app) }, limit: 100 });
    const dialog = showDialog(app.root.ownerDocument, { title: startText(app.language, 'changes') + ': ' + displayName(cluster.title), cancel: startText(app.language, 'close') });
    dialog.append(renderClusterChanges(app.root.ownerDocument, changes.items));
  });
}

function clusterChatPanel(app, cluster) {
  const t = (key, values) => text(app.language, key, values);
  const panel = chatPanel(app, t);
  const composer = panel.querySelector('[data-composer]');
  if (composer) {
    composer.setAttribute('aria-label', startText(app.language, 'messageCluster', { name: displayName(cluster.title) }));
    composer.setAttribute('placeholder', startText(app.language, 'messageCluster', { name: displayName(cluster.title) }));
    const hint = panel.querySelector('.field-hint'); if (hint) hint.textContent = startText(app.language, 'goesToLead');
  }
  return panel;
}

// The Work of a cluster is the work of the one who leads it.
function clusterWorkNode(app, t, cluster) {
  const document = app.root.ownerDocument, tabs = unitConversation(app, cluster.id);
  const lead = clusterLead(cluster, app.unitList?.catalog ?? []);
  const leadView = lead ? sessionViewFor(app, sessionForUnit(app, lead.id)) : null;
  if (!leadView) return unitWork(document, tabs, app.language, t);
  const work = renderSessionWork(document, leadView, app.language, {
    onRetry: async () => { await loadSessionView(app.api, leadView); if (!app.disposed) renderShell(app); },
    onMore: async () => { await loadSessionView(app.api, leadView, { older: true }); if (!app.disposed) renderShell(app); },
    onStop: () => stopWorkStep(app, leadView),
  }, app.api.now());
  work.setAttribute('id', `session-${cluster.id}-panel`); work.setAttribute('aria-labelledby', `session-${cluster.id}-work`);
  work.scrollTop = leadView.scrollTop; work.addEventListener('scroll', () => { leadView.scrollTop = work.scrollTop; });
  return work;
}

// A cluster that is not shown as a project's chat has the tabs an agent has: its chat, the work of the one who leads it, and its details.
function clusterPanel(app, t, cluster) {
  const document = app.root.ownerDocument;
  const tabs = unitConversation(app, cluster.id);
  tabs.detailsTab = true;
  const lead = clusterLead(cluster, app.unitList?.catalog ?? []);
  const leadView = lead ? sessionViewFor(app, sessionForUnit(app, lead.id)) : null;
  const panel = element(document, 'section', { class: 'chat-panel agent-conversation', 'data-agent-tab': tabs.tab, 'data-cluster-panel': cluster.id });
  panel.append(renderSessionTabs(document, tabs, app.language, tab => selectSessionTab(app, tabs, tab, leadView ?? tabs)));
  if (tabs.tab === 'details') panel.append(renderClusterDetails(document, clusterModel(app, cluster), clusterActions(app, cluster)));
  else if (tabs.tab === 'work') panel.append(clusterWorkNode(app, t, cluster));
  else {
    const chat = clusterChatPanel(app, cluster);
    const transcript = chat.querySelector('.transcript');
    if (transcript) { transcript.setAttribute('id', `session-${cluster.id}-panel`); transcript.setAttribute('role', 'tabpanel'); transcript.setAttribute('aria-labelledby', `session-${cluster.id}-chat`); }
    panel.append(...chat.children);
  }
  return panel;
}

// ---- Rooms (B21d) ---------------------------------------------------------------------------------------------------------------
function roomUnits(app) {
  return [...new Map([...(app.unitList?.catalog ?? []), ...app.store.indexes.units.values()].map(unit => [unit.id, unit])).values()];
}

// A room's rounds, read from the service when its chat opens and again when the room or its messages change.
function roomData(app, chatId) {
  app.rooms ??= new Map();
  if (!app.rooms.has(chatId)) { app.rooms.set(chatId, { status: 'loading', data: null }); loadRoom(app, chatId); }
  return app.rooms.get(chatId).data;
}

async function loadRoom(app, chatId) {
  const before = app.rooms?.get(chatId)?.data ?? null;
  try {
    const result = await request(app.api, 'GET', '/chats/:chatId/room', { params: { chatId } });
    app.rooms.set(chatId, { status: 'ready', data: result.data });
  } catch (error) { app.rooms.set(chatId, { status: 'error', data: before, error }); }
  if (!app.disposed) renderShell(app);
}

function roomPanel(app, t, group) {
  const document = app.root.ownerDocument, units = roomUnits(app);
  app.roomTabs ??= new Map();
  const tab = app.roomTabs.get(group.id) ?? 'chat';
  const panel = element(document, 'section', { class: 'chat-panel agent-conversation room-panel', 'data-agent-tab': tab, 'data-room-panel': group.id, 'data-cluster-panel': group.id });
  panel.append(renderRoomTabs(document, { language: app.language, tab, id: group.id, onSelect: key => { captureInputs(app); app.roomTabs.set(group.id, key); renderShell(app); } }));
  const roomLike = Boolean(group.standIn) || isRoom(group, units);
  const chat = roomLike ? chatPanel(app, t) : clusterChatPanel(app, group);
  if (tab === 'chat') {
    const transcript = chat.querySelector('.transcript');
    if (transcript) { transcript.setAttribute('id', `room-${group.id}-panel`); transcript.setAttribute('role', 'tabpanel'); transcript.setAttribute('aria-labelledby', `room-${group.id}-chat`); }
    if (transcript) appendRoomAsks(app, group, units, transcript);
    panel.append(...chat.children);
    return panel;
  }
  if (tab === 'members') panel.append(renderRoomMembers(document, { language: app.language, cluster: group, units, machine: startMachine(app), id: group.id, rooms: [...app.store.indexes.groups.values()],
    live: unit => liveOf(app, unit), waiting: unit => Number(app.asks?.byUnit?.[unit.id] ?? 0) > 0,
    onAdd: () => openStartAgent(app, group), onOpen: unit => selectConversation(app, { kind: 'unit', id: unit.id, unit }),
    // A chat made by Message all has no group record to change (question 1 of the P18 report): its rows keep no buttons.
    ...(group.standIn ? {} : { onChangeLead: unit => changeRoomLead(app, group, unit), onRemove: unit => removeRoomMember(app, group, unit) }) }), ...projectDetails(app, group));
  else if (!roomLike) panel.append(clusterWorkNode(app, t, group));
  else panel.append(renderRoomWork(document, roomWorkModel(app, group, units), roomWorkActions(app, group, units)));
  // The message box stays under every tab of the room, as in the board; the plan sheet opens over it.
  for (const part of [...chat.children]) if (part.matches?.('.composer-field, .rm-pick, .ss-scrim')) panel.append(part);
  return panel;
}

// The asks of a room's members end its chat as an agent's asks end its direct chat (B21d, 14.13): one at a time, the oldest first,
// the others waiting behind it and counted under it.
function appendRoomAsks(app, group, units, transcript) {
  const order = roomAsks(app.asks?.items ?? [], group, units).map(item => item.askId);
  if (!order.length) return;
  const phone = app.store.audience === 'phone';
  const entries = roomMembers(group, units).flatMap(unit => nativeAskCards(app, unit, phone).pending).filter(entry => order.includes(entry.id))
    .sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
  if (!entries.length) return;
  const host = element(app.root.ownerDocument, 'div', { class: 'action-cards', 'data-action-cards': 'true', 'data-room-asks': String(entries.length) });
  // The room has no queue of its own in the service, so the order above stands.
  queueAskEntries(app, { id: group.id }, entries, host);
  transcript.append(host);
}

function roomPlan(app, group) {
  const plans = [...plansForApp(app).plans.values()].filter(plan => plan.chatId === group.chatId || plan.clusterId === group.id);
  return plans.sort((left, right) => String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? ''))).at(-1) ?? null;
}

function roomWorkModel(app, group, units) {
  const lead = roomLeader(group, units), plan = roomPlan(app, group);
  const base = { id: group.id, language: app.language, lead: lead ? unitDisplayName(lead) : null, doneOpen: Boolean(app.roomDoneOpen?.has(group.id)) };
  if (!plan) return base;
  const nameOf = id => { const unit = unitById(app, id); return unit ? unitDisplayName(unit) : readableIdentity(id ?? '', text(app.language, 'person')); };
  const reviews = [...app.store.indexes.tasks.values()].filter(task => task.status === 'review' && plan.tasks.some(item => item.id === task.id));
  const tasks = plan.tasks.map((task, index) => ({ n: index + 1, id: task.id, title: task.title, agent: nameOf(task.assignment?.unitId ?? task.actorId),
    state: reviews.some(item => item.id === task.id) ? 'review' : ['done', 'busy'].includes(task.state) ? task.state : 'pending', doneAt: task.doneAt ?? task.stepAt ?? null, after: task.after ?? null }));
  const coordinator = plan.roles?.coordinator?.unitId ?? lead?.id ?? null;
  if (!plan.approved) return { ...base, draft: { id: plan.id, who: nameOf(coordinator), machine: plan.machine ?? '', at: plan.createdAt ?? plan.updatedAt ?? null, title: plan.title,
    tasks, agents: new Set(tasks.map(task => task.agent)).size, leadIcon: Boolean(lead && coordinator === lead.id) } };
  const run = [...plansForApp(app).runs.values()].find(item => item.planId === plan.id);
  const review = reviews[0] ?? null, reviewUnit = review ? unitById(app, review.toId) : null;
  return { ...base, running: { id: run?.id ?? plan.id, title: plan.title, since: run?.startedAt ?? run?.createdAt ?? plan.approvedAt ?? plan.updatedAt ?? null, tasks, busy: run?.state === 'stopping' },
    review: review ? { taskId: review.id, n: tasks.find(task => task.id === review.id)?.n ?? '', title: review.title, who: nameOf(review.toId), machine: reviewUnit?.machine ?? '',
      at: review.deliveredAt ?? review.updatedAt ?? review.date ?? null, report: review.report ?? '' } : null };
}

function roomWorkActions(app, group, units) {
  const plan = roomPlan(app, group), controller = plansForApp(app);
  const review = () => [...app.store.indexes.tasks.values()].find(task => task.status === 'review' && plan?.tasks.some(item => item.id === task.id));
  return {
    onEditRun: () => { if (plan) { app.planDraft = { previous: plan, draft: structuredClone(plan) }; renderShell(app); } },
    // Sending a draft back is a message to whoever wrote it: the chat opens with its name in the message box.
    onSendBack: () => {
      const lead = roomLeader(group, units);
      app.roomTabs.set(group.id, 'chat');
      if (lead && app.thread?.chat?.id === group.chatId) { app.thread.composer = `@${unitDisplayName(lead)} `; inputDrafts(app).chats.set(group.chatId, { value: app.thread.composer, start: app.thread.composer.length, end: app.thread.composer.length }); }
      renderShell(app);
    },
    onStop: () => { const run = [...controller.runs.values()].find(item => item.planId === plan?.id); if (run) controlPlan(controller, run, 'stop_run').catch(error => noteAction(app, error)); },
    onAccept: () => { const task = review(); if (task) setTaskStatus(app, task, 'done'); },
    onReviewSendBack: () => { const task = review(); if (task) confirmSendBack(app, task, ''); },
    onToggleDone: () => { app.roomDoneOpen ??= new Set(); if (app.roomDoneOpen.has(group.id)) app.roomDoneOpen.delete(group.id); else app.roomDoneOpen.add(group.id); renderShell(app); },
  };
}

// The room's ··· menu: agent to agent messages in full or in one line each, and deleting the room.
function openRoomMore(app, group) {
  const document = app.root.ownerDocument, caps = app.store.capabilities ?? [];
  // The group menu is the board's (7-5): Rename, Move, Archive, Delete; agent to agent messages show in full. A project's own chat is the project's:
  // Rename and Delete project (its own question, 6-03d); Delete for good is never asked of it (the engine refuses a linked project).
  const items = [];
  const real = app.store.indexes.groups.get(group.id), project = (group.link?.kind ?? 'none') !== 'none';
  const members = roomMembers(group, roomUnits(app)), place = {};
  if (caps.includes('chat.manage') || caps.includes('unit.create')) items.push({ id: 'room-rename', label: text(app.language, 'rename'), path: MENU_PATHS.edit,
    run: () => { app.groupNameEdit = { chatId: group.chatId ?? group.id, groupId: real?.id ?? null, value: displayName(group.title) }; renderShell(app); } });
  if (caps.includes('chat.manage') && members.length && !project) items.push({ id: 'room-move', label: startText(app.language, 'menuMove'), path: MENU_PATHS.move, more: true,
    run: () => openMoveList(app, members, place, { moveId: 'room-move', only: other => (other.link?.kind ?? 'none') !== 'none' }) });
  if (caps.includes('chat.manage') && real && !project) items.push({ id: 'room-archive', label: text(app.language, 'archive'), path: MENU_PATHS.archive, run: () => enqueueDeletion(app, { units: [], clusters: [real.id] }) });
  if (caps.includes('chat.manage') && real && project) items.push({ id: 'room-delete', label: text(app.language, 'delete'), danger: true, path: MENU_PATHS.trash, run: () => removeStartCluster(app, real) });
  else if (caps.includes('chat.manage') && real) items.push({ id: 'room-delete', label: text(app.language, 'delete'), danger: true, path: MENU_PATHS.trash,
    run: () => deleteForGood(app, { kind: 'group', id: real.id, name: displayName(group.title), revision: (app.store.indexes.chats.get(real.chatId) ?? (app.thread?.chat?.id === real.chatId ? app.thread.chat : null))?.revision }) });
  const shown = finalHooked(app, 'conversationMenu', items, { unit: null, session: null, kind: 'room' });
  const box = app.root.querySelector('[data-action="room-more"]')?.getBoundingClientRect?.();
  const opened = openFinalMenu(app, { x: box ? box.right - 240 : 0, y: box ? box.bottom + 6 : 0, items: shown, label: roomText(app.language, 'moreMenu') });
  if (opened?.menu) {
    const menuBox = opened.menu.getBoundingClientRect?.(), moveBox = opened.menu.querySelector?.('[data-action="context-room-move"]')?.getBoundingClientRect?.();
    const finite = value => Number.isFinite(value) ? value : 0;
    Object.assign(place, { menu: opened.menu, x: menuBox ? finite(menuBox.right) + 4 : 0, y: moveBox ? finite(moveBox.top) - 4 : 0 });
  }
}

function plansForApp(app) {
  if (!app.planController) {
    app.planController = createPlanController(app.api, () => { if (!app.disposed) renderShell(app); });
    for (const plan of app.store.indexes.plans.values()) app.planController.plans.set(plan.id, plan);
    for (const run of app.store.indexes.runs.values()) app.planController.runs.set(run.id, run);
  }
  return app.planController;
}

function sessionForUnit(app, unitId) {
  return (app.inspectorData?.unitId === unitId ? app.inspectorData.sessions : null)?.find(session => session.state !== 'stopped')
    ?? app.store.view?.sessions?.find(session => session.unitId === unitId && session.state !== 'stopped')
    ?? app.inspectorData?.sessions?.find(session => session.unitId === unitId)
    ?? app.store.view?.sessions?.find(session => session.unitId === unitId);
}

function sessionViewFor(app, session) {
  if (!session || app.layout === 'phone') return null;
  let view = app.store.sessionViews.get(session.id);
  if (!view) { view = createSessionView(session); app.store.sessionViews.set(session.id, view); }
  view.session = session; return view;
}

function inspectorAgent(app) {
  if (app.layout === 'phone') return null;
  const selected = app.store.indexes.units.get(app.store.selected.unitId)
    ?? app.unitList?.catalog?.find(unit => unit.id === app.store.selected.unitId)
    ?? null;
  if (selected && selected.role !== 'master' && !selected.removed) return selected;
  if (selected) return null;
  const chat = app.thread?.chat;
  if (chat?.kind !== 'direct') return null;
  const unit = unitById(app, (chat.members ?? []).find(id => id !== 'root:master'));
  return unit && unit.role !== 'master' && !unit.removed ? unit : null;
}

function unitConversation(app, unitId) {
  app.unitTabs ??= new Map();
  let view = app.unitTabs.get(unitId);
  if (!view) {
    view = { session: { id: unitId }, tab: 'chat', work: [], workLoaded: true, scrollTop: 0, startedOpen: false, unitOnly: true };
    app.unitTabs.set(unitId, view);
  }
  return view;
}

function unitWork(document, view, language, t) {
  return element(document, 'section', {
    class: 'session-work',
    'data-unit-work': view.session.id,
    id: `session-${view.session.id}-panel`,
    role: 'tabpanel',
    'aria-labelledby': `session-${view.session.id}-work`,
  }, element(document, 'p', { class: 'work-hint', text: startText(language, 'workHint') }),
    element(document, 'p', { text: t('finalNotStarted') }));
}

// `source` is the session whose work the Work tab shows when it is not the view's own: a cluster shows the work of its lead.
async function selectSessionTab(app, view, tab, source = view) {
  captureInputs(app); view.tab = tab;
  renderShell(app);
  app.root.querySelector(`[data-action="session-${tab}"]`)?.focus?.();
  if (source.unitOnly) return;
  if (tab === 'work' && (!source.workLoaded || source.workStale)) {
    await loadSessionView(app.api, source); source.workStale = false;
    if (!app.disposed) renderShell(app);
  }
  clearTimeout(app.workClock);
  const tick = () => { if (app.disposed || view.tab !== 'work') return; renderShell(app); app.workClock = setTimeout(tick, 60000); };
  if (tab === 'work') app.workClock = setTimeout(tick, 60000);
}

// Stops only the running step of a session: a plan attempt through its plan control, any other session through its own route.
// The session, its chat and its task stay. The button shows progress and the Work tab shows the outcome.
function stopWorkStep(app, view) {
  if (view.stopping) return;
  const controller = plansForApp(app), run = [...controller.runs.values()].find(run => run.attempts.some(attempt => attempt.sessionId === view.session.id));
  const attempt = run?.attempts.find(attempt => attempt.sessionId === view.session.id);
  view.stopping = true; view.stopOutcome = null; renderShell(app);
  const finish = (state, error = null) => {
    view.stopping = false; view.stopOutcome = { state, at: new Date(app.api.now()).toISOString() };
    if (error) noteAction(app, error);
    if (!app.disposed) renderShell(app);
  };
  if (run && attempt) {
    controlPlan(controller, run, 'stop_step', { attemptId: attempt.id }).then(() => finish('stopped'), error => finish('failed', error));
    return;
  }
  startApi.stopSessionStep(app.api, view.session.id, view.stopOperation).then(async result => {
    view.stopOperation = null; finish(result.data.idle === true ? 'idle' : 'stopped');
    await loadSessionView(app.api, view); if (!app.disposed) renderShell(app);
  }, error => { view.stopOperation = unconfirmedStartOperation(error); finish('failed', error); });
}

// The ··· of an agent opens a menu under it, as the right-click menu does, not a dialog: the full transcript, rename,
// pin or remove its chat from the list, and remove the agent.
function openAgentMore(app, unit) {
  const document = app.root.ownerDocument, session = sessionForUnit(app, unit.id), caps = app.store.capabilities ?? [];
  const chat = app.thread?.chat?.kind === 'direct' && app.thread.chat.members?.includes(unit.id) ? app.thread.chat : null;
  const items = [];
  if (session) items.push({ id: 'full-transcript', label: startText(app.language, 'transcript'), run: () => openSessionTranscript(app, session) });
  if (caps.includes('unit.create')) items.push({ id: 'agent-rename', label: text(app.language, 'rename'), path: MENU_PATHS.edit, run: () => beginAlias(app, unit.id) });
  if (chat && caps.includes('chat.manage')) {
    if (chat.pinned !== true) items.push({ id: 'pin', label: text(app.language, 'pin'), path: MENU_PATHS.pin, run: () => changeChat(app, { pinned: true }) });
    if (app.mode !== 'map') {
      if (chat.listed !== false) items.push({ id: 'unlist', label: text(app.language, 'removeFromList'), run: () => changeChat(app, { listed: false }) });
      else items.push({ id: 'reopen', label: text(app.language, 'reopenChat'), run: () => changeChat(app, { listed: true }) });
    }
  }
  // Move opens the list of projects beside the menu, in place of a dialog (board 4-11c, 4-11d); its place is read once the menu is open.
  const place = {};
  if (chat && caps.includes('chat.manage') && typeof unit.id === 'string' && unit.id !== 'root:master' && unit.role !== 'master') {
    items.push({ id: 'agent-move', label: startText(app.language, 'menuMove'), path: MENU_PATHS.move, more: true, run: () => openConversationMove(app, unit, place) });
  }
  // Archive and Delete (board 4-11a): the agent and its chat leave the list; the removal acts at once and its toast offers Undo.
  // Archive moves the agent to Archived (`DELETE /units/:unitId`, Undo in the toast); Delete is for good and asks first (deleteForGood).
  if (caps.includes('unit.create') && typeof unit.id === 'string' && unit.id !== 'root:master' && unit.role !== 'master') {
    items.push({ id: 'agent-archive', label: text(app.language, 'archive'), path: MENU_PATHS.archive, run: () => removeSelectedUnit(app, unit) });
    items.push({ id: 'agent-delete', label: text(app.language, 'delete'), danger: true, path: MENU_PATHS.trash, run: () => deleteForGood(app, { kind: 'unit', id: unit.id, name: unitDisplayName(unit), revision: unit.revision }) });
  }
  const shown = finalHooked(app, 'conversationMenu', items, { unit, chat, session, kind: 'agent' });
  if (!shown.length) return;
  const box = app.root.querySelector('[data-action="agent-more"]')?.getBoundingClientRect?.();
  const opened = openFinalMenu(app, { x: box ? box.right - 220 : 0, y: box ? box.bottom + 6 : 0, items: shown, label: startText(app.language, 'moreMenu') });
  if (opened?.menu) {
    // The list opens at the right of the menu, level with Move; the menu is closed by the press, so its place and its node are kept now.
    const menuBox = opened.menu.getBoundingClientRect?.(), moveBox = opened.menu.querySelector?.('[data-action="context-agent-move"]')?.getBoundingClientRect?.();
    const finite = value => Number.isFinite(value) ? value : 0;
    Object.assign(place, { menu: opened.menu, x: menuBox ? finite(menuBox.right) + 4 : 0, y: moveBox ? finite(moveBox.top) - 4 : 0 });
  }
}

// The projects an agent's conversation can move to, as a list beside the conversation menu (board 4-11c, 4-11d): each project with a
// check on the one it is in, then "No project", which takes the agent out of its project. The menu stays in view, with Move marked.
function openConversationMove(app, unit, place = {}) {
  return openMoveList(app, [unit], place, { moveId: 'agent-move' });
}

// The projects some agents can move to, as a list beside the menu (board 4-11c, 4-11d, 7-5): each project with a check on the one they are all in, then "No project".
function openMoveList(app, units, place = {}, { moveId = 'agent-move', only = null } = {}) {
  const document = app.root.ownerDocument, homes = new Set(units.map(unit => unitCluster(app, unit)?.id ?? null)), home = homes.size === 1 ? [...homes][0] : null;
  const projects = [...app.store.indexes.groups.values()].filter(group => !group.deleted && (!only || only(group)));
  const items = [...projects.map(group => ({ id: `move-to-${group.id}`, label: displayName(group.title), path: MENU_PATHS.folder, check: group.id === home,
      run: () => { if (group.id !== home) moveAgentsTo(app, units, group); } })),
    { id: 'move-to-none', label: listText(app.language, 'noProject'), path: MENU_PATHS.chats, check: !home && homes.size === 1,
      run: () => { for (const unit of units) { const was = unitCluster(app, unit); if (was) takeOutAgent(app, unit, was); } } }];
  const parent = place.menu;
  const opened = openFinalMenu(app, { x: place.x ?? 0, y: place.y ?? 0, items, label: startText(app.language, 'moveTo') });
  if (!opened?.menu) return opened;
  opened.menu.setAttribute('data-move-list', String(projects.length));
  if (parent && document.body) {
    // Opening a menu closes the one before it; the conversation menu is put back beside the list, marked on Move, and goes with the list.
    parent.setAttribute('data-menu-parent', 'true');
    parent.querySelector?.(`[data-action="context-${moveId}"]`)?.setAttribute?.('data-on', 'true');
    document.body.append(parent);
    const watch = typeof MutationObserver === 'function' ? new MutationObserver(() => { if (!opened.menu.isConnected) { parent.remove(); watch.disconnect(); } }) : null;
    watch?.observe(document.body, { childList: true });
  }
  return opened;
}

// Delete for good (board 4-11a, 7-5): it asks first, in the danger colour, because it cannot be undone; then the engine's route takes the conversation, its
// messages and its records off this M1ND (`DELETE /units/:unitId/permanent`, `DELETE /groups/:groupId/permanent`; body `{confirmed, expectedRevision, machine}`; the revision of
// a group is its chat's; the answer says `undoable: false`). The refusals show as the other changes do: session_running, unit_has_reports, cluster_has_children, revision_conflict.
const DELETE_FOR_GOOD = Object.freeze({ unit: { path: '/units/:unitId/permanent', param: 'unitId' }, group: { path: '/groups/:groupId/permanent', param: 'groupId' } });

function deleteForGood(app, { kind, id, name, revision }) {
  const language = app.language;
  confirmModal(app.root.ownerDocument, { title: text(language, 'deleteForGoodTitle', { name }), body: text(language, 'deleteForGoodBody'),
    confirm: text(language, 'delete'), cancel: text(language, 'cancel'),
    onConfirm: () => {
      settle(app, `delete-for-good:${id}`, text(language, 'deleteForGoodWorking', { name }), async () => {
        const route = DELETE_FOR_GOOD[kind];
        const operation = createOperation({ method: 'DELETE', path: route.path, params: { [route.param]: id }, body: { machine: startMachine(app), confirmed: true, expectedRevision: revision ?? null } });
        await request(app.api, 'DELETE', operation.path, { operation });
        hideDeleted(app, kind === 'unit' ? [id] : [], kind === 'group' ? [id] : []);
        showMapToast(app, text(language, 'deletedForGood', { name }), null);
        await afterDeletion(app);
      });
    } });
}


function openSessionTranscript(app, session) {
  if (app.layout === 'phone') return;
  const document = app.root.ownerDocument, dialog = showDialog(document, { title: startText(app.language, 'transcriptTitle'), cancel: startText(app.language, 'close') });
  dialog.setAttribute('data-full-transcript', session.id);
  let cursor = null, busy = false;
  const body = element(document, 'div', { class: 'private-transcript' });
  const more = element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'transcript-page', text: text(app.language, 'loadOlder'), onclick: () => load() });
  const load = async () => {
    if (busy) return; busy = true; more.disabled = true; more.setAttribute('aria-busy', 'true');
    try {
      const page = await loadTranscriptPage(app.api, session.id, cursor); body.replaceChildren();
      for (const row of page.items) body.append(element(document, 'pre', { text: row.text }));
      cursor = page.nextCursor; more.hidden = !cursor;
    } catch { body.replaceChildren(element(document, 'p', { role: 'alert', text: startText(app.language, 'unavailable') })); more.textContent = startText(app.language, 'retry'); }
    finally { busy = false; more.disabled = false; more.removeAttribute('aria-busy'); }
  };
  dialog.append(body, more); load();
}

function planCards(app, chat) {
  if (app.layout === 'phone') return [];
  const controller = plansForApp(app), document = app.root.ownerDocument;
  const plans = [...controller.plans.values()].filter(plan => plan.chatId === chat.id);
  return plans.map(plan => renderControlledPlan(document, controller, plan, { language: app.language,
    clients: app.startAgents?.connectedClients ?? [], now: app.api.now(), onRun: () => confirmPlanRun(app, plan),
    onEdit: () => { app.planDraft = { previous: plan, draft: structuredClone(plan) }; renderShell(app); },
    onAssignment: taskId => { app.planDraft = { previous: plan, draft: structuredClone(plan), taskId }; renderShell(app); },
    onError: error => noteAction(app, error) }));
}

// The plans of a group's chat as the board draws them (7-6a to 7-6e, 7-7a, 7-7b): a card with a row for each task, its own actions on the row, the ticks of its protocols.
function roomPlanCards(app, chat) {
  if (app.layout === 'phone') return [];
  const controller = plansForApp(app), document = app.root.ownerDocument;
  const plans = [...controller.plans.values()].filter(plan => plan.chatId === chat.id).sort((left, right) => String(left.createdAt ?? '').localeCompare(String(right.createdAt ?? '')));
  const nameOf = id => { const unit = unitById(app, id); return unit ? unitDisplayName(unit) : readableIdentity(id ?? '', text(app.language, 'person')); };
  return plans.map(plan => {
    const run = [...controller.runs.values()].find(item => item.planId === plan.id);
    const alert = run?.alerts?.find(item => !item.resolved && ['stalled', 'no_start', 'unread'].includes(item.kind));
    const view = planCardModel(controller, plan, app.language, app.startAgents?.connectedClients ?? [], app.api.now());
    const tasks = [...app.store.indexes.tasks.values()].filter(task => plan.tasks.some(item => item.id === task.id));
    const reviews = new Set(tasks.filter(task => task.status === 'review').map(task => task.id));
    const model = planChatModel({ language: app.language, plan, view, reviews, nameOf, busy: view.busy });
    const taskOf = row => tasks.find(task => task.id === row.id);
    const control = action => run && controlPlan(controller, run, action, alert).catch(error => noteAction(app, error));
    const card = renderChatPlan(document, model, {
      onEdit: () => { app.planDraft = { previous: plan, draft: structuredClone(plan) }; renderShell(app); },
      onStart: () => confirmPlanRun(app, plan),
      onStop: () => control('stop_run'),
      onAccept: row => { const task = taskOf(row); if (task) setTaskStatus(app, task, 'done'); },
      onSendBack: row => { const task = taskOf(row); if (task) confirmSendBack(app, task, ''); },
      // A task that failed has no alert: the retry names the attempt that failed (board 7-6e, the same Retry as a stalled task).
      onRetry: row => {
        if (!row?.failed) return control(alert?.kind === 'no_start' ? 'retry_start' : alert?.kind === 'unread' ? 'resend' : 'retry_task');
        const attempt = [...(run?.attempts ?? [])].reverse().find(item => item.taskId === row.id && item.role === 'builder' && item.resolved);
        return run && attempt && controlPlan(controller, run, 'retry_task', { id: attempt.id, attemptId: attempt.id }).catch(error => noteAction(app, error));
      },
      // A tick is kept on the plan at once, as an edit of the draft (the plan service refuses it once the plan runs).
      onTick: (row, item) => {
        const draft = structuredClone(plan), target = draft.tasks.find(task => task.id === row.id);
        if (!target) return;
        target.protocols = (target.protocols ?? []).map(entry => entry.name === item.name ? { ...entry, on: !entry.on } : entry);
        return savePlanDraft(controller, draft, plan).catch(error => noteAction(app, error));
      },
    });
    card.setAttribute('data-plan-id', plan.id);
    return card;
  });
}

function confirmPlanRun(app, plan) {
  const snapshot = structuredClone(plan);
  const dialog = confirmModal(app.root.ownerDocument, { title: startText(app.language, 'run'),
    body: `${snapshot.branch}. ${startText(app.language, 'commitsHint', { branch: snapshot.branch })} ${snapshot.tasks.map(task => task.title + ': ' + readableIdentity(task.assignment.unitId ?? task.assignment.client, text(app.language, 'person')) + ', ' + runsInLabel(task.runsIn, app.startAgents?.connectedClients ?? [], app.language)).join('; ')}`,
    confirm: startText(app.language, 'run'), cancel: startText(app.language, 'cancel'),
    onConfirm: () => runPlan(plansForApp(app), snapshot) });
  dialog.setAttribute('data-confirm-plan', plan.id);
}

async function openPlanDraft(app, cluster) {
  if (app.layout === 'phone') return;
  const response = await collectPages(app.api, '/tasks', { query: { status: 'open,review' }, limit: 100 });
  const units = (app.unitList?.catalog ?? []).filter(unit => cluster.members.includes(unit.id));
  const tasks = response.items.filter(task => units.some(unit => unit.id === task.toId));
  if (!units.length) { noteAction(app, { code: 'invalid_plan' }); return; }
  const empty = !tasks.length;
  const clients = app.startAgents?.connectedClients ?? [], lead = clusterLead(cluster, units);
  const assignment = unit => ({ kind: 'unit', unitId: unit.id, runsIn: unit.runsIn ?? initialRunsIn(clients) });
  const roles = Object.fromEntries(['coordinator', 'planner', 'builder', 'reviewer'].map(role => [role,
    lead ? assignment(lead) : ['coordinator', 'planner'].includes(role) ? { kind: 'unit', unitId: '', runsIn: null } : assignment(units[0])]));
  // A cluster without any open task starts an empty draft: new tasks are written here and created by the service with the plan.
  const fallback = assignment(lead ?? units[0]);
  app.planDraft = { previous: null, empty, nextKey: 1, defaultAssignment: fallback, draft: { clusterId: cluster.id, chatId: cluster.chatId, machine: startMachine(app),
    title: empty ? cluster.title : tasks[0].title, branch: empty ? planBranch(cluster.title) : `plan-${tasks[0].number}`,
    mode: cluster.link?.kind === 'repository' ? 'execution' : 'planning', expectedChatRevision: app.thread.chat.revision, roles,
    tasks: empty ? [{ key: 'new-1', title: '', body: '', assignment: structuredClone(fallback) }]
      : tasks.map(task => ({ id: task.id, title: task.title, assignment: assignment(units.find(unit => unit.id === task.toId)) })) } };
  renderShell(app);
}

async function chooseVoidText(app, state) {
  const document = app.root.ownerDocument;
  const texts = (await collectPages(app.api, '/void/texts', { limit: 50 })).items;
  const dialog = showDialog(document, { title: startText(app.language, 'fromVoid'), body: texts.length ? '' : startText(app.language, 'noVoidTexts'), cancel: startText(app.language, 'cancel') });
  dialog.setAttribute('data-plan-void', 'true');
  const list = element(document, 'div', { class: 'plan-void-list' });
  for (const item of texts) list.append(mapButton(app, 'plan-void-text', item.title || item.path || item.id, async () => {
    try {
      const found = tasksFromVoidText((await request(app.api, 'GET', '/void/texts/:resourceId', { params: { resourceId: item.id } })).data.document, app.language);
      dialog.close();
      state.voidEmpty = !found.length;
      if (found.length) {
        state.draft.tasks = found.slice(0, PLAN_TASK_LIMIT).map(task => ({ key: `new-${state.nextKey += 1}`, ...task, assignment: structuredClone(state.defaultAssignment) }));
        state.truncated = found.length > PLAN_TASK_LIMIT;
      }
      renderShell(app);
    } catch (error) { noteAction(app, error); }
  }, { 'data-text-id': item.id }));
  const actions = dialog.querySelector?.('.dialog-actions');
  if (actions && typeof dialog.insertBefore === 'function') dialog.insertBefore(list, actions); else dialog.append(list);
}

function renderPlanDraft(app) {
  const state = app.planDraft, document = app.root.ownerDocument, draft = state.draft, empty = state.empty === true;
  const t = key => startText(app.language, key);
  let sync = () => {};
  // The plan being edited before it runs is the plan shape of the one ask card (B21a).
  const root = element(document, 'section', { class: 'plan-card plan-draft ask-card', 'data-ask-shape': 'plan', 'data-plan-draft': draft.id ?? 'new' });
  const field = (label, value, changed) => {
    const input = element(document, 'input', { class: 'search', 'aria-label': label, oninput: () => { changed(input.value); sync(); } }); input.value = value;
    return element(document, 'label', {}, label, input);
  };
  root.append(field(t('name'), draft.title, value => { draft.title = value; }), field(text(app.language, 'branch'), draft.branch, value => { draft.branch = value; }));
  const cluster = app.store.indexes.groups.get(draft.clusterId), units = (app.unitList?.catalog ?? []).filter(unit => cluster?.members.includes(unit.id));
  const clients = app.startAgents?.connectedClients ?? [];
  const assignmentRow = (label, assignment, changed) => {
    const select = element(document, 'select', { 'aria-label': label });
    const choices = [...units.map(unit => ({ id: unit.id, label: unitDisplayName(unit), value: { kind: 'unit', unitId: unit.id, runsIn: unit.runsIn ?? initialRunsIn(clients) } })),
      ...clients.filter(client => client.connected).map(client => ({ id: client.id, label: client.title, value: { kind: 'client', client: client.id, runsIn: initialRunsIn([client]), reuseRole: null } }))];
    if (!assignment.unitId && !assignment.client) select.append(element(document, 'option', { value: '', text: t('choosePlanner') }));
    for (const choice of choices) select.append(element(document, 'option', { value: choice.id, text: choice.label }));
    select.value = assignment.unitId ?? assignment.client;
    select.addEventListener('change', () => { changed(structuredClone(choices.find(choice => choice.id === select.value).value)); renderShell(app); });
    const picker = mapButton(app, 'plan-runs-in', runsInLabel(assignment.runsIn, clients, app.language) || t('runsIn'), () => {
      const model = { language: app.language, clients, choice: assignment.runsIn, useAsDefault: false };
      openRunsPicker(app, model, () => { assignment.runsIn = model.choice; renderShell(app); }, picker);
    });
    return element(document, 'label', {}, label, select, picker);
  };
  const roleLabels = app.language === 'es' ? { coordinator: 'Coordina', planner: 'Planifica', builder: 'Implementa', reviewer: 'Revisa' }
    : { coordinator: 'Coordinates', planner: 'Plans', builder: 'Builds', reviewer: 'Reviews' };
  for (const role of ['coordinator', 'planner', 'builder', 'reviewer']) root.append(assignmentRow(roleLabels[role], draft.roles[role], value => { draft.roles[role] = value; }));
  if (empty && (state.voidEmpty || draft.tasks.every(task => !task.title.trim()))) root.append(element(document, 'p', { 'data-plan-empty': 'true', text: t('noTasksYet') }));
  draft.tasks.forEach((task, index) => {
    const row = element(document, 'div', { class: 'plan-task-body', 'data-edit-task': task.id ?? task.key },
      field(t('name'), task.title, value => { task.title = value; }), assignmentRow(task.id ?? String(index + 1), task.assignment, value => { task.assignment = value; }));
    if (empty && draft.tasks.length > 1) row.append(mapButton(app, 'remove-plan-task', text(app.language, 'discard'), () => { draft.tasks.splice(index, 1); renderShell(app); }));
    root.append(row);
  });
  if (empty) {
    const add = mapButton(app, 'add-plan-task', t('addTask'), () => {
      draft.tasks.push({ key: `new-${state.nextKey += 1}`, title: '', body: '', assignment: structuredClone(state.defaultAssignment) }); renderShell(app);
    });
    add.disabled = draft.tasks.length >= PLAN_TASK_LIMIT;
    root.append(add, mapButton(app, 'plan-from-void', t('fromVoid'), () => chooseVoidText(app, state).catch(error => noteAction(app, error))));
    if (state.truncated) root.append(element(document, 'p', { role: 'status', text: t('tasksTruncated') }));
  }
  const save = mapButton(app, 'save-plan', text(app.language, 'save'), async () => {
    if (state.busy) return; state.busy = true; renderShell(app);
    try {
      const saved = await savePlanDraft(plansForApp(app), draft, state.previous);
      app.planDraft = null; await refreshPlan(plansForApp(app), saved.id);
      if (app.thread?.error?.code === 'plan_lead_required') app.thread.error = null;
    } catch (error) { state.error = error; state.locked = Boolean(error.operation && (!error.status || error.status >= 500)); }
    finally { state.busy = false; if (!app.disposed) renderShell(app); }
  });
  // An empty draft is saved only when the plan and every task it names have a title and the plan has a branch.
  const complete = () => !empty || draft.tasks.length > 0 && draft.tasks.length <= PLAN_TASK_LIMIT && draft.title.trim() !== '' && draft.branch.trim() !== '' && draft.tasks.every(task => task.title.trim() !== '');
  sync = () => { if (!state.busy) save.disabled = !complete(); };
  sync();
  if (state.busy) { save.disabled = true; save.setAttribute('aria-busy', 'true'); save.replaceChildren(progressMark(document, t('working'))); }
  root.append(save, mapButton(app, 'cancel-plan', t('cancel'), () => { if (!state.busy) { app.planDraft = null; renderShell(app); } }));
  if (state.error) root.append(element(document, 'p', { role: 'alert', text: t('unavailable') }));
  if (state.busy || state.locked) for (const control of root.querySelectorAll('input, select, button')) {
    if (control !== save || state.busy) control.disabled = true;
  }
  return root;
}

// ---- Context menus ---------------------------------------------------------------------------------------------
// The right-click menu of an agent or a cluster, on the Map and in the Hierarchy. Every entry runs an action the inspector already has,
// and an entry is listed only when the current state allows it. The first entry is the primary action.
function openItemMenu(app, target) {
  const t = (key, values) => startText(app.language, key, values), caps = app.store.capabilities ?? [], desktop = app.layout !== 'phone';
  // With several rows picked, the menu of one of them acts on all of them.
  const rowId = target.kind === 'cluster' ? `cluster:${target.id}` : target.id;
  if (desktop && target.kind !== 'map' && app.hierarchySelection?.size > 1 && app.hierarchySelection.has(rowId)) {
    const { units, clusters } = pickedTargets(app), count = units.length + clusters.length;
    openFinalMenu(app, { x: target.x, y: target.y, pointer: target.pointer, label: text(app.language, 'finalSelection', { count }), items: [
      { id: 'delete-picked', label: text(app.language, 'menuDeleteSelected', { count }), danger: true, primary: true, run: () => confirmDeleteMany(app, units, clusters) },
      { id: 'clear-picked', label: text(app.language, 'clearSelection'), run: () => { app.hierarchySelection.clear(); renderShell(app); } },
    ] });
    return;
  }
  const groups = [...app.store.indexes.groups.values()].filter(group => !group.deleted);
  const items = [];
  let name = '';
  if (target.kind === 'map') {
    if (!desktop) return;
    const place = newAgentPlace(app, target.groupId ?? null, null);
    if (caps.includes('unit.create')) {
      if (!overseerExists(app)) items.push({ id: 'create-overseer', glyph: 'plus', accessibleLabel: startText(app.language, 'createOverseer'), label: startText(app.language, 'menuOverseer'), primary: true, run: () => createOverseer(app) });
      items.push({ id: 'new-agent', glyph: 'plus', accessibleLabel: t('menuNewAgentMapFull'), label: t('menuNewAgentMap'), primary: overseerExists(app),
        run: () => openNewConversation(app, { cluster: place?.cluster ?? null }) });
    }
    // The menu item disappears when it runs; the canvas becomes the control a dialog returns focus to.
    const fromCanvas = run => () => { app.root.querySelector?.("[data-action='canvas']")?.focus?.(); return run(); };
    if (caps.includes('chat.manage')) items.push({ id: 'new-cluster', glyph: 'plus', accessibleLabel: t('menuNewClusterFull'), label: t('menuNewCluster'), run: fromCanvas(() => openStartCluster(app)) });
    items.push({ id: 'fit', label: t('menuFit'), run: () => fitMapView(app) });
    openFinalMenu(app, { x: target.x, y: target.y, pointer: target.pointer, items, label: t('mapMenuLabel') });
    return;
  }
  if (target.kind === 'unit') {
    const unit = unitById(app, target.id);
    if (!unit || unit.role === 'master' || unit.removed) return;
    name = unitDisplayName(unit);
    const home = unitCluster(app, unit);
    items.push({ id: 'open', label: t('menuOpenChat'), primary: true, run: () => openUnitFromMenu(app, unit) });
    if (unit.sessionIds?.length) { if (caps.includes('session.stop')) items.push({ id: 'stop', label: text(app.language, 'stopSession'), run: () => confirmStop(app, unit.sessionIds[0], unit) }); }
    else if (caps.includes('session.start')) items.push({ id: 'start', label: text(app.language, 'startSession'), run: () => openSessionForm(app, unit) });
    if (desktop && caps.includes('unit.create') && unit.revision) items.push({ id: 'rename', label: t('menuRename'), run: () => beginAlias(app, unit.id) });
    if (desktop && caps.includes('unit.connect') && leadChoices(app).some(lead => lead.id !== unit.id)) items.push({ id: 'connect', label: t('menuConnect'), run: () => chooseSelectionLead(app, [unit.id]) });
    if (desktop && caps.includes('unit.create')) items.push({ id: 'new-report', glyph: 'plus', accessibleLabel: t('menuNewReportFull'), label: t('menuNewReport'), run: () => openReportMenu(app, { source: unit.id, x: target.x, y: target.y, groupId: null }) });
    if (desktop && caps.includes('chat.manage') && groups.some(group => group.id !== home?.id)) items.push({ id: 'move', label: t('menuMove'), run: () => openMoveAgent(app, unit) });
    if (desktop) items.push({ id: 'details', label: text(app.language, 'details'), run: () => showUnitDetails(app, unit) });
    if (desktop && caps.includes('chat.manage') && home) items.push({ id: 'take-out', label: t('menuRemove'), run: () => detachAgent(app, unit, home) });
    if (desktop && caps.includes('unit.create')) items.push({ id: 'delete', label: t('menuDelete'), danger: true, run: () => removeSelectedUnit(app, unit) });
  } else {
    const cluster = app.store.indexes.groups.get(target.id);
    if (!cluster || cluster.deleted) return;
    name = displayName(cluster.title);
    const children = groups.filter(group => group.parentId === cluster.id), link = app.startProjects?.clusterLinks?.find(item => item.clusterId === cluster.id);
    // The board's project menu (6-03a): Rename in place, Add agent, Fold or Unfold, Delete. The name of the project opens its panel.
    if (desktop && caps.includes('chat.manage')) items.push({ id: 'rename', label: t('menuRename'), path: MENU_PATHS.edit, run: () => beginProjectEdit(app, cluster) });
    if (desktop && caps.includes('unit.create')) items.push({ id: 'add-agent', glyph: 'plus', accessibleLabel: t('menuNewAgentFull'), label: t('menuNewAgent'), run: () => openAddAgent(app, cluster) });
    if (children.length || cluster.members?.length) {
      const fromList = target.source === 'hierarchy';
      const collapsed = fromList ? app.hierarchy.collapsed.has(`cluster:${cluster.id}`) : isCollapsed(ensureMap(app), cluster.id);
      items.push({ id: 'collapse', label: collapsed ? t('menuExpand') : t('menuCollapse'), path: collapsed ? MENU_PATHS.chevdown : MENU_PATHS.chevup, run: () => {
        if (fromList) { toggleGroup(app.hierarchy, `cluster:${cluster.id}`); renderShell(app); } else toggleCollapsed(ensureMap(app), cluster.id);
      } });
    }
    // A project with projects inside it is deleted with them; the dialog says what stops.
    if (desktop && caps.includes('chat.manage')) items.push({ id: 'delete', label: t('menuDelete'), danger: true, path: MENU_PATHS.trash, run: () => removeStartCluster(app, cluster) });  }
  openFinalMenu(app, { x: target.x, y: target.y, pointer: target.pointer, items, label: t('menuLabel', { name }) });
}

// The cluster a new agent made from the Map goes to: the one under the pointer, else the lead's own. With neither, every
// cluster is offered in the form, the first one chosen; with no cluster at all there is nothing to create it in.
function newAgentPlace(app, groupId, leadId) {
  const groups = [...app.store.indexes.groups.values()].filter(group => !group.deleted);
  const under = groupId ? groups.find(group => group.id === groupId) : null;
  if (under) return { cluster: under, choices: null };
  const lead = leadId ? unitById(app, leadId) : null, home = lead ? unitCluster(app, lead) : null;
  if (home) return { cluster: home, choices: null };
  if (!groups.length) return null;
  // The top clusters come first, as the Hierarchy lists them; the ones inside them follow.
  const sorted = groups.sort((left, right) => Number(Boolean(left.parentId)) - Number(Boolean(right.parentId))
    || String(left.title).localeCompare(String(right.title), app.language));
  return { cluster: sorted[0], choices: sorted.length > 1 ? sorted : null };
}

// A connection dropped on empty space, or the source's own menu, offers a new agent that reports to the source.
function openReportMenu(app, { source, x, y, groupId }) {
  const t = (key, values) => startText(app.language, key, values), lead = unitById(app, source);
  if (!lead || app.layout === 'phone' || !app.store.capabilities?.includes('unit.create')) return;
  const place = newAgentPlace(app, groupId, source);
  const create = role => () => place && openStartAgent(app, place.cluster, false, { role, leadId: source, clusterChoices: place.choices, anchor: null });
  const items = place ? [
    { id: 'new-overlord', glyph: 'plus', accessibleLabel: t('menuNewOverlordFull'), label: t('menuNewOverlord'), primary: true, run: create('overlord') },
    { id: 'new-executor', glyph: 'plus', accessibleLabel: t('menuNewExecutorFull'), label: t('menuNewExecutor'), run: create('executor') },
    { id: 'new-custom', glyph: 'plus', accessibleLabel: t('menuNewCustomFull'), label: t('menuNewCustom'), run: create('custom') },
  ] : [{ id: 'new-cluster', glyph: 'plus', accessibleLabel: t('menuNewClusterFull'), label: t('menuNeedsCluster'), primary: true, run: () => openStartCluster(app) }]; // no frame draws it: the item is on (the only way this menu makes a project), with no line
  openFinalMenu(app, { x, y, items, label: t('dropMenuLabel', { name: unitDisplayName(lead) }), title: t('dropMenuLabel', { name: unitDisplayName(lead) }) });
}

// Add agent (board 6-04a..c): the project's panel in the middle column, with a New tab (the setup card and Create) and an Existing tab
// (the agents that are in no project, each with Add).
function openAddAgent(app, cluster) {
  if (app.layout === 'phone') return;
  app.draftConversation = false; app.waitingOpen = false;
  Object.assign(app.store.selected, { unitId: null, groupId: null });
  const map = ensureMap(app); map.selectedGroupId = cluster.id; map.selection.clear();
  app.addAgent = { clusterId: cluster.id, tab: 0, setup: null, templates: null, loading: false };
  renderShell(app);
}

function addAgentPanel(app) {
  const document = app.root.ownerDocument, ui = app.addAgent, language = app.language, host = sessionHost(app);
  const cluster = app.store.indexes.groups.get(ui.clusterId);
  if (!cluster || cluster.deleted) { app.addAgent = null; return []; }
  const close = () => { app.addAgent = null; renderShell(app); };
  // The agents of this computer and the role presets are read once.
  if ((!app.startAgents || !ui.templates) && !ui.loading) {
    ui.loading = true;
    Promise.all([app.startAgents ? null : request(app.api, 'GET', '/settings/agents', { query: { machine: startMachine(app) } }).then(result => { app.startAgents = result.data; }),
      ui.templates ? null : startApi.getRoleTemplates(app.api).then(result => { ui.templates = result.data.items ?? []; })])
      .catch(error => noteAction(app, error)).finally(() => { ui.loading = false; if (!app.disposed && app.addAgent === ui) renderShell(app); });
  }
  const head = element(document, 'header', { class: 'o-ch', 'data-add-agent': cluster.id },
    element(document, 'span', { class: 'o-av', 'aria-hidden': 'true' }, icon(document, 'folder')),
    element(document, 'div', { class: 'o-rt' }, element(document, 'h2', { class: 'o-cn', text: displayName(cluster.title) }), element(document, 'p', { class: 'o-cs', text: startText(language, 'menuNewAgent') })));
  const tabs = element(document, 'div', { class: 'session-tabs', role: 'tablist', 'aria-label': startText(language, 'menuNewAgent') });
  ['p1AddNew', 'p1AddExisting'].forEach((key, index) => tabs.append(element(document, 'button', { type: 'button', role: 'tab', class: 'session-tab', 'data-action': 'add-agent-tab-' + index,
    'aria-selected': String(ui.tab === index), tabindex: ui.tab === index ? '0' : '-1', text: text(language, key), onclick: () => { ui.tab = index; renderShell(app); } })));
  const panel = element(document, 'section', { class: 'chat-panel agent-conversation aa-panel', 'data-add-agent-panel': ui.tab === 0 ? 'new' : 'existing' });
  const body = element(document, 'div', { class: 'transcript ss-top aa-body' });
  if (ui.tab === 0) body.append(addAgentCard(app, ui, cluster, host, close)); else body.append(addAgentExisting(app, cluster));
  panel.append(body);
  return [head, tabs, panel];
}

function addAgentCard(app, ui, cluster, host, close) {
  const document = app.root.ownerDocument, language = app.language, groups = [...app.store.indexes.groups.values()].filter(group => !group.deleted);
  const model = ui.setup ??= setupModel({ kind: 'agent', ordinal: 1, language, unit: { clusterId: cluster.id } });
  model.language = language;
  fillSetup(model, { items: app.startAgents?.items ?? [], clients: app.startAgents?.connectedClients ?? [], templates: ui.templates, clusters: groups, defaultRunsIn: app.startAgents?.defaultRunsIn ?? null, keys: app.startKeys ?? null, unit: { clusterId: cluster.id } });
  model.worksId = cluster.id;
  const repaint = () => renderShell(app);
  const create = async () => {
    const choice = setupChoice(model);
    if (!choice?.preset || model.busy) return;
    model.busy = true; model.failed = null; repaint();
    try {
      const result = await startApi.createClusterAgent(app.api, cluster.id, { machine: startMachine(app), role: choice.preset.id, runsIn: choice.runsIn, useAsDefault: false, expectedRevision: cluster.revision });
      const unit = result.data;
      app.addAgent = null; app.store.indexes.units.set(unit.id, unit); app.store.selected.unitId = unit.id; app.store.selected.groupId = null;
      if (app.unitList) await reloadList(app.unitList);
      await loadStartReports(app); ensureMap(app).selection = new Set([unit.id]); app.pendingCenter = unit.id;
      await loadInspector(app, unit.id);
    } catch (error) { model.failed = actionText(language, error?.code); }
    model.busy = false;
    if (!app.disposed) repaint();
  };
  const actions = {
    onToggle: field => { model.open = model.open === field ? null : field; model.query = ''; repaint(); },
    onChoose: (field, value) => {
      if (field === 'provider') { model.providerId = value; model.modelId = null; model.othersOpen = false; }
      else if (field === 'model') model.modelId = value;
      else if (field === 'effort') model.effort = value;
      else if (field === 'role') { model.presetId = value; model.instructionsEdited = false; }
      model.open = null; model.query = ''; model.failed = null; repaint();
    },
    onSearch: value => { model.query = value; repaint(); host.focus?.('[data-setup-search="' + model.open + '"]', value.length); },
    onOthers: open => { model.othersOpen = open; repaint(); },
    onInstructions: () => {}, onSignIn: () => host.openSettings('agents'), onSignInCancel: () => {}, onAddProvider: () => host.openSettings('agents'),
    onAddFolder: async () => {
      const pick = host.pickFolder;
      if (typeof pick !== 'function') { host.openSettings('agents'); return; }
      try { const folder = await pick(); if (typeof folder === 'string' && folder && !(model.folders ?? []).includes(folder)) { model.folders = [...(model.folders ?? []), folder]; model.foldersChanged = true; repaint(); } } catch (error) { model.failed = actionText(language, error?.code); repaint(); }
    },
    onLinkFolder: () => {}, onRemoveFolder: path => { model.folders = (model.folders ?? []).filter(item => item !== path); model.foldersChanged = true; repaint(); },
    onCancel: close, onStart: create,
  };
  const card = renderSetupBlock(document, model, actions);
  const title = card.querySelector?.('.ss-title');
  if (title) title.textContent = text(language, 'p1NewAgent');
  const ready = setupReady(model) && !model.busy;
  card.append(element(document, 'div', { class: 'ss-acts' },
    element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'add-agent-cancel', text: startText(language, 'cancel'), onclick: close }),
    element(document, 'button', { type: 'button', class: 'o-btn primary', 'data-action': 'add-agent-create', text: text(language, 'p1Create'), disabled: ready ? null : '', onclick: create })));
  return card;
}

function addAgentExisting(app, cluster) {
  const document = app.root.ownerDocument, language = app.language;
  const units = (app.unitList?.catalog?.length ? app.unitList.catalog : [...app.store.indexes.units.values()])
    .filter(unit => unit && !unit.removed && unit.role !== 'master' && unit.role !== 'overseer' && !unitCluster(app, unit));
  const box = element(document, 'div', { class: 'aa-list', 'data-add-agent-existing': String(units.length) });
  if (!units.length) box.append(element(document, 'p', { class: 'aa-empty', text: text(language, 'p1AddExistingNone') }));
  for (const unit of units) {
    box.append(element(document, 'div', { class: 'aa-row', 'data-add-agent-unit': unit.id },
      element(document, 'span', { class: 'aa-ic', 'aria-hidden': 'true' }, icon(document, hierarchyIcon(unit))),
      element(document, 'span', { class: 'aa-name' }, element(document, 'b', { text: unitDisplayName(unit) }), element(document, 'small', { text: clientLabel(unit.runsIn?.client, language) })),
      element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': 'add-agent-add', 'aria-label': text(language, 'p1Add') + ' ' + unitDisplayName(unit), onclick: () => { moveAgentsTo(app, [unit], cluster); } }, icon(document, 'plus'), element(document, 'span', { text: text(language, 'p1Add') }))));
  }
  return box;
}

function fitMapView(app) {
  const map = ensureMap(app);
  if (!map.host) return;
  // A stage too small to fit leaves the view as it is.
  try { fitMap(map); } catch (error) { if (!(error instanceof RangeError)) throw error; }
}

// An agent's Details tab, in separate sections: how it runs, the agent itself, its session, its tasks and what waits.
// Only asks and tasks in review stay in the conversation; every other task is listed here.
// The folders of an agent in its Details (board 5-3 to 5-5): add one with the desktop's picker, take one off, and Ask first. The routes are
// R7 (`PATCH /units/:unitId/folders`, one folder at least) and the grant of Work automatically, as the Runs in picker uses them.
function agentFoldersPanel(app, agent) {
  const folders = Array.isArray(agent.folders) ? agent.folders.filter(item => typeof item === 'string' && item) : [];
  const session = sessionForUnit(app, agent.id), live = Array.isArray(session?.folders) ? session.folders : null;
  const cluster = unitCluster(app, agent), askFirst = Boolean(automaticGrant(app.startPermissions, agent));
  const change = next => settle(app, `folders:${agent.id}`, startText(app.language, 'detailsFolders'), async () => {
    const current = unitById(app, agent.id) ?? agent;
    const result = await startSessionFolders(app.api, current, { machine: current.machine ?? startMachine(app), folders: next });
    if (result?.data) app.store.indexes.units.set(agent.id, result.data);
    await reloadList(app.unitList);
    if (!app.disposed) renderShell(app);
  });
  return renderAgentFolders(app.root.ownerDocument, {
    language: app.language, folders, note: foldersNote(app.language, live ? folders.filter(path => !live.includes(path)) : []),
    askFirst, role: roleLabel(app.language, agent.role, agent.roleName), provider: clientLabel(agent.runsIn?.client, app.language), project: cluster ? displayName(cluster.title) : '',
  }, {
    onAdd: async () => {
      const pick = sessionHost(app).pickFolder;
      if (!pick) return;
      let picked = null;
      try { picked = await pick(); } catch { return; }
      if (typeof picked === 'string' && picked && !folders.includes(picked)) change([...folders, picked]);
    },
    // The service keeps at least one folder, so the last one is not offered for removal.
    onRemove: path => { if (folders.length > 1) change(folders.filter(item => item !== path)); },
    onAskFirst: wanted => settle(app, `ask-first:${agent.id}`, startText(app.language, 'detailsAskFirst'), async () => {
      await setAutomaticWork(app, agent, wanted);
      await loadStartReports(app); if (!app.disposed) renderShell(app);
    }),
  });
}

function agentDetails(app, t, agent, review, panel) {
  const document = app.root.ownerDocument;
  const tabId = panel.querySelector?.('[data-action="session-details"]')?.getAttribute?.('id');
  const root = element(document, 'section', { class: 'agent-details', 'data-agent-details': agent.id, role: 'tabpanel', ...(tabId ? { 'aria-labelledby': tabId } : {}) });
  const section = (key, ...parts) => {
    const shown = parts.filter(Boolean);
    if (!shown.length) return;
    root.append(element(document, 'section', { class: 'details-section', 'data-details-section': key },
      element(document, 'h3', { class: 'details-section-title', text: startText(app.language, key) }), ...shown));
  };
  root.append(agentFoldersPanel(app, agent));
  section('detailsRun', actionControls(app, t, agent));
  const facts = review.querySelector('[data-unit-facts]');
  facts?.remove();
  if (facts) facts.className += ' agent-facts';
  // The card's own lines repeat the facts; only what the facts do not say is kept.
  const shownLabels = new Set([...(facts?.children ?? [])].map(line => String(line.textContent).split(':')[0]));
  const extra = [...(review.querySelector('.unit-metadata')?.querySelectorAll?.('p') ?? [])]
    .filter(line => !shownLabels.has(String(line.textContent).split(':')[0]) && !String(line.textContent).endsWith(`: ${t('unknown')}`));
  for (const line of extra) line.remove();
  const more = extra.length ? element(document, 'div', { class: 'unit-facts agent-extra' }, ...extra) : null;
  // Each fact reads as a muted label and its value; the text stays "Label: value".
  for (const line of [...(facts?.children ?? []), ...extra]) {
    const textValue = String(line.textContent ?? ''), cut = textValue.indexOf(': ');
    if (cut < 0 || line.children?.length) continue;
    line.className = `${line.className ?? ''} fact`.trim();
    line.replaceChildren(element(document, 'span', { class: 'fact-label', text: textValue.slice(0, cut + 2) }), element(document, 'span', { class: 'fact-value', text: textValue.slice(cut + 2) }));
  }
  section('detailsAgent', facts, more);
  const inspector = review.querySelector('.inspector-details');
  const waiting = inspector?.querySelector('.waiting-list');
  waiting?.remove();
  const sessionParts = inspector ? [...inspector.children].filter(part => !part.matches?.('summary')) : [];
  for (const part of sessionParts) part.remove();
  const sessionShown = sessionParts.filter(part => part.children?.length || part.textContent);
  if (sessionShown.length) {
    const state = agentMachine(app, agent)?.answers === false ? startText(app.language, 'sessionUnavailable') : agent.sessionIds?.length ? startText(app.language, 'sessionRunning') : t('finalNotStarted');
    root.append(trackDisclosure(app, element(document, 'details', { class: 'details-section session-disclosure', 'data-details-section': 'detailsSession' },
      element(document, 'summary', {}, icon(document, 'chevronRight'),
        element(document, 'span', { class: 'session-disclosure-title', text: startText(app.language, 'sessionOn', { machine: agent.machine || t('unknown') }) }),
        element(document, 'span', { class: 'session-disclosure-state', text: state })), ...sessionShown), `agent-session:${agent.id}`));
  }
  const cards = review.querySelector('[data-action-cards]');
  cards?.remove();
  const later = [];
  if (cards) {
    for (const card of [...cards.children]) {
      const id = card.getAttribute?.('data-task') ?? card.getAttribute?.('data-task-detail');
      if (!id) continue;
      const status = card.getAttribute?.('data-task-status') ?? cards.querySelector?.(`[data-task='${id}']`)?.getAttribute?.('data-task-status')
        ?? later.find(item => item.getAttribute?.('data-task') === id)?.getAttribute?.('data-task-status');
      if (status !== 'review') { card.remove(); later.push(card); }
    }
    const scroll = panel.querySelector('.transcript') ?? panel.querySelector('[data-session-work]') ?? panel.querySelector('[data-unit-work]');
    const field = panel.querySelector('.field');
    if (cards.children.length) {
      if (scroll) scroll.append(cards);
      else if (!(field && placeBefore(field, cards))) panel.append(cards);
    }
  }
  // A task that waits for nothing is one line; its card, with what can be done and why not, opens under it.
  const rows = [];
  for (const card of later) {
    const id = card.getAttribute?.('data-task');
    if (id) rows.push(element(document, 'details', { class: 'task-row', 'data-task-row': id },
      element(document, 'summary', { text: String(card.children?.[0]?.textContent ?? id).trim() }), card));
    else {
      const row = rows.at(-1);
      if (!row) continue;
      row.append(card);
      // A task with no title is named by the start of its request.
      const summary = row.querySelector('summary'), request = String(card.querySelector?.('h3')?.textContent || card.querySelector?.('p')?.textContent || '').trim();
      if (summary && request && !/\s/.test(summary.textContent.trim())) summary.textContent = `${summary.textContent.trim()} · ${request.length > 64 ? `${request.slice(0, 63)}…` : request}`;
    }
  }
  section('detailsTasks', rows.length ? element(document, 'div', { class: 'later-cards', 'data-later-cards': 'true' }, ...rows) : null);
  section('detailsWaiting', waiting);
  return root;
}

function unitCluster(app, unit) {
  const groups = [...app.store.indexes.groups.values()].filter(group => !group.deleted);
  return groups.find(group => group.id === unit.clusterId) ?? groups.find(group => group.members?.includes(unit.id)) ?? null;
}

function openUnitFromMenu(app, unit) {
  activateUnit(app, unit, 'double');
  if (app.layout !== 'phone') app.pendingChat = { unitId: unit.id, create: true };
  loadInspector(app, unit.id);
  if (app.layout === 'phone') takePendingChat(app);
  renderShell(app);
}

// Selects the agent and opens the Details part of its inspector.
function showUnitDetails(app, unit) {
  app.store.selected.unitId = unit.id;
  app.store.selected.groupId = null;
  if (app.mapState) { app.mapState.selectedGroupId = null; app.mapState.selection = new Set([unit.id]); }
  loadInspector(app, unit.id);
  // Details is the agent's third tab.
  const tabs = sessionViewFor(app, sessionForUnit(app, unit.id)) ?? unitConversation(app, unit.id);
  tabs.tab = 'details';
  renderShell(app);
}

function hierarchyMenu(app, event) {
  const node = event.target?.closest?.('[data-row]'), row = node && app.activeRows?.find(item => item.id === node.getAttribute('data-id'));
  const target = row?.unit ? { kind: 'unit', id: row.unit.id } : row && (row.kind === 'cluster' || row.kind === 'worktree') ? { kind: 'cluster', id: row.groupId } : null;
  if (!target || app.tab !== 'hierarchy') return;
  event.preventDefault?.();
  const box = node.getBoundingClientRect?.(), keyboard = event.type === 'keydown' || (!event.clientX && !event.clientY);
  openItemMenu(app, { ...target, source: 'hierarchy', pointer: !keyboard, x: keyboard && box ? box.left + 24 : event.clientX, y: keyboard && box ? box.bottom - 4 : event.clientY });
}

// The members of a cluster are changed through its group route; the cluster route takes no members.
async function setClusterMembers(app, cluster, members) {
  const operation = createOperation({ method: 'PATCH', path: '/groups/:groupId', params: { groupId: cluster.id }, body: { members, expectedRevision: cluster.revision } });
  return request(app.api, 'PATCH', operation.path, { operation });
}

// The card of a team the Overseer made (6-09a): the group it names, drawn from the app's own records, so what it shows is what the group is now.
function teamCardFor(app, team) {
  const group = app.store.indexes.groups.get(team.id);
  if (!group || group.deleted) return null;
  const document = app.root.ownerDocument;
  return renderTeamCard(document, { language: app.language, group, units: roomUnits(app), iconFor: unit => icon(document, hierarchyIcon(unit)),
    onOpen: unit => selectConversation(app, { kind: 'unit', id: unit.id, unit }) });
}

// "Use Codex": what the person would type to the Overseer, sent in their name (6-09b).
function useClientInstead(app, thread, offer) {
  const body = roomText(app.language, 'useClientAsk', { client: clientLabel(offer.client, app.language), missing: clientLabel(offer.missing, app.language) });
  const key = `chat:${thread.chat.id}`;
  postMessage(app.api, thread, { body }).then(() => { if (!app.disposed) renderShell(app); }).catch(error => noteAction(app, error, key));
  renderShell(app);
}

// The lead of a group is set through its group route (7-3d); the group keeps its members and nobody's own lead changes (D9).
async function setClusterLeader(app, cluster, leaderId) {
  const operation = createOperation({ method: 'PATCH', path: '/groups/:groupId', params: { groupId: cluster.id }, body: { leaderId, expectedRevision: cluster.revision } });
  return request(app.api, 'PATCH', operation.path, { operation });
}

async function changeRoomLead(app, group, unit) {
  try {
    await setClusterLeader(app, app.store.indexes.groups.get(group.id) ?? group, unit.id);
    await refreshGroups(app);
  } catch (error) { noteAction(app, error); }
  renderShell(app);
}

// The × of a member row takes the agent out of the group chat, not out of ONEM1ND, and says so with an Undo that puts it back
// with the lead it had (7-3d, 7-4d).
async function removeRoomMember(app, group, unit) {
  const current = app.store.indexes.groups.get(group.id) ?? group;
  const before = { members: [...current.members], leaderId: current.leaderId ?? null };
  try {
    await setClusterMembers(app, current, before.members.filter(id => id !== unit.id));
    await refreshGroups(app);
    await refreshAfterMembership(app);
  } catch (error) { noteAction(app, error); renderShell(app); return; }
  showMapToast(app, roomText(app.language, 'memberLeft', { name: unitDisplayName(unit) }), async () => {
    const now = app.store.indexes.groups.get(group.id) ?? current;
    await setClusterMembers(app, now, before.members);
    await refreshGroups(app);
    const restored = app.store.indexes.groups.get(group.id) ?? now;
    if (before.leaderId && restored.leaderId !== before.leaderId) await setClusterLeader(app, restored, before.leaderId);
    await refreshGroups(app);
    await refreshAfterMembership(app);
  });
  renderShell(app);
}

async function refreshAfterMembership(app) {
  await loadStartReports(app);
  if (app.unitList) await reloadList(app.unitList);
}

function renameCluster(app, cluster) {
  openChoiceForm(app, 'cluster-rename', startText(app.language, 'renameCluster'), form => {
    appendInput(form.ownerDocument, form, 'title', startText(app.language, 'name'), cluster.title);
  }, async form => {
    const title = fieldValue(form, 'title').trim();
    if (!title || title === cluster.title) return true;
    const current = app.store.indexes.groups.get(cluster.id) ?? cluster;
    const operation = createOperation({ method: 'PATCH', path: '/clusters/:clusterId', params: { clusterId: cluster.id }, body: { title, machine: startMachine(app), expectedRevision: current.revision } });
    await request(app.api, 'PATCH', operation.path, { operation });
    await loadStartReports(app);
    return true;
  }, 'rename-cluster');
}

function openMoveAgent(app, unit) {
  openMoveAgents(app, [unit]);
}

// One destination for every agent, and one background job to move them. A cluster that already holds all of them is not offered.
function openMoveAgents(app, units) {
  const homes = units.map(unit => unitCluster(app, unit)?.id ?? null), shared = new Set(homes).size === 1 ? homes[0] : null;
  const choices = [...app.store.indexes.groups.values()].filter(group => !group.deleted && group.id !== shared);
  const ids = units.map(unit => unit.id), one = units.length === 1, name = unitDisplayName(units[0]);
  openChoiceForm(app, 'move-agent', one ? startText(app.language, 'moveTitle', { name }) : text(app.language, 'moveManyTitle', { count: ids.length }), form => {
    appendSelect(form.ownerDocument, form, 'clusterId', startText(app.language, 'moveTo'), choices.map(group => ({ value: group.id, label: displayName(group.title) })), choices[0]?.id ?? '');
  }, async form => {
    const target = app.store.indexes.groups.get(fieldValue(form, 'clusterId'));
    if (!target) return false;
    moveAgentsTo(app, units, target);
    return true;
  }, 'move-agent');
}

// One destination for every agent, and one background job to move them (in Activity). The cluster that already holds them is not offered.
function moveAgentsTo(app, units, target) {
  const homes = units.map(unit => unitCluster(app, unit)?.id ?? null);
  const ids = units.map(unit => unit.id), one = units.length === 1, name = unitDisplayName(units[0]);
  const cluster = displayName(target.title);
  app.queue.add({ label: one ? text(app.language, 'jobMove', { name, cluster }) : text(app.language, 'jobMoveMany', { count: ids.length, cluster }), kind: 'move',
    run: async () => {
      const into = app.store.indexes.groups.get(target.id) ?? target, arriving = ids.filter(id => !into.members.includes(id));
      if (arriving.length) await setClusterMembers(app, into, [...into.members, ...arriving]);
      await loadStartReports(app);
      // Each cluster the agents leave is written once, with all of the agents that were in it.
      const leaving = new Map();
      homes.forEach((home, index) => { if (home && home !== target.id) leaving.set(home, [...(leaving.get(home) ?? []), ids[index]]); });
      for (const [home, gone] of leaving) {
        const old = app.store.indexes.groups.get(home);
        if (old?.members.some(id => gone.includes(id))) await setClusterMembers(app, old, old.members.filter(id => !gone.includes(id)));
      }
    },
    onDone: () => refreshAfterMembership(app) });
}

// The projects an agent can move to, as a menu beside its card's menu (board 6-05b).
function openMoveMenu(app, units, at) {
  const homes = new Set(units.map(unit => unitCluster(app, unit)?.id ?? null)), shared = homes.size === 1 ? [...homes][0] : null;
  const choices = [...app.store.indexes.groups.values()].filter(group => !group.deleted && group.id !== shared);
  if (!choices.length) return;
  openFinalMenu(app, { x: at.x, y: at.y, label: startText(app.language, 'moveTo'), items: choices.map(group => ({ id: `move-to-${group.id}`, label: displayName(group.title), glyph: 'folder', run: () => moveAgentsTo(app, units, group) })) });
}

// The one way the app opens a menu, so every menu has the canvas menu's look (board 6-02a): the board's marks (an item that names a
// `path` has it drawn in place of its glyph, `more` adds the arrow of a submenu), 4 px in and between the entries, entries 36 px high
// (final-map.css, `data-canvas-menu`), and no entry filled. Opened with the pointer (`spec.pointer`, else the last input the window
// saw), the menu holds the focus itself, so no entry shows the focus fill until the keyboard moves into it.
function openFinalMenu(app, spec) {
  const document = app.root.ownerDocument;
  // A conversation menu left beside its Move list (openConversationMove) goes when another menu opens.
  for (const stale of [...(document.querySelectorAll?.('[data-menu-parent]') ?? [])]) stale.remove();
  const pointer = spec.pointer ?? app.inputMode === 'pointer';
  const opened = openContextMenu(document, { ...spec, pointer, items: spec.items.map(item => ({ ...item, primary: false, glyph: item.glyph ?? (item.path ? 'close' : undefined) })) });
  opened?.menu?.setAttribute?.('data-canvas-menu', 'true');
  for (const item of spec.items) {
    const entry = opened?.menu?.querySelector?.(`[data-action="context-${item.id}"]`);
    if (item.path) entry?.querySelector?.('path')?.setAttribute('d', item.path);
    if (item.more && entry) entry.append(pathIcon(document, MENU_PATHS.right));
    // A check at the end of an entry marks the one that is current (board 4-11c).
    if (item.check && entry) { entry.setAttribute('aria-checked', 'true'); entry.append(pathIcon(document, MENU_PATHS.check)); }
  }
  return opened;
}

// The project's name edited where it stands (board 6-03b). The Map draws the head; this puts an input over the name after each drawing.
function beginProjectEdit(app, cluster) {
  if (app.layout === 'phone') return;
  if (app.mode === 'map' && app.root.querySelector?.(`[data-project-title="${cluster.id}"]`)) { app.projectEdit = { id: cluster.id, value: String(cluster.title ?? '') }; renderShell(app); return; }
  renameCluster(app, cluster);
}

function placeProjectEdit(app) {
  const edit = app.projectEdit;
  if (!edit) return;
  const title = app.root.querySelector?.(`[data-project-title="${edit.id}"]`), head = title?.parent ?? title?.parentNode;
  if (!title || !head) { app.projectEdit = null; return; }
  if (head.querySelector?.('[data-project-rename]')) return;
  const document = app.root.ownerDocument;
  const input = element(document, 'input', { type: 'text', class: 'canvas-project-input', 'data-project-rename': edit.id, 'aria-label': text(app.language, 'p1ProjectRename'), autocomplete: 'off' });
  input.value = edit.value;
  input.addEventListener('input', () => { edit.value = input.value; });
  input.addEventListener('keydown', event => {
    event.stopPropagation?.();
    if (event.key === 'Enter') { event.preventDefault?.(); commitProjectEdit(app, edit.id); }
    else if (event.key === 'Escape') { event.preventDefault?.(); app.projectEdit = null; renderShell(app); }
  });
  input.addEventListener('blur', () => commitProjectEdit(app, edit.id));
  title.style.display = 'none';
  head.insertBefore(input, title);
  input.focus?.(); input.select?.();
}

async function commitProjectEdit(app, id) {
  const edit = app.projectEdit;
  if (!edit || edit.id !== id) return;
  app.projectEdit = null;
  const cluster = app.store.indexes.groups.get(id), title = String(edit.value ?? '').trim();
  if (cluster && title && title !== cluster.title) {
    try {
      const operation = createOperation({ method: 'PATCH', path: '/clusters/:clusterId', params: { clusterId: id }, body: { title, machine: startMachine(app), expectedRevision: cluster.revision } });
      await request(app.api, 'PATCH', operation.path, { operation });
      await loadStartReports(app);
    } catch (error) { noteAction(app, error); }
  }
  if (!app.disposed) renderShell(app);
}

// The agent stays, with its chat; it only leaves the cluster, so the Map stops drawing it until it is moved to one.
function detachAgent(app, unit, cluster) {
  const t = (key, values) => startText(app.language, key, values), name = unitDisplayName(unit);
  const dialog = showDialog(app.root.ownerDocument, {
    title: t('detachTitle', { name, cluster: displayName(cluster.title) }), body: t('detachBody'), confirm: t('detachConfirm'), cancel: text(app.language, 'cancel'), retry: text(app.language, 'retry'),
    // The dialog closes at once; the change runs in the background, in Activity.
    onConfirm: () => { takeOutAgent(app, unit, cluster); },
  });
  dialog.setAttribute('data-form', 'detach-agent');
}

// The agent leaves its project and keeps its chat, in the background, in Activity; the toast offers Undo. "No project" in the Move list
// (board 4-11c) asks nothing first: the move list is the question, and Undo is the way back.
function takeOutAgent(app, unit, cluster) {
  const t = (key, values) => startText(app.language, key, values), name = unitDisplayName(unit);
  return app.queue.add({ label: text(app.language, 'jobDetach', { name, cluster: displayName(cluster.title) }), kind: 'detach',
    run: async () => {
      const fresh = app.store.indexes.groups.get(cluster.id) ?? cluster;
      await setClusterMembers(app, fresh, fresh.members.filter(id => id !== unit.id));
    },
    onDone: async () => {
      await refreshAfterMembership(app);
      showMapToast(app, t('detached', { name, cluster: displayName(cluster.title) }), async () => {
        const current = app.store.indexes.groups.get(cluster.id);
        if (current && !current.members.includes(unit.id)) await setClusterMembers(app, current, [...current.members, unit.id]);
        await refreshAfterMembership(app);
      });
    } });
}

// A question the canvas asks before it changes something that is not undone by dragging: resolved with the answer.
// The one modal of the notices base: only what cannot be undone asks first (B21c, board frame 13.9).
function confirmModal(document, spec) {
  return confirmIrreversible(document, showDialog, { ...spec, irreversible: true });
}

function confirmCanvas(app, { title, body, confirm }) {
  return new Promise(resolve => {
    const dialog = showDialog(app.root.ownerDocument, { title, body, confirm, cancel: text(app.language, 'cancel'), onConfirm: () => resolve(true) });
    dialog.addEventListener('close', () => resolve(false));
  });
}

// What an agent's card menu keeps from the old Map menu: its name, its details and its session.
function canvasUnitItems(app, card) {
  const unit = unitById(app, card.id);
  if (!unit || unit.role === 'master' || unit.removed) return [];
  const caps = app.store.capabilities ?? [], t = (key, values) => startText(app.language, key, values), items = [];
  // The board's card menu (6-05a): Open (the canvas's own), Stop, Rename, Details, Move, Take out, Delete (the canvas's own).
  if (unit.sessionIds?.length) { if (caps.includes('session.stop')) items.push({ id: 'stop', label: text(app.language, 'p1Stop'), path: MENU_PATHS.stop, run: () => confirmStop(app, unit.sessionIds[0], unit) }); }
  else if (caps.includes('session.start')) items.push({ id: 'start', label: text(app.language, 'startSession'), run: () => openSessionForm(app, unit) });
  if (caps.includes('unit.create') && unit.revision) items.push({ id: 'rename', label: t('menuRename'), path: MENU_PATHS.edit, run: () => beginAlias(app, unit.id) });
  items.push({ id: 'details', label: text(app.language, 'p1Details'), path: MENU_PATHS.info, run: () => showUnitDetails(app, unit) });
  const home = unitCluster(app, unit);
  if (caps.includes('chat.manage') && [...app.store.indexes.groups.values()].some(group => !group.deleted && group.id !== home?.id)) {
    items.push({ id: 'move', label: t('menuMove'), path: MENU_PATHS.move, more: true, run: () => {
      const box = app.root.querySelector?.(`[data-card-ref="${card.ref}"]`)?.getBoundingClientRect?.();
      openMoveMenu(app, [unit], { x: box ? box.right + 8 : 0, y: box ? box.top + 40 : 0 });
    } });
  }
  if (caps.includes('chat.manage') && home) items.push({ id: 'take-out', label: t('menuRemove'), path: MENU_PATHS.stop, run: () => detachAgent(app, unit, home) });
  return items;}

// Deleting a board removes the document, its comments and its attachments; it asks first and offers Undo, as an agent does.
function confirmDeleteBoard(app, card) {
  const name = card.title || card.resourceId;
  const dialog = confirmModal(app.root.ownerDocument, { title: `${text(app.language, 'delete')}: ${name}`, body: text(app.language, 'canvasDeleteBoardBody'),
    confirm: text(app.language, 'delete'), cancel: text(app.language, 'cancel'),
    onConfirm: async () => {
      const detail = (await request(app.api, 'GET', '/editors/:resourceId', { params: { resourceId: card.resourceId } })).data;
      const result = await deleteBoard(app.api, card.resourceId, detail);
      if (result.data?.changeId) showMapToast(app, name, () => enqueueUndo(app, name, [result.data.changeId], null));
      await loadResource(app.store, app.api, '/canvas', 'canvas').catch(() => {});
      renderShell(app);
    } });
  dialog.setAttribute('data-delete-board', card.resourceId);
}

function ensureMap(app) {
  const units = app.unitList?.catalog?.length ? app.unitList.catalog : [...(app.store.indexes.units?.values?.() ?? [])];
  const saved = app.store.layout ?? { layout: { nodes: {}, groups: {} }, revision: null };
  const groups = [...app.store.indexes.groups.values()];
  if (!app.mapState) app.mapState = createMap({ units, groups, saved, api: app.api, store: app.store });
  else {
    app.mapState.units = units;
    adoptInitialLayout(app.mapState, saved);
  }
  app.mapState.api = app.api;
  app.mapState.store = app.store;
  app.mapState.groups = groups;
  const clusterKey = groups.filter(group => !group.deleted).map(group => group.id).sort().join('\0');
  if (app.mapState.clusterKey !== clusterKey) {
    app.mapState.clusterKey = clusterKey;
    app.mapState.fitted = false;
  }
  settlePositions(app.mapState);
  app.mapState.selectedGroupId = app.store.selected.groupId;
  // The Map marks the rows picked in the Hierarchy, by the Hierarchy's own set, so every drawing shows the pick as it is.
  app.mapState.picked = app.hierarchySelection ??= new Set();
  app.mapState.persist = Boolean(app.store.capabilities?.includes("layout.write"));
  // Choosing something on the Map ends a pick made in the Hierarchy.
  app.mapState.onSelect = (id) => {
    app.hierarchySelection?.clear();
    app.waitingOpen = false;
    const unit = unitById(app, id);
    if (unit && app.mapState.selection.size === 1) return selectConversation(app, { unit });
    if (!app.disposed) renderShell(app);
  };
  app.mapState.onSelection = (ids) => {
    app.hierarchySelection?.clear();
    app.waitingOpen = false;
    const unit = ids.length === 1 ? unitById(app, ids[0]) : null;
    if (unit) return selectConversation(app, { unit });
    renderShell(app);
  };
  app.mapState.layerAbove = () => Boolean(app.queuePanelOpen);
  app.mapState.onContextMenu = (target) => openItemMenu(app, { ...target, source: 'map' });
  app.mapState.onPersonalGroup = (id) => { app.hierarchySelection?.clear(); const group = app.store.indexes.groups.get(id); if (group && !group.deleted) openProject(app, group); else selectGroup(app, id); };
  app.mapState.onOpenCluster = (id) => openCluster(app, id);
  app.mapState.onRename = (id) => beginAlias(app, id);
  app.mapState.onConnect = (pending) => confirmConnection(app, pending.source, [pending.target]);
  app.mapState.onConnectDrop = (drop) => openReportMenu(app, drop);
  app.mapState.onDelete = ({ units, cluster }) => {
    if (units.length > 1) return confirmDeleteMany(app, units, []);
    const unit = units[0] ? unitById(app, units[0]) : null;
    if (unit && unit.role !== 'master') return removeSelectedUnit(app, unit);
    const group = cluster ? app.store.indexes.groups.get(cluster) : null;
    if (group && !group.deleted) removeStartCluster(app, group);
  };
  app.mapState.onGroupConnect = (pending, point) => chooseSelectionLead(app, null, point);
  // Open and Message from a card's tools show the conversation and leave the canvas selection, the draft and the scroll as they are.
  app.mapState.onOpen = (id) => {
    const unit = unitById(app, id);
    if (!unit) return;
    app.keepMapSelection = new Set(app.mapState.selection);
    try { selectConversation(app, { unit }); } finally { app.keepMapSelection = null; }
  };
  app.mapState.onMessage = (id) => {
    app.mapState.onOpen(id);
    const view = app.root.ownerDocument.defaultView;
    let tries = 0;
    const focus = () => { const field = app.root.querySelector?.('[data-composer]'); if (field) field.focus?.(); else if ((tries += 1) < 20 && !app.disposed) view?.setTimeout(focus, 50); };
    view?.setTimeout(focus, 0);
  };
  app.mapState.onNewConversation = ({ position }) => openNewConversation(app, { position });
  // Move in the bar of a pick, Add agent of a project, and the project's name edited where it stands (board 6-03b, 6-04, 7-2c).
  app.mapState.onMoveAgents = (ids) => { const units = ids.map(id => unitById(app, id)).filter(unit => unit && unit.role !== 'master' && !unit.removed); if (units.length) openMoveAgents(app, units); };
  app.mapState.onAddAgent = (id) => { const group = app.store.indexes.groups.get(id); if (group && !group.deleted) openAddAgent(app, group); };
  app.mapState.openMenu = (spec) => openContextMenu(app.root.ownerDocument, spec);
  app.mapState.confirm = (spec) => confirmCanvas(app, spec);
  app.mapState.extraCardItems = (card) => canvasUnitItems(app, card);
  app.mapState.extraCanvasItems = () => {
    const caps = app.store.capabilities ?? [], items = [];
    if (caps.includes('unit.create') && !overseerExists(app)) items.push({ id: 'create-overseer', glyph: 'crown', accessibleLabel: startText(app.language, 'createOverseer'), label: startText(app.language, 'menuOverseer'), run: () => createOverseer(app) });
    // The menu item disappears when it runs; the canvas becomes the control a dialog returns focus to.
    if (caps.includes('chat.manage')) items.push({ id: 'new-cluster', glyph: 'plus', accessibleLabel: startText(app.language, 'menuNewClusterFull'), label: startText(app.language, 'menuNewCluster'), run: () => { app.root.querySelector?.("[data-action='canvas']")?.focus?.(); return openStartCluster(app); } });
    return items;
  };
  app.mapState.onDeleteResource = ({ kind, card }) => { if (kind === 'board') confirmDeleteBoard(app, card); };
  app.mapState.onGroupMessage = (ids) => {
    settle(app, "group-chat", text(app.language, "loadingConversation"), async (record) => {
      const result = await openGroupChat(app.api, ids, undefined, record.operation);
      app.mapState.selection.clear();
      app.store.selected.unitId = null;
      app.store.selected.groupId = null;
      app.store.selected.chatId = result.data.id;
      await showChat(app, result.data);
      // The group opens with its name ready to type over (board 7-2d): Enter keeps it, Escape leaves the name as it is.
      app.groupNameEdit = { chatId: result.data.id, value: displayName(result.data.title) || '' };
      if (!app.disposed) renderShell(app);
    });
  };
  return app.mapState;
}

// While the Map shows the whole graph it follows its stage: when the stage changes size the graph is fitted again, so it stays centred.
function watchMapSize(app, host) {
  if (app.mapWatch?.host === host) return;
  stopWatchingMap(app);
  const Observer = host.ownerDocument?.defaultView?.ResizeObserver;
  if (typeof Observer !== 'function') return;
  const sizeOf = () => { const { width, height } = host.getBoundingClientRect(); return { width, height }; };
  // Every drawing of the shell brings a new stage, so the size is kept across them: a stage that starts at another size than the one it replaces is a change too.
  app.mapSize ??= sizeOf();
  const observer = new Observer(() => {
    const now = sizeOf(), before = app.mapSize;
    // The observer also reports the size a stage starts with, and a redraw of the Map never changes the size of its stage.
    if (now.width === before.width && now.height === before.height) return;
    app.mapSize = now;
    const map = app.mapState;
    if (app.disposed || !map?.autoFit || now.width <= 96 || now.height <= 96) return;
    fitMap(map, host.getBoundingClientRect());
  });
  observer.observe(host);
  app.mapWatch = { host, observer };
}

function stopWatchingMap(app) {
  app.mapWatch?.observer.disconnect();
  app.mapWatch = null;
}

function finishMap(app) {
  const host = app.root.querySelector?.(".map");
  if (!host || !app.mapState) { stopWatchingMap(app); return; }
  watchMapSize(app, host);
  const rect = host.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 760, height: 700 };
  if (!app.mapState.fitted && rect.width > 96 && rect.height > 96) { app.mapState.view = fitMap(app.mapState, rect); app.mapState.fitted = true; }
  if (app.pendingClusterFlight) { flyToCluster(app.mapState, app.pendingClusterFlight, rect); app.pendingClusterFlight = null; }
  app.mapState.onPersist = () => {
    if (!app.disposed) renderShell(app);
  };
  app.mapState.onRetryLayout = () => retrySavedLayout(app.mapState);
  if (app.pendingCenter) {
    centerUnit(app.mapState, app.pendingCenter, rect);
    app.pendingCenter = null;
  }
  app.mapState.labels = {
    messageGroup: text(app.language, "messageGroup"),
    connect: text(app.language, "connect"),
    statusWorking: text(app.language, "statusWorking"),
    statusWaiting: text(app.language, "statusWaiting"),
    statusIdle: text(app.language, "statusIdle"),
    statusOut: text(app.language, "statusOut"),
    statusQuota: text(app.language, "statusQuota"),
    statusUnknown: text(app.language, "statusUnknown"),
    savingLayout: text(app.language, "savingLayout"),
    layoutError: text(app.language, "layoutError"),
    retry: text(app.language, "retry"),
    fit: text(app.language, 'finalFit'),
    zoomIn: text(app.language, 'finalZoomIn'), zoomOut: text(app.language, 'finalZoomOut'),
    zoom: text(app.language, 'finalZoom'), zoomReset: text(app.language, 'finalZoomReset'),
    help: text(app.language, 'mapControls'), expand: name => text(app.language, 'expandCluster', { name }),
    drag: startText(app.language, 'drag'), unread: count => startText(app.language, 'unread', { count }),
    roleName: node => unitRoleName(node, app.language),
    inside: (name, count) => startText(app.language, 'inside', { name, count }),
  };
  renderMap(app.root.ownerDocument, host, app.mapState, app.mapState.labels);
  if (['queued', 'starting'].includes(app.sessionRequest?.state)) {
    const node = host.querySelector(`[data-unit-id="${app.sessionRequest.unitId}"]`);
    node?.append(element(app.root.ownerDocument, 'span', { class: 'spinner', 'data-starting-ring': app.sessionRequest.requestId, 'aria-hidden': 'true', style: 'position:absolute;left:50%;top:50%;width:60px;height:60px;margin-left:-30px;margin-top:-30px;pointer-events:none' }));
  }
  takePendingChat(app);
  const view = app.root.ownerDocument.defaultView;
  if (!host.clientWidth && view?.requestAnimationFrame && !app.mapFramed) {
    app.mapFramed = true;
    view.requestAnimationFrame(() => {
      app.mapFramed = false;
      if (!app.disposed && host.isConnected) finishMap(app);
    });
  }
}

function finishList(app) {
  const host = app.root.querySelector?.("[data-collection]");
  if (!host || !app.activeList) return;
  renderWindow(app.root.ownerDocument, host, app.activeList, app.activeRows ?? [], app.activeHandlers ?? {});
  decorateHierarchy(app, host);
  if (app.layout === 'desktop' && app.tab === 'hierarchy') loadVisibleClusterGit(app, host);
  const view = app.root.ownerDocument.defaultView;
  if (!host.clientHeight && view?.requestAnimationFrame) {
    view.requestAnimationFrame(() => {
      if (app.disposed || !host.isConnected) return;
      renderWindow(app.root.ownerDocument, host, app.activeList, app.activeRows ?? [], app.activeHandlers ?? {});
      decorateHierarchy(app, host);
    });
  }
  if (app.restoreSearch) app.root.querySelector?.(".search")?.focus?.();
}

function loadVisibleClusterGit(app, host) {
  app.clusterGit ??= new Map(); app.clusterGitPending ??= new Set();
  const visible = new Set([...host.querySelectorAll('[data-cluster-row]')].map(node => node.getAttribute('data-cluster-row')));
  const work = (app.activeRows ?? []).filter(row => row.kind === 'cluster' && row.group.link.kind === 'repository' && visible.has(row.groupId)
    && app.clusterGit.get(row.groupId)?.revision !== row.group.revision && !app.clusterGitPending.has(row.groupId));
  if (!work.length) return;
  for (const row of work) app.clusterGitPending.add(row.groupId);
  // Three repositories are read at a time, so the readings of a long list never crowd out what the person is doing.
  const queue = [...work];
  const reader = async () => {
    while (queue.length && !app.disposed) {
      const row = queue.shift();
      let git = null;
      try { git = (await startApi.getClusterGit(app.api, row.groupId, startMachine(app))).data; }
      catch { /* The row shows no branch until the next reading. */ }
      finally { app.clusterGit.set(row.groupId, { revision: row.group.revision, git }); app.clusterGitPending.delete(row.groupId); }
      if (!app.disposed) renderShell(app);
    }
  };
  Promise.allSettled([reader(), reader(), reader()]);
}

function collectionRows(app, t, list) {
  if (app.tab === "chats") {
    const sent = (chat) => Date.parse(chat.lastMessage?.timestamp || chat.lastMessage?.date || "") || 0;
    const pinned = list.items.filter((chat) => chat.pinned === true);
    const unpinned = list.items.filter((chat) => chat.pinned !== true);
    // The newest conversation comes first; the chats nobody has written in wait together under one folded line.
    const recent = unpinned.filter((chat) => chat.lastMessage).sort((left, right) => sent(right) - sent(left));
    const quiet = unpinned.filter((chat) => !chat.lastMessage);
    const rows = [];
    const heading = (labelKey) => rows.push({ id: `heading:${labelKey}`, kind: "heading", depth: 0, text: t(labelKey), pos: rows.length + 1, setsize: list.items.length });
    const chatRow = (chat) => {
      const last = chat.lastMessage;
      const body = previewLine(last);
      const preview = !last ? t("noMessagesTitle") : body ? `${messageSender(app, last)}: ${body}` : "";
      const when = formatRecent(app.language, last?.timestamp || last?.date || "", app.api.now());
      const unread = Number(chat.unread) > 0 ? formatNumber(app.language, chat.unread) : "";
      const title = displayName(chat.title) || chat.id;
      rows.push({ id: chat.id, kind: "chat", chat, depth: 0, title, preview, when, unread,
        text: [title, preview, unread ? t("unreadCount", { count: unread }) : when].filter(Boolean).join(", "), pos: rows.length + 1, setsize: list.items.length });
    };
    if (pinned.length) { heading("pinnedChats"); pinned.forEach(chatRow); }
    if (recent.length) { heading("recentChats"); recent.forEach(chatRow); }
    if (quiet.length) {
      heading("quietChats");
      const expanded = app.quietChatsOpen === true || Boolean(list.query);
      const names = quiet.slice(0, 3).map((chat) => displayName(chat.title) || chat.id).join(", ");
      const count = cardinal(app.language, "chatsCount", quiet.length);
      const preview = quiet.length > 3 ? t("chatsAndMore", { names }) : names;
      rows.push({ id: "group:quiet", kind: "quiet", depth: 0, expanded, count, preview, text: `${count}, ${preview}`, pos: rows.length + 1, setsize: list.items.length });
      if (expanded) quiet.forEach(chatRow);
    }
    return rows;
  }
  const currentUnits = [...new Map([...(list.catalog ?? []), ...app.store.indexes.units.values()].map(unit => [unit.id, unit])).values()];
  const source = unitsForTree(list.query ? list.items : currentUnits, currentUnits);
  const tree = buildHierarchy(app.store.audience === 'phone' ? source.filter(unit => unit.role !== 'master') : source, list.issues, [...app.store.indexes.groups.values()]);
  if (app.layout === 'desktop') for (const cluster of tree.clusters) {
    const link = app.startProjects?.clusterLinks?.find(item => item.clusterId === cluster.id);
    const offered = app.startProjects?.discoveryOffer?.groups.flatMap(group => group.repositories).find(repo => repo.worktrees.some(worktree => worktree.path && worktree.path === link?.localPath));
    cluster.worktrees = listedWorktrees(link?.localPath, offered?.worktrees ?? []);
  }
  collapseNewClusters(app.hierarchy, tree.clusters);
  // Until the units have arrived, a service that is missing from the list may just not be loaded yet.
  const rows = flattenVisibleHierarchy(tree, app.hierarchy, list.query, { loaded: Boolean(list.catalog?.length) || list.status === "ready" || list.status === "empty" });
  const labels = new Map();
  for (const row of rows) if (row.kind === "unit") labels.set(row.label, (labels.get(row.label) ?? 0) + 1);
  for (const row of rows) {
    if (row.kind === "unit") {
      const scope = row.unit.scope?.name;
      const name = labels.get(row.label) > 1 && scope ? `${row.label} · ${scope}` : row.label;
      const roleText = unitRoleName(row.unit, app.language);
      row.text = `${name}${roleText ? ` (${roleText})` : ''} ${t(statusKey(row.unit.status))}`;
    } else if (row.labelKey === 'clusters' || row.labelKey === 'more') row.text = startText(app.language, row.labelKey, { count: row.count });
    else if (row.labelKey === "showMore") row.text = t("showMore", { count: formatNumber(app.language, row.count) });
    else if (row.labelKey) row.text = t(row.labelKey);
    else row.text = row.label ?? "";
  }
  return rows;
}

function statusKey(status) {
  if (status === "out") return "statusOut";
  if (status === "quota") return "statusQuota";
  if (status === "waiting") return "statusWaiting";
  if (status === "working") return "statusWorking";
  if (status === "idle") return "statusIdle";
  return "statusUnknown";
}

// Settings shows one block at a time, the one of the chosen tab (board dv-kit.mjs:203-209). Content is a card in Advanced; Projects is gone,
// so its old address still opens Advanced.
function moveSettingsView(app, id) {
  const disclosure = id === "content" ? app.root.querySelector('[data-disclosure="settings-content"]') : null;
  const selected = id === "content" || id === "projects" ? "advanced" : id === "permissions" ? "agents" : id;
  if (disclosure) { disclosure.open = true; disclosure.setAttribute("open", ""); }
  const list = app.root.querySelector(".settings-scroll");
  const section = list?.querySelector(`[data-settings-section="${selected}"]`);
  if (!section) return;
  for (const block of list.querySelectorAll("[data-settings-section]")) {
    if (block === section) block.removeAttribute("hidden");
    else block.setAttribute("hidden", "");
  }
  for (const button of app.root.querySelectorAll("[data-settings-tab]")) {
    if (button.getAttribute("data-settings-tab") === selected) button.setAttribute("aria-current", "location");
    else button.removeAttribute("aria-current");
  }
  list.scrollTop = 0;
  if (disclosure) disclosure.scrollIntoView?.({ block: "start" });
}

function settingsSurface(app, document, t) {
  const state = settingsState(app);
  // Permissions is a page inside Agents (B21c): a saved or requested one opens that page, with Agents chosen above it.
  if (!state.loaded && !state.loading && !state.error) loadSettingsSections(app);
  const info = state.info ?? (state.machine === state.localMachine ? app.store.settings ?? {} : { service: { machine: state.machine, state: "unknown" } });
  if (!app.settingsSync && !app.settingsSyncLoading) {
    app.settingsSyncLoading = true;
    const ticket = app.settingsSyncTicket ?? 0;
    request(app.api, "GET", "/sync").then((result) => {
      if (app.disposed || ticket !== (app.settingsSyncTicket ?? 0)) return;
      app.settingsSync = applySyncSnapshot(app.settingsSync, result.data);
      app.settingsSyncLoading = false;
      if (app.mode === "settings") renderShell(app);
    }).catch(() => {
      app.settingsSyncLoading = false;
    });
  }
  const issues = (app.store.view?.issues ?? app.unitList?.issues ?? []).map((issue) => ({ code: issue.code, path: issue.path, message: issue.message }));
  const account = app.settingsAccount ??= createSettingsAccount({
    api: app.api, openUrl: url => document.defaultView?.open?.(url, "_blank", "noopener,noreferrer"),
    changed: () => { if (!app.disposed && app.mode === "settings") renderShell(app); },
    active: () => !app.disposed && app.mode === "settings" && app.layout !== "phone" && app.store.capabilities.includes("home.manage"),
    language: () => app.language,
  });
  account.resume();
  const panel = renderSettings(document, {
    canManageAccount: app.store.capabilities.includes("home.manage"),
    account: account.model, overseer: overseerUnit(app),
    tab: state.tab,
    machine: state.machine,
    localMachine: state.localMachine,
    machineMenu: state.machineMenu,
    machines: state.machines ?? app.store.view?.machines ?? [],
    readOnly: state.info?.readOnly ?? state.machine !== state.localMachine,
    reportedAt: info.reportedAt,
    loading: state.loading,
    error: state.error ? actionText(app.language, state.error.code) : null,
    locations: info.locations,
    agents: state.agents,
    accounts: state.accounts,
    permissions: state.permissions,
    pendingGrants: state.pendingGrants,
    projects: state.projects,
    content: state.content,
    contentDraft: state.contentDraft,
    contentDirty: state.contentDirty,
    contentConflict: state.contentConflict,
    settings: info.settings,
    revision: info.revision,
    service: info.service,
    issues,
    issuesOpen: state.issuesOpen === true,
    projectQuery: state.projectQuery ?? "",
    projectOrder: state.projectOrder ?? "ascending",
    limits: app.settingsSync?.limits,
    syncState: app.settingsSync?.state ?? info.service?.syncState ?? app.sync ?? "",
    pendingChanges: app.settingsSync?.pendingChanges,
    syncLabel: t(syncCopy(app.settingsSync?.state ?? (info.service?.syncState === "error" ? "error" : app.sync))),
    look: app.look,
    language: app.language,
    importedLooks: app.importedLooks ?? [],
    importing: app.importingLook === true,
    lookError: app.lookError ?? "",
    lookNotice: app.lookNotice ?? "",
    lookFile: app.lookFile ?? "",
    lookDuplicate: app.lookDuplicate ? app.lookDuplicate.name : "",
    canWrite: app.store.capabilities.includes("settings.write"),
    canRevoke: app.store.capabilities.includes("grant.revoke"),
    // Each agent of a standing permission, as its conversation names it (B21c).
    devices: devicesModel(app, info),
    unitInfo: id => {
      const unit = unitById(app, id);
      if (!unit) return { name: readableIdentity(id, text(app.language, "person")), sub: "" };
      const place = displayName(app.store.indexes.groups.get(unit.clusterId)?.title ?? (unit.scope?.kind === "project" ? unit.scope.name : ""));
      const client = unit.runsIn?.client ? clientLabel(unit.runsIn.client, app.language) : "";
      const sub = [client, place ? (app.language === "es" ? "trabaja en " + place : "works in " + place) : "", unit.machine && unit.machine !== app.store.view?.mind?.machine ? (app.language === "es" ? "en " : "on ") + unit.machine : ""].filter(Boolean).join(", ");
      return { name: unitDisplayName(unit), sub, icon: unit.role === "overseer" ? "crown" : "executor" };
    },
    now: Date.now(),
  }, t, {
    devices: devicesActions(app),
    onAccountAction: (action, value) => account.act(action, value),
    onOverseerAgent: () => { const unit = overseerUnit(app); if (unit) openUnitRunsIn(app, unit).catch(error => noteAction(app, error)); },
    onProviderSignIn: client => settingsMutation(app, "POST", "/settings/accounts/sign-in", { client }),
    onTab: tab => {
      const redraw = tab === "permissions" || state.tab === "permissions" || state.machineMenu || app.devicesUi?.menu || app.devicesUi?.addOpen;
      state.tab = tab;
      closePageMenus(app);
      if (redraw) { state.scrollTo = tab; renderShell(app); }
      else moveSettingsView(app, tab);
      if (tab === "permissions") app.root.querySelector('[data-action="settings-back-agents"]')?.focus();
    },
    onMachineMenu: (open) => {
      state.machineMenu = typeof open === "boolean" ? open : !state.machineMenu;
      renderShell(app);
      app.root.querySelector(state.machineMenu ? `[data-machine-choice="${state.machine}"]` : "[data-action='settings-machine']")?.focus();
    },
    onMachine: (machine) => {
      state.machine = machine; state.machineMenu = false;
      state.info = null; state.agents = null; state.permissions = null; state.projects = null;
      loadSettingsSections(app);
      renderShell(app);
      app.root.querySelector("[data-action='settings-machine']")?.focus();
    },
    onRetry: () => loadSettingsSections(app),
    onStartup: (startWithWindows) => settingsMutation(app, "PATCH", "/settings/service", { machine: state.machine, startWithWindows, expectedRevision: info.service?.revision ?? null }),
    onRestart: () => restartSelectedService(app, state.machine),
    onScan: () => settingsMutation(app, "POST", "/settings/agents/scan", { machine: state.machine }),
    onFind: (agent) => findSettingsAgent(app, agent),
    onReview: (agent, mode, target) => reviewSettingsAgent(app, agent, mode, target),
    onReviewAll: (agents) => reviewAllSettingsAgents(app, agents),
    onDisconnect: (agent) => disconnectSettingsAgent(app, agent),
    onAddAccount: (client, name) => addSettingsAccount(app, client, name),
    onRemoveAccount: (client, account) => removeSettingsAccount(app, client, account),
    onReviewAccount: (client, account) => reviewSettingsAgent(app, state.agents.items.find(item => item.id === client), state.agents.items.find(item => item.id === client).mode, 'cli', account),
    onRevokeGrant: (item) => revokeSettingsGrant(app, item),
    onRevokePermission: (item) => settingsMutation(app, "DELETE", `/settings/permissions/${encodeURIComponent(item.id)}`, { machine: state.machine, expectedRevision: state.permissions.revision }),
    onLinkFolder: () => openClusterLink(app, null, state.machine),
    onRemoveLink: link => removeStartLink(app, link, state.machine),
    onOpenEditor: link => openLinkEditor(app, link, state.machine),
    onCopyPath: link => copyLinkPath(app, link),
    onProjectView: ({ query, order }) => { state.projectQuery = query; state.projectOrder = order; },
    onIssuesOpen: open => { state.issuesOpen = open; },
    onAdd: () => openSharedAdd(app),
    onUpdateAddition: item => openSharedAdd(app, item),
    onRemoveAddition: item => confirmRemoveAddition(app, item),
    onContentItem: (field, id, included) => {
      contentSettingsDraft(state)[field].find(item => item.id === id).included = included;
      state.contentGeneration = (state.contentGeneration ?? 0) + 1;
      state.contentDirty = true; renderShell(app);
    },
    onPreference: (key, value, paint = true) => {
      contentSettingsDraft(state).preferences[key] = value; state.contentDirty = true;
      state.contentGeneration = (state.contentGeneration ?? 0) + 1;
      if (paint) renderShell(app);
      else { const save = app.root.querySelector("[data-action='settings-save-content']"); if (save) save.disabled = false; }
    },
    onSaveContent: () => saveSettingsContent(app),
    onReloadContent: () => {
      state.contentDraft = null; state.contentDirty = false; state.contentConflict = false;
      inputDrafts(app).fields.delete("settings|instructions");
      const key = "settings:PATCH:/settings/content";
      app.activity?.delete(key); clearMatchedError(app, key);
      renderShell(app);
      app.root.querySelector("[data-preference-instructions]")?.focus();
    },
    onLook: (look) => chooseSetting(app, { look }),
    onImportLook: () => importTheme(app),
    onRemoveLook: (look) => confirmRemoveLook(app, look),
    onReplaceLook: () => replaceDuplicateLook(app),
    onKeepLook: () => { app.lookDuplicate = null; renderShell(app); },
    onLanguage: (language) => chooseSetting(app, { language }),
  });
  for (const node of panel.querySelectorAll("[data-disclosure]")) trackDisclosure(app, node, node.getAttribute("data-disclosure"));
  return panel;
}

// ---- Folder and devices (B21e, board row 15): the list read from the service while its tab is open, its menus, Add a device, the
// pairing of a phone, taking over as host and putting a device out.
function devicesState(app) {
  return app.devicesUi ??= { data: null, loading: null, menu: null, addOpen: false, renaming: null, hint: false, timer: null };
}

function loadDevices(app) {
  const ui = devicesState(app);
  if (ui.loading || app.disposed) return ui.loading;
  ui.loading = request(app.api, "GET", "/devices").then(result => { ui.data = result.data; ui.error = null; })
    .catch(error => { ui.error = error; })
    .finally(() => { ui.loading = null; if (!app.disposed && app.mode === "settings" && !ui.renaming) renderShell(app); });
  return ui.loading;
}

function stopDevicePolling(ui) { clearInterval(ui.timer); ui.timer = null; }

async function devicesWrite(app, key, method, path, params, body, after) {
  const ui = devicesState(app);
  try {
    await settle(app, key, text(app.language, "working"), async () => {
      const operation = createOperation({ method, path, params, body });
      const result = await request(app.api, method, path, { operation });
      await after?.(result);
    });
  } catch (error) { noteAction(app, error); }
  ui.menu = null; ui.addOpen = false;
  await loadDevices(app);
}

function devicesModel(app, info) {
  const ui = devicesState(app);
  if (app.mode !== "settings") { stopDevicePolling(ui); return null; }
  if (!ui.data && !ui.loading && !ui.error) loadDevices(app);
  // While the tab is open the list follows the devices: a request that arrives, a computer that comes back, a phone let in.
  if (!ui.timer) {
    ui.timer = setInterval(() => {
      if (app.disposed || app.mode !== "settings") { stopDevicePolling(ui); return; }
      if (!ui.renaming && !ui.menu) { loadDevices(app); loadAsks(app); }
    }, 5000);
    ui.timer.unref?.();
  }
  if (!ui.data) return null;
  const document = app.root.ownerDocument, pairing = ui.data.pairing;
  let qr = null;
  if (pairing?.open && pairing.addresses?.[0]) { try { qr = renderQr(document, encodeHomeQr(pairing.addresses[0]), deviceText(app.language, "pairTitle")); } catch { qr = null; } }
  const waiting = (app.asks?.items ?? []).filter(item => (item.kind === "join" || item.kind === "phone") && item.state === "pending")
    .map(item => renderJoinAsk(document, item, { language: app.language, machine: ui.data.self ?? "", busy: activityPending(app, `ask:${item.id}`),
      onAnswer: decision => item.kind === "phone" ? answerPhoneAsk(app, item, decision) : answerJoin(app, item, decision).then(() => loadDevices(app)) }));
  const items = settingsDevices(ui.data.items, app.settingsAccount?.model.status);
  return { language: app.language, now: app.api.now?.() ?? Date.now(), folder: app.selectedFolder || info?.locations?.mind || "", items,
    canManage: app.store.capabilities.includes("home.manage"), pairing, qr, addOpen: ui.addOpen, menu: ui.menu, renaming: ui.renaming, computerHint: ui.hint, waiting };
}

function devicesActions(app) {
  const ui = devicesState(app), repaint = () => renderShell(app);
  const focusMore = id => app.root.querySelector(`[data-device-more="${id}"]`)?.focus?.();
  const openPairing = () => devicesWrite(app, "devices:pairing", "POST", "/devices/pairing", {}, { open: true });
  return {
    onAdd: open => { ui.addOpen = open; ui.menu = null; repaint(); if (open) app.root.querySelector("[data-add-kind]")?.focus?.(); },
    onAddKind: kind => {
      ui.addOpen = false;
      if (kind === "phone") return openPairing();
      ui.hint = true; repaint();
    },
    onCloseHint: () => { ui.hint = false; repaint(); },
    onCancelPairing: () => devicesWrite(app, "devices:pairing", "POST", "/devices/pairing", {}, { open: false }),
    onMenu: id => { const was = ui.menu; ui.menu = id; ui.addOpen = false; repaint(); if (id) app.root.querySelector(`[data-device-menu="${id}"] button:not([disabled])`)?.focus?.(); else focusMore(was); },
    onMenuItem: (item, id) => {
      const was = ui.menu; ui.menu = null;
      if (!id) { repaint(); focusMore(was); return; }
      if (id === "rename") { ui.renaming = item.id; repaint(); const input = app.root.querySelector(`[data-device-rename="${item.id}"]`); input?.focus?.(); input?.select?.(); return; }
      if (id === "put-out" || id === "end") {
        repaint();
        const spec = putOutSpec(app.language, item);
        confirmIrreversible(app.root.ownerDocument, showDialog, { ...spec, retry: text(app.language, "retry"),
          onConfirm: async () => devicesWrite(app, `devices:put-out:${item.id}`, "POST", "/devices/:deviceId/put-out", { deviceId: item.id }, {},
            () => showMapToast(app, deviceText(app.language, item.kind === "phone" ? "accessEnded" : "putOutDone", { name: item.name }), null)) });
        return;
      }
      repaint();
    },
    onRename: (item, value) => {
      if (ui.renaming !== item.id) return;
      ui.renaming = null;
      const name = value === null ? null : String(value).trim();
      if (name === null || !name || name === item.name) { repaint(); focusMore(item.id); return; }
      devicesWrite(app, `devices:rename:${item.id}`, "PATCH", "/devices/:deviceId", { deviceId: item.id }, { name: name === item.machine ? null : name },
        () => showMapToast(app, deviceText(app.language, "renamed", { name }), null));
    },
    onAction: (item, id) => {
      if (id === "pair-again") return openPairing();
      if (id === "host-here") {
        const others = (ui.data?.items ?? []).filter(other => other.id !== item.id && (other.kind === "phone" ? other.state === "connected" : other.state === "online")).map(other => other.name);
        return devicesWrite(app, "devices:host", "POST", "/relan", {}, { action: "host" }, () => {
          const words = hostTakenToast(app.language, { machine: item.name, others });
          showMapToast(app, words.title, null, null, words.detail);
          loadAsks(app);
        });
      }
    },
    onChangeFolder: () => chooseOpeningFolder(app),
  };
}

function settingsState(app) {
  if (!app.settingsState) {
    const localMachine = app.store.settings?.selectedMachine ?? app.store.settings?.service?.machine ?? app.store.view?.mind?.machine ?? "";
    app.settingsState = { tab: "account", machine: localMachine, localMachine, loaded: false, loading: false, ticket: 0 };
  }
  return app.settingsState;
}

function loadSettingsSections(app) {
  const state = settingsState(app);
  const machine = state.machine;
  const ticket = ++state.ticket;
  state.loading = true; state.error = null;
  const pending = readSettingsSections(app, state, machine, ticket);
  state.pending = pending;
  return pending;
}

async function readSettingsSections(app, state, machine, ticket) {
  const query = `?machine=${encodeURIComponent(machine)}`;
  try {
    const results = await Promise.all([
      ...["/settings", "/settings/agents", "/settings/permissions", "/settings/projects", "/settings/content"]
        .map(path => request(app.api, "GET", path + (path === "/settings/content" ? "" : query))),
      collectPages(app.api, "/machines", { limit: 50 }).then(page => ({ data: page.items })),
      // The accounts belong to this machine; a service without them leaves the section out.
      request(app.api, "GET", "/settings/accounts").catch(() => ({ data: null })),
    ]);
    if (app.disposed) return;
    if (ticket !== state.ticket) return state.pending;
    [state.info, state.agents, state.permissions, state.projects, state.content] = results.map(result => result.data);
    state.machines = results[5].data;
    state.accounts = results[6].data;
    for (const id of state.pendingGrants ?? []) if (!state.permissions.unitGrants.some(item => item.grant.id === id)) state.pendingGrants.delete(id);
    state.loaded = true;
    if (!state.contentDirty) state.contentDraft = null;
    else if (state.contentDraft) for (const field of ['features', 'knowledge']) {
      const draft = new Map(state.contentDraft[field].map(item => [item.id, item]));
      state.contentDraft[field] = state.content[field].map(item => ({ ...item, included: draft.get(item.id)?.included ?? item.included }));
    }
    if (state.info.home) {
      const home = homeState(app);
      applySettingsRead(home, { home: state.info.home });
      if (app.store.settings) app.store.settings.home = home.home;
    }
  } catch (error) {
    if (app.disposed) return;
    if (ticket !== state.ticket) return state.pending;
    state.error = error;
  } finally {
    if (!app.disposed && ticket === state.ticket) {
      state.loading = false;
      if (app.mode === "settings") renderShell(app);
    }
  }
}

async function commitSettingsMutation(app, record, method, path, body) {
  const retained = await reuseOrReconcile(app, record, method, path, operation => samePayload(operation.body, body));
  record.operation = retained ?? createOperation({ method, path, body });
  return request(app.api, method, path, { operation: record.operation });
}

function settingsMutation(app, method, path, body, onSuccess = null) {
  return settle(app, `settings:${method}:${path}`, text(app.language, "savingSetting"), async record => {
    try {
      const result = await commitSettingsMutation(app, record, method, path, body);
      onSuccess?.(result.data);
      await loadSettingsSections(app);
      showOutcome(app, (language) => text(language, path === "/settings/service/restart" ? "settingsRestartRequested" : "saved"), "settings_saved", "status", "settings");
      return result;
    } catch (error) {
      if (["revision_conflict", "configuration_changed", "machine_unavailable"].includes(error.code)) {
        if (path === "/settings/content") settingsState(app).contentConflict = true;
        await loadSettingsSections(app);
      }
      throw error;
    }
  });
}

function restartSelectedService(app, machine) {
  return settle(app, 'service-recovery', recoveryText(app, 'restart'), async record => {
    if (!app.recovery && machine === (app.store.settings?.service?.machine ?? app.store.view?.mind?.machine)) { showServiceDetails(app); return; }
    if (machine === (app.store.settings?.service?.machine ?? app.store.view?.mind?.machine) && app.serviceStopped) {
      if (!app.recovery) { showServiceDetails(app); return; }
    } else {
      await commitSettingsMutation(app, record, 'POST', '/settings/service/restart', { machine });
    }
    if (app.recovery && machine === (app.store.settings?.service?.machine ?? app.store.view?.mind?.machine)) {
      if (!await recoverSession(app)) throw app.recoveryError ?? new ApiError(0, 'service_unavailable', recoveryText(app, 'unavailable'));
    }
  });
}

function showServiceDetails(app) {
  const document = app.root.ownerDocument;
  const path = String(app.selectedFolder ?? '').replace(/[\r\n"\u0000]/g, '');
  const command = `onem1nd service install${path ? ` --mind-path "${path}"` : ''}`;
  const dialog = showDialog(document, { title: recoveryText(app, 'details'), body: recoveryText(app, 'unavailable'), cancel: text(app.language, 'close') });
  dialog.setAttribute('data-service-details', 'true');
  dialog.append(element(document, 'p', { text: recoveryText(app, 'instructions', { command }) }));
  if (app.recoveryError) dialog.append(element(document, 'p', { text: String(app.recoveryError.code ?? 'service_unavailable').replace(/[^a-z0-9_]/gi, '') }));
}

// The lasting condition (B21c, board frames 13.2 to 13.4), one at a time in the order service, no connection, host computer away. It is
// drawn from the conditions on every drawing, so it leaves by itself, and since the final board it is a floating notice (paintServiceBanner).
export function bannerConditions(app) {
  const conditions = {}, stream = app.store.stream, busy = Boolean(app.recoveryPending);
  const machine = app.store.settings?.service?.machine ?? app.store.view?.mind?.machine ?? '';
  if (app.serviceStopped || app.recoveryError || ['connecting', 'reconnecting', 'error'].includes(stream?.state)) {
    const stopped = app.serviceStopped === true, error = Boolean(stopped || stream?.state === 'error' || app.recoveryError);
    const variant = stopped ? 'stopped' : error ? 'unavailable' : 'reconnecting';
    const actions = [];
    if (error) actions.push({ id: 'service-details', label: recoveryText(app, 'details'), disabled: busy, run: () => showServiceDetails(app) });
    if (stopped) actions.push({ id: 'recover-service', label: recoveryText(app, 'restart'), primary: true, disabled: busy, run: () => app.recovery ? recoverSession(app) : showServiceDetails(app) });
    else actions.push({ id: 'retry-service', label: recoveryText(app, 'retry'), disabled: busy, run: () => app.recovery && !app.api.token ? recoverSession(app) : startServiceStream(app) });
    conditions.service = { tone: error ? 'error' : '', busy: !error, icon: 'power', title: recoveryText(app, variant + 'Title', { machine }), detail: recoveryText(app, variant + 'Detail'),
      actions, attributes: { 'data-service-banner': variant }, copyAttributes: { 'data-service-copy': 'true' } };
  }
  if (app.offlineSince) conditions.offline = { icon: 'nowifi', title: noticeText(app.language, 'offlineTitle', { time: formatClock(app.language, app.offlineSince) }),
    detail: noticeText(app.language, 'offlineDetail'), actions: [{ id: 'retry-online', label: noticeText(app.language, 'retryNow'), run: () => { checkOnline(app); startServiceStream(app); } }] };
  const away = app.asks?.network?.away;
  // Discovery can change while an idle desktop receives no ask or view events.
  if (app.layout === 'desktop' && app.asks?.entry?.paired && !app.hostBannerTimer) {
    let ticket = app.asksTicket, reading = false;
    app.hostBannerTimer = setInterval(() => {
      if (app.disposed || app.layout !== 'desktop' || !app.asks?.entry?.paired) {
        clearInterval(app.hostBannerTimer); app.hostBannerTimer = null; return;
      }
      if (!reading && (app.asks.network?.away || app.asks.network?.host !== app.asks.entry.machine) && ticket === app.asksTicket) {
        reading = true; loadAsks(app).finally(() => { reading = false; });
      }
      ticket = app.asksTicket;
    }, 5000);
    app.hostBannerTimer.unref?.();
  }
  if (app.asks?.entry?.entry?.unconfirmedHost) conditions.host = {
    tone: 'warning', icon: 'alert', title: app.language === 'es' ? 'No se detecta la anfitriona' : 'No host detected',
    actions: [{ id: 'become-host', primary: true, label: deviceText(app.language, 'hostHere'),
      run: async () => { try { await perform(app.api, { method: 'POST', path: '/relan', body: { action: 'host', choice: 'takeover' } }); await loadAsks(app); } catch (error) { noteAction(app, error); } } }],
  };
  else if (away?.host) conditions.host = { icon: 'computer', title: away.since ? noticeText(app.language, 'hostTitle', { host: away.host, time: formatClock(app.language, Date.parse(away.since)) }) : noticeText(app.language, 'hostTitleNow', { host: away.host }),
    detail: noticeText(app.language, 'hostDetail', { host: away.host }), actions: [{ id: 'host-here', label: noticeText(app.language, 'hostHere', { machine: app.asks.network.self ?? machine }),
      run: async () => { try { await perform(app.api, { method: 'POST', path: '/relan', body: { action: 'host' } }); await loadAsks(app); } catch (error) { noteAction(app, error); } } }] };
  // After a restart seen from this window (board 11-4): the agents the service found cut, with Resume all; it leaves when they are resumed or closed.
  // A window opened after the app was closed has no banner (11-4b to 11-4e): the line and the bar menu offer Resume.
  const record = app.stopAll, cut = app.layout !== 'phone' && app.restartSeen && record?.by === 'restart' && record.stoppedAt && !record.resumedAt ? (record.sessions ?? []).filter(item => item.by === 'restart' && item.state === 'stopped') : [];
  if (cut.length && app.restartBannerClosed !== record.stoppedAt) {
    // Up to three names in full; more than three: the first three and how many more.
    const named = cut.map(item => { const unit = unitById(app, item.unitId); return unit ? unitDisplayName(unit) : readableIdentity(item.unitId, text(app.language, 'person')); });
    const names = named.slice(0, 3).join(', ');
    conditions.restart = { tone: 'error', icon: 'alert', title: noticeText(app.language, 'restartedTitle'),
      detail: noticeText(app.language, cut.length === 1 ? 'restartedOne' : cut.length > 3 ? 'restartedMore' : 'restartedMany', { count: cut.length, names, more: cut.length - 3 }),
      actions: [{ id: 'resume-all-restart', primary: true, label: noticeText(app.language, 'resumeAll'), run: () => { app.sweep = { open: true, phase: 'stopped' }; resumeAllSessions(app); } }],
      attributes: { 'data-restart-banner': 'true' }, onClose: () => { app.restartBannerClosed = record.stoppedAt; renderShell(app); } };
  }
  return conditions;
}

function paintServiceBanner(app, shell) {
  if (app.layout === 'phone' || app.bootReading) return;
  const banner = pickBanner(bannerConditions(app));
  if (!banner) return;
  const document = app.root.ownerDocument;
  const node = renderToast(document, bannerToast(banner), { language: app.language });
  // The first card of the floating stack, bottom right, over what is behind it (board dv-kit.mjs:183-185).
  const region = [...(shell.children ?? [])].find(child => String(child.className ?? '').split(' ').includes('nb-toasts'));
  if (region) region.insertBefore(node, region.children?.[0] ?? null);
  else shell.append(element(document, 'div', { class: 'activity notice-area nb-toasts', 'data-activity-region': 'true', 'data-overlay': 'true' }, node));
  shell.setAttribute('data-banner', banner.kind);
}

// No connection: the computer's own online state, watched once; the banner shows from the moment it went offline.
function checkOnline(app) {
  const view = app.root.ownerDocument?.defaultView, online = view?.navigator?.onLine ?? globalThis.navigator?.onLine;
  if (online === false) app.offlineSince ??= app.api.now(); else app.offlineSince = null;
}

function watchWindow(app) {
  if (app.windowWatched) return;
  app.windowWatched = true;
  checkOnline(app);
  const view = app.root.ownerDocument?.defaultView;
  if (typeof view?.addEventListener !== 'function') return;
  const redraw = () => { if (!app.disposed && app.layout !== 'unknown') renderShell(app); };
  view.addEventListener('online', () => { checkOnline(app); redraw(); });
  view.addEventListener('offline', () => { checkOnline(app); redraw(); });
  // Entering a widget blurs its parent window during the press. Keep the frame in place for the release.
  const updateNotices = () => { if (!app.disposed && app.layout !== 'unknown') syncSystemNotice(app); };
  view.addEventListener('focus', updateNotices);
  view.addEventListener('blur', updateNotices);
}

// A system notification when something waits, finished or failed and the app is not in front (B21c, board frames 13.19 to 13.21 and
// 11-2a to 11-2d), through the desktop host; the first is told alone, what follows is grouped. The taskbar carries the count of what
// waits, and the tray the agents at work and the questions that wait (11-1a to 11-1d). Never through the browser's own API.
// A turn finished when its unit went from working to ready, and failed when it went from working to failed, signed out or at its limit
// (`unit.live.kind`, engine\service\sessions.mjs liveState): the app keeps the kind it last saw of each unit, so the first sight of a unit
// tells nothing. An event is told once (its id is new for each), stays in the group while the app is behind and goes when it is in front.
function syncSystemNotice(app) {
  const host = app.notifier ?? app.embeddedHost;
  if (app.layout === 'phone' || !host || !['notify', 'setBadge', 'setTray'].some(name => typeof host[name] === 'function')) return;
  const document = app.root.ownerDocument, t = key => text(app.language, key);
  const inFront = !document.hidden && (typeof document.hasFocus !== 'function' || document.hasFocus());
  const projectOf = unit => { const cluster = unit ? unitCluster(app, unit) : null; return cluster ? displayName(cluster.title) : unit?.scope?.kind === 'project' ? displayName(unit.scope.name) : ''; };
  const nameOf = unit => unit ? unitDisplayName(unit) : '';
  const asks = (app.asks?.items ?? []).filter(item => (item.state ?? 'pending') === 'pending').map(item => {
    const unit = unitById(app, item.unitId), name = unit ? unitDisplayName(unit) : readableIdentity(item.unitId ?? '', t('person'));
    const machine = item.machine && item.machine !== app.store.view?.mind?.machine ? item.machine : '';
    const who = machine ? (app.language === 'es' ? name + ' en ' + machine : name + ' on ' + machine) : name;
    // The notice's line for a push is the board's "Permission to push: git push origin main" (11-2c); the card keeps its longer title.
    const line = item.kind === 'approval' && item.action === 'git.push' ? [t('noticePush'), item.display].filter(Boolean).join(': ') : askRowTitle(app, t, item);
    return { id: item.id, kind: 'needs', who, what: askRowTitle(app, t, item), title: who, detail: line, project: projectOf(unit), target: item.id };
  });
  // The turns that ended since the last drawing.
  const kinds = app.liveKinds ??= new Map(), events = app.turnEvents ??= [];
  for (const unit of roomUnits(app)) {
    if (!unit?.id || unit.role === 'master' || unit.removed) continue;
    const live = unit.live ?? null, kind = live?.kind ?? null, before = kinds.get(unit.id) ?? null;
    kinds.set(unit.id, kind);
    if (before !== 'working' || !kind || kind === 'working') continue;
    const failed = ['failed', 'signedout', 'limit'].includes(kind);
    if (!failed && kind !== 'ready') continue;
    const provider = clientLabel(live.client ?? unit.runsIn?.client, app.language);
    const chat = [...(app.chatList?.catalog ?? []), ...app.store.indexes.chats.values()].find(item => item.kind === 'direct' && item.members?.includes(unit.id) && !item.archived);
    const detail = failed ? (kind === 'signedout' ? sessionText(app.language, 'signedOutDetail', { provider }) : kind === 'failed' ? sessionText(app.language, 'failedDetail', { provider })
      : liveRowText(live, app.language, id => clientLabel(id, app.language)) ?? '') : previewLine(chat?.lastMessage) ?? '';
    app.noticeSerial = (app.noticeSerial ?? 0) + 1;
    events.push({ id: `${failed ? 'failed' : 'done'}:${unit.id}:${app.noticeSerial}`, kind: failed ? 'failed' : 'done', who: nameOf(unit), detail, project: projectOf(unit), target: `unit:${unit.id}` });
  }
  const result = systemNotice(app.systemNotices ??= {}, [...asks, ...events], { inFront, language: app.language });
  // In front, what finished or failed has been seen; what waits stays until it is answered.
  if (inFront) events.length = 0;
  // The taskbar counts the questions only (the same number as Pending in the bar).
  const waiting = app.asks?.total ?? asks.length;
  if (waiting !== app.systemBadge) { app.systemBadge = waiting; try { host.setBadge?.(waiting); } catch { /* the bar still counts */ } }
  if (typeof host.setTray === 'function') {
    const working = roomUnits(app).filter(unit => unit?.role !== 'master' && !unit.removed && unit.live?.kind === 'working').map(() => ({ status: 'working' }));
    const counts = trayCounts({ sessions: working, asks: waiting }), key = `${counts.working}:${counts.waiting}:${app.language}`;
    if (key !== app.systemTray) { app.systemTray = key; try { host.setTray({ ...counts, language: app.language }); } catch { /* the bar still counts */ } }
  }
  if (result.notice) { try { host.notify?.(result.notice); } catch { /* the bar and Waiting still show it */ } }
}

// Open on a notice (the computer's notification or the tray) opens what it names: a conversation (`unit:<id>`), the question that waits
// (an ask id), a project (`project:<name>`) or the list of what waits (`waiting`).
function watchHost(app) {
  const host = app.notifier ?? app.embeddedHost;
  if (app.hostWatched || typeof host?.onNoticeOpen !== 'function') return;
  app.hostWatched = true;
  try { app.noticeOff = host.onNoticeOpen(target => { if (!app.disposed) openNoticeTarget(app, target); }); } catch { /* the notice still shows the app */ }
}

function openNoticeTarget(app, target) {
  const value = String(target ?? '');
  app.waitingRecord = null;
  if (value.startsWith('unit:')) {
    const unit = unitById(app, value.slice(5));
    if (unit) { app.mode = 'map'; app.waitingOpen = false; selectConversation(app, { unit }); return; }
  } else if (value.startsWith('project:')) {
    const name = value.slice(8), group = [...app.store.indexes.groups.values()].find(item => !item.deleted && displayName(item.title) === name);
    if (group) { app.mode = 'map'; app.waitingOpen = false; openProject(app, group); return; }
  } else if (value && value !== 'waiting') {
    const item = (app.asks?.items ?? []).find(entry => entry.id === value);
    if (item) { app.mode = 'map'; openWaitingItem(app, item); return; }
  }
  if (app.layout === 'phone') { navigate(app, 'waiting'); return; }
  app.mode = 'map'; app.waitingOpen = true;
  if (app.waitingList) reloadList(app.waitingList);
  if (!app.disposed) renderShell(app);
}

function contentSettingsDraft(state) {
  state.contentDraft ??= structuredClone(state.content);
  return state.contentDraft;
}

function saveSettingsContent(app) {
  const state = settingsState(app);
  const draft = contentSettingsDraft(state);
  const generation = state.contentGeneration ?? 0;
  const body = { includedFeatures: draft.features.filter(item => item.included).map(item => item.id),
    includedKnowledge: draft.knowledge.filter(item => item.included).map(item => item.id),
    preferences: { ...draft.preferences }, expectedRevision: draft.revision };
  return settingsMutation(app, "PATCH", "/settings/content", body, data => {
    state.content = data;
    if (generation === (state.contentGeneration ?? 0)) { state.contentDirty = false; state.contentDraft = null; }
    else state.contentDraft.revision = data.revision;
    state.contentConflict = false;
  });
}

function mountSettingsDialog(app, dialog, opener) {
  const state = settingsState(app);
  state.dialog = dialog;
  dialog.setAttribute("data-look", app.look);
  dialog.addEventListener("close", () => {
    dialog.replaceChildren(); dialog.remove();
    if (state.dialog === dialog) state.dialog = null;
    restoreInvoker(app, opener);
  });
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); dialog.close(); return; }
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button, input, select, textarea, summary")].filter(node => !node.disabled && !node.closest("[hidden]")
      && node.getAttribute("tabindex") !== "-1" && node.getAttribute("type") !== "hidden"
      && (!node.closest("details") || node.tagName === "SUMMARY" || node.closest("details").getAttribute("open") !== null || node.closest("details").open));
    if (event.shiftKey && dialog.ownerDocument.activeElement === controls[0]) { event.preventDefault(); controls.at(-1)?.focus(); }
    else if (!event.shiftKey && dialog.ownerDocument.activeElement === controls.at(-1)) { event.preventDefault(); controls[0]?.focus(); }
  });
  dialog.ownerDocument.body.append(dialog);
  dialog.showModal();
  dialog.querySelector("input, button")?.focus();
  return dialog;
}

function reviewSettingsAgent(app, agent, mode, target, account = null) {
  const state = settingsState(app);
  const machine = state.machine;
  // An extra account is reviewed on its own: its home gets the same entry, hooks, rule line and skills as the default one.
  const extra = account && !account.default ? account : null;
  const opener = extra ? `settings-account-review-${agent.id}-${extra.id}` : target === "app" ? `settings-app-${agent.id}` : agent.cli.state === "connected" ? `settings-mode-${agent.id}-${mode}` : `settings-review-${agent.id}`;
  return settle(app, `settings-preview:${agent.id}${extra ? `:${extra.id}` : ""}`, text(app.language, "settingsReview"), async record => {
    const path = `/settings/agents/${encodeURIComponent(agent.id)}/preview`;
    const result = await commitSettingsMutation(app, record, "POST", path, { machine, mode, target, allowGit: false, ...(extra ? { account: extra.id } : {}) });
    if (app.disposed || state.machine !== machine || app.mode !== "settings") return;
    const review = { agent: extra ? { ...agent, name: `${agent.name} (${extra.label})` } : agent, machine, target, opener, preview: result.data, selected: new Set(result.data.changes.filter(change => !change.optional && change.selected).map(change => change.id)) };
    const t = (key, variables) => text(app.language, key, variables);
    const dialog = renderClientReview(app.root.ownerDocument, review, t, {
      onCopy: async ids => {
        const value = review.preview.changes.filter(change => ids.includes(change.id)).map(change => `${change.path}\n${change.afterText}`).join("\n\n");
        try {
          const clipboard = dialog.ownerDocument.defaultView?.navigator?.clipboard;
          if (clipboard?.writeText) await clipboard.writeText(value);
          else {
            let field = dialog.querySelector("[data-copy-changes]");
            if (!field) { field = element(dialog.ownerDocument, "textarea", { "data-copy-changes": "true", readonly: "true", "aria-label": t("settingsCopy") }); dialog.append(field); }
            field.value = value; field.focus(); field.select?.();
          }
        } catch { settingsDialogError(dialog, t("settingsCopyFailed")); }
      },
      onApply: ids => applySettingsReview(app, dialog, review, ids),
    });
    state.dialog?.close();
    mountSettingsDialog(app, dialog, opener);
  });
}

function settingsDialogError(dialog, message) {
  dialog.querySelector("[data-settings-dialog-error]")?.remove();
  dialog.append(element(dialog.ownerDocument, "p", { role: "alert", "data-settings-dialog-error": "true", text: message }));
}

function applySettingsReview(app, dialog, review, ids) {
  const path = `/settings/agents/${encodeURIComponent(review.agent.id)}/apply`;
  const controls = [...dialog.querySelectorAll("button, input")];
  for (const control of controls) control.disabled = true;
  return track(app, `settings-apply:${review.preview.previewId}`, text(app.language, "savingSetting"), async record => {
    const result = await commitSettingsMutation(app, record, "POST", path, { machine: review.machine, previewId: review.preview.previewId, changeIds: ids, expectedRevision: review.preview.revision });
    dialog.close();
    await loadSettingsSections(app);
    const invoker = app.root.querySelector(`[data-action="${review.opener}"]`) ?? app.root.querySelector(`[data-agent="${review.agent.id}"] button`);
    invoker?.focus();
    showOutcome(app, (language) => text(language, "settingsConnected"), "settings_connected", "status", "settings");
    return result;
  }).catch(error => {
    const unconfirmed = Boolean(findUncertain(app.api, "POST", path));
    for (const control of controls) control.disabled = unconfirmed && control.tagName === "INPUT";
    if (dialog.getAttribute("open") !== null) settingsDialogError(dialog, actionText(app.language, error.code));
    noteAction(app, error, `settings-apply:${review.preview.previewId}`);
  });
}

// Review all: every agent that is behind is previewed, the changes are read together, and applying them runs in Activity.
function reviewAllSettingsAgents(app, agents) {
  const state = settingsState(app);
  const machine = state.machine;
  return settle(app, "settings-preview-all", text(app.language, "settingsReviewAll"), async () => {
    const items = [];
    for (const agent of agents) items.push({ agent, preview: (await previewAgent(app.api, agent.id, { machine, mode: agent.mode, target: "cli", allowGit: false })).data });
    if (app.disposed || state.machine !== machine || app.mode !== "settings") return;
    const review = { machine, language: app.language, items };
    const dialog = renderReviewAll(app.root.ownerDocument, review, (key, variables) => text(app.language, key, variables), {
      onApplyAll: () => { dialog.close(); enqueueApplyAll(app, review); },
    });
    state.dialog?.close();
    mountSettingsDialog(app, dialog, "settings-review-all");
  });
}

const reviewedChanges = preview => preview.changes.filter(change => !change.optional).map(({ id, path, afterText }) => ({ id, path, afterText }));

// An agent that fails is kept for its own result line and does not stop the others; Retry asks again only for what is left.
function enqueueApplyAll(app, review) {
  const { machine, items } = review;
  const steps = items.map(({ agent, preview }, index) => ({ agent, preview, reviewed: JSON.stringify(reviewedChanges(preview)), fresh: index > 0, done: false, retained: null }));
  const results = steps.map(step => ({ name: step.agent.name, state: "waiting" }));
  return app.queue.add({ label: cardinal(app.language, "jobApplyAll", steps.length), steps: steps.length > 1 ? steps.length : null, kind: "agents",
    run: async (report, job) => {
      job.results = results;
      let failure = null;
      for (const [index, step] of steps.entries()) {
        if (step.done) continue;
        try {
          await applyAgentStep(app, machine, step);
          step.done = true;
          results[index] = { name: step.agent.name, state: "done" };
        } catch (error) {
          failure ??= error;
          results[index] = { name: step.agent.name, state: "failed", code: error?.code };
        }
        report(steps.filter(item => item.done).length, steps.length);
      }
      await loadSettingsSections(app);
      if (failure) throw failure;
    } });
}

// Applying one agent changes what the next one's preview was read against, so each after the first is read again just before it is applied.
async function applyAgentStep(app, machine, step) {
  const { agent } = step;
  if (step.fresh && !step.retained) {
    step.preview = (await previewAgent(app.api, agent.id, { machine, mode: agent.mode, target: "cli", allowGit: false })).data;
    // Nothing left to write means an earlier attempt already did it.
    if (!reviewedChanges(step.preview).length) return;
    if (JSON.stringify(reviewedChanges(step.preview)) !== step.reviewed) throw new ApiError(409, "configuration_changed", "The reviewed configuration selection changed.");
  }
  const { preview } = step;
  try {
    await applyAgent(app.api, agent.id, { machine, previewId: preview.previewId, changeIds: preview.changes.filter(change => !change.optional).map(change => change.id), expectedRevision: preview.revision }, step.retained);
    step.retained = null;
  } catch (error) {
    // A write whose answer was lost is asked again with the same preview and key; a refusal reads the configuration again.
    step.retained = app.api.uncertain.has(error?.operation?.id) ? error.operation : null;
    if (!step.retained) step.fresh = true;
    throw error;
  }
}

function openLinkEditor(app, link, machine) {
  return settle(app, `editor:${link.clusterId}`, startText(app.language, "editorAction"), async record => {
    const result = await startApi.openClusterEditor(app.api, link.clusterId, machine, record.operation); return result;
  });
}

async function copyLinkPath(app, link) {
  try {
    await app.root.ownerDocument.defaultView.navigator.clipboard.writeText(link.localPath);
    showMapToast(app, text(app.language, "settingsPathCopied"), null, app.api.now() + 3000);
  } catch {
    showOutcome(app, (language) => text(language, "settingsPathNotCopied"), "settings_path_not_copied", "error", "settings");
  }
  renderShell(app);
}

function disconnectSettingsAgent(app, agent) {
  const state = settingsState(app);
  const machine = state.machine;
  const revision = state.agents.revision;
  const dialog = confirmModal(app.root.ownerDocument, {
    title: text(app.language, "settingsDisconnectTitle", { client: agent.name }), body: text(app.language, "finalBackupExplanation"),
    confirm: text(app.language, "settingsDisconnect"), cancel: text(app.language, "cancel"), retry: text(app.language, "retry"),
    onConfirm: () => track(app, `settings-disconnect:${machine}:${agent.id}`, text(app.language, "working"), async record => {
      await commitSettingsMutation(app, record, "DELETE", `/settings/agents/${encodeURIComponent(agent.id)}`, { machine, confirmed: true, expectedRevision: revision });
      await loadSettingsSections(app);
    }),
  });
  dialog.className += " settings-review";
  dialog.setAttribute("data-settings-disconnect", agent.id);
  dialog.addEventListener("close", () => restoreInvoker(app, `settings-disconnect-${agent.id}`));
}

// A new account: the person names it, ONEM1ND opens a terminal for that account's own sign-in and lists it.
function addSettingsAccount(app, client, name) {
  openChoiceForm(app, "settings-account", text(app.language, "accountAddTitle", { client: name }), form => {
    form.append(labeledField(form.ownerDocument, text(app.language, "accountName"), text(app.language, "accountAddHint"),
      element(form.ownerDocument, "input", { name: "label", maxlength: 40, autocomplete: "off", "aria-label": text(app.language, "accountName") })));
    form.problems = () => form.querySelector("[name='label']").value.trim() ? [] : [{ name: "label", message: text(app.language, "accountName") }];
  }, async form => {
    const label = form.querySelector("[name='label']").value.trim();
    await track(app, `settings-account-add:${client}`, text(app.language, "working"), async record => {
      await commitSettingsMutation(app, record, "POST", "/settings/accounts", { client, label });
      await loadSettingsSections(app); await loadStartReports(app);
    });
    return true;
  }, `settings-account-add-${client}`);
}

// Removing an account takes out ONEM1ND's entry only: the folder, the sign-in and the setup written there stay.
function removeSettingsAccount(app, client, account) {
  const dialog = confirmModal(app.root.ownerDocument, {
    title: text(app.language, "accountRemoveTitle", { name: account.label }), body: text(app.language, "accountRemoveBody"),
    confirm: text(app.language, "accountRemove"), cancel: text(app.language, "cancel"), retry: text(app.language, "retry"),
    onConfirm: () => track(app, `settings-account-remove:${client}:${account.id}`, text(app.language, "working"), async record => {
      await commitSettingsMutation(app, record, "POST", "/settings/accounts/remove", { client, accountId: account.id, confirmed: true });
      await loadSettingsSections(app); await loadStartReports(app);
    }),
  });
  dialog.className += " settings-review";
  dialog.setAttribute("data-settings-account-remove", `${client}:${account.id}`);
  dialog.addEventListener("close", () => restoreInvoker(app, `settings-account-remove-${client}-${account.id}`));
}

function findSettingsAgent(app, agent) {
  const machine = settingsState(app).machine;
  openChoiceForm(app, "settings-find", text(app.language, "settingsFind"), form => {
    form.append(labeledField(form.ownerDocument, text(app.language, "registerPath"), text(app.language, "settingsFindHint"),
      element(form.ownerDocument, "input", { name: "path", "aria-label": text(app.language, "registerPath") })));
  }, async form => {
    const path = form.querySelector("[name='path']").value;
    let refused = false;
    await track(app, `settings-find:${machine}:${agent.id}`, text(app.language, "working"), async record => {
      try {
        await commitSettingsMutation(app, record, "POST", "/settings/agents/find", { machine, client: agent.id, path });
      } catch (error) {
        // Lyra and Ollama (Settings > Local, frames 2-1b and 2-3e): a path that is not that program is refused in the row's own words.
        if (agent.local && error?.code === "invalid_path") { refused = true; return; }
        throw error;
      }
      await loadSettingsSections(app);
      agent.onFound?.();
    });
    if (refused) {
      markChoiceError(form, "path", agent.refused);
      form.querySelector("[name='path']")?.focus?.();
      return false;
    }
    return true;
  }, `settings-find-${agent.id}`);
}

function revokeSettingsGrant(app, item) {
  const state = settingsState(app);
  if (state.info?.readOnly) return;
  return settle(app, `settings-grant:${item.grant.id}`, text(app.language, "revoke"), async record => {
    const unit = await request(app.api, "GET", `/units/${encodeURIComponent(item.unitId)}`);
    const result = await commitSettingsMutation(app, record, "DELETE", `/units/${encodeURIComponent(item.unitId)}/approval-grants/${encodeURIComponent(item.grant.id)}`, { expectedRevision: unit.data.revision });
    if (result.data.state !== "revoked") {
      state.pendingGrants ??= new Set(); state.pendingGrants.add(item.grant.id);
      app.revocationRequestId = result.data.requestId ?? null; app.revocationUnitId = item.unitId;
    }
    await loadSettingsSections(app);
    // Taken back (B21c, board frame 13.18): the agent asks again the next time.
    const owner = unitById(app, item.unitId), agent = owner ? unitDisplayName(owner) : item.unitId;
    const what = item.grant?.pattern?.command ?? item.grant?.action ?? "";
    if (result.data.state !== "revoked") {
      showOutcome(app, (language) => text(language, "grantPending"), "grant_revoke", "status", "settings");
      return result;
    }
    showOutcome(app, (language) => text(language, "grantTakenBack", { what }), "grant_revoke", "status", "settings");
    // Its toast carries Undo: the service gives the same permission back (board frame 13.18).
    app.actionDetail = (language) => text(language, "grantAsksAgain", { agent });
    app.actionUndo = {
      undo: () => settle(app, `settings-grant-undo:${item.grant.id}`, text(app.language, "undo"), async undoRecord => {
        const current = await request(app.api, "GET", `/units/${encodeURIComponent(item.unitId)}`);
        const restored = await commitSettingsMutation(app, undoRecord, "POST", `/units/${encodeURIComponent(item.unitId)}/approval-grants/${encodeURIComponent(item.grant.id)}/restore`, { expectedRevision: current.data.revision });
        app.actionNote = null; app.actionBuild = null; app.actionScope = null; app.actionUndo = null; app.actionDetail = null;
        await loadSettingsSections(app);
        renderShell(app);
        return restored;
      }),
    };
    return result;
  });
}

function homeState(app) {
  if (!app.homeState) app.homeState = { grant: null, home: app.store.settings?.home ?? null, expectGrant: false, selected: 0 };
  return app.homeState;
}

function noteHome(app, data, eventId = null) {
  const home = homeState(app);
  // Older stream frames must not revoke the grant returned by a newer request.
  if (home.grant && home.grantCursor && (eventId === home.grantCursor || isAfterCursor(home.grantCursor, eventId))) return;
  home.expiredLocally = false;
  noteHomeChange(home, data);
  if (data?.home && app.store.settings) app.store.settings.home = home.home;
}

function noteSync(app, data) {
  app.settingsSyncTicket = (app.settingsSyncTicket ?? 0) + 1;
  app.settingsSync = applySyncSnapshot(app.settingsSync, data);
  app.settingsSyncLoading = false;
}

function noteService(app, data) {
  if (!app.store.settings) app.store.settings = {};
  app.store.settings.service = applyServiceBeat(app.store.settings.service, data?.machine ?? data);
  if (app.settingsState?.machine === app.settingsState?.localMachine && app.settingsState.info) app.settingsState.info.service = app.store.settings.service;
}

function noteIssue(app, data) {
  const view = app.store.view ?? {};
  view.issues = applyIssueChange(view.issues ?? app.unitList?.issues ?? [], data);
  app.store.view = view;
}

function armHomeExpiry(app) {
  const home = homeState(app);
  home.tickMs = app.mode === "settings" ? 1000 : null;
  home.onExpiry = () => {
    if (!app.disposed) renderShell(app);
  };
  const timer = armExpiry(home, Date.now(), (fn, ms) => {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  }, (handle) => clearTimeout(handle));
  if (timer && typeof timer === "object") timer.unref?.();
}

function dataOf(event) {
  return event?.envelope?.data ?? {};
}

function importTheme(app) {
  if (app.importingLook) return;
  const document = app.root.ownerDocument;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".zip,application/zip";
  input.hidden = true;
  document.body.append(input);
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    input.remove();
    if (file) readThemeFile(app, file);
  });
  input.addEventListener("cancel", () => input.remove());
  input.click();
}

async function fileToBase64(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

// The reason a file was refused, as the board words it: the file name, then one plain reason.
function lookFailure(app, code) {
  return text(app.language, "lookNotImported", { file: app.lookFile || "ZIP", reason: lookError(app.language, code) });
}

async function readThemeFile(app, file) {
  app.lookError = "";
  app.lookNotice = "";
  app.lookDuplicate = null;
  app.lookFile = file.name || "";
  if (!file.size || file.size > 4 * 1024 * 1024) {
    app.lookError = lookFailure(app, file.size ? "look_too_large" : "look_empty");
    renderShell(app);
    return;
  }
  try {
    await postTheme(app, await fileToBase64(file), false);
  } catch (error) {
    app.lookError = lookFailure(app, error?.code);
    renderShell(app);
  }
}

async function replaceDuplicateLook(app) {
  const pending = app.lookDuplicate;
  if (!pending || app.importingLook) return;
  app.lookDuplicate = null;
  try {
    await postTheme(app, pending.archiveBase64, true);
  } catch (error) {
    app.lookError = lookFailure(app, error?.code);
    renderShell(app);
  }
}

async function postTheme(app, archiveBase64, replace) {
  const pending = app.activity?.get("settings");
  if (pending?.phase === "pending") await pending.promise.catch(() => {});
  // A refused theme is answered beside the action, not as a failed activity, so it is caught inside the tracked work.
  let refused = null;
  await track(app, "settings", text(app.language, "importingTheme"), async () => {
      app.importingLook = true;
      renderShell(app);
      try {
        const body = { archiveBase64 };
        if (replace) body.replace = true;
        const revision = app.store.settings?.revision;
        if (typeof revision === "string") body.expectedRevision = revision;
        const operation = createOperation({ method: "POST", path: "/settings/looks", body });
        let result;
        try {
          result = await request(app.api, "POST", "/settings/looks", { operation });
        } catch (error) {
          if (!String(error?.code ?? "").startsWith("look_") && error?.code !== "body_too_large") throw error;
          refused = error;
          return;
        }
        if (Array.isArray(result.data.looks)) app.importedLooks = result.data.looks;
        if (app.store.settings) {
          app.store.settings.settings = result.data.settings;
          app.store.settings.revision = result.data.revision;
          if (Array.isArray(result.data.looks)) app.store.settings.looks = result.data.looks;
        }
        await releaseViewerLook(app);
        if (!app.queuedSetting) applyChoice(app, presentation(app.store.viewer, result.data.settings));
        app.lookError = "";
        const added = (result.data.looks ?? []).find((item) => item.id === result.data.settings?.look);
        const name = added ? (app.language === "es" ? added.name?.es : added.name?.en) || added.id : "";
        app.lookNotice = name && !app.queuedSetting ? text(app.language, "lookImported", { name }) : "";
      } finally {
        app.importingLook = false;
      }
  });
  if (refused) {
    const error = refused;
    if (error.code === "look_exists" && !replace) {
      // The board asks inline, beside the action: Replace updates the theme in place, Cancel keeps it.
      const known = (app.importedLooks ?? []).find((item) => item.id === error.details?.lookId);
      const name = (known && (app.language === "es" ? known.name?.es : known.name?.en)) || error.details?.reason || text(app.language, "lookThisTheme");
      app.lookDuplicate = { name, archiveBase64 };
      renderShell(app);
      return;
    }
    throw error;
  }
}

// Importing or removing changes the saved look, so a look this window was opened with stops overriding it,
// exactly as a choice from the grid does.
async function releaseViewerLook(app) {
  if (app.store.viewer?.look == null) return;
  await patchOwnViewer(app, { look: null }, createOperation({ method: "PATCH", path: "/viewer", body: { look: null } }));
}

function confirmRemoveLook(app, look) {
  const name = app.language === "es" ? look.name?.es : look.name?.en;
  confirmModal(app.root.ownerDocument, {
    title: text(app.language, "removeLookTitle", { name: name || look.id }),
    body: text(app.language, app.look === look.id ? "removeLookInUse" : "removeLookBody", { name: name || look.id }),
    confirm: text(app.language, "removeLook"),
    cancel: text(app.language, "cancel"),
    onConfirm: () => removeTheme(app, look),
  });
}

async function removeTheme(app, look) {
  const pending = app.activity?.get("settings");
  if (pending?.phase === "pending") await pending.promise.catch(() => {});
  await track(app, "settings", text(app.language, "removeLook"), async () => {
    const body = { confirmed: true };
    const revision = app.store.settings?.revision;
    if (typeof revision === "string") body.expectedRevision = revision;
    const operation = createOperation({ method: "DELETE", path: "/settings/looks/:lookId", params: { lookId: look.id }, body });
    const result = await request(app.api, "DELETE", operation.path, { operation });
    if (Array.isArray(result.data.looks)) app.importedLooks = result.data.looks;
    if (app.store.settings) {
      app.store.settings.settings = result.data.settings;
      app.store.settings.revision = result.data.revision;
      if (Array.isArray(result.data.looks)) app.store.settings.looks = result.data.looks;
    }
    await releaseViewerLook(app);
    if (!app.queuedSetting) applyChoice(app, presentation(app.store.viewer, result.data.settings));
    const name = app.language === "es" ? look.name?.es : look.name?.en;
    app.lookNotice = result.data.fellBack && !app.queuedSetting ? text(app.language, "lookRemoved", { name: name || look.id }) : "";
    app.lookError = "";
  });
}

function chooseSetting(app, patch) {
  // A choice made while another is saving waits for it, then saves; the last choice wins.
  if (Object.hasOwn(patch, "look")) app.lookNotice = "";
  const current = app.activity?.get("settings");
  if (current?.phase === "pending") {
    app.queuedSetting = { ...(app.queuedSetting ?? {}), ...patch };
    return current.promise.catch(() => {}).then(() => {
      const next = app.queuedSetting;
      app.queuedSetting = null;
      return next ? chooseSetting(app, next) : undefined;
    });
  }
  let saved = null;
  let viewerOperation = null;
  return track(app, "settings", text(app.language, "savingSetting"), async (record) => {
    try {
      if (!saved) {
        const retained = await reuseOrReconcile(app, record, "PATCH", "/settings", (operation) => sameSettingsChoice(operation, patch));
        const revision = app.store.settings?.revision ?? null;
        saved = await saveSettings(app.api, revision, patch, retained);
        record.operation = saved.operation;
        if (Object.hasOwn(patch, "sendToAgent") && homeState(app).sendToAgentChoice === patch.sendToAgent) homeState(app).sendToAgentChoice = null;
        applySettingsResult(app, saved);
      }
      const overrides = Object.fromEntries(Object.keys(patch)
        .filter(key => app.store.viewer?.[key] != null)
        .map(key => [key, null]));
      if (viewerOperation || Object.keys(overrides).length > 0) {
        viewerOperation ??= createOperation({ method: "PATCH", path: "/viewer", body: overrides });
        await patchOwnViewer(app, overrides, viewerOperation);
      }
      return saved;
    } catch (error) {
      if (saved && viewerOperation) error.operation = saved.operation;
      if (error?.operation) record.operation = error.operation;
      if (error.code === "revision_conflict") {
        try {
          const latest = await request(app.api, "GET", "/settings");
          applySettingsRead(homeState(app), latest.data);
          app.store.settings = latest.data;
        } catch {
          // The visible error remains the conflict.
        }
      }
      throw error;
    }
  }).catch((error) => noteAction(app, error, "settings"));
}

function sameSettingsChoice(operation, patch) {
  const body = operation?.body ?? {};
  return ["look", "language", "sendToAgent"].every((key) => (key in patch) === (key in body) && (!(key in patch) || patch[key] === body[key]));
}

async function reuseOrReconcile(app, record, method, path, sameAttempt) {
  const pending = app.api.uncertain.has(record.operation?.id) ? record.operation : findUncertain(app.api, method, path);
  if (!pending || pending.method !== method || pending.path !== path || !app.api.uncertain.has(pending.id)) return null;
  if (sameAttempt(pending)) return pending;
  try {
    const result = await request(app.api, pending.method, pending.path, { operation: pending });
    result.operation = pending;
    applyMutationResult(app, pending, result);
  } catch (error) {
    if (error && typeof error === "object" && error.operation == null) error.operation = pending;
    throw error;
  }
  if (record.operation === pending) record.operation = null;
  return null;
}

function findUncertain(api, method, path) {
  for (const entry of api.uncertain?.values?.() ?? []) {
    const operation = entry?.operation;
    if (operation?.method === method && operation.path === path) return operation;
  }
  return null;
}

function samePayload(left, right) {
  return JSON.stringify(canonicalPayload(left ?? null)) === JSON.stringify(canonicalPayload(right ?? null));
}

function canonicalPayload(value) {
  if (Array.isArray(value)) return value.map(canonicalPayload);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalPayload(value[key])]));
  }
  return value;
}

function applySettingsResult(app, result) {
  app.store.settings.settings = result.data.settings;
  app.store.settings.revision = result.data.revision;
  const home = homeState(app);
  applySettingsRead(home, app.store.settings);
  applyChoice(app, presentation(app.store.viewer, result.data.settings));
}

function applyMutationResult(app, operation, result) {
  if (operation.path === "/settings") applySettingsResult(app, result);
}

function settle(app, key, label, work, onError = null) {
  return track(app, key, label, work, onError).catch((error) => {
    if (onError) onError(error);
    else noteAction(app, error, key);
  });
}

function track(app, key, label, work, onError = null) {
  if (!app.activity) app.activity = new Map();
  const previous = app.activity.get(key);
  return runAction(app.activity, key, {
    label,
    work: (record) => waitForActivity(app, record, work, previous),
    render(record) {
      record.action = label;
      if (!record.scope) record.scope = noteScope(app);
      if (record.phase === "success") clearMatchedError(app, key);
      record.retry = () => track(app, key, label, work, onError).catch((error) => {
        if (onError) onError(error);
        else noteAction(app, error, key);
      });
      const paint = () => {
        if (!app.disposed && app.layout !== "unknown") renderShell(app);
      };
      if (app.rendering) queueMicrotask(paint);
      else paint();
    },
  });
}

function waitForActivity(app, record, work, previous) {
  record.startedAt = app.api.now();
  record.elapsed = 0;
  const running = previous?.localPending ? previous.localWork : Promise.resolve().then(() => work(record));
  record.localWork = running;
  record.localPending = true;
  let deadline;
  let tick;
  const waiting = new Promise((_, reject) => {
    record.cancel = () => reject(new ApiError(0, "wait_canceled", "The local wait was canceled."));
    deadline = setTimeout(() => reject(new ApiError(0, "timeout", "The request timed out.")), 30000);
    const update = () => {
      record.elapsed = Math.max(0, Math.floor((app.api.now() - record.startedAt) / 1000));
      if (!app.disposed && record.phase === "pending") renderShell(app);
      tick = setTimeout(update, 1000);
      tick.unref?.();
    };
    tick = setTimeout(update, 1000);
    tick.unref?.();
    deadline.unref?.();
  });
  running.then((result) => {
    record.localPending = false;
    if (app.activity.get(record.key) === record && record.phase === "error" && ["wait_canceled", "timeout"].includes(record.error?.code)) {
      record.phase = "success";
      record.result = result;
      record.error = null;
      clearMatchedError(app, record.key);
      if (!app.disposed) renderShell(app);
    }
  }, (error) => {
    record.localPending = false;
    if (error?.operation) record.operation = error.operation;
  });
  return Promise.race([running, waiting]).finally(() => {
    clearTimeout(deadline);
    clearTimeout(tick);
    record.cancel = null;
  });
}

function activityMessage(app, records) {
  const list = Array.isArray(records) ? records : [records];
  const record = list[0];
  const code = record?.error?.code;
  const known = Boolean(code && Object.hasOwn(ACTION_COPY, code) && ACTION_COPY[code] !== "actionFailed");
  const cause = known ? `${actionText(app.language, code, { machine: record.error?.details?.machine ?? "" })} ` : "";
  if (list.length > 1) return text(app.language, "activityFailedMany", { count: list.length, cause });
  const action = String(record?.action || record?.label || "").replace(/[.\s]+$/, "");
  if (!action) return `${cause}${text(app.language, "actionFailed")}`.trim();
  return text(app.language, "activityFailed", { action, cause });
}

function activityPending(app, key) {
  return app.activity?.get(key)?.phase === "pending";
}

function chatWrapper(key) {
  return key.startsWith('open-chat:') || key.startsWith('direct:') || key === 'group-chat' || key.startsWith('group-chat:');
}

function activityNotices(records) {
  const loadingChat = records.some(record => record.phase === 'pending' && record.key.startsWith('chat-load:'));
  if (!loadingChat) return records;
  return records.filter(record => record.phase !== 'pending' || !chatWrapper(record.key));
}

// Loads and answers that already have their own progress are not slow requests.
function quietActivity(key, records = []) {
  const name = String(key ?? '');
  if (name.startsWith('chat-load:') && records.some(record => record.phase === 'pending' && /^(?:open-chat:|direct:)/.test(record.key))) return false;
  return /^(?:chat-load:|inspector:|group-chat(?::|$)|catalog:|direct:|open-chat:|waiting:|read:|approval:|task:|grant:|undo:|cancel-start:|changes:|editor:|library:)/.test(name);
}

function activityAnnouncement(app, record) {
  const seconds = Number(record.elapsed) || 0;
  const waiting = seconds >= 1 ? `. ${sendText(app, 'waiting', { seconds })}` : '';
  // Labels are sentences that already end in a period; the joining period is not doubled.
  return `${String(record.label ?? '').replace(/\.\s*$/, '')}. ${sendText(app, 'takingLonger')}${waiting}`;
}

// The polite region announces a slow request once. A tick that only advances the seconds must not replace it,
// or a screen reader speaks every second. The first reading can precede one second and has no count; the first
// reading that includes a count is the one that stays. The visible notice keeps updating on its own.
function stableActivityAnnouncement(app, record) {
  const next = activityAnnouncement(app, record);
  const frozen = record.announced;
  if (typeof frozen === 'string' && (/\d+ s/.test(frozen) || !/\d+ s/.test(next))) return frozen;
  record.announced = next;
  return next;
}

function composerField(shell) {
  for (const panel of shell.querySelectorAll?.('.chat-panel') ?? []) {
    const field = [...(panel.children ?? [])].find(child => String(child.className ?? '').split(/\s+/).includes('field'));
    if (field) return field;
  }
  return null;
}

function placeBefore(anchor, node) {
  const parent = anchor?.parentNode ?? anchor?.parent;
  if (!parent?.children) return false;
  const kids = [...parent.children];
  const index = kids.indexOf(anchor);
  for (const kid of kids) kid.remove();
  parent.append(...(index < 0 ? [...kids, node] : [...kids.slice(0, index), node, ...kids.slice(index)]));
  return true;
}

// A finished item stays in the corner this long, then only in the bell's list.
const QUEUE_DONE_SHOWN_MS = 4000;

function queueStateText(app, item) {
  if (item.state === 'running' && item.progress?.total) return text(app.language, 'queueProgress', { done: item.progress.done, total: item.progress.total });
  return text(app.language, { waiting: 'queueWaiting', running: 'queueRunning', done: 'queueDone', failed: 'queueFailed' }[item.state]);
}

function queueCard(app, item) {
  const document = app.root.ownerDocument;
  const card = element(document, 'div', { class: `queue-item is-${item.state}`, 'data-queue-item': item.id, 'data-queue-state': item.state, role: item.state === 'failed' ? 'alert' : 'status' },
    element(document, 'div', { class: 'queue-head' }, element(document, 'strong', { class: 'queue-label', text: item.label }), element(document, 'span', { class: 'queue-state', text: queueStateText(app, item) })));
  if (item.state === 'running' || item.state === 'waiting') {
    const total = item.progress?.total, done = item.progress?.done ?? 0;
    const fill = element(document, 'span', { class: 'queue-fill' });
    if (total) fill.style.width = `${Math.max(4, Math.round((done / total) * 100))}%`;
    card.append(element(document, 'div', { class: `queue-bar${total && item.state === 'running' ? '' : ' is-indeterminate'}${item.state === 'waiting' ? ' is-waiting' : ''}`, role: 'progressbar', 'aria-label': item.label,
      ...(total ? { 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(done) } : {}) }, fill));
  }
  // A job over several things says how each one went.
  if (item.results?.length) {
    card.append(element(document, 'ul', { class: 'queue-results' }, item.results.map(result => element(document, 'li', { class: `is-${result.state}`, 'data-queue-result': result.state },
      element(document, 'span', { text: result.name }),
      element(document, 'span', { text: result.state === 'failed' ? `${text(app.language, 'queueFailed')}: ${actionText(app.language, result.code)}`
        : text(app.language, result.state === 'done' ? 'queueDone' : 'queueWaiting') })))));
  }
  if (item.state === 'failed') {
    const partial = item.progress?.total > 1 ? `${text(app.language, 'queueProgress', { done: item.progress.done, total: item.progress.total })}. ` : '';
    card.append(element(document, 'p', { class: 'queue-error', text: partial + actionText(app.language, item.error?.code) }),
      element(document, 'div', { class: 'queue-actions' },
        element(document, 'button', { type: 'button', class: 'btn primary', 'data-action': 'queue-retry', text: text(app.language, 'retry'), onclick: () => app.queue.retry(item.id) }),
        element(document, 'button', { type: 'button', class: 'btn quiet', 'data-action': 'queue-dismiss', text: text(app.language, 'close'), onclick: () => app.queue.dismiss(item.id) })));
  }
  return card;
}

// The corner shows what runs, waits or failed, and what just finished; the bell opens the whole list.
function paintQueue(app, shell) {
  if (!app.queue || app.layout === 'phone') return;
  const document = app.root.ownerDocument, now = app.api.now();
  const items = app.queue.items;
  if (app.queuePanelOpen) {
    const panel = element(document, 'section', { class: 'queue-panel', 'data-queue-panel': 'true', role: 'dialog', 'aria-label': text(app.language, 'queueTitle') },
      element(document, 'header', { class: 'queue-panel-head' }, element(document, 'h2', { text: text(app.language, 'queueTitle') }),
        element(document, 'button', { type: 'button', class: 'btn quiet', 'data-action': 'close-queue', text: text(app.language, 'close'), onclick: () => { app.queuePanelOpen = false; renderShell(app); } })));
    if (!items.length) panel.append(element(document, 'p', { class: 'queue-empty', text: text(app.language, 'queueEmpty') }));
    for (const item of [...items].reverse()) panel.append(queueCard(app, item));
    if (items.some(item => ['done', 'failed'].includes(item.state))) panel.append(element(document, 'button', { type: 'button', class: 'btn ghost', 'data-action': 'queue-clear', text: text(app.language, 'queueClear'), onclick: () => app.queue.clearFinished() }));
    shell.append(panel);
    return;
  }
  const shown = items.filter(item => item.state !== 'done' || now - (item.endedAt ?? now) < QUEUE_DONE_SHOWN_MS);
  if (!shown.length) return;
  // A finished item leaves the corner on its own.
  const leaving = shown.filter(item => item.state === 'done').map(item => (item.endedAt ?? now) + QUEUE_DONE_SHOWN_MS - now);
  if (leaving.length) {
    clearTimeout(app.queueTimer);
    app.queueTimer = setTimeout(() => { if (!app.disposed) renderShell(app); }, Math.max(50, Math.min(...leaving) + 20));
    app.queueTimer.unref?.();
  }
  const stack = element(document, 'div', { class: 'queue-stack', 'data-queue-stack': 'true' });
  const visible = shown.slice(-3);
  for (const item of visible) stack.append(queueCard(app, item));
  if (shown.length > visible.length) stack.prepend(element(document, 'button', { type: 'button', class: 'btn quiet queue-more', 'data-action': 'open-queue',
    text: text(app.language, 'queueMore', { count: shown.length - visible.length }), onclick: () => { app.queuePanelOpen = true; renderShell(app); } }));
  shell.append(stack);
  // Activity and the toasts share the bottom right: when a toast shows (the removal's result with Undo, for one), Activity
  // stands above it instead of over it.
  const toasts = shell.querySelector?.('[data-activity-region]')?.getBoundingClientRect?.();
  const view = document.defaultView;
  if (toasts?.height && view?.innerHeight) Object.assign(stack.style, { bottom: `${Math.max(46, Math.round(view.innerHeight - toasts.top + 8))}px`,
    right: `${Math.round(view.innerWidth - toasts.right)}px`, width: `${Math.round(toasts.width)}px` });
}

const SLOW_NOTICE_S = 5;

function deletionRunning(app) {
  return Boolean(app.queue?.items.some(item => item.state === 'running' && ['delete', 'undo'].includes(item.kind)));
}

const TRANSIENT_CODES = new Set(['timeout', 'service_unavailable', 'request_rate_limited', 'closed']);
function transientFailure(error) {
  return Boolean(error) && (TRANSIENT_CODES.has(String(error.code)) || error.name === 'TypeError' || (error.status === 0 && !error.code));
}
function serviceDown(app) {
  return Boolean(app.serviceStopped || app.recoveryError || ['connecting', 'reconnecting', 'error'].includes(app.store.stream?.state));
}
// When the live connection comes back, what failed because the service did not answer is asked again by itself.
function retryTransient(app) {
  // Only reads are asked again here; a write the service may have applied is replayed under its own identity by recheckTracked.
  for (const record of [...(app.activity?.values() ?? [])]) if (record.phase === 'error' && transientFailure(record.error) && !record.operation && !record.error?.operation) record.retry?.();
  if (app.startError && transientFailure(app.startError)) loadStartReports(app);
}

// Toasts (B21c, board frames 13.5 to 13.7): a passing result, a request still waiting, or an error one action can fix, bottom
// right, newest at the bottom, up to three. A result leaves after 6 s; an error stays until it is retried or closed.
function paintActivity(app, shell) {
  const here = noteScope(app);
  const t = (key, values) => text(app.language, key, values);
  const scoped = [...(app.activity?.values() ?? [])].filter((record) => (record.scope ?? here) === here);
  const records = activityNotices(scoped);
  // A request is only "taking longer than usual" once it really is: before SLOW_NOTICE_S the button's own loader says it is working.
  const pending = records.filter((record) => record.phase === "pending" && !quietActivity(record.key, scoped) && (Number(record.elapsed) || 0) >= (app.slowNoticeAfterS ?? SLOW_NOTICE_S));
  // While the service is unreachable its banner speaks for every request that failed for that reason; they are retried by
  // themselves when it answers again, instead of each asking for its own Retry.
  const failed = records.filter((record) => record.phase === "error" && !(serviceDown(app) && transientFailure(record.error)));
  const document = app.root.ownerDocument, now = app.api.now();
  const toasts = (app.resultToasts ?? []).map(toast => resultToast(app, t, toast));
  // The outcome of a Settings action: a result leaves on its own, a failure stays until closed.
  if (outcomeVisible(app) && app.actionScope === "settings") {
    const error = app.actionTone === "error";
    const undo = !error && app.actionUndo ? { id: "settings-undo", label: t("undo"), icon: "undo", className: "btn ghost nb-act", run: () => app.actionUndo?.undo() } : null;
    toasts.push({ key: "settings-note", tone: error ? "error" : "result", at: app.actionAt ?? now, until: (app.actionAt ?? now) + 6000, title: app.actionNote,
      detail: !error && typeof app.actionDetail === "function" ? app.actionDetail(app.language) : "", action: undo,
      attributes: { "data-settings-toast": "true", "data-action-note": "true" }, className: "settings-toast",
      onClose: () => { app.actionNote = null; app.actionBuild = null; app.actionScope = null; app.actionUndo = null; app.actionDetail = null; renderShell(app); } });
  }
  // What the first reads could not load: one Retry reads them again.
  if (app.startError && !failedCauses(app).has(String(app.startError.code ?? 'unknown')) && !(serviceDown(app) && transientFailure(app.startError))) {
    toasts.push({ key: "start-error", tone: "error", title: startErrorText(app), className: "notice notice-error", attributes: { "data-start-error": "true" },
      action: { id: "retry-start-reports", label: startText(app.language, 'retry'), className: "btn o-btn nb-act", run: async () => { await loadStartReports(app); settleOnboarding(app); } } });
  }
  // Several slow requests are one toast: it counts from the one waiting longest and Cancel stops them all.
  if (pending.length) {
    const lead = pending.reduce((first, record) => ((Number(record.elapsed) || 0) > (Number(first.elapsed) || 0) ? record : first), pending[0]);
    toasts.push({ key: "slow", tone: "slow", title: sendText(app, "takingLonger"), detail: (Number(lead.elapsed) || 0) >= 1 ? sendText(app, "waiting", { seconds: lead.elapsed }) : "",
      className: "slow-notice", attributes: { "data-activity": pending[0].key, "data-pending-count": String(pending.length) },
      action: { id: "cancel-activity", label: text(app.language, "cancel"), className: "btn ghost nb-act", attributes: { "data-activity": pending[0].key }, run: () => { for (const record of pending) record.cancel?.(); } } });
  }
  // One failure is one toast per cause with one Retry, however many requests failed the same way.
  const causes = new Map();
  for (const record of failed) {
    const cause = String(record.error?.code ?? "unknown");
    causes.set(cause, [...(causes.get(cause) ?? []), record]);
  }
  for (const group of causes.values()) {
    toasts.push({ key: "error:" + group[0].key, tone: "error", title: activityMessage(app, group), titleAttributes: { "data-activity": group[0].key }, className: "notice notice-error",
      attributes: { "data-activity-count": String(group.length) },
      action: { id: "retry-activity", label: text(app.language, "retry"), className: "btn o-btn nb-act", attributes: { "data-activity": group[0].key },
        run: () => Promise.all([...group.map((record) => record.retry?.()), ...(app.startError && String(app.startError.code ?? "unknown") === String(group[0].error?.code ?? "unknown") ? [loadStartReports(app)] : [])]) },
      // A failure the person has seen can be closed; it never stays on screen over what is behind it.
      closeAction: "dismiss-activity", closeClass: "notice-close", closeAttributes: { "data-activity": group[0].key },
      onClose: () => { for (const record of group) app.activity?.delete(record.key); if (!app.disposed) renderShell(app); } });
  }
  const shown = liveToasts(toasts, now);
  if (!shown.length) return;
  if (pending.length) shell.setAttribute("aria-busy", "true");
  const region = element(document, "div", { class: "activity notice-area nb-toasts", "data-activity-region": "true", "data-overlay": "true" });
  for (const toast of shown) region.append(renderToast(document, toast, { language: app.language }));
  shell.append(region);
}


function renderFooter(app, t) {
  const document = app.root.ownerDocument;
  const machine = app.store.settings?.service?.machine ?? app.store.view?.mind?.machine ?? "";
  const syncState = app.settingsSync?.state ?? (app.store.settings?.service?.syncState === "error" ? "error" : app.sync);
  const syncKey = syncCopy(syncState);
  const time = formatClock(app.language, app.store.readAt);
  // Sync shows only when it is doing something or needs attention; a saved, idle M1ND says nothing extra.
  // A pending sync that already shows its count of waiting changes needs no second line.
  const quietSync = ['local', 'idle', 'published', undefined, null].includes(syncState) || syncKey === 'syncLocal'
    || (syncState === 'pending' && Number.isInteger(app.settingsSync?.pendingChanges));
  const serviceText = app.serviceStopped ? recoveryText(app, 'stopped', { machine }) : ['connecting', 'reconnecting'].includes(app.store.stream?.state) ? t('reconnecting') : t("serviceRunning", { machine });
  const serviceState = app.serviceStopped ? 'out' : ['connecting', 'reconnecting'].includes(app.store.stream?.state) ? 'waiting' : 'working';
  const machines = element(document, "span", { class: "foot-machines" });
  for (const item of app.store.view?.machines ?? []) {
    const seen = item.heartbeatAt ? formatClock(app.language, item.heartbeatAt) : '';
    machines.append(element(document, "span", { class: "foot-machine", "data-machine": item.id, "data-answers": String(item.answers !== false) },
      icon(document, item.id === machine ? "map" : "phone"),
      element(document, "span", { text: item.answers === false ? t("machineNotAnswering", { machine: item.id }) : t("machineSeen", { machine: item.id, time: seen }).trim() })));
  }
  const footer = element(document, "footer", { class: "foot" },
    element(document, "span", { class: "foot-service", "data-service-machine": machine },
      element(document, "span", { class: "status-dot", "data-status": serviceState, "aria-hidden": "true" }),
      element(document, "span", { text: serviceText })),
    quietSync ? null : element(document, "span", { "data-sync": syncState ?? "", "data-pending": String(app.settingsSync?.pendingChanges ?? ""), text: t(syncKey) }),
    time ? element(document, "span", { class: "foot-read", text: t("lastRead", { time }) }) : null,
    machines,
  );
  if (Number.isInteger(app.settingsSync?.pendingChanges)) {
    footer.append(element(document, "span", { "data-pending-changes": String(app.settingsSync.pendingChanges), text: cardinal(app.language, "pendingChanges", app.settingsSync.pendingChanges) }));
  }
  const stream = app.store.stream;
  if (stream?.state === "connecting" || stream?.state === "reconnecting") footer.append(progressMark(document, t("reconnecting"), { "data-stream": stream.state }));
  if (stream?.state === "error") {
    if (stream.error === "reconnect_exhausted") footer.append(element(document, "p", { "data-stream": "stopped", text: t("streamStopped") }));
    footer.append(element(document, "button", {
      type: "button",
      class: "btn",
      "data-action": "retry-stream",
      "data-stream": "error",
      text: t("retry"),
      onclick: () => app.recovery && !app.api.token ? recoverSession(app) : startServiceStream(app),
    }));
  }
  return footer;
}

// ---- the phone page (B21e, board frames 15.17 to 15.28): Chats and Waiting, rooms as rows, a conversation with its header and its
// way back, its asks and its state line, Waiting with what the computer answers said on its row, and the no-connection banner.
function phoneConversationOpen(app) {
  return app.layout === 'phone' && app.mode !== 'waiting' && Boolean(app.thread?.chat || app.store.selected.unitId || app.store.selected.groupId);
}

function phoneSubject(app) {
  const members = app.thread?.chat?.kind === 'direct' ? app.thread.chat.members ?? [] : [];
  return unitById(app, app.store.selected.unitId) ?? unitById(app, members.find(id => id !== 'root:master')) ?? null;
}

function phoneBack(app) {
  app.thread = null;
  app.store.selected.unitId = null; app.store.selected.chatId = null; app.store.selected.groupId = null;
  app.pendingChat = null;
  renderShell(app);
  app.root.querySelector('[data-conversation]')?.focus?.();
}

function phoneOffline(app) {
  const offline = app.store.stream?.state === 'error' || app.root.ownerDocument.defaultView?.navigator?.onLine === false;
  if (!offline) { app.phoneOfflineSince = null; return false; }
  app.phoneOfflineSince ??= new Date(app.api.now()).toISOString();
  return true;
}

function phoneTop(app, t, counts) {
  const document = app.root.ownerDocument, language = app.language;
  const parts = [];
  if (phoneConversationOpen(app)) {
    const unit = phoneSubject(app), group = app.store.indexes.groups.get(app.store.selected.groupId);
    const name = unit ? unitDisplayName(unit) : displayName(group?.title ?? app.thread?.chat?.title) || '';
    const client = unit?.runsIn?.client ? (unit.runsIn.client === 'lyra' ? 'Local' : clientLabel(unit.runsIn.client, language)) : '';
    const where = unit?.machine ? (language === 'es' ? `en ${unit.machine}` : `on ${unit.machine}`) : '';
    parts.push(renderPhoneHeader(document, { language, avatar: icon(document, unit?.role === 'overseer' ? 'crown' : unit ? 'executor' : 'chats'), name,
      sub: [client, where].filter(Boolean).join(', '), onBack: () => phoneBack(app) }));
  } else {
    const waiting = app.asks ? app.asks.total ?? (app.asks.items ?? []).length : counts?.waiting ?? 0;
    parts.push(renderPhoneBar(document, { language, title: phoneText(language, app.mode === 'waiting' ? 'waiting' : 'chats'), waiting: app.mode === 'waiting' ? 0 : waiting,
      mark: brand(document).querySelector('.mark'), onWaiting: () => navigate(app, 'waiting') }));
  }
  if (phoneOffline(app)) parts.push(renderPhoneOffline(document, { language, host: app.store.view?.mind?.machine ?? '', since: app.phoneOfflineSince, onRetry: () => startServiceStream(app) }));
  return element(document, 'div', { class: 'ph-head', 'data-phone-head': phoneConversationOpen(app) ? 'chat' : app.mode === 'waiting' ? 'waiting' : 'chats' }, ...parts);
}

// What waits on the person, as the phone lists it: every ask, oldest first.
function phoneWaitingList(app, t) {
  const document = app.root.ownerDocument, language = app.language;
  if (!app.asks && !app.asksTicket) loadAsks(app);
  // A device asking to join waits on the computer that lets it in, the one this phone talks to.
  const items = (app.asks?.items ?? []).map(item => ({ ...item, machine: item.kind === 'join' || item.kind === 'phone' ? startMachine(app) ?? '' : item.machine ?? unitById(app, item.unitId)?.machine ?? '' }));
  const rows = phoneWaitingRows(items, { language, now: app.api.now(), titleOf: item => askRowTitle(app, t, item),
    nameOf: id => { const unit = unitById(app, id); return unit ? unitDisplayName(unit) : id ? readableIdentity(id, t('person')) : ''; } });
  return renderPhoneWaiting(document, { language, rows, onOpen: row => {
    app.mode = 'hierarchy'; app.tab = 'chats';
    openAskItem(app, row.item);
    takePendingChat(app);
    renderShell(app);
  } });
}

function phoneWorkspace(app, t, view, counts) {
  const document = app.root.ownerDocument, language = app.language;
  const open = phoneConversationOpen(app);
  const body = element(document, 'div', { class: 'workspace ph-body', 'data-phone-body': app.mode === 'waiting' ? 'waiting' : open ? 'chat' : 'chats' });
  if (app.mode === 'waiting') body.append(phoneWaitingList(app, t));
  else if (open) {
    const stage = element(document, 'section', { class: 'panel stage ph-chat' }, chatPanel(app, t));
    const selected = phoneSubject(app);
    if (app.phoneChatNote) stage.append(element(document, 'p', { 'data-phone-chat': 'required', text: t('desktopChatRequired') }));
    if (selected && app.inspectorData?.unitId === selected.id) {
      const host = element(document, 'div', { class: 'phone-cards', 'data-phone-cards': 'true' });
      for (const approval of app.inspectorData.approvals ?? []) {
        const card = renderWaitingRecord(app, t, { kind: 'approval', approval });
        card.setAttribute('data-phone-card', 'approval');
        host.append(card);
      }
      for (const task of (app.inspectorData.tasks ?? []).filter(task => task.status === 'review')) {
        const card = renderWaitingRecord(app, t, { kind: 'review', task });
        card.setAttribute('data-phone-card', 'review');
        host.append(card);
      }
      // What the computer answers says so in a plain sentence where its card would be.
      for (const item of (app.asks?.items ?? []).filter(item => item.unitId === selected.id && computerOnly(item) && computerOnly(item) !== 'other')) host.append(renderComputerOnly(document, language, computerOnly(item)));
      const transcript = stage.querySelector?.('.transcript');
      if (transcript) transcript.append(host); else stage.append(host);
    }
    body.append(stage);
  } else body.append(element(document, 'div', { class: 'ph-list', 'data-phone-list': 'true' }, desktopConversations(app)), phoneNote(document, language));
  return body;
}

function renderPhoneNav(app, t) {
  if (phoneConversationOpen(app)) return null;
  const view = app.store.view;
  // The phone counts what its Waiting lists: the asks, once each.
  const waiting = app.asks ? app.asks.total ?? (app.asks.items ?? []).length : view?.counts?.waiting ?? 0;
  return renderPhoneTabs(app.root.ownerDocument, { language: app.language, current: app.mode === 'waiting' ? 'waiting' : 'chats', waiting, onNavigate: mode => navigate(app, mode) });
}

function endPhoneAccess(app) {
  if (app.phoneEnded) return;
  clearCredentials(app.api);
  closeStream(app.api.live);
  clearTimeout(app.phoneExpiryTimer);
  for (const list of [app.unitList, app.chatList, app.waitingList]) {
    list?.controller?.abort();
    clearTimeout(list?.timer);
  }
  for (const controller of app.api.controllers) controller.abort();
  app.api.uncertain.clear();
  app.inspectorTicket = (app.inspectorTicket ?? 0) + 1;
  app.presentationTicket = (app.presentationTicket ?? 0) + 1;
  app.chatThreads?.clear();
  for (const value of Object.values(app.inputDrafts ?? {})) value?.clear?.();
  app.activity?.clear();
  app.store = { ...createStore(), audience: 'phone', signedOut: 410 };
  for (const key of ['unitList', 'chatList', 'waitingList', 'activeList', 'activeRows', 'activeHandlers', 'thread', 'inputDrafts', 'inspectorData', 'waitingRecord', 'pendingChat', 'actionNote', 'actionBuild', 'phoneCode']) app[key] = null;
  app.bootReading = false;
  app.bootFailed = false;
  app.phoneEnded = true;
}

function renderSignedOut(app) {
  const document = app.root.ownerDocument;
  const t = (key, variables) => text(app.language, key, variables);
  document.documentElement.lang = app.language;
  document.documentElement.dataset.look = app.look;
  paintLookTokens(app);
  document.documentElement.dataset.mode = 'phone';
  // A desktop window opened from the desktop icon that lost its session (a reload, for one) is not a phone: it is told how to
  // open the app again instead of asking the computer to let a phone in.
  if (/^\/gui\/[^/]+/.test(String(app.api.location?.pathname ?? ''))) {
    const gate = element(document, 'section', { class: 'gate desktop-gate', 'data-desktop-signed-out': 'true' });
    document.title = `${t('desktopReopenTitle')} · ONEM1ND`;
    gate.append(element(document, 'div', { class: 'phone-gate-content' }, brand(document).querySelector('.mark'),
      element(document, 'h1', { text: t('desktopReopenTitle') }), element(document, 'p', { role: 'status', text: t('desktopReopenBody') })));
    app.root.replaceChildren(gate);
    releaseBootstrapAnnouncement(app);
    return;
  }
  // A phone signs in only through the approved pairing (B21e): at the address Add a phone shows, or any other address of the home
  // network, it asks to connect, shows its code, and waits for the computer's answer. Nothing is typed on the phone.
  if (!app.phoneEnded) { renderPhoneAsk(app); return; }
  // Phone access ended (12 hours, or closed on the computer): the phone is paired again from the computer.
  const gate = element(document, "section", { class: "gate phone-gate", "data-phone-state": 'ended' });
  gate.append(element(document, 'header', { class: 'phone-status' }, element(document, 'span', { text: formatClock(app.language, app.api.now()) }), 'ONEM1ND'));
  const content = element(document, 'div', { class: 'phone-gate-content', id: 'phone-gate-workspace', tabindex: '-1' });
  gate.append(element(document, 'a', { class: 'skip', href: '#phone-gate-workspace', text: t('skipToContent'), onclick: () => content.focus() }));
  const stateIcon = icon(document, 'alert');
  stateIcon.querySelector('path').setAttribute('d', 'M3 9a15 15 0 0 1 18 0M6 12a10 10 0 0 1 12 0M9 15a5 5 0 0 1 6 0M12 18h.01');
  document.title = `${t('phoneAccessEnded')} · ONEM1ND`;
  content.append(element(document, 'div', { class: 'phone-state-icon' }, stateIcon),
    element(document, 'h1', { text: t('phoneAccessEnded') }), element(document, 'p', { text: t('phoneAccessEndedBody'), role: 'status' }));
  gate.append(content);
  app.root.replaceChildren(gate);
  releaseBootstrapAnnouncement(app);
}

// ---- a phone pairing as the same act as a computer joining (B21e, board frame 15.16): it asks, shows the code the computer shows,
// and is let in when the person approves it there. Nothing is typed on the phone.
const PHONE_POLL_MS = 2000;

function renderPhoneAsk(app) {
  const document = app.root.ownerDocument, language = app.language;
  const pair = app.phonePair ??= { state: 'asking', busy: false };
  if (pair.state === 'asking' && !pair.started) { pair.started = true; askFromPhone(app); }
  const now = app.api.now();
  clearTimeout(app.phonePairDeadline);
  const remaining = Date.parse(pair.expiresAt) - now;
  if (pair.state === 'waiting' && Number.isFinite(remaining)) {
    if (remaining <= 0) pair.state = 'expired';
    else {
      app.phonePairDeadline = setTimeout(() => {
        if (!app.disposed && app.phonePair === pair && pair.state === 'waiting') renderSignedOut(app);
      }, remaining);
      app.phonePairDeadline.unref?.();
    }
  }
  const gate = element(document, 'section', { class: 'gate phone-gate ph-pairing', 'data-phone-state': 'ask' });
  gate.append(element(document, 'header', { class: 'phone-status' }, element(document, 'span', { text: formatClock(language, now) }), 'ONEM1ND'));
  const content = element(document, 'div', { class: 'phone-gate-content', id: 'phone-gate-workspace', tabindex: '-1' },
    renderPhonePairing(document, { language, host: pair.host ?? '', verification: pair.verification ?? '', expiresAt: pair.expiresAt ?? null, state: pair.state, busy: pair.busy,
      mark: brand(document).querySelector('.mark'), onCancel: () => cancelPhoneAsk(app), onAgain: () => { app.phonePair = { state: 'asking', busy: false }; renderSignedOut(app); } }));
  document.title = `${content.querySelector('h1').textContent} · ONEM1ND`;
  gate.append(content);
  app.root.replaceChildren(gate);
  releaseBootstrapAnnouncement(app);
}

async function askFromPhone(app) {
  const pair = app.phonePair;
  try {
    const result = await request(app.api, 'POST', '/auth/phone', { body: { action: 'ask' } });
    if (pair !== app.phonePair || pair.state !== 'asking' || pair.busy) return;
    const readAt = Date.parse(result.meta?.readAt), until = Date.parse(result.data.expiresAt);
    const expiresAt = Number.isFinite(readAt) && Number.isFinite(until) ? new Date(app.api.now() + until - readAt).toISOString() : result.data.expiresAt;
    Object.assign(pair, { state: 'waiting', id: result.data.id, poll: result.data.poll, verification: result.data.verification, expiresAt, host: result.data.host ?? '' });
    pollFromPhone(app);
  } catch (error) {
    if (pair !== app.phonePair || pair.state !== 'asking' || pair.busy) return;
    pair.state = error?.code === 'pairing_closed' ? 'closed' : 'failed';
  }
  if (!app.disposed && !app.api.token) renderSignedOut(app);
}

function pollFromPhone(app) {
  clearTimeout(app.phonePairTimer);
  app.phonePairTimer = setTimeout(async () => {
    const pair = app.phonePair;
    // The host may have approved just before expiry. Read its last answer even if the local deadline has passed.
    if (!pair || !['waiting', 'expired'].includes(pair.state) || pair.busy || app.disposed) return;
    try {
      const result = await request(app.api, 'POST', '/auth/phone', { body: { action: 'poll', id: pair.id, poll: pair.poll } });
      if (pair !== app.phonePair || !['waiting', 'expired'].includes(pair.state) || pair.busy || app.disposed) return;
      const answer = result.data;
      if (answer.state === 'approved' && answer.token) {
        clearTimeout(app.phonePairDeadline);
        app.phonePair = null; app.api.homeReadAt = Date.parse(result.meta?.readAt ?? '') || app.api.now();
        await bootSession(app, { token: answer.token, audience: 'phone', expiresAt: answer.expiresAt, capabilities: answer.capabilities ?? [] });
        return;
      }
      if (answer.state !== 'pending') { pair.state = answer.state === 'approved' ? 'failed' : answer.state; renderSignedOut(app); return; }
    } catch (error) {
      if (pair !== app.phonePair || !['waiting', 'expired'].includes(pair.state) || pair.busy || app.disposed) return;
      if (error?.status === 401 || error?.status === 404) { pair.state = 'expired'; renderSignedOut(app); return; }
    }
    if (pair.state === 'waiting') pollFromPhone(app);
  }, PHONE_POLL_MS);
  app.phonePairTimer.unref?.();
}

async function cancelPhoneAsk(app) {
  const pair = app.phonePair;
  if (!pair) return;
  clearTimeout(app.phonePairTimer);
  pair.busy = true; renderSignedOut(app);
  try { if (pair.id) await request(app.api, 'POST', '/auth/phone', { body: { action: 'cancel', id: pair.id, poll: pair.poll } }); } catch { /* the request ends on its own */ }
  pair.busy = false; pair.state = 'cancelled';
  renderSignedOut(app);
}

// Nothing listening answers at once with a refused connection; a service that is up answers anything, slowly or not.
async function probeServiceStopped(app, error) {
  if (error instanceof ApiError && error.code !== "timeout") return false;
  if (!(error instanceof ApiError)) return true;
  try {
    await app.api.fetch(`${app.api.location.origin}/`, { method: "HEAD", cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(3000) });
    return false;
  } catch (probe) {
    return probe?.name !== "AbortError" && probe?.name !== "TimeoutError";
  }
}

function renderFailure(app, error) {
  if (app.layout === 'desktop' && app.store.snapshotReady && app.recovery) {
    app.recoveryError = error;
    verifyServiceStatus(app);
    renderShell(app);
    return;
  }
  if (app.layout !== "phone" && app.api.token) {
    app.bootFailed = true;
    app.bootError = error;
    app.bootStopped = false;
    probeServiceStopped(app, error).then((stopped) => {
      if (stopped && !app.disposed && app.bootFailed && app.bootError === error) { app.bootStopped = true; renderShell(app); }
    });
    renderShell(app);
    releaseBootstrapAnnouncement(app, openingText(app, "failure"));
    return;
  }
  const document = app.root.ownerDocument;
  const key = error?.status === 401 || error?.status === 410 ? "sessionExpired" : "unavailable";
  const message = text(app.language, key);
  app.root.replaceChildren(element(document, "section", { class: "gate" },
    element(document, "h2", { text: message }),
    element(document, "button", {
        type: "button",
        class: "btn",
        text: text(app.language, "retry"),
        onclick: () => {
          if (app.api?.token && !app.api.closed) resumeBoot(app);
          else {
            dispose(app);
            mount(app.root);
          }
        },
    }),
  ));
  if (document.body?.append) {
    try {
      showError(document, { title: text(app.language, "unavailable"), message: text(app.language, key), close: text(app.language, "close") });
    } catch {
      // The status region already reports the failure when a dialog cannot open.
    }
  }
  releaseBootstrapAnnouncement(app, message);
}

const BOOTSTRAP_ANNOUNCEMENTS = new Set(["Loading.", "Cargando.", "Reading the M1ND.", "Leyendo la M1ND."]);

function renderStatus(app, key) {
  if (app.api.token && app.layout !== "phone") {
    app.bootReading = true;
    app.bootstrapAnnouncement = openingText(app, "reading");
    renderShell(app);
    ensureLive(app);
    app.liveStatus.textContent = app.bootstrapAnnouncement;
    app.liveError.textContent = "";
    return;
  }
  const document = app.root.ownerDocument;
  const label = text(app.language, key);
  app.bootstrapAnnouncement = label;
  app.root.replaceChildren(element(document, "p", { id: "status", role: "status" }, progressMark(document, label)));
  ensureLive(app);
  app.liveStatus.textContent = label;
  app.liveError.textContent = "";
}

function releaseBootstrapAnnouncement(app, failureText = null) {
  ensureLive(app);
  const status = app.liveStatus?.textContent ?? "";
  if (BOOTSTRAP_ANNOUNCEMENTS.has(status) || (app.bootstrapAnnouncement && status === app.bootstrapAnnouncement)) {
    app.liveStatus.textContent = "";
  }
  app.bootstrapAnnouncement = null;
  if (failureText != null && app.liveError) app.liveError.textContent = failureText;
}

function viewTitle(app, t) {
  if (app.mode === "waiting") return t("waiting");
  if (app.layout === "phone" && app.tab === "chats") return app.thread?.chat?.title || t("chats");
  return t(app.mode === "document" ? "voidMode" : app.mode);
}

function attached(node) {
  return Boolean(node) && node.isConnected !== false && node.parentNode != null;
}

function placeLive(document, body, current, attributes) {
  if (attached(current)) return current;
  const found = body.querySelector?.(`[data-live='${attributes["data-live"]}']`);
  if (attached(found)) return found;
  const node = element(document, "div", attributes);
  body.append(node);
  return node;
}

function ensureLive(app) {
  const document = app.root.ownerDocument;
  const body = document.body;
  app.liveStatus = placeLive(document, body, app.liveStatus, {
    id: "live-status",
    class: "live",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
    "data-live": "status",
  });
  app.liveError = placeLive(document, body, app.liveError, {
    id: "live-error",
    class: "live",
    role: "alert",
    "aria-live": "assertive",
    "aria-atomic": "true",
    "data-live": "error",
  });
}

function outcomeVisible(app) {
  if (!app.actionNote) return false;
  return (app.actionScope ?? noteScope(app)) === noteScope(app);
}

function releaseSettledAction(app) {
  const chatId = app.thread?.chat?.id;
  const chatFailed = (app.thread?.messages ?? []).some((message) => message.failed);
  if (chatId && app.thread.error == null && !chatFailed && app.actionKey === `chat:${chatId}`) {
    clearMatchedError(app, `chat:${chatId}`);
  }
}

function syncLiveRegions(app) {
  releaseSettledAction(app);
  ensureLive(app);
  const visible = outcomeVisible(app);
  // Like the visible notice, the polite region speaks of a request only once it is really slow; the Overseer's
  // conversation loading on every opening is not announced as taking longer than usual.
  const pending = activityNotices([...(app.activity?.values() ?? [])].filter(record => record.phase === "pending" && (record.scope ?? noteScope(app)) === noteScope(app)
    && (Number(record.elapsed) || 0) >= (app.slowNoticeAfterS ?? SLOW_NOTICE_S)));
  const status = pending.length ? pending.map(record => stableActivityAnnouncement(app, record)).join(" ")
    : visible && app.actionTone !== "error" ? app.actionNote : "";
  const error = visible && app.actionTone === "error" ? app.actionNote : "";
  if (app.liveStatus.textContent !== status) app.liveStatus.textContent = status;
  if (app.liveError.textContent !== error) app.liveError.textContent = error;
}

function brand(document) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "mark");
  svg.setAttribute("viewBox", "0 0 56 48");
  svg.setAttribute("aria-hidden", "true");
  const one = document.createElementNS("http://www.w3.org/2000/svg", "path");
  one.setAttribute("class", "one");
  one.setAttribute("d", "M14 2 26 9 26 23 14 30 2 23 2 9 Z");
  const two = document.createElementNS("http://www.w3.org/2000/svg", "path");
  two.setAttribute("class", "two");
  two.setAttribute("d", "M30 18 42 25 42 39 30 46 18 39 18 25 Z");
  svg.append(one, two);
  return element(document, "div", { class: "brand" }, svg, element(document, "span", { class: "brand-name" }, element(document, "span", { text: "ONEM" }), element(document, "span", { class: "brand-one", text: "1" }), element(document, "span", { text: "ND" })));
}

function syncCopy(sync) {
  if (sync === "pending") return "syncPending";
  if (sync === "publishing") return "syncPublishing";
  if (sync === "published") return "syncPublished";
  if (sync === "paused") return "syncPaused";
  if (sync === "idle") return "syncIdle";
  if (sync === "error") return "syncError";
  return "syncLocal";
}


const SESSION_COPY = {
  queued: "sessionQueued",
  starting: "sessionStarting",
  started: "sessionStarted",
  failed: "sessionFailed",
  expired: "sessionRequestExpired",
  stopping: "sessionStopping",
  stopped: "sessionStopped",
  canceled: "startCanceled",
  canceling: "startCanceling",
};

const ACTION_COPY = {
  // Devices (B21e)
  put_out_unavailable: "devicePutOutUnavailable",
  put_out_self: "devicePutOutSelf",
  pairing_closed: "devicePairingClosed",
  home_closed: "devicePairingClosed",
  pairing_expired: "devicePairingExpired",
  pairing_changed: "devicePairingChanged",
  pairing_not_pending: "devicePairingExpired",
  pairing_unknown: "devicePairingExpired",
  relan_unavailable: "deviceNetworkUnavailable",
  enrollment_expired: "devicePairingExpired",
  enrollment_changed: "devicePairingChanged",
  enrollment_not_pending: "devicePairingExpired",
  resource_exists: "libraryDestinationExists",
  project_unavailable: "libraryProjectUnavailable",
  invalid_folder: "libraryInvalidFolder",
  folder_not_found: "libraryInvalidFolder",
  read_only_resource: "libraryReadOnly",
  import_unavailable: "moduleUnreadable",
  undo_expired: "libraryUndoExpired",
  invalid_lead: "invalidLead",
  machine_unavailable: "machineDown",
  note_required: "noteRequired",
  account_label_taken: "accountLabelTaken",
  revision_conflict: "revisionConflict",
  // Delete for good (the engine's refusals).
  session_running: "deleteSessionRunning",
  unit_has_reports: "deleteHasReports",
  cluster_has_children: "deleteHasChildren",
  configuration_changed: "settingsConfigurationChanged",
  phone_read_only: "phoneReadOnly",
  forbidden: "actionForbidden",
  always_unavailable: "alwaysUnavailable",
  approval_resolved: "approvalResolved",
  status_unchanged: "statusUnchanged",
  review_not_ready: "reviewNotReady",
  nothing_to_undo: "nothingToUndo",
  undo_conflict: "undoConflict",
  request_failed: "actionFailed",
  timeout: "requestTimeout",
  service_unavailable: "unavailable",
  mind_unavailable: "mindUnavailable",
  internal_error: "internalError",
  request_rate_limited: "requestLimited",
  message_rate_limited: "requestLimited",
  sync_rate_limited: "requestLimited",
  auth_rate_limited: "requestLimited",
  not_found: "missingRecord",
  invalid_body: "rejectedRequest",
  invalid_json: "rejectedRequest",
  unknown_field: "rejectedRequest",
  invalid_query: "rejectedRequest",
  invalid_cursor: "rejectedRequest",
  invalid_host: "rejectedRequest",
  invalid_path: "rejectedRequest",
  invalid_response: "rejectedRequest",
  method_not_allowed: "rejectedRequest",
  unsupported_media_type: "rejectedRequest",
  uri_too_long: "rejectedRequest",
  invalid_session: "sessionInvalid",
  stop_unavailable: "stopUnavailable",
  invalid_origin: "actionForbidden",
  loopback_only: "actionForbidden",
  peer_not_allowed: "actionForbidden",
  not_attached: "actionForbidden",
  home_expired: "homeExpired",
  approval_expired: "approvalExpired",
  body_too_large: "tooLarge",
  message_too_large: "tooLarge",
  view_too_large: "tooLarge",
  resource_too_large: "tooLarge",
  pack_too_large: "tooLarge",
};

const TASK_COPY = {
  open: "taskOpen",
  review: "taskReview",
  done: "taskDone",
  closed: "taskClosed",
};

// The note is a finished line, or a function of the language so the line is written again when the language changes.
function showOutcome(app, note, code = null, tone = "status", scope = null, key = null) {
  app.actionBuild = typeof note === "function" ? note : null;
  app.actionNote = app.actionBuild ? app.actionBuild(app.language) : note;
  app.actionUndo = null; app.actionDetail = null;
  app.actionCode = code;
  app.actionTone = tone;
  app.actionScope = scope ?? noteScope(app);
  app.actionKey = key;
  app.actionAt = app.api?.now?.() ?? Date.now();
  if (app.actionScope === "settings" && app.api) armToastExpiry(app);
}

function clearMatchedError(app, key) {
  if (!key || app.actionTone !== "error" || app.actionKey !== key) return;
  app.actionNote = null;
  app.actionBuild = null;
  app.actionCode = null;
  app.actionTone = null;
  app.actionScope = null;
  app.actionKey = null;
}

function noteScope(app) {
  if (embeddedName(app.mode)) return "embedded";
  if (app.mode === "settings") return "settings";
  return "unit";
}

function explain(app, key) {
  showOutcome(app, (language) => text(language, key), key);
  if (!app.disposed && app.layout !== "unknown") renderShell(app);
}

function actionText(language, code, values) {
  return text(language, ACTION_COPY[code] ?? "actionFailed", values);
}

function taskText(language, status) {
  return text(language, TASK_COPY[status] ?? "actionFailed");
}

// The machine an agent runs on, as the inspector last read it.
function agentMachine(app, agent) {
  return (app.inspectorData?.unitId === agent.id ? app.inspectorData.machines?.find((item) => item.id === agent.machine) : null)
    ?? app.store.view?.machines?.find((item) => item.id === agent.machine);
}

function actionControls(app, t, selected) {
  const document = app.root.ownerDocument;
  const row = element(document, "div", { class: "action-row" });
  const caps = app.store.capabilities ?? [];
  if (caps.includes('unit.create') && !overseerExists(app)) row.append(mapButton(app, 'create-overseer', startText(app.language, 'createOverseer'), () => createOverseer(app), { class: 'btn primary' }));
  // Where it runs is a choice that shows its current value; Start beside it is the action, so the two never read alike.
  if (selected && caps.includes('unit.create')) {
    const choice = runsInLabel(selected.runsIn, app.startAgents?.connectedClients, app.language, { brief: true }) || startText(app.language, 'runsInNone');
    row.append(mapButton(app, 'change-runs-in', choice, () => openUnitRunsIn(app, selected),
      { class: 'btn ghost runs-in-choice', title: startText(app.language, 'runsIn'), 'aria-label': `${startText(app.language, 'runsIn')}: ${choice}` }));
  }
  // Claude Code and Cursor are not confined: say whether this agent asks first or works automatically. Confined clients show nothing.
  if (selected && caps.includes('unit.create') && ['claude', 'cursor'].includes(selected.runsIn?.client) && (!app.startPermissions || app.startPermissionsStale) && !(Date.now() - (app.permissionsFailedAt ?? 0) < 30000)) refreshPermissions(app);
  if (selected && app.startPermissions && ['claude', 'cursor'].includes(selected.runsIn?.client)) {
    const askFirst = Boolean(automaticGrant(app.startPermissions, selected));
    row.append(element(document, 'p', { class: 'native-mode', 'data-native-mode': askFirst ? 'supervised' : 'automatic', text: startText(app.language, askFirst ? 'asksFirst' : 'automaticNotConfined') }));
  }
  // Only the action that can happen shows: Start, Stop while a session runs, or a notice while the machine does not answer.
  const sessionId = selected?.sessionIds?.[0];
  if (selected && agentMachine(app, selected)?.answers === false) {
    row.append(element(document, "div", { class: "machine-notice", role: "status", "data-machine-notice": selected.machine }, icon(document, "alert"),
      element(document, "div", {}, element(document, "strong", { text: startText(app.language, "notAnswering", { machine: selected.machine }) }),
        element(document, "p", { text: startText(app.language, "notAnsweringBody", { agent: unitDisplayName(selected), machine: selected.machine }) }))));
  } else if (selected && sessionId && caps.includes("session.stop")) {
    row.append(element(document, "button", { type: "button", class: "btn", "data-action": "stop-session", "data-session": sessionId, text: t("stopSession"), onclick: () => confirmStop(app, sessionId, selected) }));
  } else if (selected && !sessionId && caps.includes("session.start")) {
    row.append(element(document, "button", { type: "button", class: "btn", "data-action": "start-session", text: t("startSession"), onclick: () => openSessionForm(app, selected) }));
  }
  if (selected && caps.includes("unit.create") && app.layout !== "phone") row.append(unitMenu(app, selected));
  for (const id of app.mapState?.layoutConflict?.ids ?? []) {
    row.append(element(document, "button", { type: "button", class: "btn", "data-action": "keep-local", text: t("keepLocal"), onclick: () => keepLocalPosition(app.mapState, id) }));
    row.append(element(document, "button", { type: "button", class: "btn", "data-action": "use-incoming", text: t("useIncoming"), onclick: () => useIncomingPosition(app.mapState, id) }));
  }
  return row;
}

function unitNameNode(document, unit) {
  const name = element(document, "span", { class: "unit-name" });
  if (unit.alias) name.append(element(document, "strong", { class: "unit-alias", text: unit.alias }));
  name.append(element(document, "span", { class: "unit-original", text: displayName(unit.unit) }));
  return name;
}

function folderIcon(document, plus = false) {
  return pathIcon(document, `M3 7V4h7l2 3h9v13H3z${plus ? "M12 11v6M9 14h6" : ""}`);
}

export function mapButton(app, action, label, onClick, attributes = {}) {
  return element(app.root.ownerDocument, "button", { type: "button", class: "btn secondary", "data-action": action, text: label, onclick: onClick, ...attributes });
}

function decorateHierarchy(app, host) {
  const document = host.ownerDocument;
  const t = (key, variables) => text(app.language, key, variables);
  const decorate = () => {
    for (const node of host.querySelectorAll("[data-row]")) {
      const row = app.activeRows?.find((item) => String(item.id) === node.getAttribute("data-id"));
      if (!row) continue;
      if (row.unit) {
        node.setAttribute("aria-label", row.text);
        const title = element(document, "span", { class: "group-title" });
        title.style.gridColumn = "3";
        title.style.paddingLeft = `${row.depth * 16}px`;
        title.append(unitNameNode(document, row.unit));
        if (row.unit.role === "overseer") title.append(element(document, "span", { class: "hierarchy-sub", text: startText(app.language, "above") }));
        // A role the icon does not tell apart is named under the unit.
        const roleText = unitRoleName(row.unit, app.language);
        if (roleText) title.append(element(document, "span", { class: "hierarchy-sub hierarchy-role", "data-unit-role": row.unit.role, text: roleText }));
        const glyph = icon(document, hierarchyIcon(row.unit));
        glyph.style.gridColumn = "2";
        const status = element(document, "i", { class: "map-status row-status", "data-status": row.unit.status, role: "img", "aria-label": t(statusKey(row.unit.status)) });
        const tail = element(document, "span", { class: "hierarchy-tail" });
        tail.style.gridColumn = "4";
        if (row.unit.unread > 0) tail.append(element(document, 'span', { class: 'hierarchy-unread', 'aria-label': startText(app.language, 'unread', { count: row.unit.unread }), text: row.unit.unread }));
        tail.append(status);
        node.replaceChildren(glyph, title, tail);
        if (app.aliasEdit?.rowId === row.id) {
          const editor = aliasField(app, row.unit);
          if (host.insertBefore) host.insertBefore(editor, node);
          else {
            editor.parent = host;
            editor.parentNode = host;
            host.children.splice(host.children.indexOf(node), 0, editor);
          }
          node.remove();
        }
      } else if (row.kind === "cluster") {
        node.setAttribute("data-cluster-row", row.groupId);
        node.setAttribute("aria-expanded", String(row.expanded));
        const disclosure = hierarchyDisclosure(document, row.expanded);
        disclosure.style.gridColumn = "1";
        const mark = icon(document, clusterGlyph(row.group?.link?.kind));
        mark.style.gridColumn = "2";
        const title = element(document, "span", { class: "group-title", text: row.label });
        title.style.gridColumn = "3";
        title.style.paddingLeft = `${row.depth * 16}px`;
        const gitBranch = app.clusterGit?.get(row.groupId)?.git?.branch ?? "";
        const branchText = gitBranch || (row.group?.link?.kind === "none" && !row.count ? startText(app.language, "noLink") : "");
        const branch = element(document, "code", { class: "hierarchy-branch", text: branchText });
        branch.style.gridColumn = "4";
        const count = element(document, "span", { class: "group-count", text: row.count ? String(row.count) : "" });
        count.style.gridColumn = "5";
        node.replaceChildren(disclosure, mark, title, branch, count);
      } else if (row.kind === "chat") {
        // The avatar, the name with the last message under it, and at the right the unread count or the time of that message.
        node.setAttribute("aria-label", row.text);
        const tail = row.unread
          ? element(document, "span", { class: "chat-unread", "aria-label": t("unreadCount", { count: row.unread }), text: row.unread })
          : element(document, "span", { class: "chat-when", text: row.when });
        node.replaceChildren(element(document, "span", { class: "chat-avatar", "aria-hidden": "true" }, icon(document, chatGlyph(app, row.chat))),
          element(document, "span", { class: "chat-text" }, element(document, "span", { class: "chat-title", text: row.title }), element(document, "span", { class: "chat-preview", text: row.preview })), tail);
      } else if (row.kind === "quiet") {
        node.setAttribute("aria-expanded", String(row.expanded));
        node.setAttribute("aria-label", row.text);
        node.replaceChildren(hierarchyDisclosure(document, row.expanded), element(document, "span", { class: "chat-title", text: row.count }), element(document, "span", { class: "chat-preview", text: row.preview }));
      } else if (row.kind === 'service') {
        // A service nobody set up yet reads like an agent row with a muted line under its name; the row sets it up.
        node.setAttribute('data-service-row', row.role);
        node.setAttribute('aria-label', `${row.text}, ${t('notSetUp')}`);
        if (!serviceSetupAllowed(app)) node.setAttribute('aria-disabled', 'true');
        const glyph = icon(document, row.glyph);
        glyph.style.gridColumn = '2';
        const title = element(document, 'span', { class: 'group-title' }, element(document, 'span', { class: 'unit-name' }, element(document, 'span', { class: 'unit-original', text: row.text })),
          element(document, 'span', { class: 'hierarchy-sub', text: t('notSetUp') }));
        title.style.gridColumn = '3';
        node.replaceChildren(glyph, title);
      } else if (row.kind === 'worktree') {
        node.setAttribute('data-cluster-worktree', row.worktree.id);
        const title = element(document, 'code', { class: 'hierarchy-worktree', text: row.label || pathFolder(row.worktree.path) });
        title.style.gridColumn = '3';
        title.style.paddingLeft = `${row.depth * 16}px`;
        const branch = element(document, 'code', { class: 'hierarchy-branch', text: row.worktree.branch ?? '' });
        branch.style.gridColumn = '4';
        // A worktree reads as a checkout of its repository: the branch glyph, its folder, its branch.
        const mark = icon(document, 'graph');
        mark.style.gridColumn = '2';
        node.replaceChildren(mark, title, branch);
      } else if (row.kind === "heading") {
        // Every section heading of the Hierarchy and of Chats is this one element, so Clusters, Services, Pinned and Recent read alike.
        // It keeps the row's id and its place in the keyboard order, and the list's row height so the window still adds up.
        const heading = element(document, "div", { class: "my-groups-heading", "data-id": row.id, tabindex: app.activeList.focusId === row.id ? "0" : "-1" }, element(document, "span", { text: row.text }));
        heading.style.height = `${app.activeList.rowHeight}px`;
        if (row.id === "section:clusters") {
          heading.setAttribute("data-my-groups", "true");
          if (app.layout !== "phone" && app.store.capabilities.includes("chat.manage")) {
            const add = mapButton(app, 'new-cluster', startText(app.language, 'newCluster'), () => openStartCluster(app), { class: 'icon-button', 'aria-label': startText(app.language, 'newCluster'), title: startText(app.language, 'newCluster') });
            add.replaceChildren(folderIcon(document, true));
            heading.append(add);
          }
        }
        const focused = document.activeElement === node;
        if (host.insertBefore) host.insertBefore(heading, node);
        else { heading.parent = host; heading.parentNode = host; host.children.splice(host.children.indexOf(node), 0, heading); }
        node.remove();
        if (focused) heading.focus?.();
      }
    }
  };
  decorate();
  // The shared virtual list replaces rows when it scrolls or moves focus.
  host.addEventListener("scroll", decorate);
  host.addEventListener("keydown", (event) => {
    decorate();
    const row = app.activeRows?.find((item) => item.id === app.activeList.focusId);
    if (row?.kind === "cluster" && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
      if (event.key === "ArrowLeft") app.hierarchy.collapsed.add(row.id);
      else app.hierarchy.collapsed.delete(row.id);
      event.preventDefault?.();
      renderShell(app);
    }
  });
  if (app.aliasEdit?.focus) {
    const input = host.querySelector("[data-alias-input]");
    input?.focus?.();
    input?.setSelectionRange?.(input.value.length, input.value.length);
    app.aliasEdit.focus = false;
  }
}

// A chat wears the glyph of what it talks to: an agent's, a cluster's, or the group's.
function chatGlyph(app, chat) {
  const group = app.store.indexes.groups.get(chat.id);
  if (group) return clusterGlyph(group.link?.kind);
  const unit = chat.kind === "direct" ? unitById(app, (chat.members ?? []).find((id) => id !== "root:master")) : null;
  return unit ? hierarchyIcon(unit) : "users";
}

// The Incubator and Genesis are set up with the same form as any new agent, so they need the same rights and a desktop window.
function serviceSetupAllowed(app) {
  return app.layout !== 'phone' && Boolean(app.store.capabilities?.includes('unit.create'));
}

function beginAlias(app, id, rowId = null) {
  if (app.layout === "phone" || !app.store.capabilities.includes("unit.create")) return;
  const unit = unitById(app, id);
  if (!unit?.revision) return;
  app.tab = "hierarchy";
  app.store.selected.unitId = id;
  app.store.selected.groupId = null;
  ensureMap(app).selection = new Set([id]);
  if (unit.leadId) app.hierarchy.collapsed.delete(`lead:${unit.leadId}`);
  if (unit.scope.kind === "project") app.hierarchy.collapsed.delete(`project:${unit.scope.name}`);
  if (unit.scope.kind === "environment") app.hierarchy.collapsed.delete(`env:${unit.scope.name}`);
  const rows = collectionRows(app, (key, values) => text(app.language, key, values), app.unitList);
  const index = rows.findIndex((row) => rowId ? row.id === rowId : row.unit?.id === id);
  app.aliasEdit = { id, rowId: rows[index]?.id ?? id, value: unit.alias ?? "", previous: unit.alias ?? null, revision: unit.revision, focus: true };
  if (index >= 0) app.unitList.scrollTop = index * app.unitList.rowHeight;
  renderShell(app);
}

function aliasInput(app, unit) {
  const edit = app.aliasEdit;
  const document = app.root.ownerDocument;
  const t = (key, variables) => text(app.language, key, variables);
  const input = element(document, "input", { "data-alias-input": unit.id, "data-keep": keepId("alias", unit.id), "aria-label": t("alias"), "aria-describedby": "alias-hint", maxlength: "128", disabled: edit.saving ? "" : null });
  input.value = edit.value;
  input.addEventListener("input", () => { edit.value = input.value; edit.touched = true; });
  input.addEventListener("keydown", (event) => {
    if (!["Enter", "Escape"].includes(event.key)) return;
    event.preventDefault?.();
    event.stopPropagation?.();
    if (event.key === "Escape" && !edit.saving) {
      app.aliasEdit = null;
      renderShell(app);
      focusUnitRow(app, unit.id);
    } else if (event.key === "Enter") saveAlias(app, edit);
  });
  return input;
}

function aliasField(app, unit) {
  const edit = app.aliasEdit;
  const document = app.root.ownerDocument;
  const t = (key, variables) => text(app.language, key, variables);
  const field = element(document, "div", { class: "alias-edit", "data-alias-edit": unit.id });
  field.append(aliasInput(app, unit), mapButton(app, "save-alias", t("save"), () => saveAlias(app, edit), { disabled: edit.saving ? "" : null }), element(document, "small", { class: "unit-original", text: unit.unit }), element(document, "p", { id: "alias-hint", class: "field-hint", text: t("aliasHint", { unit: unit.unit }) }));
  if (edit.error) field.append(element(document, "p", { role: "alert", text: edit.error }));
  return field;
}

// Renaming where the name stands (board 4-11b): the header's name is an input, Enter saves, Escape leaves it. A failure says so under the header.
function renameInHeader(app, header, unit) {
  const edit = app.aliasEdit, name = header.querySelector?.('.o-cn');
  if (!name) return null;
  // The input holds the name the conversation has now (board 4-11b: "Builder app" and the caret), not an empty alias.
  if (!edit.value && !edit.touched) edit.value = unitDisplayName(unit);
  const document = app.root.ownerDocument, input = aliasInput(app, unit);
  input.setAttribute('class', 'o-name-edit');
  (name.parentNode ?? name.parent)?.insertBefore(input, name);
  name.remove();
  return edit.error ? element(document, 'p', { class: 'field-hint o-name-error', role: 'alert', text: edit.error }) : null;
}

function focusUnitRow(app, id) {
  const row = app.activeRows?.find((item) => item.unit?.id === id);
  if (row) app.root.querySelector(`[data-id="${row.id}"]`)?.focus?.();
}

async function saveAlias(app, edit) {
  if (edit.saving || app.aliasEdit !== edit) return;
  const input = app.root.querySelector(`[data-alias-input="${edit.id}"]`);
  if (input) edit.value = input.value;
  // The name the header showed, kept as it was, is no rename: a conversation with no alias does not get one equal to its name.
  const named = unitById(app, edit.id);
  if (named && !edit.previous && edit.value.trim() === unitDisplayName(named)) { app.aliasEdit = null; renderShell(app); return; }
  if (edit.value.length > 128 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(edit.value)) {
    edit.error = text(app.language, "invalidAlias");
    edit.focus = true;
    renderShell(app);
    return;
  }
  edit.saving = true;
  edit.error = null;
  renderShell(app);
  try {
    const result = await setUnitAlias(app.api, { id: edit.id, revision: edit.revision }, edit.value.trim() || null, edit.operation);
    app.store.indexes.units.set(edit.id, result.data);
    app.aliasEdit = null;
    await reloadList(app.unitList);
    // Renamed (B21c, board frame 13.5): what it is called now, what it was called, and Undo.
    showMapToast(app, text(app.language, "aliasSaved", { alias: result.data.alias || displayName(result.data.unit) }), async (record) => {
      const current = (await request(app.api, "GET", "/units/:unitId", { params: { unitId: edit.id } })).data;
      await setUnitAlias(app.api, current, edit.previous, record.operation);
      await reloadList(app.unitList);
    }, null, text(app.language, "aliasSavedDetail", { unit: edit.previous || displayName(result.data.unit) }));
    renderShell(app);
    focusUnitRow(app, edit.id);
  } catch (error) {
    edit.operation = error.operation;
    edit.error = actionText(app.language, error.code);
    if (error.code === "revision_conflict") {
      try {
        const current = (await request(app.api, "GET", "/units/:unitId", { params: { unitId: edit.id } })).data;
        edit.revision = current.revision;
        edit.previous = current.alias ?? null;
        edit.operation = null;
        await reloadList(app.unitList);
      } catch (refreshError) { edit.error = actionText(app.language, refreshError.code); }
    }
    edit.saving = false;
    edit.focus = true;
    renderShell(app);
  }
}

function unitMenu(app, unit) {
  const document = app.root.ownerDocument;
  const menu = trackDisclosure(app, element(document, "details", { class: "map-menu", "data-unit-menu": unit.id }), keepId("unit-menu", unit.id));
  menu.append(element(document, "summary", { "aria-label": text(app.language, "finalMore"), title: text(app.language, "finalMore"), text: text(app.language, "finalMore") }), mapButton(app, "rename-unit", text(app.language, "rename"), () => beginAlias(app, unit.id)));
  if (unit.id !== "root:master" && unit.role !== "master") menu.append(mapButton(app, "remove-unit", removalText(app, "confirm"), () => removeSelectedUnit(app, unit)));
  return menu;
}

function removalText(app, key, unit = "") {
  const copy = {
    confirm: ["Remove", "Quitar"],
    archived: ["Archived", "Archivados"],
  };
  return copy[key][app.language === "es" ? 1 : 0].replace("{unit}", unit);
}

// Removing an agent moves it, its chat and its mailbox to Archived, and Undo brings it back, so it is not something that cannot
// be undone: it acts at once and its result toast offers Undo (B21c, the rule of board frame 13.1). The removal, with any session
// it has to stop first, runs in the background, in Activity.
function removeSelectedUnit(app, unit) {
  enqueueDeletion(app, { units: [unit.id] });
}

function selectionInspector(app, t, units) {
  const document = app.root.ownerDocument;
  const panel = element(document, "section", { class: "selection-inspector", "data-selection-count": units.length });
  panel.append(element(document, "header", { class: "selection-heading" }, element(document, "span", { class: "selection-avatar" }, icon(document, "hierarchy")), element(document, "h2", { text: t("finalSelection", { count: units.length }) }), element(document, "p", { class: "field-hint", text: t("finalSelectionHint") })));
  for (const unit of units) panel.append(element(document, "div", { class: "selection-member" }, unitNameNode(document, unit), element(document, "span", { text: t(statusKey(unit.status)) })));
  const actions = element(document, "div", { class: "selection-actions" });
  if (app.store.capabilities.includes("chat.manage")) actions.append(mapButton(app, "message-all", t("messageAll", { count: units.length }), () => app.mapState.onGroupMessage(units.map((unit) => unit.id))));
  if (app.store.capabilities.includes("unit.connect")) actions.append(mapButton(app, "connect-lead", t("connectToLead"), () => chooseSelectionLead(app)));
  if (app.store.capabilities.includes("chat.manage")) actions.append(mapButton(app, "pick-move", t("pickMove"), () => openMoveAgents(app, units)));
  if (app.store.capabilities.includes("unit.create")) actions.append(mapButton(app, "delete-selection", text(app.language, "menuDeleteSelected", { count: units.length }), () => confirmDeleteMany(app, units.map((unit) => unit.id), []), { class: "btn danger" }));
  actions.append(mapButton(app, "clear-selection", t("clearSelection"), () => { app.mapState.selection.clear(); app.store.selected.unitId = null; app.thread = null; renderShell(app); }));
  panel.append(actions, element(document, "p", { class: "field-hint", text: t("finalGroupHint") }));
  return panel;
}

// The inspector of a pick: what was picked, and what can be done with all of it at once.
function pickInspector(app, t, { units, clusters }) {
  const document = app.root.ownerDocument, caps = app.store.capabilities ?? [], count = units.length + clusters.length;
  const agents = units.map(id => unitById(app, id)), groups = clusters.map(id => app.store.indexes.groups.get(id));
  const agentsIn = group => {
    const held = (app.unitList?.catalog ?? []).filter(unit => !unit.removed && unit.role !== 'master' && (unit.clusterId === group.id || !unit.clusterId && group.members.includes(unit.id))).length;
    return held === 0 ? t('pickNoAgents') : held === 1 ? t('deleteManyAgent') : t('deleteManyAgents', { count: held });
  };
  const parents = new Set(groups.map(group => group.parentId ?? null)), parent = parents.size === 1 ? app.store.indexes.groups.get([...parents][0]) : null;
  const kind = !groups.length ? t('pickKindAgents') : agents.length ? t('pickKindMixed')
    : groups.every(group => group.link?.kind === 'repository') ? parent ? t('pickKindRepositoriesIn', { name: displayName(parent.title) }) : t('pickKindRepositories') : t('pickKindClusters');
  const clear = () => { app.hierarchySelection.clear(); renderShell(app); };
  const item = (glyph, name, note) => element(document, 'div', { class: 'pick-item', 'data-pick-item': name },
    icon(document, glyph), element(document, 'strong', { text: name }), element(document, 'span', { class: 'pick-note', text: note }));
  const card = element(document, 'div', { class: 'pick-card' },
    ...groups.map(group => item(clusterGlyph(group.link?.kind), displayName(group.title), agentsIn(group))),
    ...agents.map(unit => item(hierarchyIcon(unit), unitDisplayName(unit), roleLabel(app.language, unit.role, unit.roleName))));
  const actions = element(document, 'div', { class: 'pick-actions' });
  if (agents.length && caps.includes('chat.manage')) actions.append(element(document, 'button', { type: 'button', class: 'btn primary', 'data-action': 'pick-message',
    onclick: () => { const ids = agents.map(unit => unit.id); app.hierarchySelection.clear(); ensureMap(app).onGroupMessage(ids); } }, icon(document, 'users'), t('messageAll', { count: agents.length })));
  if (!groups.length && caps.includes('chat.manage')) actions.append(element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'pick-move',
    onclick: () => openMoveAgents(app, agents) }, icon(document, 'folder'), t('pickMove')));
  actions.append(element(document, 'button', { type: 'button', class: 'btn danger', 'data-action': 'pick-delete', text: t('pickDelete', { count }),
    onclick: () => confirmDeleteMany(app, units, clusters) }));
  return element(document, 'section', { class: 'pick-inspector', 'data-pick-inspector': String(count) },
    element(document, 'header', { class: 'agent-heading' }, element(document, 'span', { class: 'agent-avatar', 'aria-hidden': 'true' }, icon(document, 'users')),
      element(document, 'div', {}, element(document, 'h2', { text: t('finalSelection', { count }) }), element(document, 'p', { class: 'agent-status', text: kind })),
      element(document, 'button', { type: 'button', class: 'icon-button', 'data-action': 'clear-pick', 'aria-label': t('clearSelection'), title: t('clearSelection'), onclick: clear }, icon(document, 'close'))),
    card, actions);
}

function chooseSelectionLead(app, picked = null, point = null) {
  const ids = (picked ?? [...app.mapState.selection]).filter((id) => unitById(app, id)?.role !== "master");
  const choices = leadChoices(app).filter((unit) => !ids.includes(unit.id) && unit.role !== "master");
  if (!ids.length) return;
  // With nothing to connect to, an empty list is never shown: one agent gets the menu that creates a report for it, and a
  // selection is told why there is no lead.
  if (!choices.length) {
    if (ids.length === 1 && app.store.capabilities?.includes("unit.create")) {
      const box = app.root.ownerDocument.querySelector?.(`[data-unit-id="${ids[0]}"]`)?.getBoundingClientRect?.();
      openReportMenu(app, { source: ids[0], x: point?.x ?? (box ? box.left + box.width / 2 : 0), y: point?.y ?? (box ? box.bottom : 0), groupId: null });
      return;
    }
    const names = ids.map((id) => unitDisplayName(unitById(app, id) ?? { unit: id })).join(", ");
    const dialog = showDialog(app.root.ownerDocument, { title: startText(app.language, "noLeadTitle"), body: startText(app.language, "noLeadBody", { name: names }), cancel: text(app.language, "close") });
    dialog.setAttribute("data-form", "no-lead");
    return;
  }
  let leadId;
  openChoiceForm(app, "selection-lead", text(app.language, "connectToLead"), (form) => {
    appendSelect(form.ownerDocument, form, "leadId", text(app.language, "finalReportsTo"), choices.map((unit) => ({ value: unit.id, label: unitDisplayName(unit) })), choices[0].id);
  }, async (form) => { leadId = fieldValue(form, "leadId"); if (!leadId) return false; return true; }, "connect-lead");
  const dialog = app.root.ownerDocument.querySelector("[data-form='selection-lead']");
  dialog?.addEventListener("close", () => { if (leadId) confirmConnection(app, leadId, ids); });
}

function emptySelection(app, t) {
  const empty = !app.store.indexes.groups.size && !(app.unitList?.catalog ?? []).some(unit => unit.role !== 'master');
  const section = element(app.root.ownerDocument, 'section', { class: 'empty-selection' }, icon(app.root.ownerDocument, 'map'));
  if (empty) section.append(element(app.root.ownerDocument, 'h2', { text: startText(app.language, 'nothingHere') }));
  section.append(element(app.root.ownerDocument, 'p', { text: startText(app.language, empty ? 'emptyHint' : 'selectHint') }));
  return section;
}

function openCluster(app, id) {
  const seen = new Set();
  let current = app.store.indexes.groups.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    app.hierarchy.collapsed.delete(`cluster:${current.id}`);
    current = app.store.indexes.groups.get(current.parentId);
  }
}

function selectGroup(app, id) {
  const group = app.store.indexes.groups.get(id);
  if (!group || group.deleted) return;
  app.addAgent = null;
  app.projectPanelId = null;
  app.waitingOpen = false;
  app.store.selected.groupId = id;
  app.store.selected.unitId = null;
  app.store.selected.chatId = group.chatId;
  const map = ensureMap(app);
  map.selectedGroupId = id;
  map.selection.clear();
  if (app.layout !== 'phone') loadClusterFacts(app, group);
  if (app.layout !== 'phone') loadChatPlans(plansForApp(app), group.id).then(() => { if (!app.disposed) renderShell(app); }).catch(() => {});
  const chat = app.store.indexes.chats.get(group.chatId) ?? app.chatList?.catalog?.find((item) => item.id === group.chatId);
  if (chat && app.thread?.chat?.id !== chat.id) showChat(app, chat);
  else if (!chat) settle(app, `group-chat:${id}`, text(app.language, "loadingConversation"), async () => {
    const result = await request(app.api, "GET", "/chats/:chatId", { params: { chatId: group.chatId } });
    await showChat(app, result.data);
  });
  renderShell(app);
}

async function refreshGroups(app) {
  const result = await collectPages(app.api, "/groups");
  app.store.indexes.groups = new Map(result.items.map((group) => [group.id, group]));
  if (app.store.view) app.store.view.groups = result.items;
  if (app.chatList) await reloadList(app.chatList);
}

// A passing result is a toast (B21c): it leaves after 6 s, or sooner when its Undo ends sooner; up to three show at once.
function showMapToast(app, label, undo, until = null, detail = '') {
  const at = app.api.now();
  const toast = { key: "map-undo:" + operationId(), label, detail, undo, at, undoUntil: typeof until === "number" ? until : at + 10000, until: resultUntil(at, until) };
  app.mapToast = toast;
  app.resultToasts = [...(app.resultToasts ?? []).filter(item => item.until > at), toast].slice(-3);
  armToastExpiry(app);
}

// The next result to leave draws the shell again when it does.
function armToastExpiry(app) {
  clearTimeout(app.mapToastTimer);
  const now = app.api.now();
  const times = [...(app.resultToasts ?? []).map(item => item.until), app.actionScope === "settings" && app.actionTone !== "error" && app.actionAt ? app.actionAt + 6000 : null].filter(at => typeof at === "number" && at > now);
  if (!times.length) return;
  app.mapToastTimer = setTimeout(() => {
    const at = app.api.now();
    app.resultToasts = (app.resultToasts ?? []).filter(item => item.until > at);
    if (app.mapToast && app.mapToast.until <= at) app.mapToast = null;
    if (!app.disposed) { renderShell(app); armToastExpiry(app); }
  }, Math.max(0, Math.min(...times) - now));
}

function resultToast(app, t, toast) {
  const undo = toast.undo && app.api.now() < toast.undoUntil ? { id: "map-undo", label: t("undo"), icon: "undo", className: "btn ghost nb-act", run: () => settle(app, toast.key, t("working"), async (record) => {
    await toast.undo(record);
    app.resultToasts = (app.resultToasts ?? []).filter(item => item !== toast);
    if (app.mapToast === toast) app.mapToast = null;
    renderShell(app);
  }) } : null;
  return { key: toast.key, tone: "result", at: toast.at, until: toast.until, title: toast.label, detail: toast.detail || "", action: undo, className: "map-toast", attributes: { "data-map-toast": "true" },
    onClose: () => { app.resultToasts = (app.resultToasts ?? []).filter(item => item !== toast); if (app.mapToast === toast) app.mapToast = null; renderShell(app); } };
}

function confirmConnection(app, sourceId, targetIds, retained = null, priorError = null) {
  const source = unitById(app, sourceId);
  const targets = targetIds.map((id) => unitById(app, id)).filter(Boolean);
  if (!source || !targets.length) return;
  const state = retained ?? {
    operations: new Map(),
    done: new Set(),
    previous: targets.map((target) => ({ id: target.id, leadId: target.leadId ?? null })),
  };
  const body = targets.map((target) => text(app.language, "finalConnectScope", { unit: unitDisplayName(target), lead: unitDisplayName(source) })).join(" ");
  const dialog = showDialog(app.root.ownerDocument, {
    title: text(app.language, "finalConnectTitle", { unit: targets.map(unitDisplayName).join(", ") }),
    body,
    confirm: text(app.language, priorError ? "retry" : "connect"),
    cancel: text(app.language, "cancel"),
    retry: text(app.language, "retry"),
    error: priorError,
    onConfirm: () => {
      const saveConnection = async () => {
        const pending = targets.filter((target) => !state.done.has(target.id));
        app.connectionSaving = { leadId: source.id, targets: targets.map((target) => target.id) };
        app.store.selected.unitId = targets[0].id;
        app.store.selected.groupId = null;
        app.mapState.selection = new Set([targets[0].id]);
        app.mapState.pendingConnect = { source: source.id, target: targets[0].id };
        renderShell(app);
        const results = await connectUnits(app.api, source, pending, state.operations);
        const failed = [];
        for (const result of results) {
          if (result.operation) state.operations.set(result.id, result.operation);
          if (result.error) failed.push(result);
          else state.done.add(result.id);
        }
        if (failed.length) {
          const error = new Error(failed.map((result) => connectCause(app, targets.find((item) => item.id === result.id), result)).join(" "));
          error.code = failed.some((result) => result.uncertain) ? "unknown_result" : (failed[0].error?.code ?? "request_failed");
          throw error;
        }
        showOutcome(app, (language) => targets.map((target) => text(language, "unitConnected", { unit: target.unit, lead: source.unit })).join(" "), "connected");
        app.connectionSaving = null;
        app.mapState.pendingConnect = null;
        const undoOperations = new Map();
        const undone = new Set();
        showMapToast(app, text(app.language, "saved"), async () => {
          for (const before of state.previous) {
            if (undone.has(before.id)) continue;
            let operation = undoOperations.get(before.id);
            if (!operation) {
              const current = (await request(app.api, "GET", "/units/:unitId", { params: { unitId: before.id } })).data;
              if (current.leadId !== source.id) throw new ApiError(409, "revision_conflict", text(app.language, "revisionConflict"));
              operation = createOperation({ method: "PUT", path: "/units/:unitId/lead", params: { unitId: before.id }, body: { leadId: before.leadId, confirmed: true, expectedRevision: current.revision } });
              undoOperations.set(before.id, operation);
            }
            await request(app.api, operation.method, operation.path, { operation });
            undone.add(before.id);
          }
          await reloadList(app.unitList);
        });
        if (app.unitList) await reloadList(app.unitList);
        if (!app.disposed) renderShell(app);
      };
      saveConnection().catch(async (error) => {
        app.connectionSaving = null;
        app.mapState.pendingConnect = null;
        if (app.unitList) await reloadList(app.unitList).catch(() => {});
        if (!app.disposed) {
          app.store.selected.unitId = targets[0].id;
          app.store.selected.groupId = null;
          app.mapState.selection = new Set([targets[0].id]);
          renderShell(app);
          confirmConnection(app, sourceId, targetIds, state, { code: error?.code ?? "request_failed", message: error?.message ?? actionText(app.language, "request_failed") });
        }
      });
      return true;
    },
  });
  dialog.className += " connection-dialog";
  dialog.addEventListener("close", () => {
    if (!app.connectionSaving && app.mapState) { app.mapState.pendingConnect = null; if (!app.disposed) renderShell(app); }
  });
}

function connectCause(app, target, result) {
  const unit = target?.unit || text(app.language, "unknown");
  if (result.uncertain) return text(app.language, "unknownResult", { unit });
  return actionText(app.language, result.error?.code, { unit });
}

function clearChoiceErrors(form) {
  for (const note of [...(form.querySelectorAll?.("[data-field-error]") ?? [])]) note.remove?.();
  for (const field of [...(form.querySelectorAll?.("[aria-invalid='true']") ?? [])]) {
    field.removeAttribute?.("aria-invalid");
    const described = String(field.getAttribute?.("aria-describedby") ?? "");
    const kept = described.split(/\s+/).filter((item) => item && !item.startsWith("field-error-")).join(" ");
    if (kept) field.setAttribute("aria-describedby", kept);
    else field.removeAttribute?.("aria-describedby");
  }
}

function markChoiceError(form, name, message) {
  const field = form.querySelector?.(`[name="${name}"]`);
  if (!field) return null;
  const id = `field-error-${name}`;
  field.setAttribute("aria-invalid", "true");
  const described = String(field.getAttribute?.("aria-describedby") ?? "");
  const ids = described.split(/\s+/).filter((item) => item && item !== id);
  ids.push(id);
  field.setAttribute("aria-describedby", ids.join(" "));
  const note = element(form.ownerDocument, "p", {
    id,
    class: "field-error",
    role: "alert",
    "data-field-error": name,
    text: message,
  });
  const label = field.closest?.("label") ?? field.parentElement ?? null;
  (label ?? form).append(note);
  return field;
}

function restoreInvoker(app, opener) {
  if (!opener || app.disposed) return;
  const live = app.root.querySelector?.(`[data-action="${opener}"]`);
  if (live) live.focus?.();
  else if (app.store.selected.groupId) app.root.querySelector(`[data-cluster-row="${app.store.selected.groupId}"]`)?.focus?.();
  else if (app.store.selected.unitId) focusUnitRow(app, app.store.selected.unitId);
}

function createOverseer(app) { return openStartAgent(app, null, true); }

function openSessionForm(app, unit) {
  openChoiceForm(app, 'session', text(app.language, 'startSession'), (form, confirm) => {
    const document = form.ownerDocument, label = runsInLabel(unit.runsIn, app.startAgents?.connectedClients, app.language);
    // Where it runs is a row of its own: the choice made so far, or the plain fact that none is made, with the way to make it.
    const where = element(document, 'div', { class: 'start-where', 'data-start-where': label ? 'chosen' : 'none' },
      element(document, 'span', { class: 'start-where-label', text: startText(app.language, 'runsIn') }),
      element(document, 'strong', { class: 'start-where-value', text: label || startText(app.language, 'runsInNone') }));
    form.append(where);
    if (!unit.runsIn) {
      const reason = element(document, 'p', { id: 'reason-start-runs-in', class: 'field-hint', 'data-disabled-reason': 'runs-in', text: startText(app.language, 'startNeedsRunsIn') });
      where.append(reason, mapButton(app, 'choose-runs-in', startText(app.language, 'chooseRunsIn'), () => { form.closest('dialog')?.close(); return openUnitRunsIn(app, unit); }));
      confirm.disabled = true; confirm.setAttribute('aria-describedby', 'reason-start-runs-in'); confirm.title = startText(app.language, 'startNeedsRunsIn');
    }
    const modes = element(document, 'fieldset', { class: 'start-modes' }, element(document, 'legend', { text: text(app.language, 'runsAs') }));
    for (const [value, key] of [['task', 'runTask'], ['chat', 'runChat']]) {
      const input = element(document, 'input', { type: 'radio', name: 'runMode', value });
      input.value = value; input.checked = value === (unit.role === 'executor' ? 'task' : 'chat');
      modes.append(element(document, 'label', { class: 'start-mode' }, input, element(document, 'span', { text: text(app.language, key) })));
    }
    form.append(modes);
    appendInput(document, form, 'prompt', text(app.language, 'taskOrMessage'), '');
    form.problems = () => fieldValue(form, 'runMode') === 'task' && !fieldValue(form, 'prompt').trim() ? [{ name: 'prompt', message: text(app.language, 'taskRequired') }] : [];
  }, async form => {
    const prompt = fieldValue(form, 'prompt').trim() || null, mode = { runMode: fieldValue(form, 'runMode'), taskId: null };
    const body = { prompt, ...mode, expectedRevision: unit.revision };
    app.sessionOperations ??= new Map();
    const operation = app.sessionOperations.get(unit.id) ?? createOperation({ method: 'POST', path: '/units/:unitId/session', params: { unitId: unit.id }, body });
    app.sessionOperations.set(unit.id, operation);
    let started;
    try { started = await startSession(app.api, unit, null, prompt, operation, mode); }
    catch (error) { showOutcome(app, (language) => actionText(language, error.code), error.code); if (!app.disposed) renderShell(app); throw error; }
    app.sessionOperations.delete(unit.id);
    app.sessionRequestId = started.data.requestId; app.sessionRequest = { ...started.data, unitId: unit.id };
    showOutcome(app, (language) => text(language, SESSION_COPY[started.data.state] ?? 'actionFailed'), started.data.state ?? null);
    if (['queued', 'starting'].includes(started.data.state)) await recheckTracked(app);
    if (!app.disposed) renderShell(app);
    return true;
  }, 'start-session');
}

function confirmStop(app, sessionId, unit) {
  confirmIrreversible(app.root.ownerDocument, showDialog, {
    title: text(app.language, "stopSessionTitle", { name: unit ? unitDisplayName(unit) : "" }),
    body: text(app.language, "stopSessionBody"),
    confirm: text(app.language, "stopSession"),
    cancel: text(app.language, "cancel"),
    retry: text(app.language, "retry"),
    irreversible: false,
    onConfirm: async () => {
      try {
        const stopped = await stopSession(app.api, sessionId, app.stopOperation ?? null);
        app.stopOperation = null;
        showOutcome(app, (language) => text(language, SESSION_COPY[stopped.data.state] ?? "sessionStopping"), stopped.data.state ?? null);
        if (!app.disposed) renderShell(app);
      } catch (error) {
        app.stopOperation = error?.operation ?? app.stopOperation ?? null;
        showOutcome(app, (language) => actionText(language, error?.code), error?.code ?? null);
        if (!app.disposed) renderShell(app);
        throw error;
      }
    },
  });
}

function openChoiceForm(app, kind, title, build, onConfirm, opener = null) {
  const document = app.root.ownerDocument;
  const dialog = document.createElement("dialog");
  dialog.className = "dialog";
  dialog.setAttribute("data-form", kind);
  if (kind === 'session' && dialog.style) dialog.style.cssText = 'width:520px;padding:24px;border-radius:22px';
  const form = element(document, "form", { method: "dialog" });
  if (kind === 'session' && form.style) form.style.cssText = 'display:flex;flex-direction:column;gap:18px';
  const heading = element(document, "h2", { text: title });
  labelDialog(dialog, heading);
  form.append(heading);
  const confirm = element(document, "button", { type: "button", class: "btn primary", "data-action": "confirm-form", text: title });
  build(form, confirm);
  const actions = element(document, "div", { class: "dialog-actions" });
  const cancel = element(document, "button", { type: "button", class: "btn", "data-action": "cancel-form", text: text(app.language, "cancel") });
  let sending = false;
  const inputs = [...form.querySelectorAll("input, select, textarea")];
  const enabled = inputs.filter((control) => !control.disabled);
  const setFieldsBusy = (busy) => {
    if (!["selection-lead", "library-create", "library-folder", "library-move", "settings-find", "settings-account"].includes(kind)) return;
    for (const control of enabled) control.disabled = busy;
  };
  cancel.addEventListener("click", () => dialog.close());
  confirm.addEventListener("click", async () => {
    if (sending || confirm.disabled) return;
    clearChoiceErrors(form);
    dialog.querySelector("[data-dialog-error]")?.remove();
    const problems = typeof form.problems === "function" ? form.problems() : [];
    if (problems.length) {
      let first = null;
      for (const problem of problems) {
        const field = markChoiceError(form, problem.name, problem.message);
        if (!first && field) first = field;
      }
      first?.focus?.();
      return;
    }
    sending = true;
    setFieldsBusy(true);
    confirm.setAttribute("aria-busy", "true");
    const label = confirm.textContent;
    confirm.replaceChildren(progressMark(document, label));
    try {
      const accepted = await onConfirm(form);
      if (accepted !== true) {
        sending = false;
        setFieldsBusy(false);
        confirm.removeAttribute("aria-busy");
        confirm.textContent = label;
        confirm.replaceChildren(document.createTextNode(label));
        return;
      }
      dialog.close();
    } catch (error) {
      sending = false;
      setFieldsBusy(false);
      confirm.removeAttribute("aria-busy");
      const retry = text(app.language, "retry");
      confirm.textContent = retry;
      confirm.replaceChildren(document.createTextNode(retry));
      const note = element(document, "p", {
        class: "action-note",
        "data-dialog-error": "true",
        role: "alert",
        text: actionText(app.language, error?.code),
      });
      if (typeof form.insertBefore === "function") form.insertBefore(note, actions);
      else form.append(note);
    }
  });
  actions.append(cancel, confirm);
  form.append(actions);
  dialog.append(form);
  dialog.addEventListener("close", () => {
    dialog.remove();
    restoreInvoker(app, opener);
  });
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault?.(); dialog.close(); return; }
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button, input, select, textarea, summary")].filter((node) => !node.disabled && !node.closest("[hidden]")
      && node.getAttribute("tabindex") !== "-1" && node.getAttribute("type") !== "hidden"
      && (!node.closest("details") || node.tagName === "SUMMARY" || node.closest("details").getAttribute("open") !== null || node.closest("details").open));
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault?.(); last?.focus?.(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault?.(); first?.focus?.(); }
  });
  form.addEventListener("submit", (event) => { event.preventDefault?.(); confirm.click?.(); });
  document.body.append(dialog);
  if (typeof dialog.showModal === "function") dialog.showModal();
  (enabled.find(control => !control.closest("[hidden], details")) ?? cancel)?.focus?.();
}

function appendInput(document, form, name, label, value, options = {}) {
  const input = document.createElement("input");
  input.setAttribute("name", name);
  input.setAttribute("aria-label", label);
  if (options.inputMode) input.setAttribute("inputmode", options.inputMode);
  if (options.describedBy) input.setAttribute("aria-describedby", options.describedBy);
  input.value = value;
  form.append(element(document, "label", { class: "field", text: label }, input));
  return input;
}

function appendSelect(document, form, name, label, choices, value) {
  const select = document.createElement("select");
  select.setAttribute("name", name);
  select.setAttribute("aria-label", label);
  for (const choice of choices) {
    const option = element(document, "option", {
      value: choice.value,
      text: choice.label,
      disabled: choice.disabled ? "" : null,
    });
    option.value = choice.value;
    if (choice.disabled) option.disabled = true;
    select.append(option);
  }
  select.value = value ?? "";
  form.append(element(document, "label", { text: label }, select));
  return select;
}

function fieldValue(form, name) {
  const nodes = [...(form.querySelectorAll?.(`[name="${name}"]`) ?? [])];
  const picked = nodes.find((node) => node.checked);
  return (picked ?? nodes[0])?.value ?? "";
}

function leadChoices(app) {
  const byId = new Map();
  for (const unit of [...(app.unitList?.catalog ?? []), ...(app.store.indexes?.units?.values() ?? [])]) {
    if (unit?.id && unit.revision) byId.set(unit.id, unit);
  }
  return [...byId.values()].sort((left, right) => String(left.unit).localeCompare(String(right.unit), "en"));
}

function noteSession(app, data) {
  const state = data.session?.state;
  if (!state || !SESSION_COPY[state]) return;
  // While Stop all or Resume all shows its list, that list says what each session did; one note per session would repeat it.
  if (app.sweep?.open) return;
  showOutcome(app, (language) => text(language, SESSION_COPY[state]), state);
}

function noteSessionRequest(app, data) {
  const state = data?.state;
  if (!state || !SESSION_COPY[state]) return;
  // Loading the inspector checks the tracked request again; acting only on a change keeps that check from reloading the
  // inspector, which checked again, without end.
  const previous = app.sessionRequest && app.sessionRequest.requestId === data.requestId ? app.sessionRequest.state : null;
  if (data.requestId) app.sessionRequestId = data.requestId;
  app.sessionRequest = data;
  if (previous === state) return;
  showOutcome(app, (language) => text(language, data.error?.code === 'launch_ambiguous' ? 'launchAmbiguous' : SESSION_COPY[state]), state);
  if (state === 'started' && data.unitId && !app.disposed) loadInspector(app, data.unitId);
}

function cancelSessionStart(app) {
  const requestId = app.sessionRequestId;
  settle(app, `cancel-start:${requestId}`, text(app.language, 'startCanceling'), async (record) => {
    record.operation ??= createOperation({ method: 'POST', path: '/session-requests/:requestId/cancel', params: { requestId }, body: {} });
    const result = await request(app.api, 'POST', record.operation.path, { operation: record.operation });
    noteSessionRequest(app, { ...app.sessionRequest, ...result.data });
    return result;
  });
}

function messageSender(app, message) {
  if (!message?.fromId) return text(app.language, "unknown");
  // The person's own message reads "You" / "Persona" (board 4-03a), not the record's name "Master".
  if (message.fromId === 'root:master') return text(app.language, 'person');
  const unit = unitById(app, message.fromId);
  return unit ? unitDisplayName(unit) : readableIdentity(message.fromId, text(app.language, 'person'));
}

function frameAgentTabs(app, panel, subject) {
  const document = app.root.ownerDocument;
  const sessionView = sessionViewFor(app, sessionForUnit(app, subject.id));
  const agentTabs = sessionView ?? unitConversation(app, subject.id);
  agentTabs.detailsTab = app.layout !== 'phone';
  panel.className += ' agent-conversation';
  panel.setAttribute('data-agent-tab', agentTabs.tab);
  panel.append(renderSessionTabs(document, agentTabs, app.language, tab => selectSessionTab(app, agentTabs, tab)));
  return { sessionView, agentTabs };
}

// The name of a group chat, typed in its header (board 7-2d). It is saved with PATCH /chats/:chatId and a `title`: the route that takes a title
// is the Engine package's (P11); until the service answers it, a refusal is shown under the name and the name stays as the chat has it.
function groupNameInput(app, id) {
  const edit = app.groupNameEdit, document = app.root.ownerDocument;
  const input = element(document, 'input', { class: 'o-name-edit', 'data-chat-title-input': id, 'data-keep': keepId('chat-title', id), 'aria-label': text(app.language, 'alias'), maxlength: '80', disabled: edit.saving ? '' : null });
  input.value = edit.value;
  input.addEventListener('input', () => { edit.value = input.value; });
  input.addEventListener('keydown', event => {
    if (!['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault?.(); event.stopPropagation?.();
    if (event.key === 'Escape') { app.groupNameEdit = null; renderShell(app); return; }
    saveGroupName(app, edit);
  });
  if (!edit.focused) { edit.focused = true; Promise.resolve().then(() => { input.focus?.(); input.select?.(); }); }
  return input;
}

async function saveGroupName(app, edit) {
  if (edit.saving) return;
  const chat = app.store.indexes.chats.get(edit.chatId) ?? (app.thread?.chat?.id === edit.chatId ? app.thread.chat : null);
  const group = edit.groupId ? app.store.indexes.groups.get(edit.groupId) : null;
  const title = String(edit.value ?? '').trim(), current = displayName(group?.title ?? chat?.title);
  if (!title || title === current) { app.groupNameEdit = null; renderShell(app); return; }
  edit.saving = true; renderShell(app);
  try {
    if (group) {
      // A group of the M1ND is named through its record (the room's header reads it); its chat keeps the title the service gives it.
      const operation = createOperation({ method: 'PATCH', path: '/clusters/:clusterId', params: { clusterId: group.id }, body: { title, machine: startMachine(app), expectedRevision: group.revision } });
      await request(app.api, 'PATCH', operation.path, { operation });
      await loadStartReports(app);
    } else {
      // A chat that is only a chat takes its name by `PATCH /chats/:chatId` with a `title` (1 to 80 characters).
      const result = await manageChat(app.api, app.thread?.chat?.id === chat.id ? app.thread.chat : chat, { title });
      if (app.thread?.chat?.id === chat.id) app.thread.chat = result.data;
      app.store.indexes.chats.set(chat.id, result.data);
    }
    app.groupNameEdit = null;
  } catch (error) { edit.saving = false; edit.focused = false; noteAction(app, error); }
  if (!app.disposed) renderShell(app);
}

// The group a chat is: its record when the M1ND has one (a room, a project's own chat), else a stand-in made from the chat's members, so a group
// chat made by Message all is shown as a room. A direct chat is no group.
function groupOfChat(app, chat) {
  if (!chat || chat.kind === 'direct') return null;
  const real = app.store.indexes.groups.get(chat.id) ?? [...app.store.indexes.groups.values()].find(group => !group.deleted && group.chatId === chat.id);
  if (real) return real.deleted ? null : real;
  return chatOnlyGroup(app, chat);
}

function chatOnlyGroup(app, chat = app.thread?.chat) {
  if (!chat || chat.kind === 'direct' || !Array.isArray(chat.members)) return null;
  if ([...app.store.indexes.groups.values()].some(group => !group.deleted && (group.id === chat.id || group.chatId === chat.id))) return null;
  return { id: chat.id, chatId: chat.id, title: chat.title ?? chat.id, members: chat.members.filter(id => id !== 'root:master'), link: { kind: 'none' }, standIn: true, revision: chat.revision };
}

// The room's header, through the 'header' hook like an agent's (kind 'room': no unit, the room's chat); while its name is being typed the name is an input.
function roomHeader(app, group) {
  const document = app.root.ownerDocument;
  const header = finalHooked(app, 'header', renderRoomHeader(document, { language: app.language, cluster: group, units: roomUnits(app), onMore: () => openRoomMore(app, group) }), { unit: null, session: null, kind: 'room' });
  const edit = app.groupNameEdit, title = header.querySelector?.('.rm-title');
  if (edit && title && (edit.chatId === (group.chatId ?? group.id))) {
    const input = groupNameInput(app, edit.chatId);
    input.setAttribute('class', 'o-name-edit');
    (title.parentNode ?? title.parent)?.insertBefore(input, title);
    title.remove();
  }
  return header;
}

// A project's own chat has its project's facts under Members: the folder, the repository and what changed (the cluster's details, as before).
function projectDetails(app, group) {
  // A project's own chat (and any group that is not a room of several agents) has its facts under Members; a room has none.
  if (group.standIn || isRoom(group, roomUnits(app))) return [];
  const document = app.root.ownerDocument, model = clusterModel(app, group), actions = clusterActions(app, group);
  // What the cluster's heading said (its branch and, for a repository added from a source, where it came from) stands first, then the details.
  const head = renderCluster(document, model, actions), origin = head.querySelector?.('[data-cluster-origin]'), summary = head.querySelector?.('[data-cluster-summary]');
  const facts = element(document, 'section', { class: 'cluster-facts-head', 'data-cluster-inspector': group.id }, summary, origin);
  const details = renderClusterDetails(document, model, actions);
  details.querySelector?.('[data-details-section="agents"]')?.remove();
  return [facts, details];
}

function chatPanel(app, t) {
  const document = app.root.ownerDocument;
  const thread = app.thread;
  const panel = element(document, "section", { class: "chat-panel" });
  if (!thread?.chat) {
    const subject = inspectorAgent(app);
    if (!subject) return panel;
    const { sessionView, agentTabs } = frameAgentTabs(app, panel, subject);
    if (agentTabs.unitOnly && agentTabs.tab === 'work') panel.append(unitWork(document, agentTabs, app.language, t));
    else if (sessionView?.tab === 'work') panel.append(renderSessionWork(document, sessionView, app.language, {
      onRetry: async () => { await loadSessionView(app.api, sessionView); if (!app.disposed) renderShell(app); },
      onMore: async () => { await loadSessionView(app.api, sessionView, { older: true }); if (!app.disposed) renderShell(app); },
      onStop: () => stopWorkStep(app, sessionView),
    }, app.api.now()));
    else {
      const transcript = element(document, 'div', {
        class: 'transcript', id: `session-${agentTabs.session.id}-panel`, role: 'tabpanel', 'aria-labelledby': `session-${agentTabs.session.id}-chat`,
      });
      // With no conversation yet, the agent's sessions and the setup of the next one still show (B21b).
      const line = app.mode === 'map' ? appendSessions(app, sessionHost(app), { unit: subject, transcript, messages: [], appendMessage: () => {}, overseer: subject.role === 'overseer' }) : null;
      panel.append(finalHooked(app, 'transcript', transcript, { unit: subject, chat: null }), ...(line ? [line] : []));
      // An agent with no conversation yet still gets the composer; the first message opens the conversation.
      if ((app.store.capabilities ?? []).includes("chat.post")) panel.append(firstMessageComposer(app, t, subject));
    }
    return panel;
  }
  const members = thread.chat.members ?? [];
  const heading = element(document, "header", { class: "chat-heading" },
    element(document, "h2", { class: "chat-title", "data-chat-title": thread.chat.id, text: displayName(thread.chat.title) || thread.chat.id }),
  );
  const group = groupOfChat(app, thread.chat);
  // A room's chat (B21d): bubbles say to whom, agents' names are chips, a passed word and "Read by N" are lines of the timeline.
  const roomPeopleAll = group && app.layout !== 'phone' ? roomUnits(app) : [];
  // A room, and a group chat that is only a chat, say to whom in their bubbles and have the plan in their Work tab; a project's own chat keeps Start a plan.
  const room = group && app.layout !== 'phone' && (group.standIn || isRoom(group, roomPeopleAll)) ? group : null;
  const roomPeople = room ? roomMembers(room, roomPeopleAll) : [];
  const rounds = room ? new Map((roomData(app, thread.chat.id)?.rounds ?? []).map(item => [item.messageId, item])) : new Map();
  const directUnit = thread.chat.kind === "direct" ? unitById(app, members.find((id) => id !== "root:master")) : null;
  const subject = inspectorAgent(app) ?? (directUnit && app.layout !== 'phone' ? directUnit : null);
  const sessionView = subject ? sessionViewFor(app, sessionForUnit(app, subject.id)) : null;
  const agentTabs = subject ? (sessionView ?? unitConversation(app, subject.id)) : null;
  if (agentTabs) agentTabs.detailsTab = app.layout !== 'phone';
  // The phone shows the sessions of a conversation too: its summary, its turns and its state line with Stop or Resume (B21e).
  const sessionUnit = directUnit && (app.layout === 'phone' || app.mode === 'map') && directUnit.role !== 'master' ? directUnit : null;
  let contextNotice = null;
  if (directUnit) heading.querySelector("h2").replaceChildren(unitNameNode(document, directUnit));
  if (members.length > 2) {
    const names = members.map((id) => unitById(app, id) ? unitDisplayName(unitById(app, id)) : readableIdentity(id, text(app.language, 'person'))).join(", ");
    heading.append(element(document, "p", { class: "chat-members", "data-chat-members": String(members.length), text: names }));
  }
  // A room's header names it above the tabs, so its chat has no heading of its own.
  if (!room) panel.append(heading);
  if (agentTabs) {
    panel.className += ' agent-conversation';
    panel.setAttribute('data-agent-tab', agentTabs.tab);
    panel.append(renderSessionTabs(document, agentTabs, app.language, tab => selectSessionTab(app, agentTabs, tab)));
    // The context meter is on every agent's conversation (board 4-10), not only the Overseer's.
    if (sessionView && directUnit) {
      const context = renderContext(document, sessionView, app.language,
        action => sessionView.context ? changeContext(app.api, sessionView, action, () => { if (!app.disposed) renderShell(app); }).catch(() => {})
          : loadSessionView(app.api, sessionView, { context: true }).then(() => { if (!app.disposed) renderShell(app); }));
      contextNotice = context.querySelector('.context-notice'); contextNotice?.remove(); panel.append(context);
    }
  }
  const transcript = element(document, "div", {
    class: "transcript",
    "data-chat": thread.chat.id,
    "data-members": String(thread.chat.members?.length ?? 0),
    "data-total": String(thread.total ?? thread.messages.length),
    "data-pinned": String(Boolean(thread.chat.pinned)),
    "data-listed": String(thread.chat.listed !== false),
    ...(agentTabs ? { id: `session-${agentTabs.session.id}-panel`, role: 'tabpanel', 'aria-labelledby': `session-${agentTabs.session.id}-chat` } : {}),
  });
  const windowed = messageWindow(authoredMessages(thread.messages), {
    nearBottom: thread.nearBottom !== false,
    anchorId: thread.nearBottom === false ? thread.anchorId : null,
    start: thread.windowStart ?? 0,
  });
  thread.windowStart = windowed.start;
  if (sessionView?.session.startedWith && !(sessionUnit && sessionView.session.setup)) {
    const descriptor = sessionView.session.startedWith;
    transcript.append(renderStartedWith(document, descriptor, app.language, { open: sessionView.startedOpen,
      onToggle: open => { sessionView.startedOpen = open; }, cluster: app.store.indexes.groups.get(subject.clusterId)?.title ?? subject.scope?.name ?? '',
      task: app.store.indexes.tasks.get(descriptor.taskId)?.title ?? '', roleName: unitById(app, descriptor.unitId)?.roleName ?? null }));
  }
  // A room's plans live in its chat (boards 7-6, 7-7), as the Work tab keeps showing them; any other chat has the card of its cluster.
  const cards = room ? roomPlanCards(app, thread.chat) : planCards(app, thread.chat); let plansMounted = false;
  if (cards.length) panel.className += ' has-plans';
  if (!windowed.items.length) {
    // An empty list is only "no messages" once the messages were read; while they load, or when reading failed, it says so.
    const reading = app.activity?.get(`chat-load:${thread.chat.id}`);
    // Only the first reading draws the skeleton; a later reload of a conversation already read keeps what it showed.
    if (reading?.phase === "pending" && !thread.read) transcript.append(skeletonMark(document, t("loadingConversation"), "chat", { "data-loading": "chat" }));
    else if (reading?.phase === "error") transcript.append(element(document, "p", { "data-empty": "unread", text: t("chatNotRead") }));
    else {
      const canPost = (app.store.capabilities ?? []).includes("chat.post");
      // An agent's empty chat says what happens to a first message; a cluster or a group keeps its own line.
      if (canPost && agentTabs) transcript.append(element(document, "div", { class: "empty-chat", "data-empty": "chat" }, icon(document, "chats"),
        element(document, "strong", { text: t("noMessagesTitle") }), element(document, "p", { text: t("noMessagesHint") })));
      else transcript.append(element(document, "p", { "data-empty": "chat", text: t(canPost ? "emptyChat" : "emptyChatRead") }));
    }
  }
  // The record line each answered ask leaves (B21a) sits in time among the messages: who asked, what, the answer, when.
  const records = directUnit && app.layout !== "phone" ? [...(app.askRecords?.get(directUnit.id) ?? [])] : [];
  const placeRecords = (until) => {
    while (records.length && (until === null || String(records[0].answeredAt ?? "") <= until)) transcript.append(renderAskRecord(document, records.shift(), { language: app.language, who: unitDisplayName(directUnit) }));
  };
  // The "Read by N" of a group's round shows once, under its last reply, before the person writes again.
  let readBy = null, lineGroup = null;
  const flushRead = () => { if (readBy) transcript.append(renderReadBy(document, { language: app.language, count: readBy })); readBy = null; };
  thread.widgets ??= new Map();
  const openOffers = openSketches(windowed.items);
  const widgetHost = { window: document.defaultView, api: app.api, chatId: thread.chat.id, entries: thread.widgets, pass: app.widgetPass, t, language: app.language,
    readOnly: !app.store.capabilities.includes("settings.write"), desktop: () => (app.embeddedHost ?? document.defaultView?.hivem1nd)?.widgets ?? null,
    onSend: (body, item) => sendFromWidget(app, thread, item, body) };
  const appendMessage = (message) => {
    const stamped = message.timestamp || message.date || "";
    if (stamped) placeRecords(String(stamped));
    const own = message.fromId === "root:master" || unitById(app, message.fromId)?.role === "master";
    if (room && own) flushRead();
    // An agent's message that opens with a member's name is addressed to that member: an outlined bubble, or one line each.
    const addressed = room && !own ? addressedTo(message.body || '', roomPeople) : null;
    const target = addressed?.to ? unitById(app, addressed.to) : null;
    const oneLine = Boolean(room && target && app.roomCompact?.has(room.id));
    const lineOpen = oneLine && Boolean(app.roomOpenLines?.has(message.id));
    const article = element(document, "article", { class: own ? "bubble own" : oneLine ? `bubble rm-msg-line${lineOpen ? ' open' : ''}` : target ? "bubble rm-to" : "bubble",
      "data-from": message.fromId ?? "", "data-own": own ? "true" : "false", ...(target ? { "data-to": target.id } : {}) });
    const when = formatShortTime(app.language, message.timestamp || message.date || "");
    // The sender's name leads every bubble so each message says who wrote it; the time follows, quieter.
    const toWhom = room ? element(document, "span", { class: "bubble-to", text: own ? '' /* the board (7-3a, 7-3c) draws no "to everyone" under the person's own message */ : target ? roomText(app.language, 'to', { name: unitDisplayName(target) }) : '' }) : null;
    article.append(element(document, "p", { class: "bubble-meta" },
      ...(oneLine ? [element(document, "span", { class: "rm-line-av", "aria-hidden": "true" }, pathIcon(document, roomLeader(room, roomPeopleAll)?.id === message.fromId ? 'M12 4a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M18 15a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M12 9v3M7.5 15.5 12 12l4.5 3.5' : 'M4 5h16v14H4zM8 10l3 2-3 2M13 15h3', 'icon'))] : []),
      element(document, "strong", { class: "bubble-from", text: messageSender(app, message) }),
      ...(toWhom?.textContent ? [toWhom] : []),
      ...(when ? [element(document, "time", { class: "bubble-time", text: when })] : []),
      ...(oneLine ? [pathIcon(document, lineOpen ? 'M6 15l6-6 6 6' : 'M6 9l6 6 6-6', 'icon rm-line-chev')] : [])));
    if (oneLine) {
      article.setAttribute('role', 'button'); article.setAttribute('tabindex', '0'); article.setAttribute('aria-expanded', String(lineOpen));
      // A link inside an open line opens; it does not fold the line.
      const toggle = event => { if (event?.target?.closest?.('a')) return; app.roomOpenLines ??= new Set(); if (app.roomOpenLines.has(message.id)) app.roomOpenLines.delete(message.id); else app.roomOpenLines.add(message.id); renderShell(app); };
      article.addEventListener('click', toggle);
      article.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault?.(); toggle(); } });
    }
    const row = element(document, "div", {
      "data-message": message.id,
      "data-read": message.read ? "true" : "false",
      "data-pending": message.pending ? (message.failed ? "failed" : "true") : null,
    });
    const words = room && target ? addressed.body : message.body || message.subject || "";
    // A folded line of a room is one line of plain words; everywhere else the message is drawn formatted.
    if (oneLine && !lineOpen) row.append(...renderSegments(document, plainLine(words), roomPeople));
    else appendMessageText(document, row, words, room ? { decorate: value => renderSegments(document, value, roomPeople).map(part => typeof part === 'string' ? document.createTextNode(part) : part) } : {});
    article.append(row);
    const parts = messageParts(message.attachments);
    if (parts.images.length) {
      thread.galleries ??= new Map();
      article.append(renderGallery(document, { images: parts.images, t, state: galleryState(thread.galleries, message.id, parts.images.length),
        imageFor: (id) => message.pending ? null : chatImage(app, thread.chat.id, id), onChange: () => renderShell(app) }));
    }
    // The screenshots and the console of a test in the browser sit under the text, as the board draws them (4-08).
    if (parts.shots.length) article.append(renderShots(document, parts.shots, { t, imageFor: (id) => message.pending ? null : chatImage(app, thread.chat.id, id) }));
    for (const lines of parts.consoles) article.append(renderConsole(document, lines, { t }));
    // The sketch an agent offers is a widget under the message until the person sends it or sets it aside (4-07a, 4-07b).
    let sketchNode = null;
    if (!message.pending && parts.sketches.length && openOffers.has(message.id) && directUnit) {
      thread.sketches ??= new Map();
      const kept = thread.sketches.get(message.id) ?? { mode: "screen", strokes: [], text: "", busy: false, error: "", closed: false };
      thread.sketches.set(message.id, kept);
      if (!kept.closed) sketchNode = (renderSketch(document, { language: app.language, draft: kept, onChange: () => renderShell(app), onCancel: () => { kept.closed = true; renderShell(app); },
        onSend: (draft) => {
          draft.busy = true; draft.error = "";
          renderShell(app);
          sendSketch(app, thread, directUnit, parts.sketches[0], draft, message.id).then(() => { thread.sketches.delete(message.id); }).catch((error) => { draft.error = error?.message ?? String(error); })
            .finally(() => { draft.busy = false; if (!app.disposed) renderShell(app); });
        } }));
    }
    if (parts.actions.length) article.append(renderActions(document, parts.actions, { t, titleOf: (action) => chatActionTitle(app, action), onOpen: (action) => openChatAction(app, action) }));
    // The team the Overseer made is a card of its agents; a refusal of a client that is not connected offers two ways on (6-09a, 6-09b).
    for (const team of parts.teams) { const card = teamCardFor(app, team); if (card) article.append(card); }
    if (parts.offers.length && !message.pending) article.append(renderProviderOffer(document, { language: app.language, offers: parts.offers, onUse: offer => useClientInstead(app, thread, offer), onSettings: () => navigate(app, 'settings', 'agents') }));
    // An inline widget sits under the text; a floating one draws nothing here. A widget's answer says where it came from.
    if (!message.pending && parts.widgets.length) article.className += ' has-widget';
    if (!message.pending) for (const item of parts.widgets) article.append(inlineWidget(document, widgetHost, message, item));
    // The floating windows kept from the last session learn their package's hash from the parts of the messages the app reads.
    if (!message.pending && parts.floating.length) app.widgetLayer?.know(thread.chat.id, parts.floating);
    // A widget file an agent gave is a card that saves it.
    for (const file of parts.files) {
      article.append(renderFileCard(document, { language: app.language, label: file.label, size: file.size, onSave: () => {
        void saveWidgetFile({ api: app.api, document, chatId: thread.chat.id, assetId: file.assetId, label: file.label, language: app.language,
          desktop: (app.embeddedHost ?? document.defaultView?.hivem1nd)?.widgets ?? null });
      } }));
    }
    if (parts.answer) article.append(sentFromWidget(document, t));
    if (own) {
      Object.assign(article.style, { background: "transparent", color: "var(--text)", padding: "0 0 0 24px", gap: "4px" });
      // A message of pictures or buttons alone has no text, so it draws no empty bubble.
      if (row.textContent || message.failed) Object.assign(row.style, { background: "var(--me)", color: "var(--me-text)", padding: "8px 16px", borderRadius: "16px 16px 4px 16px", fontSize: "14.5px", ...(message.failed ? { border: "1px solid var(--error)" } : {}) });
      const meta = article.querySelector(".bubble-meta");
      Object.assign(meta.style, { justifyContent: "flex-end", color: "var(--mute)" });
      const { key: state, at } = sentLineState(message, { queued: queuedBehindTurn(message, sessionUnit?.live) });
      const label = sendText(app, state, { time: at ? formatClock(app.language, at) : "" });
      const status = message.pending && !message.failed ? progressMark(document, label) : element(document, "span", { text: label });
      status.setAttribute("data-send-state", state);
      Object.assign(status.style, { fontSize: "12px", color: message.failed ? "var(--error)" : "var(--mute)", justifySelf: "end" });
      if (!message.pending && !message.failed) status.prepend?.(element(document, "span", { "aria-hidden": "true", text: "✓", style: "font-size:12px;margin-right:8px" }));
      article.append(status);
    }
    if (message.failed) {
      article.append(element(document, "button", {
        type: "button",
        class: "btn",
        "data-action": "retry-message",
        "data-operation": message.operationId,
        title: sendText(app, "retryHint"),
        style: "font-size:12px;font-weight:700;min-height:32px",
        text: t("retry"),
        onclick: () => {
          const task = retryMessage(app.api, thread, message.operationId);
          const chatKey = `chat:${thread.chat.id}`;
          if (!app.disposed) renderShell(app);
          task?.then(() => {
            clearMatchedError(app, chatKey);
            if (!app.disposed) renderShell(app);
          }).catch((error) => noteAction(app, error, chatKey));
        },
      }));
    }
    // One-line messages in a row share one frame; any other message closes it.
    if (oneLine) {
      if (!lineGroup || transcript.lastChild !== lineGroup) { lineGroup = element(document, 'div', { class: 'rm-lines', 'data-room-lines': 'true' }); transcript.append(lineGroup); }
      lineGroup.append(article);
    } else { lineGroup = null; transcript.append(article); if (sketchNode) transcript.append(sketchNode); }
    // An agent that is also a member of another room and names it read it there (B21d, an agent in two rooms).
    const readIn = room && !own ? alsoReadIn(message, room, [...app.store.indexes.groups.values()], roomPeopleAll) : null;
    if (readIn) { lineGroup = null; transcript.append(renderAlsoRead(document, { language: app.language, name: messageSender(app, message), room: displayName(readIn.title), id: readIn.id })); }
    if (own && !plansMounted) { transcript.append(...cards); plansMounted = true; }
    // The round the person's message opened: the word the leader passed, and once a group's round is over, who read it only.
    const round = own ? rounds.get(message.id) : null;
    if (round) {
      for (const pass of round.passed ?? []) {
        transcript.append(renderPassLine(document, { language: app.language, lead: unitById(app, pass.by) ? unitDisplayName(unitById(app, pass.by)) : pass.by, to: unitById(app, pass.to) ? unitDisplayName(unitById(app, pass.to)) : pass.to, at: pass.at }));
      }
      if (round.done && round.readBy > 0) readBy = round.readBy;
    }
  };
  // An agent's conversation on the desktop holds its sessions (B21b): each one's setup summary and brief where it started, the
  // messages, each turn's folded process, the setup of a session not started yet, and the state line above the message box.
  let sessionState = null;
  if (sessionUnit) {
    sessionState = appendSessions(app, sessionHost(app), { unit: sessionUnit, transcript, messages: windowed.items, appendMessage, overseer: sessionUnit.role === 'overseer' });
    if (transcript.querySelector?.('.ss-setup, .ss-sum')) transcript.querySelector('[data-empty="chat"]')?.remove?.();
  } else for (const message of windowed.items) appendMessage(message);
  placeRecords(null);
  flushRead();
  if (!plansMounted) transcript.append(...cards);
  if (contextNotice) transcript.append(contextNotice);
  // The plan being edited opens larger, as a sheet over the chat and the canvas; closing it returns to the card in the chat (B21b).
  const planSheet = app.planDraft?.draft.chatId === thread.chat.id && app.layout !== 'phone' ? renderPlanSheet(app) : null;
  // A room's plan is asked for in its chat and kept in its Work tab (B21d); a cluster keeps its Start a plan.
  if (group && !room && app.layout !== 'phone') {
    const lead = clusterLead(group, app.unitList?.catalog ?? []);
    transcript.append(mapButton(app, 'start-plan', startText(app.language, 'startPlan'), () => openPlanDraft(app, group).catch(error => noteAction(app, error))));
    if (app.waitingRecord?.item?.planId && app.waitingRecord.item.chatId === thread.chat.id) transcript.append(renderWaitingRecord(app, t));
  }
  if (thread.unseen) transcript.append(element(document, "p", { "data-new-messages": "true", text: t("newMessages") }));
  let lastScrollTop = null;
  transcript.addEventListener("scroll", () => {
    // A list taken out of the page by a redraw reports a scroll to 0; it must not overwrite where the person was reading.
    if (!transcript.isConnected) return;
    const previous = lastScrollTop;
    lastScrollTop = transcript.scrollTop;
    thread.scrollTop = transcript.scrollTop;
    // Scrolling up to the top loads the earlier messages by itself: there is no button for it. Only a move upward within
    // this drawn list counts, so opening or redrawing a conversation, which restores its place, never loads them.
    if (previous !== null && transcript.scrollTop < previous && transcript.scrollTop <= OLDER_EDGE
      && (thread.nextCursor || (thread.windowStart ?? 0) > 0)) loadOlder(app);
    const before = thread.nearBottom;
    thread.readPause = false;
    updateNearBottom(thread, transcript);
    if (thread.nearBottom) thread.unseen = 0;
    measureVisible(thread, transcript);
    dropPendingReads(thread);
    if (thread.nearBottom !== before) {
      renderShell(app);
      return;
    }
    postVisibleReads(app.api, thread).then((result) => {
      if (result) clearMatchedError(app, `read:${thread.chat.id}`);
      if (result && !app.disposed) renderShell(app);
    }).catch((error) => {
      thread.readPause = true;
      noteAction(app, error, `read:${thread.chat.id}`);
    });
  });
  const row = element(document, "div", { class: "action-row" });
  const caps = app.store.capabilities ?? [];
  // An agent's conversation keeps Pin and Remove from the list in its ··· menu, not between the messages and the composer.
  if (caps.includes("chat.manage") && !group && !agentTabs) {
    const managing = activityPending(app, `chat-manage:${thread.chat.id}`);
    const manageButton = (action, label, change) => element(document, "button", {
      type: "button",
      class: "btn",
      "data-action": action,
      "aria-busy": managing ? "true" : "false",
      disabled: managing ? "" : null,
      onclick: () => changeChat(app, change),
    }, managing ? progressMark(document, t("working")) : label);
    if (thread.chat.pinned !== true) row.append(manageButton("pin", t("pin"), { pinned: true }));
    if (thread.chat.listed !== false) row.append(manageButton("unlist", t("removeFromList"), { listed: false }));
    if (thread.chat.listed === false) row.append(manageButton("reopen", t("reopenChat"), { listed: true }));
  }
  if (agentTabs?.unitOnly && agentTabs.tab === 'work') panel.append(unitWork(document, agentTabs, app.language, t));
  else if (sessionView?.tab === 'work') {
    const work = renderSessionWork(document, sessionView, app.language, {
      onRetry: async () => { await loadSessionView(app.api, sessionView); if (!app.disposed) renderShell(app); },
      onMore: async () => { await loadSessionView(app.api, sessionView, { older: true }); if (!app.disposed) renderShell(app); },
      onStop: () => stopWorkStep(app, sessionView),
    }, app.api.now());
    work.scrollTop = sessionView.scrollTop; work.addEventListener('scroll', () => { sessionView.scrollTop = work.scrollTop; });
    panel.append(work);
  } else panel.append(finalHooked(app, 'transcript', transcript, { unit: subject ?? directUnit, chat: thread.chat }), row, ...(sessionState ? [sessionState] : []));
  if (caps.includes("chat.post")) {
    const composer = element(document, "input", { class: "composer", "data-composer": "true", "data-chat": thread.chat.id, "data-keep": keepId("chat", thread.chat.id), "aria-label": t("send") });
    const savedChat = inputDrafts(app).chats.get(thread.chat.id);
    composer.value = savedChat?.value ?? thread.composer ?? "";
    if (thread.composerSelection?.every(Number.isInteger)) composer.setSelectionRange?.(...thread.composerSelection);
    composer.addEventListener("input", () => {
      const draft = fieldDraft(composer);
      inputDrafts(app).chats.set(thread.chat.id, draft);
      thread.composer = draft.value;
      syncViewerDirty(app);
    });
    // Enter sends, as in any chat; a composition in progress (an accent or an IME) is left to finish first. While the @ list of a
    // room is open, Enter picks from it instead.
    composer.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing || (room && thread.mentionPick)) return;
      event.preventDefault?.();
      submitComposer(app, composer);
    });
    // The board's composer: the field names who it goes to, with Send inside it and the hint below.
    const send = element(document, "button", {
      type: "button",
      class: "composer-send",
      "data-action": "send",
      "aria-label": t("send"),
      title: t("send"),
      onclick: () => submitComposer(app, composer),
    }, icon(document, "send"));
    const recipient = directUnit?.role === 'overseer' && !directUnit.alias ? (app.language === 'es' ? 'el Overseer' : 'the Overseer') : directUnit ? unitDisplayName(directUnit) : '';
    // A conversation whose next session is being set up asks for its first message, like one that has not started: the box draws no model chip (G5, board dv-kit chipFor).
    const settingUp = Boolean(sessionUnit && pendingSetup(app, sessionUnit));
    const name = settingUp ? sessionText(app.language, sessionUnit.role === 'overseer' ? 'firstMessageOverseer' : 'firstMessage')
      : group ? t("messageTheGroup") : directUnit ? t(app.layout === 'phone' || app.mode === 'map' ? 'messageTo' : 'messageUnit', { name: recipient, unit: directUnit.alias || displayName(directUnit.unit) }) : t("composerLabel");
    const hint = group ? startText(app.language, 'goesToLead') : directUnit ? startText(app.language, 'readsNext') : t("composerHint");
    composer.setAttribute("aria-label", name);
    composer.setAttribute("placeholder", name);
    const hintId = `composer-hint-${thread.chat.id}`;
    if (app.layout === 'phone' || app.mode !== 'map' || !directUnit) composer.setAttribute("aria-describedby", hintId);
    const attach = element(document, "button", { type: "button", class: "composer-attach", "data-action": "attach", "aria-label": t("attachToMessage"), title: t("attachToMessage"),
      onclick: () => openAttachDialog(app, thread) }, icon(document, "plus"));
    if (room) {
      panel.append(...[roomComposer(app, { thread, room, members: roomPeople, leader: roomLeader(room, roomPeopleAll), composer, attach, send })].flat());
      if (planSheet) panel.append(planSheet);
      return panel;
    }
    panel.append(finalHooked(app, 'composer', element(document, "label", { class: "field composer-field" },
      element(document, "span", { class: "field-label visually-hidden", text: name }),
      thread.parts?.length ? renderPendingParts(document, thread.parts, { t, titleOf: (action) => chatActionTitle(app, action), onRemove: (part) => removePart(app, thread, part) }) : null,
      element(document, "div", { class: "composer-row" }, attach, composer, send),
      app.layout !== 'phone' && app.mode === 'map' && directUnit ? null : element(document, "p", { class: "field-hint", id: hintId, text: hint })), { unit: directUnit ?? subject, chat: thread.chat, ...(settingUp ? { setup: true } : {}) }));
  }
  if (planSheet) panel.append(planSheet);
  return panel;
}

// A room's message box (B21d): the text, then the line that says who answers before sending and Send. Typing @ opens the list of the
// members not named yet; the arrows move in it, Enter or Tab names the marked one, Escape closes it.
function roomComposer(app, { thread, room, members, leader, composer, attach, send }) {
  const document = app.root.ownerDocument;
  const name = roomText(app.language, 'messageTo', { name: displayName(room.title) });
  composer.setAttribute('aria-label', name); composer.setAttribute('placeholder', name);
  composer.setAttribute('aria-autocomplete', 'list'); composer.setAttribute('aria-controls', 'room-mention-list');
  const line = element(document, 'div', { class: 'rm-answers-host' });
  const host = () => composer.closest?.('[data-room-panel]') ?? composer.closest?.('.chat-panel');
  const pick = unit => {
    const next = insertMention(composer.value, composer.selectionStart ?? composer.value.length, unit);
    composer.value = next.value; composer.setSelectionRange?.(next.caret, next.caret);
    thread.mentionPick = null;
    const draft = fieldDraft(composer); inputDrafts(app).chats.set(thread.chat.id, draft); thread.composer = draft.value;
    refresh(); composer.focus?.();
  };
  const paint = () => {
    host()?.querySelector?.('.rm-pick')?.remove?.();
    composer.setAttribute('aria-expanded', String(Boolean(thread.mentionPick)));
    if (!thread.mentionPick) { composer.removeAttribute('aria-activedescendant'); return; }
    const list = renderMentionPicker(document, { language: app.language, items: thread.mentionPick.choices, active: thread.mentionPick.active, onPick: pick, leadId: leader?.id ?? null });
    composer.setAttribute('aria-activedescendant', `room-mention-${thread.mentionPick.active}`);
    const panel = host();
    if (panel) { panel.append(list); placeMentionPicker(panel); }
  };
  const refresh = () => {
    const named = mentionsIn(composer.value, members);
    line.replaceChildren(renderAnswerLine(document, answerLine(app.language, { members, leader, mentions: named })));
    const query = mentionQuery(composer.value, composer.selectionStart ?? composer.value.length);
    const choices = query ? mentionChoices(members, named, query.query) : [];
    thread.mentionPick = choices.length ? { choices, active: Math.min(thread.mentionPick?.active ?? 0, choices.length - 1) } : null;
    paint();
  };
  composer.addEventListener('input', refresh);
  composer.addEventListener('click', refresh);
  composer.addEventListener('keydown', event => {
    const open = thread.mentionPick;
    if (!open) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      open.active = (open.active + (event.key === 'ArrowDown' ? 1 : -1) + open.choices.length) % open.choices.length; paint();
    } else if ((event.key === 'Enter' && !event.isComposing) || event.key === 'Tab') pick(open.choices[open.active]);
    else if (event.key === 'Escape') { thread.mentionPick = null; paint(); }
    else return;
    event.preventDefault?.(); event.stopPropagation?.();
  });
  // The first draw: the answer line for what is already written, and the list when the draft ends in an open @.
  const named = mentionsIn(composer.value, members);
  line.append(renderAnswerLine(document, answerLine(app.language, { members, leader, mentions: named })));
  const field = finalHooked(app, 'composer', element(document, 'label', { class: 'field composer-field rm-composer', 'data-room-composer': room.id },
    element(document, 'span', { class: 'field-label visually-hidden', text: name }),
    thread.parts?.length ? renderPendingParts(document, thread.parts, { t: key => text(app.language, key), titleOf: action => chatActionTitle(app, action), onRemove: part => removePart(app, thread, part) }) : null,
    element(document, 'div', { class: 'composer-row' }, composer),
    element(document, 'div', { class: 'rm-composer-foot' }, attach, line, send)), { unit: null, chat: thread.chat });
  if (thread.mentionPick) {
    const query = mentionQuery(composer.value, composer.value.length);
    const choices = query ? mentionChoices(members, named, query.query) : [];
    thread.mentionPick = choices.length ? { choices, active: Math.min(thread.mentionPick.active ?? 0, choices.length - 1) } : null;
    if (thread.mentionPick) {
      composer.setAttribute('aria-expanded', 'true'); composer.setAttribute('aria-activedescendant', `room-mention-${thread.mentionPick.active}`);
      return [renderMentionPicker(document, { language: app.language, items: thread.mentionPick.choices, active: thread.mentionPick.active, onPick: pick, leadId: leader?.id ?? null }), field];
    }
  }
  return field;
}

function renderPlanSheet(app) {
  const document = app.root.ownerDocument, draft = app.planDraft.draft;
  const close = () => { if (!app.planDraft?.busy) { app.planDraft = null; renderShell(app); } };
  const sheet = element(document, 'section', { class: 'ss-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': draft.title || startText(app.language, 'plan'), 'data-plan-sheet': draft.id ?? 'new',
    onkeydown: event => { if (event.key === 'Escape') { event.preventDefault?.(); close(); } } },
  element(document, 'button', { type: 'button', class: 'icon-button ss-sheet-close', 'data-action': 'close-plan-sheet', 'aria-label': startText(app.language, 'close'), title: startText(app.language, 'close'), onclick: close }, icon(document, 'close')),
  renderPlanDraft(app));
  return element(document, 'div', { class: 'ss-scrim', 'data-plan-scrim': 'true', onclick: event => { if (event.target?.classList?.contains?.('ss-scrim')) close(); } }, sheet);
}

// A picture of a chat is fetched once with the credential and kept as a blob URL; the view asks again on every draw.
function chatImage(app, chatId, assetId) {
  app.chatImages ??= new Map();
  const key = `${chatId}/${assetId}`;
  const known = app.chatImages.get(key);
  if (known) return known.state === "ready" ? { url: known.image.url } : known.state === "failed" ? { failed: true } : null;
  const record = { state: "loading", image: null };
  app.chatImages.set(key, record);
  fetchAsset(app.api, { url: `/api/v1/chats/${encodeURIComponent(chatId)}/assets/${encodeURIComponent(assetId)}` }).then((image) => {
    if (app.disposed) return image.revoke();
    record.state = "ready";
    record.image = image;
    // The oldest pictures are let go once many are held, and fetched again if they are shown again.
    for (const [old, entry] of app.chatImages) {
      if (app.chatImages.size <= CHAT_IMAGES_HELD) break;
      if (entry.state !== "ready" || old === key) continue;
      entry.image.revoke();
      app.chatImages.delete(old);
    }
  }).catch(() => { record.state = "failed"; }).finally(() => { if (!app.disposed) renderShell(app); });
  return null;
}

const CHAT_IMAGES_HELD = 120;

function chatActionTitle(app, action) {
  if (action.kind === "task") return app.store.indexes.tasks.get(action.target)?.title ?? "";
  return "";
}

function openChatAction(app, action) {
  if (action.kind === "task") {
    openWaitingItem(app, { id: `chat-task:${action.target}`, taskId: action.target, title: action.label || action.target });
    if (app.layout === "phone") navigate(app, "waiting");
    else {
      app.waitingOpen = true;
      app.mode = "map";
      renderShell(app);
    }
    return;
  }
  navigate(app, action.kind === "text" ? "document" : "blueprint");
}

async function openAttachDialog(app, thread) {
  const document = app.root.ownerDocument;
  if (document.querySelector?.("[data-attach-dialog]")) return;
  const t = (key, values) => text(app.language, key, values);
  const choices = { task: [...app.store.indexes.tasks.values()].filter((task) => task.status === "open" || task.status === "review")
    .map((task) => ({ id: task.id, title: `${task.number ?? ""} ${task.title ?? ""}`.trim() })) };
  // Boards and texts are offered where they can be opened: on the computer.
  if (app.layout !== "phone" && (app.store.capabilities ?? []).includes("editor.read")) {
    const [boards, texts] = await Promise.allSettled([collectPages(app.api, "/blueprint/boards", { limit: 50 }), collectPages(app.api, "/void/texts", { limit: 50 })]);
    choices.board = boards.status === "fulfilled" ? boards.value.items.map((item) => ({ id: item.id, title: item.title || item.path || item.id })) : [];
    choices.text = texts.status === "fulfilled" ? texts.value.items.map((item) => ({ id: item.id, title: item.title || item.path || item.id })) : [];
  }
  if (app.disposed || document.querySelector?.("[data-attach-dialog]")) return;
  const dialog = renderAttachDialog(document, { t, choices,
    onImages: (files) => addImages(app, thread, files),
    onAdd: (part) => { (thread.parts ??= []).push(part); renderShell(app); } });
  document.body.append(dialog);
  dialog.showModal();
}

// A picture the service would refuse is named at once, and so is one it did refuse; any other failure reads as usual.
function noteImage(app, error, key) {
  if (!["asset_too_large", "invalid_asset"].includes(error?.code)) return noteAction(app, error, key);
  showOutcome(app, (language) => text(language, "attachImageRejected"), error.code, "error", null, key);
  if (!app.disposed) renderShell(app);
}

function addImages(app, thread, files) {
  const chatId = thread.chat.id;
  for (const file of files) {
    if (!IMAGE_TYPES.includes(file.type) || file.size > IMAGE_MAX_BYTES) {
      noteImage(app, { code: IMAGE_TYPES.includes(file.type) ? "asset_too_large" : "invalid_asset" }, `chat:${chatId}`);
      continue;
    }
    const preview = app.api.createObjectURL?.(file) ?? null;
    if (preview) app.api.blobs.add(preview);
    const part = { kind: "image", path: null, uploading: true, preview };
    (thread.parts ??= []).push(part);
    uploadChatImage(app.api, chatId, file).then((result) => {
      part.path = result.data.id;
      part.uploading = false;
      clearMatchedError(app, `chat:${chatId}`);
    }).catch((error) => {
      removePart(app, thread, part, false);
      noteImage(app, error, `chat:${chatId}`);
    }).finally(() => { if (!app.disposed) renderShell(app); });
  }
  renderShell(app);
}

function removePart(app, thread, part, render = true) {
  thread.parts = (thread.parts ?? []).filter((item) => item !== part);
  releasePart(app, part);
  if (render && !app.disposed) renderShell(app);
}

function releasePart(app, part) {
  if (!part.preview) return;
  app.api.blobs.delete(part.preview);
  app.api.revokeObjectURL?.(part.preview);
  part.preview = null;
}

function dropPendingReads(thread) {
  const visible = thread?.visibleIds;
  if (!visible?.size) return;
  for (const message of thread.messages ?? []) {
    if (message.pending) visible.delete(message.id);
  }
}

function syncChatReads(app) {
  const transcript = app.root.querySelector?.(".transcript");
  const thread = app.thread;
  if (!transcript || !thread?.chat || thread.readPause) return;
  measureVisible(thread, transcript);
  dropPendingReads(thread);
  postVisibleReads(app.api, thread).then((result) => {
    if (result) clearMatchedError(app, `read:${thread.chat.id}`);
    if (result && !app.disposed) renderShell(app);
  }).catch((error) => {
    if (app.disposed) return;
    thread.readPause = true;
    noteAction(app, error, `read:${thread.chat.id}`);
  });
}

function takePendingChat(app) {
  const pending = app.pendingChat;
  if (!pending || app.chatOpening) return;
  app.pendingChat = null;
  app.chatOpening = true;
  const wanted = pending.unitId;
  const stillSelected = () => app.store.selected.unitId === wanted;
  const finish = () => {
    app.chatOpening = false;
    if (!app.disposed && app.pendingChat) takePendingChat(app);
  };
  const existing = [...(app.chatList?.catalog ?? []), ...app.store.indexes.chats.values()].find(chat => chat.kind === 'direct'
    && chat.members?.length === 2 && chat.members.includes(wanted) && chat.members.includes('root:master') && !chat.archived);
  if (app.layout !== 'phone' && existing && stillSelected()) {
    Promise.resolve(showChat(app, existing)).finally(finish);
    return;
  }
  if (!pending.create) {
    openExistingDirect(app, pending.unitId, stillSelected).finally(finish);
    return;
  }
  app.phoneChatNote = false;
  settle(app, `open-chat:${pending.unitId}`, text(app.language, "loadingConversation"), async (record) => {
    const result = await openDirectChat(app.api, [pending.unitId], record.operation);
    if (!stillSelected()) return;
    await showChat(app, result.data);
  }).finally(finish);
}

function openExistingDirect(app, unitId, accept = () => true) {
  return settle(app, `direct:${unitId}`, text(app.language, "loadingConversation"), async () => {
    const chat = await findDirectChat(app.api, unitId);
    if (!accept()) return;
    app.tab = "chats";
    if (chat) {
      app.phoneChatNote = false;
      await showChat(app, chat);
      return;
    }
    app.phoneChatNote = true;
  });
}

function showChat(app, chat) {
  captureInputs(app);
  retainConversationViewport(app);
  const directId = chat.kind === 'direct' ? chat.members?.find(id => id !== 'root:master') : null;
  const group = app.store.indexes.groups.get(chat.id);
  app.store.selected.chatId = chat.id;
  app.store.selected.groupId = group && !group.deleted ? group.id : null;
  if (group) app.store.selected.unitId = null;
  else if (directId && (app.store.audience === 'phone' || app.layout !== 'phone')) {
    app.store.selected.unitId = directId;
    if (app.inspectorData?.unitId !== directId && !activityPending(app, `inspector:${directId}`)) loadInspector(app, directId);
  } else app.store.selected.unitId = null;
  if (app.mapState) {
    app.mapState.selectedGroupId = app.store.selected.groupId;
    if (group || !app.store.selected.unitId) app.mapState.selection.clear();
    else if (app.store.selected.unitId && app.layout !== 'phone') app.mapState.selection = new Set(unitById(app, app.store.selected.unitId)?.role === 'overseer' ? [] : [app.store.selected.unitId]);
  }
  app.chatThreads ??= new Map();
  app.thread = app.chatThreads.get(chat.id) ?? createThread(chat);
  app.thread.chat = chat;
  app.chatThreads.set(chat.id, app.thread);
  const thread = app.thread;
  const saved = inputDrafts(app).chats.get(chat.id);
  if (saved) app.thread.composer = saved.value;
  return settle(app, `chat-load:${chat.id}`, text(app.language, "loadingConversation"), async () => {
    await loadMessages(app.api, thread);
    thread.read = true;
  });
}

function changeChat(app, change) {
  const chat = app.thread?.chat;
  if (!chat) return;
  settle(app, `chat-manage:${chat.id}`, text(app.language, "working"), async (record) => {
    const result = await manageChat(app.api, chat, change, record.operation);
    app.thread.chat = result.data;
  });
}

function loadOlder(app) {
  const host = app.root.querySelector?.(".transcript");
  const anchor = host?.querySelector?.("[data-message]");
  const measuredId = anchor?.getAttribute?.("data-message") ?? null;
  const measuredOffset = anchor?.offsetTop ?? 0;
  // Scrolling fires many events at the top; one load runs at a time.
  if (!app.thread?.chat || app.thread.loadingOlder) return;
  const thread = app.thread;
  thread.loadingOlder = true;
  const done = () => { thread.loadingOlder = false; };
  if (app.thread) {
    app.thread.nearBottom = false;
    if (measuredId) app.thread.anchorId = measuredId;
  }
  const keepInView = () => {
    if (app.disposed || !measuredId) return;
    revealAbove(app.thread, measuredId);
    renderShell(app);
    const next = app.root.querySelector?.(".transcript");
    const node = next?.querySelector?.(`[data-message="${measuredId}"]`);
    if (next && node) next.scrollTop += (node.offsetTop ?? 0) - measuredOffset;
  };
  // Messages already loaded above the window need no request: the window moves up to them.
  if (!app.thread.nextCursor) { try { keepInView(); } finally { done(); } return; }
  track(app, `older:${app.thread.chat.id}`, text(app.language, "loadingConversation"), async () => {
    await loadMessages(app.api, app.thread, true);
  }).then(keepInView).catch((error) => noteAction(app, error)).finally(done);
}

// The window opens above the message the person was reading, which stays in it near the bottom, so the older ones show.
function revealAbove(thread, messageId) {
  const list = authoredMessages(thread.messages);
  const index = list.findIndex((message) => message.id === messageId);
  if (index < 0) return;
  const start = Math.max(0, index - (MESSAGE_WINDOW - 10));
  thread.windowStart = start;
  thread.anchorId = list[start]?.id ?? null;
  thread.nearBottom = false;
}

function firstMessageComposer(app, t, unit) {
  const document = app.root.ownerDocument;
  const name = t("messageUnit", { unit: unit.alias || displayName(unit.unit) });
  const hint = startText(app.language, 'readsNext');
  const key = `first:${unit.id}`;
  // Not data-composer: that marks an open conversation, which this agent does not have yet.
  const composer = element(document, "input", { class: "composer", "data-first-message": unit.id, "data-keep": keepId("chat", key), "aria-label": name, placeholder: name });
  composer.value = inputDrafts(app).chats.get(key)?.value ?? "";
  composer.addEventListener("input", () => { inputDrafts(app).chats.set(key, fieldDraft(composer)); syncViewerDirty(app); });
  const send = element(document, "button", { type: "button", class: "composer-send", "data-action": "send-first", "aria-label": t("send"), title: t("send"),
    onclick: () => sendFirstMessage(app, unit, composer) }, icon(document, "send"));
  const hintId = `composer-hint-${key}`;
  composer.setAttribute("aria-describedby", hintId);
  return finalHooked(app, 'composer', element(document, "label", { class: "field composer-field" },
    element(document, "span", { class: "field-label visually-hidden", text: name }),
    element(document, "div", { class: "composer-row" }, composer, send),
    element(document, "p", { class: "field-hint", id: hintId, text: hint })), { unit, chat: null });
}

// The first message opens the direct conversation with the agent, then goes out as any other message.
function sendFirstMessage(app, unit, composer) {
  const body = composer.value;
  if (!body.trim()) return;
  // Its own key: selecting the agent may already be opening its conversation under open-chat.
  settle(app, `first-message:${unit.id}`, text(app.language, "loadingConversation"), async (record) => {
    const result = await openDirectChat(app.api, [unit.id], record.operation);
    // showChat opens the thread before it loads; the person may switch chats while it loads, so the message keeps this thread.
    const loading = showChat(app, result.data);
    const thread = app.thread;
    await loading;
    clearInputDraft(app, "chat", `first:${unit.id}`);
    // A session not started yet starts with the setup above, after the message is in the conversation (B21b).
    if (pendingSetup(app, unit)) { await startUnitSession(app, sessionHost(app), unit, body); syncViewerDirty(app); return; }
    await postMessage(app.api, thread, { body });
    syncViewerDirty(app);
  }).finally(() => { if (!app.disposed) renderShell(app); });
}

function submitComposer(app, composer) {
  const thread = app.thread;
  const chatId = thread?.chat?.id;
  const draft = composer.value;
  // The first message of a session not started yet starts it with the setup above (B21b).
  const agent = thread?.chat?.kind === 'direct' ? unitById(app, (thread.chat.members ?? []).find(id => id !== 'root:master')) : null;
  if (app.layout !== 'phone' && pendingSetup(app, agent)) {
    if (!draft.trim()) return;
    composer.value = ''; clearInputDraft(app, 'chat', chatId);
    startUnitSession(app, sessionHost(app), agent, draft.trim());
    return;
  }
  const parts = thread?.parts ?? [];
  // A picture still uploading has no id yet, so the message waits for it.
  if (!chatId || (!draft.trim() && !parts.length) || parts.some((part) => part.uploading || !part.path)) return;
  const attachments = parts.map(({ kind, path, label }) => ({ kind, path, ...(label ? { label } : {}) }));
  // A room message names its agents (B21d): the service wakes them, or the leader, or the group in turn.
  const roomGroup = groupOfChat(app, thread.chat);
  const mentions = roomGroup && app.layout !== 'phone' && (roomGroup.standIn || isRoom(roomGroup, roomUnits(app))) ? mentionsIn(draft, roomMembers(roomGroup, roomUnits(app))) : [];
  thread.mentionPick = null;
  const task = postMessage(app.api, thread, { body: draft, ...(attachments.length ? { attachments } : {}), ...(mentions.length ? { mentions } : {}) });
  for (const part of parts) releasePart(app, part);
  thread.parts = [];
  composer.value = "";
  clearInputDraft(app, "chat", chatId);
  inputDrafts(app).focus = { kind: "field", id: keepId("chat", chatId), start: 0, end: 0 };
  if (!app.disposed) renderShell(app);
  task.then(() => {
    syncViewerDirty(app);
    clearMatchedError(app, chatId ? `chat:${chatId}` : null);
    if (!app.disposed) renderShell(app);
  }).catch((error) => noteAction(app, error, chatId ? `chat:${chatId}` : null));
}

function noteAction(app, error, key = null) {
  showOutcome(app, (language) => actionText(language, error?.code), error?.code ?? null, "error", null, key);
  if (!app.disposed) renderShell(app);
}

function namedStartStep(error) {
  const step = typeof error?.step === 'string' ? error.step.trim() : '';
  if (!step || step.length > 40 || /[.!?]/.test(step) || step.split(/\s+/).length > 3) return '';
  return step;
}

function sessionFailureText(language, client, error) {
  const step = namedStartStep(error);
  if (step) return text(language, 'startStepFailed', { client, step });
  return `${text(language, 'startUnanswered', { client })} ${text(language, 'nothingStarted')}`;
}

function renderInspector(app, t, selected) {
  const document = app.root.ownerDocument;
  const panel = element(document, "div", { class: "review-panel" });
  const data = app.inspectorData;
  if (selected) {
    const card = renderUnit(document, selected, t, app.language);
    card.querySelector("h3")?.replaceChildren(unitNameNode(document, selected));
    const extra = trackDisclosure(app, element(document, "details", { class: "unit-metadata" }, element(document, "summary", { text: t("details") })), keepId("unit-metadata", selected.id));
    for (const child of [...card.children].slice(1)) { child.remove(); extra.append(child); }
    const session = data?.unitId === selected.id ? data.sessions?.find((item) => item.state !== "stopped") : app.store.view?.sessions?.find((item) => item.unitId === selected.id && item.state !== "stopped");
    const namedClient = clientLabel(session?.client, app.language);
    const runs = !selected.sessionIds?.length ? t("finalNotStarted") : session?.launchKind === "manual-app" ? t("runsApp", { client: namedClient }) : session?.launchKind === "cli" ? t("runsCli", { client: namedClient }) : namedClient || t("unknown");
    const facts = element(document, "div", { class: "unit-facts", "data-unit-facts": "true" });
    const checkout = checkoutSession(app, selected);
    const where = checkoutFacts(t, app.language, { session: checkout, local: startMachine(app), entry: checkout && app.checkouts?.get(checkout.id), root: selected.scope?.kind === "root" });
    const catalog = (app.startAgents?.connectedClients ?? []).find((item) => item.id === selected.runsIn?.client);
    const model = selected.model ? catalogLabel(catalog?.models?.find((item) => item.id === selected.model)?.title, selected.model, app.language) : t("finalDefaultModel");
    // The Overseer reports to no one, so its facts carry no such line.
    const reportsTo = selected.role === "overseer" ? [] : [["finalReportsTo", selected.leadId ? unitDisplayName(unitById(app, selected.leadId)) : t("finalNoLead")]];
    for (const [key, value, title] of [["machine", selected.machine], ["finalRunsIn", runs], ...where, ["model", model], ...reportsTo]) facts.append(element(document, "p", { text: `${t(key)}: ${value ?? t("unknown")}`, ...(title ? { title } : {}) }));
    card.append(facts, extra);
    if (app.connectionSaving?.targets.includes(selected.id)) card.append(progressMark(document, `${t("savingLayout")} ${t("finalReportsTo")}: ${unitDisplayName(unitById(app, app.connectionSaving.leadId))}`));
    const folded = card.querySelector?.("details");
    if (folded) trackDisclosure(app, folded, keepId("unit", selected.id));
    panel.append(card);
    const tracked = app.sessionRequest;
    if (tracked?.unitId === selected.id && ['queued', 'starting', 'canceling', 'failed', 'expired'].includes(tracked.state)) {
      const progress = element(document, 'section', { 'data-session-progress': tracked.requestId });
      const failed = tracked.state === 'failed' || tracked.state === 'expired';
      const clientId = tracked.client || selected.runsIn?.client || text(app.language, 'unknown');
      const client = clientLabel(clientId, app.language);
      const machine = tracked.machine || selected.machine || text(app.language, 'unknown');
      const steps = [
        ['request', text(app.language, 'startStepSent'), 'done'],
        ['client', text(app.language, 'startStepStarting', { client, machine }), tracked.state === 'starting' || tracked.state === 'canceling' ? 'working' : failed ? 'failed' : 'todo'],
        ['connected', text(app.language, 'startStepConnected'), 'todo'],
      ];
      for (const [step, label, state] of steps) {
        const row = element(document, 'p', { class: `session-start-step is-${state}`, 'data-start-step': step, text: label });
        if (state === 'working') row.append(element(document, 'span', { class: 'spinner', 'aria-hidden': 'true' }));
        progress.append(row);
      }
      if (failed) progress.append(element(document, 'p', { role: 'alert', text: sessionFailureText(app.language, client, tracked.error) }));
      else progress.append(progressMark(document, t(SESSION_COPY[tracked.state])));
      if (['queued', 'starting', 'canceling'].includes(tracked.state)) progress.append(element(document, 'button', { type: 'button', class: 'btn ghost', 'data-action': 'cancel-start', text: t('cancelStart'), onclick: () => cancelSessionStart(app) }));
      if (failed) progress.append(element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'retry-session', text: t('retry'), onclick: () => recheckTracked(app) }));
      if (tracked.state === 'failed' && tracked.error?.code !== 'launch_ambiguous') progress.append(element(document, 'button', { type: 'button', class: 'btn', 'data-action': 'choose-client', text: t('chooseClient'), onclick: () => openSessionForm(app, selected) }));
      panel.append(progress);
    }
  }
  if (!data || data.unitId !== selected?.id) {
    if (selected && activityPending(app, `inspector:${selected.id}`)) {
      panel.append(skeletonMark(document, t("loadingDetails", { name: displayName(selected.unit || selected.id) }), "details", { "data-inspector-progress": selected.id }));
    }
    return panel;
  }
  const details = trackDisclosure(app, element(document, "details", { class: "inspector-details" }), keepId("inspector", selected?.id));
  details.append(element(document, "summary", { text: t("details") }));
  const machine = (data.machines ?? []).find((item) => item.id === selected?.machine);
  if (machine) details.append(renderMachine(document, machine, t));
  // Only the latest session is listed, the running one first, so old sessions do not pile up here.
  const latest = (list) => list.slice().sort((left, right) => String(right.registeredAt ?? "").localeCompare(String(left.registeredAt ?? ""))).slice(0, 1);
  const running = (data.sessions ?? []).filter((session) => session.state !== "stopped");
  const listed = latest(running.length ? running : data.sessions ?? []);
  for (const session of listed) details.append(renderSession(document, session, t));
  const caps = app.store.capabilities ?? [];
  if (caps.includes("grant.revoke")) {
    const busyGrant = [...(app.activity?.entries() ?? [])].find(([key, record]) => key.startsWith("grant:") && record.phase === "pending")?.[0]?.slice(6) ?? null;
    details.append(renderGrants(document, data.grants, t, (grant) => revokeSelectedGrant(app, selected, grant), busyGrant));
  }
  const cards = element(document, "div", { class: "action-cards", "data-action-cards": "true" });
  // What waits on the person here is one queue of asks (B21a): permissions, reviews, the agent's own asks and, for the Overseer, join requests.
  const entries = [];
  if (caps.includes("approval.answer")) {
    for (const approval of data.approvals ?? []) {
      const node = approvalCard(app, t, approval, selected ? askMeta(app, selected.id, approval.id) : {});
      if (approval.state === "pending") entries.push({ id: approval.id, node });
      else cards.append(node);
    }
  }
  const tasks = data.tasks ?? [];
  const taskHost = element(document, "div", { class: "task-window list", "data-task-total": String(data.taskTotal ?? tasks.length) });
  const taskList = app.taskWindow ?? { scrollTop: 0, rowHeight: 36, height: 0, focusId: app.openTaskId ?? null };
  app.taskWindow = taskList;
  if (tasks.length >= 100) {
    renderWindow(document, taskHost, taskList, tasks.map((task, index) => ({
      id: task.id,
      kind: "task",
      text: `${task.number ?? ""} ${task.title ?? ""}`.trim(),
      pos: index + 1,
      setsize: data.taskTotal ?? tasks.length,
      task,
    })), { onActivate: (row) => { app.openTaskId = row.id; renderShell(app); } });
    cards.append(taskHost);
  }
  const visibleTasks = tasks.length >= 100 ? tasks.filter((task) => task.id === app.openTaskId).slice(0, 1) : tasks;
  for (const task of visibleTasks) {
    const noteDraft = inputDrafts(app).notes.get(task.id);
    const phone = app.store.audience === "phone";
    const taskBusy = activityPending(app, `task:${task.id}`) || activityPending(app, `undo:${task.id}`);
    const node = renderTask(document, task, t, (item, status, note) => status === "open" ? confirmSendBack(app, item, note) : setTaskStatus(app, item, status, note), !phone && caps.includes("task.undo") ? (item) => undoSelected(app, item) : null, noteDraft?.value ?? "", (value, start, end) => {
      inputDrafts(app).notes.set(task.id, { value, start: Number.isInteger(start) ? start : value.length, end: Number.isInteger(end) ? end : value.length });
      syncViewerDirty(app);
    }, phone ? canAccept(task) : canSendBack(task), taskBusy, null, task.status === "review" && selected ? askMeta(app, selected.id, task.id) : null);
    // A review is the ask card alone: what the task carries is inside it. Any other task keeps its detail beside it.
    if (task.status === "review") entries.push({ id: task.id, node });
    else cards.append(node, openTaskDetail(document, task, t));
  }
  if (selected) {
    loadCopies(app, selected.id);
    const native = nativeAskCards(app, selected, app.store.audience === "phone");
    entries.push(...native.pending);
    cards.append(...native.shown);
  }
  if (selected && entries.length) queueAskEntries(app, selected, entries, cards);
  if (cards.children?.length) panel.append(cards);
  details.append(renderWaiting(document, data.waiting, t, (item) => openWaitingItem(app, item), data.waiting?.length ? null : showMapButton(app, document, t)));
  panel.append(details);
  return panel;
}

const CHECKOUT_MS = 15000;

// The session whose folder and branch the inspector names: the live one, else the last one that ran on this machine.
function checkoutSession(app, unit) {
  const sessions = app.inspectorData?.unitId === unit.id ? app.inspectorData.sessions ?? [] : (app.store.view?.sessions ?? []).filter((item) => item.unitId === unit.id);
  const live = sessions.find((item) => item.state !== "stopped");
  if (live) return live;
  return sessions.filter((item) => item.machine === startMachine(app)).sort((left, right) => String(right.registeredAt ?? "").localeCompare(String(left.registeredAt ?? "")))[0] ?? null;
}

// Only the desktop reads where a session runs.
const checkoutReadable = (app) => !app.disposed && app.layout !== "phone" && app.store.audience !== "phone";

function loadCheckout(app, session, force = false) {
  if (!checkoutReadable(app) || !session || session.machine !== startMachine(app)) return Promise.resolve();
  const entry = (app.checkouts ??= new Map()).get(session.id) ?? {};
  app.checkouts.set(session.id, entry);
  if (entry.pending) return entry.pending;
  const stopped = session.state === "stopped";
  if (!force && (stopped ? entry.data?.live === false || entry.data?.known === false : entry.at != null && app.api.now() - entry.at < CHECKOUT_MS)) return Promise.resolve();
  entry.pending = startApi.getSessionCheckout(app.api, session.id).then((result) => { entry.data = result.data; entry.error = null; }, (error) => { entry.error = error; }).then(() => {
    entry.at = app.api.now();
    entry.pending = null;
    if (!app.disposed) renderShell(app);
  });
  return entry.pending;
}

// A live session is read again at most every 15 seconds while its agent stays selected, and at once when it changes.
function refreshCheckout(app, unitId = app.store.selected.unitId, force = false) {
  const unit = unitId ? unitById(app, unitId) : null;
  if (!checkoutReadable(app) || !unit) return Promise.resolve();
  clearTimeout(app.checkoutTimer);
  const session = checkoutSession(app, unit);
  const job = loadCheckout(app, session, force);
  if (session && session.state !== "stopped" && session.machine === startMachine(app)) {
    app.checkoutTimer = setTimeout(() => { if (app.store.selected.unitId === unitId) refreshCheckout(app, unitId); }, CHECKOUT_MS);
    app.checkoutTimer.unref?.();
  }
  return job;
}

// Only the latest waiting request applies, so an older answer arriving last cannot bring back a finished task.
function refreshInspectorWaiting(app) {
  const unitId = app.inspectorData?.unitId;
  const ticket = app.inspectorWaitingTicket = (app.inspectorWaitingTicket ?? 0) + 1;
  if (unitId) collectPages(app.api, "/waiting", { query: { unitId }, limit: 50 }).then((waiting) => {
    if (app.disposed || ticket !== app.inspectorWaitingTicket || app.inspectorData?.unitId !== unitId) return;
    Object.assign(app.inspectorData, { waiting: waiting.items, waitingTotal: waiting.total, waitingIssues: waiting.issues });
    renderShell(app);
  }).catch(() => {});
}

// A load carries the ticket of the call that asked for it, and the result of an older ticket is dropped. A call made while the same
// unit is still loading therefore cannot take over that load, whose ticket it would outdate: it takes its ticket now and loads once
// the earlier one ends, unless a later call took the ticket meanwhile.
function loadInspector(app, unitId, own = null) {
  const ticket = own ?? (app.inspectorTicket ?? 0) + 1;
  app.inspectorTicket = ticket;
  const earlier = own === null ? app.activity?.get(`inspector:${unitId}`) : null;
  if (earlier?.phase === 'pending') {
    const again = () => app.disposed || app.inspectorTicket !== ticket ? undefined : loadInspector(app, unitId, ticket);
    return earlier.promise.then(again, again);
  }
  // A full load supersedes the waiting refreshes already in flight; a task change during the load supersedes the load's tasks and waiting items.
  const waitingTicket = app.inspectorWaitingTicket = (app.inspectorWaitingTicket ?? 0) + 1;
  const name = unitById(app, unitId)?.unit || unitId;
  return settle(app, `inspector:${unitId}`, text(app.language, "loadingDetails", { name }), async () => {
    const [tasks, approvals, expired, unit, waiting, machines, sessions] = await Promise.all([
      collectPages(app.api, "/tasks", { query: { unitId, status: "open,review,done,closed" }, limit: 50 }),
      collectPages(app.api, "/approvals", { query: { unitId, state: "pending" }, limit: 50 }),
      collectPages(app.api, "/approvals", { query: { unitId, state: "expired" }, limit: 20 }),
      request(app.api, "GET", `/units/${encodeURIComponent(unitId)}`),
      collectPages(app.api, "/waiting", { query: { unitId }, limit: 50 }),
      collectPages(app.api, "/machines", { limit: 50 }),
      collectPages(app.api, "/sessions", { query: { unitId }, limit: 50 }),
    ]);
    if (app.disposed || ticket !== app.inspectorTicket) return;
    const changed = waitingTicket !== app.inspectorWaitingTicket;
    app.inspectorData = {
      unitId,
      tasks: changed ? tasks.items.map((task) => app.store.indexes.tasks.get(task.id) ?? task) : tasks.items,
      taskTotal: tasks.total,
      taskIssues: tasks.issues,
      taskNext: tasks.nextCursor,
      approvals: [...approvals.items, ...expired.items],
      approvalTotal: approvals.total + expired.total,
      approvalIssues: [...approvals.issues, ...expired.issues],
      grants: unit.data.approvalGrants ?? [],
      waiting: waiting.items,
      waitingTotal: waiting.total,
      waitingIssues: waiting.issues,
      waitingNext: waiting.nextCursor,
      machines: machines.items,
      sessions: sessions.items,
    };
    if (changed) refreshInspectorWaiting(app);
    app.store.indexes.units.set(unitId, unit.data);
    refreshCheckout(app, unitId);
    loadAskRecords(app, unitId);
    if (app.layout !== 'phone') {
      const view = sessionViewFor(app, sessions.items.find(session => session.state !== 'stopped') ?? sessions.items[0]);
      if (view && unit.data.role === 'overseer') await loadSessionView(app.api, view, { context: true });
    }
    if (!app.disposed) renderShell(app);
    if (app.sessionRequestId || (app.answerId && app.answerApprovalId) || app.revocationRequestId) recheckTracked(app);
  });
}

// The permission card of a request. The Always box keeps its tick when the shell draws again.
function approvalCard(app, t, approval, meta = {}) {
  const ticks = app.approvalAlways ??= new Map();
  return renderApproval(app.root.ownerDocument, approval, t, (item, decision) => answerSelected(app, item, decision), activityPending(app, `approval:${approval.id}`), app.store.audience !== 'phone',
    { checked: ticks.get(approval.id) === true, onChange: value => ticks.set(approval.id, value) }, meta);
}

function answerSelected(app, approval, decision) {
  settle(app, `approval:${approval.id}`, text(app.language, "answering"), async (record) => {
    const result = await answerApproval(app.api, approval, decision, record.operation);
    record.operation = result.operation;
    const next = result.data?.approval ?? null;
    app.answerId = result.data.answerId ?? null;
    app.answerApprovalId = next?.id ?? approval.id;
    if (next) replaceApproval(app, next);
    const label = next ? approvalLabel(app, next) : text(app.language, "answerQueued");
    if (label) showOutcome(app, (language) => next ? approvalLabel({ language }, next) : text(language, "answerQueued"), next?.state ?? "answering");
    if (finalApprovalState(next?.state)) refreshOwnerSurface(app, next.unitId ?? approval.unitId);
    else if (!app.disposed) renderShell(app);
    return result;
  });
}

function revokeSelectedGrant(app, unit, grant) {
  settle(app, `grant:${grant.id}`, text(app.language, "working"), async (record) => {
    const result = await revokeGrant(app.api, unit, grant.id, record.operation);
    record.operation = result.operation;
    app.revocationRequestId = result.data.requestId ?? null;
    app.revocationUnitId = result.data.unitId ?? unit.id;
    if (result.data.state === "revoked") {
      showOutcome(app, (language) => text(language, "grantRevoked"), "revoked");
      refreshOwnerSurface(app, app.revocationUnitId);
      return;
    }
    showOutcome(app, (language) => text(language, "grantPending"), result.data.state ?? "pending");
    if (!app.disposed) renderShell(app);
    return result;
  });
}

// Send back needs a note (the service refuses an empty one, files.md: what is missing, written in the Report). The Work tab's card has the note beside its button; the group's plan card and
// the room's review ask have none, so this dialog carries the same field (its prompt is the review card's), and Send back stays off until something is written.
function confirmSendBack(app, task, note) {
  let typed = String(note ?? '');
  const document = app.root.ownerDocument;
  const dialog = confirmModal(document, {
    title: text(app.language, "sendBackTaskTitle"),
    body: text(app.language, "sendBackTaskBody"),
    confirm: text(app.language, "sendBack"),
    cancel: text(app.language, "cancel"),
    retry: text(app.language, "retry"),
    onConfirm: async () => { if (!typed.trim()) throw new Error(askText(app.language, 'reviewNote')); setTaskStatus(app, task, "open", typed); return true; },
  });
  if (typed.trim() || !dialog?.querySelector) return dialog;
  const field = element(document, 'textarea', { class: 'ask-note', rows: '3', placeholder: askText(app.language, 'reviewNote'), 'aria-label': text(app.language, "sendBack"), 'data-send-back-note': task.id });
  const confirmButton = dialog.querySelector('.dialog-actions .o-btn:not(.quiet)');
  if (confirmButton) confirmButton.disabled = true;
  field.addEventListener('input', () => { typed = field.value; if (confirmButton) confirmButton.disabled = !typed.trim(); });
  dialog.querySelector('.o-pick-b')?.after(field);
  field.focus?.();
  return dialog;
}

function setTaskStatus(app, task, status, note) {
  settle(app, `task:${task.id}`, text(app.language, "working"), async (record) => {
    const result = await changeTaskStatus(app.api, task, status, note, record.operation);
    record.operation = result.operation ?? record.operation;
    if (status === "open") clearInputDraft(app, "note", task.id);
    if (status === "done") {
      showMapToast(app, text(app.language, "taskAccepted"), async (undoRecord) => {
        const undone = await undoTask(app.api, result.data.task, undoRecord.operation);
        undoRecord.operation = undone.operation ?? undoRecord.operation;
        replaceTask(app, undone.data.task);
        await refreshWaiting(app);
      });
    } else showOutcome(app, (language) => taskText(language, result.data.task.status), result.data.task.status);
    replaceTask(app, result.data.task);
    await refreshWaiting(app);
    return result;
  });
}

function undoSelected(app, task) {
  settle(app, `undo:${task.id}`, text(app.language, "working"), async (record) => {
    const result = await undoTask(app.api, task, record.operation);
    record.operation = result.operation ?? record.operation;
    showOutcome(app, (language) => taskText(language, result.data.task.status), result.data.task.status);
    replaceTask(app, result.data.task);
    await refreshWaiting(app);
    return result;
  });
}

function replaceTask(app, task) {
  if (app.inspectorData?.tasks) {
    app.inspectorData.tasks = app.inspectorData.tasks.map(item => item.id === task.id ? task : item);
  }
  if (app.waitingRecord?.task?.id === task.id) app.waitingRecord.task = task;
  app.store.indexes.tasks.set(task.id, task);
}

function refreshWaiting(app) {
  const jobs = [];
  if (app.waitingList) jobs.push(reloadList(app.waitingList));
  jobs.push(request(app.api, "GET", "/view").then((result) => {
    app.store.view = result.data;
  }).catch(() => {}));
  return Promise.all(jobs).then(() => {
    if (app.inspectorData && app.waitingList) app.inspectorData.waiting = app.waitingList.items ?? [];
    if (!app.disposed) renderShell(app);
  }).catch((error) => noteAction(app, error));
}

function replaceApproval(app, approval) {
  if (!approval?.id || !app.inspectorData) return;
  const items = app.inspectorData.approvals ?? [];
  const index = items.findIndex((item) => item.id === approval.id);
  if (index >= 0) items[index] = approval;
  else items.push(approval);
  app.inspectorData.approvals = items;
}

function finalApprovalState(state) {
  return state === "approved" || state === "denied" || state === "expired" || state === "cancelled";
}

function approvalLabel(app, approval) {
  if (approval?.state === "approved") return text(app.language, "approved");
  if (approval?.state === "denied") return text(app.language, "denied");
  if (approval?.state === "expired") return text(app.language, "approvalExpired");
  if (approval?.state === "cancelled") return text(app.language, "approvalCancelled");
  if (approval?.state === "answering") return text(app.language, "answerQueued");
  return null;
}

async function noteApproval(app, data) {
  const approval = data?.approval;
  if (!approval?.id) return;
  replaceApproval(app, approval);
  const label = approvalLabel(app, approval);
  if (label) showOutcome(app, (language) => approvalLabel({ language }, approval), approval.state);
  if (finalApprovalState(approval.state)) await refreshOwnerSurface(app, approval.unitId);
}

async function noteGrant(app, data) {
  if (!data?.unitId || (data.operation !== "granted" && data.operation !== "revoked")) return;
  if (data.operation === "revoked") showOutcome(app, (language) => text(language, "grantRevoked"), "revoked");
  await refreshOwnerSurface(app, data.unitId);
  if (app.settingsState) await loadSettingsSections(app);
}

async function refreshOwnerSurface(app, unitId) {
  const jobs = [];
  if (app.waitingList) jobs.push(reloadList(app.waitingList));
  jobs.push(request(app.api, "GET", "/view").then((result) => {
    app.store.view = result.data;
  }).catch(() => {}));
  if (unitId) {
    jobs.push(request(app.api, "GET", "/units/:unitId/approval-grants", {
      params: { unitId },
      query: { limit: "50" },
    }).then((grants) => {
      if (app.inspectorData && (!unitId || app.inspectorData.unitId === unitId)) app.inspectorData.grants = grants.data.items ?? [];
    }));
  }
  await Promise.all(jobs);
  if (app.inspectorData && app.waitingList) app.inspectorData.waiting = app.waitingList.items ?? [];
  if (!app.disposed) renderShell(app);
}

async function recheckTracked(app) {
  // The stream opened or came back: whatever changed while it was away is read again, for every package a frame shows.
  void reconcileAccess(app.api);
  const jobs = [];
  for (const thread of app.chatThreads?.values() ?? []) {
    for (const entry of thread.pendingSends.values()) {
      if (entry.error && app.api.uncertain.has(entry.operation.id)) jobs.push(retryMessage(app.api, thread, entry.operation.id));
    }
  }
  for (const record of app.activity?.values() ?? []) {
    if (record.phase === "error" && record.error?.code !== "wait_canceled" && record.operation && app.api.uncertain.has(record.operation.id)) jobs.push(record.retry?.());
  }
  if (app.sessionRequestId) {
    jobs.push(request(app.api, "GET", "/session-requests/:requestId", {
      params: { requestId: app.sessionRequestId },
    }).then((result) => noteSessionRequest(app, result.data)));
  }
  if (app.answerId && app.answerApprovalId) {
    jobs.push((async () => {
      const answer = await request(app.api, "GET", "/approvals/:approvalId/answers/:answerId", {
        params: { approvalId: app.answerApprovalId, answerId: app.answerId },
      });
      const approval = await request(app.api, "GET", "/approvals/:approvalId", {
        params: { approvalId: app.answerApprovalId },
      });
      replaceApproval(app, approval.data);
      const label = approvalLabel(app, approval.data);
      if (label) showOutcome(app, (language) => approvalLabel({ language }, approval.data), approval.data.state);
      if (finalApprovalState(approval.data.state)) await refreshOwnerSurface(app, approval.data.unitId);
    })());
  }
  if (app.revocationRequestId) {
    jobs.push(request(app.api, "GET", "/grant-revocations/:requestId", {
      params: { requestId: app.revocationRequestId },
    }).then((result) => {
      if (result.data.state === "revoked") return refreshOwnerSurface(app, result.data.unitId);
    }));
  }
  if (!jobs.length) return;
  await Promise.all(jobs.map((job) => job.catch((error) => noteAction(app, error))));
  app.trackedAt = (app.trackedAt ?? 0) + 1;
  if (!app.disposed) renderShell(app);
}

function unitById(app, id) {
  return app.unitList?.catalog?.find((unit) => unit.id === id) ?? app.store.indexes.units.get(id) ?? null;
}

if (typeof document !== "undefined") {
  const root = document.querySelector("#app");
  if (root) {
    const appPromise = mount(root);
    window.addEventListener("pagehide", async () => dispose(await appPromise));
  }
}
