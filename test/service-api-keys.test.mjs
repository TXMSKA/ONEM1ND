import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { addKey, apiKeysPath } from '../engine/service/api-keys.mjs';
import { FAKE_KEY, OTHER_KEY, everyFile, fakeSealer, world } from './p11-fixture.mjs';

const options = { ...fakeSealer, vaultKeyOptions: { installed: () => false }, ollama: { url: 'http://127.0.0.1:1' } };
const ITEM = ['id', 'last4', 'name', 'origin', 'provider', 'state'];

test('the key routes answer, refuse, and never carry the value', async t => {
  const w = await world(t, options);
  const body = extra => ({ machine: w.machine, ...extra });

  // Nothing saved: the list is empty and Vault, not installed, is missing.
  const empty = await w.send('GET', '/settings/keys');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.json.data, { vault: 'missing', items: [] });

  // Add: the item, with the provider not set, the last four characters, state saved, origin manual.
  const added = await w.send('POST', '/settings/keys', body({ name: 'Studio', value: FAKE_KEY }));
  assert.equal(added.status, 201, added.raw);
  assert.deepEqual(Object.keys(added.json.data).sort(), ITEM);
  assert.deepEqual({ ...added.json.data, id: 'x' }, { id: 'x', name: 'Studio', provider: 'codex', last4: FAKE_KEY.slice(-4), state: 'saved', origin: 'manual' });
  // The provider is read from the beginning of the key ("sk-", not "sk-ant-"); no request leaves a test with no fetch of its own, so it stays saved.
  const id = added.json.data.id;

  // The list carries the same item, and the models one probe of its program found (none here: no program is set up).
  const listed = await w.send('GET', '/settings/keys');
  assert.deepEqual(listed.json.data.items, [{ ...added.json.data, models: [] }]);

  // A second key of the same name is refused, whatever the letter case, and nothing is added.
  for (const name of ['Studio', 'studio', ' STUDIO ']) {
    const same = await w.send('POST', '/settings/keys', body({ name, value: OTHER_KEY }));
    assert.equal(same.status, 409, same.raw);
    assert.equal(same.json.error.code, 'key_name_taken');
  }
  assert.equal((await w.send('GET', '/settings/keys')).json.data.items.length, 1);

  // Bad bodies: 422 invalid_body for the name and the value, 400 unknown_field for an extra field, 422 for a missing one.
  for (const bad of [{ name: '', value: OTHER_KEY }, { name: 'x'.repeat(41), value: OTHER_KEY }, { name: 'A\u0001', value: OTHER_KEY }, { name: 'Two', value: 'short' },
    { name: 'Two', value: 'has a space inside the key' }, { name: 'Two', value: 7 }, { name: 7, value: OTHER_KEY }]) {
    const refused = await w.send('POST', '/settings/keys', body(bad));
    assert.equal(refused.status, 422, JSON.stringify(Object.keys(bad)) + refused.raw);
    assert.equal(refused.json.error.code, 'invalid_body');
  }
  assert.equal((await w.send('POST', '/settings/keys', body({ name: 'Two' }))).status, 422);
  const unknown = await w.send('POST', '/settings/keys', body({ name: 'Two', value: OTHER_KEY, provider: 'claude' }));
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.code, 'unknown_field');

  // Another computer is refused on every key route, before anything is read or written.
  for (const [method, target, extra] of [['POST', '/settings/keys', { name: 'Two', value: OTHER_KEY }], ['POST', `/settings/keys/${id}/replace`, { value: OTHER_KEY }],
    ['DELETE', `/settings/keys/${id}`, {}], ['POST', '/settings/keys/import', { name: 'Two' }]]) {
    const refused = await w.send(method, target, { machine: 'SOMEWHERE-ELSE', ...extra });
    assert.equal(refused.status, 409, `${method} ${target}: ${refused.raw}`);
    assert.equal(refused.json.error.code, 'machine_unavailable');
  }

  // Replace: the same id, the new last four, and the old value gone. An unknown key is 404.
  const replaced = await w.send('POST', `/settings/keys/${id}/replace`, body({ value: OTHER_KEY }));
  assert.equal(replaced.status, 200, replaced.raw);
  assert.deepEqual(replaced.json.data, { ...added.json.data, last4: OTHER_KEY.slice(-4) });
  const missing = await w.send('POST', `/settings/keys/${randomUUID()}/replace`, body({ value: OTHER_KEY }));
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'key_not_found');
  assert.equal((await w.send('POST', `/settings/keys/${id}/replace`, body({ value: 'short' }))).status, 422);

  // The file holds the sealed text, the name and the last four, and neither value in clear.
  const file = await readFile(apiKeysPath({ paths: w.paths }), 'utf8');
  assert.ok(file.includes('"sealed"') && file.includes('Studio') && file.includes(OTHER_KEY.slice(-4)));
  for (const secret of [FAKE_KEY, OTHER_KEY, FAKE_KEY.slice(0, -4), OTHER_KEY.slice(0, -4)]) assert.ok(!file.includes(secret), 'the file holds a value in clear');

  // Remove: { removed: true }, then 404.
  const removed = await w.send('DELETE', `/settings/keys/${id}`, body({}));
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json.data, { removed: true });
  const again = await w.send('DELETE', `/settings/keys/${id}`, body({}));
  assert.equal(again.status, 404);
  assert.equal(again.json.error.code, 'key_not_found');
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items, []);

  // No answer of this whole run carried a value.
  for (const found of await everyFile(w.fixture.root)) {
    assert.ok(!found.bytes.includes(FAKE_KEY) && !found.bytes.includes(OTHER_KEY), `a value is in ${path.basename(found.file)}`);
  }
});

test('a key route is for the desktop only, and a key route needs an idempotency key to change anything', async t => {
  const w = await world(t, options);
  for (const audience of ['phone', 'agent']) {
    const caller = w.core.credentials.issue({ audience, unitId: 'root:master', capabilities: ['read'], expiresAt: null });
    for (const [method, target, extra] of [['GET', '/settings/keys'], ['POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: FAKE_KEY }],
      ['POST', '/settings/keys/import', { machine: w.machine, name: 'Studio' }], ['GET', '/settings/local'], ['GET', '/settings/local-models']]) {
      const denied = await w.send(method, target, extra, { as: caller.token });
      assert.equal(denied.status, 403, `${audience} ${method} ${target}: ${denied.raw}`);
    }
  }
  const noKey = await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: FAKE_KEY }, { key: false });
  assert.equal(noKey.status, 400);
  assert.equal(noKey.json.error.code, 'idempotency_required');
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items, []);
});

test('the same request sent twice saves one key, and the same idempotency key with another value is refused', async t => {
  const w = await world(t, options);
  const key = randomUUID();
  const first = await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: FAKE_KEY }, { key });
  const second = await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: FAKE_KEY }, { key });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.deepEqual(second.json.data, first.json.data);
  const other = await w.send('POST', '/settings/keys', { machine: w.machine, name: 'Studio', value: OTHER_KEY }, { key });
  assert.equal(other.status, 409);
  assert.equal(other.json.error.code, 'idempotency_conflict');
  assert.equal((await w.send('GET', '/settings/keys')).json.data.items.length, 1);
  // The request is kept in memory only: no receipt on disk holds a value or a hash of it.
  for (const found of await everyFile(w.fixture.root)) {
    if (/receipts/.test(found.file)) assert.ok(!/settings[\\/]keys/.test(found.bytes.toString('utf8')), `a receipt of a key route is on disk: ${found.file}`);
  }
});

test('off Windows a key cannot be saved: 409 keys_unavailable, and nothing is written', async t => {
  const w = await world(t, { vaultKeyOptions: { installed: () => false }, ollama: { url: 'http://127.0.0.1:1' } });
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    const refused = await addKey({ store: w.fixture.store, paths: w.paths }, { name: 'Studio', value: FAKE_KEY });
    assert.fail(`saved: ${JSON.stringify(refused)}`);
  } catch (error) {
    assert.equal(error.status, 409);
    assert.equal(error.code, 'keys_unavailable');
    assert.ok(!String(error.message).includes(FAKE_KEY));
  } finally { Object.defineProperty(process, 'platform', real); }
  assert.deepEqual((await w.send('GET', '/settings/keys')).json.data.items, []);
});
