const elements = Object.fromEntries(['progress', 'step-form', 'fields', 'preview', 'step-title', 'step-description', 'status-message', 'live-status', 'back-button', 'continue-button', 'mode-dialog', 'mode-dialog-title', 'mode-dialog-copy', 'mode-dialog-close'].map(id => [id, document.getElementById(id)]));
const fragment = new URLSearchParams(location.hash.slice(1));
const tokenFromHash = fragment.get('session');
if (tokenFromHash) sessionStorage.setItem('hivem1nd.session', tokenFromHash); // Compatibility: retain the existing setup session and preload bridge identifiers.
const sessionToken = tokenFromHash ?? sessionStorage.getItem('hivem1nd.session'); // Compatibility: retain the existing setup session and preload bridge identifiers.
history.replaceState({}, '', '/');
let currentStep;
let busy = false;
let viewerOpening = false;
// The installer has two screens before it installs: the folder, then the Additionals. The second is drawn from the first
// step's `additionals`, so Continue and Back between them make no request; the answers go with the Install request.
let stage = 'location';
let choices = null;
let modulesOpen = false;
let conflictFields = [];
// Every button that starts an action shows a spinner while the action runs, so none of them looks stuck.
let busyButton = null;
const painters = new Map();

function el(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}
// The board's spinner: a ring with its top in the working colour, in the 16px place of an icon.
function spinner() { const box = el('span', 'spin-box'); box.append(el('span', 'nx-spin button-spinner')); return box; }
function icon(name, className = 'o-ic') {
  const paths = {
    alert: '<path d="M12 4 2.8 19.5h18.4zM12 10v4M12 17v.01"/>', minus: '<path d="M5 12h14"/>', chev: '<path d="M6 9l6 6 6-6"/>', chevup: '<path d="M6 15l6-6 6 6"/>',
    info: '<path d="M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M12 11v5M12 8v.01"/>',
    folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    graph: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="9" cy="18" r="2.5"/><path d="M8.3 7l7.4.8M7 8.4l1.4 7.2M16.6 10l-5.8 6.3"/>',
    net: '<circle cx="12" cy="4" r="2"/><circle cx="4" cy="19" r="2"/><circle cx="20" cy="19" r="2"/><path d="M12 6v6M4 17v-5h16v5"/>',
    zap: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    check: '<path d="M5 12l4.5 4.5L19 7"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
    back: '<path d="M19 12H5M11 6l-6 6 6 6"/>', power: '<path d="M12 3v8"/><path d="M6.3 7.5a8 8 0 1 0 11.4 0"/>',
    term: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M13 15h4"/>',
    retry: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>',
    spinner: '<circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 10 10"/>',
  };
  const template = document.createElement('template');
  template.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[name] + '</svg>';
  const svg = template.content.firstElementChild;
  svg.setAttribute('class', className);
  return svg;
}
const card = document.getElementById('step-card');
const progressRow = el('div', 'setup-progress');
const stepCount = el('span', 'step-count');
progressRow.append(elements.progress, stepCount);
card.prepend(progressRow);
document.getElementById('language-panel').hidden = true;
const brand = document.querySelector('.brand-lockup');
const mark = document.createElement('template');
mark.innerHTML = '<svg class="brand-mark" viewBox="0 0 56 48" aria-hidden="true"><path class="mark-first" d="M14 2 26 9 26 23 14 30 2 23 2 9Z"/><path class="mark-second" d="M30 18 42 25 42 39 30 46 18 39 18 25Z"/></svg>';
brand.prepend(mark.content.firstElementChild);
function ui() { return currentStep?.ui ?? {}; }
// A message above the step is the board's error card: the alert icon and one bold line.
function setError(message) {
  const box = elements['status-message'];
  box.hidden = !message;
  box.textContent = '';
  if (!message) return;
  const mark = el('span', 'o-av'); mark.append(icon('alert'));
  box.append(mark, el('b', '', message));
}
const fill = (template, values) => Object.entries(values).reduce((result, [name, value]) => result.replaceAll(`{${name}}`, String(value)), template ?? '');
const capital = word => word[0].toUpperCase() + word.slice(1);
// A painter draws the content of a button for a loading or a resting state; the spinner replaces the button's icon.
function paint(button, draw) {
  painters.set(button, draw);
  button.replaceChildren(...draw(false));
}
function setBusy(value, button) {
  busy = value;
  if (!value) busyButton = null;
  else if (button) busyButton = button;
  for (const control of document.querySelectorAll('button, input, select')) control.disabled = value || control.dataset.permanentDisabled === 'true';
  for (const [target, draw] of painters) {
    // The service can already be installing when the page opens, and then Continue shows it too.
    const loading = value && target === busyButton || target === elements['continue-button'] && Boolean(currentStep?.busy);
    target.setAttribute('aria-busy', String(loading));
    target.replaceChildren(...draw(loading));
  }
  elements['step-form'].setAttribute('aria-busy', String(value));
}
async function api(path, { method = 'GET', body } = {}) {
  if (!sessionToken) throw new Error(ui().sessionMissing ?? 'The local session link is incomplete. Open the wizard again from the ONEM1ND command.');
  const response = await fetch('/api/v1/' + path, {
    method, headers: { Authorization: 'Bearer ' + sessionToken, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(payload?.error?.message ?? (ui().requestFailed ?? 'The local wizard request failed (status {status}).').replace('{status}', String(response.status))), { code: payload?.error?.code });
  return payload.data;
}
function renderProgress(step) {
  elements.progress.replaceChildren();
  const total = step.total ?? 4;
  for (let number = 1; number <= total; number += 1) {
    const item = el('li', number === step.number ? 'current' : number < step.number ? 'complete' : '');
    item.append(el('span', 'visually-hidden', ui()['step' + (total === 2 ? number + 1 : number) + 'Title']));
    if (number === step.number) item.setAttribute('aria-current', 'step');
    elements.progress.append(item);
  }
  stepCount.textContent = (total === 2 ? ui().stepOfTwo : ui().stepOfFour).replace('{step}', String(step.number));
}
function offer(title, body, { id, checked = false }) {
  const label = el('label', 'setup-offer');
  const checkbox = el('input');
  checkbox.type = 'checkbox'; checkbox.id = id; checkbox.checked = checked;
  const copy = el('span', 'offer-copy');
  const heading = el('span', 'offer-heading');
  heading.append(el('strong', '', title));
  copy.append(heading);
  if (body) copy.append(el('span', 'offer-body', body));
  label.append(checkbox, copy);
  return label;
}
function collectValues() {
  if (currentStep.id !== 'location') return {};
  if (stage === 'additionals') {
    return { mindPath: currentStep.values.mindPath, ...(choices.shortcut === null ? {} : { desktopShortcut: choices.shortcut }),
      modules: Object.keys(choices.modules).filter(name => choices.modules[name]), lyra: choices.lyra, ollama: choices.ollama || choices.lyra, share: choices.share };
  }
  const values = { mindPath: document.getElementById('mind-path').value.trim() };
  const legacy = document.getElementById('migrate-legacy');
  const join = document.getElementById('join-mind');
  if (legacy) values.migrateLegacy = legacy.checked;
  if (join) values.attach = join.checked;
  Object.assign(values, shortcutValue());
  return values;
}
// The desktop shortcut box exists only where setup makes shortcuts; without it nothing is sent.
function shortcutValue() {
  const shortcut = document.getElementById('desktop-shortcut');
  return shortcut ? { desktopShortcut: shortcut.checked } : {};
}
function showFolderEnd() {
  const input = document.getElementById('mind-path');
  if (input && document.activeElement !== input) input.scrollLeft = input.scrollWidth;
}
window.addEventListener('resize', showFolderEnd);

function renderLocation(step) {
  const field = el('div', 'folder-field');
  const label = el('label', '', ui().folder); label.htmlFor = 'mind-path';
  const path = el('div', 'path-control');
  const box = el('div', step.folderState?.kind === 'invalid' ? 'nx-input bad' : 'nx-input');
  const input = el('input'); input.type = 'text'; input.id = 'mind-path'; input.required = true; input.value = step.values.mindPath;
  const browse = el('button', 'button plain'); browse.type = 'button'; browse.id = 'browse-folder';
  // While the picker is open the button shows the spinner in place of its folder icon and waits.
  paint(browse, loading => [loading ? spinner() : icon('folder'), document.createTextNode(ui().browse)]);
  // The Electron app opens its own dialog; the browser wizard asks its local server to open the system one.
  browse.addEventListener('click', () => browseFolder(input, browse));
  input.addEventListener('change', () => changeFolder(browse));
  box.append(icon('folder'), input); path.append(box, browse); field.append(label, path); elements.fields.append(field);
  requestAnimationFrame(showFolderEnd);
  input.addEventListener('blur', () => requestAnimationFrame(showFolderEnd));
  if (step.folderState) {
    const state = el('div', 'o-state-note'); state.id = 'folder-state'; state.dataset.kind = step.folderState.kind;
    state.setAttribute('role', 'status');
    input.setAttribute('aria-describedby', 'folder-state');
    input.setAttribute('aria-invalid', String(step.blocked === true));
    // The board's card: one bold line, and a second only where the cause needs it. Without one the engine's own two lines show.
    const card = step.folderState.card ?? { title: step.folderState.title, detail: step.folderState.body };
    const image = el('span', 'o-av'); image.append(icon(step.blocked === true ? 'alert' : 'folder'));
    const copy = el('div'); copy.append(el('p', 'o-sn1', card.title)); if (card.detail) copy.append(el('p', 'o-sn2', card.detail));
    state.append(image, copy); elements.fields.append(state);
  }
  if (step.join) elements.fields.append(offer(step.join.title, step.join.body, { id: 'join-mind', checked: step.values.attach }));
  else if (step.legacy) elements.fields.append(offer(step.legacy.title, step.legacy.body, { id: 'migrate-legacy', checked: step.values.migrateLegacy }));
  // With the Additionals screen the shortcut is chosen there; the note shows only where the engine says Relay+ was chosen.
  if (step.shortcut && !step.additionals) {
    if (step.total === 2) {
      const label = el('label', 'o-shortcut');
      const checkbox = el('input'); checkbox.type = 'checkbox'; checkbox.id = 'desktop-shortcut'; checkbox.checked = step.values.desktopShortcut;
      label.append(checkbox, el('span', '', step.shortcut.title)); elements.fields.append(label);
    } else elements.fields.append(offer(step.shortcut.title, '', { id: 'desktop-shortcut', checked: step.values.desktopShortcut }));
  }
  if (step.relayPlusNotice && (!step.additionals || step.relayNote === true)) elements.fields.append(el('p', 'relay-plus-notice', step.relayPlusNotice));
}

// Step 2 of 2. Only the knowledge modules fold: one group row with its checkbox in three states (all, some, none), the count
// chosen and a chevron. Ollama can be chosen alone; Lyra includes it, so with Lyra on Ollama is ticked and locked.
function renderAdditionals(step) {
  const t = ui();
  choices ??= { modules: Object.fromEntries(step.additionals.modules.map(item => [item.id, item.on])), lyra: step.additionals.lyra, ollama: step.additionals.ollama,
    share: step.additionals.share, shortcut: step.additionals.shortcut };
  const refresh = [];
  const checkRow = ({ id, name, line, get, set, locked = () => false, end }) => {
    const row = el('div', 'nx-row'); const hit = el('label', 'nx-hit');
    const input = el('input', 'nx-check'); input.type = 'checkbox'; input.id = id;
    const square = el('span', 'o-box'); square.append(icon('check', 'o-ic ic-check'), icon('minus', 'o-ic ic-minus'));
    const copy = el('span', 'nx-name'); const title = el('b', '', name); copy.append(title);
    const small = line === undefined ? null : el('small', '', ''); if (small) copy.append(small);
    hit.append(input, square, copy); row.append(hit); if (end) row.append(end);
    input.addEventListener('change', () => { set(input.checked); syncAll(); });
    refresh.push(() => {
      input.checked = get(); input.disabled = busy || locked(); input.dataset.permanentDisabled = String(locked());
      row.className = locked() ? 'nx-row is-locked' : 'nx-row';
      if (small) small.textContent = typeof line === 'function' ? line() : line;
    });
    return row;
  };
  const names = Object.keys(choices.modules);
  const kids = names.map(name => checkRow({ id: 'module-' + name, name: t['wModule' + capital(name)] ?? name, line: t['wModule' + capital(name) + 'Line'] ?? '',
    get: () => choices.modules[name], set: value => { choices.modules[name] = value; } }));
  const group = [];
  if (names.length) {
    const head = el('div', 'nx-row nx-head'); const all = el('input', 'nx-check'); all.type = 'checkbox'; all.id = 'modules-all';
    const square = el('span', 'o-box'); square.append(icon('check', 'o-ic ic-check'), icon('minus', 'o-ic ic-minus'));
    const toggle = el('button', 'nx-group'); toggle.type = 'button'; toggle.id = 'modules-toggle';
    const end = el('span', 'nx-end'); const count = el('span'); const chevron = el('span', 'nx-chevron');
    end.append(count, chevron); const name = el('span', 'nx-name'); name.append(el('b', '', t.wKnowledge)); toggle.append(name, end);
    head.append(all, square, toggle);
    const list = el('div', 'nx-kids'); list.id = 'modules-list';
    const chosen = () => names.filter(item => choices.modules[item]).length;
    all.addEventListener('change', () => { const next = chosen() !== names.length; for (const item of names) choices.modules[item] = next; syncAll(); });
    toggle.addEventListener('click', () => { modulesOpen = !modulesOpen; syncAll(); });
    refresh.push(() => {
      const total = chosen(); all.checked = total === names.length; all.indeterminate = total > 0 && total < names.length; all.disabled = busy;
      count.textContent = fill(t.wCount, { count: total, total: names.length });
      chevron.replaceChildren(icon(modulesOpen ? 'chevup' : 'chev')); toggle.setAttribute('aria-expanded', String(modulesOpen));
      list.hidden = !modulesOpen; list.replaceChildren(...(modulesOpen ? kids : []));
    });
    const box = el('div', 'nx-box'); box.append(head, list); group.push(box);
  }
  const ollama = checkRow({ id: 'local-ollama', name: 'Ollama', line: () => choices.lyra ? t.wOllamaIncluded : t.wOllamaLine, get: () => choices.ollama || choices.lyra,
    set: value => { choices.ollama = value; }, locked: () => choices.lyra });
  const lyra = checkRow({ id: 'local-lyra', name: 'Lyra', line: t.wLyraLine, get: () => choices.lyra, set: value => { choices.lyra = value; if (value) choices.ollama = true; } });
  const local = el('div', 'nx-field'); const localBox = el('div', 'nx-box'); localBox.append(ollama, lyra);
  local.append(el('div', 'nx-label', t.wLocalAi), localBox);
  const last = el('div', 'nx-box');
  if (choices.shortcut !== null) last.append(checkRow({ id: 'desktop-shortcut', name: t.wShortcut, get: () => choices.shortcut, set: value => { choices.shortcut = value; } }));
  const tip = el('span', 'nx-info'); tip.id = 'share-hint'; tip.tabIndex = 0; tip.setAttribute('role', 'img'); tip.setAttribute('aria-label', t.wShareHint);
  tip.append(icon('info'), el('span', 'w-tip', t.wShareHint));
  const end = el('span', 'nx-end'); end.append(tip);
  last.append(checkRow({ id: 'share-data', name: t.wShare, get: () => choices.share, set: value => { choices.share = value; }, end }));
  elements.fields.append(...group, local, last);
  const syncAll = () => { for (const item of refresh) item(); };
  syncAll();
}
async function reviewFolder() {
  render(await api('answer', { method: 'POST', body: { values: { mindPath: document.getElementById('mind-path').value.trim(), changeFolder: true, ...shortcutValue() } } }));
}
async function changeFolder(button) {
  if (busy) return;
  setBusy(true, button); setError();
  try { await reviewFolder(); }
  catch (error) { setError(error.message); }
  finally { setBusy(false); }
}
async function browseFolder(input, button) {
  if (busy) return;
  setBusy(true, button); setError();
  try {
    const chosen = typeof window.hivem1nd?.browseFolder === 'function' // Compatibility: retain the existing setup session and preload bridge identifiers.
      ? await window.hivem1nd.browseFolder() // Compatibility: retain the existing setup session and preload bridge identifiers.
      : (await api('browse', { method: 'POST', body: {} })).path;
    if (chosen) { input.value = chosen; await reviewFolder(); }
  } catch (error) {
    // The board's words for a picker that cannot open; any other failure shows its own message.
    setError(error.code === 'browse_unavailable' && ui().wPickerFailed ? ui().wPickerFailed : error.message);
    input.focus();
  } finally { setBusy(false); }
}
function renderLegacyDialog(step) {
  const legacy = step.legacy;
  elements['mode-dialog-title'].textContent = legacy.closeTitle;
  elements['mode-dialog-copy'].textContent = legacy.closeCopy;
  document.getElementById('legacy-sessions')?.remove();
  // The sessions start folded under their count; a long list would otherwise push the action out of view.
  const fold = document.createElement('details'); fold.setAttribute('id', 'legacy-sessions'); fold.className = 'legacy-fold';
  const count = legacy.sessions.length;
  fold.append(el('summary', '', (count === 1 ? ui().legacySessionsOne : ui().legacySessionsOther).replace('{count}', String(count))));
  const list = el('div', 'legacy-sessions'); fold.append(list);
  const clients = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', opencode: 'OpenCode', copilot: 'GitHub Copilot', vscode: 'GitHub Copilot' };
  for (const item of legacy.sessions) {
    const row = el('div', 'legacy-session'); row.append(icon('term'), el('strong', '', item.unit), el('span', '', ui().onMachine.replace('{client}', clients[item.client] ?? item.client).replace('{machine}', item.machine))); list.append(row);
  }
  if (legacy.sessions.some(item => !item.local)) list.append(el('p', 'offline-legacy', legacy.offline));
  elements['mode-dialog-copy'].after(fold);
  elements['mode-dialog-close'].textContent = legacy.action;
  elements['mode-dialog-close'].onclick = () => closeLegacy(true);
  let cancel = document.getElementById('cancel-legacy');
  if (!cancel) { cancel = el('button', 'button ghost'); cancel.id = 'cancel-legacy'; cancel.type = 'button'; elements['mode-dialog-close'].before(cancel); }
  cancel.textContent = ui().cancel; cancel.onclick = () => closeLegacy(false);
  if (!elements['mode-dialog'].open) elements['mode-dialog'].showModal();
}
async function closeLegacy(close) {
  elements['mode-dialog'].close(); setBusy(true, elements['continue-button']);
  try {
    render(await api('answer', { method: 'POST', body: { values: { ...collectValues(), closeLegacy: close } } }));
    if (currentStep.id === 'service') await runInstall();
  } catch (error) { setError(error.message); }
  finally { setBusy(false); }
}
elements['mode-dialog'].addEventListener('cancel', event => { event.preventDefault(); void closeLegacy(false); });
function renderService(step) {
  const t = ui();
  const list = el('ol', 'service-progress nx-box'); list.setAttribute('aria-label', step.title); list.setAttribute('aria-live', 'polite');
  for (const row of step.progress) {
    const item = el('li', 'progress-row ' + row.state); item.dataset.progress = row.id;
    const status = el('span', 'progress-status'); status.setAttribute('aria-label', t['progress' + row.state[0].toUpperCase() + row.state.slice(1)]);
    if (row.state === 'done' || row.state === 'fail') status.append(icon(row.state === 'done' ? 'check' : 'x'));
    if (row.state === 'busy') status.append(el('span', 'nx-spin'));
    item.append(status, el('span', 'progress-copy', row.label), el('span', 'progress-time', row.elapsedSeconds === null ? '' : row.elapsedSeconds + ' s'));
    if (row.sync) {
      // Files done out of the total while the first sync runs; without a known total the bar shows its first fifth, as drawn.
      const sync = el('div', 'progress-sync');
      const bar = el('progress', 'sync-bar'); bar.max = row.sync.total || 1; bar.setAttribute('aria-label', row.sync.detail);
      if (row.sync.total) bar.value = Math.min(row.sync.done, row.sync.total);
      const detail = row.sync.phase === 'publishing' && t.wPublishing
        ? fill(t.wPublishing, { done: row.sync.done.toLocaleString(step.language), total: row.sync.total.toLocaleString(step.language) }) : row.sync.detail;
      sync.append(bar, el('p', 'sync-detail', detail)); item.append(sync);
    }
    list.append(item);
  }
  elements.fields.append(list);
  if (step.failure) {
    // The board's card: the alert icon, the failure in one bold line and what happens next under it.
    const card = step.failure.card ?? { title: step.failure.headline, detail: step.failure.body };
    const notice = el('div', 'setup-failure'); notice.setAttribute('role', 'alert');
    const mark = el('span', 'o-av'); mark.append(icon('alert'));
    const copy = el('div'); copy.append(el('strong', '', card.title), el('p', '', card.detail));
    notice.append(mark, copy); elements.fields.append(notice);
  }
  conflictFields = [];
  for (const [index, conflict] of (step.preview?.conflicts ?? []).entries()) {
    const field = el('fieldset', 'conflict-card'); field.dataset.conflictPath = conflict.path;
    const options = el('div', 'o-opts'); const inputs = [];
    field.append(el('legend', '', conflict.path), el('p', '', conflict.headline ?? conflict.reason), options);
    for (const option of step.fields[index].options) {
      const label = el('label', 'conflict-choice'); const input = el('input'); input.type = 'radio'; input.name = 'conflict-' + index; input.value = option.value;
      const words = conflict.link === true ? undefined : t['w' + capital(option.value)];
      input.checked = conflict.selection === option.value; input.required = true; label.append(input, el('span', '', words ?? option.label)); options.append(label); inputs.push(input);
      input.addEventListener('change', syncConflicts);
    }
    conflictFields.push({ path: conflict.path, inputs });
    elements.fields.append(field);
  }
}
// Continue stays off until every file that already exists has a choice.
function syncConflicts() {
  if (!conflictFields.length) return;
  const open = conflictFields.some(item => !item.inputs.some(input => input.checked));
  elements['continue-button'].dataset.permanentDisabled = String(open);
  elements['continue-button'].disabled = busy || open;
}
function renderOpening(step) {
  const t = ui(); const { done, total, path } = step.opening;
  const box = el('div', 'opening');
  const bar = el('progress', 'sync-bar'); bar.max = total || 1; bar.value = Math.min(done, total || 1);
  box.append(el('span', 'opening-spin'), el('h2', '', t.wDownloading), el('p', '', fill(t.wFilesOf, { done, total })), bar);
  if (path) box.append(el('p', 'opening-path', path));
  elements.fields.append(box);
}
function renderReady(step) {
  const summary = el('div', 'setup-summary');
  for (const row of step.summary) {
    const item = el('div', 'summary-row'); item.dataset.summary = row.id;
    item.append(icon({ mind: 'folder', legacy: 'retry', service: 'power', agents: 'term', projects: 'folder' }[row.id]), el('span', 'summary-label', row.label));
    const value = el('span', 'summary-value' + (row.id === 'mind' ? ' path-value' : ''), row.value);
    if (row.running) value.prepend(el('span', 'status-running'));
    item.append(value); summary.append(item);
  }
  elements.fields.append(summary, el('p', 'setup-note', step.notice));
}
function render(step) {
  const previousId = currentStep?.id;
  currentStep = step;
  const t = ui();
  // The board's screens exist when the engine offers the Additionals (the folder card then carries the board's words too).
  const board = step.id === 'location' && Boolean(step.additionals);
  if (!board) { stage = 'location'; choices = null; modulesOpen = false; }
  const second = board && stage === 'additionals';
  document.documentElement.lang = step.language; document.title = t.documentTitle;
  elements.fields.replaceChildren(); elements.preview.hidden = true;
  let title = step.title, description = step.description;
  if (board) { title = second ? t.wAdditionals : t.wLocationTitle ?? title; description = ''; }
  if (step.total === 2 && step.id === 'ready' && t.wRunning) { title = t.wRunning; description = t.wAddDevice; }
  elements['step-title'].textContent = title; elements['step-description'].textContent = description;
  elements['step-description'].hidden = !description;
  card.dataset.programs = step.programs?.failed ? 'failed' : ''; card.dataset.screen = step.opening ? 'opening' : step.total === 2 && step.id !== 'location' ? 'installing' : second ? 'additionals' : step.id;
  renderProgress(second ? { ...step, number: 2 } : step); elements['back-button'].hidden = !(step.back || step.opening || second || step.programs?.failed);
  painters.clear();
  paint(elements['back-button'], loading => step.programs?.failed ? [...(loading ? [spinner()] : []), document.createTextNode(step.programs.continue)] : [loading ? spinner() : icon('back'), document.createTextNode(step.opening ? t.cancel : t.back)]);
  const action = board ? (second ? t.install : t.continue) ?? step.action : step.preview?.conflicts?.length && !step.failure && t.continue ? t.continue : step.action;
  paint(elements['continue-button'], loading => [...(loading ? [spinner()] : []), document.createTextNode(action)]);
  if (step.id === 'install') {
    const list = el('div', 'setup-bullets'); step.bullets.forEach((copy, index) => {
      const row = el('div', 'setup-bullet'); const image = el('span', 'bullet-icon'); image.append(icon(['graph', 'net', 'zap'][index])); row.append(image, el('span', '', copy)); list.append(row);
    }); elements.fields.append(list);
  }
  if (step.opening) renderOpening(step);
  else if (step.id === 'location') { if (second) renderAdditionals(step); else renderLocation(step); }
  if (step.id === 'service' && !step.opening) renderService(step);
  if (step.id === 'ready' && step.total !== 2) renderReady(step);
  if (step.id === 'ready' && step.total === 2 && !step.opening) renderService(step);
  elements['continue-button'].dataset.permanentDisabled = String(step.blocked === true);
  elements['continue-button'].hidden = Boolean(step.opening) || step.total === 2 && step.id !== 'location' && !step.failure && !(step.preview?.conflicts?.length);
  syncConflicts();
  if (step.legacy?.confirmation) renderLegacyDialog(step);
  elements['step-title'].tabIndex = -1;
  if (previousId !== step.id) elements['step-title'].focus({ preventScroll: true });
  setBusy(busy);
}
async function runInstall(skipPrograms = false) {
  if (currentStep.busy) {
    setBusy(true);
    try {
      while (currentStep.busy) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        render(await api('step'));
      }
      if (currentStep.total === 2) await openApp();
    } finally { setBusy(false); }
    return;
  }
  if (conflictFields.some(item => !item.inputs.some(input => input.checked))) return;
  const conflicts = Object.fromEntries(conflictFields.map(item => [item.path, item.inputs.find(input => input.checked)?.value]));
  setBusy(true, skipPrograms ? elements['back-button'] : elements['continue-button']); setError();
  let pending = true;
  const install = api('install', { method: 'POST', body: { confirm: true, conflicts, ...skipPrograms ? { skipPrograms: true } : {} } }).finally(() => { pending = false; });
  const poll = (async () => { while (pending) { await new Promise(resolve => setTimeout(resolve, 1000)); if (pending) render(await api('step')); } })();
  let failed = null;
  try { await install; }
  catch (error) { failed = error; }
  finally { await poll; setBusy(false); render(await api('step')); }
  // A failed step already explains itself in its own notice; the raw request error is shown only without one.
  if (failed && !currentStep.failure) throw failed;
  if (currentStep.total === 2) await openApp();
}

async function openApp() {
  if (viewerOpening || currentStep.id !== 'ready' || !currentStep.done || currentStep.result?.completed !== true || !currentStep.result.viewerUrl) return;
  viewerOpening = true;
  try {
    const opened = await api('open', { method: 'POST', body: {} });
    if (opened.viewerUrl) location.assign(opened.viewerUrl);
  } catch (error) {
    viewerOpening = false;
    elements['continue-button'].hidden = false;
    // The board says only that the app did not open; the request's own message stays where the page has no such words.
    throw ui().wAppNotOpened ? new Error(ui().wAppNotOpened) : error;
  }
}
// Continue on the folder screen: a path typed but not reviewed yet is reviewed first, then the Additionals show.
async function continueFromLocation() {
  const input = document.getElementById('mind-path');
  if (input && input.value.trim() !== currentStep.values.mindPath) await reviewFolder();
  if (currentStep.blocked || currentStep.id !== 'location') return;
  stage = 'additionals'; render(currentStep);
}
// While the files of the folder are still arriving the engine answers with the Opening screen. The page reads the step each second until
// they are here (the engine then goes on to the install) or until Cancel takes it back to the folder screen.
async function followOpening() {
  while (currentStep.opening) {
    await new Promise(resolve => setTimeout(resolve, 1000));
    render(await api('step'));
  }
  if (currentStep.id === 'service' && !currentStep.failure) await runInstall();
}
elements['step-form'].addEventListener('submit', async event => {
  event.preventDefault(); if (busy || !elements['step-form'].reportValidity()) return;
  setBusy(true, elements['continue-button']); setError();
  try {
    if (currentStep.id === 'ready' && currentStep.total === 2) await openApp();
    else if (currentStep.id === 'ready') { const opened = await api('open', { method: 'POST', body: {} }); if (opened.viewerUrl) location.assign(opened.viewerUrl); }
    else if (currentStep.id === 'service') await runInstall();
    else if (currentStep.id === 'location' && currentStep.additionals && stage === 'location') await continueFromLocation();
    else {
      render(await api('answer', { method: 'POST', body: { values: collectValues() } }));
      if (currentStep.opening) { setBusy(false); await followOpening(); } else if (currentStep.id === 'service') await runInstall();
    }
  } catch (error) { setError(error.message); }
  finally { setBusy(false); }
});
elements['back-button'].addEventListener('click', async () => {
  if (busy) return;
  // After a program could not be installed the left button is Continue: the install goes on to the Map without it.
  if (currentStep.programs?.failed) { setBusy(true, elements['back-button']); setError(); try { await runInstall(true); } catch (error) { setError(error.message); } finally { setBusy(false); } return; }
  if (stage === 'additionals' && !currentStep.opening) { stage = 'location'; setError(); render(currentStep); return; }
  setBusy(true, elements['back-button']); setError();
  try { if (currentStep.opening) stage = 'location'; render(await api('back', { method: 'POST', body: {} })); } catch (error) { setError(error.message); } finally { setBusy(false); }
});
try {
  render(await api('step'));
  if (currentStep.opening) await followOpening();
  else if (currentStep.id === 'service' && !currentStep.failure) await runInstall();
  if (currentStep.total === 2) await openApp();
} catch (error) { setError(error.message); }
