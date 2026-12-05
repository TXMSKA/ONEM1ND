import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { text as installerText } from '../engine/texts.mjs';
import { DICTIONARIES } from '../gui/app/i18n.mjs';
import { START_COPY } from '../gui/app/start-copy.mjs';
import { renderDevicesPage } from '../gui/app/devices-view.mjs';
import { document, nodes } from './add-dom-fixture.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const oldTerm = /\b(?:machines?|equipos?|m[aá]quinas?|computers?|computadoras?)\b/iu;

// These phone instructions identify which kind of device supports the action.
const desktopKind = {
  phoneComputerRequired: ['on the computer.', 'en la computadora.'],
  phoneAccessEndedBody: ['from the computer:', 'desde la computadora:'],
  chatOpensOnComputer: ['on the computer.', 'en la computadora.'],
};

function check(value, location) {
  assert.doesNotMatch(value.replaceAll('{machine}', ''), oldTerm, location + ': ' + value);
}

function copyTable(file, name) {
  const object = read(file).match(new RegExp('const ' + name + ' = (\\{[\\s\\S]*?\\n\\});'))?.[1];
  assert.ok(object, file + ' ' + name);
  return runInNewContext('(' + object + ')', Object.create(null), { timeout: 1000 });
}

const installer = copyTable('engine/texts.mjs', 'COPY');
const setup = copyTable('engine/setup.mjs', 'SETUP_COPY');
const terminal = copyTable('cli/index.mjs', 'terminalCopy');

// Tom approved the installer screens 1-1c and 1-3 with "computer" / "computadora" in these two texts; every other key keeps the rule.
const BOARD_COMPUTER = new Set(['wJoin', 'wOllamaLine']);

for (const [index, language] of ['en', 'es'].entries()) {
  for (const [file, values] of [
    ['engine/texts.mjs', installer[language]],
    ['engine/setup.mjs', setup[language]],
    ['cli/index.mjs terminal installer', terminal[language]],
    ['gui/app/i18n.mjs', DICTIONARIES[language]],
    ['gui/app/start-copy.mjs', Object.fromEntries(Object.entries(START_COPY).map(([key, pair]) => [key, pair[index]]))],
  ]) {
    test(language + ' device terminology in ' + file, () => {
      for (const [key, value] of Object.entries(values)) {
        if (file === 'engine/texts.mjs' && BOARD_COMPUTER.has(key)) continue;
        const kind = file === 'gui/app/i18n.mjs' && desktopKind[key]?.[index];
        check(kind ? value.replace(kind, '') : value, file + ' ' + language + '.' + key);
      }
    });
  }

  test(language + ' installer names the device joining the folder', () => {
    assert.equal(installerText(language, 'folderWillJoin'), [
      'This device will join the M1ND in this folder.', 'Este dispositivo se unirá a la M1ND de esta carpeta.',
    ][index]);
    assert.equal(installerText(language, 'unknownMachine'), ['Unknown device', 'Dispositivo desconocido'][index]);
    assert.match(installerText(language, 'relayPlusCopy'), [/\bdevice\b.*\bphones\b/i, /\bdispositivo\b.*\bteléfonos\b/i][index]);
  });

  test(language + ' local chip and Add menu name the device and its two kinds', () => {
    const page = renderDevicesPage(document, { language, addOpen: true, canManage: true,
      items: [{ id: 'Desk', name: 'Desk', kind: 'computer', self: true, state: 'online' }], counts: { computers: 1 },
    }, {});
    const elements = nodes(page);
    assert.equal(elements.find(node => node.getAttribute('data-device-tag') === 'me')?.textContent,
      ['This device', 'Este dispositivo'][index]);
    const choices = elements.filter(node => node.getAttribute('data-add-kind'));
    assert.deepEqual(choices.map(choice => [choice.getAttribute('data-add-kind'),
      nodes(choice).find(node => node.className === 'dv-kn')?.textContent]),
    [['computer', ['Computer', 'Computadora'][index]], ['phone', ['Phone', 'Teléfono'][index]]]);
  });

  test(language + ' Devices counts all kinds and explains how to add the next device', () => {
    const local = { id: 'Desk', name: 'Desk', kind: 'computer', self: true, state: 'online' };
    const laptop = { id: 'Laptop', name: 'Laptop', kind: 'computer', state: 'offline' };
    const phone = { id: 'Phone', name: 'Phone', kind: 'phone', state: 'connected' };
    const help = [
      'Approve each request here before another computer joins this M1ND or a phone is paired.',
      'Para unir otra computadora a esta M1ND o emparejar un teléfono, primero se aprueba aquí la solicitud del dispositivo.',
    ][index];
    function labels(items, counts) {
      const elements = nodes(renderDevicesPage(document, { language, items, counts }, {}));
      return {
        count: elements.find(node => node.getAttribute('data-devices-count'))?.textContent,
        help: elements.find(node => node.getAttribute('data-device-empty'))?.textContent,
      };
    }
    assert.deepEqual([
      labels([local], { computers: 1, phones: 0 }),
      labels([local, laptop, phone], { computers: 2, phones: 1 }),
    ], [
      { count: ['1 device', '1 dispositivo'][index], help },
      { count: ['3 devices', '3 dispositivos'][index], help: undefined },
    ]);
  });
}

test('inline installer messages use device terminology', () => {
  const wizard = read('cli/index.mjs').match(/const terminalCopy = [\s\S]*?(?=async function openLocalUrl\()/);
  assert.ok(wizard, 'terminal setup copy was not found');
  for (const [file, source] of [
    ['engine/setup.mjs', read('engine/setup.mjs')], ['gui/app.js', read('gui/app.js')], ['cli/index.mjs', wizard[0]],
  ]) {
    // Inspect literal text, omitting comments, interpolated data, storage paths and record field names.
    const tokens = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)"|`((?:\\.|[^`\\])*)`/g;
    for (const match of source.matchAll(tokens)) {
      const literal = match[1] ?? match[2] ?? match[3];
      if (literal === undefined) continue;
      if (file === 'engine/setup.mjs' && /^(?:machines?|user\/machines(?:\/\S*)?)$/.test(literal)) continue;
      check(literal.replace(/\$\{[^}]*\}/g, ''), file);
    }
  }
  check(read('gui/index.html'), 'gui/index.html');
});

const runtimeMessages = {
  'relan/enrollment': [
    'This device is not a member of a network.',
    'Join requests from this device are locked for 10 minutes.',
  ],
  'relan/keys': ["The approved ReLAN key cannot preserve this device's archived keys at rotation zero."],
  'relan/rekey': [
    'This device was put out of the network; it can ask to join again.',
    'The member identity of this device is not valid.',
  ],
  'relan/runtime': [
    'Pair this device or host a ReLAN before publishing.',
    'This device is waiting for the new network key.',
    'This device is joining a network; finish or cancel that first.',
    'This device is already asking to join a network.',
    'This device is already an admitted member of the network.',
    'This device already has a network key.',
    'The current host starts the handoff to this device.',
    'The take-over no longer follows the roster of this device.',
    'This device was put out of the network.',
    'This device must ask to join and receive approval on the host.',
    'This device is not a member of a network.',
    'This device is waiting for the host of the network.',
    'A host change seen here put this device out; it stays out until the host puts it out, then its join can be approved.',
    'This device hosts the network. Another computer takes over as host first, then puts it out.',
    'This device cannot put itself out; it can leave the network.',
  ],
  'relay/wake': [
    'midnight on this device, when it resumes by itself. Activity of the chat and a new attach do not lift the limit before then.',
  ],
  'relay-plus/transport': ['Only this device may publish its writer namespace.'],
  'service/canvas': ['The project has no local path on this device.'],
  'service/conversations': [
    'The lead must belong to this repository on this device.',
    'Group agents must belong to this device.',
  ],
  'service/devices': [
    'This device cannot put itself out; it can leave from Advanced.',
    'This device is not part of a network, so there is no computer to put out.',
  ],
  'service/editors': [
    'The project is not available on this device.',
    'The project repository is not available on this device.',
  ],
  'service/http': ['Repositories found on this device'],
  'service/mcp': ['Ask the person to open one connected CLI for a registered unit on this device.'],
  'service/paths': ['The project is not registered on this device.'],
  'service/settings': ['Allow git commit and git push only in ONEM1ND-started sessions on this device'],
  'sync/origin': [
    'An earlier pack of this device changed; the publication is prepared again.',
    'A pack of this device is missing.',
  ],
  'sync/store': ['The project is not registered on this device.'],
};

for (const [module, messages] of Object.entries(runtimeMessages)) {
  test(module + ' messages name this device', () => {
    const source = read('engine/' + module + '.mjs').replaceAll("\\'", "'");
    for (const message of messages) {
      assert.ok(source.includes(message), message);
      // Some operations show the same message from more than one branch.
      for (const oldNoun of ['machine', 'computer']) {
        const oldMessage = message.replace('device', oldNoun);
        assert.ok(!source.includes(oldMessage), oldMessage);
      }
    }
  });
}
