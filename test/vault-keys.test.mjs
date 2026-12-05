import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createVaultKeyProvider } from '../engine/relay-plus/vault.mjs';
import { VaultClientError } from '../engine/relay-plus/vault-client/index.js';
import { FAKE_KEY, everyFile, fakeSealer, world } from './p11-fixture.mjs';

// A Vault that is a value: what it lists and reads is set by the test, a failure is raised by the test, and every connection
// is counted and its close seen. No Vault, no account and no key of the person is touched.
function fakeVault() {
  const vault = { installed: true, entries: [{ id: 'entry-1', label: 'Studio key' }], value: FAKE_KEY, listFails: null, readFails: null, opened: 0, closed: 0, identities: [] };
  vault.provider = createVaultKeyProvider({
    installed: () => vault.installed,
    connectVault: async options => {
      vault.opened += 1; vault.identities.push(options.app);
      return { keys: {
        list: async () => { if (vault.listFails) throw new VaultClientError(vault.listFails); return vault.entries; },
        read: async id => { if (vault.readFails) throw new VaultClientError(vault.readFails, vault.readFails === 'key_approval_required' ? { prompt: '0'.repeat(32) } : undefined); assert.equal(id, vault.entries[0].id); return { key: vault.value }; },
      }, close: async () => { vault.closed += 1; } };
    },
  });
  return vault;
}

async function boot(t, vault) {
  return world(t, { ...fakeSealer, vaultKeyOptions: undefined, vaultKeys: vault.provider, ollama: { url: 'http://127.0.0.1:1' } });
}

test('a key is imported from Vault: one entry, origin vault, the value only sealed, and Vault left closed', async t => {
  const vault = fakeVault();
  const w = await boot(t, vault);
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data, { vault: 'ready', items: [] });
  const imported = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' });
  assert.equal(imported.status, 201, imported.raw);
  assert.deepEqual({ ...imported.json.data, id: 'x' }, { id: 'x', name: 'Studio', provider: 'codex', last4: FAKE_KEY.slice(-4), state: 'saved', origin: 'vault' });
  assert.deepEqual(vault.identities.at(0), { id: 'hivem1nd', name: 'ONEM1ND', kind: 'cosmic' });
  assert.equal(vault.opened, vault.closed, 'every connection to Vault was closed');
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items, [{ ...imported.json.data, models: [] }]);
  assert.ok(!imported.raw.includes(FAKE_KEY));
  for (const found of await everyFile(w.fixture.root)) assert.ok(!found.bytes.includes(FAKE_KEY), `the value is in ${path.basename(found.file)}`);
  // The same name again, from a new card (no keyId), is refused before Vault is asked for the value.
  const reads = vault.opened;
  const again = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'studio' });
  assert.equal(again.status, 409);
  assert.equal(again.json.error.code, 'key_name_taken');
  assert.equal(vault.opened, reads);
});

// QA round 2, finding 4, as the Executor decided: From Vault on a saved key's card fills that same card.
const TYPED = 'sk-test-TYPED9876543210fedcbaQRS-5678';
test('From Vault on a saved key card replaces that key\'s value under its own name: same id, origin vault, nothing else changed', async t => {
  const vault = fakeVault();
  const w = await boot(t, vault);
  const personal = (await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Personal', value: TYPED })).json.data;
  const studio = (await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: TYPED })).json.data;
  assert.deepEqual([personal.origin, personal.last4], ['manual', '5678']);
  const filled = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Personal', keyId: personal.id });
  assert.equal(filled.status, 201, filled.raw);
  assert.deepEqual(filled.json.data, { ...personal, last4: FAKE_KEY.slice(-4), origin: 'vault', provider: 'codex' });
  const listed = (await w.send('GET', '/settings/keys')).json.data.items.map(({ models, ...item }) => item);
  assert.deepEqual(listed, [filled.json.data, studio], 'one card filled, the other as it was, no new key');
  assert.equal(vault.opened, vault.closed);
  assert.ok(!filled.raw.includes(FAKE_KEY));
  for (const found of await everyFile(w.fixture.root)) for (const value of [FAKE_KEY, TYPED]) assert.ok(!found.bytes.includes(value), `a value is in ${path.basename(found.file)}`);
  // Only the card's own name is accepted: another key's name, a name that is not the card's, an unknown key and an empty name are refused
  // before Vault is asked.
  const opened = vault.opened;
  const ask = body => w.send('POST', '/settings/keys/import', { machine: w.machine, ...body });
  const refusals = [await ask({ name: 'Studio', keyId: personal.id }), await ask({ name: 'Third', keyId: personal.id }), await ask({ name: 'Personal', keyId: 'no-such-key' }),
    await ask({ name: '', keyId: personal.id }), await ask({ name: '' })];
  assert.deepEqual(refusals.map(answer => [answer.status, answer.json.error.code]),
    [[409, 'key_name_taken'], [422, 'invalid_body'], [404, 'key_not_found'], [422, 'invalid_body'], [422, 'invalid_body']]);
  assert.equal(vault.opened, opened, 'Vault was not asked for a refused import');
});

test('Vault locked: 423 vault_locked, nothing saved, and the state reads locked until a call finds it open', async t => {
  const vault = fakeVault();
  const w = await boot(t, vault);
  vault.listFails = 'locked';
  const locked = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' });
  assert.equal(locked.status, 423, locked.raw);
  assert.equal(locked.json.error.code, 'vault_locked');
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data, { vault: 'locked', items: [] });
  assert.equal(vault.opened, vault.closed);
  vault.listFails = null;
  assert.equal((await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' })).status, 201);
  assert.equal((await w.send('GET', '/settings/keys')).json.data.vault, 'ready');
});

test('Vault not found: 409 vault_missing without a connection, and the state reads missing', async t => {
  const vault = fakeVault();
  vault.installed = false;
  const w = await boot(t, vault);
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data, { vault: 'missing', items: [] });
  const missing = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' });
  assert.equal(missing.status, 409, missing.raw);
  assert.equal(missing.json.error.code, 'vault_missing');
  assert.equal(vault.opened, 0, 'Vault was not contacted');
  // A Vault that is installed but does not answer is missing too.
  vault.installed = true; vault.listFails = 'unavailable';
  const gone = await w.send('POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' });
  assert.equal(gone.status, 409);
  assert.equal(gone.json.error.code, 'vault_missing');
});

test('Vault wants the person: 403 vault_approval_required; Vault refusing the app, no key, many keys: their own refusals', async t => {
  const vault = fakeVault();
  const w = await boot(t, vault);
  const ask = async name => w.send('POST', '/settings/keys/import', { machine: w.machine, name });
  vault.readFails = 'key_approval_required';
  const approval = await ask('Studio');
  assert.equal(approval.status, 403, approval.raw);
  assert.equal(approval.json.error.code, 'vault_approval_required');
  assert.ok(!approval.raw.includes('0'.repeat(32)), 'the prompt id of Vault is not passed on');
  vault.readFails = null;
  vault.listFails = 'forbidden';
  const refused = await ask('Studio');
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'vault_refused');
  vault.listFails = null;
  vault.entries = [];
  assert.equal((await ask('Studio')).json.error.code, 'vault_no_key');
  vault.entries = [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }];
  assert.equal((await ask('Studio')).json.error.code, 'vault_many_keys');
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items, []);
  assert.equal(vault.opened, vault.closed);
  // A bad name is refused before Vault is asked.
  const opened = vault.opened;
  assert.equal((await ask('')).status, 422);
  assert.equal(vault.opened, opened);
});

test('the Vault key provider reads the rows of Vault in either shape and drops what is not a key row', async () => {
  for (const reply of [[{ id: 'a', label: 'One' }, { id: 7, label: 'No' }, { id: 'c' }], { items: [{ id: 'a', title: 'One' }] }]) {
    const provider = createVaultKeyProvider({ installed: () => true, connectVault: async () => ({ keys: { list: async () => reply }, close: async () => {} }) });
    assert.deepEqual(await provider.list(), [{ id: 'a', label: 'One' }]);
  }
  const broken = createVaultKeyProvider({ installed: () => true, connectVault: async () => ({ keys: { list: async () => 'no', read: async () => ({}) }, close: async () => {} }) });
  await assert.rejects(broken.list(), { code: 'unavailable' });
  await assert.rejects(broken.getKey('a'), { code: 'unavailable' });
  const throwing = createVaultKeyProvider({ installed: () => { throw new Error('boom'); } });
  assert.equal(throwing.installed(), false);
  assert.equal(throwing.state(), 'missing');
});
