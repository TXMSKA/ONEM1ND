import assert from 'node:assert/strict';
import test from 'node:test';
import { closeHome, openHome, pollHome, status } from '../engine/service/home.mjs';
import { createCredentialStore } from '../engine/service/security.mjs';
import { pairPhone } from './phone-pairing.mjs';

// B21e third correction: home access holds no key or code to exchange, so nothing can be guessed or locked; a phone is let in
// only through the approved pairing (test/service-devices.test.mjs).
function context() {
  const clock = { now: Date.parse('2026-10-13T12:00:00.000Z') };
  return { clock, now: () => clock.now, credentials: createCredentialStore({ now: () => clock.now }),
    interfaces: () => [{ name: 'Ethernet', address: '192.168.1.20', netmask: '255.255.255.0', internal: false }],
    listen: async (address) => ({ address: address.address, netmask: address.netmask, port: 43123, close: async () => {} }),
    bus: { emit() {} } };
}

test('home access holds and hands out no key or code', async (t) => {
  const home = context();
  t.after(() => closeHome(home, { quiet: true }));
  const opened = await openHome(home);
  assert.deepEqual(Object.keys(opened).sort(), ['addresses', 'enabled', 'expiresAt', 'openedAt', 'phoneCount', 'remainingSeconds']);
  for (const field of ['key', 'code', 'pairing']) assert.equal(Object.hasOwn(home.grant, field), false, field);
});

test('home status counts only valid phones in the current grant and announces count changes without secrets', async t => {
  const home = context(), events = [];
  home.bus.emit = event => events.push(event);
  const homeEvents = () => events.filter(event => event.name === 'home.changed');
  t.after(() => closeHome(home, { quiet: true }));
  assert.equal(status(home).phoneCount, 0);
  const grant = await openHome(home);
  assert.equal(grant.phoneCount, 0);
  const outside = home.credentials.issue({ audience: 'phone', expiresAt: grant.expiresAt });
  const first = await pairPhone(home, { peer: '192.168.1.40' });
  const second = await pairPhone(home, { peer: '192.168.1.41' });
  assert.equal(status(home).phoneCount, 2);
  await pollHome(home);
  assert.equal(homeEvents().at(-1).data.home.phoneCount, 2);
  home.credentials.revoke(first.token);
  assert.equal(status(home).phoneCount, 1);
  await pollHome(home);
  assert.equal(homeEvents().at(-1).data.home.phoneCount, 1);
  const countEvents = homeEvents().length;
  await pollHome(home);
  assert.equal(homeEvents().length, countEvents);
  home.credentials.revoke(second.token);
  await pollHome(home);
  assert.equal(homeEvents().at(-1).data.home.phoneCount, 0);
  assert.equal(home.credentials.verify(outside.token).audience, 'phone');
  const beforeReplacement = await pairPhone(home, { peer: '192.168.1.42' });
  const replacement = await openHome(home);
  assert.equal(replacement.phoneCount, 0);
  assert.throws(() => home.credentials.verify(beforeReplacement.token), { code: 'invalid_session' });
  await pairPhone(home, { peer: '192.168.1.43' });
  home.clock.now += 43200000;
  assert.equal(status(home).phoneCount, 0);
  assert.equal(homeEvents().at(-1).data.reason, 'expired');
  const serialized = JSON.stringify(events);
  for (const secret of [first.token, second.token, beforeReplacement.token]) assert.equal(serialized.includes(secret), false);
});
