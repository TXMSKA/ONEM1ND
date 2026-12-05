import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { copy, englishWords, labelWords, NAMES } from './visual/inventory.mjs';

// Task 146 pin test. It reads the list the collector wrote from the running app (test/visual/inventory.mjs run) and fails,
// naming each case, when an option breaks Tom's rule of 2026-11-26: an option is named in one or two words, a menu entry,
// a tab and a Settings section in one, and nothing is written under it unless it is a state or a fact.
// The list is the app as drawn: nothing here is copied from the copy tables.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The list of 2026-12-03 (package F2), made again from the current app. The list of 2026-11-27 stays at .tmp/qa-candidate/146/inventory/options-live.json.
const LIST = process.env.QA_INVENTORY_JSON ?? path.join(ROOT, '.tmp/qa-candidate/146/inventory-f2b/options-live.json');
const SUMMARY = path.join(path.dirname(LIST), 'failures.json');

// The kinds the collector assigns: button, picker (radio and listbox entries), checkbox, link are "two words";
// menu (menuitem and the app's own context-menu rows), tab and section (a Settings section) are "one word".
const ONE_WORD = new Set(['menu', 'tab', 'section']);

// A support line under an option is allowed when it states a state or a fact, that is when it holds
//   a number or a time (any digit: "3 pending", "21:34", "100%"),
//   a path (a slash, a backslash, a tilde or a file name with an extension),
//   a name (a product, role, provider or theme name, or an identifier with a hyphen or underscore such as landing-site),
//   a status word (ready, online, offline, connected, pending, working, failed, stopped, done, running, waiting,
//   signed in/out, syncing, active, idle, paused, default, selected, error, unavailable, loading, up to date, read only,
//   and their Spanish forms).
// Anything else is an explanation and is a failure.
// A computer's name is a name too: the app writes it in capitals ("From LAPTOP", "Alojar en DESKTOP"), four letters or more.
// What is not an option at all (an ask's title or question, a task title, a session's summary line, a run chip, fixture data) is
// left out by the collector before this test sees a row: test/visual/inventory.mjs, CONTENT, and the "content" field of a row.
const STATUS = ['ready', 'online', 'offline', 'connected', 'disconnected', 'pending', 'working', 'failed', 'stopped', 'done', 'running', 'waiting', 'syncing', 'active', 'idle', 'paused', 'default', 'selected', 'error', 'unavailable', 'loading', 'complete', 'completed', 'current', 'enabled', 'disabled', 'expired', 'revoked', 'linked', 'updated', 'archived', 'busy', 'locked', 'signed', 'observed',
  'listo', 'lista', 'conectado', 'conectada', 'desconectado', 'pendiente', 'pendientes', 'trabajando', 'falló', 'fallo', 'detenido', 'detenida', 'hecho', 'hecha', 'ejecutando', 'esperando', 'sincronizando', 'activo', 'activa', 'inactivo', 'pausado', 'pausada', 'predeterminado', 'seleccionado', 'seleccionada', 'cargando', 'completo', 'completa', 'actual', 'activado', 'desactivado', 'vinculado', 'actualizado', 'archivado', 'ocupado', 'firmado'];
const STATUS_PHRASE = /(?:^|[\s,.])(?:up to date|signed in|signed out|not syncing|read only|read-only|not available|no disponible|en ejecución|sin conexión|en línea|al día|solo lectura|sesión iniciada|sin sesión)(?:[\s,.]|$)/i;
const NAME_TOKENS = new Set(NAMES.flatMap((name) => name.toLowerCase().split(/\s+/)));
function isStateOrFact(line) {
  const text = String(line);
  if (/\d/.test(text)) return true;
  if (/[\\/~]|\.\w{2,4}\b/.test(text)) return true;
  if ((text.toLowerCase().match(/[\p{L}-]+/gu) ?? []).some((token) => STATUS.includes(token))) return true;
  if (STATUS_PHRASE.test(text)) return true;
  // A switch's own state is one word: "On", "Off".
  if (['on', 'off', 'activado', 'desactivado', 'encendido', 'apagado'].includes(text.trim().toLowerCase())) return true;
  return (text.match(/\p{L}[\p{L}\d_.+-]*/gu) ?? []).some((token) => NAME_TOKENS.has(token.toLowerCase()) || /^[A-Za-z0-9]+[-_][A-Za-z0-9_-]+$/.test(token) || /^[A-Z]{4,}$/.test(token));
}

// Names the approved board draws, each with its frame. The board wins over names-decided and over the word count: a name listed here is
// accepted even with more words than the rule allows, and is never a dropped name. "{n}" is a number.
const BOARD_NAMES = [
  { en: 'Add all {n}', es: 'Agregar los {n}', frame: '3-2a, .work/board/frames/dev-repos.mjs:45 (Tom 2026-12-01)' },
  { en: 'Start over', es: 'Empezar de nuevo', frame: '4-15c, dev-history.mjs:29-31 (Tom 2026-12-02)' },
  { en: 'Take out', es: 'Sacar', frame: '6-05a, dev-r6.mjs:86-90' },
  { en: 'Start session {n}', es: 'Iniciar sesión {n}', frame: '4-15f, dev-history.mjs:43 (Tom 2026-12-02)' },
];
const boardName = (label, language) => BOARD_NAMES.some((item) => item[language].toLowerCase() === String(label).toLowerCase().replace(/\d+/g, '{n}'));

// names-decided.md (seat, 2026-11-27): one name per act. "keep" is the settled name, "drop" the names it removed.
// The list is the expected pairs; a dropped name shown as an option is a failure that names the settled one.
const DECIDED = [
  { n: 1, keep: { en: 'Add account', es: 'Agregar cuenta' }, drop: { en: ['Add a Codex account'], es: ['Agregar una cuenta de Codex'] } },
  { n: 2, keep: { en: 'Find', es: 'Buscar' }, drop: { en: ['Find it', 'Find manually'], es: ['Buscarla', 'Buscar manualmente'] } },
  { n: 3, keep: { en: 'Pending', es: 'Pendientes' }, drop: { en: ['Waiting'], es: ['Esperando'] } },
  { n: 4, keep: { en: 'Overseer', es: 'Overseer' }, drop: { en: ['Create Overseer'], es: ['Crear Overseer'] } },
  // Superseded 2026-12-03 by the approved board: the list's button reads "New conversation" / "Nueva conversación" (Master flow 4.1 a, frame 7-6a,
  // .work/board/frames/dev/7-6a-en.html and 7-6a-es.html, class o-new). The name is kept, nothing is dropped.
  { n: 5, keep: { en: 'New conversation', es: 'Nueva conversación' }, drop: { en: [], es: [] } },
  // Superseded 2026-12-04 by the approved board (4-15f, dev-history.mjs:43): a new session's button reads "Start session N" / "Iniciar sesión N".
  { n: 6, keep: { en: 'Start session {n}', es: 'Iniciar sesión {n}' }, drop: { en: [], es: [] } },
  { n: 7, keep: { en: 'Folder', es: 'Carpeta' }, drop: { en: ['Link folder'], es: ['Vincular carpeta'] } },
  { n: 8, keep: { en: 'Host here', es: 'Alojar aquí' }, drop: { en: [/^Host on \S+$/], es: [/^Alojar en \S+$/] } },
  // Superseded 2026-12-04 by the approved board (3-2a, dev-repos.mjs:45): the offer reads "Add all N" / "Agregar los N". The name is kept, nothing is dropped.
  { n: 9, keep: { en: 'Add all {count}', es: 'Agregar los {count}' }, drop: { en: [], es: [] } },
];

// A menu, picker, tab or settings group is a place where one name must be one entry; a list of data rows is not.
const UNIQUE_IN = new Set(['menu', 'picker', 'tabs']);

// An action id that stands for a kind of control, not for one act: its label is the name of what is picked or confirmed
// (a provider, a model, a group, a form's own confirm), so different labels under it are not two names for one act.
const KIND_ACTIONS = /^(?:action:(?:confirm-form|setup-provider|setup-model|setup-effort|change-runs-in|open-runs-picker|settings-machine|phone-open-ask|transcript-page)|handler:(?:onCanvasGroupSelect|onConfirm))$/;

const load = () => {
  assert.ok(existsSync(LIST), `${LIST} is missing: run "node test/visual/inventory.mjs run" first`);
  return JSON.parse(readFileSync(LIST, 'utf8'));
};
// The kinds of content the collector assigns (test/visual/inventory.mjs, CONTENT); a row with another kind is a collector change nobody listed here.
const CONTENT_KINDS = new Set(['message', 'ask', 'widget', 'board', 'plan', 'item', 'session', 'run']);
const options = (data) => data.options.filter((row) => !row.content);
const where = (row) => row.places.slice(0, 2).map((place) => `${place.scene.replace('redesign-', '')}/${place.capture} [${place.view || 'page'}]`).join('; ') + (row.places.length > 2 ? ` +${row.places.length - 2}` : '');
// Two labels are one name when they fill one template ("Actions for Shop", "Actions for Design") or differ only in a number or a time.
// The name of an act in two-names-one-act: its label without a count or a time ("Add 26" is "Add", "Wait until 11:15" is "Wait").
const actName = (label, language) => canon(label, language).replace(/\s*(?:until|hasta(?: las)?)?\s*{\w+}/g, '').replace(/…|\.{3}$/g, '').trim();
// A label that is a state of an act, not a name for it: the failed state of an act, and the other side of a toggle (what the next press does).
const STATE_LABELS = new Set(['retry', 'try again', 'reintentar', 'show less', 'mostrar menos', 'back', 'volver']);
const canon = (label, language = 'en') => {
  const hit = copy().templates[language].find(({ pattern }) => pattern.test(label));
  return (hit ? hit.value : String(label)).toLowerCase().replace(/\d{1,2}:\d{2}/g, '{time}').replace(/\d+/g, '{n}');
};

// Each failure kind returns its cases, one string each.
export function failures(data) {
  const out = { words: [], 'menu-tab-section-word': [], 'support-line': [], 'two-names-one-act': [], 'dropped-name': [], 'same-name-in-view': [], 'english-on-spanish': [] };
  const rows = options(data);
  for (const row of rows) {
    // An option drawn only as an accessible name (an icon button) is not text on the capture: it is left out of the word count.
    const count = row.sources.some((source) => source !== 'aria') ? labelWords(row.label, row.language) : 0;
    if (!boardName(row.label, row.language) && (ONE_WORD.has(row.kind) ? count > 1 : count > 2)) out[ONE_WORD.has(row.kind) ? 'menu-tab-section-word' : 'words'].push(`${row.language} ${row.kind} "${row.label}" has ${count} words (limit ${ONE_WORD.has(row.kind) ? 1 : 2}): ${where(row)}`);
    for (const line of row.supports) if (!isStateOrFact(line)) out['support-line'].push(`${row.language} ${row.kind} "${row.label}" carries "${line}", which is neither a state nor a fact: ${where(row)}`);
    // A path, a host name or a file name is a fact, not a word.
    const plain = (text) => text.replace(/\S*[\\/.]\S*/g, ' ').replace(/\S+-\S+/g, ' ').replace(/\b[A-Z]{4,}\b/g, ' ');
    // A word the same capture shows as content (an agent, a member, a folder or a task written by the fixture) is that content, not an app word.
    const fixture = new Set(row.fixtureTokens ?? []);
    const english = [...new Set([...englishWords(plain(row.label)), ...row.supports.flatMap((line) => englishWords(plain(line)))])].filter((word) => !fixture.has(word.toLowerCase()));
    if (row.language === 'es' && english.length) out['english-on-spanish'].push(`es ${row.kind} "${row.label}"${row.supports.length ? ` / "${row.supports.join(' / ')}"` : ''} shows English (${english.join(', ')}): ${where(row)}`);
    for (const decided of DECIDED) {
      const dropped = decided.drop[row.language].find((name) => (name instanceof RegExp ? name.test(row.label) : name.toLowerCase() === row.label.toLowerCase()));
      if (dropped) out['dropped-name'].push(`${row.language} "${row.label}" names the act of names-decided ${decided.n}, whose name is "${decided.keep[row.language]}": ${where(row)}`);
    }
  }
  // One act, one name: the same data-action (or the handler a click calls) offered under different labels.
  const acts = new Map();
  for (const row of rows) for (const place of row.places) {
    if (!place.act || KIND_ACTIONS.test(place.act) || place.state === 'busy' || /…$/.test(row.label) || STATE_LABELS.has(String(row.label).toLowerCase())) continue;
    const key = row.language + '\u0001' + place.act;
    const entry = acts.get(key) ?? { act: place.act, language: row.language, names: new Map() };
    const name = actName(row.label, row.language);
    entry.names.set(name, entry.names.get(name) ?? { label: row.label, place });
    acts.set(key, entry);
  }
  for (const { act, language, names } of acts.values()) if (names.size > 1) {
    const list = [...names.values()];
    out['two-names-one-act'].push(`${language} act ${act} is named ${list.map((item) => `"${item.label}"`).join(' and ')}: ${list.map((item) => `${item.place.scene.replace('redesign-', '')}/${item.place.capture}`).join('; ')}`);
  }
  // Two entries with one name in one menu or view, within one capture.
  const seen = new Map();
  for (const row of rows) for (const place of row.places) {
    if (!place.cid || !UNIQUE_IN.has(place.viewKind)) continue;
    const key = [row.language, place.scene, place.capture, place.cid, canon(row.label, row.language)].join('\u0001');
    const entry = seen.get(key) ?? { row, place, count: 0 };
    entry.count += place.n ?? 1;
    seen.set(key, entry);
  }
  for (const { row, place, count } of seen.values()) if (count > 1) out['same-name-in-view'].push(`${row.language} "${row.label}" appears ${count} times in ${place.view}: ${place.scene.replace('redesign-', '')}/${place.capture}`);
  return out;
}

const data = process.env.QA_INVENTORY_SKIP_LOAD ? null : (existsSync(LIST) ? JSON.parse(readFileSync(LIST, 'utf8')) : null);
const found = data ? failures(data) : null;
if (found) writeFileSync(SUMMARY, JSON.stringify(Object.fromEntries(Object.entries(found).map(([kind, cases]) => [kind, { count: cases.length, cases }])), null, 1));

test('the list was read from the running app', () => {
  const list = load();
  assert.ok(list.captures > 100, `only ${list.captures} captures were walked`);
  assert.ok(options(list).length > 200, 'the list holds too few options');
  assert.ok(options(list).some((row) => row.language === 'es') && options(list).some((row) => row.language === 'en'), 'both languages are needed');
  assert.deepEqual([...new Set(list.options.filter((row) => row.content).map((row) => row.content))].filter((kind) => !CONTENT_KINDS.has(kind)), [], 'a content kind the test does not know');
});

test('an option is named in at most two words', () => assert.deepEqual(found?.words ?? [], []));
test('a menu entry, a tab and a Settings section are one word', () => assert.deepEqual(found?.['menu-tab-section-word'] ?? [], []));
test('a support line under an option is a state or a fact', () => assert.deepEqual(found?.['support-line'] ?? [], []));
test('one act carries one name', () => assert.deepEqual(found?.['two-names-one-act'] ?? [], []));
test('the names dropped by names-decided do not appear', () => assert.deepEqual(found?.['dropped-name'] ?? [], []));
test('no two entries in one menu or view share a name', () => assert.deepEqual(found?.['same-name-in-view'] ?? [], []));
test('no English word appears on a Spanish capture outside content', () => assert.deepEqual(found?.['english-on-spanish'] ?? [], []));
