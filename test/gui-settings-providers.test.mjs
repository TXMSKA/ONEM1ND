// Package P12, Settings > Agents: the rows of Providers (board 2-1a..c) and of Local (2-3a..d), in English and Spanish: the words, the
// state, the button. Frame sources: .work/board/frames/dev-r2.mjs:8-29 (providers), :62-67 (local), dev-night.mjs:83-90 (Lyra pending).
// Provider names are the app's ("Claude", "OpenAI", "Cursor"), not the frames' "Claude Code" and "Codex" (the board's render renames them).
import assert from 'node:assert/strict';
import test from 'node:test';
import { agentsWorld, createStandIn } from './agents-standin.mjs';
import { mount } from './agents-harness.mjs';

const ANA = [{ id: 'default', label: 'Ana' }];
const WORDS = {
  en: { in: 'Signed in', out: 'Signed out', none: 'Not found', signOut: 'Sign out', signIn: 'Sign in', find: 'Find', ana: 'Account Ana', studio: 'Account Studio', noAccount: 'No account', on: 'On', off: 'Off', turnOn: 'Turn on', turnOff: 'Turn off', uses: 'Uses Ollama', pending: 'Pending', install: 'Install' },
  es: { in: 'Sesión iniciada', out: 'Sin sesión', none: 'No encontrado', signOut: 'Cerrar sesión', signIn: 'Iniciar sesión', find: 'Buscar', ana: 'Cuenta Ana', studio: 'Cuenta Studio', noAccount: 'Sin cuenta', on: 'Encendido', off: 'Apagado', turnOn: 'Encender', turnOff: 'Apagar', uses: 'Usa Ollama', pending: 'Pendiente', install: 'Instalar' },
};
const view = rows => rows.map(({ name, sub, status, button }) => [name, sub, status, button]);
const local = (lyra, ollama) => createStandIn({ local: { lyra: { found: lyra !== null, state: lyra ?? 'off' }, ollama: { found: ollama !== null, state: ollama ?? 'off' } } });

for (const language of ['en', 'es']) {
  const w = WORDS[language];

  test(`${language}: 2-1a, one provider with one account: its name, "Account Ana", Signed in, Sign out`, async () => {
    const screen = mount({ language, stand: createStandIn(), world: agentsWorld({ providers: [{ id: 'claude', accounts: ANA }] }) });
    screen.draw(); await screen.settle();
    assert.deepEqual(view(screen.rows('providers')), [['Claude', w.ana, w.in, w.signOut]]);
    assert.equal(screen.rows('providers')[0].state, 'settings-connected', 'signed in is drawn as the green dot');
    assert.equal(screen.group('providers').querySelector('h3').textContent, language === 'es' ? 'Proveedores' : 'Providers');
    assert.equal(screen.group('providers').querySelector('[data-action="settings-account-add"]').textContent, language === 'es' ? 'Agregar cuenta' : 'Add account');
  });

  test(`${language}: 2-1b, one signed out and Lyra and Ollama not found: Sign in, and Find and Install in Local`, async () => {
    const screen = mount({ language, stand: local(null, null), world: agentsWorld({ providers: [{ id: 'claude', accounts: ANA }, { id: 'codex', accounts: ANA }, { id: 'cursor', signed: false }] }) });
    screen.draw(); await screen.settle();
    assert.deepEqual(view(screen.rows('providers')), [['Claude', w.ana, w.in, w.signOut], ['OpenAI', w.ana, w.in, w.signOut], ['Cursor', w.noAccount, w.out, w.signIn]]);
    assert.equal(screen.rows('providers')[2].state, 'settings-bad', 'signed out is drawn in the error colour');
    // Board 2-3e (Tom, 2026-12-03): a program that is not on this computer has Find and Install side by side; Lyra's row is there too
    // (frame 2-1b, older, draws only Ollama).
    assert.deepEqual(view(screen.rows('local')), [['Lyra', '', w.none, w.find + w.install], ['Ollama', '', w.none, w.find + w.install]]);
    // Sign in and Find are the shell's own actions.
    screen.click(screen.rows('providers')[2].buttonNode);
    screen.click(screen.group('local').querySelector('[data-action="settings-local-find-ollama"]'));
    assert.deepEqual(screen.acted, [['sign-in', 'cursor', undefined], ['find', 'ollama']]);
  });

  test(`${language}: 2-1c, two accounts of one provider are two rows; Local follows`, async () => {
    const screen = mount({ language, stand: local('on', 'on'), world: agentsWorld({ providers: [{ id: 'claude', accounts: [...ANA, { id: 'studio', label: 'Studio' }] }, { id: 'codex', accounts: ANA }, { id: 'cursor' }] }) });
    screen.draw(); await screen.settle();
    // Board difference: Cursor has no account list in the service's answer, so its second line says "Default account" where the frame says "Account Ana".
    assert.deepEqual(view(screen.rows('providers')), [['Claude', w.ana, w.in, w.signOut], ['Claude', w.studio, w.in, w.signOut], ['OpenAI', w.ana, w.in, w.signOut],
      ['Cursor', language === 'es' ? 'Cuenta predeterminada' : 'Default account', w.in, w.signOut]]);
    assert.deepEqual(view(screen.rows('local')), [['Lyra', w.uses, w.on, w.turnOff], ['Ollama', '', w.on, w.turnOff]]);
    const order = [...screen.panel.querySelectorAll('[data-settings-group]')].map(node => node.getAttribute('data-settings-group'));
    assert.deepEqual(order.slice(0, 3), ['providers', 'local', 'api-keys'], "Providers, Local, API keys, in the board's order");
  });

  for (const [id, lyra, ollama, rows] of [
    ['2-3a', 'off', 'off', [['Lyra', '', w.off, w.turnOn], ['Ollama', '', w.off, w.turnOn]]],
    ['2-3b', 'off', 'on', [['Lyra', '', w.off, w.turnOn], ['Ollama', '', w.on, w.turnOff]]],
    ['2-3c', 'on', 'on', [['Lyra', w.uses, w.on, w.turnOff], ['Ollama', '', w.on, w.turnOff]]],
    ['2-3d', 'pending', 'on', [['Lyra', '', w.pending, w.turnOff], ['Ollama', '', w.on, w.turnOff]]],
  ]) test(`${language}: ${id}, Local: Lyra ${lyra}, Ollama ${ollama}`, async () => {
    const screen = mount({ language, stand: local(lyra, ollama) });
    screen.draw(); await screen.settle();
    assert.deepEqual(view(screen.rows('local')), rows);
    // On is the green dot; off and pending are not.
    assert.deepEqual(screen.rows('local').map(row => row.state === 'settings-connected'), [lyra === 'on', ollama === 'on']);
  });

  test(`${language}: Turn on and Turn off call the route and the row follows (Lyra turns Ollama on)`, async () => {
    const stand = local('off', 'off');
    const screen = mount({ language, stand });
    screen.draw(); await screen.settle();
    screen.click(screen.rows('local')[0].buttonNode);
    await screen.flush();
    assert.deepEqual(stand.seen.filter(item => item.method === 'POST'), [{ method: 'POST', path: '/settings/local/lyra', body: { machine: 'DESKTOP', on: true } }]);
    assert.deepEqual(view(screen.rows('local')), [['Lyra', w.uses, w.on, w.turnOff], ['Ollama', '', w.on, w.turnOff]]);
    assert.ok(screen.acted.some(item => item[0] === 'reload'), 'the shell reads its settings again');
    screen.click(screen.rows('local')[1].buttonNode);
    await screen.flush();
    assert.deepEqual(stand.seen.filter(item => item.method === 'POST').at(-1), { method: 'POST', path: '/settings/local/ollama', body: { machine: 'DESKTOP', on: false } });
  });
}

test('Lyra waiting for its permission is Pending in Local and never Ready, with no Local route behind it', () => {
  for (const [language, word] of [['en', 'Pending'], ['es', 'Pendiente']]) {
    const screen = mount({ language, world: agentsWorld({ providers: [], lyra: 'lyra_pending' }) });
    // The page has no answer from the routes yet: the row is read from what the shell holds, and has no button to turn it.
    screen.draw();
    const [row] = screen.rows('local');
    assert.equal(row.name, 'Lyra');
    assert.equal(row.status, word);
    assert.equal(row.state, '');
    assert.equal(row.button, null, 'with no Local answer there is nothing to turn');
  }
});

test("the names are the app's: no row says \"Claude Code\" or \"Codex\", in either language", async () => {
  for (const language of ['en', 'es']) {
    const screen = mount({ language, stand: local('on', 'on'), world: agentsWorld({ providers: [{ id: 'claude', accounts: ANA }, { id: 'codex', accounts: ANA }, { id: 'cursor' }] }) });
    screen.draw(); await screen.settle();
    const strings = [];
    for (const id of ['providers', 'local']) screen.walk(node => { if (node.textValue) strings.push(node.textValue); }, screen.group(id));
    assert.ok(strings.length > 10);
    for (const string of strings) assert.doesNotMatch(string, /Claude Code|Codex/i);
  }
});

test('the card "Agents on {machine}" names a provider as the app does, not as the service does', async () => {
  const world = agentsWorld({ providers: [{ id: 'claude', accounts: ANA }, { id: 'codex', accounts: ANA }] });
  world.agents.items[0].name = 'Claude Code'; world.agents.items[1].name = 'Codex';
  const screen = mount({ language: 'en', world });
  screen.draw(); await screen.settle();
  const names = screen.panel.querySelectorAll('[data-agent]').map(row => row.querySelector('strong').textContent);
  assert.deepEqual(names, ['Claude', 'OpenAI']);
});

test("the other computers' Settings show Providers only: the keys, Local and the models are this computer's", async () => {
  const screen = mount({ language: 'en', machine: 'LAPTOP', localMachine: 'DESKTOP', stand: local('on', 'on') });
  screen.draw(); await screen.settle();
  assert.ok(screen.group('providers'));
  for (const id of ['local', 'api-keys', 'local-models']) assert.equal(screen.group(id), null, id);
  assert.deepEqual(screen.stand.seen, [], 'no local route was asked');
});

test('every control is off when the person cannot write', async () => {
  const screen = mount({ language: 'en', canWrite: false, stand: local('on', 'on') });
  screen.draw(); await screen.settle();
  for (const row of [...screen.rows('providers'), ...screen.rows('local')]) assert.equal(row.buttonNode.disabled, true, row.name);
});
