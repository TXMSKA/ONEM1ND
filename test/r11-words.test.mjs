import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { text as installerText } from '../engine/texts.mjs';

// Tom's rule of 2026-11-26: an option or a choice is named in one or two words and carries no support line under it;
// secondary text stays only when it gives a state or a fact the name does not give. A menu entry, a tab and a Settings
// section name are one word. A placeholder ("{time}"), a time and a number are not words; role, agent, project, device,
// provider, model and theme-family names are names. Options are buttons, picker and radio entries, checkboxes, tabs,
// menu entries, Settings sections and link actions; titles, headings, status text, notices and questions are not.
// OPTIONS is the list of .tmp/qa-candidate/r11/options.md as of r11-words (copy table, then key:kind).

const ROOT = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, ROOT), 'utf8').replaceAll('\r\n', '\n');
const STRING = String.raw`(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60(?:[^\x60\\]|\\.)*\x60)`;
const PAIR = new RegExp(String.raw`(?<![\w$])["']?(\w+)["']?\s*:\s*\[\s*(${STRING})\s*,\s*(${STRING})\s*,?\s*\]`, 'g');
const unquote = (value) => value.slice(1, -1).replace(/\\(.)/g, '$1');
const words = (value) => String(value).replace(/\{\w+\}/g, ' ').split(/\s+/).filter((token) => /\p{L}/u.test(token)).length;

const tables = new Map();
function pairs(file) {
  if (!tables.has(file)) {
    const rows = [];
    for (const match of read(file).matchAll(PAIR)) rows.push({ key: match[1], en: unquote(match[2]), es: unquote(match[3]) });
    tables.set(file, rows);
  }
  return tables.get(file);
}
// The Account view keeps its copy as two objects, en and es.
function accountValue(language, key) {
  const block = read('gui/app/settings-account-view.mjs').split(/\n  es: \{/)[language === 'es' ? 1 : 0];
  return block.match(new RegExp(String.raw`(?:^|[\s,{])${key}:\s*'((?:[^'\\]|\\.)*)'`))?.[1] ?? null;
}
function values(file, key, language) {
  if (file === 'engine/texts.mjs') return [installerText(language, key)];
  if (file === 'gui/app/settings-account-view.mjs') return [accountValue(language, key)];
  if (file === 'engine/setup.mjs') {
    const block = read(file).match(new RegExp(String.raw`\n  ${language}: \{([^}]*)\}`))?.[1] ?? '';
    return [block.match(new RegExp(String.raw`\b${key}: '((?:[^'\\]|\\.)*)'`))?.[1] ?? null];
  }
  return pairs(file).filter((row) => row.key === key).map((row) => row[language]);
}

const OPTIONS = {
  'gui/app/add-view.mjs': ['add:button', 'link:link', 'repository:menu', 'cancel:picker', 'back:button', 'continue:button', 'adding:button', 'originOne:button', 'originMany:button', 'remove:menu', 'undo:button', 'retry:link', 'projectOrigin:button', 'checkUpdates:button'],
  'gui/app/ask-card.mjs': ['on:button', 'notNow:button', 'choose:button', 'send:button', 'skip:link', 'stop:menu', 'retry:link', 'approve:button', 'decline:button', 'readAll:button', 'readSome:button', 'folder:checkbox', 'files:checkbox', 'size:checkbox', 'reading:button', 'readingOne:button', 'progress:button', 'close:menu', 'keep:button', 'readNone:button'],
  'gui/app/devices-view.mjs': ['title:button', 'change:checkbox', 'devices:button', 'kindComputer:menu', 'kindPhone:menu', 'host:button', 'online:button', 'offline:button', 'connected:button', 'ended:button', 'hostHere:button', 'rename:menu', 'hostOn:button', 'fromThere:button', 'putOut:button', 'endAccess:menu', 'waiting:button', 'cancel:picker', 'close:menu', 'continueHere:button', 'add:button', 'pairAgain:button', 'askJoin:button', 'startNew:button', 'cancelRequest:button', 'askAgain:button'],
  'gui/app/i18n.mjs': ['map:menu', 'hierarchy:menu', 'chats:menu', 'waiting:button', 'blueprint:button', 'document:menu', 'pen:menu', 'delete:menu', 'folder:checkbox', 'focus:button', 'settings:menu', 'conversations:button', 'newConversation:menu', 'ready:button', 'cardOpen:menu', 'cardMessage:button', 'cardMore:button', 'canvasConversation:menu', 'canvasGroupNoun:menu', 'canvasRepository:menu', 'canvasBoard:menu', 'canvasNewGroup:menu', 'canvasPaste:menu', 'canvasFit:menu', 'canvasGroup:button', 'canvasSelectedOther:button', 'canvasCardActions:menu', 'canvasDisconnect:menu', 'canvasRemove:menu', 'canvasEdit:menu', 'approve:button', 'deny:button', 'accept:button', 'sendBack:button', 'lookSalvia:button', 'lookTerminal:button', 'lookNocturne:button', 'lookNebula:button', 'lookWaves:button', 'lookToxic:button', 'lookKinetic:button', 'cancel:picker', 'close:menu', 'queueClear:button', 'queueOpen:button', 'jobMove:button', 'jobUndo:button', 'menuDeleteSelected:button', 'pickKindClusters:link', 'pickKindAgents:link', 'pickDelete:button', 'retry:link', 'showMore:button', 'pendingMenu:button', 'closeInspector:button', 'connect:menu', 'clearSelection:button', 'rename:menu', 'startSession:menu', 'stopSession:menu', 'role:menu', 'lead:menu', 'model:button', 'keepLocal:button', 'useIncoming:button', 'pin:menu', 'removeFromList:menu', 'reopenChat:menu', 'loadOlder:button', 'send:button', 'unknown:button', 'undo:button', 'attach:button', 'galleryPrevious:button', 'galleryNext:button', 'galleryImage:button', 'widgetMinimize:button', 'widgetRestore:button', 'widgetDetach:button', 'widgetAttach:button', 'widgetClose:button', 'widgetNotNow:button', 'widgetAllow:button', 'widgetMoreSites:button', 'widgetChange:link', 'widgetPermissions:button', 'widgetExport:button', 'widgetDone:button', 'attachChoose:picker', 'attachAdd:picker', 'attachRemove:button', 'attachUploading:link', 'details:tab', 'edit:menu', 'spanish:button', 'person:button', 'finalArchived:button', 'finalMore:menu', 'worksIn:button', 'worktree:button', 'finalReportsTo:button', 'finalSelection:button', 'settingsAgents:link', 'settingsAuto:button', 'settingsOnDemand:button', 'settingsClusterLinks:link', 'settingsCopyPath:menu', 'settingsPathCopied:link', 'settingsUnlink:menu', 'settingsImpersonal:button', 'settingsFormal:button', 'settingsExplanatory:button', 'importTheme:button', 'importingTheme:button', 'askAgain:button', 'alwaysAllowCommand:checkbox', 'approveAlways:checkbox', 'canvasAddRepository:aria', 'canvasAddBoard:aria', 'canvasFitToView:aria', 'highContrast:picker', 'settingsAddAgent:button', 'settingsStartup:checkbox', 'settingsReviewAll:button', 'settingsApplyAll:button', 'settingsScan:button', 'settingsFindIt:button', 'settingsOrderAscending:button', 'settingsOrderDescending:button', 'settingsKeepPreferences:checkbox', 'settingsUpdates:checkbox', 'settingsReloadContent:button', 'accountReview:link', 'widgetTakeBackAll:button', 'widgetShowInFolder:link', 'pickMessageGroup:button', 'pickMove:button', 'connectToLead:button', 'waitingOpenTask:button', 'clearSearch:button', 'cancelStart:button', 'chooseClient:button', 'queueMore:button', 'finalZoomReset:button', 'settingsLoadRules:checkbox', 'settingsStopRules:checkbox', 'settingsRemoveContent:checkbox', 'settingsIncludeContent:checkbox', 'settingsRelayChange:checkbox', 'settingsHooksChange:checkbox', 'settingsGitChange:checkbox', 'moveToFolder:button', 'duplicateBoard:button', 'duplicateText:button', 'importBoard:button', 'openFile:button', 'keepMine:button', 'reloadBoard:button', 'copyJson:button', 'stopWatch:button', 'findReplace:button', 'findReplaceAll:button', 'showMap:button', 'discardDraft:button', 'reapplyDraft:button', 'markRead:button', 'replyOnBoard:button', 'replyOnText:button', 'useSavedAttachments:button', 'createForm:button', 'registerForm:button', 'editPassage:button', 'messageGroup:button', 'messageAll:button'],
  'gui/app/main.mjs': ['retry:link', 'details:tab', 'review:button', 'confirm:menu', 'restart:button', 'chooseFolder:button', 'create:button'],
  'gui/app/notices.mjs': ['retryNow:button', 'hostHere:button', 'close:menu', 'open:menu'],
  'gui/app/phone-view.mjs': ['chats:menu', 'waiting:button', 'waitingPill:button', 'retry:link', 'cancel:picker', 'askAgain:button'],
  'gui/app/room-view.mjs': ['room:tab', 'agents:link', 'more:menu', 'chat:tab', 'work:tab', 'members:tab', 'moreMenu:link', 'theLeader:button', 'theGroup:button', 'working:button', 'ready:button', 'stopped:menu', 'failed:button', 'sendBack:button', 'accept:button', 'done:button', 'doneGroup:button', 'running:button', 'addAgent:button', 'editRun:button', 'stopRun:button'],
  'gui/app/session-copy.mjs': ['provider:button', 'model:button', 'effort:button', 'preset:button', 'instructions:button', 'worksIn:button', 'worksInNone:button', 'start:menu', 'cancel:picker', 'was:button', 'newConversation:menu', 'local:button', 'signIn:button', 'addProvider:button', 'othersGroup:picker', 'otherModels:picker', 'auto:picker', 'searchPresets:button', 'linkFolder:link', 'worksInPlace:button', 'stop:menu', 'stopped:menu', 'resume:button', 'failed:button', 'retry:link', 'wait:button', 'showLess:button', 'addProviderAction:button', 'linkFolderAction:button', 'changeWho:button', 'goToAsk:button', 'goOnWith:button', 'waitUntil:button', 'showBrief:button', 'fullLog:link'],
  'gui/app/start-copy.mjs': ['newConversation:menu', 'blank:menu', 'worksIn:button', 'start:menu', 'newCluster:button', 'linkedTo:button', 'repository:menu', 'folder:checkbox', 'nothing:button', 'noLink:link', 'undo:button', 'more:menu', 'notNow:button', 'import:button', 'menuOverseer:menu', 'external:button', 'local:button', 'later:button', 'create:link', 'cancel:picker', 'menuOpen:menu', 'menuRename:menu', 'menuRemove:menu', 'menuRemoveLink:menu', 'menuDelete:menu', 'menuOpenChat:menu', 'menuConnect:menu', 'menuMove:menu', 'menuNewAgent:menu', 'menuNewAgentMap:menu', 'menuNewCluster:menu', 'menuFit:menu', 'menuNewOverlord:button', 'menuNewExecutor:button', 'menuNewCustom:button', 'menuNeedsCluster:button', 'menuNewReport:menu', 'menuCollapse:menu', 'menuExpand:menu', 'moveTo:button', 'changes:link', 'openEditor:menu', 'cluster:link', 'agents:link', 'path:link', 'notLinked:link', 'executor:button', 'overlord:button', 'accountOfferSkip:button', 'accountOfferAdd:button', 'agent:menu', 'accountDefault:button', 'model:button', 'effort:button', 'mode:button', 'quota:button', 'edit:menu', 'stop:menu', 'retry:link', 'approve:button', 'deny:button', 'compact:button', 'clear:button', 'close:menu', 'chat:tab', 'work:tab', 'details:tab', 'transcript:tab', 'moreMenu:link', 'pending:button', 'busy:button', 'done:button', 'failed:button', 'working:button', 'role:menu', 'overseer:link', 'incubator:link', 'genesis:link', 'master:menu', 'worksInNone:button', 'linkFolder:button', 'createOverseer:aria', 'connectAgent:button', 'detachConfirm:button', 'editorAction:link', 'startPlan:button', 'stopStep:button', 'retryTask:button', 'removeLink:link', 'choosePlanner:picker', 'chooseRunsIn:button', 'fresh:checkbox', 'defaultChoice:checkbox', 'sameAsOverseer:picker'],
  'gui/app/stop-all-view.mjs': ['menuStop:button', 'menuWorking:button', 'menuResume:button', 'menuStopped:button', 'failed:button', 'resumeAll:button', 'resumeOne:button', 'close:menu'],
  'engine/texts.mjs': ['language:picker', 'continue:button', 'install:button', 'back:button', 'cancel:button', 'browse:button', 'retry:button', 'join:button', 'startSetup:button', 'migrateLegacy:checkbox', 'joinMind:checkbox', 'closeLegacy:button', 'desktopShortcut:checkbox', 'openMap:button', 'keep:picker', 'replace:picker', 'replaceLink:picker', 'omitLink:picker', 'omit:picker'],
  'gui/app/settings-account-view.mjs': ['signIn:button', 'signOut:button', 'chPassword:tab', 'chDevice:tab', 'chPhrase:tab', 'tryAgain:button', 'usePhrase:link', 'openAgain:button', 'openData:button', 'forgot:link', 'terms:link', 'privacy:link'],
  'engine/setup.mjs': ['review:button', 'close:button'],
};

// Renamed by r11-words: file, key, English, Spanish.
const RENAMED = [
  ['gui/app/devices-view.mjs', 'add', 'Add device', 'Agregar dispositivo'],
  ['gui/app/devices-view.mjs', 'pairAgain', 'Pair again', 'Emparejar'],
  ['gui/app/devices-view.mjs', 'askJoin', 'Join', 'Unirse'],
  ['gui/app/devices-view.mjs', 'startNew', 'New M1ND', 'Nueva M1ND'],
  ['gui/app/devices-view.mjs', 'cancelRequest', 'Cancel', 'Cancelar'],
  ['gui/app/devices-view.mjs', 'askAgain', 'Retry', 'Reintentar'],
  ['gui/app/phone-view.mjs', 'askAgain', 'Retry', 'Reintentar'],
  ['gui/app/i18n.mjs', 'askAgain', 'Retry', 'Reintentar'],
  ['gui/app/i18n.mjs', 'alwaysAllowCommand', 'Always allow', 'Permitir siempre'],
  ['gui/app/i18n.mjs', 'approveAlways', 'Always allow', 'Permitir siempre'],
  ['gui/app/i18n.mjs', 'highContrast', 'Contrast', 'Contraste'],
  ['gui/app/i18n.mjs', 'settingsAddAgent', 'Add agent', 'Agregar agente'],
  ['gui/app/i18n.mjs', 'settingsStartup', 'Autostart', 'Autoinicio'],
  ['gui/app/i18n.mjs', 'settingsReviewAll', 'Review all', 'Revisar todo'],
  ['gui/app/i18n.mjs', 'settingsApplyAll', 'Apply all', 'Aplicar todo'],
  ['gui/app/i18n.mjs', 'settingsScan', 'Scan again', 'Buscar'],
  ['gui/app/i18n.mjs', 'settingsFindIt', 'Find', 'Buscar'],
  ['gui/app/i18n.mjs', 'settingsOrderAscending', 'A-Z', 'A-Z'],
  ['gui/app/i18n.mjs', 'settingsOrderDescending', 'Z-A', 'Z-A'],
  ['gui/app/i18n.mjs', 'settingsKeepPreferences', 'Keep existing', 'Conservar actuales'],
  ['gui/app/i18n.mjs', 'settingsUpdates', 'Updates', 'Actualizaciones'],
  ['gui/app/i18n.mjs', 'settingsReloadContent', 'Reload', 'Recargar'],
  ['gui/app/i18n.mjs', 'accountReview', 'Review setup', 'Revisar configuración'],
  ['gui/app/i18n.mjs', 'widgetTakeBackAll', 'Revoke all', 'Retirar todo'],
  ['gui/app/i18n.mjs', 'widgetShowInFolder', 'Open folder', 'Abrir carpeta'],
  ['gui/app/i18n.mjs', 'pickMessageGroup', 'Message group', 'Mensaje grupal'],
  ['gui/app/i18n.mjs', 'pickMove', 'Move', 'Mover'],
  ['gui/app/i18n.mjs', 'connectToLead', 'Connect', 'Conectar'],
  ['gui/app/i18n.mjs', 'waitingOpenTask', 'Open task', 'Abrir tarea'],
  ['gui/app/i18n.mjs', 'clearSearch', 'Clear search', 'Borrar búsqueda'],
  ['gui/app/i18n.mjs', 'cancelStart', 'Cancel', 'Cancelar'],
  ['gui/app/i18n.mjs', 'chooseClient', 'Change client', 'Cambiar cliente'],
  ['gui/app/i18n.mjs', 'queueMore', '{count} more', '{count} más'],
  ['gui/app/i18n.mjs', 'finalZoomReset', '100%', '100 %'],
  ['gui/app/i18n.mjs', 'settingsLoadRules', 'Auto rules', 'Reglas automáticas'],
  ['gui/app/i18n.mjs', 'settingsStopRules', 'Manual rules', 'Reglas manuales'],
  ['gui/app/i18n.mjs', 'settingsRemoveContent', 'Remove content', 'Quitar contenido'],
  ['gui/app/i18n.mjs', 'settingsIncludeContent', 'Add content', 'Agregar contenido'],
  ['gui/app/i18n.mjs', 'settingsRelayChange', 'Relay server', 'Servidor Relay'],
  ['gui/app/i18n.mjs', 'settingsHooksChange', 'Hooks', 'Hooks'],
  ['gui/app/i18n.mjs', 'settingsGitChange', 'Git access', 'Acceso Git'],
  ['gui/app/i18n.mjs', 'moveToFolder', 'Move', 'Mover'],
  ['gui/app/i18n.mjs', 'duplicateBoard', 'Duplicate', 'Duplicar'],
  ['gui/app/i18n.mjs', 'duplicateText', 'Duplicate', 'Duplicar'],
  ['gui/app/i18n.mjs', 'importBoard', 'Import', 'Importar'],
  ['gui/app/i18n.mjs', 'openFile', 'Open file', 'Abrir archivo'],
  ['gui/app/i18n.mjs', 'keepMine', 'Keep mine', 'Conservar'],
  ['gui/app/i18n.mjs', 'reloadBoard', 'Reload', 'Recargar'],
  ['gui/app/i18n.mjs', 'copyJson', 'Copy JSON', 'Copiar JSON'],
  ['gui/app/i18n.mjs', 'stopWatch', 'Unfollow', 'No seguir'],
  ['gui/app/i18n.mjs', 'findReplace', 'Replace', 'Reemplazar'],
  ['gui/app/i18n.mjs', 'findReplaceAll', 'Replace all {count}', 'Reemplazar {count}'],
  ['gui/app/session-copy.mjs', 'addProviderAction', 'Add provider', 'Agregar proveedor'],
  ['gui/app/session-copy.mjs', 'linkFolderAction', 'Folder', 'Carpeta'],
  ['gui/app/session-copy.mjs', 'changeWho', 'Change', 'Cambiar'],
  ['gui/app/session-copy.mjs', 'goToAsk', 'View ask', 'Ver solicitud'],
  ['gui/app/session-copy.mjs', 'goOnWith', 'Use {provider}', 'Usar {provider}'],
  ['gui/app/session-copy.mjs', 'waitUntil', 'Wait until {time}', 'Esperar hasta {time}'],
  ['gui/app/session-copy.mjs', 'showBrief', 'Show all', 'Mostrar todo'],
  ['gui/app/session-copy.mjs', 'fullLog', 'Full log', 'Registro completo'],
  ['gui/app/start-copy.mjs', 'linkFolder', 'Folder', 'Carpeta'],
  ['gui/app/start-copy.mjs', 'connectAgent', 'Continue setup', 'Completar'],
  ['gui/app/start-copy.mjs', 'detachConfirm', 'Take out', 'Sacar'],
  ['gui/app/start-copy.mjs', 'editorAction', 'Open editor', 'Abrir editor'],
  ['gui/app/start-copy.mjs', 'startPlan', 'Start plan', 'Iniciar plan'],
  ['gui/app/start-copy.mjs', 'stopStep', 'Stop', 'Detener'],
  ['gui/app/start-copy.mjs', 'retryTask', 'Retry', 'Reintentar'],
  ['gui/app/start-copy.mjs', 'removeLink', 'Remove link', 'Quitar vínculo'],
  ['gui/app/start-copy.mjs', 'choosePlanner', 'Choose', 'Elegir'],
  ['gui/app/start-copy.mjs', 'chooseRunsIn', 'Choose', 'Elegir'],
  ['gui/app/start-copy.mjs', 'fresh', 'Fresh start', 'Desde cero'],
  ['gui/app/start-copy.mjs', 'defaultChoice', 'Make default', 'Predeterminado'],
  ['gui/app/main.mjs', 'restart', 'Restart', 'Reiniciar'],
  ['gui/app/main.mjs', 'chooseFolder', 'Choose folder', 'Elegir carpeta'],
  ['gui/app/main.mjs', 'create', 'Overseer', 'Overseer'],
  ['gui/app/room-view.mjs', 'addAgent', 'Add agent', 'Agregar agente'],
  ['gui/app/room-view.mjs', 'editRun', 'Run', 'Ejecutar'],
  ['gui/app/room-view.mjs', 'stopRun', 'Stop', 'Detener'],
  ['gui/app/ask-card.mjs', 'readNone', 'Read', 'Leer'],
  ['gui/app/add-view.mjs', 'checkUpdates', 'Check updates', 'Comprobar actualizaciones'],
  ['gui/app/i18n.mjs', 'showMap', 'Show map', 'Mostrar mapa'],
  ['gui/app/i18n.mjs', 'discardDraft', 'Discard draft', 'Descartar borrador'],
  ['gui/app/i18n.mjs', 'reapplyDraft', 'Reapply draft', 'Reaplicar borrador'],
  ['gui/app/i18n.mjs', 'markRead', 'Mark read', 'Marcar leído'],
  ['gui/app/i18n.mjs', 'replyOnBoard', 'Reply', 'Responder'],
  ['gui/app/i18n.mjs', 'replyOnText', 'Reply', 'Responder'],
  ['gui/app/i18n.mjs', 'useSavedAttachments', 'Use saved', 'Usar guardados'],
  ['gui/app/i18n.mjs', 'createForm', 'Create resource', 'Crear recurso'],
  ['gui/app/i18n.mjs', 'registerForm', 'Register resource', 'Registrar recurso'],
  ['gui/app/i18n.mjs', 'editPassage', 'Edit passage', 'Editar pasaje'],
  ['gui/app/start-copy.mjs', 'sameAsOverseer', 'As Overseer, {agent}', 'Como Overseer, {agent}'],
  ['gui/app/i18n.mjs', 'messageGroup', 'Message group', 'Mensaje grupal'],
  ['gui/app/i18n.mjs', 'messageAll', 'Message all {count}', 'Mensaje a {count}'],
  ['gui/app/settings-account-view.mjs', 'usePhrase', 'Use phrase', 'Usar frase'],
  ['gui/app/settings-account-view.mjs', 'openAgain', 'Open again', 'Reabrir'],
  ['gui/app/settings-account-view.mjs', 'openData', 'Open data', 'Abrir datos'],
  ['gui/app/settings-account-view.mjs', 'forgot', 'Forgot password?', '¿Contraseña olvidada?'],
  ['gui/app/settings-account-view.mjs', 'terms', 'Terms', 'Términos'],
  ['gui/app/settings-account-view.mjs', 'privacy', 'Privacy', 'Privacidad'],
  ['engine/texts.mjs', 'startSetup', 'Start setup', 'Iniciar instalación'],
  ['engine/texts.mjs', 'migrateLegacy', 'Migrate', 'Migrar'],
  ['engine/texts.mjs', 'joinMind', 'Join', 'Unirse'],
  ['engine/texts.mjs', 'closeLegacy', 'Migrate', 'Migrar'],
  ['engine/texts.mjs', 'desktopShortcut', 'Desktop shortcut', 'Acceso directo'],
  ['engine/texts.mjs', 'openMap', 'Open Map', 'Abrir Mapa'],
  ['engine/texts.mjs', 'keep', 'Keep existing', 'Conservar existente'],
  ['engine/texts.mjs', 'replace', 'Replace', 'Reemplazar'],
  ['engine/texts.mjs', 'replaceLink', 'Remove link', 'Quitar enlace'],
  ['engine/texts.mjs', 'omitLink', 'Skip', 'Omitir'],
  ['engine/texts.mjs', 'omit', 'Skip', 'Omitir'],
  ['engine/setup.mjs', 'review', 'Review', 'Revisar'],
  ['engine/setup.mjs', 'close', 'Migrate', 'Migrar'],
];

// Support lines that no longer exist under an option: their keys are gone from the tables.
const REMOVED = [
  ['gui/app/start-copy.mjs', 'externalHint'],
  ['gui/app/start-copy.mjs', 'localHint'],
  ['gui/app/start-copy.mjs', 'freshHint'],
  ['gui/app/start-copy.mjs', 'fastHint'],
  ['gui/app/start-copy.mjs', 'normalHint'],
  ['gui/app/start-copy.mjs', 'thinkingHint'],
  ['gui/app/start-copy.mjs', 'executorHint'],
  ['gui/app/start-copy.mjs', 'overlordHint'],
  ['gui/app/start-copy.mjs', 'uxDesignerHint'],
  ['gui/app/start-copy.mjs', 'uiDesignerHint'],
  ['gui/app/start-copy.mjs', 'writerHint'],
  ['gui/app/start-copy.mjs', 'gameDesignerHint'],
  ['gui/app/start-copy.mjs', 'securityConsultantHint'],
  ['gui/app/start-copy.mjs', 'qaHint'],
  ['gui/app/start-copy.mjs', 'codeReviewerHint'],
  ['gui/app/start-copy.mjs', 'productManagerHint'],
  ['gui/app/start-copy.mjs', 'helperHint'],
  ['gui/app/start-copy.mjs', 'customRoleHint'],
  ['gui/app/start-copy.mjs', 'blankHint'],
  ['gui/app/session-copy.mjs', 'addProviderHint'],
  ['gui/app/session-copy.mjs', 'linkFolderHint'],
  ['gui/app/session-copy.mjs', 'autoHint'],
  ['gui/app/session-copy.mjs', 'minimalHint'],
  ['gui/app/session-copy.mjs', 'lowHint'],
  ['gui/app/session-copy.mjs', 'mediumHint'],
  ['gui/app/session-copy.mjs', 'highHint'],
  ['gui/app/session-copy.mjs', 'xhighHint'],
  ['gui/app/session-copy.mjs', 'maxHint'],
  ['gui/app/ask-card.mjs', 'cBothNote'],
  ['gui/app/ask-card.mjs', 'cBothFile'],
  ['gui/app/ask-card.mjs', 'cBothDraft'],
  ['gui/app/ask-card.mjs', 'cBothLost'],
  ['gui/app/settings-account-view.mjs', 'signedOutSub'],
];

const entries = Object.entries(OPTIONS).flatMap(([file, list]) => list.map((item) => {
  const [key, kind] = item.split(':');
  return { file, key, kind };
}));

for (const language of ['en', 'es']) {
  test(language + ': every option of the app is named in one or two words', () => {
    const failures = [];
    let checked = 0;
    for (const { file, key, kind } of entries) {
      if (kind === 'aria') continue;
      for (const value of values(file, key, language)) {
        if (value === null || value === undefined) { failures.push(file + ' ' + key + ': missing'); continue; }
        checked += 1;
        if (words(value) > 2) failures.push(file + ' ' + key + ' (' + kind + '): ' + value);
      }
    }
    assert.ok(checked > 300, 'the list is read');
    assert.deepEqual(failures, []);
  });

  test(language + ': a Settings section name is one word', () => {
    const failures = ['settingsAccount', 'settingsDevices', 'settingsAgents', 'settingsAppearance', 'settingsAdvanced']
      .filter((key) => words(values('gui/app/i18n.mjs', key, language)[0]) !== 1);
    assert.deepEqual(failures, []);
  });
}

test('each renamed option reads as agreed, in both languages', () => {
  const failures = [];
  for (const [file, key, en, es] of RENAMED) {
    const english = values(file, key, 'en'), spanish = values(file, key, 'es');
    if (!english.length || english.some((value) => value !== en)) failures.push(file + ' ' + key + ' en: ' + english.join(' / '));
    if (!spanish.length || spanish.some((value) => value !== es)) failures.push(file + ' ' + key + ' es: ' + spanish.join(' / '));
  }
  assert.deepEqual(failures, []);
});

test('the support lines taken from under the options do not come back', () => {
  const back = REMOVED.filter(([file, key]) => (file === 'gui/app/settings-account-view.mjs' ? accountValue('en', key) !== null : values(file, key, 'en').length > 0));
  assert.deepEqual(back, []);
  const sources = ['clusters', 'session-setup', 'conversation-dialog', 'ask-card'].map((name) => read('gui/app/' + name + '.mjs')).join('\n');
  assert.doesNotMatch(sources, /roleHint|effortHint|\$\{kind\}Hint|\$\{value\}Hint|addProviderHint|linkFolderHint|autoHint|freshHint|cBothNote|cBothFile|cBothDraft|cBothLost/);
  assert.doesNotMatch(read('gui/app/session-setup.mjs'), /detail: item\.hint/);
});

test('one action carries one name wherever it is offered', () => {
  const same = [
    ['Retry', 'Reintentar', [['gui/app/devices-view.mjs', 'askAgain'], ['gui/app/phone-view.mjs', 'askAgain'], ['gui/app/i18n.mjs', 'askAgain'], ['gui/app/start-copy.mjs', 'retryTask']]],
    ['Always allow', 'Permitir siempre', [['gui/app/i18n.mjs', 'alwaysAllowCommand'], ['gui/app/i18n.mjs', 'approveAlways']]],
    ['Add agent', 'Agregar agente', [['gui/app/i18n.mjs', 'settingsAddAgent'], ['gui/app/room-view.mjs', 'addAgent']]],
    ['Message group', 'Mensaje grupal', [['gui/app/i18n.mjs', 'pickMessageGroup'], ['gui/app/i18n.mjs', 'messageGroup']]],
    ['Folder', 'Carpeta', [['gui/app/start-copy.mjs', 'linkFolder'], ['gui/app/session-copy.mjs', 'linkFolderAction']]],
    ['Stop', 'Detener', [['gui/app/room-view.mjs', 'stopRun'], ['gui/app/start-copy.mjs', 'stopStep']]],
    ['Cancel', 'Cancelar', [['gui/app/devices-view.mjs', 'cancelRequest'], ['gui/app/i18n.mjs', 'cancelStart']]],
    ['Overseer', 'Overseer', [['gui/app/start-copy.mjs', 'createOverseer'], ['gui/app/main.mjs', 'create']]],
    ['Join', 'Unirse', [['gui/app/devices-view.mjs', 'askJoin'], ['engine/texts.mjs', 'join'], ['engine/texts.mjs', 'joinMind']]],
    ['Migrate', 'Migrar', [['engine/texts.mjs', 'migrateLegacy'], ['engine/texts.mjs', 'closeLegacy']]],
  ];
  const failures = [];
  for (const [en, es, where] of same) {
    for (const [file, key] of where) {
      if (values(file, key, 'en').some((value) => value !== en)) failures.push(file + ' ' + key + ' en');
      if (values(file, key, 'es').some((value) => value !== es)) failures.push(file + ' ' + key + ' es');
    }
  }
  assert.deepEqual(failures, []);
});

test('Host here is one name in the Devices row and the no-host banner', () => {
  assert.deepEqual(['en', 'es'].map((language) => values('gui/app/devices-view.mjs', 'hostHere', language)[0]), ['Host here', 'Alojar aquí']);
});
