import assert from 'node:assert/strict';
import test from 'node:test';
import { renderDevicesPage } from '../gui/app/devices-view.mjs';
import { text } from '../gui/app/i18n.mjs';
import { renderSettings } from '../gui/app/settings.mjs';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { createDom } from './canvas-dom-fixture.mjs';

for (const [language, labels] of [['en', ['Computer', 'Phone']], ['es', ['Computadora', 'Teléfono']]]) {
  test(language + ' device kind choices show only their names', () => {
    const page = renderDevicesPage(document, { language, canManage: true, addOpen: true });
    const choices = nodes(page).filter(node => node.getAttribute('role') === 'menuitem');
    assert.deepEqual(choices.map(copy), labels);
  });
}

test('Advanced labels the staging path in the selected language', () => {
  for (const [language, label] of [['en', 'Staging'], ['es', 'Preparación']]) {
    const { document, host } = createDom({ language });
    const staging = 'C:/test/staging';
    host.append(renderSettings(document, { language, tab: 'advanced', locations: { staging } },
      (key, values) => text(language, key, values), {}));
    const advanced = host.querySelector('[data-settings-section="advanced"]');
    const locations = advanced.querySelector('[data-settings-group="locations"]');
    const path = locations.querySelector('[title="C:/test/staging"]');
    assert.equal(path.textContent, staging);
    assert.equal(path.closest('.settings-line').children[0].textContent, label);
  }
});
