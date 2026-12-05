import './relay-local-state.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, rename } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { openMemberIdentity } from '../engine/relan/rekey.mjs';
import { createRoster } from '../engine/relan/roster.mjs';
import { acceptedPolicy } from '../engine/relay/record-auth.mjs';
import { createRelayWakePersistence } from '../engine/relay/store.mjs';
import { dispose, makeCoreFixture } from './core-fixture.mjs';

test('standalone policy revisions keep detached evidence outside the policy listing', async t => {
  const fixture = await makeCoreFixture();
  t.after(() => dispose(fixture));
  const { paths, machine, store } = fixture;
  const identity = await openMemberIdentity({ localDirectory: paths.localDirectory, store });
  const roster = createRoster({ machine, identity, relanId: randomUUID(), legacy: false });
  const persistence = await createRelayWakePersistence({ mindPath: paths.mind, hostname: machine,
    localDirectory: paths.localDirectory, aclRunner: store.aclRunner });
  const key = createHash('sha256').update('standalone consent').digest('hex');
  const original = { kind: 'relay-wake-policy', version: 1, key, enabled: true };
  const revoked = { ...original, enabled: false };
  await persistence.write('policies', key, original);
  const relay = path.join(paths.mind, 'user', 'relay');
  const wake = path.join(relay, 'wake');
  const policies = path.join(wake, 'policies');
  assert.deepEqual(await readdir(policies), [key + '.json']);
  assert.deepEqual(await readdir(wake), ['policies']);
  const viewer = { ...paths, localDirectory: path.join(fixture.root, 'other-machine') };
  // Folder sync can deliver r6 evidence after a newer writer created the sibling.
  const legacy = path.join(policies, 'proofs');
  await mkdir(legacy);
  await rename(path.join(relay, 'policy-proofs', key + '.json'), path.join(legacy, key + '.json'));
  assert.deepEqual(acceptedPolicy(viewer, key, original, roster), original);
  assert.deepEqual(await persistence.read('policies', key), original);
  await persistence.write('policies', key, revoked);

  assert.deepEqual(acceptedPolicy(viewer, key, original, roster), original);
  assert.deepEqual(acceptedPolicy(viewer, key, revoked, roster), revoked);
  assert.deepEqual(await readdir(policies), [key + '.json']);
  assert.equal(await persistence.remove('policies', key), true);
  assert.deepEqual(await readdir(policies), []);
  assert.equal(acceptedPolicy(viewer, key, revoked, roster), null);
});
