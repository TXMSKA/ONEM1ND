import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';

// B21e: devices and the phone in the app (board row 15). One Devices list in Ajustes with two kinds, the host and this computer
// marked; a computer joining and a phone pairing as one act, the same code on both screens; which computer hosts and taking over;
// putting a device out through the irreversible modal; agents on both computers, the machine named where it runs.
const view = () => import('../gui/app/devices-view.mjs');
const asks = () => import('../gui/app/ask-card.mjs');
const byAttr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const SECOND_PERSON = /(?<![\p{L}\p{N}_])(vos|tú|tu|tus|ti|te|contigo|podés|tenés|querés|sos|puedes|tienes|quieres|debes|eres|estás|haz|ten|pon|acá)(?![\p{L}\p{N}_])/iu;
const NOW = Date.parse('2026-11-13T09:40:00.000Z');
const at = minutes => new Date(NOW + minutes * 60000).toISOString();

const computer = (id, extra = {}) => ({ kind: 'computer', id, machine: id, name: id, self: false, host: false, state: 'online', lastSeen: at(0), joinedAt: '2026-11-11T10:00:00.000Z', sessions: 0, stopped: 0, ...extra });
const DESKTOP = computer('DESKTOP', { self: true, host: true, sessions: 3, joinedAt: null });
const LAPTOP = computer('LAPTOP', { sessions: 2 });
const OFFICE = computer('OFFICE', { joinedAt: '2026-11-03T10:00:00.000Z' });
const STUDIO = computer('STUDIO', { state: 'offline', lastSeen: '2026-11-13T08:40:00.000Z', stopped: 2 });
const IPHONE = { kind: 'phone', id: 'p1', name: 'iPhone', browser: 'Safari', state: 'connected', accessUntil: '2026-11-13T21:10:00.000Z', endedAt: null };
const PIXEL = { kind: 'phone', id: 'p2', name: 'Pixel', browser: 'Chrome', state: 'ended', accessUntil: '2026-11-13T07:15:00.000Z', endedAt: '2026-11-13T07:15:00.000Z' };
const MANY = [DESKTOP, LAPTOP, OFFICE, STUDIO, IPHONE, PIXEL];
const clock = value => new Date(value).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

test('item 1: one Devices list, two kinds, the host and this computer marked; 1, 3 and 6 devices; Add a device with the two kinds', async () => {
  const { countLine, deviceRow, renderDevicesPage, deviceText } = await view();
  assert.equal(countLine('en', { computers: 1, phones: 0 }), '1 device');
  assert.equal(countLine('en', { computers: 2, phones: 1 }), '3 devices');
  assert.equal(countLine('es', { computers: 4, phones: 2 }), '6 dispositivos');
  const desk = deviceRow(DESKTOP, { language: 'en', now: NOW });
  assert.deepEqual(desk.tags.map(tag => tag.text), ['Host', 'This device']);
  assert.equal(desk.sub, 'Computer. 3 sessions running');
  assert.deepEqual([desk.state.label, desk.state.mark, desk.action], ['Online', 'ready', null]);
  assert.equal(deviceRow(LAPTOP, { language: 'en', now: NOW }).sub, 'Computer. Joined on 11 Nov, 2 sessions running');
  assert.equal(deviceRow(OFFICE, { language: 'en', now: NOW }).sub, 'Computer. Joined on 3 Nov, no session running');
  const studio = deviceRow(STUDIO, { language: 'en', now: NOW });
  assert.deepEqual([studio.sub, studio.state.label, studio.state.mark], [`Computer. Joined on 11 Nov, last seen at ${clock(STUDIO.lastSeen)}`, 'Offline', 'idle']);
  const spanishComputers = [DESKTOP, LAPTOP, OFFICE, STUDIO].map(item => deviceRow(item, { language: 'es', now: NOW }));
  assert.deepEqual(spanishComputers.map(row => [row.sub, row.state.label]), [
    ['Computadora. 3 sesiones en curso', 'En línea'],
    ['Computadora. Se unió el 11 nov, 2 sesiones en curso', 'En línea'],
    ['Computadora. Se unió el 3 nov, ninguna sesión en curso', 'En línea'],
    [`Computadora. Se unió el 11 nov, visto por última vez a las ${clock(STUDIO.lastSeen)}`, 'Sin conexión'],
  ]);
  assert.equal(deviceRow(IPHONE, { language: 'en', now: NOW }).sub, `Phone, Safari. Access until ${clock(IPHONE.accessUntil)}`);
  const pixel = deviceRow(PIXEL, { language: 'en', now: NOW });
  assert.deepEqual([pixel.sub, pixel.state.label, pixel.action?.label], [`Phone, Chrome. Access ended at ${clock(PIXEL.endedAt)}`, 'Access ended', 'Pair again']);
  // The menu: Rename, Host on the computer (offline here), Put out; a phone ends its access.
  assert.deepEqual(studio.menu.map(item => [item.id, item.label, Boolean(item.disabled), item.note ?? '']), [['rename', 'Rename', false, ''], ['host', 'Host', true, 'Offline'], ['put-out', 'Remove', false, '']]);
  assert.deepEqual(deviceRow(IPHONE, { language: 'en', now: NOW }).menu.map(item => item.id), ['rename', 'end']);
  assert.equal(desk.menu.some(item => item.id === 'put-out'), false, 'this computer is not put out from its own list');
  for (const [items, count, empty] of [[[DESKTOP], 1, true], [[DESKTOP, LAPTOP, IPHONE], 3, false], [MANY, 6, false]]) {
    const counts = { computers: items.filter(item => item.kind === 'computer').length, phones: items.filter(item => item.kind === 'phone').length };
    const page = renderDevicesPage(document, { language: 'en', now: NOW, folder: 'C:\\Users\\you\\AppData\\Local\\Cosmic\\onem1nd', items, counts, canManage: true }, {});
    assert.equal(byAttr(page, 'data-device').length, count);
    assert.equal(byAttr(page, 'data-device-tag', 'host').length, 1);
    assert.equal(byAttr(page, 'data-device-tag', 'me').length, 1);
    assert.equal(byAttr(page, 'data-device-empty').length, empty ? 1 : 0, 'one device alone says what Add a device does');
    assert.deepEqual(byAttr(page, 'data-devices').map(list => byAttr(list, 'data-device').map(row => row.getAttribute('data-device-kind'))), [items.map(item => item.kind)]);
    assert.equal(byAttr(page, 'data-mind-folder').length, 0);
  }
  const open = renderDevicesPage(document, { language: 'en', now: NOW, folder: 'C:\\M1ND', items: [DESKTOP, LAPTOP], counts: { computers: 2, phones: 0 }, canManage: true, addOpen: true }, {});
  const kinds = byAttr(open, 'data-add-kind');
  assert.deepEqual(kinds.map(node => node.attributes['data-add-kind']), ['computer', 'phone']);
  assert.deepEqual(kinds.map(copy), ['Computer', 'Phone']);
  const spanish = renderDevicesPage(document, { language: 'es', now: NOW, folder: 'C:\\M1ND', items: MANY, counts: { computers: 4, phones: 2 }, canManage: true, addOpen: true }, {});
  assert.equal(copy(byAttr(spanish, 'data-devices-count')[0]), '6 dispositivos');
  assert.equal(copy(byAttr(spanish, 'data-device-tag', 'me')[0]), 'Este dispositivo');
  assert.deepEqual(byAttr(spanish, 'data-add-kind').map(copy), ['Computadora', 'Teléfono']);
  for (const language of ['en', 'es']) {
    const en = language === 'en';
    const computerPage = renderDevicesPage(document, { language, computerHint: true });
    const computerHint = byAttr(computerPage, 'data-computer-hint')[0];
    assert.equal(nodes(computerHint).find(node => node.tagName === 'P').textContent, en
      ? 'On the other computer, open ONEM1ND: it finds this M1ND on the network and asks to join. The request appears here with a code.'
      : 'En la otra computadora, abrir ONEM1ND: encuentra esta M1ND en la red y pide unirse. La solicitud aparece aquí con un código.');
    const address = 'http://10.0.0.8:4210/phone';
    const phonePage = renderDevicesPage(document, { language, pairing: { open: true, addresses: [address] } });
    const phoneCard = byAttr(phonePage, 'data-pairing', 'open')[0];
    assert.deepEqual(nodes(phoneCard).filter(node => node.tagName === 'P').map(copy), en ? [
      'Add a phone', "Scan the code with the phone's camera, or open this address on it:", address,
      'The phone then asks to connect and shows a code. It is let in here when both codes match.',
    ] : [
      'Agregar un teléfono', 'Escanear el código con la cámara del teléfono, o abrir esta dirección en él:', address,
      'Luego el teléfono pide conectarse y muestra un código. Se lo deja entrar aquí cuando ambos códigos coinciden.',
    ]);
  }
  assert.equal(SECOND_PERSON.test(copy(spanish)), false, copy(spanish).match(SECOND_PERSON)?.[0]);
  assert.equal(deviceText('es', 'title'), 'Dispositivos');
});

test('item 2: a computer joining shows the same code on the asking computer and on the host; first open chooses create or join', async () => {
  const { entryStep, renderJoinOffer, renderJoinWaiting } = await view();
  const { renderJoinAsk } = await asks();
  const code = '482913';
  const host = renderJoinAsk(document, { id: 'join:e1', kind: 'join', machine: 'STUDIO', verification: code, binding: 'b', since: at(-1), expiresAt: at(9) }, { language: 'en' });
  const asking = renderJoinWaiting(document, { language: 'en', host: 'DESKTOP', self: 'STUDIO', verification: code, since: at(-1), expiresAt: at(9), onCancel() {} });
  const shown = node => byAttr(node, 'data-verification')[0].children.map(child => child.textContent).join('|');
  assert.equal(shown(host), 'Verification code|482 913');
  assert.equal(shown(asking), shown(host), 'both computers show one code');
  assert.match(copy(asking), /Waiting for DESKTOP to let this device in[\s\S]*The answer is given on DESKTOP\. No key or history is shared before it\.[\s\S]*DESKTOP shows the same code/);
  assert.deepEqual(byAttr(asking, 'data-action').map(node => node.attributes['data-action']), ['join-cancel']);
  assert.match(copy(host), /STUDIO asks to join this M1ND[\s\S]*Approve only if STUDIO shows the same code/);
  const offer = renderJoinOffer(document, { language: 'en', host: 'DESKTOP', onJoin() {}, onCreate() {} });
  assert.match(copy(offer), /A M1ND is running on DESKTOP, on this network\. This device is empty and can ask to join it\./);
  assert.deepEqual(byAttr(offer, 'data-action').map(node => node.attributes['data-action']), ['entry-create', 'entry-join']);
  // The first open of a fresh computer: nothing on the network creates its own M1ND; a M1ND found is offered; a request in flight waits.
  assert.equal(entryStep(null).step, 'none', 'a service without a network keeps its own M1ND');
  assert.equal(entryStep({ paired: true, entry: { choice: 'create', joinable: [] } }).step, 'none');
  assert.deepEqual(entryStep({ paired: false, entry: { choice: 'undecided', joinable: [] } }), { step: 'create' });
  assert.deepEqual(entryStep({ paired: false, entry: { choice: 'undecided', joinable: [{ machine: 'DESKTOP', relanId: 'r1', address: '10.0.0.8', port: 43120 }] } }),
    { step: 'offer', host: 'DESKTOP', relanId: 'r1', address: '10.0.0.8' });
  const waiting = entryStep({ paired: false, entry: { choice: 'join', joinable: [] }, join: { phase: 'waiting', target: { machine: 'DESKTOP' }, verification: code, startedAt: at(-1), expiresAt: at(9) } });
  assert.deepEqual([waiting.step, waiting.host, waiting.verification], ['waiting', 'DESKTOP', code]);
  assert.equal(entryStep({ paired: false, entry: { choice: 'join', joinable: [] }, join: { phase: 'declined', target: { machine: 'DESKTOP' } } }).step, 'ended');
  assert.equal(entryStep({ paired: true, entry: { choice: 'join', joinable: [] }, join: { phase: 'importing', target: { machine: 'DESKTOP' } } }).step, 'importing');
  // G5: an import that met a head it cannot verify has stopped; the join shows its failed state (Retry), never the receiving state.
  assert.deepEqual(entryStep({ paired: true, entry: { choice: 'join', joinable: [] }, join: { phase: 'importing', target: { machine: 'DESKTOP' }, error: { code: 'head_refused' } } }),
    { step: 'ended', host: 'DESKTOP', phase: 'failed', error: { code: 'head_refused' } });
  assert.equal(entryStep({ paired: true, entry: { choice: 'join', joinable: [] }, join: { phase: 'importing', target: { machine: 'DESKTOP' }, error: null } }).step, 'importing');
  const spanish = renderJoinWaiting(document, { language: 'es', host: 'DESKTOP', self: 'STUDIO', verification: code, since: at(-1), expiresAt: at(9), onCancel() {} });
  assert.match(copy(spanish), /Esperando que DESKTOP deje entrar a este dispositivo/);
  assert.equal(SECOND_PERSON.test(copy(spanish) + copy(renderJoinOffer(document, { language: 'es', host: 'DESKTOP' }))), false);
});

test('item 3: a phone pairs as the same act: a code to scan, its ask with the code on the computer, the same code on the phone', async () => {
  const { renderPairCard } = await view();
  const { renderJoinAsk } = await asks();
  const { renderPhonePairing } = await import('../gui/app/phone-view.mjs');
  const card = renderPairCard(document, { language: 'en', address: 'http://10.0.0.8:4210/phone', until: at(10), qr: document.createElement('svg'), onCancel() {} });
  assert.match(copy(card), /Add a phone[\s\S]*Scan the code with the phone's camera, or open this address on it:[\s\S]*http:\/\/10\.0\.0\.8:4210\/phone[\s\S]*It is let in here when both codes match\./);
  assert.match(copy(card), new RegExp(`Open until ${clock(at(10))}`));
  assert.deepEqual(byAttr(card, 'data-action').map(node => node.attributes['data-action']), ['pairing-cancel']);
  const ask = renderJoinAsk(document, { id: 'phone:r1', kind: 'phone', device: 'iPhone', browser: 'Safari', verification: '615204', binding: 'b', since: at(-1), expiresAt: at(9) }, { language: 'en' });
  assert.match(copy(ask), /A phone asks to connect[\s\S]*Safari on iPhone, on this network\. Approving lets it read conversations, write and answer asks for 12 hours\.[\s\S]*615 204[\s\S]*Approve only if the phone shows the same code/);
  assert.deepEqual(byAttr(ask, 'data-action').map(node => node.attributes['data-action']), ['join-decline', 'join-approve']);
  const gate = renderPhonePairing(document, { language: 'en', host: 'DESKTOP', verification: '615204', expiresAt: at(9), onCancel() {} });
  assert.match(copy(gate), /Asking DESKTOP to let this phone in[\s\S]*Compare this code with the one on DESKTOP, and approve it there\.[\s\S]*615 204/);
  const code = node => byAttr(node, 'data-verification')[0].children.map(child => child.textContent).join('|');
  assert.equal(code(gate), code(ask), 'the phone and the computer show one code');
  assert.equal(SECOND_PERSON.test(copy(renderPairCard(document, { language: 'es', address: 'x', until: at(10), onCancel() {} })) + copy(renderPhonePairing(document, { language: 'es', host: 'DESKTOP', verification: '615204', expiresAt: at(9) }))), false);
});

test('item 4: which computer hosts and taking over; putting a device out asks once, through the irreversible modal', async () => {
  const { deviceRow, hostTakenToast, putOutSpec } = await view();
  const here = deviceRow({ ...DESKTOP, host: false }, { language: 'en', now: NOW });
  assert.deepEqual(here.tags.map(tag => tag.text), ['This device']);
  assert.deepEqual(here.action, { id: 'host-here', label: 'Host here' });
  assert.deepEqual(deviceRow({ ...LAPTOP, host: true }, { language: 'en', now: NOW }).tags.map(tag => tag.text), ['Host']);
  assert.deepEqual(hostTakenToast('en', { machine: 'DESKTOP', others: ['LAPTOP', 'the phone'] }), { title: 'DESKTOP hosts this M1ND now', detail: 'LAPTOP and the phone follow it. No session stopped.' });
  const spec = putOutSpec('en', STUDIO);
  assert.equal(spec.irreversible, true);
  assert.equal(spec.title, 'Remove STUDIO?');
  assert.equal(spec.body, 'STUDIO loses the key and stops receiving changes. Its 2 sessions show as away on the other computers. What it writes from now on is refused. What it already holds stays on it, and it can ask to join again at any time.');
  assert.equal(spec.confirm, 'Remove');
  assert.equal(putOutSpec('en', IPHONE).title, 'Revoke iPhone?');
  assert.equal(SECOND_PERSON.test(putOutSpec('es', STUDIO).body + putOutSpec('es', IPHONE).body + hostTakenToast('es', { machine: 'DESKTOP', others: ['LAPTOP'] }).detail), false);
});

test('item 5: agents on both computers: the machine named on rows, cards and the session; the other computer away is a state line', async () => {
  const { awayLine, machineAway, machinePreview, runsOnText } = await view();
  const { stateLineModel } = await import('../gui/app/session-chat.mjs');
  assert.equal(runsOnText('en', 'LAPTOP'), 'runs on LAPTOP');
  assert.equal(machinePreview('en', 'LAPTOP', 'reading 3 folders'), 'On LAPTOP, reading 3 folders');
  assert.equal(machinePreview('es', 'LAPTOP', 'leyendo'), 'En LAPTOP, leyendo');
  const machines = [{ id: 'DESKTOP', answers: true }, { id: 'LAPTOP', answers: false, heartbeatAt: '2026-11-13T10:42:00.000Z' }];
  assert.equal(machineAway(machines, 'LAPTOP')?.since, '2026-11-13T10:42:00.000Z');
  assert.equal(machineAway(machines, 'DESKTOP'), null);
  const working = stateLineModel({ kind: 'working', at: at(-3), client: 'claude' }, { language: 'en', now: NOW, machine: 'LAPTOP' });
  assert.match(working.title, /^Working on LAPTOP for 3 min/);
  const line = awayLine('en', { machine: 'LAPTOP', since: '2026-11-13T10:42:00.000Z', here: 'DESKTOP' });
  assert.equal(line.kind, 'away');
  assert.equal(line.title, `LAPTOP has not answered since ${clock('2026-11-13T10:42:00.000Z')}`);
  assert.equal(line.detail, 'This session runs there and waits for it. Messages written now are sent when it is back.');
  assert.deepEqual(line.actions.map(action => [action.id, action.label, action.primary]), [['continue-here', 'Continue on DESKTOP', true]]);
  assert.equal(SECOND_PERSON.test(awayLine('es', { machine: 'LAPTOP', since: null, here: 'DESKTOP' }).detail), false);
});

test('item 3: Settings offers phone pairing only in Devices, with Sync in Account and Locations in Advanced', async () => {
  const { renderSettings } = await import('../gui/app/settings.mjs');
  const { text } = await import('../gui/app/i18n.mjs');
  const grant = { key: 'k'.repeat(43), shortCode: 'K7P4QX', links: ['http://10.0.0.8:4210/#k'], qrPayloads: ['http://10.0.0.8:4210/#k'], openedAt: at(0), expiresAt: at(720) };
  for (const language of ['en', 'es']) {
    const t = (key, values) => text(language, key, values);
    for (const home of [{ enabled: false }, { enabled: true, openedAt: at(0), expiresAt: at(720), phoneCount: 1 }]) {
      const settings = renderSettings(document, { tab: 'account', machine: 'DESKTOP', localMachine: 'DESKTOP', language, canWrite: true, canManage: true, home, grant: home.enabled ? grant : null, now: NOW,
        locations: { mind: 'C:/M1ND', staging: 'C:/staging' } }, t, {});
      const account = byAttr(settings, 'data-settings-section', 'account')[0];
      const advanced = byAttr(settings, 'data-settings-section', 'advanced')[0];
      const locations = byAttr(advanced, 'data-settings-group', 'locations')[0];
      assert.deepEqual(nodes(account).filter(node => node.tagName === 'H3').map(copy), [language === 'en' ? 'Sync' : 'Sincronización']);
      assert.equal(copy(locations.children[0]), language === 'en' ? 'Locations' : 'Ubicaciones');
      assert.equal(copy(byAttr(locations, 'data-mind-folder')[0]), (language === 'en' ? 'M1ND folder' : 'Carpeta de la M1ND') + '\nC:/M1ND');
      for (const action of ['open-home', 'replace-home', 'close-home', 'phone-done']) assert.equal(byAttr(settings, 'data-action', action).length, 0, action);
      for (const name of ['data-home', 'data-addresses', 'data-phone-dialog', 'data-phone-count', 'data-secret', 'data-qr']) assert.equal(byAttr(settings, name).length, 0, name);
      assert.doesNotMatch(copy(settings), /Phone on the home network|Teléfono en la red de casa|K7P4QX/);
    }
    const settings = renderSettings(document, { tab: 'devices', machine: 'DESKTOP', localMachine: 'DESKTOP', language, canWrite: true, canManage: true,
      devices: { language, now: NOW, folder: 'C:\M1ND', items: [DESKTOP], counts: { computers: 1, phones: 0 }, canManage: true, addOpen: true } }, t, {});
    const devices = byAttr(settings, 'data-settings-section', 'devices')[0];
    assert.equal(copy(devices.children[0]), language === 'en' ? 'Devices' : 'Dispositivos');
    assert.equal(byAttr(devices, 'data-mind-folder').length, 0);
    assert.deepEqual(byAttr(devices, 'data-add-kind').map(node => node.attributes['data-add-kind']), ['computer', 'phone']);
    assert.match(copy(devices), language === 'en' ? /Add device[\s\S]*Phone/ : /Agregar dispositivo[\s\S]*Teléfono/);
  }
});
