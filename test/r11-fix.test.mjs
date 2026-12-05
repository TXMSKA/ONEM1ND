import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createSetupSession } from '../engine/setup.mjs';
import { stubAclRunner } from '../engine/service/security.mjs';
import { createMap, renderMap } from '../gui/app/map.mjs';
import { createStore } from '../gui/app/state.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

test('the application shell loads the local Account styles directly', async () => {
  const shell = new URL('../gui/app/index.html', import.meta.url);
  const html = await readFile(shell, 'utf8');
  const links = [...html.matchAll(/<link\s+rel="stylesheet"\s+href="\/app\/([^"]+)"/g)];
  const sheets = await Promise.all(links.map(([, file]) => readFile(new URL(file, shell), 'utf8')));
  assert.ok(sheets.some(css => css.includes('.relay-account-row {')));
});

test('canvas activity follows the viewer language and preserves authored context', () => {
  const { document, host } = createDom();
  const store = createStore();
  store.settings = { settings: { language: 'en' } };
  store.viewer = { language: 'es' };
  for (const [id, context] of [['root:one', 'Ready.'], ['root:two', 'Status from the author.']]) {
    store.indexes.units.set(id, { id, role: 'executor', status: 'idle', context });
  }
  store.indexes.groups.set('team', { id: 'team', title: 'Team', members: ['root:one', 'root:two'], link: { kind: 'none' } });
  const map = createMap({ store });
  const activities = () => host.querySelectorAll('.canvas-activity').map(node => node.textContent);
  renderMap(document, host, map);
  assert.deepEqual(activities(), ['Listo.', 'Status from the author.']);
  store.viewer.language = null;
  renderMap(document, host, map);
  assert.deepEqual(activities(), ['Ready.', 'Status from the author.']);
});

test('the Spanish wizard lists its steps once and names the failed start phase in Spanish', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'r11-install-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const kitPath = path.join(root, 'kit'), homeDir = path.join(root, 'home'), mindPath = path.join(root, 'mind');
  await mkdir(kitPath);
  await mkdir(homeDir);
  await writeFile(path.join(kitPath, 'package.json'), JSON.stringify({ name: 'onem1nd', version: '1.0.0', files: ['rules.md', 'files.md'] }));
  for (const name of ['rules.md', 'files.md']) await writeFile(path.join(kitPath, name), 'Fixture.\n');
  const options = { kitPath, homeDir, mindPath, cosmicPath: path.join(root, 'Cosmic'), hostname: 'TESTBOX',
    language: 'es', env: { PATH: '' }, aclRunner: stubAclRunner(), oneScreenInstall: true, serviceSetup: true,
    serviceDryRun: false, serviceProtect: false, serviceStart: async () => { throw new Error('service_unavailable'); } };
  const session = await createSetupSession(options);
  const step = await session.answer({ mindPath });
  assert.equal(step.title, 'Instalando');
  assert.equal(step.description, '');
  assert.ok(step.progress.some(row => row.id === 'start'));
  await session.answer({ confirm: true });
  const result = await session.install();
  assert.equal(result.service.phase, 'start');
  const failed = await session.getStep();
  assert.equal(failed.failure.headline, 'No se pudo completar la fase de inicio del servicio.');
  const record = path.join(session.localDirectory(), 'setup.json');
  const checkpoint = JSON.parse(await readFile(record, 'utf8'));
  checkpoint.error.message = 'No se pudo completar la fase start del servicio.';
  await writeFile(record, JSON.stringify(checkpoint));
  const resumed = await createSetupSession(options);
  assert.equal((await resumed.getStep()).failure.headline, failed.failure.headline);
});

test('Settings orders the local device first and mixes paired phones with joined computers', async () => {
  const { settingsDevices } = await import('../gui/app/devices-view.mjs');
  const items = [
    { id: 'desk', self: true }, { id: 'laptop', joinedAt: '2026-11-24T12:00:00Z' },
    { id: 'office', joinedAt: '2026-11-25T12:00:00Z' }, { id: 'phone', pairedAt: '2026-11-24T18:00:00Z' },
  ];
  assert.deepEqual(settingsDevices(items).map(row => row.id), ['desk', 'laptop', 'phone', 'office']);
  assert.deepEqual(items.map(row => row.id), ['desk', 'laptop', 'office', 'phone']);
});

test('Settings password recovery marks the browser action and returns with a plain Back control', async () => {
  const { renderSettingsAccount } = await import('../gui/app/settings-account-view.mjs');
  for (const lang of ['en', 'es']) {
    const { document } = createDom();
    const password = renderSettingsAccount(document, lang, { state: 'password' });
    assert.ok(password.querySelector('[data-relay-action="forgot"]').querySelector('svg'));
    const forgot = renderSettingsAccount(document, lang, { state: 'forgot' });
    const back = forgot.querySelector('[data-relay-action="back"]');
    assert.equal(back.textContent, lang === 'es' ? 'Volver' : 'Back');
    assert.ok(!back.className.split(' ').includes('btn'));
  }
});

test('phone thumbnail status can grow beyond the fixed picture height', async () => {
  const css = await readFile(new URL('../gui/app/styles.css', import.meta.url), 'utf8');
  const phoneCell = css.match(/\.shell\[data-layout="phone"\] \.gallery-cell\s*\{([^}]+)\}/)?.[1];
  assert.ok(phoneCell);
  assert.doesNotMatch(phoneCell, /(?:^|;)\s*height:\s*\d/);
  assert.match(css, /\.gallery-cell:has\(\.gallery-placeholder\)\s*\{[^}]*height:\s*auto/);
});
