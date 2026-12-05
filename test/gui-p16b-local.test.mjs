import assert from 'node:assert/strict';
import test from 'node:test';
import { agentsWorld, createStandIn } from './agents-standin.mjs';
import { mount } from './agents-harness.mjs';

// Install from Settings > Local on the page (boards 2-3e, 2-3f, 2-3g): the stand-in is the service's answer, moved by the test.

const MISSING = { found: false, state: 'off' };
const ON = { found: true, state: 'on' };
const world = () => agentsWorld({ providers: [{ id: 'claude', accounts: [{ id: 'default', label: 'Ana' }] }] });
const rows = screen => screen.rows('local').map(({ name, sub, status, button }) => [name, sub, status, button]);
const row = (screen, program) => screen.group('local').querySelector(`[data-local="${program}"]`);
const percent = (screen, program) => row(screen, program).querySelector('.nx-pct')?.textContent ?? null;
const tick = async screen => { screen.timers.advance(2000); await screen.flush(); };

for (const language of ['en', 'es']) {
  const w = language === 'es'
    ? { none: 'No encontrado', find: 'Buscar', install: 'Instalar', downloading: (done, total) => `Descargando: ${done} de ${total} MB`, installing: 'Instalando', failed: 'Falló la descarga', installFailed: 'Falló la instalación', retry: 'Reintentar', on: 'Encendido', turnOff: 'Apagar' }
    : { none: 'Not found', find: 'Find', install: 'Install', downloading: (done, total) => `Downloading: ${done} of ${total} MB`, installing: 'Installing', failed: 'Download failed', installFailed: 'Install failed', retry: 'Retry', on: 'On', turnOff: 'Turn off' };

  test(`${language}: 2-3e a program that is not found has Find and Install side by side, Lyra too`, async () => {
    const screen = mount({ language, stand: createStandIn({ local: { lyra: { ...MISSING }, ollama: { ...MISSING } } }), world: world() });
    screen.draw(); await screen.settle();
    assert.deepEqual(rows(screen), [['Lyra', '', w.none, w.find + w.install], ['Ollama', '', w.none, w.find + w.install]]);
    const buttons = row(screen, 'ollama').querySelectorAll('button');
    assert.deepEqual(buttons.map(node => node.textContent), [w.find, w.install]);
  });

  test(`${language}: 2-3f Install sends the machine, the row shows the download in megabytes with its bar, then Installing, then On with Turn off`, async () => {
    const stand = createStandIn({ local: { lyra: { ...MISSING }, ollama: { ...ON } } });
    const screen = mount({ language, stand, world: world() });
    screen.draw(); await screen.settle();
    assert.deepEqual(rows(screen)[0], ['Lyra', '', w.none, w.find + w.install]);
    screen.click(screen.group('local').querySelector('[data-action="settings-local-install-lyra"]'));
    await screen.flush();
    assert.deepEqual(stand.seen.filter(item => item.method === 'POST').at(-1), { method: 'POST', path: '/settings/local/lyra/install', body: { machine: 'DESKTOP' } });
    assert.deepEqual(rows(screen)[0].slice(0, 2), ['Lyra', w.downloading(0, 140)]);
    assert.equal(screen.group('local').querySelector('[data-local="lyra"]').getAttribute('data-local-state'), 'installing');
    assert.equal(row(screen, 'lyra').querySelector('button'), null, 'no button while it runs');
    // The service moves on; the page reads it again every two seconds and draws the row in place.
    stand.setInstall('lyra', { phase: 'downloading', done: 49_000_000, total: 140_000_000 });
    await tick(screen);
    assert.deepEqual(rows(screen)[0].slice(0, 2), ['Lyra', w.downloading(49, 140)]);
    assert.equal(percent(screen, 'lyra'), '35%');
    stand.setInstall('lyra', { phase: 'installing', done: 1, total: 1 });
    await tick(screen);
    assert.deepEqual(rows(screen)[0].slice(0, 2), ['Lyra', w.installing]);
    assert.equal(percent(screen, 'lyra'), '100%');
    screen.acted.length = 0;
    stand.finishInstall('lyra');
    await tick(screen);
    assert.deepEqual(rows(screen)[0], ['Lyra', language === 'es' ? 'Usa Ollama' : 'Uses Ollama', w.on, w.turnOff]);
    assert.ok(screen.acted.some(item => item[0] === 'reload'), 'Settings reads the agents again: the New agent card sees Lyra');
    // Nothing is asked again once it is over.
    screen.timers.advance(10000);
    await screen.flush();
    assert.equal(stand.seen.filter(item => item.method === 'GET' && item.path === '/settings/local').length > 0, true);
  });

  test(`${language}: while one install runs the other program's Install is off`, async () => {
    const stand = createStandIn({ local: { lyra: { ...MISSING }, ollama: { ...MISSING } } });
    const screen = mount({ language, stand, world: world() });
    screen.draw(); await screen.settle();
    screen.click(screen.group('local').querySelector('[data-action="settings-local-install-ollama"]'));
    await screen.flush();
    const lyra = screen.group('local').querySelector('[data-action="settings-local-install-lyra"]');
    assert.equal(lyra.disabled, true);
  });

  test(`${language}: 2-3g a failed install reads Download failed (or Install failed) with Retry, and Retry asks again`, async () => {
    const stand = createStandIn({ local: { lyra: { ...MISSING, install: { phase: 'failed', kind: 'download', done: 0, total: null } }, ollama: { ...ON } } });
    const screen = mount({ language, stand, world: world() });
    screen.draw(); await screen.settle();
    assert.deepEqual(rows(screen)[0], ['Lyra', '', w.failed, w.retry]);
    assert.equal(rows(screen)[0].length, 4);
    assert.equal(screen.rows('local')[0].state, 'settings-bad', 'the error tone');
    stand.setInstall('lyra', { phase: 'failed', kind: 'install', done: 0, total: null });
    await screen.page.actions.refresh();
    assert.deepEqual(rows(screen)[0], ['Lyra', '', w.installFailed, w.retry]);
    screen.click(screen.rows('local')[0].buttonNode);
    await screen.flush();
    assert.deepEqual(stand.seen.filter(item => item.method === 'POST').at(-1), { method: 'POST', path: '/settings/local/lyra/install', body: { machine: 'DESKTOP' } });
    assert.equal(screen.group('local').querySelector('[data-local="lyra"]').getAttribute('data-local-state'), 'installing');
  });
}

test('a download whose size is not known yet says only the megabytes so far, with the bar at 0', async () => {
  const stand = createStandIn({ local: { lyra: { ...MISSING, install: { phase: 'downloading', done: 12_400_000, total: null } }, ollama: { ...ON } } });
  const screen = mount({ language: 'en', stand, world: world() });
  screen.draw(); await screen.settle();
  assert.equal(rows(screen)[0][1], 'Downloading: 12 MB');
  assert.equal(percent(screen, 'lyra'), '0%');
});

for (const [language, waiting, ollama] of [['en', 'Waiting for Ollama', 'Downloading: 100 of 1954 MB'], ['es', 'Esperando a Ollama', 'Descargando: 100 de 1954 MB']]) {
  test(`${language}: Lyra waits for Ollama, which it needs: the second line says so, no bar or percent until its own download starts`, async () => {
    const stand = createStandIn({ local: { lyra: { ...MISSING, install: { phase: 'waiting', done: 0, total: null } }, ollama: { ...MISSING, install: { phase: 'downloading', done: 100_000_000, total: 1_954_000_000 } } } });
    const screen = mount({ language, stand, world: world() });
    screen.draw(); await screen.settle();
    assert.deepEqual(rows(screen).map(row => row.slice(0, 2)), [['Lyra', waiting], ['Ollama', ollama]]);
    assert.equal(row(screen, 'lyra').querySelector('.nx-pct'), null, 'no percent');
    assert.equal(row(screen, 'lyra').querySelector('.nx-prog'), null, 'no bar');
    assert.equal(row(screen, 'lyra').getAttribute('data-install-phase'), 'waiting');
    assert.equal(percent(screen, 'ollama'), '5%');
    // Its own download starts: the bar and the megabytes come.
    stand.setInstall('ollama', null); stand.finishInstall('ollama');
    stand.setInstall('lyra', { phase: 'downloading', done: 14_000_000, total: 140_000_000 });
    await screen.page.actions.refresh();
    assert.equal(rows(screen)[0][1], language === 'es' ? 'Descargando: 14 de 140 MB' : 'Downloading: 14 of 140 MB');
    assert.equal(percent(screen, 'lyra'), '10%');
  });
}
