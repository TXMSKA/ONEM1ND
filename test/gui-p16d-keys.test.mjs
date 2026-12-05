import assert from 'node:assert/strict';
import test from 'node:test';
import { createStandIn } from './agents-standin.mjs';
import { mount } from './agents-harness.mjs';

// QA finding 8 (board 2-2b): a name typed in a new key card reads as the card's heading, 20 px high, once the person goes on to the key;
// the field comes back when the name has the focus again, and an empty name stays a field with its placeholder (2-2a).

const stand = () => createStandIn({ local: { lyra: { found: false, state: 'off' }, ollama: { found: false, state: 'off' } } });
const fieldOf = (card, which) => card.querySelectorAll('input').find(input => input.getAttribute('data-agents-field').startsWith(which));

for (const language of ['en', 'es']) {
  test(`${language}: the typed name is the heading when it is not being edited, and a field when it has the focus`, async () => {
    const screen = mount({ language, stand: stand() });
    screen.draw(); await screen.settle();
    screen.click(screen.group('api-keys').querySelector('[data-action="settings-key-add"]'));
    const card = () => screen.group('api-keys').querySelectorAll('.nx-card').find(node => node.getAttribute('data-key-card').startsWith('new-'));
    const name = fieldOf(card(), 'name'), box = name.parent;
    assert.doesNotMatch(box.className, /as-heading/, 'an empty name is a field (2-2a)');
    screen.type(name, 'Studio');
    assert.doesNotMatch(box.className, /as-heading/, 'while it is being typed it is a field');
    name.fire('blur');
    assert.match(box.className, /nx-name-input as-heading/, 'the person went on to the key: the name is the heading');
    name.fire('focus');
    assert.doesNotMatch(box.className, /as-heading/, 'back in the name: the field');
    screen.type(name, '');
    name.fire('blur');
    assert.doesNotMatch(box.className, /as-heading/, 'an emptied name is a field again');
  });
}

// QA round 2 (boards 2-2e, 2-2f, 2-2g).
const SAVED = [{ id: 'key-personal', name: 'Personal', provider: 'claude', last4: '3f9a', state: 'saved', origin: 'local' }];
const cardsOf = screen => screen.group('api-keys').querySelectorAll('.nx-card');
const labels = card => card.querySelector('.o-acts').children.map(node => ({ label: node.textContent, disabled: node.disabled === true }));

for (const language of ['en', 'es']) {
  const w = language === 'es' ? { retry: 'Reintentar', vault: 'De Vault', remove: 'Quitar', imported: 'Importada de Vault.' } : { retry: 'Retry', vault: 'From Vault', remove: 'Remove', imported: 'Imported from Vault.' };

  for (const vault of ['locked', 'missing']) {
    test(`${language}: Vault ${vault} is said on the card being typed; a saved key's From Vault stays as it is (2-2${vault === 'locked' ? 'f' : 'g'})`, async () => {
      const screen = mount({ language, stand: createStandIn({ vault, keys: SAVED, local: { lyra: { found: false, state: 'off' }, ollama: { found: false, state: 'off' } } }) });
      screen.draw(); await screen.settle();
      screen.click(screen.group('api-keys').querySelector('[data-action="settings-key-add"]'));
      const [typing, saved] = cardsOf(screen);
      assert.equal(typing.getAttribute('data-key-card').startsWith('new-'), true);
      const typed = labels(typing), kept = labels(saved);
      assert.equal(typed.at(-1).label, vault === 'locked' ? w.retry : w.vault);
      assert.equal(typed.at(-1).disabled, vault === 'missing', 'not found: the card being typed has From Vault off');
      assert.deepEqual(kept, [{ label: w.remove, disabled: false }, { label: w.vault, disabled: false }], 'the saved key keeps Remove and From Vault, on');
    });
  }

  test(`${language}: the key just imported from Vault is the first card and carries the line (2-2e)`, async () => {
    const screen = mount({ language, stand: createStandIn({ vault: 'ready', keys: SAVED, local: { lyra: { found: false, state: 'off' }, ollama: { found: false, state: 'off' } } }) });
    screen.draw(); await screen.settle();
    screen.click(screen.group('api-keys').querySelector('[data-action="settings-key-add"]'));
    const card = cardsOf(screen).find(node => node.getAttribute('data-key-card').startsWith('new-'));
    const name = card.querySelectorAll('input').find(input => input.getAttribute('data-agents-field').startsWith('name'));
    screen.type(name, 'Studio');
    screen.click(card.querySelector('[data-action="settings-key-vault"]'));
    await screen.flush();
    const [first, second] = cardsOf(screen);
    assert.deepEqual([first.querySelector('h3')?.textContent, second.querySelector('h3')?.textContent], ['Studio', 'Personal']);
    assert.equal(first.querySelector('.nx-hint')?.textContent, w.imported);
    assert.equal(second.querySelector('.nx-hint'), null, 'the line is only on the key just imported');
  });
}
