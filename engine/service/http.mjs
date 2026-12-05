import { durableFileFailure, readDurableFile } from '../relan/durable-files.mjs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { appAgentsChanged, callAppBridge, stopAppObservation, updateAppActivity } from './app-bridge.mjs';
import { createServer } from 'node:http';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import path from 'node:path';
import { CoreError, canonicalJson, hashText, isUuid, parseUnitId } from './identity.mjs';
import { assertNoLinks } from './paths.mjs';
import { closeReceiptCleanup, pruneReceipts, undoChange, withReceipt, writeReceipt } from './store.mjs';
import { authorize, checkHost, checkLimits, checkOrigin, checkPeer, createSecuritySink, safeError } from './security.mjs';
import { paginate, readCollection, readDetail, readProjection, readSync, viewBatch } from './projection.mjs';
import { connectLead, createUnit, patchLayout, patchSettings, removeUnit, resolveUnitCluster, restoreUnit, setUnitAlias, setUnitFolders, setUnitRunsIn } from './units.mjs';
import { listParts, restorePart, startOver } from './parts.mjs';
import { deleteGroup, deleteUnit } from './delete.mjs';
import { createChat, deliverNotifications, patchChat, postChat, postChatAsset, postMailbox, readChat, readChatAsset, readMailbox, mintWidgetFrame, serveWidgetFrame, exportWidgetPackage, WIDGET_CSP } from './chats.mjs';
import { deleteGrant as deleteWidgetGrant, listWidgetGrants, putGrant as putWidgetGrant } from './widget-grants.mjs';
import { createGroup, listGroups, patchGroup, removeGroup, restoreGroup } from './groups.mjs';
import { createCanvasCard, createCanvasGroup, patchCanvasCard, patchCanvasGroup, readCanvas, removeCanvasRecord } from './canvas.mjs';
import { createCanvasConnection, removeCanvasConnection } from './canvas-connections.mjs';
import { createConversation } from './conversations.mjs';
import { listRoleTemplates } from './role-templates.mjs';
import { answerAsk, answerRecord, joinAsks, loadAskItems, queueAsks, readAskRecords, readAskStatus, recordQuietly, retryAsk, stopAsk } from './asks.mjs';
import { clusterOwner, createCluster, listClusters, patchCluster, readCluster, removeCluster } from './clusters.mjs';
import { openClusterEditor, readClusterChanges, readClusterGit } from './cluster-git.mjs';
import { answerDiscoveryOffer, createClusterLink, removeClusterLink } from './settings.mjs';
import { answerApproval, listApprovals, listGrants, readAnswerResult, readApproval, readRevocation, requestApproval, restoreGrant, revokeGrant } from './approvals.mjs';
import { changeStatus, loadTask, reviewAuthority, undoStatus } from './tasks.mjs';
import { detectGit } from './git-setup.mjs';
import { readCopiesOf } from './work-copies.mjs';
import { declineOffer, markSeen, readChecks, rerunProtocol, runChecked, startCheck, stopCheck } from './checks.mjs';
import { protocolIndex, readProtocols } from './protocols.mjs';
import { callOffWaitOfSession, callOffWriterWait, stopWriterWait } from './chats.mjs';
import { cancelStart, consumeStart, contextSession, enqueueStart, projectSessionRequest, readSessionActivity, readStartRequest, sanitizeSessionTranscript, stopSession, stopSessionStep } from './adapters.mjs';
import { clearContext, compactContext, dismissContext, readContext } from './context.mjs';
import { readStopAll, resumeAllSessions, stopAllSessions } from './stop-all.mjs';
import { keepWaiting } from './watchdog.mjs';
import { cancelLimitWait, waitForReset } from './limit-waits.mjs';
import { createEventBus } from './events.mjs';
import { readSessionCheckout } from './session-checkout.mjs';
import { createPlan, editPlan, listPlans, readPlan, startPlan } from './plans.mjs';
import { controlRun, readRun, readRunLog, readSessionWork, readSessionTranscript } from './runs.mjs';
import { closeHome, openHome, status as homeStatus } from './home.mjs';
import { answerPhone, askPhone, cancelPhone, closePairing, devicesView, markPutOut, openPairing, pairingView, phoneAsks, phoneRecords, phoneRequests, pollPhone, putOutDevice, readDeviceLabels, renameDevice } from './devices.mjs';
import { addNode, answerProposal, createAsset, createBoard, createComment, createText, list as listBoards, listComments, listProposals, readAsset, readAttachments, readEditor, registerResource, removeNode, replaceBoard, replaceRange, replaceText, replaceTextMatches, undoTextReplace, replyComment, requireAttachment, setCommentStatus, updateNode, writeAttachments } from './editors.mjs';
import { createFolder, duplicateEditor, importBoard, listFolders, moveEditor, patchEditorLibrary, patchFolder, readLegacyExport, removeEditor, removeFolder } from './editors.mjs';
import { listHistory, restoreHistory, resolveConflict } from './editors.mjs';
import { chatContains, createWatch, dispose as disposeWatch, disposeViewer, recordActivity, start as startWatch, stop as stopWatch } from './watch.mjs';
import { dispatch as dispatchMcp } from './mcp.mjs';
import { ensureKeyMasking, maskSavedKeysDeep } from './api-keys.mjs';
import { importLook, lookKnown, removeImportedLook } from './looks.mjs';
import { changeAccounts, changeKeys, changeLocal, installLocal, changeLocalModel, mutateMachineSettings, readAccountsPanel, readContent, readKeysPanel, readLocalModels, readLocalPanel, readMachineSettings, validateSettingsBody, writeContent } from './settings.mjs';
import { applyAdditions, assertAdditionRequest, cancelAdditionPreview, cancelAdditionUpload, closeAdditionJobs, inspectAddition, openAdditionUpload, readAdditions, readAdditionPreview, removeAddition, retryAdditionPreview, writeAdditionChunk } from './additions.mjs';

const MARK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-44 -44 88 88"><path fill="none" stroke="var(--ring, #82977a)" stroke-width="4.5" stroke-linecap="round" d="M9.3 -16.0L11.5 -19.9M18.5 0.0L23.0 0.0M9.3 16.0L11.5 19.9M-9.2 16.0L-11.5 19.9M-18.5 0.0L-23.0 0.0M-9.3 -16.0L-11.5 -19.9"/><path fill="var(--mark-node, #688c3e)" d="M16.5 -20.1 9.1 -24.3 9.1 -32.8 16.5 -37.1 23.9 -32.8 23.9 -24.3ZM33.0 8.5 25.6 4.2 25.6 -4.3 33.0 -8.5 40.4 -4.3 40.4 4.2ZM16.5 37.1 9.1 32.8 9.1 24.3 16.5 20.1 23.9 24.3 23.9 32.8ZM-16.5 37.1 -23.9 32.8 -23.9 24.3 -16.5 20.1 -9.1 24.3 -9.1 32.8ZM-33.0 8.5 -40.4 4.3 -40.4 -4.2 -33.0 -8.5 -25.6 -4.2 -25.6 4.3ZM-16.5 -20.1 -23.9 -24.3 -23.9 -32.8 -16.5 -37.1 -9.1 -32.8 -9.1 -24.3Z"/><path fill="var(--accent, #7b956e)" d="M0.0 17.0 -14.7 8.5 -14.7 -8.5 0.0 -17.0 14.7 -8.5 14.7 8.5Z"/></svg>\n';

export const EMBEDDED_BROWSER_FILES = Object.freeze({
  'mark.svg': MARK_SVG,
  'favicon.svg': MARK_SVG,
});

export const BROWSER_STATIC_FILES = Object.freeze([
  'index.html', 'styles.css', 'main.mjs', 'api.mjs', 'stream.mjs', 'state.mjs', 'i18n.mjs', 'components.mjs',
  'lists.mjs', 'workspace.mjs', 'conversation-list.mjs', 'conversation-dialog.mjs', 'map-geometry.mjs', 'map.mjs', 'router.mjs', 'canvas-model.mjs', 'canvas-controller.mjs', 'hierarchy.mjs', 'chats.mjs', 'chat-media.mjs', 'widgets.mjs', 'widget-access.mjs', 'widget-chrome.mjs', 'widget-windows.mjs', 'widget-queue.mjs', 'widget-window.html', 'widget-window.mjs', 'inspector.mjs', 'actions.mjs',
  'start-api.mjs', 'start-copy.mjs', 'ask-card.mjs', 'cluster-geometry.mjs', 'clusters.mjs',
  'plan-view.mjs', 'session-work.mjs', 'plan-controller.mjs', 'queue.mjs',
  'session-copy.mjs', 'session-setup.mjs', 'session-chat.mjs', 'session-view.mjs', 'notices.mjs', 'stop-all-view.mjs', 'role-copy.mjs', 'room-view.mjs', 'canvas-rooms.mjs',
  'devices-view.mjs', 'phone-view.mjs', 'copies-view.mjs', 'plan-chat-view.mjs', 'checks-view.mjs', 'protocol-titles.mjs',
  'add-api.mjs', 'add-view.mjs', 'add-controller.mjs',
  'settings.mjs', 'settings-account.mjs', 'settings-account-view.mjs', 'settings-account.css', 'settings-agents.mjs', 'settings-agents-copy.mjs',
  'qr.mjs', 'qr-render.mjs', 'phone.mjs', 'embed.mjs', 'embedded-apps.mjs', 'markup.mjs', 'looks.mjs',
  'final-hooks.mjs', 'final-shell.css', 'final-list.css', 'final-chat.css', 'final-map.css', 'history-view.mjs', 'model-chip.mjs', 'list-copy.mjs', 'project-panel.mjs', 'agent-details.mjs',
  'sketch.mjs', 'served-pages.mjs',
  'mark.svg', 'favicon.svg',
  'atkinson-400.woff2', 'atkinson-400-italic.woff2', 'atkinson-700.woff2', 'atkinson-700-italic.woff2',
]);
const STATIC_FILES = new Set(BROWSER_STATIC_FILES);

const ROUTES = [
  ['GET', '/asks', 'read', 'DP', 'ask', 'list'],
  ['GET', '/ask-records', 'read', 'DP', 'ask', 'records'],
  ['GET', '/asks/:askId', 'read', 'DPA', 'ask', 'read'],
  ['POST', '/asks/:askId/answer', 'approval.answer', 'DP', 'ask', 'answer'],
  ['POST', '/asks/:askId/stop', 'approval.answer', 'DP', 'ask', 'stop'],
  ['POST', '/asks/:askId/retry', 'approval.answer', 'DP', 'ask', 'retry'],
  // Agents writing in one folder (board row 8): the copies and joins of a conversation, Git, and "Stop waiting" for a writer.
  // Check and protocols (board 9-1, 9-2, D9): the catalogue, the checks of a conversation, Check, Run, Not now, Stop and Run again.
  ['GET', '/protocols', 'read', 'D', 'check', 'protocols'],
  ['GET', '/checks', 'read', 'D', 'check', 'list'],
  ['POST', '/units/:unitId/check', 'chat.post', 'D', 'check', 'start'],
  ['POST', '/checks/:checkId/run', 'chat.post', 'D', 'check', 'run'],
  ['POST', '/checks/:checkId/decline', 'chat.post', 'D', 'check', 'decline'],
  ['POST', '/checks/:checkId/stop', 'session.stop', 'D', 'check', 'stop'],
  ['POST', '/checks/:checkId/rerun', 'chat.post', 'D', 'check', 'rerun'],
  ['POST', '/checks/:checkId/seen', 'chat.post', 'D', 'check', 'seen'],
  ['GET', '/work-copies', 'read', 'D', 'workCopies', 'read'],
  ['GET', '/git', 'read', 'D', 'workCopies', 'git'],
  ['POST', '/units/:unitId/stop-waiting', 'session.stop', 'D', 'workCopies', 'stopWaiting'],
  // The person stops a waiting agent from the phone as from the desktop (Executor, G2 follow-up): this one action of the queue is the phone's too.
  ['POST', '/units/:unitId/call-off-waiting', 'session.stop', 'DP', 'callOffWaiting'],
  ['POST', '/app-bridge/call', 'editor.write', 'D', 'appBridge'],
  ['POST', '/app-bridge/activity', 'editor.write', 'D', 'appActivity'],
  ['GET', '/plans', 'read', 'D', 'plan', 'list'],
  ['GET', '/plans/:planId', 'read', 'D', 'plan', 'read'],
  ['POST', '/plans', 'chat.post', 'D', 'plan', 'create'],
  ['PATCH', '/plans/:planId', 'chat.post', 'D', 'plan', 'edit'],
  ['POST', '/plans/:planId/run', 'session.start', 'D', 'plan', 'start'],
  ['GET', '/runs/:runId', 'read', 'D', 'run', 'read'],
  ['GET', '/runs/:runId/log', 'read', 'D', 'run', 'log'],
  ['POST', '/runs/:runId/control', 'session.stop', 'D', 'run', 'control'],
  ['GET', '/sessions/:sessionId/work', 'read', 'D', 'planWork'],
  ['GET', '/sessions/:sessionId/transcript', 'read', 'D', 'planWork'],
  ['GET', '/sessions/:sessionId/turns', 'read', 'D', 'sessionTurns'],
  ['GET', '/view', 'read', 'DPA', 'view'],
  ['GET', '/units', 'read', 'DPA', 'collection', 'units'],
  ['GET', '/leads', 'read', 'DPA', 'collection', 'leads'],
  ['GET', '/squads', 'read', 'DPA', 'collection', 'squads'],
  ['GET', '/projects', 'read', 'DPA', 'collection', 'projects'],
  ['GET', '/machines', 'read', 'DPA', 'collection', 'machines'],
  ['GET', '/sync', 'read', 'DPA', 'collection', 'sync'],
  ['GET', '/sessions', 'read', 'DPA', 'collection', 'sessions'],
  ['GET', '/units/:unitId', 'read', 'DPA', 'detail', 'units'],
  ['DELETE', '/units/:unitId', 'unit.create', 'D', 'removeUnit'],
  ['PATCH', '/units/:unitId/alias', 'unit.create', 'D', 'setUnitAlias'],
  ['POST', '/units', 'unit.create', 'D', 'createUnit'],
  ['GET', '/role-templates', 'read', 'D', 'roleTemplates'],
  ['POST', '/conversations', 'unit.create', 'D', 'createConversation'],
  ['PUT', '/units/:unitId/lead', 'unit.connect', 'D', 'connectLead'],
  ['POST', '/units/:unitId/session', 'session.start', 'DP', 'enqueueStart'],
  ['POST', '/clusters/:clusterId/agents', 'unit.create', 'D', 'createClusterAgent'],
  ['POST', '/overseer', 'unit.create', 'D', 'createOverseer'],
  ['PATCH', '/units/:unitId/runs-in', 'unit.create', 'D', 'setUnitRunsIn'],
  ['PATCH', '/units/:unitId/folders', 'unit.create', 'D', 'setUnitFolders'],
  ['POST', '/units/:unitId/restore', 'unit.create', 'D', 'restoreUnit'],
  ['DELETE', '/units/:unitId/permanent', 'unit.create', 'D', 'deleteUnit'],
  ['GET', '/session-requests/:requestId', 'read', 'DPA', 'detail', 'sessions'],
  ['POST', '/session-requests/:requestId/cancel', 'session.start', 'D', 'cancelStart'],
  ['POST', '/sessions/:sessionId/stop', 'session.stop', 'DP', 'stopSession'],
  ['GET', '/stop-all', 'read', 'D', 'readStopAll'],
  ['POST', '/stop-all', 'session.stop', 'D', 'stopAll'],
  ['POST', '/stop-all/resume', 'session.start', 'D', 'resumeAll'],
  ['POST', '/units/:unitId/limit-wait', 'session.start', 'D', 'limitWait'],
  ['DELETE', '/units/:unitId/limit-wait', 'session.start', 'D', 'cancelLimitWait'],
  ['POST', '/sessions/:sessionId/stop-step', 'session.stop', 'D', 'stopSessionStep'],
  ['POST', '/sessions/:sessionId/keep-waiting', 'session.stop', 'DP', 'keepWaiting'],
  ['GET', '/sessions/:sessionId/context', 'read', 'D', 'readContext'],
  ['GET', '/sessions/:sessionId/checkout', 'read', 'D', 'sessionCheckout'],
  ['POST', '/sessions/:sessionId/context', 'session.start', 'D', 'renewContext'],
  ['GET', '/layout', 'read', 'DP', 'layout'],
  ['PATCH', '/layout', 'layout.write', 'D', 'patchLayout'],
  ['GET', '/canvas', 'read', 'D', 'canvas', 'read'],
  ['GET', '/canvas/connections', 'read', 'D', 'canvas', 'connections'],
  ['GET', '/canvas/connections/:connectionId', 'read', 'D', 'canvas', 'connections'],
  ['POST', '/canvas/connections', 'unit.connect', 'D', 'canvas', 'connections'],
  ['DELETE', '/canvas/connections/:connectionId', 'unit.connect', 'D', 'canvas', 'connections'],
  ['GET', '/canvas/cards', 'read', 'D', 'canvas', 'cards'],
  ['GET', '/canvas/cards/:cardId', 'read', 'D', 'canvas', 'cards'],
  ['POST', '/canvas/cards', 'layout.write', 'D', 'canvas', 'cards'],
  ['PATCH', '/canvas/cards/:cardId', 'layout.write', 'D', 'canvas', 'cards'],
  ['DELETE', '/canvas/cards/:cardId', 'layout.write', 'D', 'canvas', 'cards'],
  ['GET', '/canvas/groups', 'read', 'D', 'canvas', 'groups'],
  ['GET', '/canvas/groups/:canvasGroupId', 'read', 'D', 'canvas', 'groups'],
  ['POST', '/canvas/groups', 'layout.write', 'D', 'canvas', 'groups'],
  ['PATCH', '/canvas/groups/:canvasGroupId', 'layout.write', 'D', 'canvas', 'groups'],
  ['DELETE', '/canvas/groups/:canvasGroupId', 'layout.write', 'D', 'canvas', 'groups'],
  ['GET', '/chats', 'read', 'DPA', 'collection', 'chats'],
  ['GET', '/groups', 'read', 'DPA', 'listGroups'],
  ['POST', '/groups', 'chat.manage', 'D', 'createGroup'],
  ['PATCH', '/groups/:groupId', 'chat.manage', 'D', 'patchGroup'],
  ['DELETE', '/groups/:groupId', 'chat.manage', 'D', 'removeGroup'],
  ['POST', '/groups/:groupId/restore', 'chat.manage', 'D', 'restoreGroup'],
  ['DELETE', '/groups/:groupId/permanent', 'chat.manage', 'D', 'deleteGroup'],
  ['GET', '/clusters', 'read', 'D', 'cluster', 'list'],
  ['GET', '/clusters/:clusterId', 'read', 'D', 'cluster', 'read'],
  ['POST', '/clusters', 'chat.manage', 'D', 'cluster', 'create'],
  ['PATCH', '/clusters/:clusterId', 'chat.manage', 'D', 'cluster', 'patch'],
  ['DELETE', '/clusters/:clusterId', 'chat.manage', 'D', 'cluster', 'remove'],
  ['POST', '/cluster-links', 'settings.write', 'D', 'cluster', 'link'],
  ['DELETE', '/cluster-links/:clusterId', 'settings.write', 'D', 'cluster', 'unlink'],
  ['POST', '/discovery/offers/:offerId/answer', 'settings.write', 'D', 'cluster', 'answer'],
  ['GET', '/clusters/:clusterId/git', 'read', 'D', 'cluster', 'git'],
  ['GET', '/clusters/:clusterId/changes', 'read', 'D', 'cluster', 'changes'],
  ['POST', '/clusters/:clusterId/open-editor', 'read', 'D', 'cluster', 'editor'],
  ['POST', '/changes/:changeId/undo', 'read', 'D', 'undoChange'],
  ['GET', '/chats/:chatId', 'read', 'DPA', 'detail', 'chats'],
  ['GET', '/chats/:chatId/messages', 'read', 'DPA', 'collection', 'messages'],
  ['GET', '/chats/:chatId/parts', 'read', 'D', 'listParts'],
  ['POST', '/chats/:chatId/parts', 'chat.manage', 'D', 'startOver'],
  ['POST', '/chats/:chatId/parts/:partId/restore', 'chat.manage', 'D', 'restorePart'],
  ['POST', '/chats', 'chat.manage', 'D', 'createChat'],
  ['POST', '/chats/:chatId/messages', 'chat.post', 'DPA', 'postChat'],
  ['GET', '/chats/:chatId/room', 'read', 'DA', 'readRoom'],
  ['POST', '/chats/:chatId/rounds/:messageId/pass', 'chat.post', 'A', 'passWord'],
  ['POST', '/chats/:chatId/assets', 'chat.post', 'DPA', 'postChatAsset'],
  ['GET', '/chats/:chatId/assets/:assetId', 'read', 'DPA', 'chatAsset'],
  ['POST', '/chats/:chatId/widgets/:assetId/frame', 'read', 'DPA', 'mintWidgetFrame'],
  ['GET', '/chats/:chatId/widgets/:assetId/package', 'read', 'DP', 'widgetPackage'],
  ['POST', '/chats/:chatId/read', 'read', 'DPA', 'readChat'],
  ['PATCH', '/chats/:chatId', 'chat.manage', 'D', 'patchChat'],
  ['GET', '/mailboxes', 'read', 'DPA', 'collection', 'mailboxes'],
  ['GET', '/mailboxes/:unitId/messages', 'read', 'DPA', 'collection', 'messages'],
  ['GET', '/mailboxes/:unitId/messages/:messageId', 'read', 'DPA', 'detail', 'messages'],
  ['POST', '/mailboxes/:unitId/messages', 'chat.post', 'DPA', 'postMailbox'],
  ['POST', '/mailboxes/:unitId/read', 'read', 'DPA', 'readMailbox'],
  ['GET', '/approvals', 'read', 'DPA', 'collection', 'approvals'],
  ['GET', '/approvals/:approvalId', 'read', 'DPA', 'detail', 'approvals'],
  ['GET', '/approvals/:approvalId/answers/:answerId', 'read', 'DPA', 'detail', 'approvals'],
  ['POST', '/approvals/request', 'approval.request', 'A', 'requestApproval'],
  ['POST', '/approvals/:approvalId/answer', 'approval.answer', 'DP', 'answerApproval'],
  ['GET', '/units/:unitId/approval-grants', 'read', 'DP', 'collection', 'approvals'],
  ['DELETE', '/units/:unitId/approval-grants/:grantId', 'grant.revoke', 'D', 'revokeGrant'],
  ['POST', '/units/:unitId/approval-grants/:grantId/restore', 'grant.revoke', 'D', 'restoreGrant'],
  ['GET', '/grant-revocations/:requestId', 'read', 'DP', 'detail', 'approvals'],
  ['GET', '/tasks', 'read', 'DPA', 'collection', 'tasks'],
  ['GET', '/tasks/:taskId', 'read', 'DPA', 'detail', 'tasks'],
  ['GET', '/waiting', 'read', 'DPA', 'collection', 'waiting'],
  ['POST', '/tasks/:taskId/status', 'task.status', 'DPA', 'changeStatus'],
  ['POST', '/tasks/:taskId/undo', 'task.undo', 'DA', 'undoStatus'],
  ['GET', '/settings', 'read', 'DP', 'settings'],
  ['PATCH', '/settings', 'settings.write', 'D', 'patchSettings'],
  // What the person allowed widget packages to reach, by the hash of the package file.
  ['GET', '/widgets/grants', 'read', 'DP', 'listWidgetGrants'],
  ['PUT', '/widgets/grants/:hash', 'settings.write', 'DP', 'putWidgetGrant'],
  ['DELETE', '/widgets/grants/:hash', 'settings.write', 'DP', 'deleteWidgetGrant'],
  ['POST', '/settings/looks', 'settings.write', 'D', 'importLook'],
  ['DELETE', '/settings/looks/:lookId', 'settings.write', 'D', 'removeLook'],
  ['POST', '/relan', 'home.manage', 'D', 'relan'],
  ['POST', '/relay-plus', 'home.manage', 'D', 'relayPlus'],
  // Devices (B21e): the computers and phones of this M1ND, adding a phone, its ask, names, and putting a device out.
  ['GET', '/devices', 'read', 'D', 'devices', 'list'],
  ['POST', '/devices/pairing', 'home.manage', 'D', 'devices', 'pairing'],
  ['POST', '/devices/phone-requests/:requestId/answer', 'home.manage', 'D', 'devices', 'answer'],
  ['PATCH', '/devices/:deviceId', 'settings.write', 'D', 'devices', 'rename'],
  ['POST', '/devices/:deviceId/put-out', 'home.manage', 'D', 'devices', 'putOut'],
  ['GET', '/settings/agents', 'read', 'D', 'machineSettings', 'agents'],
  ['GET', '/settings/permissions', 'read', 'D', 'machineSettings', 'permissions'],
  ['GET', '/settings/projects', 'read', 'D', 'machineSettings', 'projects'],
  ['GET', '/settings/accounts', 'read', 'D', 'accounts', 'read'],
  ['POST', '/settings/accounts', 'settings.write', 'D', 'accounts', 'add'],
  ['POST', '/settings/accounts/confirm', 'settings.write', 'D', 'accounts', 'confirm'],
  ['POST', '/settings/accounts/skip', 'settings.write', 'D', 'accounts', 'skip'],
  ['POST', '/settings/accounts/remove', 'settings.write', 'D', 'accounts', 'remove'],
  ['POST', '/settings/accounts/sign-in', 'settings.write', 'D', 'accounts', 'sign-in'],
  ['POST', '/settings/accounts/sign-out', 'settings.write', 'D', 'accounts', 'sign-out'],
  ['GET', '/settings/keys', 'read', 'D', 'keys', 'read'],
  ['POST', '/settings/keys', 'settings.write', 'D', 'keys', 'add'],
  ['POST', '/settings/keys/import', 'settings.write', 'D', 'keys', 'import'],
  ['POST', '/settings/keys/:keyId/replace', 'settings.write', 'D', 'keys', 'replace'],
  ['DELETE', '/settings/keys/:keyId', 'settings.write', 'D', 'keys', 'remove'],
  ['GET', '/settings/local', 'read', 'D', 'local', 'read'],
  ['POST', '/settings/local/:program', 'settings.write', 'D', 'local', 'change'],
  ['POST', '/settings/local/:program/install', 'settings.write', 'D', 'local', 'install'],
  ['GET', '/settings/local-models', 'read', 'D', 'localModels', 'list'],
  ['POST', '/settings/local-models/:modelId/:action', 'settings.write', 'D', 'localModels', 'action'],
  ['DELETE', '/settings/local-models/:modelId', 'settings.write', 'D', 'localModels', 'remove'],
  ['GET', '/settings/content', 'read', 'D', 'contentSettings'],
  ['PATCH', '/settings/content', 'settings.write', 'D', 'writeContent'],
  ['POST', '/additions/uploads', 'settings.write', 'D', 'addition', 'upload'],
  ['PUT', '/additions/uploads/:uploadId/chunks', 'settings.write', 'D', 'addition', 'chunk'],
  ['DELETE', '/additions/uploads/:uploadId', 'settings.write', 'D', 'addition', 'cancelUpload'],
  ['POST', '/additions/previews', 'settings.write', 'D', 'addition', 'inspect'],
  ['GET', '/additions/previews/:previewId', 'settings.write', 'D', 'addition', 'read'],
  ['DELETE', '/additions/previews/:previewId', 'settings.write', 'D', 'addition', 'cancel'],
  ['POST', '/additions/previews/:previewId/retry', 'settings.write', 'D', 'addition', 'retry'],
  ['GET', '/additions', 'settings.write', 'D', 'addition', 'list'],
  ['POST', '/additions', 'settings.write', 'D', 'addition', 'apply'],
  ['DELETE', '/additions/:additionId', 'settings.write', 'D', 'addition', 'remove'],
  ['POST', '/settings/agents/scan', 'settings.write', 'D', 'settingsMutation', 'scan'],
  ['POST', '/settings/agents/find', 'settings.write', 'D', 'settingsMutation', 'find'],
  ['POST', '/settings/agents/:client/preview', 'settings.write', 'D', 'settingsMutation', 'preview'],
  ['POST', '/settings/agents/:client/apply', 'settings.write', 'D', 'settingsMutation', 'apply'],
  ['DELETE', '/settings/agents/:client', 'settings.write', 'D', 'settingsMutation', 'disconnect'],
  ['POST', '/settings/permissions', 'settings.write', 'D', 'settingsMutation', 'grant'],
  ['DELETE', '/settings/permissions/:permissionId', 'settings.write', 'D', 'settingsMutation', 'revoke'],
  ['POST', '/settings/projects/folders', 'settings.write', 'D', 'settingsMutation', 'folder'],
  ['DELETE', '/settings/projects/:projectId', 'settings.write', 'D', 'settingsMutation', 'removeProject'],
  ['PATCH', '/settings/service', 'settings.write', 'D', 'settingsMutation', 'service'],
  ['POST', '/settings/service/restart', 'settings.write', 'D', 'settingsMutation', 'restart'],
  ['POST', '/auth/local', null, '', 'authLocal'],
  // A phone asks to connect from the home network and reads the answer the person gives on the computer (B21e).
  ['POST', '/auth/phone', null, '', 'authPhone'],
  ['POST', '/auth/logout', null, 'DP', 'logout'],
  ['GET', '/blueprint/boards', 'editor.read', 'DPA', 'editor'],
  ['GET', '/blueprint/boards/:resourceId', 'editor.read', 'DPA', 'editor'],
  ['GET', '/blueprint/boards/:resourceId/export', 'editor.read', 'D', 'editor'],
  ['POST', '/blueprint/boards/import', 'editor.write', 'D', 'editor'],
  ['POST', '/editors/register', 'editor.write', 'D', 'editor'],
  ['GET', '/library/folders', 'editor.read', 'DP', 'editor'],
  ['POST', '/library/folders', 'editor.write', 'D', 'editor'],
  ['PATCH', '/library/folders/:folderId', 'editor.write', 'D', 'editor'],
  ['DELETE', '/library/folders/:folderId', 'editor.write', 'D', 'editor'],
  ['PATCH', '/editors/:resourceId/library', 'editor.write', 'D', 'editor'],
  ['POST', '/editors/:resourceId/duplicate', 'editor.write', 'D', 'editor'],
  ['POST', '/editors/:resourceId/move', 'editor.write', 'D', 'editor'],
  ['DELETE', '/editors/:resourceId', 'editor.write', 'D', 'editor'],
  ['POST', '/blueprint/boards', 'editor.write', 'D', 'editor'],
  ['PUT', '/blueprint/boards/:resourceId', 'editor.write', 'DA', 'editor'],
  ['POST', '/blueprint/boards/:resourceId/nodes', 'editor.write', 'DA', 'editor'],
  ['PATCH', '/blueprint/boards/:resourceId/nodes/:nodeId', 'editor.write', 'DA', 'editor'],
  ['DELETE', '/blueprint/boards/:resourceId/nodes/:nodeId', 'editor.write', 'DA', 'editor'],
  ['GET', '/void/texts', 'editor.read', 'DPA', 'editor'],
  ['POST', '/void/replace', 'editor.write', 'D', 'editor'],
  ['POST', '/void/replace/:changeId/undo', 'editor.write', 'D', 'editor'],
  ['GET', '/void/texts/:resourceId', 'editor.read', 'DPA', 'editor'],
  ['POST', '/void/texts', 'editor.write', 'D', 'editor'],
  ['PUT', '/void/texts/:resourceId', 'editor.write', 'DA', 'editor'],
  ['POST', '/void/texts/:resourceId/ranges', 'editor.write', 'DA', 'editor'],
  ['GET', '/void/texts/:resourceId/proposals', 'editor.read', 'DPA', 'editor'],
  ['POST', '/void/texts/:resourceId/proposals/:proposalId/answer', 'proposal.answer', 'D', 'editor'],
  ['GET', '/editors/:resourceId/attachments', 'editor.read', 'DPA', 'editor'],
  ['GET', '/editors/:resourceId/history', 'editor.read', 'DPA', 'editor'],
  ['POST', '/editors/:resourceId/history/:historyId/restore', 'editor.write', 'D', 'editor'],
  ['POST', '/editors/:resourceId/conflict', 'editor.write', 'D', 'editor'],
  ['PUT', '/editors/:resourceId/attachments', 'editor.write', 'D', 'editor'],
  ['GET', '/editors/:resourceId/comments', 'editor.read', 'DPA', 'editor'],
  ['POST', '/editors/:resourceId/comments', 'comment.write', 'DA', 'editor'],
  ['POST', '/editors/:resourceId/comments/:threadId/replies', 'comment.write', 'DA', 'editor'],
  ['PATCH', '/editors/:resourceId/comments/:threadId', 'comment.write', 'DA', 'editor'],
  ['GET', '/editors/:resourceId/assets/:assetId', 'editor.read', 'DPA', 'editor'],
  ['POST', '/editors/:resourceId/assets', 'asset.write', 'D', 'editor'],
  ['POST', '/watch', 'watch', 'D', 'watch'],
  ['DELETE', '/watch/:watchId', 'watch', 'D', 'watch'],
  ['GET', '/viewer', 'read', 'D', 'readViewer'],
  ['PATCH', '/viewer', 'viewer.write', 'D', 'patchViewer'],
  ['GET', '/events', 'read', 'DPA', 'events'],
];

// The computer that hosts this M1ND on the network, and whether it stopped answering (B21c, the host away banner). The last host
// seen and when it was last seen are kept for the life of the service, so the banner can say since when.
export function hostAway(options, status, now) {
  if (!status?.paired) return null;
  const seen = options.relanSeen ??= { host: null, at: null };
  const members = status.members ?? [];
  if (status.hosting && status.lease?.state !== 'lapsed') { seen.host = status.machine; seen.at = new Date(now).toISOString(); return { self: status.machine, host: status.machine, away: null }; }
  // A member whose lease from the host of the roster lapsed (B21e security) serves nothing until that host is back: the host is away
  // for it even while another computer answers as the hub.
  if (status.lease?.state === 'lapsed' && status.roster?.host) {
    const host = status.roster.host;
    return { self: status.machine, host, away: { host, since: seen.host === host ? seen.at : null }, ...(status.takeover ? { takeover: status.takeover } : {}) };
  }
  const host = status.host ?? seen.host;
  const present = host && members.find(member => member.machine === host);
  if (present) { seen.host = host; seen.at = new Date(present.seenAt ?? now).toISOString(); return { self: status.machine, host, away: null }; }
  return { self: status.machine, host, away: host ? { host, since: seen.host === host ? seen.at : null } : null };
}

export function routeTable() {
  return ROUTES.map(([method, template, operation, audience, handler, collection]) => ({
    method, template, operation, audience, handler, collection: collection ?? null,
  }));
}

export function decodeId(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.includes('%') || raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    throw new CoreError(422, 'invalid_path', 'The path id is not canonical.');
  }
  return raw;
}

const JSON_LIMIT = 2_000_000;
const REPLACEMENT_LIMIT = 16_000_000;
const APP_WRITE_RESPONSE_FIELDS = new Map([
  ['blueprint.save', ['id', 'location', 'revision']],
  ['blueprint.upload', ['src', 'id', 'path', 'mime', 'size', 'revision']],
  ['void.files.write', ['path', 'revision']],
  ['void.storage.save', ['revision']],
  ['agents.send', ['sent', 'unit', 'id']],
]);

function bodyLimitFor(route, pathname) {
  if (route?.handler === 'appBridge') return 24_000_000;
  if (route?.collection === 'chunk' && route.handler === 'addition') return 96000;
  if (pathname === '/mcp') return REPLACEMENT_LIMIT;
  if (route?.method === 'PUT' && (route.template === '/blueprint/boards/:resourceId' || route.template === '/void/texts/:resourceId')) return REPLACEMENT_LIMIT;
  if (route?.template === '/void/texts/:resourceId/ranges') return REPLACEMENT_LIMIT;
  if (route?.template === '/void/replace') return REPLACEMENT_LIMIT;
  if (route?.method === 'POST' && route.template === '/editors/:resourceId/assets') return REPLACEMENT_LIMIT;
  if (route?.method === 'POST' && route.template === '/chats/:chatId/assets') return REPLACEMENT_LIMIT;
  if (route?.template === '/blueprint/boards/import') return REPLACEMENT_LIMIT;
  if (route?.method === 'POST' && route.template === '/settings/looks') return 8 * 1024 * 1024;
  return JSON_LIMIT;
}

function requireJsonMediaType(req) {
  const [type] = String(req.headers['content-type'] ?? '').split(';', 1);
  if (type.trim().toLowerCase() !== 'application/json') throw new CoreError(415, 'unsupported_media_type', 'Content-Type must be application/json.');
}

export async function readJsonBody(req, { expect = 'any', limit = JSON_LIMIT } = {}) {
  const bytes = await readStream(req, limit);
  const size = bytes.length;
  if (size === 0) {
    if (expect === 'json') throw new CoreError(422, 'invalid_body', 'A JSON body is required.');
    return null;
  }
  if (expect === 'none') throw new CoreError(422, 'invalid_body', 'This route does not accept a body.');
  requireJsonMediaType(req);
  try {
    const parsed = JSON.parse(bytes.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new CoreError(422, 'invalid_body', 'The body must be a JSON object.');
    return parsed;
  } catch (error) {
    if (error instanceof CoreError) throw error;
    throw new CoreError(400, 'invalid_json', 'The body is not JSON.');
  }
}

function syncValue(value) {
  return value === 'local' || value === 'pending' || value === 'published' ? value : 'local';
}

function applySync(outcome, domain) {
  const stated = outcome?.sync;
  if (stated === 'local' || stated === 'pending' || stated === 'published') return outcome;
  return { ...outcome, sync: domain?.syncOutcome ?? 'local' };
}

function successEnvelope(outcome, meta) {
  return {
    contract: 'hivem1nd-gui-v3', // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    data: outcome.body,
    meta: {
      requestId: meta.requestId,
      readAt: meta.readAt,
      eventCursor: meta.eventCursor,
      sync: syncValue(outcome.sync),
      replayed: outcome.replayed === true,
    },
  };
}

export function respond(res, status, body, headers = {}) {
  const extra = {
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    ...headers,
  };
  if (status === 204) {
    res.writeHead(204, extra);
    res.end();
    return;
  }
  if (Buffer.isBuffer(body)) {
    res.writeHead(status, { ...extra, 'content-type': extra['content-type'] ?? 'application/octet-stream' });
    res.end(body);
    return;
  }
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { ...extra, 'content-type': 'application/json; charset=utf-8' });
  res.end(payload);
}

export async function serveStatic(assetDir, name) {
  if (!STATIC_FILES.has(name)) throw new CoreError(404, 'not_found', 'The asset is not available.');
  if (assetDir) {
    try {
      return await readStaticFile(assetDir, name);
    } catch (error) {
      if (!Object.hasOwn(EMBEDDED_BROWSER_FILES, name)) throw error;
      if (!(error instanceof CoreError) || error.status !== 503) throw error;
    }
  }
  if (Object.hasOwn(EMBEDDED_BROWSER_FILES, name)) return Buffer.from(EMBEDDED_BROWSER_FILES[name]);
  throw new CoreError(503, 'service_unavailable', 'The browser shell is not packaged.');
}

async function readStaticFile(assetDir, name) {
  const root = await realpath(assetDir).catch(() => { throw new CoreError(503, 'service_unavailable', 'The browser shell is not packaged.'); });
  await assertNoLinks(root);
  const target = path.resolve(root, name);
  const relative = path.relative(root, target);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new CoreError(404, 'not_found', 'The asset is not available.');
  await assertNoLinks(target);
  const stats = await lstat(target).catch((error) => {
    if (error?.code === 'ENOENT') throw new CoreError(503, 'service_unavailable', 'The browser shell is not packaged.');
    throw error;
  });
  if (stats.isSymbolicLink() || !stats.isFile()) throw new CoreError(404, 'not_found', 'The asset is not available.');
  const final = await realpath(target);
  if (final !== root && !final.startsWith(`${root}${path.sep}`)) throw new CoreError(404, 'not_found', 'The asset is not available.');
  const bytes = await readFile(final).catch((error) => {
    if (error?.code === 'ENOENT') throw new CoreError(503, 'service_unavailable', 'The browser shell is not packaged.');
    throw error;
  });
  return bytes;
}

const STREAM_QUEUE_BYTES = 1_000_000;
const STREAM_DRAIN_MS = 15_000;

export function serveEvents(res, bus, principal, cursor, extras = {}) {
  const headers = {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  };
  res.writeHead(200, headers);
  res.flushHeaders();
  const filters = extras.filters ?? {};
  let subscriber;
  let stopped = false;
  let queued = 0;
  let drainTimer = null;
  const keepalive = setInterval(() => {
    send(': keepalive\n\n');
  }, 15000);
  keepalive.unref?.();
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(keepalive);
    if (drainTimer) clearTimeout(drainTimer);
    bus.release(subscriber);
    extras.releaseSlot?.(subscriber);
  };
  const end = () => {
    if (extras.watch && principal.viewerId) disposeViewer(extras.watch, principal.stableId);
    cleanup();
    if (!res.writableEnded) res.end();
    extras.req?.destroy();
  };
  const notePressure = (chunk, accepted) => {
    if (accepted !== false || stopped) return;
    queued += Buffer.byteLength(chunk);
    if (queued > STREAM_QUEUE_BYTES) {
      end();
      return;
    }
    if (drainTimer) return;
    drainTimer = setTimeout(() => end(), extras.drainMs ?? STREAM_DRAIN_MS);
    drainTimer.unref?.();
    res.once?.('drain', () => {
      if (drainTimer) clearTimeout(drainTimer);
      drainTimer = null;
      queued = 0;
    });
  };
  const send = (chunk) => {
    if (stopped || res.writableEnded) return;
    let accepted = true;
    try {
      accepted = res.write(chunk);
    } catch {
      end();
      return;
    }
    notePressure(chunk, accepted);
  };
  subscriber = bus.subscribe(principal, filters, (frame) => {
    if (frame.name === 'closed') {
      end();
      return;
    }
    const homeClosed = principal.audience === 'phone' && frame.name === 'home.changed' && frame.data?.data?.home?.enabled === false
      && ['closed', 'expired', 'replaced'].includes(frame.data?.data?.reason);
    if (!homeClosed && principal.expiresAt && Date.parse(principal.expiresAt) <= (extras.now?.() ?? Date.now())) {
      end();
      return;
    }
    try {
      if (!homeClosed) extras.credentials?.verify(principal.stableId);
    } catch {
      end();
      return;
    }
    send(`id: ${frame.id}\nevent: ${frame.name}\ndata: ${JSON.stringify(frame.data)}\n\n`);
    if (homeClosed) {
      cleanup();
      if (!res.writableEnded) res.end();
    }
  });
  bus.replay(subscriber, cursor ?? null);
  res.on?.('close', cleanup);
  extras.req?.socket?.on?.('close', cleanup);
  return subscriber;
}

export async function createHttpServer(options) {
  const bus = options.bus ?? createEventBus({ now: options.now ?? (() => Date.now()), machine: options.paths?.machine ?? 'DESKTOP', mind: options.paths?.mind ?? null });
  const credentials = options.credentials;
  const security = options.security ?? createSecuritySink({ now: options.now ?? (() => Date.now()), directory: options.paths?.localDirectory ?? null });
  options.security = security;
  credentials?.bindSecurity?.(security);
  const viewers = new Map();
  const watch = createWatch({ bus, now: options.now ?? (() => Date.now()) });
  options.watch = watch;
  options.ownedPids ??= new Set();
  const homeMemory = new Map();
  const homeState = {
    grant: null,
    credentials,
    bus,
    now: options.now ?? (() => Date.now()),
    interfaces: options.interfaces,
    listen: options.listen,
    schedule: options.schedule,
  };
  const principals = new Map();
  const compiled = routeTable().map(compile);
  if (options.recoveryHosts) compiled.push(compile({ method: 'GET', template: '/viewer/recovery', operation: 'read', audience: 'D', handler: 'readRecovery', collection: null }));
  const sockets = new Set();
  const requests = new Set();
  let closing = false;
  const appAgentEvents = new Set(['unit.changed', 'session.changed', 'session.request.changed', 'editor.attachments.changed', 'cluster.changed']);
  const appSubscriber = bus.subscribe({ stableId: randomUUID(), audience: 'desktop' }, {}, frame => {
    if (!appAgentEvents.has(frame.name) || closing) return;
    const data = frame.data?.data;
    const unitId = data?.unitId ?? data?.unit?.id ?? data?.session?.unitId ?? frame.data?.source?.unitId;
    let project = null;
    try { project = parseUnitId(unitId).project; } catch { /* Unscoped changes can affect every project. */ }
    appAgentsChanged(domainContext(options, null, bus), project);
  });
  const cleanupReceipts = () => pruneReceipts(options.store).catch(() => {});
  const receiptCleanupTimer = setInterval(cleanupReceipts, 60_000);
  receiptCleanupTimer.unref?.();
  void cleanupReceipts();
  let viewServed = false;
  const server = createServer({ maxHeaderSize: 8192 }, (req, res) => acceptRequest(req, res));
  homeState.serve = (req, res) => acceptRequest(req, res);

  function acceptRequest(req, res) {
    const timer = setTimeout(() => {
      if (req.complete || req.destroyed || res.headersSent || res.writableEnded) return;
      try {
        respond(res, 408, safeError(new CoreError(408, 'request_timeout', 'The request body was not received in time.'), randomUUID()));
      } catch { /* the response is already closed */ }
      if (!req.destroyed) req.destroy();
    }, options.bodyTimeoutMs ?? 15000);
    timer.unref?.();
    const stopTimer = () => clearTimeout(timer);
    req.on('end', stopTimer);
    res.on('finish', stopTimer);
    const request = dispatch(req, res).catch((error) => {
      stopTimer();
      try {
        if (!res.headersSent && !res.writableEnded) {
          const status = error instanceof CoreError ? error.status : 500;
          if (status >= 500) {
            security.diagnose({
              requestId: headerOne(req, 'x-request-id'),
              status,
              code: error?.code,
              name: error?.name,
              syscall: error?.syscall,
              message: error instanceof Error ? error.message : '',
            });
          }
          const type = securityType(status);
          if (type) {
            const principal = verifiedPrincipal(credentials, req);
            security.record({
              type,
              actor: principal?.unitId ?? principal?.audience ?? null,
              session: principal?.sessionId ?? null,
              peer: peerAddress(req),
              outcome: 'failure',
            });
          }
          const headers = {};
          if (req.url?.startsWith('/widget-frame/')) headers['content-security-policy'] = WIDGET_CSP;
          if (error?.retryAt) headers['retry-after'] = retryAfter(error.retryAt, options.now?.() ?? Date.now());
          if (error?.allow) headers.allow = error.allow;
          respond(res, status, safeError(error, randomUUID()), headers);
        } else {
          res.destroy();
        }
      } catch {
        try { res.destroy(); } catch { /* the socket is already closed */ }
      }
      try {
        if (!req.destroyed && !req.readableEnded) {
          req.on('error', () => {});
          req.resume();
        }
      } catch { /* the request is already gone */ }
    }).finally(() => requests.delete(request));
    requests.add(request);
  }

  async function dispatch(req, res) {
    if (closing) throw new CoreError(503, 'service_unavailable', 'The service is stopping.');
    const headerBytes = rawHeaderBytes(req);
    const url = req.url ?? '/';
    if (Buffer.byteLength(url, 'utf8') > 2048) throw new CoreError(414, 'uri_too_long', 'The request target is too long.');
    if (headerBytes > 8192) throw new CoreError(431, 'request_too_large', 'The request headers are too large.');
    assertSingleAuthority(req);
    const requestId = headerOne(req, 'x-request-id') ?? randomUUID();
    if (headerOne(req, 'x-request-id') && !isUuid(requestId)) throw new CoreError(422, 'invalid_body', 'The request id must be a UUID.');
    const eventCursor = headerOne(req, 'last-event-id') ?? null;
    const requested = splitTarget(url);
    const listener = listenerOf(server, req.socket);
    checkPeer(req.socket.remoteAddress, listener);
    checkHost(headerOne(req, 'host'), listener);
    const write = req.method !== 'GET' && req.method !== 'HEAD';
    // A sandboxed widget has an opaque origin, so its own fetches of package files and fonts carry `Origin: null`; a read of
    // a frame address needs no credential and changes nothing, so that one value is let through for GET and HEAD there.
    const frameRead = !write && requested.path.startsWith('/widget-frame/') && headerOne(req, 'origin') === 'null';
    checkOrigin(frameRead ? null : headerOne(req, 'origin') ?? null, listener, { write });
    const now = options.now?.() ?? Date.now();
    const caller = verifiedPrincipal(credentials, req);
    const bucket = principalBucket(principals, req, requested.path, caller, now);
    // The desktop app on this computer reads several lists for every change it is told about; while an agent works that is
    // well over the general budget, and a refused read there stops the live connection.
    const appRoute = requested.path.startsWith('/api/v1/app-bridge/');
    const appActivity = requested.path === '/api/v1/app-bridge/activity';
    // A widget frame fetches every file of its package and seeks in its sound and video, so it has a budget of its own.
    const frameRoute = requested.path.startsWith('/widget-frame/');
    checkLimits(bucket, { url, headerBytes, stream: requested.path === '/api/v1/events', limit: appRoute ? appActivity ? 12 : 180 : frameRoute ? FRAME_REQUEST_LIMIT : caller?.audience === 'desktop' ? DESKTOP_REQUEST_LIMIT : undefined }, now);
    if (requested.path === '/mcp') {
      if (listener.kind === 'lan') throw new CoreError(403, 'forbidden', 'A desktop credential is not accepted on the home network.');
      await serveMcp(req, res, options, credentials);
      return;
    }
    if (requested.path.startsWith('/widget-frame/')) {
      // The origin of the request is the one checkHost accepted above: the Host header equals the listener's address and port.
      await serveFrame(req, res, requested.path, options, bus, `http://${listener.address}:${listener.port}`);
      return;
    }
    if (requested.path.startsWith('/app/') || requested.path === '/' || requested.path === '/phone' || requested.path === '/mark.svg' || requested.path.startsWith('/gui/')) {
      await serveEdge(req, res, requested.path, { assetDir: options.assetDir, viewers, options });
      return;
    }
    if (!requested.path.startsWith('/api/v1/') && requested.path !== '/api/v1') throw new CoreError(404, 'not_found', 'The route does not exist.');
    const relative = requested.path.slice('/api/v1'.length) || '/';
    const query = parseQuery(requested.search);
    const matches = compiled.filter((route) => route.regex.test(relative));
    if (matches.length === 0) throw new CoreError(404, 'not_found', 'The route does not exist.');
    const route = matches.find((item) => item.method === req.method);
    if (!route) {
      const error = new CoreError(405, 'method_not_allowed', 'The method is not allowed.');
      error.allow = [...new Set(matches.map((item) => item.method))].join(', ');
      throw error;
    }
    const params = paramsOf(route, relative);
    const bodyLimit = bodyLimitFor(route, requested.path);
    const deferAssetBody = route.method === 'POST' && route.template === '/editors/:resourceId/assets';
    if (route.handler === 'addition') await credentialFor(req, route, credentials, listener, options);
    let body = null;
    if (!deferAssetBody) {
      body = await readJsonBody(req, { expect: bodyExpect(route, req.method), limit: bodyLimit });
      if (route.handler === 'authLocal') await credentialFor(req, route, credentials, listener, options);
      rejectUnknown(route, body);
    }
    const credential = route.handler === 'authLocal' ? null : await credentialFor(req, route, credentials, listener, options);
    const domain = domainContext(options, credential, bus);
    // What an agent sends to a route (a chat post, a mailbox message, a task status) is cut of every saved API key, as on the tool server (package G1 follow-up).
    if (credential?.audience === 'agent' && body !== null) { await ensureKeyMasking(domain); body = maskSavedKeysDeep(body); }
    if (deferAssetBody) await requireAttachment(domain, params.resourceId);
    const object = await objectFor(route, domain, credential, params, body);
    const operation = operationFor(route, credential, body);
    if (operation) authorize(credential, operation, { ...object, listener: listener.kind });
    if (deferAssetBody) {
      body = await readJsonBody(req, { expect: 'json', limit: bodyLimit });
      rejectUnknown(route, body);
    }
    if (route.handler === 'events') {
      rejectUnknownQuery(route, query);
      const principal = {
        ...domain.principal,
        stableId: credential.token,
        audience: credential.audience,
        viewerId: credential.viewerId ?? null,
        capabilities: credential.capabilities ?? [],
        expiresAt: credential.expiresAt ?? null,
        unitId: credential.audience === 'agent' ? credential.unitId : domain.principal.unitId,
        chatIds: credential.chatIds ?? [],
        resourceIds: credential.resourceIds ?? [],
      };
      const filters = {};
      for (const key of ['unitId', 'chatId', 'resourceId']) if (typeof query[key] === 'string') filters[key] = query[key];
      const subscriber = serveEvents(res, bus, principal, eventCursor, {
        filters,
        credentials,
        watch,
        req,
        now: options.now,
        releaseSlot: (stream) => {
          if (stream) bucket.streams.delete(stream);
        },
      });
      bucket.streams.add(subscriber);
      if (req.socket?.destroyed || res.closed || res.writableEnded) {
        bus.release(subscriber);
        bucket.streams.delete(subscriber);
      }
      return;
    }
    const readCursor = typeof bus.captureCursor === 'function' ? bus.captureCursor() : null;
    const readAt = new Date(options.now?.() ?? Date.now()).toISOString();
    if (route.handler === 'logout') {
      const outcome = await runAuth(route, { credentials, credential, listener, viewers, bus, body, options, homeState, peer: req.socket.remoteAddress, watch });
      respond(res, outcome.status, outcome.body ?? undefined, outcome.headers);
      return;
    }
    if (route.handler === 'authPhone') {
      const outcome = await runAuth(route, { credentials, credential, listener, viewers, bus, body, options, homeState, peer: req.socket.remoteAddress, watch, userAgent: headerOne(req, 'user-agent') ?? '' });
      if (outcome.body?.token) security.record({ type: 'auth.success', actor: 'phone', session: outcome.body.token, peer: peerAddress(req), outcome: 'success' });
      respond(res, outcome.status ?? 200, successEnvelope(outcome, { requestId, readAt, eventCursor: readCursor }));
      return;
    }
    if (route.handler === 'authLocal') {
      const outcome = applySync(await runAuth(route, { credentials, credential, listener, viewers, bus, body, options, homeState, peer: req.socket.remoteAddress, watch }), domain);
      if ((outcome.status ?? 200) < 400) {
        security.record({
          type: 'auth.success',
          actor: outcome.body?.audience ?? 'desktop',
          session: outcome.body?.token ?? null,
          peer: peerAddress(req),
          outcome: 'success',
        });
      }
      respond(res, outcome.status ?? 200, successEnvelope(outcome, { requestId, readAt, eventCursor: readCursor }));
      return;
    }
    const run = async () => applySync(await invoke(route, { domain, params, query, body, credential, viewers, bus, options, homeState }), domain);
    if (route.handler === 'relan' || route.handler === 'relayPlus' || route.handler === 'settingsMutation' && route.collection === 'preview' || route.handler === 'keys' && route.method !== 'GET'
      || route.handler === 'devices' && route.method !== 'GET' && route.collection !== 'rename') {
      const outcome = applySync(await rememberHome(homeMemory, credential, req, relative, body, requestId, run), domain);
      respond(res, outcome.status ?? 200, successEnvelope(outcome, { requestId, readAt, eventCursor: readCursor }));
      return;
    }
    // A widget frame address is a read: it is kept in memory only, never in a receipt, and asking again gives a new one.
    const appRead = route.handler === 'appActivity' || route.handler === 'mintWidgetFrame' || route.handler === 'appBridge' && !APP_WRITE_RESPONSE_FIELDS.has(body?.method);
    let outcome = applySync(route.method === 'GET' || appRead
      ? await run()
      : await mutate(options, credential, req, relative, body, requestId, eventCursor, run, domain), domain);
    if (outcome.replayed && (route.handler === 'postChat' || route.handler === 'postMailbox')) {
      const original = route.handler === 'postChat' ? outcome.body.message : outcome.body;
      const notices = await deliverNotifications(domain, original.id);
      const message = await readDetail(domain, 'messages', original.id, route.handler === 'postChat' ? { chatId: params.chatId } : { mailboxId: params.unitId });
      outcome = { ...outcome, body: route.handler === 'postChat' ? { ...outcome.body, message, notifications: notices.map(({ unitId, state }) => ({ unitId, state })) } : message };
    }
    if (credential?.audience === 'agent') await agentScope(route, domain, credential, params, body);
    if (outcome.status === 204) {
      respond(res, 204);
      return;
    }
    if (outcome.raw) {
      const headers = {
        'content-type': outcome.type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      };
      if (outcome.etag) headers.etag = `"${outcome.etag}"`;
      Object.assign(headers, outcome.headers ?? {});
      res.writeHead(outcome.status ?? 200, headers);
      res.end(outcome.raw);
      return;
    }
    if (route.collection === 'restart' && outcome.status === 202 && !outcome.replayed && body.machine === options.paths.machine && options.restartService) {
      res.once('finish', () => {
        options.restartService().catch(error => {
          security.diagnose({ code: error.code ?? 'service_unavailable', message: 'The owned service could not restart.' });
        });
      });
    }
    respond(res, outcome.status ?? 200, successEnvelope(outcome, { requestId, readAt, eventCursor: readCursor }));
    // What a service puts off until it has answered its first view (the first pass over the files, publishing) starts here.
    if (route.handler === 'view' && !viewServed) {
      viewServed = true;
      setImmediate(() => { try { options.afterFirstView?.(); } catch { /* the deferred work reports its own failures */ } });
    }
  }

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  async function drainRequests() {
    closing = true;
    await Promise.allSettled([...requests]);
  }
  async function drain() {
    await drainRequests();
    while (options.store.sessionLaunches?.size) await Promise.allSettled([...options.store.sessionLaunches.values()]);
  }
  await listen(server, options.host ?? '127.0.0.1', options.port ?? 0);
  return {
    server,
    bus,
    credentials,
    port: server.address().port,
    security,
    viewers,
    // Home access and the phone requests it carries, in memory (read by tests and diagnostics; never served).
    home: homeState,
    stopAdmission() { closing = true; },
    drainRequests,
    drain,
    async close() {
      clearInterval(receiptCleanupTimer);
      bus.release(appSubscriber);
      await drain();
      await stopAppObservation(domainContext(options, null, bus));
      await closeReceiptCleanup(options.store);
      await closeAdditionJobs(domainContext(options, null, bus));
      disposeWatch(watch);
      await closeHome(homeState, { quiet: true }).catch(() => {});
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

function splitTarget(value) {
  const queryAt = value.indexOf('?');
  const path = queryAt === -1 ? value : value.slice(0, queryAt);
  const search = queryAt === -1 ? '' : value.slice(queryAt);
  if (path.includes('\\') || path.includes('//')) throw new CoreError(422, 'invalid_path', 'The path id is not canonical.');
  return { path, search };
}

async function serveMcp(req, res, options, credentials) {
  if (req.method !== 'POST') {
    const error = new CoreError(405, 'method_not_allowed', 'The method is not allowed.');
    error.allow = 'POST';
    throw error;
  }
  const accept = headerOne(req, 'accept') ?? '';
  if (!accept.includes('application/json') || !accept.includes('text/event-stream')) {
    throw new CoreError(406, 'invalid_body', 'Accept must include application/json and text/event-stream.');
  }
  const header = headerOne(req, 'authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const credential = token ? credentials.verify(token) : null;
  if (!credential) throw new CoreError(401, 'invalid_session', 'The credential is not valid.');
  if (credential.audience !== 'agent') throw new CoreError(403, 'forbidden', 'MCP accepts only a local agent credential.');
  let message;
  try {
    message = JSON.parse((await readStream(req, REPLACEMENT_LIMIT)).toString('utf8') || 'null');
  } catch (error) {
    if (error instanceof CoreError && error.code === 'body_too_large') throw error;
    respond(res, 200, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error', data: safeError(new CoreError(400, 'invalid_json', 'Parse error'), null).error } });
    return;
  }
  requireJsonMediaType(req);
  const domain = domainContext(options, credential, options.bus);
  domain.credential = credential;
  const outcome = await dispatchMcp(domain, message);
  if (outcome.notification) {
    res.writeHead(202, { 'cache-control': 'no-store' });
    res.end();
    return;
  }
  respond(res, 200, outcome);
}

async function readStream(req, limit) {
  const chunks = [];
  let size = 0;
  let tooLarge = false;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > limit) tooLarge = true;
      else chunks.push(chunk);
    }
  } catch (error) {
    if (tooLarge) throw new CoreError(413, 'body_too_large', 'The body is too large.');
    if (req.destroyed) throw new CoreError(408, 'request_timeout', 'The request body was not received in time.');
    throw error;
  }
  if (tooLarge) throw new CoreError(413, 'body_too_large', 'The body is too large.');
  return Buffer.concat(chunks);
}

function verifiedPrincipal(credentials, req) {
  const header = headerOne(req, 'authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  if (!token || typeof credentials?.verify !== 'function') return null;
  try {
    return credentials.verify(token);
  } catch (error) {
    if (error instanceof CoreError) return null;
    throw error;
  }
}

function securityType(status) {
  if (status === 401) return 'auth.failure';
  if (status === 403) return 'permission.denied';
  if (status === 400 || status === 422) return 'validation.failure';
  if (status === 429) return 'rate.limited';
  return null;
}

function peerAddress(req) {
  const address = req.socket?.remoteAddress || 'anonymous';
  return address === '::ffff:127.0.0.1' ? '127.0.0.1' : address;
}

function expireIdleBuckets(principals, now) {
  for (const [key, bucket] of principals) {
    if ((bucket.streams?.size ?? 0) > 0) continue;
    if (now - (bucket.seen ?? 0) >= 60_000) principals.delete(key);
  }
}

const DESKTOP_REQUEST_LIMIT = 1200;
// Every request under /widget-frame/ counts here, per peer, and no longer against the default budget of the app's own files.
const FRAME_REQUEST_LIMIT = 1200;

function principalBucket(principals, req, pathname, credential, now) {
  expireIdleBuckets(principals, now);
  const anonymous = pathname === '/' || pathname === '/phone' || pathname === '/mark.svg' || pathname.startsWith('/app/') || pathname.startsWith('/gui/') || pathname.startsWith('/widget-frame/')
    || pathname === '/api/v1/auth/local' || pathname === '/api/v1/auth/phone' || pathname === '/api/v1/auth/logout';
  const app = pathname.startsWith('/api/v1/app-bridge/') ? pathname === '/api/v1/app-bridge/activity' ? 'app-activity:' : 'apps:' : pathname.startsWith('/widget-frame/') ? 'widget-frame:' : '';
  const key = app + (!anonymous && credential?.token ? `principal:${credential.token}` : `peer:${peerAddress(req)}`);
  let bucket = principals.get(key);
  if (!bucket) {
    bucket = { requests: [], streams: new Set(), seen: now };
    principals.set(key, bucket);
  }
  bucket.seen = now;
  return bucket;
}

// A widget frame is opened by the sandboxed widget iframe itself, which carries no credential: the one-time address is the
// whole authority, and it was given out only to a reader of the chat.
async function serveFrame(req, res, pathname, options, bus, origin) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const error = new CoreError(405, 'method_not_allowed', 'The method is not allowed.');
    error.allow = 'GET, HEAD';
    throw error;
  }
  // /widget-frame/<token> is a simple widget; /widget-frame/<token>/<name> is a file of a package, named in UTF-8 and escaped.
  const rest = pathname.slice('/widget-frame/'.length);
  const slash = rest.indexOf('/');
  const token = slash < 0 ? rest : rest.slice(0, slash);
  let name = null;
  if (slash >= 0) {
    try { name = decodeURIComponent(rest.slice(slash + 1)); } catch { throw new CoreError(404, 'not_found', 'The file is not in the package.'); }
  }
  const frame = await serveWidgetFrame({ ...domainContext(options, null, bus), kitPath: options.kitPath ?? options.settingsOwner?.kitPath }, token, {
    keep: req.method === 'HEAD',
    name,
    range: headerOne(req, 'range'),
    origin,
  });
  respond(res, frame.status ?? 200, frame.bytes ?? Buffer.alloc(0), frame.headers);
}

async function serveEdge(req, res, pathname, { assetDir, viewers, options }) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const error = new CoreError(405, 'method_not_allowed', 'The method is not allowed.');
    error.allow = 'GET';
    throw error;
  }
  let name = pathname === '/mark.svg' ? 'mark.svg' : 'index.html';
  if (pathname.startsWith('/gui/')) {
    const viewerId = decodeId(decodeURIComponent(pathname.split('/')[2] ?? ''));
    if (!viewers.has(viewerId)) throw new CoreError(404, 'not_found', 'The viewer does not exist.');
  } else if (pathname.startsWith('/app/')) {
    name = decodeStatic(pathname.slice('/app/'.length));
  }
  const bytes = await serveStatic(assetDir, name);
  const viewerId = pathname.startsWith('/gui/') ? decodeId(decodeURIComponent(pathname.split('/')[2] ?? '')) : null;
  const viewer = viewerId ? viewers.get(viewerId) : null;
  const embedded = viewer?.embedded === true && validHostOrigin(viewer.hostOrigin);
  const headers = {
    'content-type': contentType(name),
    'content-security-policy': csp(embedded ? viewer.hostOrigin : "'none'", options?.recoveryHosts?.get(viewerId)?.origin),
  };
  // Detached windows share these packaged dependencies within the peer's one-minute request budget.
  if (pathname.startsWith('/app/') && !name.endsWith('.html')) headers['cache-control'] = 'private, max-age=60';
  if (!embedded) headers['x-frame-options'] = 'DENY';
  respond(res, 200, bytes, headers);
}

function compile(route) {
  const names = [];
  const pattern = route.template.replace(/:([A-Za-z]+)/g, (_, name) => {
    names.push(name);
    return '([^/]+)';
  });
  return { ...route, names, regex: new RegExp(`^${pattern}$`) };
}

function paramsOf(route, relative) {
  const match = route.regex.exec(relative);
  const params = {};
  route.names.forEach((name, index) => {
    let decoded = match[index + 1];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      throw new CoreError(422, 'invalid_path', 'The path id is not canonical.');
    }
    params[name] = decodeId(decoded);
  });
  return params;
}

function parseQuery(search) {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (raw.length === 0) return {};
  const query = Object.create(null);
  for (const part of raw.split('&')) {
    if (part.length === 0) continue;
    const splitAt = part.indexOf('=');
    const encodedKey = splitAt === -1 ? part : part.slice(0, splitAt);
    const encodedValue = splitAt === -1 ? '' : part.slice(splitAt + 1);
    let key;
    let value;
    try {
      key = decodeURIComponent(encodedKey);
      value = decodeURIComponent(encodedValue);
    } catch {
      throw new CoreError(400, 'invalid_query', 'The query is not encoded correctly.');
    }
    if (Object.hasOwn(query, key)) throw new CoreError(400, 'invalid_query', 'A query field is repeated.');
    query[key] = value;
  }
  return query;
}

function rejectUnknownQuery(route, query) {
  const allowed = new Set(allowedQuery(route));
  for (const key of Object.keys(query)) {
    if (!allowed.has(key)) throw new CoreError(400, 'invalid_query', 'The query contains an unknown field.');
  }
}

function allowedQuery(route) {
  const list = ['q', 'limit', 'cursor'];
  const table = {
    '/plans': [...list, 'clusterId'],
    '/runs/:runId/log': list,
    '/sessions/:sessionId/work': list,
    '/sessions/:sessionId/transcript': list,
    '/sessions/:sessionId/turns': list,
    '/additions': route.method === 'GET' ? ['machine'] : [],
    '/view': ['project'],
    '/units': [...list, 'project', 'machine', 'leadId', 'status', 'archived'],
    '/leads': [...list, 'project'],
    '/squads': [...list, 'project', 'leadId'],
    '/projects': list,
    '/machines': list,
    '/sessions': [...list, 'unitId', 'machine', 'state'],
    '/chats': [...list, 'unitId', 'listed', 'pinned', 'archived'],
    '/groups': list,
    '/canvas/cards': list,
    '/canvas/groups': list,
    '/canvas/connections': list,
    '/clusters': [...list, 'machine'],
    '/clusters/:clusterId': ['machine'],
    '/clusters/:clusterId/git': ['machine'],
    '/clusters/:clusterId/changes': [...list, 'machine'],
    '/chats/:chatId/messages': [...list, 'before', 'part'],
    '/mailboxes': [...list, 'archived'],
    '/mailboxes/:unitId/messages': [...list, 'state'],
    '/approvals': [...list, 'unitId', 'state'],
    '/units/:unitId/approval-grants': list,
    '/tasks': [...list, 'project', 'unitId', 'status'],
    '/waiting': [...list, 'unitId', 'kind'],
    '/asks': ['unitId'],
    '/ask-records': ['project', 'unitId', 'limit'],
    '/work-copies': ['unitId'],
    '/checks': ['unitId', 'taskId'],
    '/protocols': [],
    '/git': [],
    '/asks/:askId': ['offset', 'limit'],
    '/settings': ['machine'],
    '/settings/agents': ['machine'],
    '/settings/accounts': [],
    '/settings/local-models': ['q'],
    '/settings/permissions': ['machine'],
    '/settings/projects': ['machine'],
    '/blueprint/boards': [...list, 'project', 'folderId', 'openComments', 'attachedAgents', 'changedThisWeek'],
    '/void/texts': [...list, 'project', 'folderId', 'openComments', 'attachedAgents', 'changedThisWeek'],
    '/library/folders': [...list, 'project', 'kind'],
    '/void/texts/:resourceId/proposals': [...list, 'state'],
    '/editors/:resourceId/comments': [...list, 'status'],
    '/editors/:resourceId/history': list,
    '/events': ['unitId', 'chatId', 'resourceId'],
  };
  return table[route.template] ?? [];
}

async function credentialFor(req, route, credentials, listener, options) {
  if (route.handler === 'authLocal') {
    if (listener.kind !== 'loopback') throw new CoreError(403, 'loopback_only', 'Local login is only available on loopback.');
    await requireBootstrap(req, options, listener);
    return null;
  }
  if (route.handler === 'authPhone') return null;
  const header = headerOne(req, 'authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) throw new CoreError(401, 'invalid_session', 'The credential is not valid.');
  const record = credentials.verify(token);
  if (route.template.startsWith('/additions') && record.audience !== 'desktop') {
    throw new CoreError(403, 'forbidden', 'Only the desktop may inspect additions.');
  }
  if (listener.kind === 'lan' && record.audience !== 'phone') {
    throw new CoreError(403, 'forbidden', 'A desktop credential is not accepted on the home network.');
  }
  if (record.audience === 'phone' && route.method !== 'GET' && route.method !== 'HEAD' && !PHONE_WRITES.has(route.handler)) {
    throw new CoreError(403, 'phone_read_only', 'Phone cannot change that.');
  }
  const audiences = expandAudience(route.audience);
  if (audiences.length > 0 && !audiences.includes(record.audience)) throw new CoreError(403, 'forbidden', 'The credential cannot call this route.');
  return record;
}

const PHONE_WRITES = new Set(['keepWaiting', 'postChat', 'postChatAsset', 'mintWidgetFrame', 'postMailbox', 'readChat', 'readMailbox', 'answerApproval', 'changeStatus', 'logout', 'stopSession', 'enqueueStart', 'callOffWaiting']);
const AGENT_COLLECTIONS = new Set(['units', 'leads', 'squads', 'projects', 'machines', 'sync', 'mailboxes', 'sessions', 'waiting', 'tasks', 'approvals']);

function expandAudience(value) {
  return value.split('').map((letter) => ({ D: 'desktop', P: 'phone', A: 'agent' }[letter])).filter(Boolean);
}

function operationFor(route, credential, body) {
  if (route.handler === 'changeStatus' && credential?.audience === 'phone') {
    if (body?.status === 'done') return 'task.accept';
    if (body?.status === 'open') return 'task.send-back';
    throw new CoreError(403, 'phone_read_only', 'Phone cannot change that.');
  }
  return route.operation;
}

async function objectFor(route, domain, credential, params, body) {
  if (['readContext', 'renewContext'].includes(route.handler)) {
    authorize(credential, route.operation);
    await contextSession(domain, params.sessionId);
  }
  if (['createClusterAgent', 'createOverseer', 'setUnitRunsIn'].includes(route.handler)) {
    clusterOwner(domain, body?.machine, { write: true });
    if (body.useAsDefault === true) authorize(credential, 'settings.write');
  }
  if (route.handler === 'cluster' && route.method !== 'GET') clusterOwner(domain, body?.machine, { write: true });
  if (route.handler === 'addition') {
    await assertAdditionRequest(domain, route.collection, body, params.previewId ?? params.uploadId ?? params.additionId ?? null);
    return {};
  }
  if (credential?.audience === 'phone' && route.handler === 'answerApproval' && body?.decision === 'approve-always') {
    throw new CoreError(403, 'phone_read_only', 'Standing approvals are answered on the computer.');
  }
  if (credential?.audience === 'agent') return agentScope(route, domain, credential, params, body);
  // The phone resumes a session as it was; a first prompt or a task is given on the computer.
  if (route.handler === 'enqueueStart' && credential?.audience === 'phone' && (body?.prompt != null || body?.taskId != null)) {
    throw new CoreError(403, 'phone_read_only', 'A session is started with a prompt or a task on the computer.');
  }
  if (route.handler === 'answerApproval' && credential?.audience === 'phone') {
    if (body?.decision === 'approve-always') return { decision: body.decision };
    const approval = await readApproval(domain, params.approvalId);
    if (approval.action === 'plan.message.extend') throw new CoreError(403, 'phone_read_only', 'Plan message extensions are answered on the computer.');
    return { decision: body?.decision, desktopOnly: approval.desktopOnly };
  }
  if (route.handler === 'changeStatus' && credential?.audience === 'phone') {
    const task = await loadTask(domain, params.taskId);
    const reviewable = reviewAuthority(task).reviewable;
    if (body?.status === 'done') return { reviewable };
    if (body?.status === 'open') return { reviewable };
    throw new CoreError(403, 'phone_read_only', 'Phone cannot change that.');
  }
  if (route.operation === 'task.status' && credential?.audience === 'agent') return { unitId: credential.unitId };
  if (route.operation === 'mailbox.read') return { unitId: params.unitId ?? credential?.unitId };
  if (route.operation === 'approval.request') return { unitId: credential?.unitId };
  if (route.operation === 'editor.write' || route.operation === 'comment.write') return { attached: credential?.attached === true };
  return {};
}

async function agentScope(route, domain, credential, params, body) {
  if (['postChat', 'postMailbox'].includes(route.handler)) await import('./runs.mjs').then(module => module.assertOrdinaryRunSend({ ...domain, principal: credential }));
  const unitId = credential.unitId;
  if (route.handler === 'view' || route.template === '/mailboxes' || (route.handler === 'collection' && !params.unitId && !params.chatId && !params.taskId && AGENT_COLLECTIONS.has(route.collection))) {
    throw new CoreError(403, 'forbidden', 'The agent cannot read that.');
  }
  if (route.template === '/blueprint/boards' || route.template === '/void/texts') {
    throw new CoreError(403, 'forbidden', 'The agent cannot read that.');
  }
  if (route.handler === 'events' || route.handler === 'requestApproval') return { scope: 'own', unitId };
  if (params.unitId && params.unitId !== unitId) throw new CoreError(403, 'forbidden', 'The agent cannot read that.');
  if (params.chatId) {
    if (!(await chatContains(domain, params.chatId, unitId))) throw new CoreError(403, 'forbidden', 'The agent is not a member of that chat.');
    return { scope: 'own', unitId };
  }
  if (route.template === '/session-requests/:requestId') {
    const loaded = await readStartRequest(domain, params.requestId, { readOnly: true });
    if (loaded.request?.unitId !== unitId) throw new CoreError(403, 'forbidden', 'The agent cannot read that.');
    return { scope: 'own', unitId };
  }
  if (route.template === '/chats') return { scope: 'member', unitId };
  if (params.taskId && (route.handler === 'changeStatus' || route.handler === 'detail')) {
    const task = await loadTask(domain, params.taskId);
    if (task.toId !== unitId && task.leadId !== unitId) throw new CoreError(403, 'forbidden', 'The agent cannot change that task.');
    return { scope: 'own', unitId };
  }
  if (params.approvalId) {
    const owner = await approvalOwner(domain, params.approvalId);
    if (owner !== unitId) throw new CoreError(403, 'forbidden', 'The agent cannot read that approval.');
    return { scope: 'own', unitId };
  }
  if (params.resourceId && (route.operation === 'editor.read' || route.operation === 'editor.write' || route.operation === 'comment.write')) {
    await requireAttachment(domain, params.resourceId);
    return { scope: 'own', unitId, attached: true };
  }
  if (route.operation === 'read') return { scope: 'own', unitId };
  return { unitId };
}

async function approvalOwner(domain, approvalId) {
  const bytes = await readDurableFile(path.join(domain.paths.mind, 'user', 'relay', 'approvals', approvalId, 'request.json'));
  return bytes === null ? null : JSON.parse(bytes).unitId ?? null;
}

function bodyExpect(route) {
  if (route.method === 'GET' || route.handler === 'events') return 'none';
  if (route.handler === 'logout' || route.handler === 'stopSession' || route.handler === 'mintWidgetFrame' || route.handler === 'deleteWidgetGrant') return 'any';
  return 'json';
}

function rejectUnknown(route, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  if (route.handler === 'renewContext' && (!['compact', 'clear', 'dismiss'].includes(body.action)
    || !/^[a-f0-9]{64}$/.test(body.expectedRevision))) throw new CoreError(422, 'invalid_body', 'A context action and its exact revision are required.');
  if (route.handler === 'enqueueStart' && ['client', 'model', 'effort', 'runsIn'].some(key => Object.hasOwn(body, key))) throw new CoreError(422, 'unsupported_launch_choice', 'Change the stored Runs in choice before starting a session.');
  if (['createClusterAgent', 'createOverseer', 'setUnitRunsIn'].includes(route.handler)) {
    if (!body.runsIn || !Object.hasOwn(body, 'expectedRevision') || route.handler !== 'createOverseer' && typeof body.useAsDefault !== 'boolean'
      || route.handler === 'createOverseer' && typeof body.fresh !== 'boolean') throw new CoreError(422, 'invalid_body', 'The complete stored launch choice is required.');
  }
  const allowed = allowedBody(route);
  if (allowed) {
    for (const key of Object.keys(body)) {
      if (!allowed.has(key)) throw new CoreError(400, 'unknown_field', 'The body contains an unknown field.');
    }
  }
  if (Object.hasOwn(body, 'document')) boundRecord(body.document, 'document', 16_000_000);
  if (Object.hasOwn(body, 'changes')) boundRecord(body.changes, 'changes', 64_000);
  if (Object.hasOwn(body, 'node')) boundRecord(body.node, 'node', 64_000);
  if (Object.hasOwn(body, 'pattern')) boundRecord(body.pattern, 'pattern', 16_000);
  validateLibraryBody(route, body);
  if (route.handler === 'settingsMutation') validateSettingsBody(route.collection, body);
  if (route.handler === 'relayPlus') validateRelayPlusBody(body);
}

function codePoints(value) { return [...value.normalize('NFC')].length; }

function validateRelayPlusBody(body) {
  if (!body || typeof body.action !== 'string' || !body.action) throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
  const only = (...keys) => {
    const allowed = new Set(['action', ...keys]);
    for (const key of Object.keys(body)) if (!allowed.has(key)) throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
  };
  const text = (key, max) => {
    if (typeof body[key] !== 'string' || codePoints(body[key]) < 1 || codePoints(body[key]) > max) throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
  };
  switch (body.action) {
    case 'status': case 'sign-in': case 'sign-out': case 'create-key': case 'request-approval':
    case 'inspect': case 'accept': case 'approve': case 'cancel-approval': case 'check-acceptance':
    case 'refresh-keys':
      only();
      return;
    case 'cancel-sign-in':
      only('attemptId');
      if (Object.hasOwn(body, 'attemptId')) text('attemptId', 128);
      return;
    case 'unlock':
      only('password');
      text('password', 128);
      return;
    case 'recover':
      only('phrase');
      text('phrase', 512);
      return;
    case 'vault':
      only('vaultPassword');
      if (Object.hasOwn(body, 'vaultPassword')) text('vaultPassword', 1024);
      return;
    case 'inbox': case 'outbox':
      only('after', 'limit');
      if (Object.hasOwn(body, 'after') && (typeof body.after !== 'string' || body.after.length > 512)) throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
      if (Object.hasOwn(body, 'limit') && (!Number.isInteger(body.limit) || body.limit < 1 || body.limit > 1000)) throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
      return;
    case 'delivered': case 'read':
      only('messageId');
      text('messageId', 128);
      return;
    case 'publish':
      only('deviceId', 'messageId', 'ciphertext');
      text('deviceId', 128);
      text('messageId', 128);
      text('ciphertext', 360000);
      return;
    default:
      throw new CoreError(422, 'invalid_body', 'The Relay+ action is not valid.');
  }
}

function validateLibraryBody(route, body) {
  const signature = `${route.method} ${route.template}`;
  const required = {
    'POST /library/folders': ['project', 'kind', 'title', 'parentId', 'expectedRevision'],
    'POST /blueprint/boards/import': ['project', 'path', 'title', 'folderId', 'legacyResourceId', 'document', 'expectedRevision'],
    'POST /editors/:resourceId/history/:historyId/restore': ['expectedRevision', 'expectedCommentsRevision'],
    'POST /editors/:resourceId/conflict': ['decision', 'document', 'expectedRevision', 'expectedCommentsRevision'],
    'PATCH /library/folders/:folderId': ['project', 'expectedRevision'],
    'DELETE /library/folders/:folderId': ['project', 'confirmed', 'expectedRevision'],
    'PATCH /editors/:resourceId/library': ['expectedRevision', 'expectedLibraryRevision'],
    'POST /editors/:resourceId/duplicate': ['project', 'folderId', 'title', 'path', 'expectedRevision'],
    'POST /editors/:resourceId/move': ['project', 'folderId', 'path', 'confirmedRepositoryChange', 'expectedRevision', 'expectedCommentsRevision', 'expectedAttachmentRevision', 'expectedLibraryRevision'],
    'DELETE /editors/:resourceId': ['confirmed', 'expectedRevision', 'expectedCommentsRevision', 'expectedAttachmentRevision', 'expectedLibraryRevision'],
  }[signature];
  if (!required) {
    if (Object.hasOwn(body, 'folderId') && body.folderId !== null && !isUuid(body.folderId)) throw new CoreError(422, 'invalid_body', 'The folder id must be a UUID or null.');
    return;
  }
  if (required.some((key) => !Object.hasOwn(body, key))) throw new CoreError(422, 'invalid_body', 'The library body is missing a required field.');
  if (signature === 'POST /blueprint/boards/import' && !isUuid(body.legacyResourceId)) throw new CoreError(422, 'invalid_body', 'The legacy resource id must be a UUID.');
  for (const [key, value] of Object.entries(body)) {
    if (key.startsWith('expected') && value !== null && !/^[0-9a-f]{64}$/.test(value ?? '')) throw new CoreError(422, 'invalid_body', 'The expected revision must be a byte revision.');
    if ((key === 'folderId' || key === 'parentId') && value !== null && !isUuid(value)) throw new CoreError(422, 'invalid_body', 'The folder id must be a UUID or null.');
    if (['project', 'path', 'title'].includes(key) && (typeof value !== 'string' || !value.trim())) throw new CoreError(422, 'invalid_body', 'The library field must be a nonblank string.');
    if (['confirmed', 'confirmedRepositoryChange'].includes(key) && typeof value !== 'boolean') throw new CoreError(422, 'invalid_body', 'Confirmation must be boolean.');
  }
  if (signature !== 'POST /library/folders' && body.expectedRevision === null) throw new CoreError(422, 'invalid_body', 'An existing resource revision is required.');
}

function boundRecord(value, label, limit) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CoreError(422, 'invalid_body', `The ${label} must be an object.`);
  if (Buffer.byteLength(JSON.stringify(value)) > limit) throw new CoreError(413, 'body_too_large', `The ${label} is too large.`);
}

function allowedBody(route) {
  const table = {
    'POST /asks/:askId/answer': ['decision', 'optionId', 'text', 'itemIds', 'path', 'side'],
    'POST /units/:unitId/stop-waiting': [],
    'POST /units/:unitId/call-off-waiting': [],
    'POST /units/:unitId/check': ['taskId', 'chatId'],
    'POST /checks/:checkId/run': ['names', 'expectedRevision'],
    'POST /checks/:checkId/decline': [],
    'POST /checks/:checkId/stop': [],
    'POST /checks/:checkId/rerun': ['name'],
    'POST /checks/:checkId/seen': [],
    'POST /asks/:askId/stop': [],
    'POST /asks/:askId/retry': [],
    'POST /app-bridge/call': ['app', 'method', 'params', 'clientId'],
    'POST /app-bridge/activity': ['clientId', 'apps', 'location'],
    'POST /plans': ['clusterId', 'chatId', 'machine', 'title', 'branch', 'mode', 'tasks', 'roles', 'expectedChatRevision'],
    'PATCH /plans/:planId': ['title', 'branch', 'mode', 'tasks', 'roles', 'expectedRevision'],
    'POST /plans/:planId/run': ['confirmed', 'expectedRevision'],
    'POST /runs/:runId/control': ['action', 'expectedRevision', 'attemptId', 'role', 'assignment', 'messageId', 'recipientId'],
    'POST /additions/uploads': ['machine', 'name'],
    'PUT /additions/uploads/:uploadId/chunks': ['path', 'index', 'total', 'base64'],
    'DELETE /additions/uploads/:uploadId': [],
    'POST /additions/previews': ['machine', 'source', 'updateOf'],
    'DELETE /additions/previews/:previewId': [],
    'POST /additions/previews/:previewId/retry': [],
    'POST /additions': ['machine', 'previewId', 'selections', 'expectedContentRevision', 'expectedProjectRevision', 'confirmed'],
    'DELETE /additions/:additionId': ['machine', 'confirmed', 'expectedRevision'],
    'POST /units': ['unit', 'role', 'roleName', 'roleDescription', 'scope', 'machine', 'leadId', 'job', 'model', 'position', 'clusterId'],
    'POST /conversations': ['templateId', 'templateRevision', 'repositoryId', 'agentChoice', 'leadId', 'position', 'requestId', 'expectedLayoutRevision', 'expectedRepositoryRevision', 'instructions', 'folders'],
    'PATCH /units/:unitId/alias': ['alias', 'expectedRevision'],
    'DELETE /units/:unitId': ['confirmed', 'expectedRevision'],
    'PUT /units/:unitId/lead': ['leadId', 'confirmed', 'expectedRevision'],
    'POST /units/:unitId/session': ['prompt', 'runMode', 'taskId', 'expectedRevision'],
    'POST /clusters/:clusterId/agents': ['machine', 'role', 'roleName', 'roleDescription', 'runsIn', 'useAsDefault', 'leadId', 'expectedRevision'],
    'POST /overseer': ['machine', 'runsIn', 'fresh', 'expectedRevision'],
    'PATCH /units/:unitId/runs-in': ['machine', 'runsIn', 'useAsDefault', 'expectedRevision', 'instructions'],
    'PATCH /units/:unitId/folders': ['folders', 'machine', 'expectedRevision'],
    'POST /units/:unitId/restore': ['machine', 'expectedRevision'],
    'POST /groups/:groupId/restore': ['machine', 'expectedRevision'],
    'POST /chats/:chatId/parts': ['machine', 'expectedRevision'],
    'POST /chats/:chatId/parts/:partId/restore': ['machine', 'expectedRevision'],
    'POST /session-requests/:requestId/cancel': [],
    'POST /sessions/:sessionId/stop': ['confirmed'],
    'POST /stop-all': [],
    'POST /stop-all/resume': [],
    'POST /units/:unitId/limit-wait': ['resetAt'],
    'DELETE /units/:unitId/limit-wait': [],
    'POST /sessions/:sessionId/stop-step': [],
    'POST /sessions/:sessionId/keep-waiting': [],
    'POST /sessions/:sessionId/context': ['action', 'expectedRevision'],
    'PATCH /layout': ['nodes', 'groups', 'cards', 'frames', 'expectedRevision'],
    'POST /canvas/cards': ['kind', 'resourceId', 'title', 'text', 'position', 'expectedLayoutRevision'],
    'PATCH /canvas/cards/:cardId': ['title', 'text', 'expectedRevision'],
    'DELETE /canvas/cards/:cardId': ['expectedRevision', 'expectedLayoutRevision'],
    'POST /canvas/groups': ['title', 'members', 'position', 'expectedLayoutRevision'],
    'PATCH /canvas/groups/:canvasGroupId': ['title', 'members', 'move', 'expectedRevision', 'expectedLayoutRevision'],
    'DELETE /canvas/groups/:canvasGroupId': ['expectedRevision', 'expectedLayoutRevision'],
    'POST /canvas/connections': ['from', 'to', 'kind', 'expectedRevision', 'expectedClusterRevision', 'confirmed'],
    'DELETE /canvas/connections/:connectionId': ['expectedRevision', 'expectedClusterRevision', 'confirmed'],
    'POST /chats': ['members', 'title'],
    'POST /groups': ['title', 'members'],
    'POST /clusters': ['title', 'parentId', 'link', 'machine', 'confirmed'],
    'PATCH /clusters/:clusterId': ['title', 'parentId', 'link', 'machine', 'expectedRevision'],
    'DELETE /clusters/:clusterId': ['machine', 'confirmed', 'expectedRevision'],
    'POST /cluster-links': ['machine', 'kind', 'path', 'expectedReportRevision'],
    'DELETE /cluster-links/:clusterId': ['machine', 'confirmed', 'expectedRevision'],
    'POST /discovery/offers/:offerId/answer': ['machine', 'repositoryIds', 'confirmed', 'expectedRevision'],
    'POST /clusters/:clusterId/open-editor': ['machine'],
    'PATCH /groups/:groupId': ['title', 'members', 'leaderId', 'expectedRevision'],
    'DELETE /groups/:groupId': ['confirmed', 'expectedRevision'],
    'POST /changes/:changeId/undo': [],
    'POST /chats/:chatId/messages': ['body', 'subject', 'replyTo', 'attachments', 'priority', 'mentions'],
    'POST /chats/:chatId/rounds/:messageId/pass': ['unitId'],
    'POST /chats/:chatId/assets': ['contentType', 'bytesBase64'],
    'POST /chats/:chatId/widgets/:assetId/frame': [],
    'PUT /widgets/grants/:hash': ['network'],
    'DELETE /widgets/grants/:hash': [],
    'POST /chats/:chatId/read': ['messageIds'],
    'PATCH /chats/:chatId': ['pinned', 'listed', 'title', 'expectedRevision'],
    'DELETE /units/:unitId/permanent': ['confirmed', 'expectedRevision', 'machine'],
    'DELETE /groups/:groupId/permanent': ['confirmed', 'expectedRevision', 'machine'],
    'POST /mailboxes/:unitId/messages': ['body', 'subject', 'replyTo', 'attachments', 'priority'],
    'POST /mailboxes/:unitId/read': ['messageIds'],
    'POST /approvals/request': ['action', 'pattern', 'display', 'alwaysAllowed', 'chatId', 'operationId'],
    'POST /approvals/:approvalId/answer': ['decision', 'expectedRevision'],
    'DELETE /units/:unitId/approval-grants/:grantId': ['expectedRevision'],
    'POST /units/:unitId/approval-grants/:grantId/restore': ['expectedRevision'],
    'POST /tasks/:taskId/status': ['status', 'expectedRevision', 'note'],
    'POST /tasks/:taskId/undo': ['expectedRevision'],
    'PATCH /settings': ['look', 'language', 'sendToAgent', 'expectedRevision'],
    'POST /settings/looks': ['archiveBase64', 'replace', 'expectedRevision'],
    'DELETE /settings/looks/:lookId': ['confirmed', 'expectedRevision'],
    'POST /relan': ['action', 'code', 'host', 'address', 'id', 'binding', 'choice', 'relanId', 'machine'],
    'POST /devices/pairing': ['open'],
    'POST /devices/phone-requests/:requestId/answer': ['decision', 'binding'],
    'PATCH /devices/:deviceId': ['name'],
    'POST /devices/:deviceId/put-out': [],
    'POST /relay-plus': ['action', 'attemptId', 'deviceId', 'messageId', 'password', 'phrase', 'vaultPassword', 'ciphertext', 'after', 'limit'],
    'PATCH /settings/content': ['includedFeatures', 'includedKnowledge', 'preferences', 'expectedRevision'],
    'POST /settings/agents/scan': ['machine'],
    'POST /settings/agents/find': ['machine', 'client', 'path'],
    'POST /settings/accounts': ['client', 'label'],
    'POST /settings/accounts/confirm': ['client', 'home', 'label'],
    'POST /settings/accounts/skip': ['client', 'home'],
    'POST /settings/accounts/remove': ['client', 'accountId', 'confirmed'],
    'POST /settings/accounts/sign-in': ['client', 'accountId'],
    'POST /settings/accounts/sign-out': ['client', 'accountId'],
    'POST /settings/local/:program': ['machine', 'on'],
    'POST /settings/local/:program/install': ['machine'],
    'POST /settings/keys': ['machine', 'name', 'value'],
    'POST /settings/keys/import': ['machine', 'name', 'keyId'],
    'POST /settings/keys/:keyId/replace': ['machine', 'value'],
    'DELETE /settings/keys/:keyId': ['machine'],
    'POST /settings/local-models/:modelId/:action': ['machine'],
    'DELETE /settings/local-models/:modelId': ['machine'],
    'POST /settings/agents/:client/preview': ['machine', 'mode', 'target', 'allowGit', 'account'],
    'POST /settings/agents/:client/apply': ['machine', 'previewId', 'changeIds', 'expectedRevision'],
    'DELETE /settings/agents/:client': ['machine', 'confirmed', 'expectedRevision', 'account'],
    'POST /settings/permissions': ['machine', 'unitId', 'client', 'action', 'expectedRevision'],
    'DELETE /settings/permissions/:permissionId': ['machine', 'expectedRevision'],
    'POST /settings/projects/folders': ['machine', 'path', 'environment', 'expectedRevision'],
    'DELETE /settings/projects/:projectId': ['machine', 'confirmed', 'expectedRevision'],
    'PATCH /settings/service': ['machine', 'startWithWindows', 'expectedRevision'],
    'POST /settings/service/restart': ['machine'],
    'POST /auth/local': ['embedded', 'hostOrigin', 'look', 'language'],
    'POST /auth/phone': ['action', 'id', 'poll'],
    'POST /editors/register': ['project', 'path', 'kind'],
    'POST /blueprint/boards': ['project', 'document', 'path', 'attached', 'folderId'],
    'POST /blueprint/boards/import': ['project', 'path', 'title', 'folderId', 'legacyResourceId', 'document', 'expectedRevision'],
    'POST /library/folders': ['project', 'kind', 'title', 'parentId', 'expectedRevision'],
    'PATCH /library/folders/:folderId': ['project', 'title', 'parentId', 'expectedRevision'],
    'DELETE /library/folders/:folderId': ['project', 'confirmed', 'expectedRevision'],
    'PATCH /editors/:resourceId/library': ['title', 'folderId', 'expectedRevision', 'expectedLibraryRevision'],
    'POST /editors/:resourceId/duplicate': ['project', 'folderId', 'title', 'path', 'expectedRevision'],
    'POST /editors/:resourceId/move': ['project', 'folderId', 'path', 'confirmedRepositoryChange', 'expectedRevision', 'expectedCommentsRevision', 'expectedAttachmentRevision', 'expectedLibraryRevision'],
    'DELETE /editors/:resourceId': ['confirmed', 'expectedRevision', 'expectedCommentsRevision', 'expectedAttachmentRevision', 'expectedLibraryRevision'],
    'PUT /blueprint/boards/:resourceId': ['document', 'expectedRevision'],
    'POST /blueprint/boards/:resourceId/nodes': ['screenId', 'parentId', 'node', 'expectedRevision'],
    'PATCH /blueprint/boards/:resourceId/nodes/:nodeId': ['changes', 'expectedRevision'],
    'DELETE /blueprint/boards/:resourceId/nodes/:nodeId': ['expectedRevision'],
    'POST /void/texts': ['project', 'path', 'document', 'attached', 'folderId'],
    'POST /void/replace': ['items', 'expectedCommentsRevisions'],
    'POST /void/replace/:changeId/undo': [],
    'PUT /void/texts/:resourceId': ['document', 'expectedRevision'],
    'POST /void/texts/:resourceId/ranges': ['k', 'lang', 'start', 'end', 'expectedText', 'replacement', 'expectedRevision', 'mode', 'threadId', 'expectedCommentsRevision'],
    'POST /void/texts/:resourceId/proposals/:proposalId/answer': ['decision', 'replacement', 'expectedRevision', 'expectedCommentsRevision'],
    'PUT /editors/:resourceId/attachments': ['attached', 'expectedRevision'],
    'POST /editors/:resourceId/history/:historyId/restore': ['expectedRevision', 'expectedCommentsRevision'],
    'POST /editors/:resourceId/conflict': ['decision', 'document', 'expectedRevision', 'expectedCommentsRevision'],
    'POST /editors/:resourceId/comments': ['text', 'expectedRevision', 'expectedCommentsRevision', 'anchor', 'sendToAgent'],
    'POST /editors/:resourceId/comments/:threadId/replies': ['text', 'expectedCommentsRevision', 'sendToAgent'],
    'PATCH /editors/:resourceId/comments/:threadId': ['status', 'expectedCommentsRevision'],
    'POST /editors/:resourceId/assets': ['contentType', 'bytesBase64'],
    'POST /watch': ['unitId', 'resourceId', 'chatId'],
    'DELETE /watch/:watchId': [],
    'POST /auth/logout': [],
    'PATCH /viewer': ['dirty', 'look', 'language'],
  };
  const fields = table[`${route.method} ${route.template}`];
  return fields ? new Set(fields) : null;
}

function domainContext(options, credential, bus) {
  const audience = credential?.audience ?? 'desktop';
  return {
    store: options.store,
    paths: options.paths,
    now: options.now ?? (() => Date.now()),
    bus,
    projects: options.settingsOwner?.projects ?? options.projects ?? [],
    watch: options.watch ?? null,
    wake: options.wake ?? null,
    chatAutoStart: options.chatAutoStart ?? true,
    ownedPids: options.ownedPids ?? new Set(),
    aliases: Array.isArray(options.aliases) ? options.aliases : null,
    adapters: options.adapters ?? null,
    gitRunner: options.gitRunner,
    // Git detection and install for work copies (git-setup.mjs): a test hands its own runners, so nothing is installed.
    gitSetup: options.gitSetup,
    workCopies: options.workCopies,
    writerLookMs: options.writerLookMs,
    editorLauncher: options.editorLauncher,
    models: options.models ?? [],
    settingsOwner: options.settingsOwner ?? null,
    additionOwner: options.additionOwner ?? options.settingsOwner ?? options,
    additionPrincipal: options.receiptPrincipals?.get(credential?.token) ?? credential?.token ?? null,
    ledger: options.ledger ?? null,
    sync: options.sync ?? null,
    pulse: options.pulse ?? null,
    credentials: options.credentials ?? null,
    security: options.security ?? null,
    principal: {
      unitId: audience === 'agent' ? credential.unitId : 'root:master',
      audience,
      capabilities: credential?.capabilities,
      stableId: credential?.token ?? null,
      viewerId: credential?.viewerId ?? null,
      sessionId: credential?.sessionId ?? null,
    },
  };
}

function noteActivity(domain, resourceId, kind = 'blueprint', focus = null) {
  if (!resourceId) return;
  const at = new Date(domain.now()).toISOString();
  const unitId = domain.principal?.unitId ?? 'root:master';
  const data = { resourceId, kind, unitId, at, focus };
  domain.bus?.emit({ name: 'editor.activity', resourceId, unitId, data });
  if (domain.watch) recordActivity(domain.watch, { unitId, resourceId, at, focus });
}

async function editorRoute(route, domain, params, query, body) {
  const id = params.resourceId;
  if (route.template === '/void/replace') return { status: 200, body: await replaceTextMatches(domain, body) };
  if (route.template === '/void/replace/:changeId/undo') return { status: 200, body: await undoTextReplace(domain, params.changeId) };
  if (route.template === '/blueprint/boards/:resourceId/export') return { status: 200, body: await readLegacyExport(domain, id) };
  if (route.template === '/blueprint/boards/import') return { status: 201, body: await importBoard(domain, body) };
  if (route.template === '/library/folders' && route.method === 'GET') return { status: 200, body: await listFolders(domain, query) };
  if (route.template === '/library/folders' && route.method === 'POST') return { status: 201, body: await createFolder(domain, body) };
  if (route.template === '/library/folders/:folderId' && route.method === 'PATCH') return { status: 200, body: await patchFolder(domain, params.folderId, body) };
  if (route.template === '/library/folders/:folderId' && route.method === 'DELETE') return { status: 200, body: await removeFolder(domain, params.folderId, body) };
  if (route.template === '/editors/:resourceId/library') return { status: 200, body: await patchEditorLibrary(domain, id, body) };
  if (route.template === '/editors/:resourceId/duplicate') return { status: 201, body: await duplicateEditor(domain, id, body) };
  if (route.template === '/editors/:resourceId/move') return { status: 200, body: await moveEditor(domain, id, body) };
  if (route.template === '/editors/:resourceId' && route.method === 'DELETE') return { status: 200, body: await removeEditor(domain, id, body) };
  if (route.template === '/blueprint/boards' && route.method === 'GET') return { status: 200, body: await listBoards(domain, { ...query, kind: 'blueprint' }) };
  if (route.template === '/void/texts' && route.method === 'GET') return { status: 200, body: await listBoards(domain, { ...query, kind: 'void' }) };
  if ((route.template === '/blueprint/boards/:resourceId' || route.template === '/void/texts/:resourceId') && route.method === 'GET') return { status: 200, body: await readEditor(domain, id) };
  if (route.template === '/editors/register') {
    const registered = await registerResource(domain, body);
    const status = registered.httpStatus ?? 201;
    const payload = { ...registered };
    delete payload.httpStatus;
    return { status, body: payload };
  }
  if (route.template === '/blueprint/boards' && route.method === 'POST') return { status: 201, body: await createBoard(domain, body) };
  if (route.template === '/void/texts' && route.method === 'POST') return { status: 201, body: await createText(domain, body) };
  if (route.template === '/blueprint/boards/:resourceId' && route.method === 'PUT') return { status: 200, body: await replaceBoard(domain, id, body) };
  if (route.template === '/void/texts/:resourceId' && route.method === 'PUT') {
    const saved = await replaceText(domain, id, body);
    noteActivity(domain, id, 'void');
    return { status: 200, body: saved };
  }
  if (route.template === '/void/texts/:resourceId/ranges') {
    const saved = await replaceRange(domain, id, body);
    noteActivity(domain, id, 'void', { k: body?.k ?? null, lang: body?.lang ?? null, start: body?.start ?? null, end: body?.end ?? null });
    return { status: 200, body: saved };
  }
  if (route.template === '/void/texts/:resourceId/proposals') return { status: 200, body: await listProposals(domain, id, query) };
  if (route.template === '/void/texts/:resourceId/proposals/:proposalId/answer') return { status: 200, body: await answerProposal(domain, id, params.proposalId, body) };
  if (route.template === '/blueprint/boards/:resourceId/nodes') return { status: 201, body: await addNode(domain, id, body) };
  if (route.template === '/blueprint/boards/:resourceId/nodes/:nodeId' && route.method === 'PATCH') return { status: 200, body: await updateNode(domain, id, params.nodeId, body) };
  if (route.template === '/blueprint/boards/:resourceId/nodes/:nodeId' && route.method === 'DELETE') return { status: 200, body: await removeNode(domain, id, params.nodeId, body) };
  if (route.template === '/editors/:resourceId/attachments' && route.method === 'GET') return { status: 200, body: await readAttachments(domain, id) };
  if (route.template === '/editors/:resourceId/history') return { status: 200, body: await listHistory(domain, id, query) };
  if (route.template === '/editors/:resourceId/history/:historyId/restore') return { status: 200, body: await restoreHistory(domain, id, params.historyId, body) };
  if (route.template === '/editors/:resourceId/conflict') return { status: 200, body: await resolveConflict(domain, id, body) };
  if (route.template === '/editors/:resourceId/attachments' && route.method === 'PUT') return { status: 200, body: await writeAttachments(domain, id, body) };
  if (route.template === '/editors/:resourceId/comments' && route.method === 'GET') return { status: 200, body: await listComments(domain, id, query) };
  if (route.template === '/editors/:resourceId/comments' && route.method === 'POST') {
    const saved = await createComment(domain, id, body);
    noteActivity(domain, id, route.template.startsWith('/void/') ? 'void' : 'blueprint');
    return { status: 201, body: saved };
  }
  if (route.template === '/editors/:resourceId/comments/:threadId/replies') {
    const saved = await replyComment(domain, id, params.threadId, body);
    noteActivity(domain, id, 'blueprint');
    return { status: 200, body: saved };
  }
  if (route.template === '/editors/:resourceId/comments/:threadId') return { status: 200, body: await setCommentStatus(domain, id, params.threadId, body) };
  if (route.template === '/editors/:resourceId/assets') return { status: 201, body: await createAsset(domain, id, body) };
  if (route.template === '/editors/:resourceId/assets/:assetId') {
    const asset = await readAsset(domain, id, params.assetId);
    return { status: 200, raw: asset.bytes, type: asset.type, etag: asset.revision };
  }
  throw new CoreError(404, 'not_found', 'The route does not exist.');
}

async function watchRoute(route, domain, params, body, credential) {
  if (!domain.watch) throw new CoreError(503, 'service_unavailable', 'That capability is not available yet.');
  if (route.method === 'DELETE') {
    const stopped = stopWatch(domain.watch, params.watchId, credential.viewerId);
    if (!stopped) throw new CoreError(404, 'not_found', 'The watch does not exist.');
    return { status: 204, body: null };
  }
  let attached = true;
  if (body?.resourceId) {
    const editor = await readEditor(domain, body.resourceId).catch(error => { if (durableFileFailure(error)) throw error; return null; });
    attached = Boolean(editor && (editor.attached ?? []).includes(body.unitId));
  }
  const chatMember = body?.chatId ? await chatContains(domain, body.chatId, body.unitId) : true;
  const opened = await startWatch(domain.watch, {
    viewerId: credential.viewerId,
    token: credential.token,
    unitId: body?.unitId,
    resourceId: body?.resourceId ?? null,
    chatId: body?.chatId ?? null,
    attached,
    chatMember,
  });
  return { status: 200, body: opened };
}

// When each computer's record first appeared in this M1ND: the folder its service beat lives in.
async function joinedDates(domain, ids) {
  const origin = domain.paths?.origin, joined = {};
  if (!origin) return joined;
  for (const id of ids) {
    try { const info = await lstat(path.join(origin, 'machines', id)); joined[id] = new Date(info.birthtimeMs || info.mtimeMs).toISOString(); } catch { /* not known here */ }
  }
  return joined;
}

// Devices (B21e): the list, the pairing window of Add a phone, a phone's answer, names, and putting a device out.
async function devicesRoute(route, { domain, params, body, options, homeState }) {
  const self = domain.paths.machine;
  if (route.collection === 'list') {
    const view = await readProjection(domain);
    let relan = null;
    if (options.relanControl) { try { relan = await options.relanControl({ action: 'status' }); } catch { relan = null; } }
    const machines = markPutOut(view.machines ?? [], relan);
    const ids = [...new Set([...machines.map(item => item.id), ...(relan?.members ?? []).map(item => item.machine)])].filter(id => id !== self);
    const listed = devicesView({ self, machines, relan, phones: phoneRecords(homeState), sessions: view.sessions ?? [], labels: await readDeviceLabels(domain),
      joined: await joinedDates(domain, ids), now: domain.now() });
    return { ...listed, pairing: pairingView(homeState), requests: phoneRequests(homeState), network: relan ? { paired: relan.paired === true, hosting: relan.hosting === true } : null };
  }
  if (route.collection === 'pairing') {
    if (typeof body?.open !== 'boolean') throw new CoreError(422, 'invalid_body', 'Adding a phone opens or closes.');
    if (!body.open) return closePairing(homeState);
    // Add a phone uses the home access of this computer, opened here when it is not open yet; phones already in keep their access.
    if (!homeStatus(homeState).enabled) await openHome(homeState, {});
    return openPairing(homeState);
  }
  if (route.collection === 'answer') {
    const requests = phoneRequests(homeState), asked = requests.find(item => item.id === params.requestId);
    const result = await answerPhone(homeState, { id: params.requestId, decision: body?.decision, binding: body?.binding });
    if (asked) await recordQuietly(domain, answerRecord({ kind: 'phone', ask: asked, decision: body.decision }));
    return result;
  }
  if (route.collection === 'rename') return renameDevice(domain, decodeId(params.deviceId), body ?? {});
  return putOutDevice({ home: homeState, self, relan: options.relanControl ?? null }, decodeId(params.deviceId));
}

async function invoke(route, scope) {
  const { domain, params, query, body, credential, viewers, options, homeState } = scope;
  validateQuery(route, query);
  if (route.handler === 'ask') {
    if (route.collection === 'list') {
      const view = await readProjection(domain);
      let enrollments = [], network = null, entry = null;
      // A machine that asks to join this network waits on the person as an ask in the Overseer's conversation. How this computer
      // entered its network comes with it, so the first open can offer to join a M1ND found nearby (B21e, B15).
      if (options.relanControl && credential.audience === 'desktop') {
        try {
          const status = await options.relanControl({ action: 'status' }); enrollments = status?.enrollments ?? []; network = hostAway(options, status, domain.now());
          entry = { paired: status?.paired === true, machine: status?.machine ?? null, entry: status?.entry ?? null, join: status?.join ?? null };
        } catch { enrollments = []; }
      }
      const phones = credential.audience === 'desktop' ? phoneAsks(phoneRequests(homeState)) : [];
      const queued = queueAsks([...(view.waiting ?? []), ...joinAsks(enrollments), ...phones]);
      const recent = (await loadAskItems(domain)).filter(item => item.state !== 'pending').slice(-50);
      const only = item => typeof query.unitId !== 'string' || item.unitId === query.unitId;
      return { status: 200, body: { ...queued, items: queued.items.filter(only), recent: recent.filter(only), ...(network ? { network } : {}), ...(entry ? { entry } : {}) } };
    }
    if (route.collection === 'records') return { status: 200, body: await readAskRecords(domain, query) };
    if (route.collection === 'read') return { status: 200, body: await readAskStatus(domain, params.askId, { offset: query.offset === undefined ? 0 : Number(query.offset), limit: query.limit === undefined ? 500 : Number(query.limit) }) };
    const calls = { answer: () => answerAsk(domain, params.askId, body), stop: () => stopAsk(domain, params.askId), retry: () => retryAsk(domain, params.askId) };
    return { status: 200, body: await calls[route.collection]() };
  }
  if (route.handler === 'appBridge') return { status: 200, body: await callAppBridge(domain, body) };
  if (route.handler === 'appActivity') return { status: 200, body: updateAppActivity(domain, body) };
  if (route.handler === 'relayPlus') {
    if (!options.relayPlusControl) throw new CoreError(503, 'relay_plus_unavailable', 'Relay+ is unavailable.');
    try { return { status: 200, body: await options.relayPlusControl(body) }; }
    finally { if (body) { delete body.password; delete body.phrase; delete body.vaultPassword; } }
  }
  if (route.handler === 'devices') return { status: 200, body: await devicesRoute(route, { domain, params, body, options, homeState }) };
  if (route.handler === 'relan') {
    if (!options.relanControl) throw new CoreError(503, 'relan_unavailable', 'This service is not configured for ReLAN.');
    // A join request is an ask in the Overseer's conversation; its answer writes the record like every other ask.
    const joining = ['approve', 'decline'].includes(body?.action) ? (await options.relanControl({ action: 'status' }).catch(() => null))?.enrollments?.find(entry => entry.id === body.id) : null;
    const result = await options.relanControl(body);
    if (joining) await recordQuietly(domain, answerRecord({ kind: 'join', ask: joining, decision: body.action }));
    return { status: 200, body: result };
  }
  if (route.handler === 'plan') {
    const calls = { list: () => listPlans(domain, numbers(query)), read: () => readPlan(domain, params.planId), create: () => createPlan(domain, body),
      edit: () => editPlan(domain, params.planId, body), start: () => startPlan(domain, params.planId, body) };
    const result = await calls[route.collection]();
    if (route.collection === 'start') await recordQuietly(domain, answerRecord({ kind: 'plan', ask: await readPlan(domain, params.planId).catch(() => ({ id: params.planId, title: '' })), decision: 'run' }));
    return { status: route.collection === 'create' ? 201 : route.collection === 'start' ? 202 : 200, body: result };
  }
  if (route.handler === 'run') return { status: route.collection === 'control' ? 202 : 200, body: await (route.collection === 'read'
    ? readRun(domain, params.runId) : route.collection === 'log' ? readRunLog(domain, params.runId, numbers(query)) : controlRun(domain, params.runId, body)) };
  // The folded process of each turn of an owned session (B21b): effort, time, thinking, tools run and files changed.
  if (route.handler === 'sessionTurns') {
    const paging = { ...numbers(query), limit: Math.min(Number(query.limit ?? 50), 100) };
    // A plan's session reports its work as plan steps; it has no folded turns of its own.
    const plan = await import('./runs.mjs').then(module => module.planBindingForSession(domain, params.sessionId)).catch(error => { if (durableFileFailure(error)) throw error; return null; });
    const none = { status: 200, body: { items: [], total: 0, nextCursor: null, truncated: false } };
    if (plan) return none;
    let page;
    try { page = await readSessionActivity(domain, params.sessionId, 'turns', paging); }
    catch (error) {
      if (!['session_not_found', 'context_unavailable'].includes(error?.code)) throw error;
      await readSessionWork(domain, params.sessionId, { limit: 1 }).catch(() => { throw error; });
      return none;
    }
    return { status: 200, body: { ...page, items: page.items.map(item => ({ id: item.id, sequence: item.sequence, at: item.at, ...item.turn })) } };
  }
  if (route.handler === 'check') {
    if (route.collection === 'protocols') return { status: 200, body: { protocols: protocolIndex(await readProtocols(domain)) } };
    const calls = { list: () => readChecks(domain, query), start: () => startCheck(domain, decodeId(params.unitId), body ?? {}), run: () => runChecked(domain, params.checkId, body),
      decline: () => declineOffer(domain, params.checkId), stop: () => stopCheck(domain, params.checkId), rerun: () => rerunProtocol(domain, params.checkId, body), seen: () => markSeen(domain, params.checkId) };
    return { status: route.collection === 'start' ? 201 : 200, body: await calls[route.collection]() };
  }
  if (route.handler === 'callOffWaiting') return { status: 200, body: await callOffWriterWait(domain, decodeId(params.unitId)) };
  if (route.handler === 'workCopies') {
    if (route.collection === 'git') return { status: 200, body: await detectGit(domain) };
    if (route.collection === 'stopWaiting') return { status: 200, body: await stopWriterWait(domain, decodeId(params.unitId)) };
    return { status: 200, body: await readCopiesOf(domain, typeof query.unitId === 'string' ? query.unitId : '') };
  }
  if (route.handler === 'planWork') {
    const transcript = route.template.endsWith('/transcript');
    const page = { ...numbers(query), limit: Math.min(Number(query.limit ?? 50), 100) };
    let body;
    try { body = await (transcript ? readSessionTranscript(domain, params.sessionId, page) : readSessionWork(domain, params.sessionId, page)); }
    catch (error) { if (error.code !== 'session_not_found') throw error; body = await readSessionActivity(domain, params.sessionId, transcript ? 'transcript' : 'work', page); }
    if (transcript) body.items = body.items.map(row => ({ ...row, text: canonicalJson(sanitizeSessionTranscript(JSON.parse(row.text))) }));
    return { status: 200, body };
  }
  if (route.handler === 'cluster') {
    const calls = { list: () => listClusters(domain, numbers(query)), read: () => readCluster(domain, params.clusterId, query),
      create: () => createCluster(domain, body), patch: () => patchCluster(domain, params.clusterId, body),
      remove: () => removeCluster(domain, params.clusterId, body), link: () => createClusterLink(domain, body),
      unlink: () => removeClusterLink(domain, params.clusterId, body), answer: () => answerDiscoveryOffer(domain, params.offerId, body),
      git: () => readClusterGit(domain, params.clusterId, query), changes: () => readClusterChanges(domain, params.clusterId, numbers(query)),
      editor: () => openClusterEditor(domain, params.clusterId, body) };
    const result = await calls[route.collection]();
    if (route.collection === 'answer') await recordQuietly(domain, answerRecord({ kind: 'offer', ask: { shape: 'pick', title: 'Repositories found on this device', machine: domain.paths.machine },
      decision: body?.confirmed === true ? 'add' : 'dismiss', text: Array.isArray(body?.repositoryIds) && body.confirmed === true ? String(body.repositoryIds.length) : null }));
    return { status: ['create', 'link'].includes(route.collection) ? 201 : route.collection === 'editor' ? 202 : 200, body: result };
  }
  if (route.handler === 'addition') {
    if (route.collection === 'list') return { status: 200, body: await readAdditions(domain, query.machine ?? domain.paths.machine) };
    const operations = { upload: openAdditionUpload, inspect: inspectAddition, chunk: writeAdditionChunk, read: readAdditionPreview,
      cancel: cancelAdditionPreview, cancelUpload: cancelAdditionUpload, retry: retryAdditionPreview, apply: applyAdditions, remove: removeAddition };
    const operation = operations[route.collection];
    const id = params.previewId ?? params.uploadId ?? params.additionId;
    const result = id ? await operation(domain, id, body ?? {}) : await operation(domain, body);
    return { status: ['cancel', 'cancelUpload'].includes(route.collection) ? 204 : route.collection === 'upload' ? 201
      : route.collection === 'apply' ? 201 : ['inspect', 'retry'].includes(route.collection) ? 202 : 200, body: result ?? null };
  }
  if (route.handler === 'editor') return editorRoute(route, domain, params, query, body, credential);
  if (route.handler === 'watch') return watchRoute(route, domain, params, body, credential);
  if (route.handler === 'unavailable') {
    const injected = options.handlers?.[route.template];
    if (!injected) throw new CoreError(503, 'service_unavailable', 'That capability is not available yet.');
    return injected({ domain, params, query, body, credential });
  }
  if (route.template === '/approvals' && route.method === 'GET') return { status: 200, body: await listApprovals(domain, query) };
  if (route.template === '/approvals/:approvalId' && route.method === 'GET') return { status: 200, body: await readApproval(domain, params.approvalId) };
  if (route.template === '/approvals/:approvalId/answers/:answerId') return { status: 200, body: await readAnswerResult(domain, params.approvalId, params.answerId) };
  if (route.template === '/units/:unitId/approval-grants') return { status: 200, body: await listGrants(domain, params.unitId, query) };
  if (route.template === '/grant-revocations/:requestId') return { status: 200, body: await readRevocation(domain, params.requestId) };
  if (route.template === '/session-requests/:requestId') return { status: 200, body: projectSessionRequest(await readStartRequest(domain, params.requestId)) };
  if (route.handler === 'view') {
    const view = await readProjection(domain, numbers(query));
    // A computer put out of the network answers no more: its sessions show away on this one at once.
    if (options.relanControl && view?.machines) {
      const relan = await options.relanControl({ action: 'status' }).catch(() => null);
      if (relan?.out?.length) return { status: 200, body: { ...view, machines: markPutOut(view.machines, relan) } };
    }
    return { status: 200, body: view };
  }
  if (route.handler === 'canvas') {
    const collection = route.collection, id = params.cardId ?? params.canvasGroupId ?? params.connectionId;
    if (route.method === 'GET') {
      const canvas = await readCanvas(domain);
      if (collection === 'read') return { status: 200, body: canvas };
      if (!id) {
        const items = canvas[collection].filter(record => !query.q || String(record.title ?? record.resourceId ?? `${record.kind} ${record.from} ${record.to}`).toLowerCase().includes(query.q.toLowerCase()));
        return { status: 200, body: paginate(items, { ...numbers(query), filters: { q: query.q ?? '' }, snapshot: hashText(canonicalJson(items)) }) };
      }
      const record = canvas[collection].find(record => record.id === id);
      if (!record) throw new CoreError(404, 'canvas_not_found', 'The canvas record does not exist.');
      return { status: 200, body: record };
    }
    if (collection === 'connections') return { status: route.method === 'POST' ? 201 : 200,
      body: await (route.method === 'POST' ? createCanvasConnection(domain, body) : removeCanvasConnection(domain, id, body)) };
    if (route.method === 'POST') return { status: 201, body: await (collection === 'cards' ? createCanvasCard : createCanvasGroup)(domain, body) };
    if (route.method === 'PATCH') return { status: 200, body: await (collection === 'cards' ? patchCanvasCard : patchCanvasGroup)(domain, id, body) };
    return { status: 200, body: await removeCanvasRecord(domain, collection, id, body) };
  }
  if (route.handler === 'listGroups') return { status: 200, body: await listGroups(domain, numbers(query)) };
  if (route.handler === 'createGroup') return { status: 201, body: await createGroup(domain, body) };
  if (route.handler === 'patchGroup') return { status: 200, body: await patchGroup(domain, params.groupId, body) };
  if (route.handler === 'deleteGroup') return { status: 200, body: await deleteGroup(domain, params.groupId, body) };
  if (route.handler === 'deleteUnit') return { status: 200, body: await deleteUnit(domain, params.unitId, body) };
  if (route.handler === 'restoreGroup') return { status: 200, body: await restoreGroup(domain, params.groupId, body) };
  if (route.handler === 'removeGroup') return { status: 200, body: await removeGroup(domain, params.groupId, body) };
  if (route.handler === 'undoChange') return { status: 200, body: await undoChange(domain, params.changeId) };
  if (route.handler === 'listParts') return { status: 200, body: await listParts(domain, params.chatId) };
  if (route.handler === 'startOver') return { status: 201, body: await startOver(domain, params.chatId, body) };
  if (route.handler === 'restorePart') return { status: 200, body: await restorePart(domain, params.chatId, params.partId, body) };
  if (route.template === '/sync' && route.method === 'GET') return { status: 200, body: await readSync(domain) };
  if (route.handler === 'collection') {
    const next = numbers(query);
    if (params.chatId) next.chatId = params.chatId;
    if (route.template.startsWith('/mailboxes/:unitId')) next.mailboxId = params.unitId;
    const page = await readCollection(domain, route.collection, next);
    // Reverse the mailbox response after pagination to preserve existing cursors.
    if (next.mailboxId) page.items.reverse();
    return { status: 200, body: page };
  }
  if (route.handler === 'detail') {
    const detailId = route.template.endsWith('/:messageId') ? params.messageId : (params.taskId ?? params.approvalId ?? params.requestId ?? params.chatId ?? params.unitId ?? params.messageId);
    const scope = {};
    if (params.chatId) scope.chatId = params.chatId;
    if (route.template.startsWith('/mailboxes/:unitId')) scope.mailboxId = params.unitId;
    return { status: 200, body: await readDetail(domain, route.collection, detailId, scope) };
  }
  if (route.handler === 'layout') return { status: 200, body: await readDetail(domain, 'layout') };
  if (route.handler === 'machineSettings') return { status: 200, body: await readMachineSettings(domain, query.machine ?? domain.paths.machine, route.collection) };
  if (route.handler === 'accounts') return { status: 200, body: route.collection === 'read' ? await readAccountsPanel(domain) : await changeAccounts(domain, route.collection, body) };
  if (route.handler === 'keys') {
    if (route.collection === 'read') return { status: 200, body: await readKeysPanel(domain) };
    return { status: route.collection === 'add' || route.collection === 'import' ? 201 : 200, body: await changeKeys(domain, route.collection, body, params.keyId ?? null) };
  }
  if (route.handler === 'local') return { status: 200, body: route.collection === 'read' ? await readLocalPanel(domain) : route.collection === 'install' ? await installLocal(domain, params.program, body) : await changeLocal(domain, params.program, body) };
  if (route.handler === 'localModels') return { status: 200, body: route.collection === 'list' ? await readLocalModels(domain, query) : await changeLocalModel(domain, route.collection, body, params) };
  if (route.handler === 'contentSettings') return { status: 200, body: await readContent(domain) };
  if (route.handler === 'writeContent') return { status: 200, body: await writeContent(domain, body) };
  if (route.handler === 'settingsMutation') return mutateMachineSettings(domain, route.collection, body, params.client ?? params.permissionId ?? params.projectId ?? null);
  if (route.handler === 'settings') {
    const detail = await readMachineSettings(domain, query.machine ?? domain.paths.machine);
    if (credential?.audience === 'phone') {
      const shared = safeSettings(detail, credential);
      return { status: 200, body: { ...shared, looks: detail.looks ?? [], selectedMachine: detail.selectedMachine, readOnly: true, reportedAt: detail.reportedAt, service: detail.service, home: homeStatus(homeState) } };
    }
    return { status: 200, body: { ...detail, home: homeStatus(homeState) } };
  }
  if (route.handler === 'setUnitAlias') {
    const changed = await setUnitAlias(domain, params.unitId, body);
    return { status: 200, body: changed.unit };
  }
  if (route.handler === 'removeUnit') return { status: 200, body: await removeUnit(domain, params.unitId, body) };
  if (route.handler === 'createClusterAgent' || route.handler === 'createOverseer') {
    const input = route.handler === 'createClusterAgent' ? { ...body, clusterId: params.clusterId }
      : { ...body, unit: 'overseer', role: 'overseer', scope: { kind: 'root' } };
    const created = await createUnit(domain, input);
    return { status: 201, body: created.unit };
  }
  if (route.handler === 'setUnitRunsIn') return { status: 200, body: (await setUnitRunsIn(domain, params.unitId, body)).unit };
  if (route.handler === 'setUnitFolders') return { status: 200, body: (await setUnitFolders(domain, params.unitId, body)).unit };
  if (route.handler === 'restoreUnit') { const done = await restoreUnit(domain, params.unitId, body); return { status: 200, body: { ...done.unit, restored: done.restored } }; }
  if (route.handler === 'createUnit') {
    const created = await createUnit(domain, body);
    return { status: 201, body: created.unit };
  }
  if (route.handler === 'roleTemplates') return { status: 200, body: await listRoleTemplates(domain) };
  if (route.handler === 'createConversation') return { status: 201, body: await createConversation(domain, body) };
  if (route.handler === 'connectLead') {
    const connected = await connectLead(domain, params.unitId, body);
    return { status: 200, body: connected.unit };
  }
  if (route.handler === 'enqueueStart') {
    await resolveUnitCluster(domain, params.unitId);
    const queued = await enqueueStart(domain, { ...body, unitId: params.unitId, stateRevision: body.stateRevision ?? body.expectedRevision, queueOnly: true });
    if (queued.request.targetMachine === domain.paths.machine) consumeStart(domain, queued.request.id).then((outcome) => {
      domain.bus?.emit({ name: 'session.request.changed', unitId: queued.request.unitId, data: projectSessionRequest(outcome) });
    }).catch(async () => {
      const outcome = await readStartRequest(domain, queued.request.id, { readOnly: true }).catch(error => { if (durableFileFailure(error)) throw error; return null; });
      if (outcome) domain.bus?.emit({ name: 'session.request.changed', unitId: queued.request.unitId, data: projectSessionRequest(outcome) });
    });
    return { status: 202, body: projectSessionRequest(queued) };
  }
  if (route.handler === 'stopSession') {
    // The person's Stop on a waiting agent's session also calls its wait off (4-03h), first, so the end of the session cannot let it go on.
    // From the desktop and from the phone alike (Executor, G2 follow-up).
    if (body?.confirmed === true && ['desktop', 'phone'].includes(domain.principal?.audience)) await callOffWaitOfSession(domain, params.sessionId);
    const stopped = await stopSession(domain, params.sessionId, body ?? {});
    return { status: 202, body: { sessionId: stopped.sessionId, state: 'stopping' } };
  }
  if (route.handler === 'stopSessionStep') return { status: 200, body: await stopSessionStep(domain, params.sessionId) };
  if (route.handler === 'keepWaiting') return { status: 200, body: await keepWaiting(domain, params.sessionId) };
  if (route.handler === 'readStopAll') return { status: 200, body: await readStopAll(domain) };
  if (route.handler === 'stopAll') return { status: 200, body: await stopAllSessions(domain, body ?? {}) };
  if (route.handler === 'resumeAll') return { status: 200, body: await resumeAllSessions(domain, body ?? {}) };
  if (route.handler === 'limitWait') return { status: 200, body: await waitForReset(domain, params.unitId, body ?? {}) };
  if (route.handler === 'cancelLimitWait') return { status: 200, body: await cancelLimitWait(domain, params.unitId) };
  if (route.handler === 'readContext') return { status: 200, body: await readContext(domain, params.sessionId) };
  if (route.handler === 'sessionCheckout') return { status: 200, body: await readSessionCheckout(domain, params.sessionId) };
  if (route.handler === 'renewContext') {
    const renew = { compact: compactContext, clear: clearContext, dismiss: dismissContext }[body.action];
    return { status: 202, body: await renew(domain, params.sessionId, body) };
  }
  if (route.handler === 'cancelStart') {
    const canceled = await cancelStart(domain, params.requestId);
    return { status: canceled.status, body: { requestId: canceled.requestId, state: canceled.state } };
  }
  if (route.handler === 'patchLayout') {
    await patchLayout(domain, body);
    return { status: 200, body: await readDetail(domain, 'layout') };
  }
  if (route.handler === 'createChat') {
    const batch = viewBatch(domain);
    for (const id of body?.members ?? []) {
      if ((await batch.detail('units', id)).removed) throw new CoreError(422, 'invalid_members', 'An archived unit cannot join an active chat.');
    }
    const created = await createChat(domain, body);
    return { status: created.status === 200 ? 200 : 201, body: created.chat };
  }
  if (route.handler === 'postChat') {
    const sent = await postChat(domain, params.chatId, body);
    return { status: 201, body: { message: sent.message, notifications: sent.notifications.map(({ unitId, state }) => ({ unitId, state })) } };
  }
  if (route.handler === 'readChat') return { status: 200, body: await readChat(domain, params.chatId, body ?? {}) };
  // A room (B21d): its leader, its members and its rounds; the leader passing the word on a message.
  if (route.handler === 'readRoom') return { status: 200, body: await import('./rooms.mjs').then(module => module.readRoom(domain, params.chatId)) };
  if (route.handler === 'passWord') return { status: 200, body: await import('./rooms.mjs').then(module => module.passWord(domain, params.chatId, params.messageId, body)) };
  if (route.handler === 'postChatAsset') return { status: 201, body: await postChatAsset(domain, params.chatId, body) };
  if (route.handler === 'mintWidgetFrame') return { status: 200, body: await mintWidgetFrame(domain, params.chatId, params.assetId) };
  if (route.handler === 'widgetPackage') {
    const exported = await exportWidgetPackage(domain, params.chatId, params.assetId);
    return { status: 200, raw: exported.bytes, type: 'application/zip', headers: { 'content-disposition': `attachment; filename="${exported.name}"` } };
  }
  if (route.handler === 'listWidgetGrants') return { status: 200, body: await listWidgetGrants(domain) };
  if (route.handler === 'putWidgetGrant') return { status: 200, body: await putWidgetGrant(domain, params.hash, body) };
  if (route.handler === 'deleteWidgetGrant') return { status: 200, body: await deleteWidgetGrant(domain, params.hash) };
  if (route.handler === 'chatAsset') {
    const asset = await readChatAsset(domain, params.chatId, params.assetId);
    return { status: 200, raw: asset.bytes, type: asset.type, etag: asset.revision };
  }
  if (route.handler === 'patchChat') {
    const chat = await readDetail(domain, 'chats', params.chatId);
    if (chat.archived && chat.kind === 'direct' && body.listed === true) throw new CoreError(409, 'chat_changed', 'Restore the archived unit with Undo.');
    const patched = await patchChat(domain, params.chatId, body);
    return { status: 200, body: patched.chat };
  }
  if (route.handler === 'postMailbox') {
    const sent = await postMailbox(domain, params.unitId, body);
    return { status: 201, body: sent.message };
  }
  if (route.handler === 'readMailbox') return { status: 200, body: await readMailbox(domain, params.unitId, body ?? {}) };
  if (route.handler === 'requestApproval') {
    const result = await requestApproval(domain, body);
    return { status: result.status ?? 202, body: result };
  }
  if (route.handler === 'answerApproval') {
    const answered = await answerApproval(domain, params.approvalId, body);
    if (answered.approval) await recordQuietly(domain, answerRecord({ kind: 'approval', ask: answered.approval, decision: body.decision }));
    return { status: answered.status === 202 ? 202 : 200, body: { approval: answered.approval, answerId: answered.answerId ?? null } };
  }
  if (route.handler === 'restoreGrant') return { status: 200, body: await restoreGrant(domain, params.unitId, params.grantId, body ?? {}) };
  if (route.handler === 'revokeGrant') {
    const revoked = await revokeGrant(domain, params.unitId, params.grantId, body ?? {});
    const { status, ...payload } = revoked;
    return { status: status === 202 ? 202 : 200, body: payload };
  }
  if (route.handler === 'changeStatus') {
    const operation = credential.audience === 'phone' ? (body.status === 'done' ? 'task.accept' : 'task.send-back') : 'task.status';
    void operation;
    const before = ['done', 'open'].includes(body?.status) ? await loadTask(domain, params.taskId).catch(error => { if (durableFileFailure(error)) throw error; return null; }) : null;
    const changed = await changeStatus(domain, params.taskId, body);
    if (before?.status === 'review') await recordQuietly(domain, answerRecord({ kind: 'review', ask: { ...before, machine: domain.paths.machine }, decision: body.status, text: body.note ?? null }));
    return { status: 200, body: { task: changed.task, changeId: changed.changeId } };
  }
  if (route.handler === 'undoStatus') {
    const undone = await undoStatus(domain, params.taskId, body);
    return { status: 200, body: { task: undone.task, changeId: undone.changeId, undoOf: undone.undoOf } };
  }
  if (route.handler === 'patchSettings') {
    await patchSettings(domain, body);
    return { status: 200, body: await readDetail(domain, 'settings') };
  }
  if (route.handler === 'importLook') {
    const outcome = await importLook(domain, body);
    return { status: outcome.replaced ? 200 : 201, body: await readMachineSettings(domain) };
  }
  if (route.handler === 'removeLook') {
    const outcome = await removeImportedLook(domain, params.lookId, body ?? {});
    const detail = await readMachineSettings(domain);
    return { status: 200, body: { ...detail, fellBack: outcome.fellBack, removed: outcome.name } };
  }
  if (route.handler === 'readViewer') return { status: 200, body: viewerRecord(viewers.get(credential.viewerId), credential.viewerId) };
  if (route.handler === 'readRecovery') {
    const bridge = options.recoveryHosts?.get(credential.viewerId);
    return { status: 200, body: bridge ? { origin: bridge.origin, token: bridge.token } : { available: false } };
  }
  if (route.handler === 'patchViewer') {
    const current = viewers.get(credential.viewerId) ?? {};
    if (!body || Object.keys(body).length === 0) throw new CoreError(422, 'invalid_body', 'The viewer patch needs a field.');
    const next = { ...current };
    if (Object.hasOwn(body, 'look')) {
      if (body.look !== null && !(await lookKnown(domain, body.look))) throw new CoreError(422, 'invalid_body', 'The look is not supported.');
      next.look = body.look;
    }
    if (Object.hasOwn(body, 'language')) {
      if (body.language !== null && body.language !== 'en' && body.language !== 'es') throw new CoreError(422, 'invalid_body', 'The language is not supported.');
      next.language = body.language;
    }
    if (Object.hasOwn(body, 'dirty')) {
      if (typeof body.dirty !== 'boolean') throw new CoreError(422, 'invalid_body', 'dirty must be a boolean.');
      next.dirty = body.dirty;
    }
    viewers.set(credential.viewerId, next);
    const record = viewerRecord(next, credential.viewerId);
    scope.bus.emit({ name: 'viewer.changed', viewerId: credential.viewerId, data: record });
    return { status: 200, body: record };
  }
  throw new CoreError(503, 'service_unavailable', 'That capability is not available yet.');
}

function validateQuery(route, query) {
  rejectUnknownQuery(route, query);
}

function numbers(query) {
  const next = { ...query };
  if (next.limit !== undefined) next.limit = Number(next.limit);
  return next;
}

function safeSettings(detail, credential) {
  if (credential?.audience !== 'phone') return detail;
  const settings = detail.settings ?? {};
  return { settings: { look: settings.look ?? null, language: settings.language ?? null }, revision: detail.revision };
}

async function rememberHome(memory, credential, req, relative, body, requestId, run) {
  const key = headerOne(req, 'idempotency-key');
  if (!isUuid(key)) throw new CoreError(400, 'idempotency_required', 'Idempotency-Key must be a UUID.');
  const bodyHash = hashText(canonicalJson(body));
  const prior = memory.get(`${credential.token}:${key}`);
  if (prior && (prior.path !== relative || prior.bodyHash !== bodyHash)) throw new CoreError(409, 'idempotency_conflict', 'This idempotency key was already used with a different request.');
  if (prior) return { ...prior.outcome, replayed: true };
  const outcome = await run();
  memory.set(`${credential.token}:${key}`, { path: relative, bodyHash, outcome });
  void requestId;
  return outcome;
}

async function mutate(options, credential, req, relative, body, requestId, eventCursor, run, domain) {
  const key = headerOne(req, 'idempotency-key');
  if (!isUuid(key)) throw new CoreError(400, 'idempotency_required', 'Idempotency-Key must be a UUID.');
  // Delete for good leaves nothing that names what it deleted, the receipt of the call included: it keeps the route with the id
  // hashed and two words of the answer.
  const forever = /^\/(units|groups)\/([^/]+)\/permanent$/.exec(relative);
  const outcome = await withReceipt(options.store, {
    principal: options.receiptPrincipals?.get(credential.token) ?? credential.token,
    key,
    method: req.method,
    path: forever ? `/${forever[1]}/${hashText(forever[2]).slice(0, 32)}/permanent` : relative,
    ...(forever ? { responseFields: ['deleted', 'undoable'] } : {}),
    body,
    requestId,
    eventCursor,
    ...(relative === '/app-bridge/call' ? { responseFields: APP_WRITE_RESPONSE_FIELDS.get(body.method) } : {}),
  }, async (receipt) => {
    if (domain) domain.receipt = receipt;
    try {
      const outcome = await run();
      await writeReceipt(options.store, {
        ...receipt,
        status: outcome.status ?? 200,
        sync: outcome.sync ?? 'local',
        response: outcome.body ?? null,
      });
      return outcome;
    } finally {
      if (domain) domain.receipt = null;
    }
  });
  if (relative.startsWith('/additions/previews') && outcome.replayed && outcome.body?.id) {
    return { ...outcome, body: await readAdditionPreview(domain, outcome.body.id) };
  }
  return outcome;
}

async function runAuth(route, scope) {
  if (route.handler === 'authLocal') {
    const presentation = await localPresentation(scope.body, scope.options);
    const viewerId = randomUUID();
    const issued = scope.credentials.issue({
      audience: 'desktop',
      unitId: 'root:master',
      viewerId,
      expiresAt: null,
      embedded: presentation.embedded,
      hostOrigin: presentation.hostOrigin,
      look: presentation.look,
      language: presentation.language,
    });
    scope.viewers.set(viewerId, { presentation: null, dirty: false, ...presentation });
    const origin = scope.options.bootstrap?.record?.origin ?? `http://127.0.0.1:${scope.listener.port}`;
    return {
      status: 201,
      body: {
        token: issued.token,
        viewerId,
        origin,
        url: `${origin}/gui/${viewerId}/#session=${issued.token}`,
        capabilities: issued.capabilities,
        expiresAt: null,
      },
    };
  }
  if (route.handler === 'authPhone') {
    if (scope.listener.kind !== 'lan') throw new CoreError(403, 'forbidden', 'A phone asks to connect only on the home network.');
    const input = scope.body ?? {}, peer = scope.peer ?? 'unknown';
    if (input.action === 'ask') return { status: 201, body: { ...askPhone(scope.homeState, { userAgent: scope.userAgent, peer }), host: scope.options.paths?.machine ?? null } };
    if (input.action === 'poll') return { status: 200, body: pollPhone(scope.homeState, input, peer) };
    if (input.action === 'cancel') return { status: 200, body: cancelPhone(scope.homeState, input, peer) };
    throw new CoreError(422, 'invalid_body', 'A phone asks, polls or cancels.');
  }
  scope.credentials.revoke(scope.credential.token);
  if (scope.watch) disposeViewer(scope.watch, scope.credential.token);
  scope.bus.closePrincipal(scope.credential.token);
  scope.viewers.delete(scope.credential.viewerId);
  return { status: 204, body: null };
}

function viewerRecord(current, viewerId) {
  return {
    viewerId,
    embedded: current?.embedded === true,
    hostOrigin: current?.hostOrigin ?? null,
    look: current?.look ?? null,
    language: current?.language ?? null,
    dirty: current?.dirty === true,
  };
}

async function localPresentation(body, options) {
  const value = body ?? {};
  for (const key of ['embedded', 'hostOrigin', 'look', 'language']) {
    if (!Object.hasOwn(value, key)) throw new CoreError(422, 'invalid_body', 'The local login body is incomplete.');
  }
  const embedded = value.embedded;
  if (typeof embedded !== 'boolean') throw new CoreError(422, 'invalid_body', 'embedded must be a boolean.');
  const hostOrigin = value.hostOrigin;
  if (hostOrigin !== null && typeof hostOrigin !== 'string') throw new CoreError(422, 'invalid_body', 'hostOrigin must be a string or null.');
  if (hostOrigin !== null && !validHostOrigin(hostOrigin)) throw new CoreError(422, 'invalid_host_origin', 'The embedded host origin is not valid.');
  if (embedded === true && !validHostOrigin(hostOrigin)) throw new CoreError(422, 'invalid_host_origin', 'The embedded host origin is not valid.');
  const look = value.look ?? null;
  if (look !== null && !(await lookKnown(options, look))) throw new CoreError(422, 'invalid_body', 'The look is not supported.');
  const language = value.language ?? null;
  if (language !== null && language !== 'en' && language !== 'es') throw new CoreError(422, 'invalid_body', 'The language is not supported.');
  return { embedded, hostOrigin, look, language };
}

function validHostOrigin(value) {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === value;
  } catch {
    return false;
  }
}

function decodeSecret(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== value) return null;
  return bytes;
}

function sameSecret(left, right) {
  const candidate = Buffer.isBuffer(left) && left.length === right.length ? left : Buffer.alloc(right.length);
  return timingSafeEqual(candidate, right) && Buffer.isBuffer(left) && left.length === right.length;
}

async function requireBootstrap(req, options, listener) {
  const state = options.bootstrap;
  if (!state?.valid || !Buffer.isBuffer(state.secretBytes) || state.secretBytes.length !== 32 || !state.file || !state.record) {
    throw new CoreError(503, 'bootstrap_unavailable', 'Local login is not available.');
  }
  let parsed;
  try {
    parsed = JSON.parse(await readFile(state.file, 'utf8'));
  } catch {
    state.valid = false;
    throw new CoreError(503, 'bootstrap_unavailable', 'Local login is not available.');
  }
  const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed).sort().join(',') : '';
  const secret = decodeSecret(parsed?.secret);
  const expectedOrigin = `http://${listener.address}:${listener.port}`;
  const record = state.record;
  const intact = keys === 'format,origin,secret,startedAt'
    && parsed.format === 'hivem1nd-bootstrap-v1' // Compatibility: persisted format and contract identifiers keep existing records and peers readable.
    && parsed.origin === expectedOrigin
    && parsed.origin === record.origin
    && parsed.startedAt === record.startedAt
    && parsed.secret === record.secret
    && secret
    && sameSecret(secret, state.secretBytes);
  if (!intact) {
    state.valid = false;
    throw new CoreError(503, 'bootstrap_unavailable', 'Local login is not available.');
  }
  const header = headerOne(req, 'authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
  const presented = decodeSecret(token);
  if (!token || !sameSecret(presented, state.secretBytes)) throw new CoreError(401, 'invalid_bootstrap', 'The bootstrap secret is not valid.');
}

function listenerOf(server, socket) {
  const bound = typeof server.address === 'function' ? server.address() : null;
  let address = socket?.localAddress || bound?.address || '127.0.0.1';
  if (address.startsWith('::ffff:')) address = address.slice(7);
  if (address === '::1') address = '127.0.0.1';
  const port = socket?.localPort || bound?.port;
  const loopback = address === '127.0.0.1';
  return {
    kind: loopback ? 'loopback' : 'lan',
    address,
    port,
    netmask: loopback ? '255.255.255.255' : interfaceNetmask(address),
  };
}

function interfaceNetmask(address) {
  for (const rows of Object.values(networkInterfaces())) {
    for (const row of rows ?? []) {
      if (row.address === address && row.netmask) return row.netmask;
    }
  }
  return '255.255.255.255';
}

function rawHeaderBytes(req) {
  const raw = req.rawHeaders ?? [];
  let size = 2;
  for (let index = 0; index < raw.length; index += 2) {
    size += Buffer.byteLength(String(raw[index]), 'latin1');
    size += Buffer.byteLength(String(raw[index + 1] ?? ''), 'latin1');
    size += 4;
  }
  return size;
}

function assertSingleAuthority(req) {
  const seen = new Set();
  const raw = req.rawHeaders ?? [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = String(raw[index]).toLowerCase();
    if (name !== 'host' && name !== 'origin' && name !== 'authorization') continue;
    if (seen.has(name)) {
      if (name === 'origin') throw new CoreError(403, 'invalid_origin', 'The request repeats Origin.');
      throw new CoreError(400, 'invalid_host', 'The request repeats an authority header.');
    }
    seen.add(name);
  }
}

function headerOne(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0];
  return value ?? null;
}

function retryAfter(retryAt, now) {
  const seconds = Math.ceil((Date.parse(retryAt) - now) / 1000);
  return String(Math.max(1, seconds));
}

function contentType(name) {
  if (name.endsWith('.woff2')) return 'font/woff2';
  if (name.endsWith('.svg')) return 'image/svg+xml; charset=utf-8';
  if (name.endsWith('.css')) return 'text/css; charset=utf-8';
  if (name.endsWith('.mjs') || name.endsWith('.js')) return 'text/javascript; charset=utf-8';
  return 'text/html; charset=utf-8';
}

function csp(ancestors, recoveryOrigin) {
  return `default-src 'self'; script-src 'self' data:; worker-src 'self'; frame-src blob: 'self'; img-src 'self' blob:; style-src 'self'; connect-src 'self'${recoveryOrigin ? ` ${recoveryOrigin}` : ''}; object-src 'none'; base-uri 'none'; frame-ancestors ${ancestors}`;
}

function decodeStatic(name) {
  if (name.includes('%') || name.includes('..') || name.includes('/') || name.includes('\\')) {
    throw new CoreError(404, 'not_found', 'The asset is not available.');
  }
  return name;
}

function listen(server, host, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });
}
