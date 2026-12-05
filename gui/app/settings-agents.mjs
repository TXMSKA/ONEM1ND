// Settings > Agents as the board draws it (package P12): Providers, Local, API keys and Local models (frames 2-1 to 2-4), in that
// order. Providers and Local read what the shell already holds (model.agents, model.accounts); API keys, Local and Local models read
// the routes of the key and local-model package (GET /settings/keys, /settings/local, /settings/local-models), through api.mjs, the
// way history-view.mjs reads its routes. A route that is not there (404) hides its group; the others keep working.
//
// Keys never leave this module in any way the page can show. The value a person types is held here (not in an attribute, a title, a
// log or the shell's field drafts: the key field has no data-keep) until Save answers; then it is cleared. A saved key is drawn
// from `last4` only. A request that carries a key goes out without the operation the api keeps for retries (as settings-account.mjs
// does for a password), so the value is not kept in the api's retry map either.
import { operationId, request } from './api.mjs';
import { element, icon, pathIcon } from './components.mjs';
import { catalogLabel } from './clusters.mjs';
import { openContextMenu } from './hierarchy.mjs';
import { renderToast } from './notices.mjs';
import { lyraGrant } from './start-copy.mjs';
import { agentsText, computerLine, modelSize } from './settings-agents-copy.mjs';

// The board's glyphs (.work/board/frames/dv-kit.mjs:21-56).
const PATHS = {
  plus: 'M12 5v14M5 12h14', key: 'M3 14a4 4 0 1 0 8 0a4 4 0 1 0-8 0M10 11l9-8M16 6l3 3',
  cpu: 'M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4',
  download: 'M12 4v11M7 11l5 5 5-5M5 20h14', pause: 'M8 5v14M16 5v14', play: 'M7 5l12 7-12 7z',
  restore: 'M4 12a8 8 0 1 0 2.5-5.8M4 4v5h5', search: 'M4 11a7 7 0 1 0 14 0a7 7 0 1 0-14 0M20 20l-3.6-3.6',
  close: 'M6 6l12 12M18 6 6 18', alert: 'M12 4 3 19h18zM12 10v4M12 16h.1',
};
const glyph = (document, name, className = 'icon') => pathIcon(document, PATHS[name], className);

// The model list scrolls from the fifteenth row: 660 px of 47 px rows (board 2-4c).
export const MODELS_SCROLL_FROM = 15;
const POLL_MS = 2000, SEARCH_MS = 200;
const DOTS = '•'.repeat(22);

const GONE = error => error && (error.status === 404 || error.code === 'not_found');

// ---- the page: what the routes answered, what was typed, what is running
export function createAgentsPage({ api = null, call = null, changed = () => {}, later = (fn, ms) => setTimeout(fn, ms), clear = id => clearTimeout(id) } = {}) {
  const page = {
    keys: null, local: null, models: null, query: '', drafts: [], errors: {}, busy: new Set(), dismissed: new Set(), focus: null, localView: null, installPolling: null,
    // The key the person just saved or imported: only its card carries the line "Saved on this computer, encrypted." (2-2c, 2-2e). It
    // is forgotten when Settings is left, so the line does not come back when Settings is opened again.
    fresh: null,
    context: { machine: '', language: 'en', local: false }, view: null, started: false, polling: null, searching: null, seq: 0, disposed: false,
  };
  const redraw = () => { if (!page.disposed) changed(); };
  // A key's value goes out without an operation: nothing of it stays in the api's retry map.
  async function send(method, path, body) {
    if (call) return call(method, path, body);
    return (await request(api, method, path, { body, headers: { 'Idempotency-Key': operationId() } })).data;
  }
  async function read(path, query) {
    if (call) return call('GET', path, undefined, query);
    return (await request(api, 'GET', path, { query })).data;
  }
  const machine = () => page.context.machine;

  async function readKeys() {
    try { page.keys = await read('/settings/keys'); delete page.errors.keys; }
    catch (error) { if (GONE(error)) page.keys = null; else page.errors.keys = error?.code ?? 'failed'; }
  }
  async function readLocal() {
    try { page.local = await read('/settings/local'); delete page.errors.local; }
    catch (error) { if (GONE(error)) page.local = null; else page.errors.local = error?.code ?? 'failed'; }
  }
  async function readModels() {
    try { page.models = await read('/settings/local-models', page.query ? { q: page.query } : undefined); delete page.errors.models; }
    catch (error) {
      // 409 ollama_off: there is nothing to list while Ollama is off.
      if (GONE(error) || error?.code === 'ollama_off') page.models = null; else page.errors.models = error?.code ?? 'failed';
    }
  }
  const downloading = () => (page.models?.items ?? []).some(item => item.state === 'downloading');
  function watch() {
    if (page.polling || page.disposed || !downloading()) return;
    page.polling = later(async () => {
      page.polling = null;
      // The list is read again only while the tab is drawn: its last drawing is the sign.
      if (!page.view?.box?.isConnected) return;
      await readModels();
      paintModels(page);
      watch();
    }, POLL_MS);
    page.polling?.unref?.();
  }
  // An install of Lyra or Ollama from Local runs on in the service; its rows are read every two seconds while the Local group is drawn,
  // and drawn again in place (the models' way), then the whole tab once the program is found.
  const installing = () => ['lyra', 'ollama'].some(program => { const phase = page.local?.[program]?.install?.phase; return Boolean(phase) && phase !== 'failed'; });
  function watchInstall() {
    if (page.installPolling || page.disposed || !installing()) return;
    page.installPolling = later(async () => {
      page.installPolling = null;
      if (!page.localView?.list?.isConnected) return;
      await readLocal();
      if (installing()) { paintLocal(page); watchInstall(); return; }
      if (page.local?.ollama?.state === 'on') await readModels(); else page.models = null;
      page.context.reload?.();
      redraw();
    }, POLL_MS);
    page.installPolling?.unref?.();
  }
  // The routes are this computer's own: another computer's Settings never asks them.
  async function refresh() {
    if (!page.context.local) return;
    await Promise.all([readKeys(), readLocal()]);
    if (page.local?.ollama?.state === 'on') await readModels(); else page.models = null;
    redraw();
    watch();
    watchInstall();
  }

  const actions = {
    // Called by every drawing: the page learns the machine and the language, and starts its reads once.
    bind(context) {
      page.context = { ...page.context, ...context };
      if (!page.started && page.context.local) { page.started = true; void refresh(); }
      return page;
    },
    refresh,
    addDraft() {
      const draft = { id: `new-${++page.seq}`, name: '', value: '', replace: null };
      page.drafts.push(draft);
      page.focus = { id: `name:${draft.id}` };
      redraw();
      return draft;
    },
    draftOf(id) { return page.drafts.find(item => item.id === id) ?? null; },
    // The person typed in a key field: the value stays here; nothing is redrawn, so the field keeps its caret.
    typeKey(id, value) { const draft = page.drafts.find(item => item.id === id); if (draft) draft.value = value; },
    typeName(id, value) { const draft = page.drafts.find(item => item.id === id); if (draft) draft.name = value; },
    // Replace: the saved key becomes an empty field to type into (frame 2-2b).
    startReplace(item) {
      if (!page.drafts.some(draft => draft.replace === item.id)) page.drafts.push({ id: `replace-${item.id}`, name: item.name, value: '', replace: item.id });
      page.focus = { id: `key:${item.id}` };
      delete page.errors[`card:${item.id}`];
      redraw();
    },
    cancelReplace(id) { page.drafts = page.drafts.filter(draft => draft.id !== id); redraw(); },
    async saveKey(draft) {
      const value = draft.value;
      if (!value || (!draft.replace && !draft.name.trim())) return;
      const card = draft.replace ?? draft.id;
      page.busy.add(card); delete page.errors[`card:${card}`];
      try {
        const item = draft.replace
          ? await send('POST', `/settings/keys/${encodeURIComponent(draft.replace)}/replace`, { machine: machine(), value })
          : await send('POST', '/settings/keys', { machine: machine(), name: draft.name.trim(), value });
        draft.value = '';
        page.drafts = page.drafts.filter(item_ => item_ !== draft);
        mergeKey(item);
        page.fresh = item?.id ?? null;
        page.dismissed.delete(item?.id);
      } catch (error) { page.errors[`card:${card}`] = error?.code ?? 'failed'; }
      finally { page.busy.delete(card); redraw(); }
    },
    async removeKey(item) {
      page.busy.add(item.id);
      try { await send('DELETE', `/settings/keys/${encodeURIComponent(item.id)}`, { machine: machine() }); page.keys = { ...page.keys, items: page.keys.items.filter(entry => entry.id !== item.id) }; if (page.fresh === item.id) page.fresh = null; }
      catch (error) { page.errors[`card:${item.id}`] = error?.code ?? 'failed'; }
      finally { page.busy.delete(item.id); redraw(); }
    },
    // From Vault: the entry of the card's name is imported. Several entries of one name are not drawn (the person picks none). On a
    // saved key's card (`keyId`) it fills that same card: its value is replaced under its own name.
    async importKey(card, name, keyId = null) {
      // No name, nothing to ask for (the button is off then; this holds when it is pressed anyway).
      if (!String(name ?? '').trim()) return;
      page.busy.add(card); delete page.errors[`card:${card}`];
      try {
        const item = await send('POST', '/settings/keys/import', { machine: machine(), name: String(name ?? '').trim(), ...(keyId ? { keyId } : {}) });
        page.drafts = page.drafts.filter(draft => draft.id !== card && draft.replace !== card);
        mergeKey(item);
        page.fresh = item?.id ?? null;
      } catch (error) { page.errors[`card:${card}`] = error?.code ?? 'failed'; }
      finally { page.busy.delete(card); redraw(); }
    },
    async retryVault() { await readKeys(); redraw(); },
    dismiss(id) { page.dismissed.add(id); redraw(); },
    async turn(program, on) {
      page.busy.add(`local:${program}`); delete page.errors.local;
      try { page.local = await send('POST', `/settings/local/${encodeURIComponent(program)}`, { machine: machine(), on }); if (page.local?.ollama?.state === 'on') await readModels(); else page.models = null; page.context.reload?.(); }
      catch (error) { await localFailed(error); }
      finally { page.busy.delete(`local:${program}`); redraw(); watch(); }
    },
    // Install (2-3e): the service downloads, checks and installs the program and answers at once with the panel; the rows carry the progress.
    async install(program) {
      page.busy.add(`local:${program}`); delete page.errors.local;
      try { page.local = await send('POST', `/settings/local/${encodeURIComponent(program)}/install`, { machine: machine() }); }
      catch (error) { await localFailed(error); }
      finally { page.busy.delete(`local:${program}`); redraw(); watchInstall(); }
    },
    watchInstall,
    async signOut(client, accountId) {
      page.busy.add(`out:${client}:${accountId}`); delete page.errors.providers;
      try { await send('POST', '/settings/accounts/sign-out', { client, accountId }); page.context.reload?.(); }
      catch (error) { page.errors.providers = error?.code ?? 'failed'; }
      finally { page.busy.delete(`out:${client}:${accountId}`); redraw(); }
    },
    async signInAccount(client, accountId) {
      page.busy.add(`in:${client}:${accountId}`); delete page.errors.providers;
      try { await send('POST', '/settings/accounts/sign-in', { client, accountId }); page.context.reload?.(); }
      catch (error) { page.errors.providers = error?.code ?? 'failed'; }
      finally { page.busy.delete(`in:${client}:${accountId}`); redraw(); }
    },
    search(value) {
      page.query = String(value ?? '').trim();
      if (page.searching) clear(page.searching);
      page.searching = later(async () => { page.searching = null; await readModels(); paintModels(page); watch(); }, SEARCH_MS);
      page.searching?.unref?.();
    },
    async modelAction(item, action) {
      page.busy.add(`model:${item.id}`); delete page.errors.models;
      try {
        const next = action === 'remove'
          ? await send('DELETE', `/settings/local-models/${encodeURIComponent(item.id)}`, { machine: machine() })
          : await send('POST', `/settings/local-models/${encodeURIComponent(item.id)}/${action}`, { machine: machine() });
        if (next && page.models) page.models = { ...page.models, items: page.models.items.map(entry => entry.id === next.id ? next : entry) };
      } catch (error) { page.errors.models = error?.code ?? 'failed'; }
      finally { page.busy.delete(`model:${item.id}`); paintModels(page) || redraw(); watch(); }
    },
    // Settings is left: a key that was typed and not saved is forgotten (the names stay), the reads stop, and the next opening reads again.
    leave() {
      for (const draft of page.drafts) draft.value = '';
      page.fresh = null;
      if (page.polling) clear(page.polling);
      if (page.searching) clear(page.searching);
      page.polling = null; page.searching = null; page.focus = null; page.view = null; page.started = false;
    },
    dispose() { page.disposed = true; if (page.polling) clear(page.polling); if (page.searching) clear(page.searching); page.drafts = []; },
  };
  // A refused change of Local: the installer's record that cannot be written is said by its own line, which names the file (the panel
  // read again carries it), not by "Try again", which cannot help.
  async function localFailed(error) {
    if (error?.code === 'corrupt_resource' || error?.code === 'machine_unavailable') await readLocal();
    if (!page.local?.record) page.errors.local = error?.code ?? 'failed';
  }
  function mergeKey(item) {
    if (!item?.id) return;
    const items = page.keys?.items ?? [];
    page.keys = { vault: page.keys?.vault ?? 'ready', ...page.keys, items: items.some(entry => entry.id === item.id) ? items.map(entry => entry.id === item.id ? item : entry) : [...items, item] };
  }
  return Object.assign(page, { actions });
}

// The page of a shell that has no controller (tests, a shell that does not pass one): no route is asked, so only what the shell holds is drawn.
export function createOfflinePage() {
  const page = createAgentsPage({ call: async () => { throw Object.assign(new Error('none'), { status: 404, code: 'not_found' }); } });
  page.started = true;
  return page;
}

// ---- small pieces
const group = (document, id, title, action, ...children) => element(document, 'div', { class: 'settings-group', 'data-settings-group': id },
  element(document, 'div', { class: 'nx-ghead' }, element(document, 'h3', { text: title }), action ?? null), ...children);

function button(document, { id, label, glyphName = null, primary = false, disabled = false, onclick, attributes = {} }) {
  const node = element(document, 'button', { type: 'button', class: primary ? 'btn nx-primary' : 'btn is-secondary', 'data-action': id, onclick, ...attributes },
    glyphName ? glyph(document, glyphName) : null, label);
  if (disabled) node.disabled = true;
  return node;
}

const statusNode = (document, tone, label) => element(document, 'span', { class: tone === 'ok' ? 'settings-connected' : tone === 'bad' ? 'settings-bad' : '', text: label });

function summaryRow(document, { glyphNode, name, sub = '', tone = '', status, action = null, attributes = {} }) {
  return element(document, 'div', { class: 'settings-summary-row', ...attributes }, glyphNode,
    element(document, 'div', { class: 'settings-agent-identity' }, element(document, 'strong', { text: name }), sub ? element(document, 'small', { text: sub }) : null),
    statusNode(document, tone, status), action);
}

const failure = (document, language, code) => element(document, 'p', { class: 'nx-hint error', role: 'alert', 'data-agents-error': code,
  text: agentsText(language, code === 'key_name_taken' || code === 'conflict' ? 'keyNameTaken' : code === 'keys_unavailable' ? 'keysUnavailable' : 'failedHint') });

// ---- Providers (2-1a..c): one row per account of each provider
export function providerRows(model, language) {
  const items = model.agents?.items ?? [];
  const live = new Map((model.agents?.connectedClients ?? []).map(client => [client.id, client]));
  const ids = [...new Set([...items.map(agent => agent.id), ...live.keys()])].filter(id => id !== 'lyra' && id !== 'ollama');
  const rows = [];
  for (const id of ids) {
    const agent = items.find(entry => entry.id === id) ?? { id, name: live.get(id)?.title, found: true };
    const report = live.get(id) ?? null;
    // A client with no model of its own is there for its other accounts only: its default account is out (signed out of ONEM1ND).
    const defaultIn = Boolean(report?.models?.length);
    const found = agent.found !== false || Boolean(report) || agent.cli?.state === 'connected';
    const name = catalogLabel(agent.name, id, language);
    if (!found) { rows.push({ id, client: id, account: null, name, sub: agentsText(language, 'noAccount'), state: 'missing', agent }); continue; }
    const accounts = model.accounts?.clients?.[id] ?? [];
    if (!accounts.length) {
      rows.push({ id, client: id, account: null, name, sub: agentsText(language, defaultIn ? 'defaultAccount' : 'noAccount'), state: defaultIn ? 'in' : 'out', agent });
      continue;
    }
    for (const account of accounts) {
      const signedIn = account.default ? defaultIn : Boolean(report?.accounts?.some(entry => entry.id === account.id && entry.connected !== false));
      const label = account.default && !signedIn ? agentsText(language, 'noAccount')
        : account.default && !account.label ? agentsText(language, 'defaultAccount') : agentsText(language, 'account', { name: account.label || account.id });
      rows.push({ id, client: id, account: account.id, isDefault: account.default === true, name, sub: label, state: signedIn ? 'in' : 'out', agent });
    }
  }
  return rows;
}

function renderProviders(document, ctx) {
  const { language, model, actions, page, disabled, here } = ctx;
  const t = key => agentsText(language, key);
  const list = element(document, 'div', { class: 'settings-agent-list dv-box', 'data-provider-list': 'true' });
  for (const row of providerRows(model, language)) {
    const key = row.account ?? 'default', busy = page.busy.has(`out:${row.client}:${key}`) || page.busy.has(`in:${row.client}:${key}`);
    let action;
    if (row.state === 'missing') action = button(document, { id: `settings-agent-connect-${row.id}`, label: t('find'), disabled: disabled || !here, onclick: () => actions.onFind?.(row.agent) });
    else if (row.state === 'in') action = button(document, { id: `settings-agent-signout-${row.id}`, label: t('signOut'), disabled: disabled || !here || busy,
      onclick: () => page.actions.signOut(row.client, row.account ?? 'default'), attributes: { 'data-account': row.account ?? '' } });
    else action = button(document, { id: `settings-agent-connect-${row.id}`, label: t('signIn'), disabled: disabled || !here || busy,
      onclick: () => (row.account && !row.isDefault ? page.actions.signInAccount(row.client, row.account) : actions.onProviderSignIn?.(row.id)), attributes: { 'data-account': row.account ?? '' } });
    list.append(summaryRow(document, { glyphNode: icon(document, 'executor'), name: row.name, sub: row.sub, tone: row.state === 'in' ? 'ok' : row.state === 'out' ? 'bad' : '',
      status: t(row.state === 'in' ? 'signedIn' : row.state === 'out' ? 'signedOut' : 'notFound'), action,
      attributes: { 'data-provider': row.id, 'data-account': row.account ?? '', 'data-provider-state': row.state } }));
  }
  const clients = ['claude', 'codex'].filter(id => model.accounts?.clients?.[id]);
  let add = null;
  if (clients.length && here) {
    const open = event => {
      const names = clients.map(id => ({ id, label: catalogLabel(null, id, language) }));
      if (names.length === 1) { actions.onAddAccount?.(names[0].id, names[0].label); return; }
      const box = event?.currentTarget?.getBoundingClientRect?.();
      openContextMenu(document, { x: box ? box.right - 210 : 0, y: box ? box.bottom + 6 : 0, anchor: box, pointer: (event?.detail ?? 0) > 0, label: t('addAccount'),
        items: names.map(item => ({ id: `account-${item.id}`, label: item.label, run: () => actions.onAddAccount?.(item.id, item.label) })) })
        ?.menu?.setAttribute?.('data-canvas-menu', 'true');
    };
    add = button(document, { id: 'settings-account-add', label: t('addAccount'), glyphName: 'plus', disabled, onclick: open });
  }
  return group(document, 'providers', t('providers'), add, list, page.errors.providers ? failure(document, language, page.errors.providers) : null);
}

// ---- Local (2-3a..d): Lyra and Ollama, each on or off
export function localRows(model, page, language) {
  const data = page.local;
  const rows = [];
  const lyraItem = (model.agents?.items ?? []).find(agent => agent.id === 'lyra');
  const lyra = data ? data.lyra : lyraItem?.found ? { found: true, state: lyraItem.availability === 'lyra_off' ? 'off' : lyraGrant(language, lyraItem) ? (lyraItem.availability === 'lyra_revoked' ? 'revoked' : 'pending') : 'on' } : null;
  // A Lyra that is not on this computer is a row too (2-3e): it can be found or installed from here.
  if (lyra && (lyra.found || data)) rows.push({ id: 'lyra', name: catalogLabel(null, 'lyra', language), state: lyra.found === false ? 'missing' : lyra.state, toggle: Boolean(data), install: data?.lyra?.install });
  if (data?.ollama) rows.push({ id: 'ollama', name: catalogLabel(null, 'ollama', language), state: data.ollama.found === false ? 'missing' : data.ollama.state, toggle: true, install: data.ollama.install });
  return rows;
}

// A bar and its percent, as the board draws a download (the same in Local models and in an install row).
function progressBar(document, percent) {
  const fill = element(document, 'i');
  if (fill.style) fill.style.width = `${percent ?? 0}%`;
  return [element(document, 'span', { class: 'nx-prog', role: 'progressbar', 'aria-valuenow': String(percent ?? 0), 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill),
    element(document, 'span', { class: 'nx-pct', text: `${percent ?? 0}%` })];
}

// What an install row says under the name and in the status column while it runs (2-3f): "Downloading: 49 of 140 MB" and the bar with its
// percent, then "Installing" with the bar full. Lyra waits at the empty bar while Ollama, which it needs, installs first.
function installProgress(language, install) {
  const t = (key, values) => agentsText(language, key, values);
  if (install.phase === 'installing') return { sub: t('installingNow'), percent: 100 };
  if (install.phase === 'waiting') return { sub: t('waitingOllama'), percent: 0 };
  const mb = bytes => Math.floor(Number(bytes) / 1e6);
  const total = Number(install.total) > 0 ? Number(install.total) : null;
  return { sub: total ? t('downloadingOf', { done: mb(install.done), total: Math.round(total / 1e6) }) : t('downloadingMb', { done: mb(install.done) }),
    percent: total ? Math.min(100, Math.floor(Number(install.done) / total * 100)) : 0 };
}

function localRowNode(document, ctx, row) {
  const { language, actions, page, disabled, here } = ctx;
  const t = key => agentsText(language, key);
  const on = row.state === 'on';
  const busy = page.busy.has(`local:${row.id}`);
  const attributes = { 'data-local': row.id, 'data-local-state': row.state };
  const install = row.install;
  // The installer's record cannot be written: no install starts (the line under the rows says why), so Install and Retry are off.
  const blocked = Boolean(page.local?.record);
  if (install && install.phase !== 'failed') {
    const { sub, percent } = installProgress(language, install);
    // Waiting for Ollama (Lyra installs it first): the second line says so, and there is no bar or percent until its own download starts.
    const status = install.phase === 'waiting' ? element(document, 'div') : element(document, 'span', { class: 'nx-status settings-install-status' }, ...progressBar(document, percent));
    return element(document, 'div', { class: 'settings-summary-row', ...attributes, 'data-local-state': 'installing', 'data-install-phase': install.phase }, glyph(document, 'cpu'),
      element(document, 'div', { class: 'settings-agent-identity' }, element(document, 'strong', { text: row.name }), sub ? element(document, 'small', { text: sub }) : null), status);
  }
  if (install) {
    const retry = button(document, { id: `settings-local-retry-${row.id}`, label: t('retry'), glyphName: 'restore', disabled: disabled || !here || busy || blocked, onclick: () => page.actions.install(row.id) });
    return summaryRow(document, { glyphNode: glyph(document, 'cpu'), name: row.name, tone: 'bad', status: t(install.kind === 'install' ? 'installFailed' : 'downloadFailed'), action: retry,
      attributes: { ...attributes, 'data-local-state': 'failed' } });
  }
  let action = null;
  if (row.state === 'missing') {
    const another = ['lyra', 'ollama'].some(program => { const phase = page.local?.[program]?.install?.phase; return phase && phase !== 'failed'; });
    action = element(document, 'div', { class: 'settings-local-actions' },
      // Find (2-1b, 2-3e): the path the person gives is checked and kept by the service; Local is read again once it is accepted.
      button(document, { id: `settings-local-find-${row.id}`, label: t('find'), disabled: disabled || !here,
        onclick: () => actions.onFind?.({ id: row.id, name: row.name, found: false, local: true, refused: t('notFound'), onFound: () => page.actions.refresh() }) }),
      button(document, { id: `settings-local-install-${row.id}`, label: t('install'), glyphName: 'download', disabled: disabled || !here || busy || another || blocked, onclick: () => page.actions.install(row.id) }));
  } else if (row.toggle) {
    const turnOff = on || row.state === 'pending';
    action = button(document, { id: `settings-local-${row.id}`, label: t(turnOff ? 'turnOff' : 'turnOn'), disabled: disabled || !here || busy,
      onclick: () => page.actions.turn(row.id, !turnOff), attributes: { 'data-local-turn': turnOff ? 'off' : 'on' } });
  }
  const word = { on: 'on', off: 'off', pending: 'pending', revoked: 'revoked', missing: 'notFound' }[row.state] ?? 'off';
  return summaryRow(document, { glyphNode: glyph(document, 'cpu'), name: row.name, sub: row.id === 'lyra' && on ? t('usesOllama') : '', tone: on ? 'ok' : '', status: t(word), action, attributes });
}

function renderLocal(document, ctx) {
  const { language, page, model } = ctx;
  const t = key => agentsText(language, key);
  const rows = localRows(model, page, language);
  if (!rows.length) { page.localView = null; return null; }
  const list = element(document, 'div', { class: 'settings-agent-list dv-box', 'data-local-list': 'true' });
  list.append(...rows.map(row => localRowNode(document, ctx, row)));
  page.localView = { list, ctx, document };
  page.actions.watchInstall?.();
  // The installer's record that cannot be written is named under the rows (QA round 2, finding 5); it takes the place of an error line.
  const record = page.local?.record?.file ? element(document, 'p', { class: 'nx-hint error', role: 'alert', 'data-agents-error': 'corrupt_resource', 'data-local-record': 'invalid',
    text: agentsText(language, 'recordInvalid', { file: page.local.record.file }) }) : null;
  return group(document, 'local', t('local'), null, list, record ?? (page.errors.local ? failure(document, language, page.errors.local) : null));
}

// The rows of Local drawn again in place while an install runs: the rest of the tab keeps its scroll and its fields.
export function paintLocal(page) {
  const view = page.localView;
  if (!view?.list?.isConnected) return false;
  view.list.replaceChildren(...localRows(view.ctx.model, page, view.ctx.language).map(row => localRowNode(view.document, view.ctx, row)));
  return true;
}

// ---- API keys (2-2a..g): one card per key, and a card to type a new one
function inputBox(document, { value = '', placeholder = '', type = 'text', label, id, keep = null, readOnly = false, bad = false, track = null, extra = '', onInput }) {
  const field = element(document, 'input', { type, class: 'nx-field-input', autocomplete: 'off', spellcheck: 'false', 'aria-label': label, placeholder: placeholder || null,
    'data-agents-field': id, 'data-keep': keep, readonly: readOnly ? '' : null });
  field.value = value;
  if (onInput) field.addEventListener('input', () => onInput(field.value));
  // A drawing made while the person types puts the caret back: the field that had the focus is remembered until the focus moves to
  // another control (a blur with no new target is the field being taken out of the page by the drawing itself).
  if (track) {
    field.addEventListener('focus', () => { track.focus = { id }; });
    field.addEventListener('blur', event => { if (event.relatedTarget && track.focus?.id === id) track.focus = null; });
    if (track.focus?.id === id) queueMicrotask(() => { field.focus?.(); const end = field.value.length; field.setSelectionRange?.(end, end); });
  }
  return { box: element(document, 'div', { class: `nx-input${extra ? ` ${extra}` : ''}${bad ? ' bad' : ''}` }, field), field };
}

function keyCard(document, ctx, card) {
  const { language, page, disabled, here } = ctx;
  const vault = page.keys?.vault ?? 'ready';
  const t = (key, values) => agentsText(language, key, values);
  const { item, draft } = card;
  const id = item?.id ?? draft.id, busy = page.busy.has(id), code = page.errors[`card:${id}`];
  const typing = Boolean(draft), empty = typing && !draft.value;
  // A key that is on the list and is not being replaced is saved (or rejected, which is saved and not accepted).
  const saved = !typing && Boolean(item);
  const rejected = saved && item.state === 'rejected';
  const vaultCode = code === 'vault_locked' ? 'locked' : code === 'vault_missing' ? 'missing' : vault;
  const approval = code === 'vault_approval_required';
  // Vault locked or not found is said on the card being typed (2-2f, 2-2g); a saved key's From Vault stays as it is.
  const locked = typing && vaultCode === 'locked', missing = typing && vaultCode === 'missing';
  const tone = rejected ? 'bad' : saved ? 'ok' : '';
  const status = rejected ? t('rejected') : saved ? t('keySaved') : typing && draft.value ? t('notSaved') : t('noKey');
  // The hint: the card's own line first, then Vault's, which the board draws on the empty card.
  let hint = '', hintTone = '';
  if (rejected) { hint = t('rejectedHint'); hintTone = 'error'; }
  else if (locked && (empty || code === 'vault_locked')) { hint = t('lockedHint'); hintTone = 'error'; }
  else if (missing && (empty || code === 'vault_missing')) { hint = t('missingHint'); hintTone = 'error'; }
  else if (approval) { hint = t('approvalHint'); hintTone = 'error'; }
  else if (saved && page.fresh === item.id) hint = item.origin === 'vault' ? t('importedHint') : t('savedHint');
  const node = element(document, 'div', { class: 'nx-card', 'data-key-card': id, 'data-key-state': rejected ? 'rejected' : saved ? (item.origin === 'vault' ? 'imported' : 'saved') : empty ? 'empty' : 'typed' });
  // The head: the name (a field until the key is saved) and the state.
  const head = element(document, 'div', { class: 'nx-ghead' });
  if (saved || (typing && draft.replace)) head.append(element(document, 'h3', { text: item?.name ?? draft.name }));
  else {
    const named = inputBox(document, { value: draft.name, placeholder: t('name'), label: t('name'), id: `name:${id}`, keep: `settings|key-name|${id}`, track: page, extra: 'nx-name-input', onInput: value => page.actions.typeName(id, value) });
    named.field.addEventListener('input', () => {
      const save = node.querySelector('[data-action="settings-key-save"]'); if (save) save.disabled = !draft.value || !draft.name.trim() || disabled || !here;
      // From Vault takes the entry of the card's name: it is off until a name is written.
      const fromVault = node.querySelector('[data-action="settings-key-vault"]'); if (fromVault) fromVault.disabled = !draft.name.trim() || disabled || !here || page.busy.has(id) || missing;
    });
    // A name that is typed and not being edited reads as the card's heading, 20 px high (board 2-2b); the field comes back when it has the focus.
    const base = named.box.className;
    let editing = page.focus?.id === `name:${id}`;
    const look = () => { named.box.className = `${base}${named.field.value !== '' && !editing ? ' as-heading' : ''}`; };
    named.field.addEventListener('focus', () => { editing = true; look(); });
    named.field.addEventListener('blur', () => { editing = false; look(); });
    look();
    head.append(named.box);
  }
  head.append(element(document, 'span', { class: `nx-status${tone ? ` ${tone}` : ''}`, text: status }));
  node.append(head);
  // The field: type=password while typing; a saved key shows dots and its last four characters, never more.
  if (typing) {
    const typed = inputBox(document, { type: 'password', value: draft.value, placeholder: t('key'), label: t('key'), id: `key:${id}`, track: page,
      onInput: value => {
        page.actions.typeKey(draft.id, value);
        const save = node.querySelector('[data-action="settings-key-save"]');
        if (save) { save.disabled = !value || (!draft.replace && !draft.name.trim()) || disabled || !here; save.className = value ? 'btn nx-primary' : 'btn is-secondary'; }
        const state = node.querySelector('.nx-status');
        if (state) state.textContent = value ? t('notSaved') : t('noKey');
        const fresh = node.getAttribute('data-key-state');
        if (fresh === 'typed' || fresh === 'empty') node.setAttribute('data-key-state', value ? 'typed' : 'empty');
      } });
    typed.field.addEventListener('keydown', event => { if (event.key === 'Escape' && draft.replace) { event.preventDefault?.(); page.actions.cancelReplace(draft.id); } });
    node.append(typed.box);
  } else node.append(inputBox(document, { value: item?.last4 ? `${DOTS}${item.last4}` : '', label: t('key'), id: `key:${id}`, readOnly: true, bad: rejected }).box);
  if (hint) node.append(element(document, 'p', { class: `nx-hint${hintTone ? ` ${hintTone}` : ''}`, text: hint }));
  if (code && !['vault_locked', 'vault_missing', 'vault_approval_required'].includes(code)) node.append(failure(document, language, code));
  // The buttons: the one action of the card, then From Vault (or Retry while Vault is locked).
  const acts = element(document, 'div', { class: 'o-acts nx-acts' });
  const off = disabled || !here || busy;
  if (typing) acts.append(button(document, { id: 'settings-key-save', label: t('save'), primary: Boolean(draft.value), disabled: off || !draft.value || (!draft.replace && !draft.name.trim()), onclick: () => page.actions.saveKey(draft) }));
  else if (rejected) acts.append(button(document, { id: 'settings-key-replace', label: t('replace'), primary: true, disabled: off, onclick: () => page.actions.startReplace(item) }));
  else acts.append(button(document, { id: 'settings-key-remove', label: t('remove'), disabled: off, onclick: () => page.actions.removeKey(item) }));
  if (locked) acts.append(button(document, { id: 'settings-key-retry', label: t('retry'), glyphName: 'key', disabled: off, onclick: () => page.actions.retryVault() }));
  else {
    // A saved key's card (or one being replaced) is filled under its own name; a new card needs its name first (QA round 2, finding 4).
    const keyId = item?.id ?? draft?.replace ?? null, name = item?.name ?? draft?.name ?? '';
    acts.append(button(document, { id: 'settings-key-vault', label: t('fromVault'), glyphName: 'key', disabled: off || missing || !String(name).trim(),
      onclick: () => page.actions.importKey(id, item?.name ?? draft?.name, keyId) }));
  }
  node.append(acts);
  return node;
}

// The cards, in order: the cards being typed (a new one is on top, as frame 2-2b draws it), then each saved key (a field to type into while
// it is being replaced). With no key at
// all there is one empty card, as frame 2-2a draws.
export function keyCards(page) {
  const items = page.keys?.items ?? [];
  const cards = items.map(item => ({ item, draft: page.drafts.find(draft => draft.replace === item.id) ?? null }))
    // The key just saved or imported is the first of the saved ones, the one that carries "Saved ..." or "Imported from Vault." (2-2c, 2-2e).
    .sort((left, right) => Number(right.item.id === page.fresh) - Number(left.item.id === page.fresh));
  const fresh = page.drafts.filter(draft => !draft.replace).map(draft => ({ item: null, draft }));
  if (!cards.length && !fresh.length) {
    const first = { id: 'new-0', name: '', value: '', replace: null };
    page.drafts.push(first);
    fresh.push({ item: null, draft: first });
  }
  return [...fresh, ...cards];
}

function renderKeys(document, ctx) {
  const { language, page, disabled, here } = ctx;
  if (!page.keys) return null;
  const t = key => agentsText(language, key);
  const add = button(document, { id: 'settings-key-add', label: t('addKey'), glyphName: 'plus', disabled: disabled || !here, onclick: () => page.actions.addDraft() });
  const cards = element(document, 'div', { class: 'nx-cards', 'data-key-cards': 'true' }, ...keyCards(page).map(card => keyCard(document, ctx, card)));
  return group(document, 'api-keys', t('apiKeys'), add, cards);
}

// The floating notice of a rejected key (2-2d): the first one, until it is closed or the key is replaced.
export function rejectedKey(page) {
  return (page.keys?.items ?? []).find(item => item.state === 'rejected' && !page.dismissed.has(item.id)) ?? null;
}

function renderRejectedBanner(document, ctx) {
  const { language, page, disabled, here } = ctx;
  const item = page.keys ? rejectedKey(page) : null;
  if (!item) return null;
  const t = (key, values) => agentsText(language, key, values);
  // The app's own toast (notices.mjs), in a notice area of its own: the first rejected key, a Replace and a close.
  const toast = renderToast(document, { tone: 'error', title: t('rejectedBanner', { name: item.name }), action: { id: 'settings-key-banner-replace', label: t('replace'),
    run: () => page.actions.startReplace(item), attributes: disabled || !here ? { disabled: '' } : {} }, onClose: () => page.actions.dismiss(item.id), closeAction: 'settings-key-banner-close' }, { language });
  return element(document, 'div', { class: 'notice-area nb-toasts', 'data-key-banner': item.id }, toast);
}

// ---- Local models (2-4a..c): the hint, the search and the rows
function modelEnd(document, language, page, item, off) {
  const t = key => agentsText(language, key);
  const tag = (label, tone = '') => element(document, 'span', { class: `nx-tag${tone ? ` ${tone}` : ''}`, text: label });
  const oButton = (action, label, glyphName = null) => {
    const node = element(document, 'button', { type: 'button', class: 'o-btn', 'data-action': `settings-model-${action}`, onclick: () => page.actions.modelAction(item, action === 'retry' ? 'download' : action) },
    glyphName ? glyph(document, glyphName) : null, element(document, 'span', { text: label }));
    if (off || page.busy.has(`model:${item.id}`)) node.disabled = true;
    return node;
  };
  const bar = percent => progressBar(document, percent);
  switch (item.state) {
    case 'recommended': return [tag(t('recommended')), oButton('download', t('download'), 'download')];
    case 'large': return [tag(t('tooLarge'), 'mute')];
    case 'downloading': return [...bar(item.percent), element(document, 'span', { class: 'nx-act' }, oButton('pause', t('pause'), 'pause'))];
    case 'paused': return [...bar(item.percent), element(document, 'span', { class: 'nx-act' }, oButton('resume', t('resume'), 'play'))];
    case 'installed': return [tag(t('installed')), oButton('remove', t('remove'))];
    case 'failed': return [tag(t('failed'), 'error'), oButton('retry', t('retry'), 'restore')];
    default: return [oButton('download', t('download'), 'download')];
  }
}

function modelRows(document, language, page, off) {
  const items = page.models?.items ?? [];
  if (!items.length) return [element(document, 'p', { class: 'nx-hint nx-empty-line', text: agentsText(language, 'noModels') })];
  return items.map(item => element(document, 'div', { class: 'nx-row', 'data-model': item.id, 'data-model-state': item.state },
    glyph(document, 'cpu'),
    element(document, 'span', { class: 'nx-name' }, element(document, 'b', { text: item.name }), element(document, 'small', { text: modelSize(language, item.sizeBytes) })),
    element(document, 'span', { class: 'nx-end' }, ...modelEnd(document, language, page, item, off))));
}

// The rows and the hint are drawn again in place when a search or a download changes them: the search field keeps its caret and the
// list its scroll. Answers false when the list is not on the page (the whole tab is drawn again then).
export function paintModels(page) {
  const view = page.view;
  if (!view?.box?.isConnected) return false;
  const top = view.box.scrollTop ?? 0;
  view.box.replaceChildren(...modelRows(view.document, view.language, page, view.off));
  view.box.className = boxClass(page);
  if (view.hint) view.hint.textContent = computerLine(view.language, page.models?.computer, page.models?.items?.length ?? 0);
  if (top) view.box.scrollTop = top;
  return true;
}
const boxClass = page => `nx-box nx-models${(page.models?.items?.length ?? 0) >= MODELS_SCROLL_FROM ? ' scrolls' : ''}`;

function renderModels(document, ctx) {
  const { language, page, disabled, here } = ctx;
  const off = disabled || !here;
  if (!page.models) return null;
  const t = key => agentsText(language, key);
  const search = inputBox(document, { type: 'search', value: page.query, placeholder: t('search'), label: t('search'), id: 'model-search', keep: 'settings|models-search', extra: 'nx-search', onInput: value => page.actions.search(value) });
  search.box.append(glyph(document, 'search', 'icon'));
  const hint = element(document, 'p', { class: 'nx-hint', 'data-models-hint': 'true', text: computerLine(language, page.models.computer, page.models.items?.length ?? 0) });
  const box = element(document, 'div', { class: boxClass(page), 'data-model-list': 'true' }, ...modelRows(document, language, page, off));
  page.view = { box, hint, document, language, off };
  return group(document, 'local-models', t('localModels'), search.box, hint, box, page.errors.models ? failure(document, language, page.errors.models) : null);
}

// All four groups, in the board's order, for the tab Agents. `ctx`: { language, model, page, actions, disabled }.
export function renderAgentGroups(document, ctx) {
  const here = ctx.model.machine === ctx.model.localMachine;
  const { page } = ctx;
  page.actions.bind({ machine: ctx.model.machine, language: ctx.language, local: here, reload: ctx.actions.onRetry });
  const full = { ...ctx, here };
  const nodes = [renderProviders(document, full)];
  // The groups below read this computer's own routes: the other computers' are not drawn.
  if (here) nodes.push(renderLocal(document, full), renderKeys(document, full), renderModels(document, full));
  return { nodes: nodes.filter(Boolean), banner: here ? renderRejectedBanner(document, full) : null };
}
