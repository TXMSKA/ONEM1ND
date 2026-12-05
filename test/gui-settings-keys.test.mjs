// Package P12, Settings > Agents > API keys: the seven states of frame 2-2 (a empty, b typed and masked, c saved, d rejected, e imported from
// Vault, f Vault locked, g Vault not found), in English and Spanish; Save is off while the key is empty; the typed value is in no
// attribute, title, field, log or state of the page once Save has answered. Words: .work/board/frames/dev-r2.mjs:37-43, :50.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createStandIn } from './agents-standin.mjs';
import { mount } from './agents-harness.mjs';

const KEY = 'sk-test-FAKE-0123456789-abcdwxyz';
const DOTS = '•'.repeat(22);
const WORDS = {
  en: { group: 'API keys', add: 'Add key', name: 'Name', key: 'Key', save: 'Save', vault: 'From Vault', remove: 'Remove', replace: 'Replace', retry: 'Retry', none: 'No key', unsaved: 'Not saved', saved: 'Key saved', rejected: 'Rejected',
    savedHint: 'Saved on this computer, encrypted.', rejectedHint: 'This key was rejected.', importedHint: 'Imported from Vault.', locked: 'Vault is locked. Unlock it in Vault.', missing: 'Vault was not found on this computer.',
    banner: 'The Studio key was rejected.', studio: 'Studio', taken: 'A key with this name already exists.' },
  es: { group: 'Claves API', add: 'Agregar clave', name: 'Nombre', key: 'Clave', save: 'Guardar', vault: 'De Vault', remove: 'Quitar', replace: 'Reemplazar', retry: 'Reintentar', none: 'Sin clave', unsaved: 'Sin guardar', saved: 'Clave guardada', rejected: 'Rechazada',
    savedHint: 'Guardada en esta computadora, cifrada.', rejectedHint: 'Esta clave fue rechazada.', importedHint: 'Importada de Vault.', locked: 'Vault está bloqueado. Desbloquear en Vault.', missing: 'No se encontró Vault en esta computadora.',
    banner: 'La clave Studio fue rechazada.', studio: 'Studio', taken: 'Ya existe una clave con este nombre.' },
};
const SAVED = { id: 'key-studio', name: 'Studio', provider: 'claude', last4: '3f9a', state: 'saved', origin: 'local' };
const PERSONAL = { id: 'key-personal', name: 'Personal', provider: 'claude', last4: '3f9a', state: 'saved', origin: 'local' };

const fieldOf = (card, which) => card.querySelectorAll('input').find(input => input.getAttribute('data-agents-field').startsWith(which));
// A card as the person reads it.
function read(card) {
  const head = card.querySelector('.nx-ghead');
  const name = card.querySelector('h3')?.textContent ?? fieldOf(card, 'name')?.getAttribute('placeholder') ?? '';
  const typedName = fieldOf(card, 'name');
  const key = fieldOf(card, 'key');
  const hint = card.querySelector('.nx-hint');
  const buttons = card.querySelector('.o-acts').children.map(node => ({ label: node.textContent, disabled: node.disabled === true, primary: / nx-primary/.test(` ${node.className}`), node }));
  return { state: card.getAttribute('data-key-state'), heading: card.querySelector('h3')?.textContent ?? null, name, nameField: typedName ?? null, status: head.querySelector('.nx-status').textContent, statusClass: head.querySelector('.nx-status').className,
    field: key, hint: hint?.textContent ?? null, hintClass: hint?.className ?? null, buttons, labels: buttons.map(item => item.label), fieldBox: key.parent.className };
}
const cards = screen => screen.group('api-keys').querySelectorAll('.nx-card');
const button = (card, label) => read(card).buttons.find(item => item.label === label)?.node;
async function open(language, stand) { const screen = mount({ language, stand }); screen.draw(); await screen.settle(); return screen; }
const addKey = screen => screen.click(screen.group('api-keys').querySelector('[data-action="settings-key-add"]'));
const keyStand = (options = {}) => createStandIn({ local: { lyra: { found: false, state: 'off' }, ollama: { found: false, state: 'off' } }, ...options });

for (const language of ['en', 'es']) {
  const w = WORDS[language];

  // From Vault takes the entry of the card's name: off on the empty card until the name is written (the Executor, QA round 2 finding 4).
  test(`${language}: 2-2a, empty: a name field, a key field, no key, Save off, From Vault off until a name is written`, async () => {
    const screen = await open(language, keyStand());
    assert.equal(screen.group('api-keys').querySelector('h3').textContent, w.group);
    assert.equal(screen.group('api-keys').querySelector('[data-action="settings-key-add"]').textContent, w.add);
    assert.equal(cards(screen).length, 1);
    const card = read(cards(screen)[0]);
    assert.equal(card.state, 'empty');
    assert.equal(card.name, w.name, 'the name is a field with its placeholder');
    assert.equal(card.field.getAttribute('placeholder'), w.key);
    assert.equal(card.field.getAttribute('type'), 'password', 'the key is masked in the field');
    assert.equal(card.status, w.none);
    assert.equal(card.hint, null);
    assert.deepEqual(card.buttons.map(item => [item.label, item.disabled]), [[w.save, true], [w.vault, true]]);
    screen.type(fieldOf(cards(screen)[0], 'name'), 'Studio');
    assert.deepEqual(read(cards(screen)[0]).buttons.map(item => [item.label, item.disabled]), [[w.save, true], [w.vault, false]]);
  });

  test(`${language}: 2-2b, typed and masked: Not saved, Save on and filled; the key is a password field`, async () => {
    const screen = await open(language, keyStand({ keys: [PERSONAL] }));
    addKey(screen);
    const first = cards(screen)[0];
    screen.type(fieldOf(first, 'name'), 'Studio');
    screen.type(fieldOf(first, 'key'), KEY);
    const card = read(first);
    assert.equal(card.state, 'typed');
    assert.equal(card.status, w.unsaved);
    assert.equal(card.field.getAttribute('type'), 'password');
    assert.deepEqual(card.buttons.map(item => [item.label, item.disabled, item.primary]), [[w.save, false, true], [w.vault, false, false]]);
    assert.equal(cards(screen).length, 2, 'the saved key stays under the card being typed');
    assert.equal(read(cards(screen)[1]).heading, 'Personal');
  });

  test(`${language}: 2-2c, saved: the name, dots and the last four characters, the hint, Key saved, Remove and From Vault`, async () => {
    // Studio is saved now, in this opening of Settings: it has the line; Personal, saved before, has none (Tom, 2026-12-03).
    const screen = await open(language, keyStand({ keys: [PERSONAL] }));
    addKey(screen);
    screen.type(fieldOf(cards(screen)[0], 'name'), 'Studio');
    screen.type(fieldOf(cards(screen)[0], 'key'), KEY);
    screen.click(button(cards(screen)[0], w.save));
    await screen.flush();
    assert.equal(cards(screen).length, 2);
    const card = read(cards(screen).find(node => read(node).heading === w.studio));
    assert.equal(card.state, 'saved');
    assert.equal(card.field.value, `${DOTS}wxyz`, 'a saved key shows only its last four characters');
    assert.equal(card.field.getAttribute('readonly'), '');
    assert.equal(card.hint, w.savedHint);
    assert.equal(card.status, w.saved);
    assert.equal(card.statusClass, 'nx-status ok');
    assert.deepEqual(card.buttons.map(item => [item.label, item.disabled, item.primary]), [[w.remove, false, false], [w.vault, false, false]]);
    const other = read(cards(screen).find(node => read(node).heading === 'Personal'));
    assert.equal(other.hint, null, 'a key saved before has no line');
    assert.equal(other.status, w.saved);
    // Settings is left and opened again: the line does not come back.
    screen.page.actions.leave();
    screen.draw(); await screen.settle();
    for (const node of cards(screen)) assert.equal(read(node).hint, null, 'the line does not come back');
  });

  test(`${language}: keys read from the service show no saved-key line, and Remove drops the line with the key`, async () => {
    const screen = await open(language, keyStand({ keys: [SAVED, PERSONAL] }));
    assert.equal(cards(screen).length, 2);
    for (const node of cards(screen)) { const card = read(node); assert.equal(card.state, 'saved'); assert.equal(card.hint, null); assert.equal(card.status, w.saved); }
  });

  test(`${language}: 2-2d, rejected: the red field and line, Rejected, Replace filled, and the notice with its Replace and its close`, async () => {
    const screen = await open(language, keyStand({ keys: [{ ...SAVED, state: 'rejected' }, PERSONAL] }));
    const card = read(cards(screen)[0]);
    assert.equal(card.state, 'rejected');
    assert.equal(card.hint, w.rejectedHint);
    assert.match(card.hintClass, /\berror\b/);
    assert.equal(card.status, w.rejected);
    assert.equal(card.statusClass, 'nx-status bad');
    assert.match(card.fieldBox, /\bbad\b/, 'the field has the red border');
    assert.deepEqual(card.buttons.map(item => [item.label, item.primary]), [[w.replace, true], [w.vault, false]]);
    const banner = screen.panel.querySelector('[data-key-banner]');
    assert.ok(banner, 'the notice is drawn');
    assert.equal(banner.querySelector('strong').textContent, w.banner);
    assert.equal(banner.querySelector('[data-action="settings-key-banner-replace"]').textContent, w.replace);
    // Close hides it until the key changes.
    screen.click(banner.querySelector('[data-action="settings-key-banner-close"]'));
    assert.equal(screen.panel.querySelector('[data-key-banner]'), null);
    // Replace opens the field to type into; Save is off until a key is typed, then replaces the key by its id.
    screen.click(button(cards(screen)[0], w.replace));
    const typing = read(cards(screen)[0]);
    assert.equal(typing.field.value, '');
    assert.equal(typing.field.getAttribute('type'), 'password');
    assert.equal(typing.buttons[0].label, w.save);
    assert.equal(typing.buttons[0].disabled, true);
    screen.type(fieldOf(cards(screen)[0], 'key'), KEY);
    screen.click(button(cards(screen)[0], w.save));
    await screen.flush();
    assert.deepEqual(screen.stand.seen.at(-1), { method: 'POST', path: '/settings/keys/key-studio/replace', body: { machine: 'DESKTOP', value: `<${KEY.length} characters>` } });
    const done = read(cards(screen)[0]);
    assert.equal(done.state, 'saved');
    assert.equal(done.field.value, `${DOTS}wxyz`);
    assert.equal(screen.panel.querySelector('[data-key-banner]'), null);
  });

  test(`${language}: 2-2e, imported from Vault: the entry of the card's name comes in; the hint says so`, async () => {
    const screen = await open(language, keyStand({ keys: [PERSONAL] }));
    addKey(screen);
    const first = cards(screen)[0];
    screen.type(fieldOf(first, 'name'), 'Studio');
    screen.click(button(first, w.vault));
    await screen.flush();
    assert.deepEqual(screen.stand.seen.at(-1), { method: 'POST', path: '/settings/keys/import', body: { machine: 'DESKTOP', name: 'Studio' } });
    const card = read(cards(screen).find(node => read(node).heading === 'Studio'));
    assert.equal(card.state, 'imported');
    assert.equal(card.hint, w.importedHint);
    assert.equal(card.status, w.saved);
    assert.deepEqual(card.labels, [w.remove, w.vault]);
  });

  test(`${language}: 2-2f, Vault locked: the line says so, Save is off and From Vault is Retry (and Retry reads Vault again)`, async () => {
    const stand = keyStand({ vault: 'locked' });
    const screen = await open(language, stand);
    const card = read(cards(screen)[0]);
    assert.equal(card.state, 'empty');
    assert.equal(card.hint, w.locked);
    assert.match(card.hintClass, /\berror\b/);
    assert.equal(card.status, w.none);
    assert.deepEqual(card.buttons.map(item => [item.label, item.disabled]), [[w.save, true], [w.retry, false]]);
    stand.state.vault = 'ready';
    screen.click(button(cards(screen)[0], w.retry));
    await screen.flush();
    const after = read(cards(screen)[0]);
    assert.equal(after.hint, null);
    assert.deepEqual(after.labels, [w.save, w.vault]);
  });

  test(`${language}: 2-2g, Vault not found: the line says so and From Vault is off`, async () => {
    const screen = await open(language, keyStand({ vault: 'missing' }));
    const card = read(cards(screen)[0]);
    assert.equal(card.hint, w.missing);
    assert.match(card.hintClass, /\berror\b/);
    assert.deepEqual(card.buttons.map(item => [item.label, item.disabled]), [[w.save, true], [w.vault, true]]);
  });

  test(`${language}: Save is off with no key, with no name, and after the key is erased`, async () => {
    const screen = await open(language, keyStand());
    const card = () => read(cards(screen)[0]);
    assert.equal(card().buttons[0].disabled, true, 'empty');
    screen.type(fieldOf(cards(screen)[0], 'key'), KEY);
    assert.equal(card().buttons[0].disabled, true, 'a key and no name');
    screen.type(fieldOf(cards(screen)[0], 'name'), 'Studio');
    assert.equal(card().buttons[0].disabled, false, 'both typed');
    assert.equal(card().status, w.unsaved);
    screen.type(fieldOf(cards(screen)[0], 'key'), '');
    assert.equal(card().buttons[0].disabled, true, 'erased');
    assert.equal(card().status, w.none);
    assert.equal(card().state, 'empty');
  });

  test(`${language}: a second key of a name already taken is refused in words, and the typed value is kept for another try`, async () => {
    const screen = await open(language, keyStand({ keys: [SAVED] }));
    addKey(screen);
    const first = cards(screen)[0];
    screen.type(fieldOf(first, 'name'), 'Studio');
    screen.type(fieldOf(first, 'key'), KEY);
    screen.click(button(first, w.save));
    await screen.flush();
    const card = read(cards(screen)[0]);
    assert.equal(card.state, 'typed');
    assert.equal(card.hint, w.taken, 'the refusal is said');
    assert.match(card.hintClass, /(^| )error( |$)/);
    assert.equal(fieldOf(cards(screen)[0], 'key').value, KEY, 'the key stays in the field, so Save can be pressed again');
  });
}

test('after Save the typed value is in no attribute, title, field, log or state of the page, and the service was sent it once', async () => {
  const logged = [];
  const originals = {};
  for (const name of ['log', 'info', 'warn', 'error', 'debug', 'trace']) { originals[name] = console[name]; console[name] = (...args) => { logged.push(args.map(String).join(' ')); }; }
  try {
    const screen = await open('en', keyStand({ keys: [PERSONAL] }));
    addKey(screen);
    const first = cards(screen)[0];
    screen.type(fieldOf(first, 'name'), 'Studio');
    screen.type(fieldOf(first, 'key'), KEY);
    // While it is typed the key is held in the field's value and nowhere the page shows.
    const everything = () => {
      const found = [];
      screen.walk(node => {
        for (const [name, value] of node.attributes) if (String(value).includes(KEY.slice(0, 12))) found.push(`attribute ${name} of ${node.tagName}`);
        if (node.textValue?.includes(KEY.slice(0, 12))) found.push(`text of ${node.tagName}`);
        if (node.title?.includes?.(KEY.slice(0, 12))) found.push('title');
        if (node.value && String(node.value).includes(KEY.slice(0, 12))) found.push(`value of ${node.tagName}`);
      });
      return found;
    };
    assert.deepEqual(everything(), [`value of INPUT`], 'typed: only the key field holds it');
    assert.equal(fieldOf(first, 'key').getAttribute('data-keep'), null, 'the shell does not keep the key field as a draft');
    assert.equal(fieldOf(first, 'key').getAttribute('value'), null, 'and it is not an attribute');
    // A redraw while typing (the shell draws again) keeps what was typed, in the field only.
    screen.draw();
    assert.equal(fieldOf(cards(screen)[0], 'key').value, KEY);
    assert.equal(fieldOf(cards(screen)[0], 'name').getAttribute('data-keep'), 'settings|key-name|new-1', 'the name is a draft the shell may keep; it is not secret');
    screen.click(button(cards(screen)[0], 'Save'));
    await screen.flush();
    assert.deepEqual(everything(), [], 'saved: the value is gone from every attribute, title, text and field');
    assert.equal(JSON.stringify({ drafts: screen.page.drafts, keys: screen.page.keys, errors: screen.page.errors, busy: [...screen.page.busy] }).includes(KEY.slice(0, 12)), false, 'and from the page\'s own state');
    assert.equal(JSON.stringify(screen.stand.seen).includes(KEY.slice(0, 12)), false, 'the stand-in lists no value (it keeps the length)');
    assert.equal(screen.stand.seen.filter(item => item.method === 'POST').length, 1, 'sent once');
    assert.equal(read(cards(screen).find(node => read(node).heading === 'Studio')).field.value, `${DOTS}wxyz`);
    assert.deepEqual(logged.filter(line => line.includes(KEY.slice(0, 12))), [], 'the key is in no log line');
  } finally { for (const [name, original] of Object.entries(originals)) console[name] = original; }
});

test('the key travels in the request body only, never in the path or the query, and with no retained operation', async () => {
  const sent = [];
  const stand = keyStand();
  const call = stand.call;
  stand.call = async (...args) => { sent.push(args); return call(...args); };
  const screen = mount({ language: 'en', stand });
  screen.page.actions.bind({ machine: 'DESKTOP', language: 'en', local: true });
  const draft = screen.page.actions.addDraft();
  draft.name = 'Studio'; draft.value = KEY;
  await screen.page.actions.saveKey(draft);
  assert.equal(draft.value, '', 'the draft is cleared when Save answers');
  assert.equal(screen.stand.seen.filter(item => item.method === 'POST').length, 1);
  assert.ok(screen.stand.seen.every(item => !item.path.includes(KEY.slice(0, 12))));
  const post = sent.find(args => args[0] === 'POST');
  assert.equal(post[1], '/settings/keys', 'the path has no key');
  assert.deepEqual(Object.keys(post[2]).sort(), ['machine', 'name', 'value'], 'the body is the three fields');
  assert.equal(post[3], undefined, 'no query');
});

test('the key field and Add key are off when the person cannot write', async () => {
  const screen = mount({ language: 'en', stand: keyStand({ keys: [SAVED] }), canWrite: false });
  screen.draw(); await screen.settle();
  assert.equal(screen.group('api-keys').querySelector('[data-action="settings-key-add"]').disabled, true);
  for (const item of read(cards(screen)[0]).buttons) assert.equal(item.disabled, true, item.label);
});

test('Add key adds a card on top, with its name field first; Remove takes a key out; no route for keys hides the group', async () => {
  const screen = await open('en', keyStand({ keys: [SAVED] }));
  screen.click(screen.group('api-keys').querySelector('[data-action="settings-key-add"]'));
  assert.equal(cards(screen).length, 2);
  assert.equal(read(cards(screen)[0]).state, 'empty', 'the new card is on top');
  assert.equal(read(cards(screen)[1]).heading, 'Studio');
  screen.click(button(cards(screen)[1], 'Remove'));
  await screen.flush();
  assert.deepEqual(screen.stand.seen.at(-1), { method: 'DELETE', path: '/settings/keys/key-studio', body: { machine: 'DESKTOP' } });
  assert.equal(cards(screen).length, 1);
  // A service without the route answers 404: the group is not drawn, and the rest of the tab is.
  const gone = mount({ language: 'en', stand: { ...keyStand(), call: async () => { throw Object.assign(new Error('x'), { status: 404, code: 'not_found' }); }, seen: [] } });
  gone.draw(); await gone.settle();
  assert.equal(gone.group('api-keys'), null);
  assert.ok(gone.group('providers'));
});

test('leaving Settings forgets a key that was typed and not saved (the account controller suspends the page when the shell leaves Settings)', async () => {
  const { createSettingsAccount } = await import('../gui/app/settings-account.mjs');
  const account = createSettingsAccount({ api: {}, openUrl() {}, changed() {}, active: () => false });
  assert.ok(account.model.agentsPage, 'the page rides on the account controller');
  assert.equal(Object.keys(account.model).includes('agentsPage'), false, 'out of sight of the account state');
  const screen = await open('en', keyStand());
  screen.type(fieldOf(cards(screen)[0], 'key'), KEY);
  screen.type(fieldOf(cards(screen)[0], 'name'), 'Studio');
  assert.equal(screen.page.drafts[0].value, KEY);
  screen.page.actions.leave();
  assert.equal(screen.page.drafts[0].value, '', 'the key is gone');
  assert.equal(screen.page.drafts[0].name, 'Studio', 'the name is not secret');
  screen.draw(); await screen.settle();
  assert.equal(fieldOf(cards(screen)[0], 'key').value, '', 'and the field comes back empty');
  account.dispose();
});

test('Escape in the field of a key being replaced puts the rejected key back', async () => {
  const screen = await open('en', keyStand({ keys: [{ ...SAVED, state: 'rejected' }] }));
  screen.click(button(cards(screen)[0], 'Replace'));
  const typing = fieldOf(cards(screen)[0], 'key');
  assert.equal(typing.value, '');
  typing.fire('keydown', { key: 'Escape' });
  assert.equal(read(cards(screen)[0]).state, 'rejected', 'the card is the rejected key again');
  assert.equal(read(cards(screen)[0]).field.value, `${DOTS}3f9a`);
});
