// Package P1, Settings in the final shell (board .work/board/frames/dv-kit.mjs:203-209 and dev-r2.mjs 2-5): a rail of five tabs, one block
// per tab and only the chosen one shown; Advanced without Projects, with Content under Service; Devices stays.
import assert from 'node:assert/strict';
import test from 'node:test';
import { text } from '../gui/app/i18n.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

const TABS = ['account', 'devices', 'agents', 'appearance', 'advanced'];
const LABELS = { en: ['Account', 'Devices', 'Agents', 'Appearance', 'Advanced'], es: ['Cuenta', 'Dispositivos', 'Agentes', 'Apariencia', 'Avanzado'] };

function render(tab, language = 'en', extra = {}) {
  const { document } = createDom();
  const links = [{ clusterId: 'c1', title: 'alpha', kind: 'folder', localPath: 'C:\Unity\alpha', available: true }];
  return renderSettings(document, { tab, machine: 'DESKTOP', localMachine: 'DESKTOP', language, canWrite: true, projects: { clusterLinks: links },
    locations: { mind: 'C:\Users\ana\ONEM1ND', staging: 'C:\Users\ana\staging' }, service: { state: 'running', machine: 'DESKTOP', version: '1.0.0' }, ...extra },
  (key, values) => text(language, key, values), {});
}
const shown = panel => panel.querySelectorAll('[data-settings-section]').filter(node => node.getAttribute('hidden') === null).map(node => node.getAttribute('data-settings-section'));

test('Settings has five tabs and one block each, and shows only the chosen tab\'s block', () => {
  for (const language of ['en', 'es']) for (const tab of TABS) {
    const panel = render(tab, language);
    const tabs = panel.querySelectorAll('[data-settings-tab]');
    assert.deepEqual(tabs.map(node => node.getAttribute('data-settings-tab')), TABS);
    assert.deepEqual(tabs.map(node => node.textContent.trim()), LABELS[language]);
    const blocks = panel.querySelectorAll('[data-settings-section]');
    assert.deepEqual(blocks.map(node => node.getAttribute('data-settings-section')), TABS, 'one block per tab, in the order of the rail');
    assert.equal(panel.querySelectorAll('.settings-block').length, 5);
    for (const [index, id] of TABS.entries()) {
      // The tab names its block, the block is headed by the tab's name.
      assert.equal(tabs[index].getAttribute('aria-controls'), blocks[index].getAttribute('id'));
      assert.equal(blocks[index].querySelector('h2').textContent, LABELS[language][index]);
      assert.equal(blocks[index].getAttribute('aria-labelledby'), blocks[index].querySelector('h2').getAttribute('id'));
      assert.equal(tabs[index].getAttribute('aria-current'), id === tab ? 'location' : null);
    }
    assert.deepEqual(shown(panel), [tab], `${language}: only the ${tab} block is shown`);
  }
});

test('the Permissions page belongs to Agents: Agents is the chosen tab and its block is the one shown', () => {
  const panel = render('permissions');
  assert.deepEqual(shown(panel), ['agents']);
  assert.equal(panel.querySelector('[data-settings-tab="agents"]').getAttribute('aria-current'), 'location');
});

test('Advanced has no Projects, and Content sits under Service', () => {
  for (const language of ['en', 'es']) {
    const advanced = render('advanced', language).querySelector('[data-settings-section="advanced"]');
    assert.equal(advanced.querySelector('[data-disclosure="settings-projects"]'), null);
    assert.equal(advanced.querySelector('[data-settings-page="projects"]'), null);
    assert.equal(advanced.querySelector('[data-cluster-link]'), null);
    assert.equal(advanced.querySelector('[data-action="settings-link-folder"]'), null);
    assert.equal(advanced.querySelector('[data-action="settings-tab-projects"]'), null);
    const groups = advanced.querySelector('.settings-groups');
    const order = groups.children.map(node => node.getAttribute('data-settings-group') ?? node.getAttribute('data-disclosure') ?? node.className);
    assert.ok(order.indexOf('locations') >= 0 && order.indexOf('service') > order.indexOf('locations'), `Locations then Service: ${order}`);
    assert.ok(order.indexOf('settings-content') > order.indexOf('service'), `Content comes after Service: ${order}`);
    assert.equal(order.at(-1), 'settings-content', 'Content is the last card of Advanced');
    assert.equal(advanced.querySelector('[data-disclosure="settings-content"]').querySelector('.settings-disclosure-title').textContent, text(language, 'settingsContent'));
    // The service group holds the rows the board draws.
    assert.deepEqual(advanced.querySelector('[data-settings-group="service"]').querySelectorAll('.settings-line').length >= 3, true);
  }
});

test('Devices stays: its tab, its block and its heading are there', () => {
  for (const language of ['en', 'es']) {
    const panel = render('devices', language);
    assert.equal(panel.querySelector('[data-settings-tab="devices"]').textContent.trim(), LABELS[language][1]);
    const block = panel.querySelector('[data-settings-section="devices"]');
    assert.ok(block);
    assert.equal(block.querySelector('h2').textContent, LABELS[language][1]);
    assert.equal(block.getAttribute('hidden'), null);
  }
});

test('Advanced shows Autostart as a word and a button, and a pre-release version as the board writes it (2-5)', async () => {
  const { versionLabel } = await import('../gui/app/settings.mjs');
  assert.equal(versionLabel('1.0.0-beta.1'), '1.0.0 beta');
  assert.equal(versionLabel('1.0.0-rc.1'), '1.0.0 rc');
  assert.equal(versionLabel('1.0.0'), '1.0.0');
  assert.equal(versionLabel(undefined), '');
  for (const language of ['en', 'es']) for (const on of [false, true]) {
    const advanced = render('advanced', language, { service: { state: 'running', machine: 'DESKTOP', version: '1.0.0-beta.1', startWithWindows: on } }).querySelector('[data-settings-section="advanced"]');
    assert.equal(advanced.querySelector('[data-version]').textContent, '1.0.0 beta');
    assert.equal(advanced.querySelector('[data-version]').getAttribute('data-version'), '1.0.0-beta.1');
    const state = advanced.querySelector('[data-start-with-windows]');
    assert.equal(state.getAttribute('data-start-with-windows'), String(on));
    assert.equal(state.textContent, text(language, on ? 'finalOn' : 'finalOff'));
    const button = advanced.querySelector('[data-action="settings-startup"]');
    assert.equal(button.textContent, text(language, on ? 'p1TurnOff' : 'p1TurnOn'));
    assert.equal(advanced.querySelector('input[type="checkbox"]'), null, 'no checkbox: the state is a word');
  }
});
