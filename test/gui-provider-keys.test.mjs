// Package P12, the provider list of the setup card: the key lines of frames 4-01a..c. A provider that takes an API key has a second line
// right under its subscription: "Claude API, Key saved", "OpenAI API, No key". The line is the key's own choice (the key is an account of
// its provider), in English and Spanish. Frame source: .work/board/frames/dev-r4.mjs:38-57 (the rows), dev-night.mjs:91-96 (4-01d).
import assert from 'node:assert/strict';
import test from 'node:test';
import { copy, document, nodes } from './add-dom-fixture.mjs';
import { sessionText } from '../gui/app/session-copy.mjs';

const setup = () => import('../gui/app/session-setup.mjs');
const attr = (root, name, value) => nodes(root).filter(node => node.attributes?.[name] !== undefined && (value === undefined || node.attributes[name] === value));
const MODELS = [{ id: 'opus-5-5', title: 'Opus 5.5', efforts: ['low', 'high'], modes: [] }];
const CLAUDE = { id: 'claude', title: 'Claude', connected: true, models: MODELS };
const CODEX = { id: 'codex', title: 'OpenAI', connected: true, models: [{ id: 'gpt-5', title: 'GPT-5', efforts: ['low', 'high'], modes: [] }] };
const CURSOR = { id: 'cursor', title: 'Cursor', connected: true, models: [{ id: 'auto', title: 'Auto', efforts: [], modes: [] }] };
const ITEMS = [{ id: 'claude', found: true }, { id: 'codex', found: true }, { id: 'cursor', found: true }];
const KEY = { id: 'key-1', name: 'Studio', provider: 'claude', last4: '3f9a', state: 'saved', origin: 'local' };
const WORDS = {
  en: { saved: 'Key saved', none: 'No key', rejected: 'Rejected', claude: 'Claude', codex: 'OpenAI', signIn: 'Sign in' },
  es: { saved: 'Clave guardada', none: 'Sin clave', rejected: 'Rechazada', claude: 'Claude', codex: 'OpenAI', signIn: 'Iniciar sesión' },
};
// The words of the provider lines themselves are the setup card's own (session-copy.mjs), not the frame's "Signed in" and "Signed out":
// the difference is listed in the report of P12. Only the key lines are the package's.
// The rows of the list as the person reads them: name, tag, second line.
const part = (row, name) => nodes(row).find(node => (node.className ?? '').split(/\s+/).includes(name));
const rowsOf = list => attr(list, 'data-option').map(row => ({ id: row.attributes['data-option'], key: row.attributes['data-provider-key'] === 'true', name: copy(part(row, 'ss-pn')).replace(/\s+/g, ' ').trim(),
  detail: copy(part(row, 'ss-ps')), state: row.attributes['data-provider-state'], disabled: row.attributes['aria-disabled'] === 'true', selected: row.attributes['aria-selected'] === 'true' }));
async function listWith(language, { clients, items = ITEMS, keys = [], providerId = null }) {
  const { fillSetup, renderSetupBlock, setupModel } = await setup();
  const model = fillSetup(setupModel({ kind: 'agent', ordinal: 1, language }), { items, clients, keys, templates: [{ id: 'executor', role: 'executor', title: 'Builder', description: 'x', revision: 'r' }] });
  if (providerId) model.providerId = providerId;
  model.open = 'provider';
  const block = renderSetupBlock(document, model, {});
  return { model, block, list: attr(block, 'data-setup-list', 'provider')[0] };
}

for (const language of ['en', 'es']) {
  const w = { ...WORDS[language], signedIn: sessionText(language, 'signedIn'), notSignedIn: sessionText(language, 'notSignedIn') };

  test(`${language}: 4-01a, few: Claude signed in, and Claude API with its key saved right under it`, async () => {
    const { list, model } = await listWith(language, { clients: [CLAUDE], items: [{ id: 'claude', found: true }], keys: [KEY], providerId: 'claude' });
    const rows = rowsOf(list).filter(row => row.id !== 'lyra');
    assert.deepEqual(rows.map(row => [row.id, row.key, row.name, row.detail]), [['claude', false, w.claude, w.signedIn], ['claude:key', true, `${w.claude} API`, w.saved]]);
    assert.equal(rows[0].selected, true, 'the subscription is the chosen line, with its check');
    assert.equal(rows[1].disabled, false, 'a saved key is a line that can be chosen');
    // The tag is its own small word, as the frame draws it.
    assert.deepEqual(nodes(list).filter(node => (node.className ?? '').split(/\s+/).includes('ss-api')).map(node => copy(node)), ['API']);
    assert.equal(model.lists.providers.find(item => item.id === 'claude:key').account, 'key-1', 'the key is the account of its provider');
  });

  test(`${language}: 4-01b, some: both providers have a key line (No key for OpenAI), Cursor signed out has none`, async () => {
    const { list } = await listWith(language, { clients: [CLAUDE, CODEX], keys: [KEY], providerId: 'claude' });
    const rows = rowsOf(list).filter(row => row.id !== 'lyra');
    assert.deepEqual(rows.map(row => [row.id, row.name, row.detail]), [
      ['claude', w.claude, w.signedIn], ['claude:key', `${w.claude} API`, w.saved],
      ['codex', w.codex, w.signedIn], ['codex:key', `${w.codex} API`, w.none],
      ['cursor', 'Cursor', w.notSignedIn],
    ]);
    assert.equal(rows.find(row => row.id === 'codex:key').disabled, true, 'No key is not a line to choose');
    const signIn = attr(list, 'data-action', 'provider-sign-in');
    assert.equal(signIn.length, 1, 'Sign in stays on the signed out provider only');
    assert.equal(copy(signIn[0]), w.signIn);
  });

  test(`${language}: 4-01c, many: Cursor signed in has no key line, and the key lines keep the place of their provider`, async () => {
    const { list } = await listWith(language, { clients: [CLAUDE, CODEX, CURSOR], keys: [KEY], providerId: 'claude' });
    const ids = rowsOf(list).map(row => row.id).filter(id => id !== 'lyra');
    assert.deepEqual(ids, ['claude', 'claude:key', 'codex', 'codex:key', 'cursor']);
  });

  test(`${language}: a rejected key is a line that says so and cannot be chosen; the next saved key takes its place`, async () => {
    const { list } = await listWith(language, { clients: [CLAUDE], items: [{ id: 'claude', found: true }], keys: [{ ...KEY, state: 'rejected' }], providerId: 'claude' });
    assert.deepEqual(rowsOf(list).filter(row => row.key).map(row => [row.detail, row.disabled]), [[w.rejected, true]]);
    const second = await listWith(language, { clients: [CLAUDE], items: [{ id: 'claude', found: true }], keys: [{ ...KEY, state: 'rejected' }, { ...KEY, id: 'key-2', name: 'Personal' }], providerId: 'claude' });
    assert.deepEqual(rowsOf(second.list).filter(row => row.key).map(row => [row.detail, row.disabled]), [[w.saved, false]]);
    assert.equal(second.model.lists.providers.find(item => item.key).account, 'key-2');
  });
}

test('choosing the key line sends the key as the account of its provider', async () => {
  const { providerChoices, setupChoice } = await setup();
  const choices = providerChoices({ items: ITEMS, clients: [CLAUDE], keys: [KEY], language: 'en' });
  const line = choices.find(item => item.id === 'claude:key');
  assert.equal(line.client, 'claude');
  assert.equal(line.available, true);
  const model = { lists: { provider: line, model: MODELS[0], presets: [{ id: 'executor' }], places: [] }, effort: 'auto', presetId: 'executor', worksId: null, kind: 'overseer', folders: [] };
  assert.deepEqual(setupChoice(model).runsIn, { client: 'claude', model: 'opus-5-5', effort: 'auto', mode: null, account: 'key-1' });
});

test('a key with no signed-in provider to name its models is a line that cannot be chosen yet, and no key is no line for a provider that takes none', async () => {
  const { providerChoices } = await setup();
  const out = providerChoices({ items: [{ id: 'claude', found: true }, { id: 'cursor', found: true }], clients: [], keys: [KEY], language: 'en' });
  const line = out.find(item => item.id === 'claude:key');
  assert.equal(line.available, false);
  assert.equal(line.detail, 'Key saved');
  assert.equal(out.find(item => item.id === 'cursor:key'), undefined, 'Cursor takes no key');
  // With no keys given (the service has no key route) the list is the list it was: no key line at all.
  const plain = providerChoices({ items: ITEMS, clients: [CLAUDE, CODEX], language: 'en' });
  assert.deepEqual(plain.filter(item => item.key), []);
  // With an empty list (the route answered: nothing saved) a provider that takes a key offers the line "No key".
  const empty = providerChoices({ items: ITEMS, clients: [CLAUDE, CODEX], keys: [], language: 'en' });
  assert.deepEqual(empty.filter(item => item.key).map(item => [item.id, item.detail]), [['claude:key', 'No key'], ['codex:key', 'No key']]);
});
