import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { probeClients } from '../engine/service/adapters.mjs';
import { gitRead } from '../engine/service/cluster-git.mjs';
import { stopService } from '../engine/service/service.mjs';
import { renderDevicesPage } from '../gui/app/devices-view.mjs';
import { openContextMenu } from '../gui/app/hierarchy.mjs';
import { text } from '../gui/app/i18n.mjs';
import { mount, dispose, navigate, renderShell } from '../gui/app/main.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { agentOptions, renderFirstOpen } from '../gui/app/start-api.mjs';
import { loadSnapshot } from '../gui/app/state.mjs';
import { copy, document as wordsDocument, nodes } from './add-dom-fixture.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

const computer = { kind: 'computer', id: 'desk', name: 'MOTHERSHIP', state: 'online', self: true, host: true };
const devices = { items: [computer], counts: { computers: 1, phones: 0 } };
const stamp = '2026-11-25T15:50:00.000Z';

test('repository discovery waits for the native process to close after a timeout or kill error', async t => {
  const child = new EventEmitter();
  let callback;
  const mockExec = t.mock.method(childProcess, 'execFile', (_file, _args, _options, done) => {
    callback = done;
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { mockExec.mock.restore(); syncBuiltinESMExports(); });
  let settled = false;
  const failure = assert.rejects(gitRead('.', ['rev-parse', '--show-toplevel'], {
    deadline: Date.now() + 50, allowMissing: true,
  }), { code: 'git_unavailable' }).finally(() => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 75));
  const settledAtDeadline = settled;
  callback(Object.assign(new Error('kill failed'), { code: 'EPERM' }), '', '');
  await new Promise(setImmediate);
  const settledAtError = settled;
  child.emit('close', 1, null);
  await failure;
  assert.deepEqual([settledAtDeadline, settledAtError], [false, false]);
});

test('a timed-out client version probe waits for process exit', async t => {
  const killed = Promise.withResolvers();
  const child = Object.assign(new EventEmitter(), { kill() { killed.resolve(); return true; } });
  const mockSpawn = t.mock.method(childProcess, 'spawn', () => child);
  syncBuiltinESMExports();
  t.after(() => { mockSpawn.mock.restore(); syncBuiltinESMExports(); });
  let nextClient = false;
  const missing = path.join(import.meta.dirname, 'absent-r7-agent');
  const env = { PATH: '', HOME: missing, USERPROFILE: missing, LOCALAPPDATA: missing, ONEM1ND_CURSOR: process.execPath,
    get LYRA_HOME() { nextClient = true; return missing; } };
  const reports = probeClients({ env, spawnVersion: true });
  await killed.promise;
  await new Promise(setImmediate);
  const advancedBeforeExit = nextClient;
  child.emit('error', Object.assign(new Error('kill failed'), { code: 'EPERM' }));
  await new Promise(setImmediate);
  const advancedOnError = nextClient;
  child.emit('exit', null, 'SIGKILL');
  child.emit('close', null, 'SIGKILL');
  assert.equal((await reports).cursor.version, null);
  assert.equal(nextClient, true);
  assert.deepEqual([advancedBeforeExit, advancedOnError], [false, false]);
});

test('Windows process proof keeps a same-name app shell and its sockets', { skip: process.platform !== 'win32' }, t => {
  let source;
  try { source = readFileSync(new URL('../.tmp/qa-candidate/r7/desktop/drive.mjs', import.meta.url), 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return t.skip('Desktop QA driver absent'); throw error; }
  const script = /const script = String\.raw\x60([\s\S]*?)\x60;/.exec(source);
  assert.ok(script);
  const fixture = `
$env:QA_DRIVER='40000001'
$env:QA_IDS='40000002,40000003'
$env:QA_ROOT='unused'
function Get-CimInstance {
  foreach ($r in @(@($PID,40000001,3,'powershell'),@(40000001,40000002,2,'node'),@(40000002,0,1,'bash.exe'),@(40000003,40000004,4,'bash.exe'))) {
    [pscustomobject]@{ProcessId=$r[0]; ParentProcessId=$r[1]; CreationDate=$r[2]; Name=$r[3]; CommandLine='fixture'}
  }
}
function Get-NetTCPConnection {
  foreach ($owner in @(40000002,40000003)) { [pscustomobject]@{OwningProcess=$owner; State='Listen'} }
}
function Get-NetUDPEndpoint {}
`;
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const result = childProcess.spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(fixture + script[1], 'utf16le').toString('base64')], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const evidence = JSON.parse(result.stdout);
  assert.deepEqual(evidence.errors, []);
  assert.deepEqual(evidence.processes.map(row => row.ProcessId), [40000003]);
  assert.deepEqual(evidence.tcp.map(row => row.OwningProcess), [40000003]);
});

test('service shutdown waits for agent discovery and the repository scan it starts', async () => {
  const refresh = Promise.withResolvers();
  const scan = Promise.withResolvers();
  const events = [];
  const runtime = {
    releaseStartup() {}, clientRecords: [], paths: { machine: 'TEST' },
    startedAt: new Date(0).toISOString(), now: () => 0,
    settingsOwner: { refreshing: refresh.promise }, origin: {},
    pulse: {
      beat: async () => { throw Error('Offline fixture'); },
      close: () => { events.push('close'); return {}; },
    },
  };
  const stopped = stopService({ runtime, options: { paths: { lockFile: path.join(import.meta.filename, 'service.lock') } }, nonce: 'test' });
  await new Promise(setImmediate);
  assert.deepEqual(events, []);
  runtime.settingsOwner.discoverySaved = scan.promise;
  refresh.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(events, []);
  scan.resolve();
  assert.equal((await stopped).stopped, true);
  assert.deepEqual(events, ['close']);
});

async function shell(t, language) {
  const { document, host } = createDom({ width: 1440, language });
  document.body = host;
  document.documentElement.dataset = {};
  const query = host.querySelector.bind(host);
  host.querySelector = selector => {
    const insideMenu = selector.match(/^(\[data-device-menu="[^"]+"\]) button:not\(\[disabled\]\)$/);
    return insideMenu ? query(insideMenu[1])?.querySelectorAll('button').find(button => button.getAttribute('disabled') === null) : query(selector);
  };
  document.querySelector = selector => host.querySelector(selector);
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    const append = node.append.bind(node);
    node.append = (...children) => append(...children.map(child => typeof child === 'string' ? document.createTextNode(child) : child));
    return node;
  };
  const view = { mind: { machine: computer.name }, units: [], settings: {}, counts: {} };
  const app = await mount(host, {
    location: new URL('https://example.invalid/gui/fixture'), history: { replaceState() {} },
    fetch: async url => {
      const path = new URL(url).pathname;
      const data = path.endsWith('/devices') ? devices : path.endsWith('/view') ? view : {};
      return Response.json({ contract: 'hivem1nd-gui-v3', data, meta: { requestId: 'test', readAt: stamp, eventCursor: '1', sync: 'local' } });
    },
  });
  t.after(() => dispose(app));
  Object.assign(app, { layout: 'desktop', language });
  app.api.token = 'fixture';
  Object.assign(app.store, { audience: 'desktop', capabilities: ['layout.write', 'home.manage'], view });
  renderShell(app);
  return { app, host, document };
}

for (const language of ['en', 'es']) {
  test(language + ' footer uses the first view read before presentation arrives', async t => {
    const { app, host } = await shell(t, language);
    assert.ok(!host.querySelector('.foot-read'));
    await loadSnapshot(app.store, app.api);
    renderShell(app);
    const local = new Intl.DateTimeFormat(language, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(stamp));
    assert.equal(host.querySelector('.foot-read').textContent, (language === 'en' ? 'Updated ' : 'Actualizado a las ') + local);
  });

  test(language + ' empty Pending menu has an accessible count and no badge', async t => {
    const { host } = await shell(t, language);
    host.querySelector('[data-action="bar-more"]').fire('click');
    const item = host.querySelector('[data-action="context-waiting"]');
    assert.equal(item.getAttribute('aria-label'), language === 'en' ? 'Pending 0' : 'Pendientes 0');
    assert.ok(!item.querySelector('.context-badge'));
  });
}

for (const change of ['rail', 'mode', 'language']) {
  test('device menu closes on a ' + change + ' change', async t => {
    const { app, host } = await shell(t, 'en');
    app.settingsState = { tab: 'devices', loaded: true, machine: computer.name, localMachine: computer.name };
    app.devicesUi = { data: devices };
    navigate(app, 'settings', change === 'rail' ? 'devices' : undefined);
    host.querySelector('[data-device-more="desk"]').fire('click');
    renderShell(app);
    assert.ok(host.querySelector('[data-device-menu="desk"]'));
    if (change === 'mode') {
      navigate(app, 'map');
      navigate(app, 'settings');
    } else if (change === 'rail') {
      host.querySelector('[data-settings-tab="appearance"]').fire('click');
      assert.equal(host.querySelector('[data-settings-tab="appearance"]').getAttribute('aria-current'), 'location');
      assert.ok(!host.querySelector('[data-device-menu]'));
      host.querySelector('[data-settings-tab="devices"]').fire('click');
      await app.devicesUi.loading;
    } else {
      app.language = 'es';
      renderShell(app);
    }
    assert.ok(host.querySelector('[data-device-more="desk"]'));
    assert.ok(!host.querySelector('[data-device-menu]'));
  });
}

const styles = readFileSync(new URL('../gui/app/styles.css', import.meta.url), 'utf8');

for (const language of ['en', 'es']) {
  for (const width of [1440, 1024, 390]) {
    test(`device name has priority over badges and unused actions at ${width}px (${language})`, () => {
      const { document } = createDom({ width, language });
      const local = { id: 'desk', kind: 'computer', name: 'MOTHERSHIP', self: true, host: true, state: 'online' };
      const page = renderDevicesPage(document, { language, items: [local], counts: { computers: 1 }, canManage: true });
      const row = page.querySelector('[data-device="desk"]');
      assert.equal(row.querySelector('.dv-name').textContent, local.name);
      assert.deepEqual(row.querySelectorAll('.dv-tag').map(tag => tag.textContent),
        language === 'es' ? ['Anfitriona', 'Este dispositivo'] : ['Host', 'This device']);
      assert.equal(row.querySelector('.dv-act').children.length, 0);
      assert.match(styles, /\.dv-list:not\(:has\(\.dv-act > button\)\) \.dv-act\s*\{\s*display:\s*none/);
      assert.match(styles, /\.settings-panel \.dv-n\s*\{[^}]*flex-wrap:\s*wrap/);
      if (width === 390) {
        assert.match(styles, /@media \(max-width: 760px\)\s*\{\s*\.dv-list > \.dv-row\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\) auto/);
        assert.match(styles, /\.dv-list \.dv-state\s*\{[^}]*grid-row:\s*2/);
      }
    });
  }
}

test('mixed context menu labels reserve the icon position without adding a spoken or visible icon', () => {
  const { document, host } = createDom();
  document.body = host;
  const create = { id: 'new', glyph: 'plus', label: 'New' }, fit = { id: 'fit', label: 'Fit' };
  const { menu, close } = openContextMenu(document, { items: [fit, create] });
  const empty = menu.querySelector('[data-action="context-fit"]');
  const glyph = menu.querySelector('[data-action="context-new"]').children[0];
  assert.equal(glyph.getAttribute('class'), 'icon');
  assert.equal(empty.querySelector('.icon'), null);
  assert.equal(empty.textContent, 'Fit');
  assert.match(styles, /\.context-item \.icon, \.context-item::before\s*\{[^}]*width:\s*16px;[^}]*margin-right:\s*12px/);
  assert.match(styles, /\.context-menu:has\(\.context-item > \.icon\) \.context-item:not\(:has\(> \.icon\)\)::before\s*\{\s*content:\s*""/);
  close();
  const plain = openContextMenu(document, { items: [fit] });
  assert.equal(plain.menu.querySelector('.icon'), null);
  plain.close();
});

for (const [language, local, picker] of [
  ['en', 'this device', 'Device'],
  ['es', 'este dispositivo', 'Dispositivo'],
]) {
  test(language + ' uses one name for the local computer in Overseer setup and Devices', () => {
    const options = agentOptions({ language, items: [{ id: 'lyra', found: true }] });
    const setup = renderFirstOpen(wordsDocument, { language, options }, {});
    const settings = renderSettings(wordsDocument, {
      tab: 'devices', language, machine: 'MOTHERSHIP', localMachine: 'MOTHERSHIP',
      machineMenu: true, machines: [{ id: 'MOTHERSHIP', answers: true }],
      devices: { language, items: [{ id: 'MOTHERSHIP', name: 'MOTHERSHIP', kind: 'computer', self: true, host: true, state: 'online' }],
        counts: { computers: 1, phones: 0 } },
    }, (key, values) => text(language, key, values), {});
    const by = (root, attribute, value) => nodes(root).find(node => node.getAttribute(attribute) === value);
    const paragraphs = nodes(setup).filter(node => node.className === 'o-pick-b');
    assert.equal(paragraphs.length, 2);
    for (const paragraph of paragraphs) assert.ok(copy(paragraph).includes(local), copy(paragraph));
    assert.ok(copy(by(setup, 'data-onboarding-option', 'lyra')).includes(local));
    assert.equal(by(settings, 'data-device-tag', 'me').textContent.toLowerCase(), local);
    assert.equal(by(settings, 'data-action', 'settings-machine').getAttribute('aria-label'), picker + ': MOTHERSHIP, ' + local);
    assert.equal(copy(by(settings, 'data-machine-choice', 'MOTHERSHIP')), 'MOTHERSHIP, ' + local);
  });
}
