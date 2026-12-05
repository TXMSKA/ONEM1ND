// The words of the sessions in a conversation (B21b): the setup block, its lists, the summary, the state line, the folded process
// and the brief. English and Spanish side by side, plain and impersonal; Settings is "Ajustes".
import { formatClock } from './i18n.mjs';

export const SESSION_COPY = Object.freeze({
  waitingOn: ['Waiting for {name}', 'Espera a {name}'],
  // Board 4-03b, 4-03c: the start in progress and the reply being written; 11-4: what a restart cut.
  starting: ['Starting {provider}', 'Iniciando {provider}'], startingRow: ['Starting', 'Iniciando'], answeringRow: ['Answering', 'Respondiendo'], analysingRow: ['Analysing', 'Analizando'], findingRow: ['1 finding', '1 hallazgo'], findingsRow: ['{count} findings', '{count} hallazgos'],
  // Board 4-03d, 4-03e, 4-03j: what runs now, and how many steps the turn has taken.
  stepEditing: ['Editing {name}', 'Editando {name}'], stepRunning: ['Running {name}', 'Ejecutando {name}'], stepReading: ['Reading {name}', 'Leyendo {name}'], stepSearching: ['Searching', 'Buscando'],
  stepCount: ['{count} steps', '{count} pasos'],
  cutOff: ['Cut off', 'Interrumpido'], cutOffBy: ['Cut off by the restart during {what}', 'Interrumpido por el reinicio durante {what}'],
  sessionSetup: ['Session {n} setup', 'Configuración de la sesión {n}'],
  setupNoteFirst: ['Who answers in this conversation. Everything here can be changed until the session starts.', 'Quién responde en esta conversación. Todo puede cambiarse hasta que empiece la sesión.'],
  setupNoteNext: ['A new session answers here. The messages above stay in this conversation.', 'Una sesión nueva responde aquí. Los mensajes de arriba quedan en esta conversación.'],
  overseerSetup: ['Overseer setup', 'Configuración del Overseer'],
  overseerNote: ['Who answers as the Overseer. Only the provider, the model and the effort are chosen here.', 'Quién responde como Overseer. Aquí solo se eligen el proveedor, el modelo y el esfuerzo.'],
  overseerNoteLocal: ['Who answers as the Overseer. Only the provider and the model are chosen here.', 'Quién responde como Overseer. Aquí solo se eligen el proveedor y el modelo.'],
  provider: ['Provider', 'Proveedor'], model: ['Model', 'Modelo'], effort: ['Effort', 'Esfuerzo'], preset: ['Preset', 'Preajuste'],
  instructions: ['Instructions', 'Instrucciones'], worksIn: ['Works in', 'Trabaja en'], worksInSummary: ['No repository', 'Ningún repositorio'], worksInNone: ['None', 'Ninguno'],
  fixedForOverseer: ['Fixed for the Overseer', 'Fijas para el Overseer'],
  start: ['Start', 'Iniciar'], startSession: ['Start session {n}', 'Iniciar sesión {n}'], cancel: ['Cancel', 'Cancelar'], was: ['was {value}', 'antes {value}'],
  firstMessage: ['Write the first message...', 'Escribir el primer mensaje...'],
  firstMessageOverseer: ['The first message starts the Overseer', 'El primer mensaje inicia el Overseer'],
  newConversation: ['New conversation', 'Nueva conversación'], notStarted: ['Not started', 'Sin iniciar'],
  sessionNotStarted: ['Session {n} not started', 'Sesión {n} sin iniciar'], noProvider: ['No provider can answer here yet', 'Todavía no hay un proveedor que pueda responder aquí'], noProviderValue: ['None', 'Ninguno'],
  // the provider list
  localFound: ['On this device, {count} models found', 'En este dispositivo, {count} modelos encontrados'],
  localFoundOne: ['On this device, 1 model found', 'En este dispositivo, 1 modelo encontrado'], localNone: ['Nothing found on this device', 'No se encontró nada en este dispositivo'],
  signedIn: ['Signed in', 'Sesión iniciada'], localLine: ['Local', 'Local'], signedInAs: ['Signed in as {name}', 'Sesión iniciada como {name}'],
  notSignedIn: ['Signed out', 'Sin sesión'], cannotAnswer: ['Found here, cannot answer here yet', 'Encontrado aquí, aún no puede responder aquí'],
  signIn: ['Sign in', 'Iniciar sesión'], signingInRow: ['Finish in the window that opened', 'Se termina en la ventana que se abrió'],
  modelsMore: ['{list} and {count} more', '{list} y {count} más'],
  addProvider: ['Add', 'Agregar'], addProviderAction: ['Add provider', 'Agregar proveedor'], 
  // the model list
  searchModels: ['Search models', 'Buscar modelos'], modelCount: ['{count} models', '{count} modelos'], modelCountOne: ['1 model', '1 modelo'],
  latestGroup: ['Latest', 'Recientes'], othersGroup: ['Others', 'Otros'], latestFamily: ['Latest of each family', 'Lo último de cada familia'], otherModels: ['Other models, {count}', 'Otros modelos, {count}'], noMatch: ['Nothing matches', 'No hay coincidencias'],
  // the effort list
  autoSummary: ['Auto, chosen per task', 'Auto, elegido por tarea'], autoTitle: ['Auto', 'Auto'], auto: ['Auto', 'Auto'], 
  manualHeading: ['Manual', 'Manual'], xhighOption: ['Intensive', 'Intensivo'], manualGroup: ['Manual, the same for every task', 'Manual, el mismo para cada tarea'],
  minimal: ['Minimal', 'Mínimo'], 
  low: ['Low', 'Bajo'], 
  medium: ['Medium', 'Medio'], 
  high: ['High', 'Alto'], 
  xhigh: ['Extra high', 'Muy alto'], 
  max: ['Max', 'Máximo'], 
  effortNote: ['With Auto, the agent or the Overseer sets the effort for each task it gives. Each turn shows the effort it ran with.', 'Con Auto, el agente o el Overseer define el esfuerzo de cada tarea que asigna. Cada turno muestra el esfuerzo con que se ejecutó.'],
  autoEffort: ['Auto effort', 'esfuerzo Auto'], manualEffort: ['{level} effort', 'esfuerzo {level}'], autoLevel: ['Auto: {level}', 'Auto: {level}'],
  // the preset and place lists
  searchPresets: ['Search presets', 'Buscar preajustes'], presetCount: ['{count} presets', '{count} preajustes'],
  linkFolder: ['Folder', 'Carpeta'], linkFolderAction: ['Folder', 'Carpeta'], 
  // the summary of a started session
  startedAt: ['Session {n}, started at {time}', 'Sesión {n}, iniciada a las {time}'], startedAtOn: ['Session {n}, started at {time} on {machine}', 'Sesión {n}, iniciada a las {time} en {machine}'], endedAt: ['Session {n}, ended at {time}', 'Sesión {n}, finalizada a las {time}'],
  worksInPlace: ['works in {place}', 'trabaja en {place}'], runsOn: ['runs on {machine}', 'se ejecuta en {machine}'], readOnly: ['Read only. A change starts a new session.', 'Solo lectura. Un cambio inicia una sesión nueva.'],
  changeWho: ['Change', 'Cambiar'], presetDefault: ['The preset\'s own instructions', 'Las instrucciones propias del preajuste'],
  endedStopped: ['Session {n} ended at {time}, stopped by you', 'La sesión {n} terminó a las {time}, detenida manualmente'],
  endedPlain: ['Session {n} ended at {time}', 'La sesión {n} terminó a las {time}'],
  startedFresh: ['New session, without the earlier conversation', 'Sesión nueva, sin la conversación anterior'],
  startedWithoutServers: ['Started without your tool servers', 'Sesión iniciada sin los servidores de herramientas'],
  // the state line
  working: ['Working for {duration}', 'Trabajando desde hace {duration}'], workingOn: ['Working on {machine} for {duration}', 'Trabajando en {machine} desde hace {duration}'], workingNowOn: ['Working on {machine}', 'Trabajando en {machine}'], workingNow: ['Working', 'Trabajando'], workingDetail: ['On the last request', 'En el último pedido'],
  stop: ['Stop', 'Detener'], waitingSince: ['Waiting for you since {time}', 'Espera respuesta desde {time}'], waitingDetail: ['An ask waits in this conversation', 'Una solicitud espera en esta conversación'],
  goToAsk: ['View ask', 'Ver solicitud'], stoppedAt: ['Stopped at {time}', 'Detenida a las {time}'], stopped: ['Stopped', 'Detenida'], stoppedByYou: ['Stopped by you', 'Detenida manualmente'],
  stoppedOther: ['The session ended', 'La sesión terminó'], resume: ['Resume', 'Reanudar'],
  failedAt: ['Failed at {time}', 'Falló a las {time}'], failed: ['Failed', 'Falló'], failedDetail: ['{provider} stopped: the session could not go on.', '{provider} se detuvo: la sesión no pudo continuar.'],
  // why a session failed, with its one action
  causeNotFound: ['{provider} was not found.', 'No se encontró {provider}.'],
  causeOutdated: ['{provider} {version} or newer is needed.', 'Se necesita {provider} {version} o una versión posterior.'],
  causeNetwork: ['No network connection reached {provider}.', 'No hubo conexión de red con {provider}.'],
  causeFolder: ['The folder of this agent is missing.', 'Falta la carpeta de este agente.'],
  causeExited: ['{provider} closed before it finished.', '{provider} se cerró antes de terminar.'],
  quiet: ['No output for {duration}', 'Sin respuesta desde hace {duration}'], quietDetail: ['The turn is still open.', 'El turno sigue abierto.'], keepWaiting: ['Keep waiting', 'Seguir esperando'],
  causeRestarted: ['ONEM1ND closed before {provider} started.', 'ONEM1ND se cerró antes de que {provider} comenzara.'],
  openSettings: ['Open Settings', 'Abrir Ajustes'],
  retry: ['Retry', 'Reintentar'], signedOut: ['Signed out of {provider}', 'Sin sesión en {provider}'], signedOutTitle: ['Signed out', 'Sin sesión'], signedOutDetail: ['{provider} is signed out.', '{provider} sin sesión.'],
  signingIn: ['Signing in to {provider}', 'Iniciando sesión en {provider}'], signingInDetail: ['Finish the sign-in in the window that opened.', 'Se debe terminar el inicio de sesión en la ventana que se abrió.'],
  limitAt: ['Usage limit reached on {provider} at {time}', 'Límite de uso alcanzado en {provider} a las {time}'], limitNow: ['Usage limit reached on {provider}', 'Límite de uso alcanzado en {provider}'],
  limitResets: ['It resets at {time}.', 'Se restablece a las {time}.'], limitUnknown: ['The reset hour is not known.', 'No se conoce la hora de restablecimiento.'],
  waitUntil: ['Wait until {time}', 'Esperar hasta {time}'], wait: ['Wait', 'Esperar'], goOnWith: ['Use {provider}', 'Usar {provider}'],
  waitingReset: ['Waiting until {time}', 'Esperando hasta las {time}'], waitingResetDetail: ['It goes on by itself when the limit resets.', 'Sigue sola cuando se restablece el límite.'],
  // the row and card marks
  limitUntil: ['Usage limit until {time}', 'Límite de uso hasta las {time}'], limitRow: ['Usage limit reached', 'Límite de uso alcanzado'],
  // the folded process
  thoughtFor: ['Thought for {time}', 'Pensó {time}'], ranTools: ['ran {count} tools', 'ejecutó {count} herramientas'], ranTool: ['ran 1 tool', 'ejecutó 1 herramienta'],
  changedFiles: ['changed {count} files', 'cambió {count} archivos'], changedFile: ['changed 1 file', 'cambió 1 archivo'],
  ranToolsFirst: ['Ran {count} tools', 'Ejecutó {count} herramientas'], ranToolFirst: ['Ran 1 tool', 'Ejecutó 1 herramienta'],
  beforeStopped: ['{text} before it stopped', '{text} antes de detenerse'], beforeFailed: ['{text} before it failed', '{text} antes de fallar'],
  thinkingLive: ['Thinking', 'Pensando'], thinking: ['Thinking', 'Razonamiento'], toolsRun: ['Tools run', 'Herramientas ejecutadas'], filesChanged: ['Files changed', 'Archivos cambiados'],
  fullLog: ['Full log', 'Registro completo'], processOf: ['Process of this turn', 'Proceso de este turno'],
  // the brief
  handedBrief: ['{name} handed this brief', '{name} entregó este encargo'], taskTitle: ['Task {number}: {title}', 'Tarea {number}: {title}'],
  showBrief: ['Show all', 'Mostrar todo'], showLess: ['Show less', 'Mostrar menos'],
  // the setup card of the final board (4-01, 4-02): Role, Provider, Model and Effort, Folders
  role: ['Role', 'Rol'], folders: ['Folders', 'Carpetas'], foldersCount: ['{count} folders', '{count} carpetas'], addFolder: ['Add folder', 'Agregar carpeta'],
  mainFolder: ['Main', 'Principal'], removeFolder: ['Remove', 'Quitar'],
  // the header pair, the History menu and the earlier part (4-15)
  history: ['History', 'Historial'], historyNow: ['Now', 'Ahora'], historyUndated: ['Earlier part', 'Parte anterior'], historyThis: ['This conversation', 'Esta conversación'],
  historyCount: ['{count} messages', '{count} mensajes'], historyCountOne: ['1 message', '1 mensaje'],
  historyFailed: ['History could not be read.', 'No se pudo leer el historial.'],
  earlierPart: ['This is an earlier part.', 'Esta es una parte anterior.'], restore: ['Restore', 'Restaurar'], undo: ['Undo', 'Deshacer'],
  startOver: ['Start over', 'Empezar de nuevo'],
  startedOverTitle: ['Started over', 'Empezó de nuevo'], startedOverDetail: ['The earlier part is kept. Open History to read it.', 'La parte anterior se conserva. Se lee en Historial.'],
  restoredTitle: ['Restored', 'Restaurada'], restoredDetail: ['The part that was current is in History.', 'La parte que estaba en uso está en Historial.'],
  partFailed: ['The change was not made. The conversation was read again.', 'No se hizo el cambio. Se volvió a leer la conversación.'],
  sessionRunning: ['The agent is working. Try again when it stops.', 'El agente está trabajando. Se puede reintentar cuando se detenga.'],
  undoFailed: ['Undo is no longer possible: the conversation changed since.', 'Ya no se puede deshacer: la conversación cambió después.'],
  // the chip in the composer and its popover (4-16)
  chipLabel: ['Provider, model and effort', 'Proveedor, modelo y esfuerzo'], chipFailed: ['The change was not made.', 'No se hizo el cambio.'],
  providerChanged: ['Provider changed to {name}', 'Proveedor cambiado a {name}'], modelChanged: ['Model changed to {name}', 'Modelo cambiado a {name}'],
  effortChanged: ['Effort changed to {name}', 'Esfuerzo cambiado a {name}'],
  // the permission card (5-1): Deny, Always, Approve
  always: ['Always', 'Siempre'], effortAutoOption: ['Auto', 'Automático'],
  // the bubble above the message field closes (4-14); Resume then stays in the conversation's More menu (4-14g)
  closeBubble: ['Close', 'Cerrar'],
  // the running composer (4-14b): the field queues, Send is Stop
  queueMessage: ['Queue a message...', 'Encolar un mensaje...'], stopTurn: ['Stop', 'Detener'],
  sessionStopped: ['Session stopped', 'Sesión detenida'],
});

export function sessionText(language, key, values = {}) {
  const pair = SESSION_COPY[key];
  if (!pair) throw new Error(`Unknown session copy key: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{([a-zA-Z]+)\}/g, (_match, name) => String(values[name] ?? `{${name}}`));
}

const LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export const effortName = (language, level) => LEVELS.includes(level) ? sessionText(language, level) : String(level ?? '');

// A duration as the process line says it: 0.3 s, 12 s, 2 min.
export function shortDuration(language, ms) {
  if (!Number.isFinite(ms) || ms < 0) return '';
  const comma = value => language === 'es' ? String(value).replace('.', ',') : String(value);
  if (ms < 1000) return `${comma(Math.max(0.1, Math.round(ms / 100) / 10))} s`;
  if (ms < 60000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60000)} min`;
}

const clock = (language, at) => at ? formatClock(language, at) : '';

// The words of the step that runs: a file edited or read says its name, a command says itself, a search says "Searching", any other tool its own name.
export function stepText(language, step) {
  if (!step) return '';
  const name = String(step.name ?? '').trim();
  const kinds = { edit: 'stepEditing', run: 'stepRunning', read: 'stepReading' };
  if (step.kind === 'search') return sessionText(language, 'stepSearching');
  if (kinds[step.kind]) return name ? sessionText(language, kinds[step.kind], { name }) : sessionText(language, kinds[step.kind], { name: '' }).trim();
  return name;
}

// The sentence a conversation's row and its canvas card show for a lasting state, or null when the row keeps its own preview.
export function liveRowText(live, language, providerName = id => id) {
  if (!live) return null;
  const at = clock(language, live.at);
  if (live.kind === 'working' && live.phase === 'starting') return sessionText(language, 'startingRow');
  if (live.kind === 'working' && live.phase === 'answering' && !live.quiet) return sessionText(language, 'answeringRow');
  // A protocol check on the conversation (9-1b, 9-2a) and the findings it kept (9-2b).
  if (live.kind === 'working' && live.phase === 'analysing') return sessionText(language, 'analysingRow');
  if (live.kind === 'waiting' && live.detail === 'findings' && live.count > 0) return live.count === 1 ? sessionText(language, 'findingRow') : sessionText(language, 'findingsRow', { count: live.count });
  if (live.kind === 'working' && live.phase === 'running' && live.step && !live.quiet) return stepText(language, live.step) || null;
  if (live.kind === 'stopped' && live.cut?.kind === 'command') return sessionText(language, 'cutOff');
  if (live.kind === 'stopped') return at ? sessionText(language, 'stoppedAt', { time: at }) : sessionText(language, 'stopped');
  if (live.kind === 'failed') return at ? sessionText(language, 'failedAt', { time: at }) : sessionText(language, 'failed');
  if (live.kind === 'signedout') return sessionText(language, 'signedOut', { provider: providerName(live.client) });
  if (live.kind === 'limit') return live.resetAt ? sessionText(language, 'limitUntil', { time: clock(language, live.resetAt) }) : sessionText(language, 'limitRow');
  // The agent waits for the one writing in its folder (8-1): its row and its card say for whom.
  if (live.kind === 'waiting-on') return sessionText(language, 'waitingOn', { name: String(live.waitingOn ?? '').split(':').at(-1).replace(/[-_]+/g, ' ').replace(/^./u, letter => letter.toLocaleUpperCase()) });
  return null;
}
