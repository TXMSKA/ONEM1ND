import assert from 'node:assert/strict';
import test from 'node:test';
import { createApi } from '../gui/app/api.mjs';
import { createSettingsAccount, renderSettingsAccount } from '../gui/app/settings-account.mjs';
import { document, nodes } from './add-dom-fixture.mjs';

function fixture(t, respond) {
  const ids = new Set(), opened = [];
  const api = createApi({
    location: { origin: 'http://localhost:9', pathname: '/gui/test/', hash: '#session=fixture' },
    history: { replaceState() {} },
    async fetch(url, options) {
      assert.equal(url, 'http://localhost:9/api/v1/relay-plus');
      assert.equal(options.method, 'POST');
      const id = options.headers['Idempotency-Key'];
      assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      assert.equal(ids.has(id), false);
      ids.add(id);
      const data = await respond(JSON.parse(options.body));
      if (data instanceof Response) return data;
      return Response.json({ contract: 'hivem1nd-gui-v3', data,
        meta: { requestId: id, readAt: '2026-11-24T09:00:00Z', eventCursor: '0', sync: 'local' } });
    },
  });
  const account = createSettingsAccount({ api, openUrl: url => opened.push(url), language: () => 'es' });
  t.after(() => account.dispose());
  return { api, account, opened };
}

test('the browser attempt is reopened or cancelled by its own id, and cancellation offers a fresh attempt', async t => {
  const calls = [];
  const url = 'https://example.test/authorize';
  const { account, opened } = fixture(t, body => {
    calls.push(body);
    if (body.action === 'sign-in') return { state: 'sign-in-pending', url, attemptId: 'attempt' };
    return { state: 'signed-out' };
  });
  account.resume(); await account.refresh();
  await account.act('sign-in');
  assert.equal(account.model.state, 'waiting-browser');
  await account.act('open-again');
  assert.deepEqual(opened, [url, url]);
  await account.act('cancel-sign-in');
  assert.deepEqual(calls.at(-1), { action: 'cancel-sign-in', attemptId: 'attempt' });
  assert.equal(account.model.state, 'error');
  assert.equal(account.model.attempt, null);
});

test('consent opens once in the current language and resumes using check-acceptance', async t => {
  const page = 'https://example.test/es/';
  let resumed = false;
  const calls = [];
  const { account, opened } = fixture(t, body => {
    calls.push(body.action);
    if (body.action === 'check-acceptance') return { resumed };
    return resumed ? { state: 'ready', sync: { state: 'key-required' } }
      : { state: 'acceptance-required', pages: { es: { acceptance: page } }, policies: [{ id: 'terms', path: '/terms' }] };
  });
  account.resume(); await account.refresh();
  assert.equal(account.model.state, 'consent');
  await account.refresh();
  await account.act('policy', 'terms');
  assert.deepEqual(opened, [page, 'https://example.test/terms']);
  resumed = true;
  await account.refresh();
  assert.equal(account.model.state, 'password');
  assert.deepEqual(calls, ['status', 'check-acceptance', 'check-acceptance', 'status']);
});

test('switching from a pending approval to recovery cancels the request before showing the fields', async t => {
  const calls = [];
  const { account } = fixture(t, body => {
    calls.push(body.action);
    if (body.action === 'status') return { state: 'ready', sync: { state: 'key-required' } };
    if (body.action === 'request-approval') return { state: 'approval-pending', expiresAt: 1320000 };
    if (body.action === 'inspect') return { state: 'approval-code', code: 'ABCD EFGH IJKL MNOP' };
    return { state: 'approval-ended' };
  });
  account.resume(); await account.refresh();
  await account.act('request-approval');
  await account.refresh();
  assert.equal(account.model.approval.code, 'ABCD EFGH IJKL MNOP');
  await account.act('phrase');
  assert.equal(account.model.approval, null);
  assert.equal(account.model.state, 'phrase');
  assert.deepEqual(calls, ['status', 'request-approval', 'inspect', 'cancel-approval']);
});

test('a failed unlock never retains the submitted password in the account state or retry map', async t => {
  const secret = 'fixture-secret';
  const { account, api } = fixture(t, body => {
    if (body.action === 'status') return { state: 'ready', sync: { state: 'key-required' } };
    assert.deepEqual(body, { action: 'unlock', password: secret });
    throw new Error('offline');
  });
  account.resume(); await account.refresh();
  await account.act('unlock', secret);
  assert.equal(account.model.notice, 'openFailed');
  assert.equal(account.model.state, 'password');
  assert.equal(JSON.stringify(account.model).includes(secret), false);
  assert.equal(api.uncertain.size, 0);
});

test('an offline retry restores the current profile, and a suspended Settings view cannot send an action', async t => {
  const profile = { displayName: 'Ana', email: 'example@example.test' };
  let offline = false, calls = 0;
  const { account } = fixture(t, () => {
    calls++;
    return offline ? { state: 'offline', sync: { state: 'offline' } }
      : { state: 'ready', accountId: 'a', account: profile, sync: { state: 'ready' } };
  });
  account.resume(); await account.refresh();
  offline = true; await account.refresh();
  assert.equal(account.model.state, 'offline');
  assert.deepEqual(account.model.status.account, profile);
  offline = false; await account.act('retry');
  assert.equal(account.model.state, 'signed-in');
  account.suspend();
  await account.act('sign-out');
  assert.equal(calls, 3);
});

test('a stale status response cannot restore the profile after sign-out', async t => {
  let hold;
  const delayed = new Promise(resolve => { hold = resolve; });
  const { account } = fixture(t, body => body.action === 'status' ? delayed : { state: 'signed-out' });
  account.resume();
  const reading = account.refresh();
  await account.act('sign-out');
  hold({ state: 'ready', account: { email: 'previous@example.test' } });
  await reading;
  assert.equal(account.model.state, 'signed-out');
  assert.deepEqual(account.model.status, {});
});

test('a Cosmic 401 preserves the desktop session while a local 401 invalidates it', async t => {
  let local = false;
  const { account, api } = fixture(t, body => {
    if (body.action === 'status' && !local) return { state: 'authentication-required' };
    return Response.json({ error: { code: local ? 'invalid_session' : 'sign_in_required' } }, { status: 401 });
  });
  account.resume(); await account.refresh();
  await account.act('unlock', 'test');
  assert.equal(account.model.state, 'error');
  assert.equal(api.token, 'fixture');
  local = true;
  await account.refresh();
  assert.equal(api.token, null);
});

test('password and recovery forms clear the live fields before calling the controller', () => {
  for (const state of ['password','phrase']) {
    const values = [], action = state === 'phrase' ? 'recover' : 'unlock';
    const card = renderSettingsAccount(document, 'es', { state }, (name, value) => {
      assert.equal(name, action);
      assert.ok(inputs.every(input => input.value === ''));
      values.push(value);
    });
    const fields = nodes(card);
    const inputs = fields.filter(field => field.tagName === 'INPUT');
    assert.equal(inputs.length, state === 'phrase' ? 24 : 1);
    for (const input of inputs) {
      assert.equal(input.attributes.type, 'password');
      input.value = 'sample';
    }
    fields.find(field => field.attributes?.['data-relay-action'] === action).listeners.click();
    assert.equal(values[0], inputs.map(() => 'sample').join(' '));
  }
});
