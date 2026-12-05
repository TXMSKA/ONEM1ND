import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { join } from 'node:path';
import { createApi } from '../gui/app/api.mjs';
import { createSettingsAccount } from '../gui/app/settings-account.mjs';
import { composeCore } from '../engine/service/service.mjs';
import { makeCoreFixture, dispose as disposeFixture } from './core-fixture.mjs';
import { deviceRow, settingsDevices } from '../gui/app/devices-view.mjs';
import { text } from '../gui/app/i18n.mjs';
import { dispose, mount, navigate } from '../gui/app/main.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

const sections = ['account', 'devices', 'agents', 'appearance', 'advanced'];

test('Settings sign-in starts the internet feed across restarts and sign-out stops it across restarts', async t => {
  const fixture = await makeCoreFixture();
  fixture.paths.origin = join(fixture.root, 'mirror');
  const feedEvents = new EventEmitter();
  let feeds = 0, activeFeeds = 0, core, account, browser;
  async function quantum(url, { signal, method }) {
    switch (url.pathname) {
      case '/v1/oauth/token':
        return Response.json({ accessToken: 'a'.repeat(43), refreshToken: 'r'.repeat(43), expiresIn: 900,
          account_id: 'fixture-account', deviceId: 'fixture-device' });
      case '/v1/me': return Response.json({ accountId: 'fixture-account', plans: [], devices: [] });
      case '/v1/bootstrap': return Response.json({ capabilities: { relayPlus: true }, after: null });
      case '/v1/usage': return Response.json({ usedBytes: 0, poolBytes: 1024 });
      case '/v1/datasets/hivem1nd': return Response.json({ id: 'hivem1nd' });
      case '/v1/datasets/hivem1nd/objects': return Response.json({ objects: [], after: null });
      case '/v1/oauth/revoke': return Response.json({ success: true });
      case '/v1/changes':
        feeds++; activeFeeds++;
        feedEvents.emit('connected');
        return new Promise((_, reject) => signal.addEventListener('abort', () => {
          activeFeeds--; reject(signal.reason);
        }, { once: true }));
      default:
        if (method === 'PUT' && url.pathname.startsWith('/v1/datasets/hivem1nd/objects/')) return Response.json({ success: true });
        return Response.json({ error: { code: 'not_found' } }, { status: 404 });
    }
  }
  async function open() {
    core = await composeCore({ ...fixture, projects: [], clients: [], originKind: 'folder', deferSync: true,
      aclRunner: fixture.store.aclRunner, relayPlus: { enabled: false, mindId: 'fixture', fetch: quantum,
        baseUrl: 'https://cosmic.example.test', accountKeyStore: { readAccountKey: async () => Buffer.alloc(32, 1) } } });
    const location = new URL('http://127.0.0.1:' + core.http.port + '/gui/test/');
    const api = createApi({ location, history: { replaceState() {} }, fetch });
    api.token = core.credentials.issue({ audience: 'desktop', capabilities: ['home.manage'] }).token;
    account = createSettingsAccount({ api, openUrl: value => { browser = new URL(value); } });
    account.resume();
    await account.refresh();
  }
  async function close() {
    account?.dispose();
    if (core) { await core.http.close(); core = null; }
  }
  async function expectFeed() {
    if (!activeFeeds) await once(feedEvents, 'connected', { signal: AbortSignal.timeout(10000) });
    assert.equal(activeFeeds, 1);
  }
  t.after(async () => { try { await close(); } finally { await disposeFixture(fixture); } });
  await open();
  assert.equal(account.model.state, 'signed-out');
  assert.equal(feeds, 0);
  await account.act('sign-in');
  assert.equal(account.model.state, 'waiting-browser');
  const callback = new URL(browser.searchParams.get('redirectUri'));
  callback.searchParams.set('state', browser.searchParams.get('state'));
  callback.searchParams.set('code', 'c'.repeat(43));
  assert.equal((await fetch(callback)).status, 200);
  await expectFeed();
  await close();
  assert.equal(activeFeeds, 0);
  await open();
  await expectFeed();
  assert.equal(account.model.state, 'signed-in');
  await account.act('sign-out');
  assert.equal(account.model.state, 'signed-out');
  assert.equal(activeFeeds, 0);
  await close();
  await open();
  assert.equal(account.model.state, 'signed-out');
  assert.equal(feeds, 2);
});
const names = {
  en: ['Account', 'Devices', 'Agents', 'Appearance', 'Advanced'],
  es: ['Cuenta', 'Dispositivos', 'Agentes', 'Apariencia', 'Avanzado'],
};

test('a reattached viewer waits through a missed read and a cold offline viewer shows only available details', async t => {
  let reply = { state: 'signed-out', signInPending: true };
  const api = createApi({ location: new URL('https://fixture.example/gui/test/'), history: { replaceState() {} },
    fetch: async () => {
      if (reply === null) throw Error('Fixture disconnected');
      return Response.json({ contract: 'hivem1nd-gui-v3', data: reply,
        meta: { requestId: 'fixture', readAt: '2026-11-25T09:11:00Z', eventCursor: '0', sync: 'local' } });
    } });
  api.token = 'fixture';
  const viewer = createSettingsAccount({ api });
  t.after(() => viewer.dispose());
  viewer.resume();
  await viewer.refresh();
  assert.equal(viewer.model.state, 'waiting-browser');
  assert.equal(viewer.model.attempt, null);
  const waiting = section(settings('en', { account: viewer.model }), 'account');
  assert.equal(waiting.querySelector('[data-relay-action="open-again"]'), null);
  assert.ok(waiting.querySelector('[data-relay-action="cancel-sign-in"]').getAttribute('disabled') !== null);
  reply = null;
  await viewer.refresh();
  assert.equal(viewer.model.state, 'waiting-browser');
  reply = { state: 'signed-out', signInPending: false };
  await viewer.refresh();
  assert.equal(viewer.model.state, 'error');
  reply = { state: 'signed-out', signInPending: true };
  await viewer.refresh();
  assert.equal(viewer.model.state, 'waiting-browser');
  reply = { state: 'ready', sync: { state: 'ready' } };
  await viewer.refresh();
  assert.equal(viewer.model.state, 'signed-in');
  viewer.dispose();
  reply = { state: 'offline', sync: { state: 'offline' } };
  const cold = createSettingsAccount({ api });
  t.after(() => cold.dispose());
  cold.resume();
  await cold.refresh();
  const offline = section(settings('en', { account: cold.model }), 'account');
  assert.equal(cold.model.state, 'offline');
  assert.ok(offline.textContent.includes('The service cannot be reached'));
  assert.equal(offline.querySelector('progress'), null);
  assert.doesNotMatch(offline.textContent, /Relay\+ included|used|Today at/);
});

const items = [
  { id: 'desk', name: 'Desk', kind: 'computer', state: 'online', self: true, host: true, sessions: 2 },
  { id: 'mobile', name: 'Mobile', kind: 'phone', state: 'connected', browser: 'Chrome' },
  { id: 'laptop', name: 'Laptop', kind: 'computer', state: 'offline' },
  ...['Studio', 'Workshop', 'Office', 'Travel', 'Tablet'].map(name => ({
    id: name.toLowerCase(), name, kind: 'computer', state: 'online',
  })),
];

test('Settings merges account devices with local devices without inventing presence or management controls', () => {
  const local = [{ ...items[0], machine: 'Desk' }, items[1], { ...items[2], machine: 'Laptop' }];
  const lastSeenAt = '2026-11-25T08:40:00Z';
  const status = { deviceId: 'remote-self', devices: [
    { id: 'remote-self', name: 'Desk account alias' },
    { id: 'remote-laptop', computerId: 'Laptop', name: 'Laptop account alias' },
    { id: 'mobile', name: 'Mobile account alias' },
    { id: 'revoked', name: 'Retired', revokedAt: lastSeenAt },
    { id: 'remote-tablet', name: 'Tablet', lastSeenAt },
  ] };
  const merged = settingsDevices(local, status);
  assert.deepEqual(merged.map(device => device.id), ['desk', 'mobile', 'laptop', 'remote-tablet']);
  assert.deepEqual(merged.slice(0, 3), local);
  assert.equal(local.length, 3);
  const external = merged.at(-1);
  assert.equal(external.name, 'Tablet');
  const row = deviceRow(external, { language: 'en' });
  assert.equal(row.state, null);
  assert.equal(row.action, null);
  assert.deepEqual(row.menu, []);
  assert.ok(row.sub.includes('Last seen'));
});

test('Settings without permission to manage the home network makes no Relay+ request and exposes no enabled account action', async t => {
  const { host, document } = createDom({ width: 1440 });
  document.body = host;
  document.documentElement.dataset = {};
  document.querySelector = selector => host.querySelector(selector);
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    const append = node.append.bind(node);
    node.append = (...children) => append(...children.map(child => typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  };
  const requests = [];
  const app = await mount(host, {
    location: new URL('https://example.invalid/gui/fixture'), history: { replaceState() {} },
    fetch: async url => {
      const path = new URL(url).pathname;
      requests.push(path);
      const data = path.endsWith('/devices') ? { items: [] } : {};
      return Response.json({ contract: 'hivem1nd-gui-v3', data,
        meta: { requestId: 'fixture', readAt: '2026-11-25T09:11:00Z', eventCursor: '1', sync: 'local' } });
    },
  });
  t.after(() => dispose(app));
  app.api.token = 'fixture';
  app.layout = 'desktop';
  app.settingsState = { machine: 'Desk', localMachine: 'Desk', loaded: true };
  Object.assign(app.store, { audience: 'desktop', capabilities: ['read', 'settings.write'],
    view: { mind: { machine: 'Desk' }, units: [], settings: {}, counts: {} } });
  navigate(app, 'settings');
  await new Promise(setImmediate);
  const account = section(host, 'account');
  assert.deepEqual(requests.filter(path => path.endsWith('/relay-plus')), []);
  assert.ok(account.querySelectorAll('[data-relay-action]').every(button => button.disabled || button.getAttribute('disabled') !== null));
});

function settings(language, { count = 1, account, actions = {} } = {}) {
  const { document, host } = createDom({ language });
  const devices = items.slice(0, count);
  const folder = 'C:/Settings-test/M1ND';
  const model = {
    language, machine: 'Desk', localMachine: 'Desk', canWrite: true, canManage: true, account,
    locations: { mind: folder, staging: 'C:/Settings-test/staging' },
    agents: { items: [{ id: 'codex', name: 'Codex', found: true, mode: 'auto', cli: { state: 'connected' } }] },
    devices: {
      language, canManage: true, items: devices, folder,
      counts: { phones: devices.filter(row => row.kind === 'phone').length, computers: devices.filter(row => row.kind === 'computer').length },
    },
  };
  host.append(renderSettings(document, model, (key, values) => text(language, key, values), actions));
  return host;
}

function section(host, name) {
  const node = host.querySelector(`[data-settings-section="${name}"]`);
  assert.ok(node, `Missing Settings section ${name}`);
  return node;
}

const accountViews = [
  ['signed-out', ['Cosmic account', 'Signed out', 'Sign in'], ['Cuenta de Cosmic', 'Sin sesión', 'Iniciar sesión']],
  ['waiting-browser', ['Waiting for the browser', 'Cancel', 'Open again'], ['Esperando al navegador', 'Cancelar', 'Reabrir']],
  ['consent', ['Paused', 'Terms', 'Privacy'], ['En pausa', 'Términos', 'Privacidad']],
  ['password', ['Data locked', 'Cosmic password', 'Forgot password?', 'Open data'], ['Datos bloqueados', 'Contraseña de Cosmic', '¿Contraseña olvidada?', 'Abrir datos']],
  ['forgot', ['Setting a new password', 'Open again', 'Back'], ['Creando una contraseña nueva', 'Reabrir', 'Volver']],
  ['approval', ['Waiting for approval', 'Cancel', 'Use phrase'], ['Esperando la aprobación', 'Cancelar', 'Usar frase']],
  ['phrase', ['Recovery phrase', 'Enter the 24 words', 'Open data'], ['Frase de recuperación', 'Ingresar las 24 palabras', 'Abrir datos']],
  ['signed-in', ['Connected', 'Relay+ included', 'Last sync', 'Up to date'], ['Conectado', 'Relay+ incluido', 'Última sincronización', 'Al día']],
  ['read-only', ['Local network only', 'No sync over the internet', 'This plan does not include Relay+. Devices on the same local network keep syncing.'],
    ['Solo red local', 'Sin sincronización por internet', 'Este plan no incluye Relay+. Los dispositivos de la misma red local se siguen sincronizando.']],
  ['offline', ['Offline', 'The service cannot be reached', 'Not syncing', 'Retry'], ['Sin conexión', 'No se puede acceder al servicio', 'Sin sincronizar', 'Reintentar']],
  ['error', ['Sign-in did not finish', 'Try again'], ['No se pudo iniciar sesión', 'Reintentar']],
];

function accountModel(state) {
  const pages = {
    acceptance: 'https://cosmic.example/account/acceptance', recovery: 'https://cosmic.example/account/recovery',
  };
  return {
    state,
    status: {
      account: { displayName: 'Test Reader', email: 'reader@example.test' },
      plans: [{ key: 'insider', product: 'ONEM1ND', tier: 'insider', label: 'Insider' }],
      usage: { usedBytes: 38 * 1024 ** 2, poolBytes: 1024 ** 3 },
      lastSync: '2026-11-25T09:11:00Z', pages: { en: pages, es: pages },
      sync: {
        state: state === 'signed-in' ? 'ready' : state === 'offline' ? 'offline' : 'key-required',
        methods: { password: true, approval: true, phrase: true },
      },
      policies: [{ id: 'terms', path: '/terms/' }, { id: 'privacy', path: '/privacy/' }],
    },
    attempt: { url: 'https://cosmic.example/account/sign-in?device=sample', attemptId: 'example' },
    approval: { code: 'K4TN 7QJX 2PSD MV6A', expiresAt: Date.now() + 540_000 },
  };
}

for (const language of ['en', 'es']) {
  const en = language === 'en';

  test(`${language} Settings opens on Account with all five sections in rail order`, () => {
    let folderChanges = 0;
    const host = settings(language, { actions: { devices: { onChangeFolder: () => { folderChanges++; } } } });
    const rail = host.querySelectorAll('[data-settings-tab]');
    assert.deepEqual(rail.map(node => node.dataset.settingsTab), sections);
    assert.deepEqual(rail.map(node => node.textContent), names[language]);
    assert.deepEqual(rail.filter(node => node.getAttribute('aria-current') === 'location').map(node => node.dataset.settingsTab), ['account']);
    assert.deepEqual(host.querySelectorAll('[data-settings-section]').map(node => node.dataset.settingsSection), sections);
    assert.ok(section(host, 'account').textContent.includes(en ? 'Sync' : 'Sincronización'));
    // Board change (P13 follow-up): Settings, Agents names a provider as the board does (P12): "OpenAI", not "Codex".
    assert.ok(section(host, 'agents').textContent.includes('OpenAI'));
    assert.deepEqual(section(host, 'appearance').querySelectorAll('.look-preview').map(node => node.getAttribute('data-look')),
      ['modern', 'high-contrast', 'terminal', 'nocturne', 'nebula', 'txmska', 'coffee-cat', 'ntk']);
    const advanced = section(host, 'advanced');
    assert.ok(advanced.textContent.includes(en ? 'Locations' : 'Ubicaciones'));
    const folder = advanced.querySelector('[data-mind-folder]');
    assert.ok(folder.textContent.includes('C:/Settings-test/M1ND'));
    assert.equal(folder.querySelector('button').textContent, en ? 'Change' : 'Cambiar');
    folder.querySelector('button').fire('click');
    assert.equal(folderChanges, 1);
    assert.ok(advanced.textContent.includes(en ? 'Service' : 'Servicio'));
    assert.equal(section(host, 'devices').querySelector('[data-mind-folder]'), null);
  });

  for (const [state, english, spanish] of accountViews) {
    test(`${language} Account shows the ${state} card under Sync`, () => {
      const account = accountModel(state);
      const submitted = [];
      const host = settings(language, { account, actions: { onAccountAction: (...args) => submitted.push(args) } });
      const card = section(host, 'account').querySelector(`[data-relay-state="${state}"]`);
      assert.ok(card, `Missing Relay+ state ${state}`);
      for (const label of en ? english : spanish) assert.ok(card.textContent.includes(label), label);
      if (state === 'waiting-browser') assert.ok(card.textContent.includes(account.attempt.url));
      if (state === 'approval') assert.ok(card.textContent.replace(/\s/g, '').includes(account.approval.code.replace(/\s/g, '')));
      if (['read-only', 'offline', 'signed-in'].includes(state)) {
        assert.ok(card.textContent.includes(account.status.account.displayName));
        assert.ok(card.textContent.includes(account.status.account.email));
        assert.ok(card.textContent.includes('Insider'));
        assert.ok(card.textContent.includes(en ? 'Sign out' : 'Cerrar sesión'));
      }
      if (state === 'signed-in') {
        assert.ok(card.textContent.includes(en ? '38 MB of 1 GB used' : '38 MB de 1 GB usados'));
        const meter = card.querySelector('progress');
        assert.equal(Number(meter.getAttribute('value')), account.status.usage.usedBytes);
        assert.equal(Number(meter.getAttribute('max')), account.status.usage.poolBytes);
      }
      if (state === 'password' || state === 'phrase') {
        const inputs = card.querySelectorAll('input');
        assert.equal(inputs.length, state === 'phrase' ? 24 : 1);
        assert.ok(inputs.every(input => input.type === 'password' || input.getAttribute('type') === 'password'));
        const values = inputs.map((_, index) => 'sample' + index);
        const submit = card.querySelector('form');
        submit.fire('submit');
        assert.deepEqual(submitted, [], 'an incomplete form keeps its contents local');
        inputs.forEach((input, index) => { input.value = values[index]; });
        submit.fire('submit');
        assert.deepEqual(submitted, [[state === 'phrase' ? 'recover' : 'unlock', values.join(' ')]]);
        assert.ok(inputs.every(input => input.value === ''), 'submitted credentials are cleared');
        assert.ok(!JSON.stringify(account).includes(values[0]), 'credentials do not enter the Settings model');
      }
    });
  }

  for (const count of [1, 3, 8]) {
    test(`${language} the board's ${count}-device list identifies this device once and keeps its status out of the details`, () => {
      const host = settings(language, { count });
      const devices = section(host, 'devices');
      assert.equal(devices.querySelectorAll('[data-devices]').length, 1);
      const rows = devices.querySelectorAll('[data-device]');
      assert.deepEqual(rows.map(node => node.dataset.device), items.slice(0, count).map(row => row.id));
      assert.ok(devices.querySelector('[data-devices-count]').textContent.includes(String(count)));
      assert.equal(rows[0].querySelector('[data-device-tag="me"]').textContent.toLowerCase(), en ? 'this device' : 'este dispositivo');
      assert.match(rows[0].querySelector('.dv-sub').textContent, en ? /^Computer\W+2 sessions running$/i : /^Computadora\W+2 sesiones en curso$/i);
      assert.doesNotMatch(devices.textContent, /Computers|Computadoras/);
      assert.equal(section(host, 'account').querySelector('[data-device]'), null);
    });
  }
}
