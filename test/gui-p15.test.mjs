// P15, the interface side: a default account ONEM1ND signed out of reads as frame 2-1b draws Codex ("No account", Signed out, Sign in) and
// Sign out sends what the service takes; Lyra turned off leaves the provider list and Ollama is in no provider list (frames 4-01a..c).
import assert from 'node:assert/strict';
import test from 'node:test';
import { agentsWorld, createStandIn } from './agents-standin.mjs';
import { mount } from './agents-harness.mjs';
import { clientLabel } from '../gui/app/clusters.mjs';
import { startText } from '../gui/app/start-copy.mjs';

const MODELS = [{ id: 'm1', title: 'M1', efforts: ['high'], modes: [] }];
const CLAUDE = { id: 'claude', title: 'Claude', connected: true, models: MODELS };
const LYRA = { id: 'lyra', title: 'Lyra', connected: true, models: [{ id: 'lyra-base', title: 'Lyra base', efforts: [], modes: ['normal'] }] };
const view = rows => rows.map(({ name, sub, status, button }) => [name, sub, status, button]);

for (const language of ['en', 'es']) {
  const words = language === 'es' ? { out: 'Sin sesión', signIn: 'Iniciar sesión', none: 'Sin cuenta', in: 'Sesión iniciada', signOut: 'Cerrar sesión' } : { out: 'Signed out', signIn: 'Sign in', none: 'No account', in: 'Signed in', signOut: 'Sign out' };

  test(`${language}: an account ONEM1ND signed out of reads No account, Signed out, Sign in; Sign out sends the client and the account`, async () => {
    const stand = createStandIn();
    const screen = mount({ language, stand, world: agentsWorld({ providers: [{ id: 'claude', accounts: [{ id: 'default', label: 'Ana' }] }, { id: 'codex', signed: false, accounts: [{ id: 'default', label: 'Ana' }] }] }) });
    screen.draw(); await screen.settle();
    assert.deepEqual(view(screen.rows('providers')).map(([name, sub, status, button]) => [name, status, button]), [['Claude', words.in, words.signOut], ['OpenAI', words.out, words.signIn]]);
    assert.equal(view(screen.rows('providers'))[1][1], words.none);
    screen.click(screen.rows('providers')[0].buttonNode);
    await screen.flush();
    assert.deepEqual(stand.seen.filter(item => item.method === 'POST').at(-1), { method: 'POST', path: '/settings/accounts/sign-out', body: { client: 'claude', accountId: 'default' } });
    assert.ok(screen.acted.some(item => item[0] === 'reload'), 'Settings reads the report again');
  });
}

test('Lyra turned off or not found leaves the provider list; found it is the last line; Ollama is in no list', async () => {
  const { providerChoices } = await import('../gui/app/session-setup.mjs');
  const on = providerChoices({ items: [{ id: 'claude', found: true }, { id: 'lyra', found: true, availability: 'granted' }], clients: [CLAUDE, LYRA], language: 'en' });
  assert.deepEqual(on.map(item => item.id), ['claude', 'lyra']);
  const missing = providerChoices({ items: [{ id: 'claude', found: true }, { id: 'lyra', found: false, availability: 'lyra_offline' }], clients: [CLAUDE], language: 'en' });
  assert.deepEqual(missing.map(item => item.id), ['claude'], 'Lyra not found has no row (4-01a, 4-01b)');
  const pending = providerChoices({ items: [{ id: 'claude', found: true }, { id: 'lyra', found: true, availability: 'lyra_pending' }], clients: [CLAUDE], language: 'en' });
  assert.deepEqual(pending.map(item => item.id), ['claude', 'lyra'], 'Lyra found but pending is the last row (4-01d)');
  const off = providerChoices({ items: [{ id: 'claude', found: true }, { id: 'lyra', found: true, availability: 'lyra_off' }], clients: [CLAUDE], language: 'en' });
  assert.deepEqual(off.map(item => item.id), ['claude']);
  const ollama = providerChoices({ items: [{ id: 'claude', found: true }, { id: 'ollama', found: true }], clients: [CLAUDE, { id: 'ollama', title: 'Ollama', connected: true, models: MODELS }], language: 'en' });
  assert.ok(!ollama.some(item => item.client === 'ollama' || item.id === 'ollama'), 'Ollama is not a provider');
  assert.throws(() => startText('en', 'clientOllama'), /Unknown start copy key/, 'the client name is gone from the copy');
  assert.equal(clientLabel('ollama', 'en'), 'Ollama', 'Settings > Local still writes the word');
});

test('Local reads a Lyra ONEM1ND turned off as Off with Turn on, also before the Local route has answered', async () => {
  const { localRows } = await import('../gui/app/settings-agents.mjs');
  const model = { agents: { items: [{ id: 'lyra', found: true, availability: 'lyra_off' }] } };
  assert.deepEqual(localRows(model, { local: null }, 'en').map(({ id, state }) => [id, state]), [['lyra', 'off']]);
  const screen = mount({ language: 'en', stand: createStandIn(), world: agentsWorld({ providers: [{ id: 'claude', accounts: [{ id: 'default', label: 'Ana' }] }], lyra: 'lyra_off' }) });
  screen.draw(); await screen.settle();
  assert.deepEqual(view(screen.rows('local'))[0], ['Lyra', '', 'Off', 'Turn on']);
});

test('a key line is its own way in: its models come with the key, signed in or not, and it starts on that key', async () => {
  const { providerChoices, fillSetup, setupModel, setupChoice } = await import('../gui/app/session-setup.mjs');
  const keyModels = [{ id: 'key-model', title: 'Key model', efforts: ['high'], modes: [] }];
  const key = { id: 'key-1', name: 'Studio', provider: 'claude', last4: '3f9a', state: 'saved', origin: 'manual', models: keyModels };
  // Claude is found and not signed in (no client report): the subscription line asks for a sign-in, the key line is ready.
  const list = providerChoices({ items: [{ id: 'claude', found: true }], clients: [], keys: [key], language: 'en' });
  assert.deepEqual(list.map(item => [item.id, item.state, item.available]), [['claude', 'signed-out', false], ['claude:key', 'ready', true]]);
  assert.equal(list[1].account, 'key-1');
  // A key with an empty list of models (its program found none) is saved and not available; a program that is not found has no key line.
  assert.equal(providerChoices({ items: [{ id: 'claude', found: true }], clients: [], keys: [{ ...key, models: [] }], language: 'en' })[1].available, false);
  assert.deepEqual(providerChoices({ items: [{ id: 'claude', found: false }], clients: [], keys: [key], language: 'en' }).map(item => item.id), []);
  // Choosing it makes the Runs in choice on that key.
  const model = fillSetup(setupModel({ kind: 'agent', ordinal: 1, language: 'en' }), { items: [{ id: 'claude', found: true }], clients: [], keys: [key], templates: [{ id: 'executor', role: 'executor', title: 'Builder', description: 'x', revision: 'r' }] });
  assert.equal(model.providerId, 'claude:key');
  assert.deepEqual(setupChoice(model).runsIn, { client: 'claude', model: 'key-model', effort: 'auto', mode: null, account: 'key-1' });
});
