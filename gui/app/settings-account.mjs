import { operationId, request } from './api.mjs';
import { createAgentsPage } from './settings-agents.mjs';
export { renderSettingsAccount } from './settings-account-view.mjs';

function accountState(status, previous, attempt) {
  const sync = status.sync?.state;
  if (status.signInPending) return 'waiting-browser';
  if (status.state === 'authentication-required' || sync === 'authentication-required') return 'error';
  if (status.state === 'signed-out') return attempt || previous === 'waiting-browser' || previous === 'error' ? 'error' : 'signed-out';
  if (status.state === 'acceptance-required' || sync === 'acceptance-required') return 'consent';
  if (status.state === 'offline' || sync === 'offline') return attempt && !status.accountId && !status.account ? 'error' : 'offline';
  if (status.state === 'read-only' || status.entitled === false || sync === 'read-only') return 'read-only';
  if (status.state === 'key-required' || sync === 'key-required') {
    return ['forgot', 'phrase', 'approval'].includes(previous) ? previous : 'password';
  }
  if (status.state === 'ready' || sync === 'ready' || sync === 'configured') return 'signed-in';
  return 'error';
}

function webUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (url.username || url.password) return null;
    if (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))) return url.href;
  } catch { /* A missing page is unavailable. */ }
  return null;
}

export function createSettingsAccount({ api, openUrl, language = () => 'en', changed, active = () => true }) {
  const model = { state: 'loading', status: {}, attempt: null, approval: null, busy: false, notice: null };
  // The shell has one door into Settings for the service: this controller, which main.mjs makes with the api and the redraw. The page of
  // Settings > Agents (settings-agents.mjs) rides on it, out of sight of the account's own state (not enumerable), so the tab needs no
  // other wiring. P13 may hand it over in main.mjs instead: renderSettings reads model.agentsPage first.
  Object.defineProperty(model, 'agentsPage', { value: createAgentsPage({ api, changed: () => changed?.() }), enumerable: false });
  let timer, reading, revision = 0, suspended = true, disposed = false;
  const visible = () => !disposed && !suspended && active();
  const notify = () => { if (visible()) changed?.(); };
  const page = kind => (model.status.pages ?? model.status.sync?.pages)?.[language()]?.[kind];
  function open(value) {
    const url = webUrl(value);
    if (url && visible()) openUrl?.(url);
  }
  function stopTimer() { clearTimeout(timer); timer = null; }
  function schedule(delay) {
    if (!visible() || timer || reading || model.busy || ['password', 'phrase', 'forgot','error'].includes(model.state)) return;
    const waiting = ['consent', 'waiting-browser', 'approval', 'offline'].includes(model.state);
    timer = setTimeout(() => { timer = null; if (visible()) void refresh(); }, delay ?? (waiting ? 2000 : 30_000));
    timer.unref?.();
  }
  async function call(action, fields) {
    // Passwords and recovery words never enter the API's retry map, including on a transport failure.
    const result = await request(api, 'POST', '/relay-plus', { body: { action, ...fields }, headers: { 'Idempotency-Key': operationId() } });
    return result.data;
  }
  function apply(status) {
    const previous = model.state;
    model.state = accountState(status, previous, model.attempt);
    // The runtime can report an offline retry with no profile. Use the last profile only within this account session.
    if (model.state === 'offline' && (!status.accountId || status.accountId === model.status.accountId)) {
      model.status = { ...model.status, ...status };
    } else model.status = status;
    if (model.state !== 'waiting-browser') model.attempt = null;
    if (model.state !== 'approval') model.approval = null;
    if (model.state === 'consent' && previous !== 'consent') open(page('acceptance'));
  }
  async function refresh() {
    if (reading || disposed || model.busy) return reading;
    stopTimer();
    const ticket = revision;
    let delay;
    reading = (async () => {
      if (model.state === 'consent') {
        const check = await call('check-acceptance');
        if (disposed || revision !== ticket) return;
        if (!check.resumed && !check.stopped) {
          delay = Math.max(2, check.retryAfter || 2) * 1000;
          return;
        }
      }
      if (model.state === 'approval') {
        const next = await call('inspect');
        if (disposed || revision !== ticket) return;
        if (['approval-code', 'approval-pending','approval-approved'].includes(next.state) && !next.stored) {
          model.approval = { ...model.approval, ...next };
          return;
        }
        model.state = 'password';
        if (!next.stored && ['approval-ended','approval-inactive'].includes(next.state)) model.notice = 'approvalEnded';
      }
      const status = await call('status');
      if (!disposed && revision === ticket) apply(status);
    })().catch(error => {
      if (disposed || ticket !== revision) return;
      if (model.state === 'approval' && (!error.status || error.status >= 500)) { delay = 5000; return; }
      if (model.state === 'consent' && error.status === 429) { delay = Math.max(2000,error.retryAfter || 0); return; }
      if (model.state !== 'waiting-browser') model.state = 'offline';
    }).finally(() => {
      reading = null;
      if (ticket === revision) notify();
      schedule(delay);
    });
    return reading;
  }
  async function act(action, value) {
    if (!visible() || model.busy) return;
    if (action === 'open-again') return open(model.state === 'waiting-browser' ? model.attempt?.url : page(model.state === 'forgot' ? 'recovery' : 'acceptance'));
    if (action === 'policy') {
      const base = webUrl(page('acceptance'));
      const policy = (model.status.policies ?? model.status.sync?.policies ?? []).find(entry => entry.id === value);
      const url = policy?.path && webUrl(policy.path, base);
      if (url && base && new URL(url).origin === new URL(base).origin) open(url);
      return;
    }
    stopTimer();
    revision++;
    model.notice = null;
    model.busy = true;
    try {
      if (action === 'forgot') { model.state = 'forgot'; open(page('recovery')); return; }
      if (action === 'back' || action === 'password') { model.state = 'password'; return; } // Back, and the Password choice (its own act)
      if (action === 'phrase') {
        if (model.state === 'approval') await call('cancel-approval');
        model.approval = null;
        model.state = 'phrase';
        return;
      }
      if (action === 'sign-in') {
        const result = await call('sign-in');
        if (disposed) return;
        model.attempt = { url: result.url, attemptId: result.attemptId };
        model.state = 'waiting-browser';
        open(result.url);
        return;
      }
      if (action === 'cancel-sign-in') {
        await call(action, { attemptId: model.attempt?.attemptId });
        model.attempt = null;
        model.state = 'error';
        return;
      }
      if (action === 'request-approval') {
        const result = await call(action);
        if (disposed) return;
        if (['approval-pending','approval-code','approval-approved'].includes(result.state) && !result.stored) {
          model.approval = result; model.state = 'approval'; return;
        }
        if (result.outcome && !result.stored) model.notice = 'approvalEnded';
      } else if (action === 'sign-out') {
        await call(action);
        Object.assign(model, { status: {}, attempt: null, approval: null, state: 'signed-out' });
        return;
      } else if (action === 'cancel-approval') {
        await call(action);
        model.approval = null; model.state = 'password';
      } else if (action === 'unlock' || action === 'recover') {
        try { await call(action, { [action === 'unlock' ? 'password' : 'phrase']: value }); }
        finally { value = null; }
        model.state = 'password';
      } else if (action !== 'retry') return;
      const status = await call('status');
      if (!disposed) apply(status);
    } catch (error) {
      if (disposed) return;
      if (error.code === 'acceptance_required' || error.status === 401 && error.code !== 'invalid_session') {
        try { apply(await call('status')); } catch { model.state = 'error'; }
      } else if (action === 'sign-in') model.state = 'error';
      else model.notice = action === 'unlock' || action === 'recover' ? 'openFailed' : 'actionFailed';
    } finally {
      model.busy = false;
      notify();
      schedule();
    }
  }
  function suspend() { suspended = true; stopTimer(); model.agentsPage?.actions.leave(); }
  return { model, refresh, act, suspend, resume() {
    if (disposed || !active()) return;
    if (suspended) { suspended = false; void refresh(); }
    else schedule();
  }, dispose() { suspend(); model.agentsPage?.actions.dispose(); disposed = true; revision++; model.attempt = null; model.approval = null; model.status = {}; } };
}
