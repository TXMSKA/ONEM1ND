import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document } from './add-dom-fixture.mjs';

// B21e correction, item 1 in the app: the host puts a computer out. The host's own row cannot be put out until another computer takes
// over, a computer that does not host names the host instead, and the toast after it names the computer, not a phone's access.
const view = () => import(process.env.B21EC_DEVICES_VIEW ?? '../gui/app/devices-view.mjs');
const NOW = Date.parse('2026-11-13T09:40:00.000Z');
const computer = (id, extra = {}) => ({ kind: 'computer', id, machine: id, name: id, self: false, host: false, state: 'online', lastSeen: new Date(NOW).toISOString(), joinedAt: null, sessions: 0, stopped: 0, ...extra });
const putOut = row => row.menu.find(item => item.id === 'put-out');

test('the host row is not put out until another computer takes over, and its entry says nothing more', async () => {
  const { deviceRow } = await view();
  const host = computer('LAPTOP', { host: true });
  for (const language of ['en', 'es']) {
    const item = putOut(deviceRow(host, { language, now: NOW, hostName: 'LAPTOP', selfHosts: false }));
    assert.deepEqual([Boolean(item.disabled), item.note], [true, undefined], language);
  }
});

test('a computer that does not host names the host for putting a computer out; the host puts it out', async () => {
  const { deviceRow } = await view();
  const studio = computer('STUDIO');
  const elsewhere = putOut(deviceRow(studio, { language: 'en', now: NOW, hostName: 'LAPTOP', selfHosts: false }));
  assert.deepEqual([Boolean(elsewhere.disabled), elsewhere.note], [true, 'From LAPTOP']);
  const here = putOut(deviceRow(studio, { language: 'en', now: NOW, hostName: 'DESKTOP', selfHosts: true }));
  assert.deepEqual([Boolean(here.disabled), here.note ?? ''], [false, '']);
});

// B21e second correction, item 2: the modal says what the service does. The computer's sessions are not closed: they show away on the
// others, and what it writes after it is put out is refused (engine/relan/http.mjs admits).
test('the put-out modal says the sessions show away and its writes are refused, never that they are closed', async () => {
  const { putOutSpec } = await view();
  const cases = [
    [{ sessions: 0, stopped: 0 }, 'en', 'STUDIO loses the key and stops receiving changes. What it writes from now on is refused. What it already holds stays on it, and it can ask to join again at any time.'],
    [{ sessions: 1, stopped: 0 }, 'en', 'STUDIO loses the key and stops receiving changes. Its session shows as away on the other computers. What it writes from now on is refused. What it already holds stays on it, and it can ask to join again at any time.'],
    [{ sessions: 1, stopped: 2 }, 'en', 'STUDIO loses the key and stops receiving changes. Its 3 sessions show as away on the other computers. What it writes from now on is refused. What it already holds stays on it, and it can ask to join again at any time.'],
    [{ sessions: 1, stopped: 0 }, 'es', 'STUDIO pierde la clave y deja de recibir cambios. Su sesión aparece como ausente en las otras computadoras. Lo que escriba desde ahora se rechaza. Lo que ya tiene queda en ese dispositivo, y puede pedir unirse de nuevo en cualquier momento.'],
    [{ sessions: 1, stopped: 2 }, 'es', 'STUDIO pierde la clave y deja de recibir cambios. Sus 3 sesiones aparecen como ausentes en las otras computadoras. Lo que escriba desde ahora se rechaza. Lo que ya tiene queda en ese dispositivo, y puede pedir unirse de nuevo en cualquier momento.'],
  ];
  for (const [counts, language, body] of cases) {
    const spec = putOutSpec(language, computer('STUDIO', counts));
    assert.equal(spec.body, body, `${language} ${JSON.stringify(counts)}`);
    assert.doesNotMatch(spec.body, /closed|close|cierra|cerr/i);
  }
});

test('the page passes the host to every row, and the toast names the computer put out', async () => {
  const { renderDevicesPage, deviceText } = await view();
  const items = [computer('DESKTOP', { self: true }), computer('LAPTOP', { host: true }), computer('STUDIO')];
  const page = renderDevicesPage(document, { language: 'en', items, counts: { computers: 3, phones: 0 }, canManage: true, menu: 'LAPTOP', now: NOW }, {});
  assert.ok(!copy(page).includes('takes over first'), copy(page));
  assert.equal(deviceText('en', 'putOutDone', { name: 'STUDIO' }), 'STUDIO removed');
  assert.equal(deviceText('es', 'putOutDone', { name: 'STUDIO' }), 'Se quitó STUDIO');
});
