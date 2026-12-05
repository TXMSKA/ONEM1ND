// The words of Settings > Agents as the board draws them (frames 2-1 to 2-4, 4-01): Providers, Local, API keys and Local models.
// Each entry is [English, Spanish]. The module reads no other dictionary, so a word changes here only. The function is not called
// `text` on purpose: gui-copy-keys scans the shell for that name and checks its keys against i18n.mjs only.
//   Board words: .work/board/frames/dev-r2.mjs:8-19 (providers), :37-43 (keys), :62 (local), :82-92 (models), dev-night.mjs:83-90.
//   Words the board does not draw (an error line, a refused sign-in, an empty model list) are marked "not on the board".
export const AGENTS_COPY = Object.freeze({
  // Providers (2-1a..c) and Local (2-3a..d)
  providers: ['Providers', 'Proveedores'],
  addAccount: ['Add account', 'Agregar cuenta'],
  signedIn: ['Signed in', 'Sesión iniciada'],
  signedOut: ['Signed out', 'Sin sesión'],
  notFound: ['Not found', 'No encontrado'],
  signOut: ['Sign out', 'Cerrar sesión'],
  signIn: ['Sign in', 'Iniciar sesión'],
  find: ['Find', 'Buscar'],
  account: ['Account {name}', 'Cuenta {name}'],
  defaultAccount: ['Default account', 'Cuenta predeterminada'],
  noAccount: ['No account', 'Sin cuenta'],
  local: ['Local', 'Local'],
  on: ['On', 'Encendido'],
  off: ['Off', 'Apagado'],
  turnOn: ['Turn on', 'Encender'],
  turnOff: ['Turn off', 'Apagar'],
  usesOllama: ['Uses Ollama', 'Usa Ollama'],
  // Install from Settings > Local (2-3e..g, Tom 2026-12-03)
  install: ['Install', 'Instalar'],
  downloadingOf: ['Downloading: {done} of {total} MB', 'Descargando: {done} de {total} MB'],
  installingNow: ['Installing', 'Instalando'],
  waitingOllama: ['Waiting for Ollama', 'Esperando a Ollama'],
  downloadFailed: ['Download failed', 'Falló la descarga'],
  installFailed: ['Install failed', 'Falló la instalación'],
  // Not on the board: the size is not known while the server has not said it
  downloadingMb: ['Downloading: {done} MB', 'Descargando: {done} MB'],
  pending: ['Pending', 'Pendiente'],
  revoked: ['Revoked', 'Revocado'],
  // API keys (2-2a..g)
  apiKeys: ['API keys', 'Claves API'],
  addKey: ['Add key', 'Agregar clave'],
  name: ['Name', 'Nombre'],
  key: ['Key', 'Clave'],
  save: ['Save', 'Guardar'],
  fromVault: ['From Vault', 'De Vault'],
  remove: ['Remove', 'Quitar'],
  replace: ['Replace', 'Reemplazar'],
  retry: ['Retry', 'Reintentar'],
  noKey: ['No key', 'Sin clave'],
  notSaved: ['Not saved', 'Sin guardar'],
  keySaved: ['Key saved', 'Clave guardada'],
  rejected: ['Rejected', 'Rechazada'],
  savedHint: ['Saved on this computer, encrypted.', 'Guardada en esta computadora, cifrada.'],
  rejectedHint: ['This key was rejected.', 'Esta clave fue rechazada.'],
  importedHint: ['Imported from Vault.', 'Importada de Vault.'],
  lockedHint: ['Vault is locked. Unlock it in Vault.', 'Vault está bloqueado. Desbloquear en Vault.'],
  missingHint: ['Vault was not found on this computer.', 'No se encontró Vault en esta computadora.'],
  rejectedBanner: ['The {name} key was rejected.', 'La clave {name} fue rechazada.'],
  close: ['Close', 'Cerrar'],
  // Not on the board
  approvalHint: ['Approve the request in Vault.', 'Aprobar la solicitud en Vault.'],
  failedHint: ['This did not work. Try again.', 'No funcionó. Intentar de nuevo.'],
  keyNameTaken: ['A key with this name already exists.', 'Ya existe una clave con este nombre.'],
  keysUnavailable: ['Keys cannot be saved on this computer.', 'No se pueden guardar claves en esta computadora.'],
  // Local, when the installer's record cannot be written (setup's wRecordInvalid, engine/texts.mjs, with the same facts): no install starts.
  recordInvalid: ['The file that keeps the Additionals choices is not valid, or belongs to another device: {file}. Remove that file and try again.',
    'El archivo que guarda las opciones de Additionals no es válido, o es de otro dispositivo: {file}. Quitar ese archivo y volver a intentar.'],
  // Local models (2-4a..c)
  localModels: ['Local models', 'Modelos locales'],
  search: ['Search', 'Buscar'],
  computer: ['This computer: {memory} memory, {graphics} graphics memory. {count}', 'Esta computadora: {memory} de memoria, {graphics} de video. {count}'],
  computerNoGraphics: ['This computer: {memory} memory. {count}', 'Esta computadora: {memory} de memoria. {count}'],
  modelsOne: ['1 model.', '1 modelo.'],
  modelsOther: ['{count} models.', '{count} modelos.'],
  recommended: ['Recommended', 'Recomendado'],
  tooLarge: ['Too large', 'Muy grande'],
  installed: ['Installed', 'Instalado'],
  failed: ['Failed', 'Falló'],
  download: ['Download', 'Descargar'],
  pause: ['Pause', 'Pausar'],
  resume: ['Resume', 'Reanudar'],
  // Not on the board
  noModels: ['No matches.', 'Sin resultados.'],
  addAccountFor: ['Add an account for {client}', 'Agregar una cuenta para {client}'],
});

// One word or sentence of this tab, in the language given. A name that is not in the table throws, as startText does.
export function agentsText(language, key, values = {}) {
  const pair = AGENTS_COPY[key];
  if (!pair) throw new Error(`Unknown Settings > Agents copy key: ${key}`);
  return pair[language === 'es' ? 1 : 0].replace(/\{([a-zA-Z]+)\}/g, (_match, name) => String(values[name] ?? `{${name}}`));
}

// A size as the board writes it: 4.7 GB under ten (one decimal), 14 GB from ten up; Spanish takes the comma. Decimal gigabytes: the
// unit the model catalogue states. The computer's memory is shown in whole binary gigabytes, the way a computer reports its RAM.
export function modelSize(language, bytes) {
  const value = Number(bytes) / 1e9;
  if (!Number.isFinite(value) || value < 0) return '';
  const shown = value < 10 ? value.toFixed(1) : String(Math.round(value));
  return `${language === 'es' ? shown.replace('.', ',') : shown} GB`;
}

export function memorySize(bytes) {
  const value = Number(bytes) / 2 ** 30;
  return Number.isFinite(value) && value > 0 ? `${Math.round(value)} GB` : '';
}

// "This computer: 32 GB memory, 8 GB graphics memory. 20 models." (2-4a..c). A computer with no graphics memory reported leaves that part out.
export function computerLine(language, computer, count) {
  const memory = memorySize(computer?.memoryBytes), graphics = memorySize(computer?.graphicsMemoryBytes);
  const total = agentsText(language, count === 1 ? 'modelsOne' : 'modelsOther', { count });
  if (!memory) return total;
  return agentsText(language, graphics ? 'computer' : 'computerNoGraphics', { memory, graphics, count: total });
}
